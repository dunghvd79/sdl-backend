# Data Model: Xoá mềm + ẩn danh hoá người dùng

## Thay đổi schema (migration idempotent trong `src/config/database.js`)

| Đối tượng | Thay đổi | Ghi chú |
|---|---|---|
| `users.deleted_at` | `ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP NULL` | NULL = tài khoản đang tồn tại |
| `orders_user_id_fkey` | `ON DELETE CASCADE` → `ON DELETE RESTRICT` | Khối `DO $$` dùng chung với B93; không đụng dữ liệu |

`tests/fixtures/schema.sql` cập nhật đồng bộ (thêm cột, đổi FK).

## Tài khoản người dùng (`users`) — trạng thái

```
ĐANG HOẠT ĐỘNG (is_active = true, deleted_at NULL)
   ⇅  Khoá / Mở khoá  (PUT /admin/users/:id/status)
ĐÃ KHOÁ (is_active = false, deleted_at NULL)

ĐANG HOẠT ĐỘNG / ĐÃ KHOÁ ──Xoá (DELETE /admin/users/:id)──► ĐÃ XOÁ (deleted_at NOT NULL)   [trạng thái cuối]
```

Điều kiện chuyển sang ĐÃ XOÁ:
- Người thực hiện là ADMIN và không phải chính tài khoản đó.
- Tài khoản chưa xoá.
- Không có đơn ở trạng thái `PENDING`, `CONFIRMED`, `PACKAGING`, `DELIVERING`.

Giá trị sau khi xoá:

| Cột | Giá trị |
|---|---|
| `email` | `deleted-<id>@invalid` |
| `full_name` | `Người dùng đã xoá` |
| `phone`, `address`, `password_hash`, `google_sub`, `reset_password_token`, `reset_password_expires`, `session_id`, `email_verified_at` | `NULL` |
| `is_active` | `false` |
| `deleted_at` | `NOW()` |
| `id`, `role`, `created_at` | giữ nguyên |

Tài khoản ĐÃ XOÁ không chuyển trạng thái nào nữa: mở khoá, đổi vai trò, xoá lại → 404.

## Dữ liệu liên quan

Xem bảng giữ / xoá trong [research.md](research.md#r7-dữ-liệu-bị-xoá--giữ).

## Bất biến

- Mọi đơn hàng luôn trỏ tới một dòng `users` tồn tại (FK RESTRICT).
- Không có hai dòng `users` trùng `lower(email)` (index sẵn có); email giả là duy nhất theo `id`.
- Tài khoản `deleted_at NOT NULL` ⇒ `is_active = false`, không còn refresh token chưa thu hồi, không còn
  giỏ hàng / wishlist / thông báo / hồ sơ mở rộng / phiên chat.
