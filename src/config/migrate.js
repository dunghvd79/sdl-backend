// Hệ migration có thứ tự (B16, B34). server.js chạy runMigrations() TRƯỚC khi listen; lỗi → dừng tiến trình, Render
// đánh dấu deploy fail và giữ bản cũ đang chạy (không phục vụ request trên schema dở dang).
//
// - Migration là file `src/migrations/NNN_ten.js` xuất `{ up(db, logger), transaction? }`. Chạy theo thứ tự tên,
//   mỗi file MỘT lần, ghi tên vào bảng schema_migrations.
// - Mặc định chạy trong transaction: lỗi → ROLLBACK, không ghi nhận, ném lỗi. Thêm thay đổi schema mới = thêm file
//   mới, KHÔNG sửa file đã chạy trên production.
// - Hai tiến trình khởi động cùng lúc: mỗi transaction giữ khoá advisory MỨC TRANSACTION rồi kiểm tra lại file đã
//   được ghi nhận chưa → không chạy trùng. Không dùng khoá mức phiên: qua pooler của Neon (PgBouncer chế độ
//   transaction) lệnh mở khoá có thể rơi vào kết nối khác → khoá kẹt, lần deploy sau chờ mãi.
// - `transaction: false` chỉ dành cho 001_baseline (các bước cũ có try/catch "ghi log rồi chạy tiếp" — trong
//   transaction thì một câu lỗi làm hỏng cả transaction; mọi câu đều idempotent nên chạy trùng vô hại, không khoá).
//   Trả `{ retry: true }` → không ghi nhận, lần khởi động sau chạy lại.
const fs = require('fs');
const path = require('path');

const DEFAULT_DIR = path.join(__dirname, '..', 'migrations');
const MIGRATION_FILE = /^\d{3}_[\w-]+\.js$/;
const LOCK_KEY = 72016; // số bất kỳ, cố định cho riêng việc migration của app này

async function runMigrations({ pool, dir = DEFAULT_DIR, logger = console } = {}) {
    const client = await pool.connect();
    const applied = [];
    try {
        await ensureMigrationsTable(client);
        const { rows } = await client.query('SELECT name FROM schema_migrations');
        const done = new Set(rows.map((r) => r.name));
        const pending = fs.readdirSync(dir).filter((f) => MIGRATION_FILE.test(f) && !done.has(f)).sort();

        for (const name of pending) {
            if (await runOne(client, path.join(dir, name), name, logger)) applied.push(name);
        }
    } finally {
        client.release();
    }
    logger.log(applied.length
        ? `✅ Migration: đã chạy ${applied.join(', ')}`
        : '✅ Migration: schema đã mới nhất');
    return { applied };
}

// B108: `CREATE TABLE IF NOT EXISTS` KHÔNG an toàn khi hai tiến trình chạy cùng lúc — cả hai cùng thấy "chưa có"
// rồi cùng tạo, bên sau lỗi trùng trong catalog (pg_type_typname_nsp_index) → exit 1, deploy fail. Giữ cùng khoá
// advisory mức transaction với các migration: bên sau chờ, tới lượt thì bảng đã có, IF NOT EXISTS bỏ qua.
async function ensureMigrationsTable(client) {
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY]);
        await client.query(`
            CREATE TABLE IF NOT EXISTS schema_migrations (
                name TEXT PRIMARY KEY,
                applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
        `);
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    }
}

// Chạy một file; trả true nếu lần này đã chạy và ghi nhận nó
async function runOne(client, file, name, logger) {
    const migration = require(file);

    if (migration.transaction === false) {
        const result = await migration.up(client, logger);
        if (result && result.retry) {
            logger.error(`⚠️ Migration ${name}: có bước lỗi (xem log ở trên) → chưa ghi nhận, lần khởi động sau chạy lại`);
            return false;
        }
        const { rowCount } = await client.query(
            'INSERT INTO schema_migrations (name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [name]
        );
        return rowCount === 1;
    }

    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY]);
        // Tiến trình khác có thể vừa chạy xong file này trong lúc ta chờ khoá
        const { rowCount: alreadyApplied } = await client.query('SELECT 1 FROM schema_migrations WHERE name = $1', [name]);
        if (alreadyApplied) {
            await client.query('ROLLBACK');
            return false;
        }
        await migration.up(client, logger);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
        await client.query('COMMIT');
        return true;
    } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${name} thất bại: ${err.message}`, { cause: err });
    }
}

module.exports = { runMigrations };
