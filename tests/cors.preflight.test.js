// Trình duyệt hỏi trước (preflight OPTIONS) mỗi request có header Authorization. Không có Access-Control-Max-Age thì
// Chrome chỉ nhớ kết quả 5 giây → gần như request nào cũng tốn thêm một vòng mạng. maxAge 600 = nhớ 10 phút.
const request = require('supertest');
const app = require('../src/config/app');
const { closeAll } = require('./helpers/db');

afterAll(async () => {
    await closeAll();
});

test('preflight từ origin được phép → 204 kèm Access-Control-Max-Age 600', async () => {
    const res = await request(app)
        .options('/api/wishlists')
        .set('Origin', 'http://localhost:5173')
        .set('Access-Control-Request-Method', 'GET')
        .set('Access-Control-Request-Headers', 'authorization');

    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    expect(res.headers['access-control-max-age']).toBe('600');
});

test('origin lạ → không có header cho phép', async () => {
    const res = await request(app)
        .options('/api/wishlists')
        .set('Origin', 'https://trang-la.example')
        .set('Access-Control-Request-Method', 'GET');

    expect(res.headers['access-control-allow-origin']).toBeUndefined();
});
