const pool = require('../config/database');
const Payment = require('../models/Payment');
const Cart = require('../models/Cart');
const Inventory = require('../models/Inventory');
const AppError = require('../utils/AppError');
const { beginTransaction } = require('../utils/transaction');
// Ghi nhận một đơn đã được cổng thanh toán báo PAID. Idempotent: return URL và webhook có thể
// cùng gọi, gọi lặp lại hoặc đồng thời, nhưng kho chỉ bị trừ đúng một lần.
// Chỉ chuyển PENDING -> CONFIRMED; câu UPDATE có điều kiện khoá dòng đơn hàng nên yêu cầu
// đến sau sẽ thấy đơn đã CONFIRMED và không làm gì thêm.
async function confirmPaidOrder(orderId, paymentId, transactionId, stockOutReason) {
    const client = await pool.connect();
    try {
        await beginTransaction(client);

        const { rows: [order] } = await client.query(
            // B105: tiền về qua cổng nghĩa là đơn đã trả ONLINE — kể cả khi khách vừa đổi sang COD mà link cũ
            // chưa kịp huỷ. Đưa về ONLINE để shipper không thu tiền mặt lần nữa.
            `UPDATE orders SET status = 'CONFIRMED', payment_method = 'ONLINE', updated_at = CURRENT_TIMESTAMP
             WHERE id = $1 AND status = 'PENDING'
             RETURNING id, user_id`,
            [orderId]
        );

        if (!order) {
            const { rows: [current] } = await client.query('SELECT status FROM orders WHERE id = $1', [orderId]);
            if (current && current.status === 'CANCELLED') {
                // Tiền đã về nhưng đơn đã huỷ (vd quá hạn 15 phút): không làm sống lại đơn,
                // ghi nhận để quản trị viên hoàn tiền.
                await client.query(
                    "UPDATE payments SET transaction_id = $2, status = 'REFUND_PENDING' WHERE id = $1",
                    [paymentId, transactionId]
                );
                await client.query('COMMIT');
                return { success: false, message: 'Đơn hàng đã bị hủy trước khi thanh toán hoàn tất. Giao dịch sẽ được hoàn tiền.' };
            }
            // Đơn đã được xác nhận trước đó: không xử lý lại.
            await client.query('COMMIT');
            return { success: true, orderId, alreadyProcessed: true };
        }

        await client.query(
            "UPDATE payments SET transaction_id = $2, status = 'SUCCESS' WHERE id = $1",
            [paymentId, transactionId]
        );

        const { rows: items } = await client.query(
            // Trừ kho (khoá dòng) theo book_id tăng dần — chống deadlock với đơn khác (B72)
            'SELECT book_id, quantity FROM order_items WHERE order_id = $1 ORDER BY book_id',
            [orderId]
        );
        for (const item of items) {
            await Inventory.commit(client, item.book_id, item.quantity, stockOutReason, order.user_id);
        }

        const cart = await Cart.getByUserId(order.user_id);
        if (cart && items.length > 0) {
            await Cart.removeItems(cart.id, items.map(item => item.book_id), client);
        }

        await client.query('COMMIT');
        return { success: true, orderId };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

// Hàm khởi tạo PayOS trễ (lazy initialization) để tránh lỗi crash khi .env chưa được cấu hình
let payosInstance = null;
function getPayOS() {
    if (!payosInstance) {
        const clientId = (process.env.PAYOS_CLIENT_ID || '').trim();
        const apiKey = (process.env.PAYOS_API_KEY || '').trim();
        const checksumKey = (process.env.PAYOS_CHECKSUM_KEY || '').trim();

        if (!clientId || !apiKey || !checksumKey) {
            throw new Error('Chưa cấu hình thông tin kết nối PayOS trong file .env (Thiếu PAYOS_CLIENT_ID, PAYOS_API_KEY hoặc PAYOS_CHECKSUM_KEY)');
        }

        const PayOSLib = require('@payos/node');
        const PayOSClass = PayOSLib.PayOS || PayOSLib;
        payosInstance = new PayOSClass({
            clientId,
            apiKey,
            checksumKey
        });
    }
    return payosInstance;
}

const GATEWAY_UNAVAILABLE_MESSAGE = 'Không kết nối được cổng thanh toán, vui lòng thử lại sau.';

// Lỗi gọi PayOS (mạng, PayOS từ chối...) → 503 tiếng Việt, không lộ thông điệp gốc ra ngoài
async function callGateway(fn) {
    try {
        return await fn();
    } catch (err) {
        console.error('❌ [PayOS] Gọi cổng thanh toán lỗi:', err && err.message);
        throw new AppError(GATEWAY_UNAVAILABLE_MESSAGE, 503, 'PAYMENT_GATEWAY_UNAVAILABLE');
    }
}

// Trạng thái link cũ được phép thay bằng link mới. PENDING chỉ gặp ở link kiểu cũ không lưu URL (huỷ trước khi thay);
// UNKNOWN: link kiểu cũ tra không được. Trạng thái khác (PROCESSING, UNDERPAID, ...) → không tạo link mới.
const REPLACEABLE_LINK_STATES = new Set(['PENDING', 'CANCELLED', 'EXPIRED', 'FAILED', 'UNKNOWN']);
const PAYMENT_IN_PROGRESS_MESSAGE = 'Giao dịch trước của đơn hàng đang được xử lý, vui lòng kiểm tra lại sau ít phút.';

// Trạng thái link PayOS của một giao dịch đang PENDING. Link kiểu cũ (trước B75) dùng orderCode = id đơn và có thể
// chưa từng được tạo trên PayOS (lỗi giữa chừng) → tra không được thì coi như đã chết, tạo link mới.
async function existingLinkState(payos, payment, orderId) {
    const isLegacy = payment.payos_order_code === null;
    const orderCode = isLegacy ? orderId : Number(payment.payos_order_code);
    try {
        const info = await payos.paymentRequests.get(orderCode);
        return { status: info.status, linkId: info.id, orderCode };
    } catch (err) {
        if (isLegacy) return { status: 'UNKNOWN', orderCode };
        console.error('❌ [PayOS] Gọi cổng thanh toán lỗi:', err && err.message);
        throw new AppError(GATEWAY_UNAVAILABLE_MESSAGE, 503, 'PAYMENT_GATEWAY_UNAVAILABLE');
    }
}

function buildLinkRequest(payment, orderId) {
    const backendUrl = process.env.BACKEND_URL || 'http://localhost:3000';
    return {
        orderCode: Number(payment.payos_order_code),
        amount: Math.round(Number(payment.amount)),
        description: `Thanh toan don hang #${orderId}`,
        cancelUrl: `${backendUrl}/api/payments/payos_cancel`,
        returnUrl: `${backendUrl}/api/payments/payos_return`
    };
}

class PaymentService {
    // ----------------------------------------------------
    // CÁC HÀM XỬ LÝ PAYOS
    // ----------------------------------------------------

    // 1. Lấy link thanh toán PayOS cho đơn (B75: "Thanh toán lại" không tạo link / dòng payments trùng)
    // Khoá dòng đơn hàng suốt quá trình → bấm hai lần đồng thời chỉ ra một link.
    // - Link gần nhất còn PENDING trên PayOS → trả lại đúng link đó.
    // - PayOS báo đã PAID (webhook chưa kịp về) → ghi nhận thanh toán, báo 409.
    // - Đã huỷ / hết hạn (hoặc link kiểu cũ không lưu URL) → tạo link mới với orderCode MỚI
    //   (PayOS không nhận lại orderCode đã dùng).
    static async getOrCreatePayOSLink(orderId) {
        const payos = getPayOS();
        const client = await pool.connect();
        let paid = null;
        let checkoutUrl = null;
        try {
            await beginTransaction(client);
            const { rows: [order] } = await client.query(
                'SELECT id, status, total_amount FROM orders WHERE id = $1 FOR UPDATE', [orderId]
            );
            if (!order || order.status !== 'PENDING') {
                throw new AppError('Đơn hàng này không ở trạng thái chờ thanh toán', 400);
            }

            const latest = await Payment.latestPayOS(client, orderId);
            if (latest && latest.status === 'PENDING') {
                const state = await existingLinkState(payos, latest, orderId);
                if (state.status === 'PAID') {
                    paid = { paymentId: latest.id, linkId: state.linkId };
                } else if (state.status === 'PENDING' && latest.checkout_url) {
                    checkoutUrl = latest.checkout_url;
                } else if (!REPLACEABLE_LINK_STATES.has(state.status)) {
                    // PROCESSING / UNDERPAID: tiền đang về trên link cũ → tạo link mới có thể khiến khách trả hai lần
                    throw new AppError(PAYMENT_IN_PROGRESS_MESSAGE, 409, 'PAYMENT_IN_PROGRESS');
                } else {
                    if (state.status === 'PENDING') {
                        // Link kiểu cũ còn mở nhưng không lưu URL: huỷ để khách không trả tiền hai lần
                        await callGateway(() => payos.paymentRequests.cancel(state.orderCode, 'Tạo lại link thanh toán'));
                    }
                    await Payment.markFailed(client, latest.id);
                }
            }

            if (!paid && !checkoutUrl) {
                const payment = await Payment.createPayOS(client, orderId, order.total_amount);
                const link = await callGateway(() => payos.paymentRequests.create(buildLinkRequest(payment, orderId)));
                await Payment.setCheckoutUrl(client, payment.id, link.checkoutUrl);
                checkoutUrl = link.checkoutUrl;
            }
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }

        if (paid) {
            // Ngoài transaction trên: confirmPaidOrder tự mở transaction và khoá đơn (idempotent với webhook)
            await confirmPaidOrder(orderId, paid.paymentId, paid.linkId, `Xuất kho bán hàng (PayOS Đơn hàng #${orderId})`);
            throw new AppError('Đơn hàng này đã được thanh toán.', 409, 'ORDER_ALREADY_PAID');
        }
        return checkoutUrl;
    }

    // B105: huỷ trên PayOS các link vừa bị bỏ (vd khách đổi đơn sang COD) để khách không trả tiền được nữa.
    // Gọi SAU COMMIT (không giữ khoá đơn khi gọi mạng) và cố gắng hết sức: PayOS lỗi thì chỉ ghi log —
    // nếu tiền vẫn về, confirmPaidOrder đưa đơn về ONLINE đã thanh toán.
    static async cancelPayOSLinks(orderId, payments) {
        for (const payment of payments) {
            // Link kiểu cũ (trước B75) dùng id đơn làm orderCode
            const orderCode = payment.payos_order_code === null ? orderId : Number(payment.payos_order_code);
            try {
                await getPayOS().paymentRequests.cancel(orderCode, 'Khách đổi sang thanh toán khi nhận hàng');
            } catch (err) {
                console.error(`❌ [PayOS] Không huỷ được link orderCode ${orderCode} của đơn #${orderId}:`, err && err.message);
            }
        }
    }

    // 2. Xác thực và xử lý thanh toán từ PayOS (gọi khi redirect)
    static async verifyAndProcessPayOSPayment(paymentLinkId) {
        const payos = getPayOS();
        
        // Gọi API của PayOS để lấy thông tin giao dịch chính thức
        const paymentLinkInfo = await payos.paymentRequests.get(paymentLinkId);
        if (!paymentLinkInfo) {
            throw new Error('Không lấy được thông tin chi tiết của link thanh toán từ PayOS');
        }

        // Tìm giao dịch theo orderCode PayOS (B75: không còn bằng id đơn với link mới)
        const payment = await Payment.findByPayOSOrderCode(paymentLinkInfo.orderCode);
        if (!payment) {
            throw new AppError('Không tìm thấy giao dịch thanh toán cho mã thanh toán #' + paymentLinkInfo.orderCode, 400);
        }
        const orderId = payment.order_id;

        // Nếu trạng thái là PAID (Đã thanh toán thành công)
        if (paymentLinkInfo.status === 'PAID') {
            return confirmPaidOrder(orderId, payment.id, paymentLinkId, `Xuất kho bán hàng (PayOS Đơn hàng #${orderId})`);
        } else if (paymentLinkInfo.status === 'CANCELLED') {
            await Payment.recordGatewayFailure(payment.id, paymentLinkId);
            return { success: false, message: 'Giao dịch đã bị hủy bởi người dùng' };
        } else {
            return { success: false, message: 'Giao dịch chưa hoàn thành. Trạng thái: ' + paymentLinkInfo.status };
        }
    }

    // 3. Xử lý webhook ngầm nền từ PayOS gửi về
    static async processPayOSWebhook(webhookBody) {
        const payos = getPayOS();
        
        // Xác thực chữ ký số webhook an toàn bằng SDK
        const verifiedData = await payos.webhooks.verify(webhookBody);
        if (!verifiedData) {
            throw new AppError('Chữ ký Webhook của PayOS không hợp lệ', 400);
        }

        // Tìm giao dịch theo orderCode PayOS (B75: không còn bằng id đơn với link mới)
        const payment = await Payment.findByPayOSOrderCode(verifiedData.orderCode);
        if (!payment) {
            throw new AppError('Không tìm thấy giao dịch thanh toán cho mã thanh toán #' + verifiedData.orderCode, 400);
        }
        const orderId = payment.order_id;

        // Webhook gửi thông tin thành công qua trường code = "00"
        if (webhookBody.success || webhookBody.code === '00') {
            const result = await confirmPaidOrder(orderId, payment.id, verifiedData.paymentLinkId, `Xuất kho bán hàng (PayOS Webhook Đơn hàng #${orderId})`);
            return {
                success: result.success,
                message: result.success ? 'Thanh toán qua Webhook thành công' : result.message
            };
        } else {
            await Payment.recordGatewayFailure(payment.id, verifiedData.paymentLinkId);
            return { success: false, message: 'Thanh toán qua Webhook thất bại hoặc bị hủy' };
        }
    }

}

module.exports = PaymentService;