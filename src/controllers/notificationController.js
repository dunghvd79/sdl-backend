const Notification = require('../models/Notification');

class NotificationController {
    // GET /api/notifications
    static async getMyNotifications(req, res, next) {
        try {
            const notifications = await Notification.listForUser(req.user.id);
            res.status(200).json({ data: notifications });
        } catch (error) {
            next(error);
        }
    }

    // PUT /api/notifications/:id/read
    static async markAsRead(req, res, next) {
        try {
            const notification = await Notification.markRead(req.user.id, Number(req.params.id));

            if (!notification) {
                return res.status(404).json({ error: 'Không tìm thấy thông báo!' });
            }

            res.status(200).json({
                message: 'Đã đánh dấu thông báo là đã đọc!',
                data: notification
            });
        } catch (error) {
            next(error);
        }
    }

    // PUT /api/notifications/read-all
    static async markAllAsRead(req, res, next) {
        try {
            await Notification.markAllRead(req.user.id);

            res.status(200).json({
                message: 'Đã đánh dấu tất cả thông báo là đã đọc!'
            });
        } catch (error) {
            next(error);
        }
    }
}

module.exports = NotificationController;
