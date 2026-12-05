// B14: lưu ảnh upload trên Cloudinary. Đĩa của Render bị xoá mỗi lần deploy / restart nên ảnh lưu ở
// public/uploads mất dần (chỉ ảnh đã commit vào repo còn lại).
// Cấu hình đọc lúc gọi: thiếu biến → tính năng upload tắt (503), server vẫn chạy (constitution V, như Google login).
const { v2: cloudinary } = require('cloudinary');
const AppError = require('../utils/AppError');

const REQUIRED_VARS = ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'];
const DEFAULT_FOLDER = 'pigeon-bookstore';
// Định dạng Cloudinary chấp nhận — lớp chặn thứ hai sau fileFilter của multer (kiểm theo nội dung thật của file)
const ALLOWED_FORMATS = ['jpg', 'png', 'webp', 'gif'];
// Ảnh quá to thu về rộng tối đa 1200px lúc lưu (crop "limit": không phóng to ảnh nhỏ, giữ tỉ lệ)
const STORE_TRANSFORMATION = [{ width: 1200, crop: 'limit' }];
// URL trả về: Cloudinary tự chọn định dạng (WebP/AVIF) và mức nén hợp với trình duyệt
const DELIVERY_TRANSFORMATION = [{ fetch_format: 'auto', quality: 'auto' }];
// Mặc định SDK chờ 60 giây; Cloudinary treo thì giữ ~15MB RAM / request quá lâu trên instance nhỏ của Render
const UPLOAD_TIMEOUT_MS = 20000;

function isBlank(value) {
    return typeof value !== 'string' || value.trim() === '';
}

// Tên các biến cấu hình còn thiếu (dùng chung với cảnh báo lúc khởi động trong config/env.js)
function missingConfig(env = process.env) {
    return REQUIRED_VARS.filter(name => isBlank(env[name]));
}

/**
 * Tải ảnh bìa (buffer từ multer memoryStorage) lên Cloudinary.
 * @returns {Promise<{ url: string, publicId: string }>} url https dùng thẳng làm cover_url / image_url
 */
async function uploadCover(buffer, mimetype) {
    if (missingConfig().length > 0) {
        throw new AppError('Chưa cấu hình nơi lưu ảnh nên chưa tải ảnh lên được. Vui lòng liên hệ quản trị viên.', 503, 'UPLOAD_NOT_CONFIGURED');
    }
    cloudinary.config({
        cloud_name: process.env.CLOUDINARY_CLOUD_NAME.trim(),
        api_key: process.env.CLOUDINARY_API_KEY.trim(),
        api_secret: process.env.CLOUDINARY_API_SECRET.trim(),
        secure: true
    });

    const folder = `${(process.env.CLOUDINARY_FOLDER || '').trim() || DEFAULT_FOLDER}/covers`;
    let result;
    try {
        // 'image/jpg' không phải MIME chuẩn → đổi về image/jpeg cho data URI
        const type = mimetype === 'image/jpg' ? 'image/jpeg' : mimetype;
        result = await cloudinary.uploader.upload(`data:${type};base64,${buffer.toString('base64')}`, {
            folder,
            resource_type: 'image',
            allowed_formats: ALLOWED_FORMATS,
            transformation: STORE_TRANSFORMATION,
            timeout: UPLOAD_TIMEOUT_MS
        });
    } catch (err) {
        // Chỉ ghi mã + thông điệp của Cloudinary, không bao giờ in cấu hình (có api_secret)
        console.error('❌ [Cloudinary] Upload ảnh lỗi:', err && err.http_code, err && err.message);
        // 400: Cloudinary từ chối chính file (ảnh hỏng, rỗng, định dạng thật không cho phép) → thử lại cũng vô ích
        if (err && err.http_code === 400) {
            throw new AppError('File không phải ảnh hợp lệ hoặc bị hỏng. Vui lòng chọn ảnh khác (JPEG, PNG, WEBP, GIF).', 400, 'UPLOAD_INVALID_IMAGE');
        }
        // Còn lại (sai khoá, hết hạn mức, timeout, sự cố phía Cloudinary) → lỗi tạm thời của hệ thống
        throw new AppError('Không tải ảnh lên được, vui lòng thử lại sau.', 503, 'UPLOAD_UNAVAILABLE');
    }

    const url = cloudinary.url(result.public_id, {
        secure: true,
        version: result.version,
        urlAnalytics: false, // không gắn tham số theo dõi ?_a=... vào URL lưu trong DB
        transformation: DELIVERY_TRANSFORMATION
    });
    return { url, publicId: result.public_id };
}

module.exports = { uploadCover, missingConfig };
