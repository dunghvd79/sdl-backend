// Chốt hành vi API danh mục TRƯỚC khi chuyển model Category từ SQL sang Prisma.
// Phần gán sách vào danh mục (POST /:id/books) đã có trong tests/category.assign.test.js.
// Trang quản trị + bộ lọc trang chủ đọc đúng các trường dưới đây (book_count là SỐ, giá sách là chuỗi NUMERIC).
const request = require('supertest');
const app = require('../src/config/app');
const pool = require('../src/config/database');
const { resetDb, closeAll } = require('./helpers/db');
const { loginAs, createBook } = require('./helpers/fixtures');

beforeEach(resetDb);
afterAll(closeAll);
afterEach(() => jest.restoreAllMocks());

async function createCategory(name, description = null) {
    const { rows: [c] } = await pool.query('INSERT INTO categories (name, description) VALUES ($1, $2) RETURNING id', [name, description]);
    return c.id;
}

const link = (bookId, categoryId) => pool.query('INSERT INTO book_categories (book_id, category_id) VALUES ($1, $2)', [bookId, categoryId]);

describe('GET /api/categories', () => {
    test('mọi danh mục theo tên A→Z, kèm số sách (số, kể cả 0)', async () => {
        const vanHoc = await createCategory('Van hoc', 'Tieu thuyet');
        const kinhTe = await createCategory('Kinh te');
        const a = await createBook({ title: 'A' });
        const b = await createBook({ title: 'B' });
        await link(a, vanHoc);
        await link(b, vanHoc);

        const res = await request(app).get('/api/categories');

        expect(res.status).toBe(200);
        expect(res.body.data).toEqual([
            { id: kinhTe, name: 'Kinh te', description: null, book_count: 0 },
            { id: vanHoc, name: 'Van hoc', description: 'Tieu thuyet', book_count: 2 },
        ]);
    });
});

describe('POST /api/categories', () => {
    test('tạo mới → 201 kèm bản ghi', async () => {
        const { auth } = await loginAs('ADMIN');
        const res = await request(app).post('/api/categories').set(auth).send({ name: 'Thieu nhi', description: 'Cho be' });

        expect(res.status).toBe(201);
        expect(res.body.message).toBe('Tạo danh mục thành công');
        expect(res.body.data).toEqual({ id: expect.any(Number), name: 'Thieu nhi', description: 'Cho be' });
    });

    test('trùng tên → 409', async () => {
        const { auth } = await loginAs('ADMIN');
        await createCategory('Thieu nhi');
        const res = await request(app).post('/api/categories').set(auth).send({ name: 'Thieu nhi' });

        expect(res.status).toBe(409);
        expect(res.body.error).toBe('Dữ liệu này đã tồn tại.');
    });

    test('danh mục mới hiện ngay trong danh sách (xoá cache)', async () => {
        const { auth } = await loginAs('ADMIN');
        await request(app).get('/api/categories'); // nạp cache
        await request(app).post('/api/categories').set(auth).send({ name: 'Moi' }).expect(201);

        const res = await request(app).get('/api/categories');
        expect(res.body.data.map(c => c.name)).toEqual(['Moi']);
    });
});

describe('PUT /api/categories/:id', () => {
    test('cập nhật → 200 kèm bản ghi; bỏ mô tả → null', async () => {
        const { auth } = await loginAs('ADMIN');
        const id = await createCategory('Cu', 'Mo ta cu');

        const res = await request(app).put(`/api/categories/${id}`).set(auth).send({ name: 'Moi' });

        expect(res.status).toBe(200);
        expect(res.body.message).toBe('Cập nhật danh mục thành công');
        expect(res.body.data).toEqual({ id, name: 'Moi', description: null });
    });

    test('không tồn tại → 404', async () => {
        const { auth } = await loginAs('ADMIN');
        const res = await request(app).put('/api/categories/999999').set(auth).send({ name: 'X' });
        expect(res.status).toBe(404);
        expect(res.body.error).toBe('Không tìm thấy danh mục');
    });

    test('đổi sang tên đã có → 409', async () => {
        const { auth } = await loginAs('ADMIN');
        await createCategory('Da co');
        const id = await createCategory('Khac');
        const res = await request(app).put(`/api/categories/${id}`).set(auth).send({ name: 'Da co' });
        expect(res.status).toBe(409);
    });

    test('id không phải số → 404 (không phải lỗi hệ thống)', async () => {
        const { auth } = await loginAs('ADMIN');
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const res = await request(app).put('/api/categories/abc').set(auth).send({ name: 'X' });
        expect(res.status).toBe(404);
    });
});

describe('DELETE /api/categories/:id', () => {
    test('xoá → 200, gỡ luôn liên kết sách (sách vẫn còn)', async () => {
        const { auth } = await loginAs('ADMIN');
        const id = await createCategory('Xoa');
        const bookId = await createBook();
        await link(bookId, id);

        const res = await request(app).delete(`/api/categories/${id}`).set(auth);

        expect(res.status).toBe(200);
        expect(res.body.message).toBe(`Đã xóa danh mục ID=${id} thành công`);
        const { rows: [{ links }] } = await pool.query('SELECT COUNT(*)::int AS links FROM book_categories');
        const { rows: [{ books }] } = await pool.query('SELECT COUNT(*)::int AS books FROM books');
        expect({ links, books }).toEqual({ links: 0, books: 1 });
    });

    test('không tồn tại → 404', async () => {
        const { auth } = await loginAs('ADMIN');
        const res = await request(app).delete('/api/categories/999999').set(auth);
        expect(res.status).toBe(404);
    });
});

describe('GET /api/categories/:id/books', () => {
    test('danh mục + sách thuộc nó theo tên A→Z (không lẫn sách danh mục khác)', async () => {
        const { auth } = await loginAs('CURATOR');
        const id = await createCategory('Van hoc', 'Mo ta');
        const other = await createCategory('Khac');
        const z = await createBook({ title: 'Zeta', price: 50000 });
        const a = await createBook({ title: 'Alpha', price: 120000 });
        const x = await createBook({ title: 'Ngoai' });
        await link(z, id);
        await link(a, id);
        await link(x, other);

        const res = await request(app).get(`/api/categories/${id}/books`).set(auth);

        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({
            category: { id, name: 'Van hoc', description: 'Mo ta' },
            books: [
                { id: a, title: 'Alpha', author: 'Tac Gia', price: '120000.00', cover_url: null },
                { id: z, title: 'Zeta', author: 'Tac Gia', price: '50000.00', cover_url: null },
            ],
        });
    });

    test('danh mục không tồn tại → 404', async () => {
        const { auth } = await loginAs('ADMIN');
        const res = await request(app).get('/api/categories/999999/books').set(auth);
        expect(res.status).toBe(404);
    });
});

describe('DELETE /api/categories/:id/books/:bookId', () => {
    test('gỡ sách khỏi danh mục → 200, chỉ gỡ đúng liên kết đó', async () => {
        const { auth } = await loginAs('ADMIN');
        const id = await createCategory('Van hoc');
        const a = await createBook({ title: 'A' });
        const b = await createBook({ title: 'B' });
        await link(a, id);
        await link(b, id);

        const res = await request(app).delete(`/api/categories/${id}/books/${a}`).set(auth);

        expect(res.status).toBe(200);
        expect(res.body.message).toBe('Gỡ sách khỏi danh mục thành công');
        const { rows } = await pool.query('SELECT book_id FROM book_categories');
        expect(rows.map(r => r.book_id)).toEqual([b]);
    });

    test('sách không thuộc danh mục → 404', async () => {
        const { auth } = await loginAs('ADMIN');
        const id = await createCategory('Van hoc');
        const a = await createBook();
        const res = await request(app).delete(`/api/categories/${id}/books/${a}`).set(auth);
        expect(res.status).toBe(404);
        expect(res.body.error).toBe('Sách không thuộc danh mục này');
    });
});
