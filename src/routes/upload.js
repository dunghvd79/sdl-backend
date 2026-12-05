const express = require('express');
const multer = require('multer');
const { verifyToken, requireRole } = require('../middleware/auth');
const AppError = require('../utils/AppError');
const { uploadCover } = require('../services/imageStorage');

const rl = require('../middleware/rateLimits');

const router = express.Router();

// ─── Cấu hình Multer: giữ file trong bộ nhớ rồi đẩy lên Cloudinary ───────────
// B14: KHÔNG lưu xuống đĩa — đĩa của Render bị xoá mỗi lần deploy/restart nên ảnh sẽ mất.
// Ảnh tối đa 5MB nên giữ trong RAM là an toàn.
const storage = multer.memoryStorage();

// Kiểm tra loại file (chỉ chấp nhận ảnh)
const fileFilter = (req, file, cb) => {
    const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif'];
    if (allowedTypes.includes(file.mimetype)) {
        cb(null, true);
    } else {
        cb(new AppError('Chỉ chấp nhận file ảnh (JPEG, PNG, WEBP, GIF)', 400), false);
    }
};

const upload = multer({
    storage,
    fileFilter,
    limits: {
        fileSize: 5 * 1024 * 1024, // Tối đa 5MB
    }
});

// ─── Route: POST /api/upload/cover ──────────────────────────────────────────
// Chỉ Admin và Curator mới được upload
router.post('/cover', verifyToken, requireRole(['ADMIN', 'CURATOR']), rl.writeLimiter, upload.single('cover'), async (req, res, next) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'Không tìm thấy file ảnh trong request' });
        }

        // Loại ảnh gửi đi lấy theo MIME đã qua fileFilter, KHÔNG theo tên file client gửi (B10).
        // URL trả về là https tuyệt đối; frontend (getImageUrl) dùng thẳng, ảnh cũ /uploads/... vẫn hiển thị được.
        const { url, publicId } = await uploadCover(req.file.buffer, req.file.mimetype);

        res.status(200).json({
            message: 'Upload ảnh bìa thành công!',
            data: {
                url,
                filename: publicId,
                size: req.file.size,
                mimetype: req.file.mimetype
            }
        });
    } catch (err) {
        next(err);
    }
});

// ─── Middleware xử lý lỗi Multer ────────────────────────────────────────────
// Chỉ xử lý lỗi của multer; lỗi nghiệp vụ (AppError) và lỗi hệ thống đi tiếp tới errorHandler chung.
router.use((err, req, res, next) => {
    if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).json({ error: 'File ảnh quá lớn! Tối đa 5MB.' });
    }
    if (err instanceof multer.MulterError) {
        return res.status(400).json({ error: 'File tải lên không hợp lệ.' });
    }
    next(err);
});

module.exports = router;
