// B96: đánh giá sách (trang công khai) không được lộ email của người viết.
const request = require('supertest');
const app = require('../src/config/app');
const pool = require('../src/config/database');
const { resetDb, createUser, closeAll } = require('./helpers/db');
const { createBook } = require('./helpers/fixtures');

let bookId;

async function review(userId, rating = 5) {
    await pool.query("INSERT INTO reviews (book_id, user_id, rating, comment) VALUES ($1, $2, $3, 'Hay')", [bookId, userId, rating]);
}

async function reviewNames() {
    const res = await request(app).get(`/api/books/${bookId}/reviews`).expect(200);
    return { names: res.body.data.reviews.map(r => r.user_name), raw: JSON.stringify(res.body) };
}

afterAll(async () => {
    await closeAll();
});

beforeEach(async () => {
    await resetDb();
    bookId = await createBook();
});

describe('B96: tên người viết đánh giá', () => {
    test('không có hồ sơ → dùng họ tên tài khoản, không lộ email', async () => {
        const user = await createUser({ email: 'bimat@test.vn', fullName: 'Nguyen Van A' });
        await review(user.id);

        const { names, raw } = await reviewNames();

        expect(names).toEqual(['Nguyen Van A']);
        expect(raw).not.toContain('bimat@test.vn');
    });

    test('có hồ sơ → ưu tiên tên trong hồ sơ', async () => {
        const user = await createUser({ email: 'hoso@test.vn', fullName: 'Ten Tai Khoan' });
        await pool.query("INSERT INTO user_profiles (user_id, full_name) VALUES ($1, 'Ten Ho So')", [user.id]);
        await review(user.id);

        expect((await reviewNames()).names).toEqual(['Ten Ho So']);
    });

    test('không có tên nào (rỗng / toàn khoảng trắng) → "Khách hàng", không lộ email', async () => {
        const user = await createUser({ email: 'khongten@test.vn' });
        await pool.query("UPDATE users SET full_name = '   ' WHERE id = $1", [user.id]);
        await pool.query("INSERT INTO user_profiles (user_id, full_name) VALUES ($1, '')", [user.id]);
        await review(user.id);

        const { names, raw } = await reviewNames();

        expect(names).toEqual(['Khách hàng']);
        expect(raw).not.toContain('khongten@test.vn');
    });
});
