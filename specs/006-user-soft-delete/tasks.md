---
description: "Task list — spec 006 xoá mềm + ẩn danh hoá người dùng"
---

# Tasks: Xoá tài khoản người dùng bằng xoá mềm + ẩn danh hoá

**Input**: `specs/006-user-soft-delete/` (plan.md, spec.md, research.md, data-model.md, contracts/admin-users-api.md, quickstart.md)

**Tests**: BẮT BUỘC (Constitution III — TDD). Mỗi nhóm test phải chạy và **đỏ vì đúng lý do** trước khi viết code.

**Đường dẫn**: backend = `sdl-project/` (gốc repo này); frontend = `code_frontend/sdl-frontend/` (repo khác, ghi rõ ở từng task).

**Quy ước test**: Jest + Supertest gọi `app` thật trên `sdl_test`; `resetDb()` trong `beforeEach`, `closeAll()` trong `afterAll`
(`tests/helpers/db.js`); đăng nhập bằng `loginAs` (`tests/helpers/fixtures.js`), `loginViaApi` / `refresh` (`tests/helpers/auth.js`);
Google: chỉ mock `OAuth2Client.prototype.getFederatedSignonCertsAsync` (`tests/helpers/google.js`). Chạy một file với `--forceExit`
nếu suite lỗi giữa chừng (tránh treo vì pool còn mở).

## Format: `[ID] [P?] [Story] Description`

---

## Phase 1: Setup

- [X] T001 Khởi động hạ tầng test (`docker start sdl_postgres sdl_redis_test`) và chạy `npm test` lấy mốc xanh (ghi số test hiện có: 414)

---

## Phase 2: Foundational (chặn mọi user story)

**Purpose**: Cột `users.deleted_at` và helper FK dùng chung. Mọi story đều cần cột này.

- [X] T002 Thêm cột `deleted_at timestamp without time zone` vào `CREATE TABLE public.users` trong `tests/fixtures/schema.sql`
- [X] T003 Thêm migration idempotent `ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP NULL` (try/catch + log như các migration khác) trong `src/config/database.js`

**Checkpoint**: `npm test` vẫn xanh 414/414 (chỉ thêm cột NULL, chưa đổi hành vi).

---

## Phase 3: User Story 1 — Xoá tài khoản mà không mất dữ liệu giao dịch (P1) 🎯 MVP

**Goal**: `DELETE /api/admin/users/:userId` ẩn danh hoá thay vì xoá cứng; đơn / thanh toán / mã giảm giá / đánh giá giữ nguyên.

**Independent Test**: Khách có đơn DELIVERED + CANCELLED, thanh toán, `user_coupons`, đánh giá → xoá → doanh thu / số đơn / điểm sao
giống hệt; dòng `users` đã ẩn danh; giỏ / wishlist / thông báo / hồ sơ / chat bị xoá.

### Tests (viết trước, phải ĐỎ)

- [X] T004 [US1] Viết `tests/admin.user.delete.test.js` — nhóm "giữ dữ liệu giao dịch": tạo khách (CUSTOMER) có 1 đơn `DELIVERED` + 1 đơn `CANCELLED` (kèm `order_items`, 1 dòng `payments`, 1 dòng `user_coupons`), 1 đánh giá; ghi lại `SUM(total_amount)`, `COUNT(*)` đơn, số `order_items`, `AVG(rating)` / `COUNT` đánh giá của sách; gọi DELETE bằng ADMIN → 200, `body.message` = "Đã xoá tài khoản. Đơn hàng và đánh giá của người dùng được giữ lại ở dạng ẩn danh.", `body.data` = `{ id }`; mọi con số không đổi; `shipping_name/phone/address` của đơn không đổi; `GET /api/admin/orders` vẫn trả đơn đó với `full_name` = "Người dùng đã xoá" (analyze U2)
- [X] T005 [US1] Trong cùng file, nhóm "ẩn danh hoá": sau khi xoá, dòng `users` có `email = 'deleted-<id>@invalid'`, `full_name = 'Người dùng đã xoá'`, `phone`, `address`, `password_hash`, `google_sub`, `reset_password_token`, `reset_password_expires`, `session_id`, `email_verified_at` đều NULL, `is_active = false`, `deleted_at` khác NULL; `role`, `created_at` giữ nguyên
- [X] T006 [US1] Trong cùng file, nhóm "xoá dữ liệu cá nhân phụ": trước khi xoá tạo `carts` + `cart_items`, `wishlists`, `notifications`, `user_profiles`, `chat_sessions` + `messages` cho khách; sau khi xoá các bảng đó không còn dòng của khách
- [X] T007 [US1] Trong cùng file, nhóm "luật xoá": tự xoá chính mình → 400 "Không thể tự xóa tài khoản của chính mình!"; khách có đơn ở mỗi trạng thái `PENDING`, `CONFIRMED`, `PACKAGING`, `DELIVERING` (`test.each`) → 400 "Người dùng còn đơn hàng đang xử lý. Hãy hoàn tất hoặc huỷ các đơn đó trước khi xoá tài khoản." và dữ liệu không đổi; `userId` = 987654 → 404 "Không tìm thấy người dùng"; `userId` = `abc` → 404; xoá lần hai → 404; CUSTOMER / CURATOR gọi → 403; hai ADMIN xoá cùng lúc (`Promise.all`) → đúng một 200 và một 404 (analyze U1)
- [X] T008 [US1] Trong cùng file, nhóm "đánh giá": `GET /api/books/:id/reviews` sau khi xoá trả đánh giá của khách với `user_name` = "Người dùng đã xoá" (khách CÓ `user_profiles` trước khi xoá để chắc không rơi về tên cũ)
- [X] T009 [US1] Chạy `npx jest tests/admin.user.delete.test.js --forceExit` → xác nhận ĐỎ đúng lý do (xoá cứng làm mất đơn / 404 do dòng biến mất / 500 với `abc`)

### Implementation

- [X] T010 [US1] Thêm vào `src/models/User.js` các hàm nhận `client` của transaction: `lockActiveForUpdate(client, userId)` (`SELECT id FROM users WHERE id = $1 AND deleted_at IS NULL FOR UPDATE` — phải là `FOR UPDATE`, research R5), `countOpenOrders(client, userId)` (status IN `PENDING`,`CONFIRMED`,`PACKAGING`,`DELIVERING`), `anonymize(client, userId)` (đúng các giá trị ở data-model.md), `purgePersonalData(client, userId)` (xoá `cart_items` → `carts`, `wishlists`, `notifications`, `user_profiles`, `messages` → `chat_sessions`; KHÔNG đụng `orders`, `order_items`, `payments`, `user_coupons`, `reviews`)
- [X] T011 [US1] Tạo `src/services/userService.js` với `UserService.deleteAccount(actorId, userId)` (nhận `userId` là số đã kiểm tra ở controller — analyze C1); tự xoá → `AppError` 400 câu cũ; một transaction (`pool.connect`, `BEGIN`, `RefreshToken.lockUser`, `User.lockActiveForUpdate` → không thấy thì 404, `countOpenOrders` > 0 → 400, `anonymize`, `purgePersonalData`, `RefreshToken.revokeAllForUser(userId, 'account_deleted', client)`, `COMMIT`; `ROLLBACK` khi lỗi; `release()` trong `finally`); trả `{ id }`
- [X] T012 [US1] Thay thân `AdminController.deleteUser` trong `src/controllers/adminController.js` bằng: kiểm tra `req.params.userId` tại biên (chuỗi số nguyên dương, ngược lại `AppError('Không tìm thấy người dùng', 404)` — Constitution II, analyze C1), rồi gọi `UserService.deleteAccount(req.user.id, userId)`, trả 200 `{ message, data: { id } }` theo contract; lỗi `next(err)`
- [X] T013 [US1] Sửa `Review.getByBookId` trong `src/models/Review.js`: `CASE WHEN u.deleted_at IS NOT NULL THEN 'Người dùng đã xoá' ELSE COALESCE(up.full_name, u.email) END AS user_name` (không sửa phần lộ email — B96)
- [X] T014 [US1] Chạy lại `tests/admin.user.delete.test.js` → XANH

**Checkpoint**: Xoá không còn mất đơn; MVP dùng được.

---

## Phase 4: User Story 2 — Tài khoản đã xoá không thể dùng lại; email được giải phóng (P1)

**Goal**: Mọi đường vào tài khoản cũ bị chặn; đăng ký lại bằng email cũ được.

**Independent Test**: Khách đăng nhập trên 2 "thiết bị" (2 cookie refresh) → xoá → refresh cả hai 401; login / Google / quên mật khẩu như không tồn tại; đăng ký lại OK.

### Tests (viết trước)

- [X] T015 [US2] Viết `tests/auth.deleted-user.test.js`: (a) khách đăng nhập 2 lần (`loginViaApi`) → admin xoá → `refresh` bằng cả hai cookie → 401, `refresh_tokens` của khách đều có `revoked_reason = 'account_deleted'`; (b) đăng nhập email + mật khẩu cũ → cùng mã và câu lỗi như email không tồn tại; (c) quên mật khẩu bằng email cũ → phản hồi giống hệt email không tồn tại, không có job gửi mail / không ghi `reset_password_token` cho dòng cũ; (d) đăng ký bằng email cũ → 201, `id` mới khác `id` cũ, `GET /api/orders` (hoặc đếm trong DB) của tài khoản mới = 0
- [X] T016 [US2] Trong cùng file: khách tạo qua Google (`google_sub` = S, dùng `tests/helpers/google.js`) → admin xoá → đăng nhập Google với cùng `sub` S và cùng email → 200, tài khoản trả về có `id` mới, vai trò CUSTOMER, dòng cũ vẫn `google_sub` NULL
- [X] T017 [US2] Chạy file → kỳ vọng phần lớn XANH ngay (research R2: tự chặn nhờ ẩn danh hoá). Nếu test nào ĐỎ: truy nguyên nhân gốc (skill `systematic-debugging`), sửa tối thiểu, **ghi phát hiện vào `docs/BACKLOG.md` nếu ngoài phạm vi**

**Checkpoint**: Không đường nào vào được tài khoản đã xoá.

---

## Phase 5: User Story 3 — Quản trị viên phân biệt "Khoá" và "Xoá" (P2)

**Goal**: Tài khoản đã xoá ẩn khỏi danh sách / thống kê; không thao tác được nữa; câu cảnh báo mới.

**Independent Test**: Sau khi xoá: không có trong `GET /admin/users`, thống kê vai trò giảm 1, mở khoá / đổi vai trò → 404.

### Tests (viết trước)

- [X] T018 [US3] Thêm nhóm "quản trị sau khi xoá" vào `tests/admin.user.delete.test.js`: `GET /api/admin/users` (kể cả `?search=deleted`) không chứa `id` đã xoá; `GET /api/admin/stats` — số CUSTOMER giảm đúng 1, doanh thu / số đơn không đổi; `PUT /admin/users/:id/status { isActive: true }` → 404 và `is_active` vẫn false; `PUT /admin/users/:id/role { role: 'ADMIN' }` → 404 và `role` không đổi
- [X] T019 [US3] Chạy → ĐỎ đúng lý do

### Implementation

- [X] T020 [US3] `src/controllers/adminController.js`: `getAllUsers` thêm điều kiện `u.deleted_at IS NULL` (luôn có, ghép với `search` / `role`); `updateUserRole` thêm `AND deleted_at IS NULL` vào `UPDATE`; thống kê vai trò trong `getDashboardStats` thêm `WHERE deleted_at IS NULL`
- [X] T021 [US3] `src/models/User.js`: `toggleStatus` thêm `AND deleted_at IS NULL`
- [X] T022 [US3] Chạy lại → XANH
- [X] T023 [P] [US3] Frontend `code_frontend/sdl-frontend/src/pages/AdminDashboardPage.jsx`: đổi `message` trong `handleDeleteClick` thành câu ở contract (giữ tên người dùng trong câu); toast thành công dùng `res.data.message` (fallback câu cũ); `npm run lint` không tăng số lỗi so với mốc, `npm run build` OK

**Checkpoint**: Quản trị viên thấy đúng hành vi mới.

---

## Phase 6: User Story 4 — Dữ liệu giao dịch được bảo vệ ở tầng lưu trữ (P2)

**Goal**: FK `orders.user_id` là `RESTRICT`; migration idempotent.

**Independent Test**: `DELETE FROM users` với khách có đơn → lỗi 23503, đơn còn; migration đổi CASCADE → RESTRICT chạy 2 lần không lỗi.

### Tests (viết trước)

- [X] T024 [US4] Viết `tests/db.orders-user-fk.test.js`: (a) `confdeltype` của `orders_user_id_fkey` = `'r'`; (b) `DELETE FROM users WHERE id = <khách có đơn>` bị từ chối (`code` 23503), đơn còn; khách không có đơn xoá cứng được; (c) đổi FK về CASCADE bằng SQL trong test → chạy `ORDERS_USER_FK_RESTRICT_SQL` hai lần → `'r'`
- [X] T025 [US4] Chạy → ĐỎ (thiếu export / schema còn CASCADE)

### Implementation

- [X] T026 [US4] `src/config/foreignKeys.js`: tổng quát hoá thành `restrictForeignKeySql({ table, refTable, column, name })` sinh khối `DO $$` hiện có; giữ export `ORDER_ITEMS_BOOK_FK_RESTRICT_SQL` (cho B93) và thêm `ORDERS_USER_FK_RESTRICT_SQL` (`orders`, `users`, `user_id`, `orders_user_id_fkey`); `tests/book.delete.test.js` phải vẫn xanh không cần sửa
- [X] T027 [US4] `src/config/database.js`: chạy `ORDERS_USER_FK_RESTRICT_SQL` ngay sau migration B93 (try/catch, log `✅ Migration: Khoá ngoại orders → users là ON DELETE RESTRICT.`)
- [X] T028 [US4] `tests/fixtures/schema.sql`: `orders_user_id_fkey ... ON DELETE RESTRICT`
- [X] T029 [US4] Chạy `tests/db.orders-user-fk.test.js` và `tests/book.delete.test.js` → XANH

**Checkpoint**: Không đường nào xoá cứng khách có đơn.

---

## Phase 7: Polish & cổng chất lượng

- [X] T030 Chạy toàn bộ `npm test` → XANH (đọc số liệu, không phỏng đoán); `node --check` mọi file backend đã sửa
- [X] T031 Chạy migration (thêm cột + đổi FK) **hai lần** trên DB dev `sdl_db` local; xác nhận `orders_user_id_fkey` = `r` và `users.deleted_at` tồn tại (KHÔNG chạy trên production bằng tay)
- [X] T032 Code review (skill `sdl-project:requesting-code-review`) trên diff backend + frontend; sửa Critical / Important; ghi Minor còn lại vào `docs/BACKLOG.md`
- [X] T033 [P] `CLAUDE.md` (repo backend): thêm 1–2 dòng quy ước — người dùng xoá mềm (`deleted_at`), truy vấn danh sách / thống kê người dùng phải lọc `deleted_at IS NULL`; FK tới dữ liệu giao dịch dùng `RESTRICT`
- [X] T034 [P] `docs/BACKLOG.md`: chuyển B94 xuống "Đã xong" kèm commit; mọi lỗi phát hiện trong lúc làm (ngoài phạm vi) ghi thành mục mới ngay khi thấy
- [X] T035 Quét diff không có bí mật; commit + push backend (`main`), commit + push frontend (`main`); cập nhật "Nhật ký thay đổi" trong `../PROJECT_CONTEXT.local.md`
- [ ] T036 Theo `quickstart.md`: hướng dẫn chủ dự án kiểm tra thủ công trên production + xem Render Logs có dòng migration

---

## Dependencies & Execution Order

- Phase 1 → Phase 2 → (US1, US4) → US2 → US3 → Polish.
- **US1** cần Phase 2. **US2** cần US1 (cần hành động xoá để kiểm tra). **US3** cần US1. **US4** chỉ cần Phase 2 (độc lập với US1; có thể làm trước hoặc song song).
- Trong mỗi story: test ĐỎ → model → service → controller → test XANH.
- T004–T008 cùng một file nên làm tuần tự; T023 (frontend, repo khác) chạy song song được với mọi task backend sau T012.

## Parallel Opportunities

- T023 (frontend) ‖ T024–T029 (US4).
- T033 ‖ T034 (tài liệu khác file).

## Implementation Strategy

1. **MVP**: Phase 1–3 (US1) — từ lúc này xoá người dùng không còn mất doanh thu.
2. Thêm US4 (lớp bảo vệ DB) và US2 (kiểm chứng chặn đăng nhập) trước khi deploy — bảo mật không để sau.
3. US3 (giao diện / danh sách) → Polish → một lần deploy backend + frontend cùng đợt.
