# Contract: API quản trị người dùng (thay đổi trong spec 006)

Tất cả yêu cầu `Authorization: Bearer <access token>` của ADMIN (không đổi). Dạng phản hồi giữ nguyên
`{ data, message }` / `{ error }`.

## `DELETE /api/admin/users/:userId` — hành vi mới

| Tình huống | Mã | Body |
|---|---|---|
| Xoá thành công | 200 | `{ "message": "Đã xoá tài khoản. Đơn hàng và đánh giá của người dùng được giữ lại ở dạng ẩn danh.", "data": { "id": 15 } }` |
| Tự xoá chính mình | 400 | `{ "error": "Không thể tự xóa tài khoản của chính mình!" }` (giữ nguyên câu cũ) |
| Còn đơn chưa kết thúc | 400 | `{ "error": "Người dùng còn đơn hàng đang xử lý. Hãy hoàn tất hoặc huỷ các đơn đó trước khi xoá tài khoản." }` |
| `userId` không phải số nguyên dương, không tồn tại, hoặc đã xoá | 404 | `{ "error": "Không tìm thấy người dùng" }` |
| Lỗi không lường trước | 500 | thông báo chung + `errorId` (bộ xử lý lỗi tập trung) |

Thay đổi so với cũ: `data` trước đây có `email`, `full_name` của tài khoản bị xoá; nay chỉ còn `id`. Frontend
không đọc các trường này (chỉ hiện toast) → không phá tương thích.

## `GET /api/admin/users` — đổi

Không trả tài khoản đã xoá. Dạng phần tử không đổi.

## `PUT /api/admin/users/:userId/role`, `PUT /api/admin/users/:userId/status` — đổi

Tài khoản đã xoá → 404 `{ "error": "Không tìm thấy người dùng" }` (như không tồn tại).

## `GET /api/admin/users/:userId/activity` — đổi (bổ sung sau code review)

Tài khoản đã xoá → 404 `{ "error": "Không tìm thấy người dùng" }` (FR-012: như không tồn tại; danh sách cũng không còn đường vào).

## `PUT /api/users/profile` — đổi (bổ sung sau code review)

Người dùng đã bị xoá nhưng access token còn hạn (≤ 15 phút) → 404 `{ "error": "Không tìm thấy người dùng" }`, không ghi lại họ tên / SĐT / địa chỉ vào dòng đã ẩn danh (SC-002).

## `GET /api/admin/stats` (thống kê dashboard) — đổi

Số người dùng theo vai trò không tính tài khoản đã xoá. Doanh thu, số đơn không đổi.

## `GET /api/books/:id/reviews` — đổi

`user_name` của đánh giá do tài khoản đã xoá viết là `"Người dùng đã xoá"`. Các trường khác không đổi.

## Không đổi (được kiểm chứng bằng test)

`POST /api/auth/login`, `/auth/google`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/refresh`,
`/auth/register`: không đổi hợp đồng; tài khoản đã xoá bị đối xử như không tồn tại (xem research R2).

## Frontend (`code_frontend/sdl-frontend`)

`AdminDashboardPage.jsx` — hộp xác nhận xoá người dùng:

> Xoá tài khoản "{tên}"? Thông tin cá nhân và đăng nhập (email, họ tên, SĐT, địa chỉ, mật khẩu, liên kết
> Google) sẽ bị xoá vĩnh viễn và KHÔNG THỂ HOÀN TÁC. Đơn hàng và đánh giá được giữ lại ở dạng ẩn danh để không
> ảnh hưởng doanh thu. Nếu chỉ muốn tạm chặn, hãy dùng "Khoá".

Toast thành công: dùng `message` từ máy chủ.
