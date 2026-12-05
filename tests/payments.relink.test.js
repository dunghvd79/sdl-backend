// B75: "Thanh toán lại" (GET /api/payments/url/:orderId) không được tạo link / dòng payments trùng.
// - Link cũ còn PENDING → trả lại đúng link đó (khách đóng tab rồi quay lại).
// - Link cũ đã huỷ / hết hạn → tạo link mới với orderCode MỚI (PayOS không nhận lại orderCode đã dùng).
// - PayOS báo đã PAID (webhook chưa kịp về) → ghi nhận thanh toán, không tạo link mới.
// - Bấm hai lần đồng thời → chỉ một link.
// orderCode của PayOS lấy từ payments.payos_order_code (dải riêng ≥ 1 tỉ, không trùng id đơn của link kiểu cũ).
jest.mock('@payos/node', () => {
    const mockPayos = {
        paymentRequests: { create: jest.fn(), get: jest.fn(), cancel: jest.fn() },
        webhooks: { verify: jest.fn() }
    };
    return { PayOS: jest.fn(() => mockPayos), mockPayos };
});
// resetDb đặt lại id người dùng về 1 nên bộ đếm orderLimiter (10 / phút / tài khoản) dồn qua các test → bỏ qua
// limiter này trong file (đã có test riêng cho rate limit).
jest.mock('../src/middleware/rateLimits', () => ({
    ...jest.requireActual('../src/middleware/rateLimits'),
    orderLimiter: (req, res, next) => next()
}));
process.env.PAYOS_CLIENT_ID = 'test-client';
process.env.PAYOS_API_KEY = 'test-api-key';
process.env.PAYOS_CHECKSUM_KEY = 'test-checksum';

const request = require('supertest');
const app = require('../src/config/app');
const pool = require('../src/config/database');
const Payment = require('../src/models/Payment');
const { mockPayos } = require('@payos/node');
const { resetDb, closeAll } = require('./helpers/db');
const { loginAs, createBook } = require('./helpers/fixtures');

const LEGACY_CODE_LIMIT = 1000000000;
let auth;
let order;
let bookId;

afterAll(async () => {
    await closeAll();
});

beforeEach(async () => {
    await resetDb();
    jest.clearAllMocks();
    let n = 0;
    mockPayos.paymentRequests.create.mockImplementation(async (data) => {
        n += 1;
        return { checkoutUrl: `https://pay.test/link-${n}`, paymentLinkId: `plink-${n}`, orderCode: data.orderCode, status: 'PENDING' };
    });
    mockPayos.paymentRequests.get.mockResolvedValue({ status: 'PENDING' });
    mockPayos.paymentRequests.cancel.mockResolvedValue({ status: 'CANCELLED' });

    ({ auth } = await loginAs('CUSTOMER'));
    bookId = await createBook({ stock: 10 });
    await request(app).post('/api/cart/add').set(auth).send({ bookId, quantity: 2 }).expect(200);
    const res = await request(app).post('/api/orders/checkout').set(auth).send({
        shippingName: 'Khach Hang', shippingPhone: '0912345678', shippingAddress: '1 Duong Test', paymentMethod: 'ONLINE'
    }).expect(201);
    order = res.body.data;
});

function payUrl() {
    return request(app).get(`/api/payments/url/${order.hashId}`).set(auth);
}

async function payments() {
    const { rows } = await pool.query(
        'SELECT id, status, payos_order_code, checkout_url FROM payments WHERE order_id = $1 ORDER BY id', [order.id]
    );
    return rows;
}

test('lần đầu: tạo link với orderCode riêng (≥ 1 tỉ, khác id đơn), lưu checkout_url', async () => {
    const res = await payUrl().expect(200);

    expect(res.body.paymentUrl).toBe('https://pay.test/link-1');
    const [p] = await payments();
    expect(Number(p.payos_order_code)).toBeGreaterThanOrEqual(LEGACY_CODE_LIMIT);
    expect(p.checkout_url).toBe('https://pay.test/link-1');
    expect(p.status).toBe('PENDING');
    expect(mockPayos.paymentRequests.create).toHaveBeenCalledWith(expect.objectContaining({
        orderCode: Number(p.payos_order_code),
        amount: Math.round(Number(order.total_amount))
    }));
});

test('link cũ còn PENDING → trả lại đúng link đó, không gọi PayOS tạo mới, không thêm dòng payments', async () => {
    await payUrl().expect(200);

    const res = await payUrl().expect(200);

    expect(res.body.paymentUrl).toBe('https://pay.test/link-1');
    expect(mockPayos.paymentRequests.create).toHaveBeenCalledTimes(1);
    const [p] = await payments();
    expect(mockPayos.paymentRequests.get).toHaveBeenCalledWith(Number(p.payos_order_code));
    expect(await payments()).toHaveLength(1);
});

test('bấm hai lần đồng thời → chỉ một link, một dòng payments', async () => {
    const [a, b] = await Promise.all([payUrl(), payUrl()]);

    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.paymentUrl).toBe(b.body.paymentUrl);
    expect(mockPayos.paymentRequests.create).toHaveBeenCalledTimes(1);
    expect(await payments()).toHaveLength(1);
});

test.each(['CANCELLED', 'EXPIRED'])('link cũ %s → tạo link mới với orderCode mới, dòng cũ thành FAILED', async (status) => {
    await payUrl().expect(200);
    mockPayos.paymentRequests.get.mockResolvedValue({ status });

    const res = await payUrl().expect(200);

    expect(res.body.paymentUrl).toBe('https://pay.test/link-2');
    const [oldP, newP] = await payments();
    expect(oldP.status).toBe('FAILED');
    expect(newP.status).toBe('PENDING');
    expect(newP.payos_order_code).not.toBe(oldP.payos_order_code);
    expect(mockPayos.paymentRequests.create.mock.calls[1][0].orderCode).toBe(Number(newP.payos_order_code));
});

test.each(['PROCESSING', 'UNDERPAID'])('link cũ %s (tiền đang về / trả thiếu) → 409, không tạo link thứ hai, dòng cũ giữ PENDING', async (status) => {
    await payUrl().expect(200);
    mockPayos.paymentRequests.get.mockResolvedValue({ id: 'plink-1', status });

    const res = await payUrl().expect(409);

    expect(res.body.code).toBe('PAYMENT_IN_PROGRESS');
    expect(mockPayos.paymentRequests.create).toHaveBeenCalledTimes(1);
    expect(mockPayos.paymentRequests.cancel).not.toHaveBeenCalled();
    const rows = await payments();
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('PENDING');
});

test('PayOS báo link cũ đã PAID (webhook chưa về) → ghi nhận thanh toán, trả 409, không tạo link mới', async () => {
    await payUrl().expect(200);
    mockPayos.paymentRequests.get.mockResolvedValue({ id: 'plink-1', status: 'PAID' });

    const res = await payUrl().expect(409);

    expect(res.body).toEqual({ error: 'Đơn hàng này đã được thanh toán.', code: 'ORDER_ALREADY_PAID' });
    expect(mockPayos.paymentRequests.create).toHaveBeenCalledTimes(1);
    const { rows: [o] } = await pool.query('SELECT status FROM orders WHERE id = $1', [order.id]);
    expect(o.status).toBe('CONFIRMED');
    const [p] = await payments();
    expect(p.status).toBe('SUCCESS');
});

test('PayOS lỗi khi tạo link → 503, không để lại dòng payments mồ côi', async () => {
    mockPayos.paymentRequests.create.mockRejectedValue(new Error('PayOS down'));
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const res = await payUrl().expect(503);

    expect(res.body.code).toBe('PAYMENT_GATEWAY_UNAVAILABLE');
    expect(await payments()).toHaveLength(0);
    console.error.mockRestore();
});

test('link mới (orderCode ≠ id đơn): return URL xác nhận đúng đơn và trừ kho', async () => {
    await payUrl().expect(200);
    const [p] = await payments();
    mockPayos.paymentRequests.get.mockResolvedValue({ id: 'plink-1', orderCode: Number(p.payos_order_code), status: 'PAID' });

    const res = await request(app).get('/api/payments/payos_return?id=plink-1&code=00&status=PAID').expect(302);

    expect(res.headers.location).toContain('status=success');
    const { rows: [o] } = await pool.query('SELECT status FROM orders WHERE id = $1', [order.id]);
    expect(o.status).toBe('CONFIRMED');
    expect((await payments())[0].status).toBe('SUCCESS');
});

test('link mới: webhook xác nhận đúng đơn', async () => {
    await payUrl().expect(200);
    const [p] = await payments();
    mockPayos.webhooks.verify.mockResolvedValue({ orderCode: Number(p.payos_order_code), paymentLinkId: 'plink-1' });

    await request(app).post('/api/payments/payos_webhook')
        .send({ code: '00', success: true, data: { orderCode: Number(p.payos_order_code) }, signature: 's' })
        .expect(200);

    const { rows: [o] } = await pool.query('SELECT status FROM orders WHERE id = $1', [order.id]);
    expect(o.status).toBe('CONFIRMED');
});

test('link kiểu cũ (tạo trước khi nâng cấp, orderCode = id đơn, không lưu URL) còn PENDING → huỷ nó rồi tạo link mới', async () => {
    await Payment.create(order.id, Number(order.total_amount), 'PAYOS');

    const res = await payUrl().expect(200);

    expect(mockPayos.paymentRequests.get).toHaveBeenCalledWith(order.id);
    expect(mockPayos.paymentRequests.cancel).toHaveBeenCalledWith(order.id, expect.any(String));
    expect(res.body.paymentUrl).toBe('https://pay.test/link-1');
    const [legacy, fresh] = await payments();
    expect(legacy.status).toBe('FAILED');
    expect(Number(fresh.payos_order_code)).toBeGreaterThanOrEqual(LEGACY_CODE_LIMIT);
});
