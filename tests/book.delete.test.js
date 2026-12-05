// B93: xoá sách không được kéo theo dòng hàng của đơn cũ (trước đây FK order_items → books là ON DELETE CASCADE).
const request = require('supertest');
const app = require('../src/config/app');
const pool = require('../src/config/database');
const { resetDb, closeAll } = require('./helpers/db');
const { loginAs, createBook } = require('./helpers/fixtures');
const { ORDER_ITEMS_BOOK_FK_RESTRICT_SQL } = require('../src/config/foreignKeys');

const IN_ORDER_MESSAGE = 'Sách đã có trong đơn hàng nên không thể xoá. Hãy chuyển sách sang trạng thái Tạm ẩn để ngừng bán.';
let admin;

async function createOrderWith(bookId, userId) {
    const { rows: [order] } = await pool.query(
        "INSERT INTO orders (user_id, total_amount, status) VALUES ($1, 100000, 'DELIVERED') RETURNING id",
        [userId]
    );
    await pool.query('INSERT INTO order_items (order_id, book_id, quantity, price) VALUES ($1, $2, 1, 100000)', [order.id, bookId]);
    return order.id;
}

async function fkDeleteRule() {
    const { rows: [fk] } = await pool.query(
        "SELECT confdeltype FROM pg_constraint WHERE conname = 'order_items_book_id_fkey'"
    );
    return fk && fk.confdeltype; // 'r' = RESTRICT, 'c' = CASCADE
}

afterAll(async () => {
    await closeAll();
});

beforeEach(async () => {
    await resetDb();
    admin = await loginAs('ADMIN');
});

describe('B93: xoá sách', () => {
    test('sách chưa có trong đơn nào → xoá được, đọc lại thấy 404', async () => {
        const bookId = await createBook({ title: 'Sach Chua Ban' });
        await request(app).get(`/api/books/${bookId}`).expect(200); // ghi cache

        await request(app).delete(`/api/books/${bookId}`).set(admin.auth).expect(200);

        const { rows } = await pool.query('SELECT id FROM books WHERE id = $1', [bookId]);
        expect(rows).toHaveLength(0);
        await request(app).get(`/api/books/${bookId}`).expect(404);
    });

    test('sách đã có trong đơn hàng → 400, sách và dòng hàng của đơn còn nguyên', async () => {
        const bookId = await createBook({ title: 'Sach Da Ban' });
        const orderId = await createOrderWith(bookId, admin.user.id);

        const res = await request(app).delete(`/api/books/${bookId}`).set(admin.auth);

        expect(res.status).toBe(400);
        expect(res.body.error).toBe(IN_ORDER_MESSAGE);
        const { rows: books } = await pool.query('SELECT id FROM books WHERE id = $1', [bookId]);
        expect(books).toHaveLength(1);
        const { rows: items } = await pool.query('SELECT book_id FROM order_items WHERE order_id = $1', [orderId]);
        expect(items).toEqual([{ book_id: bookId }]);
    });

    test('sách không tồn tại → 404', async () => {
        await request(app).delete('/api/books/987654').set(admin.auth).expect(404);
    });
});

describe('B93: khoá ngoại order_items → books là RESTRICT', () => {
    test('schema test có RESTRICT', async () => {
        expect(await fkDeleteRule()).toBe('r');
    });

    test('migration đổi CASCADE cũ (như production) sang RESTRICT và chạy lại nhiều lần không lỗi', async () => {
        await pool.query(`
            ALTER TABLE order_items DROP CONSTRAINT order_items_book_id_fkey;
            ALTER TABLE order_items ADD CONSTRAINT order_items_book_id_fkey
                FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE;
        `);
        expect(await fkDeleteRule()).toBe('c');

        await pool.query(ORDER_ITEMS_BOOK_FK_RESTRICT_SQL);
        expect(await fkDeleteRule()).toBe('r');

        await pool.query(ORDER_ITEMS_BOOK_FK_RESTRICT_SQL);
        expect(await fkDeleteRule()).toBe('r');
    });
});
