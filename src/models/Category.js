// Danh mục sách — module Prisma thứ ba. Điểm mới: quan hệ NHIỀU-NHIỀU sách ↔ danh mục qua bảng nối
// book_categories (khoá chính kép book_id + category_id). Prisma gọi đây là "explicit many-to-many": bảng nối là
// một model riêng (book_categories), mỗi bên có quan hệ một-nhiều tới nó.
// Gán danh mục khi TẠO / SỬA sách vẫn nằm trong transaction pg của BookService (Book.replaceCategories) — giữ pg.
const prisma = require('../config/prisma');
const AppError = require('../utils/AppError');

const NOT_FOUND = 'P2025'; // update / delete không có dòng nào khớp

// ID từ URL là chuỗi; Prisma cần số nguyên. Không hợp lệ → coi như không tìm thấy (trước đây Postgres lỗi ép kiểu → 500)
const toId = (value) => {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
};

async function nullIfMissing(promise) {
    try {
        return await promise;
    } catch (err) {
        if (err.code === NOT_FOUND) return null;
        throw err;
    }
}

const CATEGORY_FIELDS = { id: true, name: true, description: true };

class Category {
    // Mọi danh mục A→Z kèm số sách. `_count` đếm quan hệ sang bảng nối → Prisma sinh LEFT JOIN (COUNT ... GROUP BY)
    static async getAll() {
        const rows = await prisma.categories.findMany({
            select: { ...CATEGORY_FIELDS, _count: { select: { book_categories: true } } },
            orderBy: { name: 'asc' },
        });
        return rows.map(({ _count, ...c }) => ({ ...c, book_count: _count.book_categories }));
    }

    static async findById(id) {
        const categoryId = toId(id);
        if (!categoryId) return null;
        return prisma.categories.findUnique({ where: { id: categoryId }, select: CATEGORY_FIELDS });
    }

    // Trùng tên → Prisma ném P2002 → errorHandler trả 409
    static create({ name, description }) {
        return prisma.categories.create({ data: { name, description }, select: CATEGORY_FIELDS });
    }

    static async update(id, { name, description }) {
        const categoryId = toId(id);
        if (!categoryId) return null;
        return nullIfMissing(prisma.categories.update({
            where: { id: categoryId },
            data: { name, description: description || null },
            select: CATEGORY_FIELDS,
        }));
    }

    // Liên kết trong book_categories bị xoá theo (ON DELETE CASCADE của DB)
    static async delete(id) {
        const categoryId = toId(id);
        if (!categoryId) return null;
        return nullIfMissing(prisma.categories.delete({ where: { id: categoryId }, select: { id: true } }));
    }

    // Sách thuộc danh mục: lọc theo quan hệ — "sách có ÍT NHẤT MỘT (some) dòng nối tới danh mục này"
    // → Prisma sinh WHERE EXISTS / IN (SELECT ... FROM book_categories ...)
    static async getBooks(categoryId) {
        const books = await prisma.books.findMany({
            where: { book_categories: { some: { category_id: toId(categoryId) } } },
            select: { id: true, title: true, author: true, price: true, cover_url: true },
            orderBy: { title: 'asc' },
        });
        return books.map(b => ({ ...b, price: b.price.toFixed(2) }));
    }

    // Gán nhiều sách: MỘT câu INSERT cho cả lô (B85) → nguyên tử: một mã sách không tồn tại thì không gán sách nào.
    // skipDuplicates = ON CONFLICT DO NOTHING; createManyAndReturn trả các liên kết MỚI tạo (như RETURNING).
    static async assignBooks(categoryId, bookIds) {
        if (!Array.isArray(bookIds) || bookIds.length === 0) return [];
        const ids = [...new Set(bookIds.map(toId))];
        if (ids.includes(null)) throw new AppError('Mã sách không hợp lệ', 400);

        return prisma.book_categories.createManyAndReturn({
            data: ids.map(book_id => ({ book_id, category_id: toId(categoryId) })),
            skipDuplicates: true,
            select: { book_id: true, category_id: true },
        });
    }

    // Khoá chính kép → Prisma đặt tên khoá tìm kiếm là `book_id_category_id`
    static async removeBook(categoryId, bookId) {
        const book_id = toId(bookId);
        const category_id = toId(categoryId);
        if (!book_id || !category_id) return null;
        return nullIfMissing(prisma.book_categories.delete({
            where: { book_id_category_id: { book_id, category_id } },
            select: { book_id: true, category_id: true },
        }));
    }
}

module.exports = Category;
