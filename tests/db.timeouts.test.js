// B106: giới hạn thời gian chờ ở tầng DB. Deadlock thì Postgres tự phát hiện (40P01); thứ cần chặn là CHỜ QUÁ LÂU:
// một transaction giữ khoá lâu bất thường → request khác chờ khoá vô hạn, giữ kết nối pool, có thể cạn pool.
// - Mọi transaction nghiệp vụ mở bằng beginTransaction(): SET LOCAL lock_timeout + statement_timeout (chỉ trong
//   transaction đó — an toàn qua pooler Neon chế độ transaction).
// - Hết thời gian chờ khoá / câu lệnh / chờ kết nối pool → 503 "hệ thống đang bận", không phải 500.
process.env.DB_LOCK_TIMEOUT_MS = '300'; // rút ngắn cho test (mặc định 5 giây); phải đặt TRƯỚC khi nạp app

const request = require('supertest');
const app = require('../src/config/app');
const pool = require('../src/config/database');
const Order = require('../src/models/Order');
const { beginTransaction, LOCK_TIMEOUT_MS } = require('../src/utils/transaction');
const { DB_BUSY_MESSAGE } = require('../src/middleware/errorHandler');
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

const SHIPPING = { shippingName: 'Khach Hang', shippingPhone: '0912345678', shippingAddress: '1 Duong Test', paymentMethod: 'COD' };

describe('beginTransaction', () => {
    test('đặt lock_timeout và statement_timeout chỉ trong transaction, COMMIT xong trở về mặc định', async () => {
        const client = await pool.connect();
        try {
            const before = (await client.query('SHOW lock_timeout')).rows[0].lock_timeout;

            await beginTransaction(client);
            const lock = (await client.query('SHOW lock_timeout')).rows[0].lock_timeout;
            const stmt = (await client.query('SHOW statement_timeout')).rows[0].statement_timeout;
            await client.query('COMMIT');

            expect(LOCK_TIMEOUT_MS).toBe(300);
            expect(lock).toBe('300ms');
            expect(stmt).not.toBe('0');
            expect((await client.query('SHOW lock_timeout')).rows[0].lock_timeout).toBe(before);
        } finally {
            client.release();
        }
    });
});

describe('chờ khoá quá lâu → 503', () => {
    test('dòng kho bị transaction khác giữ lâu → đặt hàng báo bận sau lock_timeout, không tạo đơn, giỏ còn nguyên', async () => {
        const bookId = await createBook({ stock: 5 });
        const an = await loginAs('CUSTOMER', 'an@test.vn');
        await request(app).post('/api/cart/add').set(an.auth).send({ bookId, quantity: 1 }).expect(200);

        const holder = await pool.connect();
        try {
            await holder.query('BEGIN');
            await holder.query('SELECT * FROM inventory WHERE book_id = $1 FOR UPDATE', [bookId]);

            const started = Date.now();
            const res = await request(app).post('/api/orders/checkout').set(an.auth).send(SHIPPING);
            const waited = Date.now() - started;

            expect(res.status).toBe(503);
            expect(res.body.error).toBe(DB_BUSY_MESSAGE);
            expect(res.headers['retry-after']).toBeDefined();
            expect(waited).toBeLessThan(3000);
        } finally {
            await holder.query('ROLLBACK');
            holder.release();
        }

        const { rows: [{ n }] } = await pool.query('SELECT COUNT(*)::int AS n FROM orders');
        expect(n).toBe(0);
        const cart = await request(app).get('/api/cart').set(an.auth);
        expect(JSON.stringify(cart.body)).toContain('"quantity":1');
    });
});

describe('errorHandler: lỗi hết thời gian của DB → 503', () => {
    async function getOrdersFailingWith(err) {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const an = await loginAs('CUSTOMER', 'an@test.vn');
        jest.spyOn(Order, 'getUserOrders').mockRejectedValueOnce(err);
        return request(app).get('/api/orders').set(an.auth);
    }

    test('statement_timeout (57014) → 503', async () => {
        const err = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
        const res = await getOrdersFailingWith(err);
        expect(res.status).toBe(503);
        expect(res.body.error).toBe(DB_BUSY_MESSAGE);
    });

    test('pool hết kết nối quá connectionTimeoutMillis → 503', async () => {
        const res = await getOrdersFailingWith(new Error('timeout exceeded when trying to connect'));
        expect(res.status).toBe(503);
        expect(res.body.error).toBe(DB_BUSY_MESSAGE);
    });
});

test('pool không chờ kết nối vô hạn', () => {
    expect(pool.options.connectionTimeoutMillis).toBeGreaterThan(0);
});
