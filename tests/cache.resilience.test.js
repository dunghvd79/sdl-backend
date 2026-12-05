// B83: client Redis không bao giờ bỏ cuộc kết nối lại (backoff tăng dần có trần).
// B100: xoá cache lỗi thoáng qua → thử lại; Redis mất kết nối lúc ghi DB (bước xoá bị bỏ qua) → khi kết nối lại
// (sự kiện `ready`) xoá hết cache sách / danh mục TRƯỚC khi cho đọc cache trở lại.
// B78(e): `isConnected` bật ở `ready` (sẵn sàng nhận lệnh), không phải `connect` (mới mở socket).
const redis = require('../src/config/redis');
const { closeAll } = require('./helpers/db');

const { client } = redis;

async function waitFor(check, ms = 5000) {
    const start = Date.now();
    while (!check()) {
        if (Date.now() - start > ms) throw new Error('Hết thời gian chờ');
        await new Promise(r => setTimeout(r, 20));
    }
}

beforeAll(async () => {
    await waitFor(() => redis.isConnected());
});

afterAll(async () => {
    await closeAll();
});

beforeEach(async () => {
    await client.flushDb();
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe('B83: chiến lược kết nối lại', () => {
    test('không bao giờ trả Error (không bỏ cuộc), kể cả sau rất nhiều lần thử', () => {
        for (const retries of [0, 1, 20, 21, 100, 10000]) {
            const delay = redis.reconnectDelay(retries);
            expect(typeof delay).toBe('number');
            expect(delay).toBeGreaterThan(0);
        }
    });

    test('backoff tăng dần và có trần 30 giây', () => {
        expect(redis.reconnectDelay(1)).toBeLessThan(redis.reconnectDelay(10));
        expect(redis.reconnectDelay(10000)).toBeLessThanOrEqual(30000);
    });
});

describe('B100: xoá cache lỗi thoáng qua → thử lại', () => {
    test('DEL lỗi 1 lần → thử lại và vẫn xoá được, trả true', async () => {
        await client.set('books:detail:1', 'cu');
        const realDel = client.del.bind(client);
        jest.spyOn(client, 'del')
            .mockImplementationOnce(() => Promise.reject(new Error('ECONNRESET giả')))
            .mockImplementation(realDel);
        jest.spyOn(console, 'error').mockImplementation(() => {});

        await expect(redis.invalidateBookCache()).resolves.toBe(true);
        expect(await client.exists('books:detail:1')).toBe(0);
    });

    test('delCache lỗi 1 lần → thử lại và xoá được', async () => {
        await client.set('categories:all', 'cu');
        const realDel = client.del.bind(client);
        jest.spyOn(client, 'del')
            .mockImplementationOnce(() => Promise.reject(new Error('timeout giả')))
            .mockImplementation(realDel);
        jest.spyOn(console, 'error').mockImplementation(() => {});

        await expect(redis.delCache('categories:all')).resolves.toBe(true);
        expect(await client.exists('categories:all')).toBe(0);
    });

    test('lỗi mãi → bỏ sau số lần thử có hạn, trả false, không treo', async () => {
        const delSpy = jest.spyOn(client, 'del').mockRejectedValue(new Error('hỏng hẳn'));
        jest.spyOn(console, 'error').mockImplementation(() => {});
        await client.set('categories:all', 'cu');

        await expect(redis.delCache('categories:all')).resolves.toBe(false);
        expect(delSpy).toHaveBeenCalledTimes(3);
    });
});

describe('B100 + B78(e): kết nối lại thì xoá cache cũ trước khi dùng lại', () => {
    test('mất kết nối lúc sửa sách (bước xoá bị bỏ qua) → khi `ready` thì xoá books:* và categories:*, rồi mới bật cache', async () => {
        await client.set('books:all:x', 'cu');
        await client.set('books:detail:7', 'cu');
        await client.set('categories:all', 'cu');
        await client.set('khac:giu-nguyen', '1');
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(console, 'log').mockImplementation(() => {});

        client.emit('error', new Error('mất kết nối giả'));
        expect(redis.isConnected()).toBe(false);
        // Lúc này admin sửa sách: bước xoá cache bị bỏ qua
        await expect(redis.invalidateBookCache()).resolves.toBe(false);
        expect(await client.exists('books:detail:7')).toBe(1);
        // Không đọc cache khi chưa sẵn sàng
        await expect(redis.getCache('books:detail:7')).resolves.toBeNull();

        client.emit('ready');
        await waitFor(() => redis.isConnected());

        expect(await client.exists('books:all:x')).toBe(0);
        expect(await client.exists('books:detail:7')).toBe(0);
        expect(await client.exists('categories:all')).toBe(0);
        expect(await client.exists('khac:giu-nguyen')).toBe(1);
    });

    test('sự kiện `connect` (mới mở socket) chưa bật cache — phải chờ `ready`', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(console, 'log').mockImplementation(() => {});
        client.emit('error', new Error('mất kết nối giả'));

        client.emit('connect');
        expect(redis.isConnected()).toBe(false);

        client.emit('ready');
        await waitFor(() => redis.isConnected());
    });
});
