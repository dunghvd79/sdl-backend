# Implementation Plan: Xoá tài khoản người dùng bằng xoá mềm + ẩn danh hoá

**Branch**: `006-user-soft-delete` (làm trên `main` của cả hai repo) | **Date**: 2026-12-05 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/006-user-soft-delete/spec.md`

## Summary

`DELETE /api/admin/users/:userId` đổi từ xoá cứng (kéo theo đơn hàng, đánh giá, lịch sử mã giảm giá) sang
**xoá mềm + ẩn danh hoá** trong một transaction ở `UserService.deleteAccount`: khoá dòng `users` (`FOR UPDATE`),
từ chối nếu còn đơn chưa kết thúc, ghi đè thông tin định danh (`email = deleted-<id>@invalid`, họ tên
"Người dùng đã xoá", NULL các trường còn lại), đặt `deleted_at`, thu hồi mọi refresh token, xoá giỏ hàng /
wishlist / thông báo / hồ sơ / chat. Đơn hàng, thanh toán, lịch sử mã giảm giá và đánh giá giữ nguyên.
Khoá ngoại `orders.user_id` thành `RESTRICT` (helper idempotent của B93). Đăng nhập / Google / quên mật khẩu
tự chặn nhờ email và `google_sub` đã bị xoá — không sửa code auth. Quản trị: ẩn tài khoản đã xoá khỏi danh sách
và thống kê, mở khoá / đổi vai trò trả 404. Đánh giá hiện "Người dùng đã xoá". Frontend chỉ đổi câu cảnh báo.

## Technical Context

**Language/Version**: Backend Node.js 20 CommonJS, Express 5; Frontend React 19 + Vite 5

**Primary Dependencies**: `pg` (raw SQL), Zod 4 (không thêm lược đồ mới), TanStack Query 5 (frontend). Không thêm thư viện.

**Storage**: PostgreSQL (Neon production, Docker local); thêm cột `users.deleted_at`, đổi FK `orders_user_id_fkey`

**Testing**: Jest + Supertest trên `sdl_test`; frontend chỉ `npm run lint` + `npm run build` (đổi chuỗi văn bản)

**Target Platform**: Render (backend), Cloudflare Pages (frontend)

**Project Type**: Web service + web app (2 repo)

**Performance Goals**: Thao tác quản trị đơn lẻ; transaction xoá < 1 giây với dữ liệu hiện tại

**Constraints**: Migration tự chạy trên production khi deploy → idempotent, không mất dữ liệu; access token
15 phút không tra DB (spec 002) giữ nguyên

**Scale/Scope**: ~10 file backend, 1 file frontend; 1 file test mới

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Nguyên tắc | Đánh giá | Ghi chú |
|---|---|---|
| I. Toàn vẹn dữ liệu & giao dịch | ✅ | Một transaction trên một client, `release()` trong `finally`; khoá `FOR UPDATE` chống race với đặt hàng và với quản trị viên khác (research R5); SQL tham số hoá; FK RESTRICT giữ đơn |
| II. Bảo mật theo mặc định | ✅ | Route giữ `verifyToken` + `requireRole(['ADMIN'])`; `userId` không hợp lệ → 404 thay vì lỗi DB; thu hồi phiên; phản hồi auth không phân biệt "đã xoá" với "không tồn tại" |
| III. Test-First | ✅ | Test tích hợp viết trước, thấy đỏ rồi mới sửa; không mock code đang kiểm thử |
| IV. Đơn giản & thay đổi tối thiểu | ✅ | Không sửa code auth (R2); chỉ dời đúng hàm `deleteUser` sang service; helper FK tổng quát hoá từ code B93 vừa viết, không thêm lớp mới. Lộ email ở đánh giá (B96) ghi backlog, không sửa ở đây |
| V. Tương thích & an toàn production | ✅ | Hợp đồng `{ data, message }` / `{ error }` giữ; `data` của DELETE bớt `email`/`full_name` (frontend không dùng); migration `ADD COLUMN IF NOT EXISTS` + `DO $$` idempotent; thông báo tiếng Việt |
| Cổng chất lượng | ✅ (sẽ làm) | `npm test` toàn bộ, `node --check`, quét bí mật, code review (thay đổi lớn) trước khi push |

**Re-check sau Phase 1**: không phát sinh vi phạm. Complexity Tracking để trống.

## Project Structure

### Documentation (this feature)

```text
specs/006-user-soft-delete/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/admin-users-api.md
├── checklists/requirements.md
└── tasks.md             # /speckit-tasks
```

### Source Code

```text
sdl-project/
├── src/config/foreignKeys.js        # helper RESTRICT tổng quát + ORDERS_USER_FK_RESTRICT_SQL
├── src/config/database.js           # migration: users.deleted_at, FK orders → users RESTRICT
├── src/services/userService.js      # MỚI: UserService.deleteAccount (transaction)
├── src/models/User.js               # lockForDelete, countOpenOrders, anonymize, purgePersonalData; toggleStatus bỏ qua đã xoá
├── src/models/Review.js             # user_name = 'Người dùng đã xoá' khi deleted_at
├── src/controllers/adminController.js  # deleteUser gọi service; getAllUsers / updateUserRole / thống kê bỏ qua đã xoá
├── tests/admin.user.delete.test.js  # MỚI
├── tests/book.delete.test.js        # dùng helper FK mới (nếu đổi chữ ký)
├── tests/fixtures/schema.sql        # cột deleted_at, FK RESTRICT
└── docs/BACKLOG.md                  # B94 → Đã xong; thêm B96

code_frontend/sdl-frontend/
└── src/pages/AdminDashboardPage.jsx # câu cảnh báo + toast dùng message máy chủ
```

**Structure Decision**: Giữ kiến trúc `routes → controllers → services → models`; thêm một service mới cho
nghiệp vụ tài khoản vì `authService` dành cho đăng nhập / phiên.

## Complexity Tracking

Không có vi phạm cần giải trình.
