const pool = require('../config/database');

// Giá trị bắt đầu của payos_order_code_seq (migration trong config/database.js)
const PAYOS_CODE_START = 1000000000;

class Payment {
    // 1. Tạo bản ghi giao dịch mới (Khi khách bắt đầu bấm "Thanh toán")
    static async create(orderId, amount, paymentMethod = 'MOCK_GATEWAY') {
        const query = `
      INSERT INTO payments (order_id, amount, payment_method, status)
      VALUES ($1, $2, $3, 'PENDING')
      RETURNING *
    `;
        const result = await pool.query(query, [orderId, amount, paymentMethod]);
        return result.rows[0];
    }

    // 2. Cập nhật trạng thái giao dịch (Khi VNPay/Momo gọi Webhook báo kết quả)
    static async updateStatus(paymentId, transactionId, status) {
        const query = `
      UPDATE payments 
      SET transaction_id = $2, status = $3 
      WHERE id = $1
      RETURNING *
    `;
        const result = await pool.query(query, [paymentId, transactionId, status]);
        return result.rows[0];
    }

    // 3. Tìm giao dịch theo Order ID
    static async findByOrderId(orderId) {
        const query = 'SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1';
        const result = await pool.query(query, [orderId]);
        return result.rows[0] || null;
    }

    // B75: giao dịch PayOS gần nhất của đơn (trong transaction đã khoá dòng đơn hàng)
    static async latestPayOS(client, orderId) {
        const { rows: [payment] } = await client.query(
            "SELECT * FROM payments WHERE order_id = $1 AND payment_method = 'PAYOS' ORDER BY id DESC LIMIT 1",
            [orderId]
        );
        return payment || null;
    }

    // B75: tạo giao dịch PayOS với orderCode riêng lấy từ sequence (không dùng id đơn)
    static async createPayOS(client, orderId, amount) {
        const { rows: [payment] } = await client.query(
            `INSERT INTO payments (order_id, amount, payment_method, status, payos_order_code)
             VALUES ($1, $2, 'PAYOS', 'PENDING', nextval('payos_order_code_seq'))
             RETURNING *`,
            [orderId, amount]
        );
        return payment;
    }

    static async setCheckoutUrl(client, paymentId, checkoutUrl) {
        await client.query('UPDATE payments SET checkout_url = $2 WHERE id = $1', [paymentId, checkoutUrl]);
    }

    // B105: cổng báo huỷ / thất bại → chỉ đổi FAILED khi giao dịch còn PENDING. Báo muộn hoặc gửi lặp đến sau
    // SUCCESS / REFUND_PENDING không được ghi đè (sổ thanh toán phải khớp tiền thật đã về).
    static async recordGatewayFailure(paymentId, transactionId) {
        await pool.query(
            "UPDATE payments SET transaction_id = $2, status = 'FAILED' WHERE id = $1 AND status = 'PENDING'",
            [paymentId, transactionId]
        );
    }

    static async markFailed(client, paymentId) {
        await client.query("UPDATE payments SET status = 'FAILED' WHERE id = $1 AND status = 'PENDING'", [paymentId]);
    }

    // B75: giao dịch ứng với orderCode PayOS báo về. Link mới: tra theo payos_order_code; link kiểu cũ (tạo trước
    // B75, chưa có cột này): orderCode chính là id đơn. Hai dải không trùng nhau (mã mới ≥ 1 tỉ).
    static async findByPayOSOrderCode(orderCode) {
        const { rows: [byCode] } = await pool.query('SELECT * FROM payments WHERE payos_order_code = $1', [orderCode]);
        if (byCode || Number(orderCode) >= PAYOS_CODE_START) return byCode || null;
        const { rows: [legacy] } = await pool.query(
            'SELECT * FROM payments WHERE order_id = $1 AND payos_order_code IS NULL ORDER BY id DESC LIMIT 1',
            [orderCode]
        );
        return legacy || null;
    }

    // 4. Đơn bị huỷ sau khi đã thu tiền: đánh dấu chờ hoàn tiền (chỉ đổi giao dịch đang SUCCESS)
    static async markRefundPending(client, orderId) {
        await client.query(
            "UPDATE payments SET status = 'REFUND_PENDING' WHERE order_id = $1 AND status = 'SUCCESS'",
            [orderId]
        );
    }
}

module.exports = Payment;