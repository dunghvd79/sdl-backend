// Chốt hành vi API danh sách yêu thích TRƯỚC khi chuyển từ SQL trong controller sang model Prisma (B107).
// Frontend đọc đúng các trường + kiểu dưới đây (giá là chuỗi NUMERIC, like_count là chuỗi COUNT của pg) —
// đổi tầng truy cập dữ liệu không được làm đổi hình dạng response.
const request = require('supertest');
const app = require('../src/config/app');
const pool = require('../src/config/database');
const prisma = require('../src/config/prisma');
const { encodeBookId } = require('../src/utils/hashids');
const { resetDb, closeAll } = require('./helpers/db');
const { loginAs, createBook } = require('./helpers/fixtures');

afterAll(async () => {
    await closeAll();
});

beforeEach(async () => {
    await resetDb();
});

afterEach(() => {
    jest.restoreAllMocks();
});

const toggle = (auth, bookId) => request(app).post('/api/wishlists/toggle').set(auth).send({ bookId });

describe('POST /api/wishlists/toggle', () => {
    test('lần đầu thả tim (hashId), lần hai bỏ tim', async () => {
        const { auth } = await loginAs('CUSTOMER');
        const bookId = await createBook();

        const liked = await toggle(auth, encodeBookId(bookId));
        expect(liked.status).toBe(200);
        expect(liked.body).toEqual({ message: 'Đã thêm vào danh sách yêu thích!', data: { isLiked: true } });

        const unliked = await toggle(auth, encodeBookId(bookId));
        expect(unliked.status).toBe(200);
        expect(unliked.body).toEqual({ message: 'Đã xóa khỏi danh sách yêu thích!', data: { isLiked: false } });

        const { rows: [{ n }] } = await pool.query('SELECT COUNT(*)::int AS n FROM wishlists');
        expect(n).toBe(0);
    });

    test('nhận cả ID số', async () => {
        const { auth } = await loginAs('CUSTOMER');
        const bookId = await createBook();
        const res = await toggle(auth, bookId);
        expect(res.body.data.isLiked).toBe(true);
    });

    test('sách không tồn tại → 404', async () => {
        const { auth } = await loginAs('CUSTOMER');
        const res = await toggle(auth, encodeBookId(999999));
        expect(res.status).toBe(404);
        expect(res.body.error).toBe('Không tìm thấy sách!');
    });

    test('thiếu bookId → 400', async () => {
        const { auth } = await loginAs('CUSTOMER');
        const res = await request(app).post('/api/wishlists/toggle').set(auth).send({});
        expect(res.status).toBe(400);
    });

    test('bấm đúp: request kia chèn dòng ngay trước → vẫn 200 "đã thích", không lỗi trùng, chỉ một dòng', async () => {
        const { user, auth } = await loginAs('CUSTOMER');
        const bookId = await createBook();
        // Mô phỏng đúng khe hở: bước xoá của request này không thấy dòng nào, rồi request kia INSERT trước bước tạo
        const realDeleteMany = prisma.wishlists.deleteMany;
        jest.spyOn(prisma.wishlists, 'deleteMany').mockImplementationOnce(async (args) => {
            const result = await realDeleteMany(args);
            await pool.query('INSERT INTO wishlists (user_id, book_id) VALUES ($1, $2)', [user.id, bookId]);
            return result;
        });

        const res = await toggle(auth, bookId);

        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ isLiked: true });
        const { rows: [{ n }] } = await pool.query('SELECT COUNT(*)::int AS n FROM wishlists');
        expect(n).toBe(1);
    });

    test('chưa đăng nhập → 401', async () => {
        const res = await request(app).post('/api/wishlists/toggle').send({ bookId: 1 });
        expect(res.status).toBe(401);
    });
});

describe('GET /api/wishlists', () => {
    test('chỉ sách của mình, mới thả tim đứng trước, đúng trường và kiểu', async () => {
        const an = await loginAs('CUSTOMER', 'an@test.vn');
        const binh = await loginAs('CUSTOMER', 'binh@test.vn');
        const first = await createBook({ title: 'Sach Mot', price: 120000 });
        const second = await createBook({ title: 'Sach Hai', price: 99500 });
        await toggle(an.auth, first);
        await pool.query("UPDATE wishlists SET created_at = NOW() - INTERVAL '1 hour'");
        await toggle(an.auth, second);
        await toggle(binh.auth, first);

        const res = await request(app).get('/api/wishlists').set(an.auth);

        expect(res.status).toBe(200);
        expect(res.body.data.map(b => b.title)).toEqual(['Sach Hai', 'Sach Mot']);
        const book = res.body.data[0];
        expect(Object.keys(book).sort()).toEqual([
            'author', 'cover_url', 'description', 'hashId', 'id', 'liked_at', 'price', 'rag_indexed_at', 'status', 'title',
        ]);
        expect(book).toMatchObject({
            id: second, hashId: encodeBookId(second), author: 'Tac Gia', price: '99500.00', status: 'PUBLISHED',
            cover_url: null, description: null, rag_indexed_at: null,
        });
        // created_at là timestamp KHÔNG múi giờ, Postgres ghi theo giờ UTC (B28). Prisma đọc nó là UTC → đúng thời điểm
        // trên mọi máy. (Bản `pg` cũ đọc theo múi giờ máy: máy dev +7 bị lệch 7 tiếng; Render chạy UTC nên không lệch.)
        const { rows: [w] } = await pool.query(
            `SELECT to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS utc FROM wishlists WHERE book_id = $1 AND user_id = $2`,
            [second, an.user.id]
        );
        expect(book.liked_at).toBe(w.utc);
    });

    test('chưa thả tim gì → mảng rỗng', async () => {
        const { auth } = await loginAs('CUSTOMER');
        const res = await request(app).get('/api/wishlists').set(auth);
        expect(res.body).toEqual({ data: [] });
    });
});

describe('GET /api/wishlists/admin/stats', () => {
    test('đếm lượt thả tim mỗi sách, nhiều nhất trước, like_count là chuỗi', async () => {
        const admin = await loginAs('ADMIN');
        const an = await loginAs('CUSTOMER', 'an@test.vn');
        const binh = await loginAs('CUSTOMER', 'binh@test.vn');
        const hot = await createBook({ title: 'Sach Hot' });
        const cold = await createBook({ title: 'Sach Nguoi' });
        await toggle(an.auth, hot);
        await toggle(binh.auth, hot);

        const res = await request(app).get('/api/wishlists/admin/stats').set(admin.auth);

        expect(res.status).toBe(200);
        expect(res.body.data).toEqual([
            { id: hot, hashId: encodeBookId(hot), title: 'Sach Hot', author: 'Tac Gia', cover_url: null, like_count: '2' },
            { id: cold, hashId: encodeBookId(cold), title: 'Sach Nguoi', author: 'Tac Gia', cover_url: null, like_count: '0' },
        ]);
    });

    test('tối đa 20 sách', async () => {
        const admin = await loginAs('ADMIN');
        for (let i = 0; i < 22; i++) await createBook({ title: `Sach ${i}` });
        const res = await request(app).get('/api/wishlists/admin/stats').set(admin.auth);
        expect(res.body.data).toHaveLength(20);
    });

    test('khách hàng không xem được → 403', async () => {
        const { auth } = await loginAs('CUSTOMER');
        const res = await request(app).get('/api/wishlists/admin/stats').set(auth);
        expect(res.status).toBe(403);
    });
});
