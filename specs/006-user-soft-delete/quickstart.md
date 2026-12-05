# Quickstart: kiểm chứng xoá mềm người dùng

## Tự động (bắt buộc trước khi commit)

```bash
docker start sdl_postgres sdl_redis_test
npm test                                   # toàn bộ phải xanh
npx jest tests/admin.user.delete.test.js tests/auth.deleted-user.test.js tests/db.orders-user-fk.test.js   # test của spec này
```

Test phủ: giữ đơn / thanh toán / đánh giá / lịch sử mã giảm giá; ẩn danh hoá đủ trường; xoá giỏ, wishlist,
thông báo, hồ sơ, chat; thu hồi phiên (refresh trả 401); đăng nhập mật khẩu / Google / quên mật khẩu như
không tồn tại; đăng ký lại bằng email cũ; chặn khi còn đơn chưa kết thúc; tự xoá; xoá lại / mở khoá / đổi
vai trò tài khoản đã xoá → 404; danh sách và thống kê không tính; tên đánh giá "Người dùng đã xoá"; FK
`orders.user_id` là RESTRICT và migration đổi CASCADE → RESTRICT chạy lại được.

Frontend: `npm run lint` (không tăng số lỗi so với trước) và `npm run build`.

## Migration trên DB dev (trước khi push)

Chạy hai câu migration (thêm cột, đổi FK) hai lần trên `sdl_db` local — lần hai không lỗi; kiểm tra
`confdeltype` của `orders_user_id_fkey` là `r`.

## Thủ công trên giao diện (local, sau đó production)

1. Đăng nhập khách A, đặt một đơn → admin chuyển đơn sang "Đã giao". A viết một đánh giá.
2. Admin mở Quản lý người dùng → Xoá A: hộp xác nhận hiện câu mới → xác nhận → A biến khỏi danh sách,
   số liệu doanh thu trên dashboard không đổi.
3. Trang sách: đánh giá hiện "Người dùng đã xoá", số sao không đổi. Quản lý đơn: đơn của A còn nguyên, in hoá
   đơn ra đúng tên / địa chỉ người nhận.
4. Tab của A: sau tối đa 15 phút (access token hết hạn) bị đăng xuất, không gia hạn được.
5. Đăng ký lại bằng email của A → thành công, tài khoản mới không có đơn.
6. Thử xoá khách có đơn "Chờ xác nhận" → báo lỗi yêu cầu xử lý đơn trước.

Production: sau deploy, Render Logs có dòng migration `orders → users ... RESTRICT`.
