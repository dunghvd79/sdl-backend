// B31 + B32 (phần đăng nhập): không dò được email có tài khoản hay đang bị khoá qua câu trả lời hoặc thời gian phản hồi.
// - Quên mật khẩu trả lời NGAY, việc tra email / lưu mã / xếp hàng email chạy nền → email có hay không đều nhanh như nhau.
// - Đăng nhập: chỉ báo "bị khoá" khi mật khẩu đúng; email không có / tài khoản chỉ dùng Google vẫn chạy bcrypt
//   (băm giả) để thời gian giống sai mật khẩu.
// (Đăng ký vẫn báo "Email này đã được đăng ký!" — chủ dự án chấp nhận, xem BACKLOG B32.)
jest.mock('../src/queues/emailQueue', () => ({
    emailQueue: { close: jest.fn().mockResolvedValue() },
    queueResetPasswordEmail: jest.fn().mockResolvedValue()
}));

const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../src/config/app');
const pool = require('../src/config/database');
const { queueResetPasswordEmail } = require('../src/queues/emailQueue');
const { settleBackground } = require('../src/utils/background');
const { resetDb, createUser, closeAll } = require('./helpers/db');

const ORIGIN = 'http://localhost:5173';
const WRONG_CREDENTIALS = 'Email hoặc mật khẩu không chính xác!';
const LOCKED = 'Tài khoản của bạn đã bị khóa bởi quản trị viên!';
let testIndex = 0;
let user;

afterAll(async () => {
    await closeAll();
});

beforeEach(async () => {
    await resetDb();
    jest.clearAllMocks();
    jest.restoreAllMocks();
    // Email riêng mỗi test: quên mật khẩu 3 lần / giờ / email; sai mật khẩu 5 lần / 15 phút / IP+email
    testIndex += 1;
    user = await createUser({ email: `enum-${testIndex}@test.vn` });
});

function login(email, password) {
    return request(app).post('/api/auth/login').set('Origin', ORIGIN).send({ email, password });
}

describe('B31: quên mật khẩu không lộ email qua thời gian phản hồi', () => {
    test('trả lời trước khi việc gửi mail xong (không chờ DB + hàng đợi)', async () => {
        let finishQueue;
        queueResetPasswordEmail.mockImplementation(() => new Promise((resolve) => { finishQueue = resolve; }));

        const res = await Promise.race([
            request(app).post('/api/auth/forgot-password').send({ email: user.email }),
            new Promise((resolve) => setTimeout(() => resolve('timeout'), 2000))
        ]);

        expect(res).not.toBe('timeout');
        expect(res.status).toBe(200);
        // chờ việc nền chạy tới bước xếp hàng email rồi cho nó xong
        while (!finishQueue) await new Promise((resolve) => setTimeout(resolve, 10));
        finishQueue();
        await settleBackground();
        expect(queueResetPasswordEmail).toHaveBeenCalledTimes(1);
    });

    test('việc chạy nền lỗi thì vẫn 200, chỉ ghi log', async () => {
        queueResetPasswordEmail.mockRejectedValue(new Error('redis down'));
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        await request(app).post('/api/auth/forgot-password').send({ email: user.email }).expect(200);
        await settleBackground();

        expect(errorSpy).toHaveBeenCalled();
        const { rows: [row] } = await pool.query('SELECT reset_password_token FROM users WHERE id = $1', [user.id]);
        expect(row.reset_password_token).not.toBeNull();
    });
});

describe('B32: đăng nhập không lộ trạng thái khoá / email', () => {
    test('tài khoản bị khoá + SAI mật khẩu → câu sai mật khẩu chung (không lộ bị khoá)', async () => {
        await pool.query('UPDATE users SET is_active = false WHERE id = $1', [user.id]);

        const res = await login(user.email, 'sai-mat-khau-1');

        expect(res.status).toBe(401);
        expect(res.body.error).toBe(WRONG_CREDENTIALS);
    });

    test('tài khoản bị khoá + ĐÚNG mật khẩu → báo bị khoá, không cấp phiên', async () => {
        await pool.query('UPDATE users SET is_active = false WHERE id = $1', [user.id]);

        const res = await login(user.email, user.password);

        expect(res.status).toBe(401);
        expect(res.body.error).toBe(LOCKED);
        expect(res.body.token).toBeUndefined();
    });

    test('email không tồn tại vẫn chạy bcrypt (thời gian giống sai mật khẩu)', async () => {
        const compareSpy = jest.spyOn(bcrypt, 'compare');

        const res = await login(`khongco-${testIndex}@test.vn`, 'matkhau123');

        expect(res.body.error).toBe(WRONG_CREDENTIALS);
        expect(compareSpy).toHaveBeenCalledTimes(1);
    });

    test('tài khoản chỉ dùng Google (không mật khẩu) vẫn chạy bcrypt, trả câu sai mật khẩu', async () => {
        await pool.query('UPDATE users SET password_hash = NULL WHERE id = $1', [user.id]);
        const compareSpy = jest.spyOn(bcrypt, 'compare');

        const res = await login(user.email, 'matkhau123');

        expect(res.body.error).toBe(WRONG_CREDENTIALS);
        expect(compareSpy).toHaveBeenCalledTimes(1);
    });
});
