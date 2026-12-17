// B61: log truy cập — mỗi request /api ghi một dòng khi trả xong (trừ CORS preflight OPTIONS thành công):
//   [access] <mã request> <METHOD> <đường dẫn> <mã trả về> <thời gian>ms [user=<id>]
// KHÔNG ghi body, header Authorization, cookie, IP; giá trị tham số nhạy cảm trên URL thay bằng ***.
// Mã request trả về header X-Request-Id và errorHandler dùng nó làm errorId → từ mã lỗi khách báo tra ra dòng log.
const crypto = require('crypto');

// Tên tham số chứa bí mật (token đặt lại mật khẩu, chữ ký thanh toán...) — so khớp không phân biệt hoa thường
const SENSITIVE_PARAM = /token|pass|secret|signature|key|credential/i;
// Render gọi /api/health liên tục để kiểm tra dịch vụ sống → bỏ qua cho đỡ nhiễu
const SKIP_PATHS = new Set(['/api/health']);

function redactUrl(originalUrl) {
    const q = originalUrl.indexOf('?');
    if (q === -1) return originalUrl;
    const params = originalUrl.slice(q + 1).split('&').map((pair) => {
        const eq = pair.indexOf('=');
        if (eq === -1) return pair;
        const name = pair.slice(0, eq);
        let decoded = name;
        try { decoded = decodeURIComponent(name); } catch { /* giữ nguyên tên */ }
        return SENSITIVE_PARAM.test(decoded) ? `${name}=***` : pair;
    });
    return `${originalUrl.slice(0, q)}?${params.join('&')}`;
}

function createAccessLog({ log = console.log, enabled = true } = {}) {
    return function accessLog(req, res, next) {
        req.id = crypto.randomUUID();
        res.setHeader('X-Request-Id', req.id);

        const pathOnly = req.originalUrl.split('?')[0];
        if (!enabled || SKIP_PATHS.has(pathOnly)) return next();

        const start = process.hrtime.bigint();
        res.on('finish', () => {
            // CORS preflight thành công: trình duyệt tự gửi, không phải request của người dùng → bỏ cho đỡ nhiễu.
            // Bị từ chối (>= 400) thì vẫn ghi để thấy lỗi CORS.
            if (req.method === 'OPTIONS' && res.statusCode < 400) return;
            const ms = Number(process.hrtime.bigint() - start) / 1e6;
            const user = req.user && req.user.id ? ` user=${req.user.id}` : '';
            log(`[access] ${req.id} ${req.method} ${redactUrl(req.originalUrl)} ${res.statusCode} ${ms.toFixed(1)}ms${user}`);
        });
        next();
    };
}

module.exports = { createAccessLog, redactUrl };
