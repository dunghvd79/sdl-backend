// Prisma Client (Prisma 7, generator `prisma-client-js` — sinh JavaScript vào node_modules/@prisma/client bằng
// `prisma generate`, chạy tự động ở `postinstall`). Dùng CHUNG pool `pg` của app qua driver adapter: một pool,
// cùng giới hạn kết nối / connectionTimeoutMillis (B106). Prisma không sở hữu pool → đóng pool là việc của app.
//
// Phạm vi: chỉ các module CRUD đơn giản (hiện có Wishlist). Đặt hàng, thanh toán, kho, phiên đăng nhập, tìm kiếm
// vẫn viết SQL bằng `pg` (khoá dòng, UPDATE có điều kiện...). Transaction của Prisma KHÔNG trộn được với
// beginTransaction(client) của pg — một luồng chỉ dùng một trong hai.
//
// Xem câu SQL Prisma sinh ra: đặt PRISMA_LOG_QUERIES=true khi chạy server.
const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const pool = require('./database');

const prisma = new PrismaClient({
    adapter: new PrismaPg(pool),
    log: process.env.PRISMA_LOG_QUERIES === 'true' ? ['query'] : [],
});

module.exports = prisma;
