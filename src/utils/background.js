// Việc chạy nền sau khi đã trả response (vd quên mật khẩu — B31: trả lời ngay để email có / không có tài khoản
// phản hồi nhanh như nhau). Lỗi chỉ ghi log, không bao giờ thành unhandled rejection.
const pending = new Set();

function runInBackground(label, fn) {
    const task = Promise.resolve()
        .then(fn)
        .catch((err) => console.error(`❌ [background] ${label}:`, err && err.message))
        .finally(() => pending.delete(task));
    pending.add(task);
}

// Chờ mọi việc nền đang chạy xong (test dùng để kiểm tra kết quả sau khi API đã trả lời)
async function settleBackground() {
    while (pending.size > 0) {
        await Promise.all([...pending]);
    }
}

module.exports = { runInBackground, settleBackground };
