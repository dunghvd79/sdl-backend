// B61: log truy cập — mỗi request /api một dòng (mã request, method, đường dẫn, mã trả về, thời gian xử lý),
// không ghi body / header Authorization / cookie / giá trị tham số nhạy cảm (?token=...).
// Mã request trả về header X-Request-Id và dùng làm errorId của lỗi 500 để tra từ báo lỗi của khách ra log.
const express = require('express');
const request = require('supertest');
const { createAccessLog } = require('../src/middleware/accessLog');
const { errorHandler } = require('../src/middleware/errorHandler');
const { closeAll } = require('./helpers/db');

afterAll(async () => {
    await closeAll();
});

function buildApp(lines) {
    const app = express();
    app.use('/api', createAccessLog({ log: (line) => lines.push(line) }));
    app.use(express.json());
    app.get('/api/ok', (req, res) => res.json({ ok: true }));
    app.post('/api/login', (req, res) => res.status(401).json({ error: 'sai' }));
    app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
    app.options('/api/ok', (req, res) => res.sendStatus(204));
    app.options('/api/blocked', (req, res) => res.sendStatus(403));
    app.get('/api/boom', () => { throw new Error('nổ'); });
    app.get('/api/me', (req, res, next) => { req.user = { id: 42 }; next(); }, (req, res) => res.json({}));
    app.use(errorHandler);
    return app;
}

let lines;
let app;
beforeEach(() => {
    lines = [];
    app = buildApp(lines);
});

test('request thành công → một dòng có method, đường dẫn, mã trả về, thời gian (ms) và mã request', async () => {
    const res = await request(app).get('/api/ok?page=2').expect(200);

    expect(lines).toHaveLength(1);
    const id = res.headers['x-request-id'];
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(lines[0]).toMatch(new RegExp(`^\\[access\\] ${id} GET /api/ok\\?page=2 200 \\d+(\\.\\d)?ms$`));
});

test('không ghi body, header Authorization, cookie', async () => {
    await request(app).post('/api/login')
        .set('Authorization', 'Bearer bi-mat-access')
        .set('Cookie', 'sdl_rt=bi-mat-refresh')
        .send({ email: 'a@b.vn', password: 'MatKhau-Bi-Mat' })
        .expect(401);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('POST /api/login 401');
    for (const secret of ['bi-mat-access', 'bi-mat-refresh', 'MatKhau-Bi-Mat', 'a@b.vn']) {
        expect(lines[0]).not.toContain(secret);
    }
});

test('che giá trị tham số nhạy cảm trên URL, giữ tham số thường', async () => {
    await request(app).get('/api/ok?token=abc123&page=1&access_token=xyz&Signature=s1&password=p1').expect(200);

    expect(lines[0]).toContain('/api/ok?token=***&page=1&access_token=***&Signature=***&password=***');
    for (const secret of ['abc123', 'xyz', 's1', 'p1']) {
        expect(lines[0]).not.toContain(`=${secret}`);
    }
});

test('ghi mã người dùng (id số) khi request đã xác thực', async () => {
    await request(app).get('/api/me').expect(200);

    expect(lines[0]).toMatch(/ user=42$/);
});

test('bỏ qua /api/health (Render gọi liên tục, chỉ gây nhiễu)', async () => {
    await request(app).get('/api/health').expect(200);

    expect(lines).toHaveLength(0);
});

test('lỗi 500: errorId trả cho khách trùng mã request trong log truy cập', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const res = await request(app).get('/api/boom').expect(500);

    expect(res.body.errorId).toBe(res.headers['x-request-id']);
    expect(lines[0]).toContain(`${res.body.errorId} GET /api/boom 500`);
    console.error.mockRestore();
});

test('gắn vào app thật: không ghi log khi chạy test (NODE_ENV=test), nhưng vẫn trả X-Request-Id', async () => {
    const realApp = require('../src/config/app');
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

    const res = await request(realApp).get('/api/khong-ton-tai').expect(404);

    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(logSpy.mock.calls.flat().join('\n')).not.toContain('[access]');
    logSpy.mockRestore();
});

// CORS preflight: trình duyệt tự gửi trước request có header Authorization. Thành công thì không ghi (nhiễu, gần
// gấp đôi số dòng); bị từ chối thì vẫn ghi để thấy lỗi CORS.
test('OPTIONS thành công → không ghi; OPTIONS bị từ chối → vẫn ghi', async () => {
    await request(app).options('/api/ok').expect(204);
    expect(lines).toHaveLength(0);

    await request(app).options('/api/blocked').expect(403);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('OPTIONS /api/blocked 403');
});
