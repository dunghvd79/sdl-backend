// Test mô tả hành vi upload ảnh bìa (multer), làm lưới an toàn khi nâng cấp thư viện.
// B14: ảnh lưu trên Cloudinary (service imageStorage, mock ở đây), KHÔNG ghi xuống đĩa Render.
jest.mock('../src/services/imageStorage', () => ({ uploadCover: jest.fn() }));
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const AppError = require('../src/utils/AppError');
const { uploadCover } = require('../src/services/imageStorage');
const app = require('../src/config/app');
const { resetDb, createUser, closeAll } = require('./helpers/db');

const UPLOAD_DIR = path.join(__dirname, '../public/uploads/covers');
// PNG 1x1 hợp lệ
const PNG_1X1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64'
);

const CLOUD_URL = 'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto/v1/pigeon-bookstore/covers/abc';

function filesOnDisk() {
    return fs.existsSync(UPLOAD_DIR) ? fs.readdirSync(UPLOAD_DIR).length : 0;
}

afterAll(async () => {
    await closeAll();
});

async function loginAs(role) {
    const user = await createUser({ email: `${role.toLowerCase()}@test.vn`, role });
    const res = await request(app).post('/api/auth/login').set('Origin', 'http://localhost:5173').send({ email: user.email, password: user.password });
    return { Authorization: `Bearer ${res.body.token}` };
}

describe('POST /api/upload/cover', () => {
    beforeEach(async () => {
        await resetDb();
        uploadCover.mockReset();
        uploadCover.mockResolvedValue({ url: CLOUD_URL, publicId: 'pigeon-bookstore/covers/abc' });
    });

    test('admin upload ảnh PNG → gửi đúng nội dung file lên nơi lưu ảnh, trả URL https, không ghi đĩa', async () => {
        const auth = await loginAs('ADMIN');
        const before = filesOnDisk();

        const res = await request(app)
            .post('/api/upload/cover')
            .set(auth)
            .attach('cover', PNG_1X1, { filename: 'bia.png', contentType: 'image/png' });

        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({
            url: CLOUD_URL,
            filename: 'pigeon-bookstore/covers/abc',
            size: PNG_1X1.length,
            mimetype: 'image/png'
        });
        const [buffer, mimetype] = uploadCover.mock.calls[0];
        expect(Buffer.compare(buffer, PNG_1X1)).toBe(0);
        expect(mimetype).toBe('image/png');
        expect(filesOnDisk()).toBe(before);
    });

    test('chưa cấu hình nơi lưu ảnh → 503 kèm mã UPLOAD_NOT_CONFIGURED (tiếng Việt)', async () => {
        const auth = await loginAs('ADMIN');
        uploadCover.mockRejectedValue(new AppError('Chưa cấu hình nơi lưu ảnh nên chưa tải ảnh lên được. Vui lòng liên hệ quản trị viên.', 503, 'UPLOAD_NOT_CONFIGURED'));

        const res = await request(app)
            .post('/api/upload/cover')
            .set(auth)
            .attach('cover', PNG_1X1, { filename: 'bia.png', contentType: 'image/png' });

        expect(res.status).toBe(503);
        expect(res.body).toEqual({ error: expect.stringContaining('Chưa cấu hình nơi lưu ảnh'), code: 'UPLOAD_NOT_CONFIGURED' });
    });

    test('file quá 5MB → 400, không gửi lên nơi lưu ảnh', async () => {
        const auth = await loginAs('ADMIN');

        const res = await request(app)
            .post('/api/upload/cover')
            .set(auth)
            .attach('cover', Buffer.alloc(5 * 1024 * 1024 + 1), { filename: 'to.png', contentType: 'image/png' });

        expect(res.status).toBe(400);
        expect(res.body.error).toContain('Tối đa 5MB');
        expect(uploadCover).not.toHaveBeenCalled();
    });

    test('file không phải ảnh bị từ chối với 400', async () => {
        const auth = await loginAs('ADMIN');

        const res = await request(app)
            .post('/api/upload/cover')
            .set(auth)
            .attach('cover', Buffer.from('hello'), { filename: 'note.txt', contentType: 'text/plain' });

        expect(res.status).toBe(400);
        expect(res.body.error).toContain('Chỉ chấp nhận file ảnh');
        expect(uploadCover).not.toHaveBeenCalled();
    });

    test('không gửi file thì trả 400', async () => {
        const auth = await loginAs('ADMIN');

        const res = await request(app).post('/api/upload/cover').set(auth);

        expect(res.status).toBe(400);
    });

    test('khách hàng thường không được upload', async () => {
        const auth = await loginAs('CUSTOMER');

        const res = await request(app)
            .post('/api/upload/cover')
            .set(auth)
            .attach('cover', PNG_1X1, { filename: 'bia.png', contentType: 'image/png' });

        expect(res.status).toBe(403);
        expect(uploadCover).not.toHaveBeenCalled();
    });
});
