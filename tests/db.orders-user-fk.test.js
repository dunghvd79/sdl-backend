// Spec 006 US4: khoá ngoại orders.user_id là RESTRICT — không đường nào xoá cứng khách có đơn làm mất đơn.
const pool = require('../src/config/database');
const { resetDb, createUser, closeAll } = require('./helpers/db');
const { ORDERS_USER_FK_RESTRICT_SQL } = require('../src/config/foreignKeys');

async function fkDeleteRule() {
    const { rows: [fk] } = await pool.query("SELECT confdeltype FROM pg_constraint WHERE conname = 'orders_user_id_fkey'");
    return fk && fk.confdeltype; // 'r' = RESTRICT, 'c' = CASCADE
}

afterAll(async () => {
    await closeAll();
});

beforeEach(async () => {
    await resetDb();
});

describe('Spec 006 US4: khoá ngoại orders → users', () => {
    test('schema test là RESTRICT', async () => {
        expect(await fkDeleteRule()).toBe('r');
    });

    test('xoá cứng khách có đơn bị DB từ chối, đơn còn nguyên; khách chưa có đơn xoá cứng được', async () => {
        const buyer = await createUser({ email: 'co-don@test.vn' });
        const idle = await createUser({ email: 'khong-don@test.vn' });
        const { rows: [order] } = await pool.query(
            "INSERT INTO orders (user_id, total_amount, status) VALUES ($1, 100000, 'DELIVERED') RETURNING id", [buyer.id]
        );

        await expect(pool.query('DELETE FROM users WHERE id = $1', [buyer.id])).rejects.toMatchObject({ code: '23503' });
        const { rows } = await pool.query('SELECT user_id FROM orders WHERE id = $1', [order.id]);
        expect(rows).toEqual([{ user_id: buyer.id }]);

        const res = await pool.query('DELETE FROM users WHERE id = $1', [idle.id]);
        expect(res.rowCount).toBe(1);
    });

    test('migration đổi CASCADE cũ (như production) sang RESTRICT, chạy lại nhiều lần không lỗi', async () => {
        await pool.query(`
            ALTER TABLE orders DROP CONSTRAINT orders_user_id_fkey;
            ALTER TABLE orders ADD CONSTRAINT orders_user_id_fkey
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
        `);
        expect(await fkDeleteRule()).toBe('c');

        await pool.query(ORDERS_USER_FK_RESTRICT_SQL);
        expect(await fkDeleteRule()).toBe('r');

        await pool.query(ORDERS_USER_FK_RESTRICT_SQL);
        expect(await fkDeleteRule()).toBe('r');
    });
});
