const { Pool } = require('pg');
require('dotenv').config();

const pool = new Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
    port: process.env.DB_PORT,
    ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
    // B106: hết kết nối rảnh thì chờ tối đa 10 giây rồi báo lỗi (errorHandler → 503) thay vì chờ mãi.
    // Không để quá ngắn: mở kết nối mới tới Neon đang tạm dừng (cold start) có thể mất vài giây.
    connectionTimeoutMillis: 10000
});

// Kết nối đang rảnh bị DB cắt (Neon tạm dừng khi vắng khách, mạng chập...) → pg phát 'error' trên pool.
// Không có listener thì Node coi là lỗi không ai bắt và tắt cả server. Pool đã tự bỏ kết nối hỏng,
// lần sau cần sẽ mở kết nối mới — chỉ cần ghi log.
pool.on('error', (err) => {
    console.error('[db] Kết nối rảnh trong pool bị lỗi, đã loại bỏ:', err.message);
});

// Migration KHÔNG còn chạy ở đây (B16, B34): src/config/migrate.js chạy các file src/migrations/NNN_*.js theo thứ tự,
// mỗi file một lần, TRƯỚC khi server listen (server.js). Jest không chạy migration: DB test nạp sẵn
// tests/fixtures/schema.sql (tests/setup/globalSetup.js).

module.exports = pool;