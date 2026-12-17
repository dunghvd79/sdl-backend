// Cấu hình Prisma CLI (Prisma 7). URL kết nối CHỈ dùng cho lệnh CLI đọc schema (`prisma db pull`);
// `prisma generate` không kết nối DB. Lúc chạy, server không dùng URL này: Prisma Client đi qua pool `pg`
// có sẵn (src/config/prisma.js). Schema DB vẫn do hệ migration của mình quản lý — KHÔNG dùng Prisma Migrate.
require('dotenv').config({ quiet: true });
const { defineConfig } = require('prisma/config');

function urlFromDbEnv(env) {
    if (!env.DB_HOST) return undefined;
    const auth = `${encodeURIComponent(env.DB_USER || '')}:${encodeURIComponent(env.DB_PASSWORD || '')}`;
    return `postgresql://${auth}@${env.DB_HOST}:${env.DB_PORT || 5432}/${env.DB_NAME}`;
}

module.exports = defineConfig({
    schema: 'prisma/schema.prisma',
    datasource: { url: process.env.PRISMA_DB_URL || urlFromDbEnv(process.env) },
});
