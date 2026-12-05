// Spec 006 (B94): xoá tài khoản người dùng = xoá mềm + ẩn danh hoá; đơn hàng, thanh toán, mã giảm giá, đánh giá giữ nguyên.
const request = require('supertest');
const app = require('../src/config/app');
const pool = require('../src/config/database');
const { resetDb, createUser, closeAll } = require('./helpers/db');
const { loginAs, createBook } = require('./helpers/fixtures');

const DELETED_MESSAGE = 'Đã xoá tài khoản. Đơn hàng và đánh giá của người dùng được giữ lại ở dạng ẩn danh.';
const OPEN_ORDERS_MESSAGE = 'Người dùng còn đơn hàng đang xử lý. Hãy hoàn tất hoặc huỷ các đơn đó trước khi xoá tài khoản.';
const NOT_FOUND_MESSAGE = 'Không tìm thấy người dùng';

let admin;
let customer;
let bookId;

async function createOrder(userId, status, amount = 100000) {
    const { rows: [order] } = await pool.query(
        `INSERT INTO orders (user_id, total_amount, status, shipping_name, shipping_phone, shipping_address)
         VALUES ($1, $2, $3, 'Nguoi Nhan', '0912345678', '12 Duong ABC') RETURNING id`,
        [userId, amount, status]
    );
    await pool.query('INSERT INTO order_items (order_id, book_id, quantity, price) VALUES ($1, $2, 1, $3)', [order.id, bookId, amount]);
    return order.id;
}

function deleteUser(userId, auth = admin.auth) {
    return request(app).delete(`/api/admin/users/${userId}`).set(auth);
}

async function snapshot() {
    const q = async (sql, params = []) => (await pool.query(sql, params)).rows[0];
    return {
        revenue: await q("SELECT COALESCE(SUM(total_amount), 0)::text AS v FROM orders WHERE status != 'CANCELLED'"),
        orders: await q('SELECT COUNT(*)::int AS v FROM orders'),
        items: await q('SELECT COUNT(*)::int AS v FROM order_items'),
        payments: await q('SELECT COUNT(*)::int AS v FROM payments'),
        coupons: await q('SELECT COUNT(*)::int AS v FROM user_coupons'),
        reviews: await q('SELECT COUNT(*)::int AS n, AVG(rating)::text AS avg FROM reviews WHERE book_id = $1', [bookId]),
        shipping: (await pool.query('SELECT id, shipping_name, shipping_phone, shipping_address FROM orders ORDER BY id')).rows
    };
}

async function userRow(id) {
    const { rows: [u] } = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
    return u;
}

afterAll(async () => {
    await closeAll();
});

beforeEach(async () => {
    await resetDb();
    admin = await loginAs('ADMIN');
    customer = await createUser({ email: 'khach@test.vn', fullName: 'Khach That' });
    bookId = await createBook({ title: 'Sach Da Mua' });
});

describe('Spec 006 US1: giữ dữ liệu giao dịch', () => {
    test('xoá khách có đơn đã giao / đã huỷ → doanh thu, đơn, thanh toán, mã giảm giá, đánh giá không đổi', async () => {
        const delivered = await createOrder(customer.id, 'DELIVERED', 150000);
        await createOrder(customer.id, 'CANCELLED', 90000);
        await pool.query("INSERT INTO payments (order_id, amount, status) VALUES ($1, 150000, 'SUCCESS')", [delivered]);
        const { rows: [coupon] } = await pool.query(
            "INSERT INTO coupons (code, discount_type, discount_value, end_date) VALUES ('GIAM10', 'PERCENT', 10, NOW() + INTERVAL '1 day') RETURNING id"
        );
        await pool.query('INSERT INTO user_coupons (user_id, coupon_id) VALUES ($1, $2)', [customer.id, coupon.id]);
        await pool.query("INSERT INTO reviews (book_id, user_id, rating, comment) VALUES ($1, $2, 4, 'Hay')", [bookId, customer.id]);
        const before = await snapshot();

        const res = await deleteUser(customer.id);

        expect(res.status).toBe(200);
        expect(res.body.message).toBe(DELETED_MESSAGE);
        expect(res.body.data).toEqual({ id: customer.id });
        expect(await snapshot()).toEqual(before);

        const orders = await request(app).get('/api/admin/orders').set(admin.auth).expect(200);
        const row = orders.body.data.find(o => o.id === delivered);
        expect(row.full_name).toBe('Người dùng đã xoá');
        expect(row.shipping_name).toBe('Nguoi Nhan');
    });

    test('thông tin định danh bị xoá, vai trò và ngày tạo giữ nguyên', async () => {
        await pool.query(
            `UPDATE users SET phone = '0900000000', address = 'Dia chi cu', google_sub = 'google-123', session_id = 'old',
                    reset_password_token = 'tok', reset_password_expires = NOW() + INTERVAL '1 hour', email_verified_at = NOW()
             WHERE id = $1`, [customer.id]
        );
        const before = await userRow(customer.id);

        await deleteUser(customer.id).expect(200);

        const after = await userRow(customer.id);
        expect(after.email).toBe(`deleted-${customer.id}@invalid`);
        expect(after.full_name).toBe('Người dùng đã xoá');
        for (const col of ['phone', 'address', 'password_hash', 'google_sub', 'reset_password_token',
            'reset_password_expires', 'session_id', 'email_verified_at']) {
            expect([col, after[col]]).toEqual([col, null]);
        }
        expect(after.is_active).toBe(false);
        expect(after.deleted_at).not.toBeNull();
        expect(after.role).toBe(before.role);
        expect(after.created_at).toEqual(before.created_at);
    });

    test('giỏ hàng, yêu thích, thông báo, hồ sơ, lịch sử chat bị xoá', async () => {
        const { rows: [cart] } = await pool.query('INSERT INTO carts (user_id) VALUES ($1) RETURNING id', [customer.id]);
        await pool.query('INSERT INTO cart_items (cart_id, book_id, quantity, price_at_add) VALUES ($1, $2, 1, 100000)', [cart.id, bookId]);
        await pool.query('INSERT INTO wishlists (user_id, book_id) VALUES ($1, $2)', [customer.id, bookId]);
        await pool.query("INSERT INTO notifications (user_id, title, content, type) VALUES ($1, 'T', 'N', 'ORDER')", [customer.id]);
        await pool.query("INSERT INTO user_profiles (user_id, full_name, phone) VALUES ($1, 'Ten Ho So', '0911111111')", [customer.id]);
        const { rows: [chat] } = await pool.query('INSERT INTO chat_sessions (user_id, book_id) VALUES ($1, $2) RETURNING id', [customer.id, bookId]);
        await pool.query("INSERT INTO messages (session_id, sender, content) VALUES ($1, 'USER', 'Xin chao')", [chat.id]);

        await deleteUser(customer.id).expect(200);

        const count = async (sql) => (await pool.query(sql, [customer.id])).rows[0].n;
        expect(await count('SELECT COUNT(*)::int AS n FROM carts WHERE user_id = $1')).toBe(0);
        expect((await pool.query('SELECT COUNT(*)::int AS n FROM cart_items WHERE cart_id = $1', [cart.id])).rows[0].n).toBe(0);
        expect(await count('SELECT COUNT(*)::int AS n FROM wishlists WHERE user_id = $1')).toBe(0);
        expect(await count('SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1')).toBe(0);
        expect(await count('SELECT COUNT(*)::int AS n FROM user_profiles WHERE user_id = $1')).toBe(0);
        expect(await count('SELECT COUNT(*)::int AS n FROM chat_sessions WHERE user_id = $1')).toBe(0);
        expect((await pool.query('SELECT COUNT(*)::int AS n FROM messages WHERE session_id = $1', [chat.id])).rows[0].n).toBe(0);
    });

    test('đánh giá hiển thị "Người dùng đã xoá" (kể cả khi trước đó có tên trong hồ sơ)', async () => {
        await pool.query("INSERT INTO user_profiles (user_id, full_name) VALUES ($1, 'Ten Ho So')", [customer.id]);
        await pool.query("INSERT INTO reviews (book_id, user_id, rating, comment) VALUES ($1, $2, 5, 'Tuyet')", [bookId, customer.id]);

        await deleteUser(customer.id).expect(200);

        const res = await request(app).get(`/api/books/${bookId}/reviews`).expect(200);
        expect(res.body.data.reviews).toHaveLength(1);
        expect(res.body.data.reviews[0].user_name).toBe('Người dùng đã xoá');
        expect(res.body.data.reviews[0].rating).toBe(5);
    });
});

describe('Spec 006 US3: quản trị sau khi xoá', () => {
    test('không còn trong danh sách người dùng (kể cả khi tìm theo email giả)', async () => {
        await deleteUser(customer.id).expect(200);

        for (const query of ['', '?search=deleted', '?role=CUSTOMER']) {
            const res = await request(app).get(`/api/admin/users${query}`).set(admin.auth).expect(200);
            expect(res.body.data.map(u => u.id)).not.toContain(customer.id);
        }
    });

    test('thống kê: số khách giảm 1, doanh thu và số đơn không đổi', async () => {
        await createOrder(customer.id, 'DELIVERED', 200000);
        const before = (await request(app).get('/api/admin/stats').set(admin.auth).expect(200)).body;

        await deleteUser(customer.id).expect(200);

        const after = (await request(app).get('/api/admin/stats').set(admin.auth).expect(200)).body;
        expect(after.userStats.CUSTOMER).toBe(before.userStats.CUSTOMER - 1);
        expect(after.revenue).toBe(before.revenue);
        expect(after.ordersCount).toBe(before.ordersCount);
    });

    test('mở khoá tài khoản đã xoá → 404, vẫn bị khoá', async () => {
        await deleteUser(customer.id).expect(200);

        const res = await request(app).put(`/api/admin/users/${customer.id}/status`).set(admin.auth).send({ isActive: true });

        expect(res.status).toBe(404);
        expect(res.body.error).toBe(NOT_FOUND_MESSAGE);
        expect((await userRow(customer.id)).is_active).toBe(false);
    });

    test('đổi vai trò tài khoản đã xoá → 404, vai trò không đổi', async () => {
        await deleteUser(customer.id).expect(200);

        const res = await request(app).put(`/api/admin/users/${customer.id}/role`).set(admin.auth).send({ role: 'ADMIN' });

        expect(res.status).toBe(404);
        expect(res.body.error).toBe(NOT_FOUND_MESSAGE);
        expect((await userRow(customer.id)).role).toBe('CUSTOMER');
    });
});

describe('Spec 006 US1: luật xoá', () => {
    test('tự xoá chính mình → 400', async () => {
        const res = await deleteUser(admin.user.id);
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('Không thể tự xóa tài khoản của chính mình!');
        expect((await userRow(admin.user.id)).deleted_at).toBeNull();
    });

    test.each(['PENDING', 'CONFIRMED', 'PACKAGING', 'DELIVERING'])('còn đơn %s → 400, không đổi gì', async (status) => {
        await createOrder(customer.id, status);

        const res = await deleteUser(customer.id);

        expect(res.status).toBe(400);
        expect(res.body.error).toBe(OPEN_ORDERS_MESSAGE);
        const u = await userRow(customer.id);
        expect(u.email).toBe('khach@test.vn');
        expect(u.deleted_at).toBeNull();
    });

    test.each([['không tồn tại', '987654'], ['không phải số', 'abc'], ['số âm', '-1'], ['số thập phân', '1.5']])(
        'userId %s → 404', async (_label, id) => {
            const res = await deleteUser(id);
            expect(res.status).toBe(404);
            expect(res.body.error).toBe(NOT_FOUND_MESSAGE);
        }
    );

    test('id nhiều chữ số (như production) xoá được; "1d" → 404 (review: regex thiếu \\d)', async () => {
        await pool.query("SELECT setval('users_id_seq', 1000)");
        const big = await createUser({ email: 'id-lon@test.vn' });
        expect(big.id).toBeGreaterThan(1000);

        await deleteUser(big.id).expect(200);
        expect((await userRow(big.id)).deleted_at).not.toBeNull();

        const res = await deleteUser('1d');
        expect(res.status).toBe(404);
        expect(res.body.error).toBe(NOT_FOUND_MESSAGE);
    });

    test('token còn hạn sau khi bị xoá: sửa hồ sơ → 404, dòng vẫn ẩn danh', async () => {
        const { loginViaApi, bearer } = require('./helpers/auth');
        const session = await loginViaApi(customer);
        await deleteUser(customer.id).expect(200);

        const res = await request(app).put('/api/users/profile').set(bearer(session.accessToken))
            .send({ full_name: 'Ten That', phone: '0912345678', address: 'Dia chi that' });

        expect(res.status).toBe(404);
        const u = await userRow(customer.id);
        expect([u.full_name, u.phone, u.address]).toEqual(['Người dùng đã xoá', null, null]);
    });

    test('xem hoạt động của tài khoản đã xoá → 404 như không tồn tại', async () => {
        await deleteUser(customer.id).expect(200);
        const res = await request(app).get(`/api/admin/users/${customer.id}/activity`).set(admin.auth);
        expect(res.status).toBe(404);
        expect(res.body.error).toBe(NOT_FOUND_MESSAGE);
    });

    test('xoá lần hai → 404', async () => {
        await deleteUser(customer.id).expect(200);
        const res = await deleteUser(customer.id);
        expect(res.status).toBe(404);
        expect(res.body.error).toBe(NOT_FOUND_MESSAGE);
    });

    test('hai quản trị viên xoá cùng lúc → đúng một 200 và một 404', async () => {
        const admin2 = await loginAs('ADMIN', 'admin2@test.vn');

        const results = await Promise.all([deleteUser(customer.id), deleteUser(customer.id, admin2.auth)]);

        expect(results.map(r => r.status).sort()).toEqual([200, 404]);
        expect((await userRow(customer.id)).email).toBe(`deleted-${customer.id}@invalid`);
    });

    test.each(['CUSTOMER', 'CURATOR'])('%s không được xoá → 403', async (role) => {
        const actor = await loginAs(role, `${role.toLowerCase()}-actor@test.vn`);
        await deleteUser(customer.id, actor.auth).expect(403);
        expect((await userRow(customer.id)).deleted_at).toBeNull();
    });
});
