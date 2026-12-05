// B82 (phần EmailService): log gửi mail không in địa chỉ email người nhận — chỉ in mã thư của Resend để tra cứu.
jest.mock('axios', () => ({ post: jest.fn() }));
const axios = require('axios');
const EmailService = require('../src/services/emailService');

const EMAIL = 'nguoi.nhan@test.vn';

beforeEach(() => {
    process.env.RESEND_API_KEY = 're_test_key';
    axios.post.mockReset();
});

afterEach(() => {
    delete process.env.RESEND_API_KEY;
    jest.restoreAllMocks();
});

test('gửi thành công: log có mã thư của Resend, không có email người nhận', async () => {
    axios.post.mockResolvedValue({ data: { id: 're_msg_123' } });
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

    await EmailService.sendResetPasswordEmail(EMAIL, 'token-goc', 'Nguoi Nhan');

    expect(axios.post.mock.calls[0][1].to).toBe(EMAIL); // vẫn gửi đúng người
    const logged = logSpy.mock.calls.map(args => args.join(' ')).join('\n');
    expect(logged).toContain('re_msg_123');
    expect(logged).not.toContain(EMAIL);
});

// B63: họ tên (vd lấy từ Google, không qua sanitizeMiddleware) không được chèn thẳng thành HTML trong email
describe('B63: escape giá trị chèn vào template email', () => {
    beforeEach(() => {
        axios.post.mockResolvedValue({ data: { id: 're_msg_1' } });
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    test('họ tên chứa thẻ HTML → hiện dạng chữ, không thành thẻ', async () => {
        const evilName = '<a href="https://lua-dao.example">Bấm vào đây</a><img src=x onerror=alert(1)>';

        await EmailService.sendResetPasswordEmail(EMAIL, 'abc123', evilName);

        const html = axios.post.mock.calls[0][1].html;
        expect(html).not.toContain('<a href="https://lua-dao.example"');
        expect(html).not.toContain('<img src=x');
        expect(html).toContain('Xin chào &lt;a href=&quot;https://lua-dao.example&quot;&gt;Bấm vào đây&lt;/a&gt;');
    });

    test('tên bình thường có dấu và & vẫn hiển thị đúng', async () => {
        await EmailService.sendResetPasswordEmail(EMAIL, 'abc123', 'Trần & Lê');

        expect(axios.post.mock.calls[0][1].html).toContain('Xin chào Trần &amp; Lê,');
    });

    test('tài khoản chưa có họ tên (NULL) → "Thành viên", không in chữ null', async () => {
        await EmailService.sendResetPasswordEmail(EMAIL, 'abc123', null);

        expect(axios.post.mock.calls[0][1].html).toContain('Xin chào Thành viên,');
    });

    test('token trong liên kết được mã hoá URL (không phá thuộc tính href)', async () => {
        await EmailService.sendResetPasswordEmail(EMAIL, 'a"b<c', 'Ten');

        const html = axios.post.mock.calls[0][1].html;
        expect(html).toContain('reset-password?token=a%22b%3Cc');
        expect(html).not.toContain('token=a"b');
    });
});
