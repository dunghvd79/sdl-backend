// Nghiệp vụ tài khoản người dùng phía quản trị (spec 006).
const pool = require('../config/database');
const User = require('../models/User');
const RefreshToken = require('../models/RefreshToken');
const AppError = require('../utils/AppError');
const { beginTransaction } = require('../utils/transaction');

class UserService {
    // Xoá tài khoản = xoá mềm + ẩn danh hoá, trong một transaction. Đơn hàng, thanh toán, lịch sử mã giảm giá
    // và đánh giá giữ nguyên. `userId` đã được kiểm tra là số nguyên dương ở controller.
    static async deleteAccount(actorId, userId) {
        if (userId === actorId) {
            throw new AppError('Không thể tự xóa tài khoản của chính mình!', 400);
        }

        const client = await pool.connect();
        try {
            await beginTransaction(client);
            // Khoá phiên trước (cùng thứ tự với đổi mật khẩu / liên kết Google) để thu hồi không sót token đang xoay vòng
            await RefreshToken.lockUser(client, userId);
            if (!await User.lockActiveForUpdate(client, userId)) {
                throw new AppError('Không tìm thấy người dùng', 404);
            }
            if (await User.countOpenOrders(client, userId) > 0) {
                throw new AppError('Người dùng còn đơn hàng đang xử lý. Hãy hoàn tất hoặc huỷ các đơn đó trước khi xoá tài khoản.', 400);
            }
            await User.anonymize(client, userId);
            await User.purgePersonalData(client, userId);
            await RefreshToken.revokeAllForUser(userId, 'account_deleted', client);
            await client.query('COMMIT');
            return { id: userId };
        } catch (err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }
    }
}

module.exports = UserService;
