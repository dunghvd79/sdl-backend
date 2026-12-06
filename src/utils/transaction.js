// B106: mở transaction nghiệp vụ kèm giới hạn thời gian chờ.
// Deadlock thì Postgres tự phát hiện và huỷ một bên (40P01) — thứ timeout chặn là CHỜ QUÁ LÂU: một transaction giữ
// khoá lâu bất thường (vd gọi API ngoài khi đang khoá, B103) thì request khác chờ khoá vô hạn, giữ kết nối pool.
// - lock_timeout: chờ một khoá quá lâu → lỗi 55P03 → errorHandler trả 503 "hệ thống đang bận".
// - statement_timeout: một câu lệnh chạy quá lâu → lỗi 57014 → 503.
// SET LOCAL chỉ có hiệu lực tới COMMIT/ROLLBACK → an toàn qua pooler Neon (PgBouncer chế độ transaction), không
// để lại cấu hình trên kết nối dùng chung. Không dùng idle_in_transaction_session_timeout: server cắt kết nối
// đang được mượn khỏi pool → pg phát 'error' trên client không ai nghe → sập tiến trình.
function positiveInt(value, fallback) {
    const n = Number(value);
    return Number.isInteger(n) && n > 0 ? n : fallback;
}

const LOCK_TIMEOUT_MS = positiveInt(process.env.DB_LOCK_TIMEOUT_MS, 5000);
const STATEMENT_TIMEOUT_MS = positiveInt(process.env.DB_STATEMENT_TIMEOUT_MS, 15000);

// Một lượt gửi (giao thức simple query cho phép nhiều câu khi không có tham số); hai số đã được kiểm là số nguyên
async function beginTransaction(client) {
    await client.query(
        `BEGIN; SET LOCAL lock_timeout = ${LOCK_TIMEOUT_MS}; SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`
    );
}

module.exports = { beginTransaction, LOCK_TIMEOUT_MS, STATEMENT_TIMEOUT_MS };
