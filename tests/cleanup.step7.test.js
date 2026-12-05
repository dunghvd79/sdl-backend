// Bước 7 lộ trình (backlog B8, B9, B10): gỡ route giả lập/hỏng, upload không tin đuôi file của client.
// B14: ảnh lưu trên Cloudinary (mock service) — kiểm rằng loại ảnh gửi đi lấy theo MIME đã lọc, không theo tên file.
jest.mock('../src/services/imageStorage', () => ({ uploadCover: jest.fn() }));
const request = require('supertest');
const { uploadCover } = require('../src/services/imageStorage');
const app = require('../src/config/app');
const { resetDb, closeAll } = require('./helpers/db');
const { loginAs } = require('./helpers/fixtures');

const PNG_1X1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64'
);
afterAll(async () => {
    await closeAll();
});

beforeAll(async () => {
    await resetDb();
});

describe('B8: trang thanh toán giả lập không còn trên server', () => {
    test('/mock-gateway không còn phản hồi HTML chèn tham số', async () => {
        const res = await request(app).get('/mock-gateway?orderId=%3Cscript%3Ealert(1)%3C%2Fscript%3E&amount=1');

        expect(res.status).toBe(404);
        expect(res.text).not.toContain('<script>alert(1)</script>');
    });
});

describe('B9: route webhook hỏng đã được gỡ', () => {
    test('POST /api/payments/webhook → 404 thay vì 500', async () => {
        const res = await request(app).post('/api/payments/webhook').send({});

        expect(res.status).toBe(404);
    });
});

describe('B10 (sau B14): loại ảnh gửi lên Cloudinary lấy theo MIME đã lọc, không theo tên file client gửi', () => {
    test('tên file .html nhưng nội dung ảnh PNG → gửi đi như image/png', async () => {
        const { auth } = await loginAs('ADMIN');
        uploadCover.mockResolvedValue({ url: 'https://res.cloudinary.com/demo/image/upload/v1/c/x', publicId: 'c/x' });

        const res = await request(app)
            .post('/api/upload/cover')
            .set(auth)
            .attach('cover', PNG_1X1, { filename: 'evil.html', contentType: 'image/png' });

        expect(res.status).toBe(200);
        expect(uploadCover).toHaveBeenCalledWith(expect.any(Buffer), 'image/png');
        expect(res.body.data.url).not.toMatch(/\.html/);
    });
});
