const { createClient } = require('redis');
require('dotenv').config();

let client = null;
let isConnected = false;

// Mọi họ key cache của app. Kết nối lại sau khi mất (B100) thì xoá hết các họ này trước khi đọc cache trở lại.
const CACHE_PATTERNS = ['books:*', 'categories:*'];

// B83: KHÔNG bao giờ bỏ cuộc (trả Error là client dừng hẳn → cache tắt tới lần deploy sau).
// Backoff tăng dần 0,5s → 1s → 1,5s… tới trần 30 giây.
function reconnectDelay(retries) {
    return Math.min((retries + 1) * 500, 30000);
}

// B100: lỗi thoáng qua (mạng chập, timeout) → thử lại tối đa 3 lần, nghỉ 100ms rồi 200ms.
const RETRY_ATTEMPTS = 3;
async function withRetry(label, fn) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await fn();
        } catch (err) {
            if (attempt >= RETRY_ATTEMPTS) throw err;
            console.error(`[Redis] ${label} lỗi lần ${attempt}, thử lại:`, err.message);
            await new Promise(r => setTimeout(r, 100 * attempt));
        }
    }
}

// Xoá theo mẫu bằng SCAN (không dùng KEYS: O(N) trên toàn keyspace, chặn mọi lệnh khác). Không xét isConnected:
// dùng cả lúc kết nối lại, khi cache còn đang tắt.
async function scanDelete(pattern) {
    let deleted = 0;
    for await (const batch of client.scanIterator({ MATCH: pattern, COUNT: 100 })) {
        const keys = Array.isArray(batch) ? batch : [batch];
        if (keys.length > 0) {
            deleted += await client.del(keys);
        }
    }
    return deleted;
}

// B100: lúc mất kết nối, các lần sửa dữ liệu bỏ qua bước xoá cache; Upstash lưu xuống đĩa nên key cũ còn nguyên.
// Kết nối lại → xoá hết cache của app rồi mới bật đọc cache, để không ai đọc trúng bản cũ.
async function onReady() {
    try {
        for (const pattern of CACHE_PATTERNS) {
            await withRetry(`Dọn cache "${pattern}" khi kết nối lại`, () => scanDelete(pattern));
        }
        console.log('✅ Redis: Sẵn sàng (đã dọn cache cũ).');
    } catch (err) {
        // Không dọn được vẫn bật cache (không để tắt vĩnh viễn); TTL 1 giờ là lưới an toàn cuối
        console.error('❌ Redis: Không dọn được cache cũ khi kết nối lại:', err.message);
    }
    // Có thể đã mất kết nối lại trong lúc dọn → chỉ bật khi client còn sẵn sàng
    isConnected = client.isReady;
}

if (process.env.REDIS_URL) {
    client = createClient({
        url: process.env.REDIS_URL,
        pingInterval: 30000, // Gửi lệnh PING mỗi 30 giây để giữ kết nối sống (chống timeout của Upstash)
        socket: {
            keepAlive: 15000, // Bật TCP Keep-Alive gửi gói tin sau mỗi 15 giây
            reconnectStrategy: reconnectDelay
        }
    });

    // B78(e): `connect` chỉ là socket đã mở; `ready` mới là sẵn sàng nhận lệnh
    client.on('ready', () => {
        onReady();
    });

    client.on('error', (err) => {
        isConnected = false;
        console.error('❌ Redis: Lỗi kết nối:', err.message);
    });

    client.on('reconnecting', () => {
        isConnected = false;
    });

    client.on('end', () => {
        isConnected = false;
    });

    // Kết nối bất đồng bộ, catch lỗi để không gây sập ứng dụng (Graceful Fallback)
    client.connect().catch((err) => {
        isConnected = false;
        console.error('❌ Redis: Không thể kết nối tới server:', err.message);
    });
} else {
    console.warn('⚠️ Cảnh báo: Biến môi trường REDIS_URL không được cấu hình. Bộ nhớ đệm Caching sẽ bị vô hiệu hóa.');
}

/**
 * Lấy dữ liệu cache và parse JSON tự động
 * @param {string} key 
 * @returns {Promise<any|null>} Dữ liệu đã parse hoặc null nếu không tồn tại/lỗi
 */
async function getCache(key) {
    if (!isConnected || !client) return null;
    try {
        const value = await client.get(key);
        return value ? JSON.parse(value) : null;
    } catch (err) {
        console.error(`[Redis Get Error] Key: ${key}`, err.message);
        return null;
    }
}

/**
 * Lưu dữ liệu vào cache dưới dạng JSON string
 * @param {string} key 
 * @param {any} value Dữ liệu cần cache (Object, Array, Primitive)
 * @param {number} ttlSeconds Thời gian sống (mặc định 1 giờ = 3600s)
 * @returns {Promise<boolean>}
 */
async function setCache(key, value, ttlSeconds = 3600) {
    if (!isConnected || !client) return false;
    try {
        const stringVal = JSON.stringify(value);
        if (ttlSeconds) {
            await client.setEx(key, ttlSeconds, stringVal);
        } else {
            await client.set(key, stringVal);
        }
        return true;
    } catch (err) {
        console.error(`[Redis Set Error] Key: ${key}`, err.message);
        return false;
    }
}

/**
 * Xóa một key cụ thể khỏi cache
 * @param {string} key 
 * @returns {Promise<boolean>}
 */
async function delCache(key) {
    if (!isConnected || !client) return false;
    try {
        await withRetry(`Xoá key "${key}"`, () => client.del(key));
        return true;
    } catch (err) {
        console.error(`[Redis Del Error] Key: ${key}`, err.message);
        return false;
    }
}

/**
 * Xóa danh sách key khớp với mẫu (Pattern)
 * @param {string} pattern Ví dụ: 'books:*' hoặc 'categories:*'
 * @returns {Promise<boolean>}
 */
async function clearCachePattern(pattern) {
    if (!isConnected || !client) return false;
    try {
        const deleted = await withRetry(`Xoá mẫu "${pattern}"`, () => scanDelete(pattern));
        if (deleted > 0) {
            console.log(`🧹 Redis: Đã xóa ${deleted} keys khớp mẫu "${pattern}"`);
        }
        return true;
    } catch (err) {
        console.error(`[Redis Clear Pattern Error] Pattern: ${pattern}`, err.message);
        return false;
    }
}

// Xoá cache danh sách/chi tiết sách khi dữ liệu sách đổi (tên, giá, danh mục, ảnh...). Tồn kho KHÔNG nằm trong cache
// (B78, ghép mới trong bookController) nên đơn hàng / chỉnh kho không cần gọi hàm này.
// Gọi SAU COMMIT: gọi trước COMMIT thì một request khác có thể kịp ghi lại cache bằng dữ liệu cũ.
function invalidateBookCache() {
    return clearCachePattern('books:*');
}

module.exports = {
    client,
    isConnected: () => isConnected,
    reconnectDelay,
    getCache,
    setCache,
    delCache,
    clearCachePattern,
    invalidateBookCache
};
