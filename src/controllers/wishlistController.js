const Wishlist = require('../models/Wishlist');
const { encodeBookId, decodeBookId } = require('../utils/hashids');

class WishlistController {
    // POST /api/wishlists/toggle
    static async toggle(req, res, next) {
        try {
            const { bookId } = req.body;
            const userId = req.user.id;

            let targetBookId = bookId;
            if (typeof bookId === 'string' && isNaN(bookId)) {
                targetBookId = decodeBookId(bookId);
            }
            targetBookId = Number(targetBookId);

            if (!Number.isInteger(targetBookId) || !(await Wishlist.bookExists(targetBookId))) {
                return res.status(404).json({ error: 'Không tìm thấy sách!' });
            }

            const isLiked = await Wishlist.toggle(userId, targetBookId);

            res.status(200).json({
                message: isLiked ? 'Đã thêm vào danh sách yêu thích!' : 'Đã xóa khỏi danh sách yêu thích!',
                data: { isLiked }
            });
        } catch (error) {
            next(error);
        }
    }

    // GET /api/wishlists
    static async getMyWishlist(req, res, next) {
        try {
            const books = await Wishlist.listForUser(req.user.id);
            res.status(200).json({ data: books.map(b => ({ ...b, hashId: encodeBookId(b.id) })) });
        } catch (error) {
            next(error);
        }
    }

    // GET /api/wishlists/admin/stats (Chỉ dành cho ADMIN/CURATOR)
    static async getWishlistStats(req, res, next) {
        try {
            const books = await Wishlist.topLiked(20);
            res.status(200).json({ data: books.map(b => ({ ...b, hashId: encodeBookId(b.id) })) });
        } catch (error) {
            next(error);
        }
    }
}

module.exports = WishlistController;
