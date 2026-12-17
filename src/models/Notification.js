// Thông báo của người dùng — đọc / đánh dấu đã đọc bằng Prisma (thay SQL trong controller, B107).
// TẠO và XOÁ thông báo vẫn bằng `pg`, vì chúng nằm trong transaction pg của luồng khác (không trộn được với Prisma):
//   - orderService: tạo thông báo khi đơn đổi trạng thái — đơn rollback thì thông báo cũng phải rollback
//   - User.purgePersonalData: xoá thông báo khi xoá tài khoản
const prisma = require('../config/prisma');

const NOT_FOUND = 'P2025'; // Prisma: update/delete không tìm thấy dòng nào khớp điều kiện

const LIST_FIELDS = { id: true, title: true, content: true, type: true, is_read: true, created_at: true };

class Notification {
    // Mới nhất trước. `select` chọn đúng cột trả ra (như liệt kê cột trong SELECT).
    static listForUser(userId) {
        return prisma.notifications.findMany({
            where: { user_id: userId },
            orderBy: { created_at: 'desc' },
            select: LIST_FIELDS,
        });
    }

    // Đánh dấu một thông báo là đã đọc — CHỈ khi nó thuộc về user này. Trả bản ghi sau cập nhật, hoặc null.
    // `update` cần điều kiện có khoá duy nhất (id); thêm user_id vào cùng `where` để không sửa được thông báo
    // của người khác. Không có dòng nào khớp → Prisma ném P2025 (khác `pg`: UPDATE 0 dòng không phải lỗi).
    static async markRead(userId, id) {
        if (!Number.isSafeInteger(id) || id <= 0) return null;
        try {
            return await prisma.notifications.update({
                where: { id, user_id: userId },
                data: { is_read: true },
            });
        } catch (err) {
            if (err.code === NOT_FOUND) return null;
            throw err;
        }
    }

    // `updateMany`: một câu UPDATE ... WHERE user_id = $1, trả { count } (số dòng đã sửa), không trả bản ghi
    static async markAllRead(userId) {
        const { count } = await prisma.notifications.updateMany({
            where: { user_id: userId, is_read: false },
            data: { is_read: true },
        });
        return count;
    }
}

module.exports = Notification;
