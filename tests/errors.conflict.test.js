// B15: dữ liệu trùng (vi phạm UNIQUE) → 409 Conflict, không phải 400 (400 dành cho dữ liệu gửi lên sai).
// Câu thông báo giữ nguyên. Các test khác: đăng ký email trùng (errors.business, auth.email-case),
// danh mục trùng tên qua errorHandler (errors.handler).
const request = require('supertest');
const app = require('../src/config/app');
const { resetDb, closeAll } = require('./helpers/db');
const { loginAs } = require('./helpers/fixtures');

beforeEach(resetDb);
afterAll(closeAll);

const COUPON = {
    code: 'GIAMGIA', discount_type: 'PERCENT', discount_value: 10, min_order_amount: 0,
    start_date: '2026-11-01T00:00', end_date: '2027-12-31T23:59', usage_limit: 10
};

test('tạo mã giảm giá trùng mã → 409', async () => {
    const { auth } = await loginAs('ADMIN');
    await request(app).post('/api/coupons').set(auth).send(COUPON).expect(201);

    const res = await request(app).post('/api/coupons').set(auth).send(COUPON);

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'Mã giảm giá này đã tồn tại trong hệ thống' });
});

test('sửa mã giảm giá thành mã đã có → 409', async () => {
    const { auth } = await loginAs('ADMIN');
    await request(app).post('/api/coupons').set(auth).send(COUPON).expect(201);
    const other = await request(app).post('/api/coupons').set(auth).send({ ...COUPON, code: 'KHAC' }).expect(201);

    const res = await request(app).put(`/api/coupons/${other.body.data.id}`).set(auth).send({ ...COUPON, code: 'GIAMGIA' });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'Mã giảm giá này đã tồn tại trong hệ thống' });
});
