// Danh sách yêu thích — module đầu tiên dùng Prisma (thay SQL viết trong controller, B107).
// Response giữ NGUYÊN hình dạng cũ (tests/wishlist.api.test.js): tên cột snake_case, giá là chuỗi "99500.00",
// like_count là chuỗi — giống những gì `pg` trả trước đây, frontend không phải sửa.
const prisma = require('../config/prisma');

const UNIQUE_VIOLATION = 'P2002'; // mã lỗi Prisma cho vi phạm ràng buộc unique (tương đương 23505 của Postgres)

const LIST_BOOK_FIELDS = {
    id: true, title: true, author: true, description: true, price: true, cover_url: true, status: true, rag_indexed_at: true,
};

// Prisma trả cột NUMERIC dạng Decimal; pg trả chuỗi có đủ 2 chữ số thập phân (cột price là DECIMAL(10,2))
const priceText = (price) => (price === null ? null : price.toFixed(2));

class Wishlist {
    static async bookExists(bookId) {
        const book = await prisma.books.findUnique({ where: { id: bookId }, select: { id: true } });
        return book !== null;
    }

    // Đã thả tim → bỏ; chưa → thả. Trả true nếu sau thao tác sách đang được thích.
    // deleteMany trả số dòng đã xoá → biết ngay trước đó đã thích hay chưa, không cần đọc trước (bản cũ đọc rồi mới
    // ghi: hai lần bấm cùng lúc có thể cùng INSERT → lỗi trùng). Bấm đúp lúc chưa thích: lần sau gặp unique → coi là đã thích.
    static async toggle(userId, bookId) {
        const { count } = await prisma.wishlists.deleteMany({ where: { user_id: userId, book_id: bookId } });
        if (count > 0) return false;

        try {
            await prisma.wishlists.create({ data: { user_id: userId, book_id: bookId } });
        } catch (err) {
            if (err.code !== UNIQUE_VIOLATION) throw err;
        }
        return true;
    }

    // Sách user đã thích, mới thích đứng trước. `select` lồng `books` = quan hệ wishlists → books (Prisma tự JOIN/gom).
    static async listForUser(userId) {
        const rows = await prisma.wishlists.findMany({
            where: { user_id: userId },
            orderBy: { created_at: 'desc' },
            select: { created_at: true, books: { select: LIST_BOOK_FIELDS } },
        });
        return rows.map(({ created_at, books }) => ({ ...books, price: priceText(books.price), liked_at: created_at }));
    }

    // 20 sách được thích nhiều nhất (kể cả 0 lượt). `_count` = đếm quan hệ, Prisma sinh COUNT ... GROUP BY.
    static async topLiked(limit = 20) {
        const books = await prisma.books.findMany({
            select: { id: true, title: true, author: true, cover_url: true, _count: { select: { wishlists: true } } },
            orderBy: [{ wishlists: { _count: 'desc' } }, { id: 'asc' }],
            take: limit,
        });
        return books.map(({ _count, ...book }) => ({ ...book, like_count: String(_count.wishlists) }));
    }
}

module.exports = Wishlist;
