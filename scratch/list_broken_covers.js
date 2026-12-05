// B14: liệt kê ảnh đang trỏ /uploads/... mà file KHÔNG có trong repo (đã mất do đĩa Render bị xoá khi deploy).
// CHỈ ĐỌC: mọi truy vấn chạy trong BEGIN READ ONLY rồi ROLLBACK — Postgres từ chối mọi lệnh ghi.
// (Không dùng tham số khởi động `options`: endpoint pooler của Neon không nhận.)
// Upload lại ảnh bị mất qua trang quản trị (giờ lưu trên Cloudinary).
// Chạy: PROD_DATABASE_URL='postgresql://...' node scratch/list_broken_covers.js
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
require('dotenv').config();

const connectionString = process.env.PROD_DATABASE_URL;
if (!connectionString) {
    console.error('❌ Thiếu PROD_DATABASE_URL (chuỗi kết nối Neon). Xem database/README.md.');
    process.exit(1);
}

const client = new Client({
    connectionString,
    // Neon bắt buộc SSL; DB local (chạy thử script) thì không
    ssl: /@(localhost|127\.0\.0\.1)[:/]/.test(connectionString) ? false : { rejectUnauthorized: false }
});

const PUBLIC_DIR = path.join(__dirname, '../public');

const QUERIES = [
    ['Ảnh bìa sách', "SELECT id, title AS name, cover_url AS url FROM books WHERE cover_url LIKE '/uploads/%' ORDER BY id"],
    ['Ảnh chi tiết sách', "SELECT bi.book_id AS id, b.title AS name, bi.image_url AS url FROM book_images bi JOIN books b ON b.id = bi.book_id WHERE bi.image_url LIKE '/uploads/%' ORDER BY bi.book_id"],
    ['Ảnh bìa bài viết', "SELECT id, title AS name, cover_url AS url FROM articles WHERE cover_url LIKE '/uploads/%' ORDER BY id"]
];

// Giống express.static: giải mã %20... trước khi tìm file; đường dẫn thoát ra ngoài public/ coi như mất
function existsInRepo(url) {
    let relative = url.split('?')[0];
    try { relative = decodeURIComponent(relative); } catch { /* URL hỏng → tìm nguyên văn */ }
    const file = path.normalize(path.join(PUBLIC_DIR, relative));
    return file.startsWith(PUBLIC_DIR + path.sep) && fs.existsSync(file);
}

async function main() {
    await client.connect();
    await client.query('BEGIN READ ONLY');
    let broken = 0;
    try {
        for (const [label, sql] of QUERIES) {
            const { rows } = await client.query(sql);
            const missing = rows.filter(row => !existsInRepo(row.url));
            console.log(`\n${label}: ${rows.length} dòng trỏ /uploads, ${missing.length} dòng mất file`);
            for (const row of missing) console.log(`  - id ${row.id} | ${row.name} | ${row.url}`);
            broken += missing.length;
        }
    } finally {
        await client.query('ROLLBACK');
    }
    console.log(broken === 0 ? '\n✅ Không có ảnh nào bị mất.' : `\n⚠️ ${broken} ảnh cần upload lại qua trang quản trị.`);
}

main()
    .catch(err => { console.error('❌ Lỗi:', err.message); process.exitCode = 1; })
    .finally(() => client.end());
