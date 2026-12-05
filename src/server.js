// Kiểm tra cấu hình trước mọi thứ khác: thiếu biến bắt buộc thì dừng ngay (B53)
require('dotenv').config();
require('./config/env').assertEnv();

const app = require('./config/app');
const pool = require('./config/database');
const { runMigrations } = require('./config/migrate');
const OrderService = require('./services/orderService');
const { startEmailWorker } = require('./queues/emailWorker');

const PORT = process.env.PORT || 3000;

// B34: migration chạy XONG rồi mới nhận request. Lỗi (kể cả không kết nối được DB) → dừng tiến trình: Render đánh
// dấu deploy fail và giữ bản cũ đang chạy, không phục vụ request trên schema dở dang.
runMigrations({ pool })
    .then(startServer)
    .catch((err) => {
        console.error('❌ Không khởi động được: migration / kết nối Database lỗi:', err.message || err.code || err);
        process.exit(1);
    });

function startServer() {
    app.listen(PORT, () => {
        console.log(`🚀 Server đang chạy tại cổng ${PORT}`);
        console.log(`🌍 Môi trường: ${process.env.NODE_ENV}`);

        // Khởi chạy BullMQ Email Worker để xử lý gửi email ngầm
        try {
            startEmailWorker();
        } catch (err) {
            console.error('❌ Lỗi khởi động BullMQ Email Worker:', err.message);
        }

        // Thiết lập quét ngầm định kỳ mỗi 5 phút để hủy đơn hàng ONLINE hết hạn
        setInterval(() => {
            OrderService.checkAndCancelExpiredOrders()
                .then(count => {
                    if (count > 0) {
                        console.log(`🧹 Background Clean: Đã tự động hủy ${count} đơn hàng ONLINE hết hạn thanh toán.`);
                    }
                })
                .catch(err => {
                    console.error('❌ Lỗi quét hủy đơn hàng hết hạn ngầm:', err.message);
                });
        }, 5 * 60 * 1000);

        // Dọn refresh token hết hạn quá 1 ngày, mỗi giờ một lần (spec 002, research R11)
        const RefreshToken = require('./models/RefreshToken');
        setInterval(() => {
            RefreshToken.deleteExpired()
                .then(count => {
                    if (count > 0) console.log(`🧹 Background Clean: Đã xoá ${count} refresh token hết hạn.`);
                })
                .catch(err => console.error('❌ Lỗi dọn refresh token hết hạn:', err.message));
        }, 60 * 60 * 1000);
    });
}
