// Chốt hành vi API thông báo TRƯỚC khi chuyển từ SQL trong controller sang model Prisma (B107).
// Frontend (Navbar + trang Thông báo) đọc đúng các trường dưới đây.
const request = require('supertest');
const app = require('../src/config/app');
const pool = require('../src/config/database');
const { resetDb, closeAll } = require('./helpers/db');
const { loginAs } = require('./helpers/fixtures');

afterAll(async () => {
    await closeAll();
});

beforeEach(async () => {
    await resetDb();
});

async function notify(userId, { title = 'Đơn hàng', content = 'Nội dung', type = 'ORDER', isRead = false, minutesAgo = 0 } = {}) {
    const { rows: [n] } = await pool.query(
        `INSERT INTO notifications (user_id, title, content, type, is_read, created_at)
         VALUES ($1, $2, $3, $4, $5, NOW() - make_interval(mins => $6)) RETURNING id`,
        [userId, title, content, type, isRead, minutesAgo]
    );
    return n.id;
}

async function isRead(id) {
    const { rows: [n] } = await pool.query('SELECT is_read FROM notifications WHERE id = $1', [id]);
    return n.is_read;
}

describe('GET /api/notifications', () => {
    test('chỉ thông báo của mình, mới nhất trước, đúng trường', async () => {
        const an = await loginAs('CUSTOMER', 'an@test.vn');
        const binh = await loginAs('CUSTOMER', 'binh@test.vn');
        await notify(an.user.id, { title: 'Cũ', minutesAgo: 30 });
        await notify(an.user.id, { title: 'Mới', type: 'SYSTEM', isRead: true });
        await notify(binh.user.id, { title: 'Của Bình' });

        const res = await request(app).get('/api/notifications').set(an.auth);

        expect(res.status).toBe(200);
        expect(res.body.data.map(n => n.title)).toEqual(['Mới', 'Cũ']);
        expect(Object.keys(res.body.data[0]).sort()).toEqual(['content', 'created_at', 'id', 'is_read', 'title', 'type']);
        expect(res.body.data[0]).toMatchObject({ title: 'Mới', content: 'Nội dung', type: 'SYSTEM', is_read: true });
        expect(res.body.data[1].is_read).toBe(false);
    });

    test('không có thông báo → mảng rỗng', async () => {
        const { auth } = await loginAs('CUSTOMER');
        const res = await request(app).get('/api/notifications').set(auth);
        expect(res.body).toEqual({ data: [] });
    });

    test('chưa đăng nhập → 401', async () => {
        const res = await request(app).get('/api/notifications');
        expect(res.status).toBe(401);
    });
});

describe('PUT /api/notifications/:id/read', () => {
    test('đánh dấu đã đọc thông báo của mình → trả bản ghi đã cập nhật', async () => {
        const an = await loginAs('CUSTOMER', 'an@test.vn');
        const id = await notify(an.user.id, { title: 'Đơn đã giao' });

        const res = await request(app).put(`/api/notifications/${id}/read`).set(an.auth);

        expect(res.status).toBe(200);
        expect(res.body.message).toBe('Đã đánh dấu thông báo là đã đọc!');
        expect(res.body.data).toMatchObject({ id, user_id: an.user.id, title: 'Đơn đã giao', type: 'ORDER', is_read: true });
        expect(await isRead(id)).toBe(true);
    });

    test('thông báo của người khác → 404, không đổi gì', async () => {
        const an = await loginAs('CUSTOMER', 'an@test.vn');
        const binh = await loginAs('CUSTOMER', 'binh@test.vn');
        const id = await notify(binh.user.id);

        const res = await request(app).put(`/api/notifications/${id}/read`).set(an.auth);

        expect(res.status).toBe(404);
        expect(res.body.error).toBe('Không tìm thấy thông báo!');
        expect(await isRead(id)).toBe(false);
    });

    test('id không tồn tại → 404', async () => {
        const { auth } = await loginAs('CUSTOMER');
        const res = await request(app).put('/api/notifications/999999/read').set(auth);
        expect(res.status).toBe(404);
    });

    test('id không phải số → 404 (không phải lỗi hệ thống)', async () => {
        const { auth } = await loginAs('CUSTOMER');
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const res = await request(app).put('/api/notifications/abc/read').set(auth);
        expect(res.status).toBe(404);
        jest.restoreAllMocks();
    });
});

describe('PUT /api/notifications/read-all', () => {
    test('đánh dấu tất cả của mình, không đụng của người khác', async () => {
        const an = await loginAs('CUSTOMER', 'an@test.vn');
        const binh = await loginAs('CUSTOMER', 'binh@test.vn');
        const a1 = await notify(an.user.id);
        const a2 = await notify(an.user.id);
        const b1 = await notify(binh.user.id);

        const res = await request(app).put('/api/notifications/read-all').set(an.auth);

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ message: 'Đã đánh dấu tất cả thông báo là đã đọc!' });
        expect([await isRead(a1), await isRead(a2), await isRead(b1)]).toEqual([true, true, false]);
    });
});
