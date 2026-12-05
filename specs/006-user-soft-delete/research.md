# Research: Xoá tài khoản người dùng bằng xoá mềm + ẩn danh hoá

Mọi quyết định dưới đây dựa trên code hiện tại (khảo sát 05/12/2026). Không còn mục NEEDS CLARIFICATION.

## R1. Ẩn danh hoá thay vì cờ "đã xoá" thuần tuý

- **Decision**: Giữ dòng `users`, thêm cột `deleted_at TIMESTAMP NULL`; khi xoá ghi đè các trường định danh:
  `email = 'deleted-<id>@invalid'`, `full_name = 'Người dùng đã xoá'`, `phone`, `address`, `password_hash`,
  `google_sub`, `reset_password_token`, `reset_password_expires`, `session_id`, `email_verified_at` → `NULL`;
  `is_active = false`, `deleted_at = NOW()`. Giữ `id`, `role`, `created_at`.
- **Rationale**: Đơn hàng / đánh giá / lịch sử mã giảm giá cần dòng `users` để tham chiếu. Email là UNIQUE
  (`users_email_key` + `users_email_lower_key`), nên phải đổi email để người dùng đăng ký lại được (FR-011).
  `deleted-<id>@invalid` duy nhất theo `id`, và TLD `.invalid` được dành riêng (RFC 2606) nên không bao giờ gửi
  thư được.
- **Alternatives**: (a) Chỉ đặt cờ `deleted_at` → còn dữ liệu cá nhân, email bị giữ chỗ. (b) Xoá hẳn + đổi FK
  thành `SET NULL` → đánh giá / đơn mất người sở hữu, phải sửa nhiều truy vấn JOIN, mất khả năng đếm "đơn của
  cùng một khách".

## R2. Các luồng đăng nhập tự chặn nhờ ẩn danh hoá — không sửa code auth

- **Decision**: Không thêm điều kiện `deleted_at` vào đăng nhập / Google / quên mật khẩu / đặt lại mật khẩu.
- **Rationale**: Mọi luồng tra theo khoá đã bị xoá:
  - Đăng nhập mật khẩu và quên mật khẩu: `User.findByEmail` (email thật đã bị thay) → giống "không tồn tại".
  - Google: `User.findByGoogleSub` (đã NULL) → không thấy; nhánh liên kết theo email cũng không thấy → tạo
    tài khoản CUSTOMER mới (spec 005), đúng acceptance US2-3.
  - Đặt lại mật khẩu: `findByResetToken` (đã NULL).
  - Gia hạn phiên: mọi refresh token bị thu hồi (R4).
  Test tích hợp vẫn phủ từng đường (Constitution III).
- **Alternatives**: Thêm `AND deleted_at IS NULL` vào từng truy vấn — thừa, dễ sót, trái nguyên tắc IV.

## R3. Access token còn hạn (≤ 15 phút) sau khi xoá

- **Decision**: Chấp nhận như thiết kế hiện có: `verifyToken` không tra DB (spec 002, "khoá tài khoản / đổi role
  có hiệu lực khi token hết hạn"). SC-003 nói về việc *không gia hạn được*, đúng với thiết kế này.
- **Rationale**: Đổi `verifyToken` sang tra DB là thay đổi kiến trúc auth, ngoài phạm vi. Tác động thực tế: trong
  tối đa 15 phút người bị xoá có thể đọc dữ liệu (đã ẩn danh) hoặc đặt đơn gắn với tài khoản đã xoá — đơn đó vẫn
  là chứng từ hợp lệ có thông tin giao hàng.
- **Alternatives**: Danh sách đen access token trong Redis — thêm phụ thuộc vào đường xác thực, lệch spec 002.

## R4. Thu hồi phiên

- **Decision**: Trong transaction xoá: `RefreshToken.lockUser(client, userId)` rồi
  `RefreshToken.revokeAllForUser(userId, 'account_deleted', client)` (cột `revoked_reason VARCHAR(20)`, chuỗi
  dài 15 ký tự).
- **Rationale**: Dùng đúng cơ chế đổi mật khẩu đang dùng; khoá advisory tránh bỏ sót token đang được xoay vòng
  song song (đã ghi trong `RefreshToken.js`). Giữ dòng token (đã thu hồi) cho mục đích kiểm tra; job
  `deleteExpired` dọn sau.
- **Alternatives**: `DELETE FROM refresh_tokens` — mất dấu vết, và token bị xoá trả lỗi khác đường "đã thu hồi".

## R5. Chặn xoá khi còn đơn chưa kết thúc + chống race

- **Decision**: Trong transaction: `SELECT ... FROM users WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, rồi
  đếm đơn có `status IN ('PENDING','CONFIRMED','PACKAGING','DELIVERING')`; > 0 → `AppError` 400.
- **Rationale**: Chèn đơn mới kiểm tra khoá ngoại `orders.user_id` bằng khoá `FOR KEY SHARE` trên dòng
  `users`; `FOR UPDATE` xung đột với khoá đó, nên đơn đang được tạo song song hoặc chờ xoá xong, hoặc xoá chờ
  đơn commit rồi mới đếm → không có khe hở giữa "đếm" và "ẩn danh hoá". `FOR UPDATE` cũng tuần tự hoá hai
  quản trị viên xoá cùng lúc: người thứ hai thấy `deleted_at` đã có → 404.
  (Phải dùng `FOR UPDATE`, không phải `FOR NO KEY UPDATE` — loại sau không xung đột với `FOR KEY SHARE`.)
- **Alternatives**: Đếm không khoá → race với đặt hàng đồng thời.

## R6. Khoá ngoại `orders.user_id` → `RESTRICT`

- **Decision**: Tổng quát hoá helper của B93 trong `src/config/foreignKeys.js` thành hàm sinh câu `DO $$`
  idempotent (`restrictForeignKeySql({ table, refTable, name, column })`), giữ hằng
  `ORDER_ITEMS_BOOK_FK_RESTRICT_SQL` và thêm `ORDERS_USER_FK_RESTRICT_SQL`; gọi trong `database.js`.
  Cập nhật `tests/fixtures/schema.sql`.
- **Rationale**: Cùng mẫu đã kiểm chứng trên DB dev (B93); đổi FK không đụng dữ liệu (Constitution V).
  Chỉ `orders` cần RESTRICT (FR-013); `payments`, `order_items` treo dưới `orders` nên được bảo vệ theo.
- **Alternatives**: RESTRICT cho mọi FK tới `users` — chặn cả dọn dữ liệu tay cho tài khoản rác chưa mua gì,
  vượt yêu cầu.

## R7. Dữ liệu bị xoá / giữ

| Bảng | Xử lý | Lý do |
|---|---|---|
| `orders`, `order_items`, `payments` | Giữ | Chứng từ giao dịch (FR-001) |
| `user_coupons` | Giữ | Gắn với đơn; giữ giới hạn lượt dùng mã mỗi người |
| `reviews` | Giữ | FR-006; điểm sao không đổi |
| `refresh_tokens` | Thu hồi | R4 |
| `cart_items` → `carts` | Xoá | FR-005 |
| `wishlists`, `notifications`, `user_profiles` | Xoá | FR-005 (dữ liệu cá nhân, không có giá trị lịch sử) |
| `messages` → `chat_sessions` | Xoá | FR-005 (lịch sử trò chuyện AI) |

## R8. Hiển thị tên trong đánh giá

- **Decision**: `Review.getByBookId`: `CASE WHEN u.deleted_at IS NOT NULL THEN 'Người dùng đã xoá' ELSE
  COALESCE(up.full_name, u.email) END AS user_name`.
- **Rationale**: Sau khi xoá, `user_profiles` mất → `COALESCE` sẽ rơi về email giả `deleted-<id>@invalid`.
  Dùng `deleted_at` rõ ràng, không phụ thuộc chuỗi email giả.
- **Phát hiện ngoài phạm vi** (ghi backlog B96): khách chưa có `user_profiles` đang bị lộ **email thật** trên
  trang sách công khai qua `COALESCE(up.full_name, u.email)`. Không sửa trong spec này (Constitution IV).

## R9. Quản trị viên

- `GET /admin/users`: thêm `u.deleted_at IS NULL`.
- `PUT /admin/users/:userId/role` và `User.toggleStatus`: thêm `AND deleted_at IS NULL` → tài khoản đã xoá trả
  404 như không tồn tại (FR-012).
- Thống kê người dùng theo vai trò (`getDashboardStats`): chỉ đếm `deleted_at IS NULL` (FR-015). Doanh thu / số
  đơn không đụng tới.
- `userId` không phải số nguyên dương trên route xoá → 404 (trước đây lỗi DB → 500). Các route `:userId`
  khác giữ nguyên (B37).

## R10. Vị trí code

- **Decision**: Logic chuyển từ `AdminController.deleteUser` sang `src/services/userService.js`
  (`UserService.deleteAccount(actorId, userId)`), SQL ở `src/models/User.js`. Controller chỉ gọi service.
- **Rationale**: Constitution IV (service giữ transaction, model giữ SQL); controller hiện viết SQL trực tiếp
  (B47) — chỉ dời đúng hàm đang sửa.
