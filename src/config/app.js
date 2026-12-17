const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const helmet = require('helmet');
const { sanitizeMiddleware } = require('../middleware/sanitize');
require('dotenv').config();

const path = require('path');

const app = express();
app.set('trust proxy', 1); // Tin tưởng reverse proxy của Render để lấy IP thực cho rate limiter

// 0. Log truy cập (B61): gắn đầu tiên để ghi cả request bị CORS / rate limit / lỗi chặn lại. Tắt khi chạy test.
const { createAccessLog } = require('../middleware/accessLog');
app.use('/api', createAccessLog({ enabled: process.env.NODE_ENV !== 'test' }));

// 1. Tích hợp Helmet bảo mật HTTP Headers (Cho phép load tài nguyên ảnh tĩnh từ port khác)
app.use(helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" }
}));

// 2. Middleware cơ bản
// CORS (spec 002): chỉ giao diện được phép mới gửi kèm cookie phiên. Request không có Origin
// (PayOS webhook, curl, server-to-server) vẫn được xử lý bình thường.
const { isAllowedOrigin } = require('../utils/authTokens');
app.use(cors({
    origin: (origin, callback) => callback(null, !origin || isAllowedOrigin(origin)),
    credentials: true,
    // Trình duyệt nhớ kết quả preflight 10 phút (mặc định Chrome chỉ 5 giây) → bớt một vòng OPTIONS trước hầu hết
    // request có Authorization
    maxAge: 600
}));
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

// 3. Giới hạn tần suất (spec 004): hạn mức chung theo tài khoản/IP ở đây; giới hạn theo chức năng
// (đăng nhập, quên mật khẩu, đặt hàng, ghi dữ liệu...) gắn ở từng route — xem src/middleware/rateLimits.js
const { apiLimiter } = require('../middleware/rateLimits');
app.use('/api/', apiLimiter);

// 4. Lọc mã độc XSS đầu vào trong req.body
app.use(sanitizeMiddleware);

// Serve static files (ảnh bìa đã upload)
app.use('/uploads', express.static(path.join(__dirname, '../../public/uploads')));

// ĐĂNG KÝ ROUTES CỦA DỰ ÁN Ở ĐÂY
app.use('/api/auth', require('../routes/auth'));
app.use('/api/users', require('../routes/users'));
app.use('/api/admin', require('../routes/admin'));
app.use('/api/books', require('../routes/books'));         // route của book
app.use('/api/categories', require('../routes/categories')); // route của category
app.use('/api/cart', require('../routes/cart'));         // route của giỏ hàng
app.use('/api/orders', require('../routes/orders'));     // route của đơn hàng
app.use('/api/payments', require('../routes/payments')); // route của thanh toán
app.use('/api/ai', require('../routes/ai'));             // ✅ route của AI
app.use('/api/inventory', require('../routes/inventory')); // ✅ route quản lý kho (Admin/Curator)
app.use('/api/coupons', require('../routes/coupons'));     // ✅ route mã giảm giá
app.use('/api/upload', require('../routes/upload'));       // ✅ route upload ảnh bìa
app.use('/api/wishlists', require('../routes/wishlists'));   // ✅ route danh sách yêu thích
app.use('/api/notifications', require('../routes/notifications')); // ✅ route trung tâm thông báo
app.use('/api/articles', require('../routes/articles'));         // ✅ route của bài viết (CMS)



// API kiểm tra server sống hay chết
app.get('/api/health', (req, res) => {
    res.status(200).json({ 
        status: 'ok', 
        message: 'Hệ thống Backend SDL đang chạy mượt mà!',
        aiServiceUrl: process.env.AI_SERVICE_URL || 'not set'
    });
});

// Xử lý lỗi tập trung: /api không khớp route → 404 JSON; mọi lỗi → errorHandler (spec 001)
const { notFound, errorHandler } = require('../middleware/errorHandler');
app.use('/api', notFound);
app.use(errorHandler);

module.exports = app;