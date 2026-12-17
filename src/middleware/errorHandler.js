// Xử lý lỗi tập trung cho toàn bộ API (spec 001, contracts/error-response.md).
const crypto = require('crypto');
const AppError = require('../utils/AppError');

const SYSTEM_ERROR_MESSAGE = 'Đã xảy ra lỗi hệ thống. Vui lòng thử lại sau.';
const DB_BUSY_MESSAGE = 'Hệ thống đang bận, vui lòng thử lại sau ít giây.';

// 55P03 lock_not_available (lock_timeout), 57014 query_canceled (statement_timeout), pg-pool chờ kết nối quá
// connectionTimeoutMillis (không có mã lỗi, chỉ có message)
function isDbBusy(err) {
    return err.code === '55P03' || err.code === '57014'
        || /timeout exceeded when trying to connect/i.test(String(err.message));
}

// Đường dẫn /api/... không khớp route nào
function notFound(req, res) {
    res.status(404).json({ error: 'Không tìm thấy đường dẫn API.' });
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
    if (res.headersSent) {
        return next(err);
    }

    if (err instanceof AppError) {
        const body = { error: err.message };
        if (err.code) body.code = err.code;
        return res.status(err.statusCode).json(body);
    }

    // body-parser: nội dung JSON sai cú pháp
    if (err.type === 'entity.parse.failed') {
        return res.status(400).json({ error: 'Dữ liệu gửi lên không đúng định dạng JSON.' });
    }

    // Dữ liệu trùng (unique), không lộ tên ràng buộc. 409 Conflict (B15: trước đây 400).
    // 23505: mã của PostgreSQL (qua pg); P2002: Prisma bọc cùng lỗi đó thành mã riêng
    if (err.code === '23505' || err.code === 'P2002') {
        return res.status(409).json({ error: 'Dữ liệu này đã tồn tại.' });
    }

    // B106: hết thời gian chờ ở DB (khoá bị giữ lâu, câu lệnh quá lâu, pool hết kết nối) — tạm thời, thử lại được
    if (isDbBusy(err)) {
        console.error(`[db busy] ${req.method} ${req.originalUrl}: ${err.code || ''} ${err.message}`);
        res.set('Retry-After', '2');
        return res.status(503).json({ error: DB_BUSY_MESSAGE, code: 'DB_BUSY' });
    }

    // Dùng mã request của log truy cập (B61) để tra từ errorId khách báo ra dòng log của request đó
    const errorId = req.id || crypto.randomUUID();
    console.error(`[error ${errorId}] ${req.method} ${req.originalUrl}: ${err.message}`, err.stack);

    const body = { error: SYSTEM_ERROR_MESSAGE, errorId };
    if (process.env.NODE_ENV === 'development') {
        body.detail = err.message;
    }
    res.status(500).json(body);
}

module.exports = { notFound, errorHandler, SYSTEM_ERROR_MESSAGE, DB_BUSY_MESSAGE };
