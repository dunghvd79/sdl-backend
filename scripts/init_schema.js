// Tạo bảng cho một DB Postgres MỚI TINH (máy dev mới, DB thử): chạy database/01_init_schema.sql rồi
// 02_phase4_tables.sql. Sau đó khởi động server (npm run dev) — server tự chạy src/migrations/* (B16).
// DB đã có bảng `users` → dừng, không đụng gì (01 dùng CREATE TABLE không IF NOT EXISTS; và không bao giờ
// được chạy lên DB đang dùng thật).
// Chạy: npm run db:init
const fs = require('fs');
const path = require('path');
const pool = require('../src/config/database');

const FILES = ['01_init_schema.sql', '02_phase4_tables.sql'];

async function main() {
    const { rows: [{ exists }] } = await pool.query("SELECT to_regclass('public.users') IS NOT NULL AS exists");
    if (exists) {
        console.error('❌ DB đã có bảng users — db:init chỉ dành cho DB trống. Không làm gì.');
        process.exitCode = 1;
        return;
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        for (const file of FILES) {
            console.log(`⏳ Chạy database/${file}...`);
            await client.query(fs.readFileSync(path.join(__dirname, '../database', file), 'utf8'));
        }
        await client.query('COMMIT');
        console.log('✅ Đã tạo bảng. Bước tiếp: npm run dev (server tự chạy migration) rồi npm run seed:users.');
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('❌ Lỗi, đã huỷ toàn bộ:', err.message);
        process.exitCode = 1;
    } finally {
        client.release();
    }
}

main().finally(() => pool.end());
