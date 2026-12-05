// Spec 006 US2: tài khoản đã xoá không vào lại được bằng bất kỳ đường nào; email cũ đăng ký lại được.
// Hàng đợi email là dịch vụ ngoài → giả lập để biết có thư đặt lại mật khẩu nào được gửi không.
jest.mock('../src/queues/emailQueue', () => ({
    emailQueue: { close: jest.fn().mockResolvedValue() },
    queueResetPasswordEmail: jest.fn().mockResolvedValue()
}));

const request = require('supertest');
const { OAuth2Client } = require('google-auth-library');
const app = require('../src/config/app');
const pool = require('../src/config/database');
const { queueResetPasswordEmail } = require('../src/queues/emailQueue');
const { resetDb, createUser, closeAll } = require('./helpers/db');
const { settleBackground } = require('../src/utils/background');
const { ORIGIN, loginViaApi, refresh } = require('./helpers/auth');
const { loginAs } = require('./helpers/fixtures');
const { TEST_GOOGLE_CLIENT_ID, testCerts, uniqueSub, signGoogleIdToken } = require('./helpers/google');

let certsSpy;
let admin;
let testIndex = 0;

beforeAll(() => {
    process.env.GOOGLE_CLIENT_ID = TEST_GOOGLE_CLIENT_ID;
    certsSpy = jest.spyOn(OAuth2Client.prototype, 'getFederatedSignonCertsAsync').mockResolvedValue(testCerts());
});

afterAll(async () => {
    delete process.env.GOOGLE_CLIENT_ID;
    certsSpy.mockRestore();
    await closeAll();
});

beforeEach(async () => {
    await resetDb();
    jest.clearAllMocks();
    admin = await loginAs('ADMIN');
    testIndex += 1; // email riêng mỗi test: giới hạn tần suất theo email (spec 004)
});

function deleteUser(userId) {
    return request(app).delete(`/api/admin/users/${userId}`).set(admin.auth);
}

function login(email, password) {
    return request(app).post('/api/auth/login').set('Origin', ORIGIN).send({ email, password });
}

function googleLogin(credential) {
    return request(app).post('/api/auth/google').set('Origin', ORIGIN).send({ credential });
}

describe('Spec 006 US2: tài khoản đã xoá không dùng lại được', () => {
    test('mọi phiên trên mọi thiết bị bị thu hồi: gia hạn trả 401', async () => {
        const user = await createUser({ email: `phien-${testIndex}@test.vn` });
        const deviceA = await loginViaApi(user);
        const deviceB = await loginViaApi(user);

        await deleteUser(user.id).expect(200);

        expect((await refresh(deviceA.refreshToken)).status).toBe(401);
        expect((await refresh(deviceB.refreshToken)).status).toBe(401);
        const { rows } = await pool.query('SELECT revoked_reason FROM refresh_tokens WHERE user_id = $1', [user.id]);
        expect(rows.length).toBeGreaterThanOrEqual(2);
        for (const r of rows) expect(r.revoked_reason).toBe('account_deleted');
    });

    test('đăng nhập bằng email + mật khẩu cũ → giống hệt email không tồn tại', async () => {
        const user = await createUser({ email: `matkhau-${testIndex}@test.vn` });
        await deleteUser(user.id).expect(200);

        const deleted = await login(user.email, user.password);
        const unknown = await login(`khongco-${testIndex}@test.vn`, user.password);

        expect(deleted.status).toBe(401);
        expect([deleted.status, deleted.body]).toEqual([unknown.status, unknown.body]);
    });

    test('quên mật khẩu bằng email cũ → giống hệt email không tồn tại, không gửi thư', async () => {
        const user = await createUser({ email: `quen-${testIndex}@test.vn` });
        await deleteUser(user.id).expect(200);

        const deleted = await request(app).post('/api/auth/forgot-password').send({ email: user.email });
        const unknown = await request(app).post('/api/auth/forgot-password').send({ email: `khongco-${testIndex}@test.vn` });
        await settleBackground(); // B31: quên mật khẩu chạy nền

        expect([deleted.status, deleted.body]).toEqual([unknown.status, unknown.body]);
        expect(queueResetPasswordEmail).not.toHaveBeenCalled();
        const { rows: [row] } = await pool.query('SELECT reset_password_token FROM users WHERE id = $1', [user.id]);
        expect(row.reset_password_token).toBeNull();
    });

    test('đăng ký lại bằng email cũ → tài khoản mới, không có đơn của tài khoản cũ', async () => {
        const email = `dangky-${testIndex}@test.vn`;
        const user = await createUser({ email });
        await pool.query("INSERT INTO orders (user_id, total_amount, status) VALUES ($1, 100000, 'DELIVERED')", [user.id]);
        await deleteUser(user.id).expect(200);

        await request(app).post('/api/auth/register').set('Origin', ORIGIN)
            .send({ email, password: 'matkhau123', fullName: 'Khach Quay Lai' })
            .expect(201);

        const { rows: [fresh] } = await pool.query('SELECT id FROM users WHERE LOWER(email) = $1', [email]);
        expect(fresh.id).not.toBe(user.id);
        const { rows: [orders] } = await pool.query('SELECT COUNT(*)::int AS n FROM orders WHERE user_id = $1', [fresh.id]);
        expect(orders.n).toBe(0);
    });

    test('đăng nhập Google với cùng tài khoản Google → tài khoản CUSTOMER mới, không vào tài khoản cũ', async () => {
        const sub = uniqueSub();
        const email = `google${testIndex}@gmail.com`;
        const first = await googleLogin(signGoogleIdToken({ sub, email })).expect(200);
        const { rows: [old] } = await pool.query('SELECT id FROM users WHERE google_sub = $1', [sub]);
        await pool.query("UPDATE users SET role = 'CURATOR' WHERE id = $1", [old.id]);
        expect(first.body.user.id).toBe(old.id);

        await deleteUser(old.id).expect(200);
        const again = await googleLogin(signGoogleIdToken({ sub, email })).expect(200);

        expect(again.body.user.id).not.toBe(old.id);
        expect(again.body.user.role).toBe('CUSTOMER');
        const { rows: [oldAfter] } = await pool.query('SELECT google_sub, deleted_at FROM users WHERE id = $1', [old.id]);
        expect(oldAfter.google_sub).toBeNull();
        expect(oldAfter.deleted_at).not.toBeNull();
    });
});
