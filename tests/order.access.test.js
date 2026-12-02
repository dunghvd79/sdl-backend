// B50: mã HTTP đúng nghĩa cho thao tác của khách trên đơn hàng — đơn của người khác → 403, đơn không tồn tại → 404
// (giống GET /orders/:id và phía admin). Câu thông báo giữ nguyên.
const request = require('supertest');
const app = require('../src/config/app');
const pool = require('../src/config/database');
const { resetDb, closeAll } = require('./helpers/db');
const { loginAs, createBook } = require('./helpers/fixtures');

beforeEach(resetDb);
afterAll(closeAll);

const SHIPPING = { shippingName: 'Khach Hang', shippingPhone: '0912345678', shippingAddress: '1 Duong Test', paymentMethod: 'ONLINE' };

async function orderOf(auth) {
    const bookId = await createBook();
    await request(app).post('/api/cart/add').set(auth).send({ bookId, quantity: 1 }).expect(200);
    const res = await request(app).post('/api/orders/checkout').set(auth).send(SHIPPING).expect(201);
    return res.body.data;
}

describe('đơn của người khác → 403', () => {
    test('đổi sang COD', async () => {
        const owner = await loginAs('CUSTOMER', 'chu-don@test.vn');
        const other = await loginAs('CUSTOMER', 'nguoi-khac@test.vn');
        const order = await orderOf(owner.auth);

        const res = await request(app).put(`/api/orders/${order.hashId}/change-to-cod`).set(other.auth).send({});

        expect(res.status).toBe(403);
        expect(res.body).toEqual({ error: 'Bạn không có quyền thay đổi đơn hàng này!' });
        const { rows: [row] } = await pool.query('SELECT payment_method FROM orders WHERE id = $1', [order.id]);
        expect(row.payment_method).toBe('ONLINE');
    });
});

describe('đơn không tồn tại → 404', () => {
    // Mã đơn hợp lệ nhưng đơn đã bị xoá
    async function deletedOrderHashId() {
        const { auth } = await loginAs('CUSTOMER');
        const order = await orderOf(auth);
        await pool.query('DELETE FROM orders WHERE id = $1', [order.id]);
        return { auth, hashId: order.hashId };
    }

    test('huỷ đơn', async () => {
        const { auth, hashId } = await deletedOrderHashId();

        const res = await request(app).put(`/api/orders/${hashId}/cancel`).set(auth).send({});

        expect(res.status).toBe(404);
        expect(res.body).toEqual({ error: 'Không tìm thấy đơn hàng!' });
    });

    test('đổi sang COD', async () => {
        const { auth, hashId } = await deletedOrderHashId();

        const res = await request(app).put(`/api/orders/${hashId}/change-to-cod`).set(auth).send({});

        expect(res.status).toBe(404);
        expect(res.body).toEqual({ error: 'Không tìm thấy đơn hàng!' });
    });
});
