// B16 + B34 + B17: hệ migration có thứ tự thay cho ~490 dòng migration chạy lại mỗi lần khởi động trong database.js.
// - Mỗi file trong thư mục migration chạy MỘT lần, theo thứ tự số, ghi vào bảng schema_migrations.
// - File thường chạy trong transaction: lỗi → rollback, không ghi nhận, ném lỗi (server.js dừng, deploy fail).
// - File `transaction: false` (baseline cũ, có try/catch "ghi log rồi chạy tiếp") trả `{ retry: true }` khi có bước
//   lỗi → không ghi nhận, lần khởi động sau chạy lại (giữ cách "sửa dữ liệu tay rồi deploy lại" như trước).
// - Khoá advisory: hai tiến trình khởi động cùng lúc không chạy trùng.
const fs = require('fs');
const os = require('os');
const path = require('path');
const pool = require('../src/config/database');
const { runMigrations } = require('../src/config/migrate');

const silent = { log: () => {}, error: () => {} };
let dir;

// Chỉ dùng Postgres: không gọi closeAll() (nạp Redis / BullMQ lúc dọn làm Jest không thoát)
afterAll(async () => {
    await pool.query('DROP TABLE IF EXISTS schema_migrations, mig_a, mig_b, mig_c');
    await pool.end();
});

beforeEach(async () => {
    await pool.query('DROP TABLE IF EXISTS schema_migrations, mig_a, mig_b, mig_c');
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdl-mig-'));
});

afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

function writeMigration(name, body) {
    fs.writeFileSync(path.join(dir, name), body);
}

async function applied() {
    const { rows } = await pool.query('SELECT name FROM schema_migrations ORDER BY name');
    return rows.map((r) => r.name);
}

async function tableExists(name) {
    const { rows: [row] } = await pool.query('SELECT to_regclass($1) AS t', [name]);
    return row.t !== null;
}

test('chạy các file theo thứ tự số và ghi nhận từng file; bỏ qua file không đúng dạng NNN_ten.js', async () => {
    writeMigration('002_b.js', "module.exports = { up: (db) => db.query('CREATE TABLE mig_b (a_id INT REFERENCES mig_a(id))') };");
    writeMigration('001_a.js', "module.exports = { up: (db) => db.query('CREATE TABLE mig_a (id INT PRIMARY KEY)') };");
    writeMigration('README.md', 'không phải migration');
    writeMigration('helper.js', "throw new Error('không được nạp');");

    await runMigrations({ pool, dir, logger: silent });

    expect(await applied()).toEqual(['001_a.js', '002_b.js']);
    expect(await tableExists('mig_b')).toBe(true);
});

test('file đã ghi nhận không chạy lại', async () => {
    writeMigration('001_a.js', "module.exports = { up: (db) => db.query('CREATE TABLE mig_a (id INT PRIMARY KEY)') };");
    await runMigrations({ pool, dir, logger: silent });

    // chạy lại CREATE TABLE (không IF NOT EXISTS) sẽ lỗi nếu file bị chạy lần hai
    await expect(runMigrations({ pool, dir, logger: silent })).resolves.toEqual({ applied: [] });
    expect(await applied()).toEqual(['001_a.js']);
});

test('file lỗi → rollback toàn bộ file đó, không ghi nhận, ném lỗi kèm tên file; file trước vẫn giữ', async () => {
    writeMigration('001_a.js', "module.exports = { up: (db) => db.query('CREATE TABLE mig_a (id INT PRIMARY KEY)') };");
    writeMigration('002_b.js', `module.exports = { up: async (db) => {
        await db.query('CREATE TABLE mig_b (id INT)');
        await db.query('SELECT * FROM bang_khong_ton_tai');
    } };`);
    writeMigration('003_c.js', "module.exports = { up: (db) => db.query('CREATE TABLE mig_c (id INT)') };");

    await expect(runMigrations({ pool, dir, logger: silent })).rejects.toThrow(/002_b\.js/);

    expect(await applied()).toEqual(['001_a.js']);
    expect(await tableExists('mig_b')).toBe(false);
    expect(await tableExists('mig_c')).toBe(false);
});

test('file transaction:false trả { retry: true } → không ghi nhận (lần sau chạy lại), file sau vẫn chạy', async () => {
    writeMigration('001_a.js', `module.exports = { transaction: false, up: async (db) => {
        await db.query('CREATE TABLE IF NOT EXISTS mig_a (id INT)');
        return { retry: true };
    } };`);
    writeMigration('002_b.js', "module.exports = { up: (db) => db.query('CREATE TABLE mig_b (id INT)') };");

    await runMigrations({ pool, dir, logger: silent });

    expect(await applied()).toEqual(['002_b.js']);
    expect(await tableExists('mig_a')).toBe(true);
});

test('hai tiến trình chạy cùng lúc → mỗi file chỉ chạy một lần (khoá advisory)', async () => {
    writeMigration('001_a.js', `module.exports = { up: async (db) => {
        await db.query('SELECT pg_sleep(0.3)');
        await db.query('CREATE TABLE mig_a (id INT PRIMARY KEY)');
    } };`);

    const results = await Promise.all([
        runMigrations({ pool, dir, logger: silent }),
        runMigrations({ pool, dir, logger: silent })
    ]);

    expect(results.map((r) => r.applied.length).sort()).toEqual([0, 1]);
    expect(await applied()).toEqual(['001_a.js']);
});

describe('001_baseline (migration cũ chuyển từ database.js)', () => {
    const baseline = require('../src/migrations/001_baseline');

    test('chạy sạch trên schema hiện tại, kể cả khi bảng rỗng (B17: setval(…, 0) từng lỗi) và chạy lại được', async () => {
        await pool.query('TRUNCATE users, articles RESTART IDENTITY CASCADE');
        const errors = [];
        const logger = { log: () => {}, error: (...args) => errors.push(args.join(' ')) };

        expect(baseline.transaction).toBe(false);
        await expect(baseline.up(pool, logger)).resolves.toEqual({ retry: false });
        await expect(baseline.up(pool, logger)).resolves.toEqual({ retry: false });
        expect(errors).toEqual([]);

        // bảng rỗng: id kế tiếp vẫn là 1
        const { rows: [u] } = await pool.query("INSERT INTO users (email, password_hash, full_name) VALUES ('mig@test.vn', 'x', 'Mig') RETURNING id");
        expect(u.id).toBe(1);
    });
});
