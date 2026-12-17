// B105: kết quả PayOS "huỷ / thất bại" và việc đổi đơn sang COD không được làm sai sổ thanh toán.
// 1. Báo huỷ / thất bại đến sau khi giao dịch đã SUCCESS → không ghi đè thành FAILED.
// 2. Đổi ONLINE → COD → huỷ link PayOS còn mở (khách không trả tiền được nữa); PayOS lỗi vẫn đổi được.
// 3. Lưới an toàn: tiền vẫn về cho đơn đã đổi COD (huỷ link thất bại / đến trước khi huỷ) → nhận tiền,
//    đưa đơn về ONLINE đã thanh toán, để shipper không thu tiền mặt lần nữa.
jest.mock('@payos/node', () => {
    const mockPayos = {
        paymentRequests: { create: jest.fn(), get: jest.fn(), cancel: jest.fn() },
        webhooks: { verify: jest.fn() }
    };
    return { PayOS: jest.fn(() => mockPayos), mockPayos };
});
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
const { mockPayos } = require('@payos/node');
const { resetDb, closeAll } = require('./helpers/db');
const { loginAs, createBook } = require('./helpers/fixtures');

const LINK_ID = 'plink_b105';
const QUANTITY = 2;
let auth;
let order;
let orderCode;
let bookId;

afterAll(async () => {
    await closeAll();
});

beforeEach(async () => {
    await resetDb();
    jest.clearAllMocks();
    mockPayos.paymentRequests.create.mockResolvedValue({ checkoutUrl: 'https://pay.test/b105' });
    mockPayos.paymentRequests.cancel.mockResolvedValue({ status: 'CANCELLED' });

    ({ auth } = await loginAs('CUSTOMER'));
    bookId = await createBook({ stock: 10 });
    await request(app).post('/api/cart/add').set(auth).send({ bookId, quantity: QUANTITY }).expect(200);
    const res = await request(app).post('/api/orders/checkout').set(auth).send({
        shippingName: 'Khach Hang', shippingPhone: '0912345678', shippingAddress: '1 Duong Test', paymentMethod: 'ONLINE'
    }).expect(201);
    order = res.body.data;

    mockPayos.paymentRequests.get.mockResolvedValue({ status: 'PENDING' });
    await request(app).get(`/api/payments/url/${order.hashId}`).set(auth).expect(200);
    const { rows: [p] } = await pool.query('SELECT payos_order_code FROM payments WHERE order_id = $1', [order.id]);
    orderCode = Number(p.payos_order_code);
    mockPayos.webhooks.verify.mockResolvedValue({ orderCode, paymentLinkId: LINK_ID, amount: Number(order.total_amount) });
});

function webhook({ paid }) {
    return request(app).post('/api/payments/payos_webhook').send(
        paid
            ? { code: '00', desc: 'success', success: true, data: { orderCode }, signature: 'sig' }
            : { code: '01', desc: 'failed', success: false, data: { orderCode }, signature: 'sig' }
    );
}

function changeToCod() {
    return request(app).put(`/api/orders/${order.hashId}/change-to-cod`).set(auth);
}

async function paymentStatuses() {
    const { rows } = await pool.query('SELECT status FROM payments WHERE order_id = $1 ORDER BY id', [order.id]);
    return rows.map((r) => r.status);
}

async function orderRow() {
    const { rows: [o] } = await pool.query('SELECT status, payment_method FROM orders WHERE id = $1', [order.id]);
    return o;
}

async function stock() {
    const { rows: [s] } = await pool.query(
        'SELECT available_qty, reserved_qty, sold_qty FROM inventory WHERE book_id = $1', [bookId]
    );
    return s;
}

describe('B105 — báo huỷ / thất bại không ghi đè giao dịch đã thành công', () => {
    test('webhook thất bại đến sau khi đã SUCCESS → giữ SUCCESS', async () => {
        await webhook({ paid: true }).expect(200);
        expect(await paymentStatuses()).toEqual(['SUCCESS']);

        await webhook({ paid: false });

        expect(await paymentStatuses()).toEqual(['SUCCESS']);
        expect((await orderRow()).status).toBe('CONFIRMED');
    });

    test('return URL tra PayOS thấy CANCELLED sau khi đã SUCCESS → giữ SUCCESS', async () => {
        await webhook({ paid: true }).expect(200);
        mockPayos.paymentRequests.get.mockResolvedValue({ id: LINK_ID, orderCode, status: 'CANCELLED' });

        await request(app).get(`/api/payments/payos_return?id=${LINK_ID}&code=00`).expect(302);

        expect(await paymentStatuses()).toEqual(['SUCCESS']);
    });

    test('webhook thất bại khi giao dịch còn PENDING → FAILED (hành vi cũ giữ nguyên)', async () => {
        await webhook({ paid: false });
        expect(await paymentStatuses()).toEqual(['FAILED']);
    });
});

describe('B105 — đổi ONLINE → COD huỷ link PayOS còn mở', () => {
    test('đổi sang COD gọi PayOS huỷ đúng orderCode của link còn mở', async () => {
        await changeToCod().expect(200);

        expect(mockPayos.paymentRequests.cancel).toHaveBeenCalledTimes(1);
        expect(mockPayos.paymentRequests.cancel).toHaveBeenCalledWith(orderCode, expect.any(String));
        expect(await orderRow()).toEqual({ status: 'PENDING', payment_method: 'COD' });
        expect(await paymentStatuses()).toEqual(['FAILED']);
    });

    test('PayOS lỗi khi huỷ link → vẫn đổi được sang COD', async () => {
        mockPayos.paymentRequests.cancel.mockRejectedValue(new Error('network down'));
        const spy = jest.spyOn(console, 'error').mockImplementation(() => {});

        await changeToCod().expect(200);

        expect(await orderRow()).toEqual({ status: 'PENDING', payment_method: 'COD' });
        spy.mockRestore();
    });
});

describe('B105 — tiền vẫn về cho đơn đã đổi COD', () => {
    test('webhook PAID sau khi đổi COD → đơn về ONLINE đã thanh toán, trừ kho một lần', async () => {
        mockPayos.paymentRequests.cancel.mockRejectedValue(new Error('network down'));
        const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
        await changeToCod().expect(200);
        spy.mockRestore();

        await webhook({ paid: true }).expect(200);
        await webhook({ paid: true }).expect(200);

        expect(await orderRow()).toEqual({ status: 'CONFIRMED', payment_method: 'ONLINE' });
        expect(await paymentStatuses()).toEqual(['SUCCESS']);
        expect(await stock()).toEqual({ available_qty: 10 - QUANTITY, reserved_qty: 0, sold_qty: QUANTITY });
    });
});
