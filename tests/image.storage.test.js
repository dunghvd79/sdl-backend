// B14: ảnh bìa lưu trên Cloudinary thay vì đĩa Render (mất sau mỗi lần deploy).
// Service đọc cấu hình lúc gọi; thiếu biến → 503 UPLOAD_NOT_CONFIGURED; Cloudinary lỗi → 503 UPLOAD_UNAVAILABLE.
jest.mock('cloudinary', () => {
    const v2 = {
        config: jest.fn(),
        uploader: { upload: jest.fn() },
        url: jest.fn()
    };
    return { v2 };
});
const { v2: cloudinary } = require('cloudinary');
const { uploadCover } = require('../src/services/imageStorage');

const ENV = {
    CLOUDINARY_CLOUD_NAME: 'demo-cloud',
    CLOUDINARY_API_KEY: '123456',
    CLOUDINARY_API_SECRET: 'bi-mat-cloudinary'
};
const PNG = Buffer.from('fake-png');

beforeEach(() => {
    jest.clearAllMocks();
    Object.assign(process.env, ENV);
    cloudinary.uploader.upload.mockResolvedValue({ public_id: 'pigeon-bookstore/covers/abc', version: 1700000000, format: 'png' });
    cloudinary.url.mockReturnValue('https://res.cloudinary.com/demo-cloud/image/upload/f_auto,q_auto/v1700000000/pigeon-bookstore/covers/abc');
});

afterEach(() => {
    for (const key of Object.keys(ENV)) delete process.env[key];
    delete process.env.CLOUDINARY_FOLDER;
    jest.restoreAllMocks();
});

test('upload buffer lên thư mục covers, giới hạn rộng 1200px, chỉ nhận định dạng ảnh', async () => {
    await uploadCover(PNG, 'image/png');

    expect(cloudinary.config).toHaveBeenCalledWith({
        cloud_name: 'demo-cloud', api_key: '123456', api_secret: 'bi-mat-cloudinary', secure: true
    });
    const [file, options] = cloudinary.uploader.upload.mock.calls[0];
    expect(file).toBe(`data:image/png;base64,${PNG.toString('base64')}`);
    expect(options).toEqual(expect.objectContaining({
        folder: 'pigeon-bookstore/covers',
        resource_type: 'image',
        allowed_formats: ['jpg', 'png', 'webp', 'gif'],
        transformation: [{ width: 1200, crop: 'limit' }]
    }));
});

test('trả URL https có f_auto,q_auto (định dạng / chất lượng tự động) và public_id', async () => {
    const result = await uploadCover(PNG, 'image/png');

    expect(cloudinary.url).toHaveBeenCalledWith('pigeon-bookstore/covers/abc', {
        secure: true,
        version: 1700000000,
        urlAnalytics: false,
        transformation: [{ fetch_format: 'auto', quality: 'auto' }]
    });
    expect(result).toEqual({
        url: 'https://res.cloudinary.com/demo-cloud/image/upload/f_auto,q_auto/v1700000000/pigeon-bookstore/covers/abc',
        publicId: 'pigeon-bookstore/covers/abc'
    });
});

test('CLOUDINARY_FOLDER đổi thư mục gốc (vd tách ảnh của máy dev)', async () => {
    process.env.CLOUDINARY_FOLDER = 'pigeon-dev';

    await uploadCover(PNG, 'image/png');

    expect(cloudinary.uploader.upload.mock.calls[0][1].folder).toBe('pigeon-dev/covers');
});

test('thiếu một trong ba biến CLOUDINARY_* → 503 UPLOAD_NOT_CONFIGURED, không gọi Cloudinary', async () => {
    for (const key of Object.keys(ENV)) {
        Object.assign(process.env, ENV);
        process.env[key] = '  ';

        await expect(uploadCover(PNG, 'image/png')).rejects.toMatchObject({
            statusCode: 503,
            code: 'UPLOAD_NOT_CONFIGURED',
            message: expect.stringContaining('Chưa cấu hình nơi lưu ảnh')
        });
    }
    expect(cloudinary.uploader.upload).not.toHaveBeenCalled();
});

test('Cloudinary từ chối file (400: ảnh hỏng / rỗng / sai định dạng) → 400 UPLOAD_INVALID_IMAGE, không bảo "thử lại"', async () => {
    cloudinary.uploader.upload.mockRejectedValue({ http_code: 400, message: 'Invalid image file' });
    jest.spyOn(console, 'error').mockImplementation(() => {});

    await expect(uploadCover(PNG, 'image/png')).rejects.toMatchObject({
        statusCode: 400,
        code: 'UPLOAD_INVALID_IMAGE',
        message: expect.stringContaining('không phải ảnh hợp lệ')
    });
});

test('upload có timeout riêng 20 giây (mặc định SDK 60 giây giữ RAM quá lâu)', async () => {
    await uploadCover(PNG, 'image/png');

    expect(cloudinary.uploader.upload.mock.calls[0][1].timeout).toBe(20000);
});

test.each([401, 420, 429, 499, 500])('Cloudinary lỗi %i (sai khoá / hết hạn mức / timeout / sự cố) → 503 UPLOAD_UNAVAILABLE', async (httpCode) => {
    cloudinary.uploader.upload.mockRejectedValue({ http_code: httpCode, message: 'x' });
    jest.spyOn(console, 'error').mockImplementation(() => {});

    await expect(uploadCover(PNG, 'image/png')).rejects.toMatchObject({ statusCode: 503, code: 'UPLOAD_UNAVAILABLE' });
});

test('Cloudinary lỗi → 503 UPLOAD_UNAVAILABLE, log không lộ api_secret', async () => {
    cloudinary.uploader.upload.mockRejectedValue({ http_code: 499, message: 'Request Timeout' });
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    await expect(uploadCover(PNG, 'image/png')).rejects.toMatchObject({
        statusCode: 503,
        code: 'UPLOAD_UNAVAILABLE',
        message: 'Không tải ảnh lên được, vui lòng thử lại sau.'
    });
    expect(errSpy.mock.calls.flat().join(' ')).not.toContain('bi-mat-cloudinary');
});
