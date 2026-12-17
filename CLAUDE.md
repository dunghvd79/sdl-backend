# CLAUDE.md — SDL Backend (`sdl-project`)

Backend REST API của Smart Digital Library / Pigeon Bookstore: Node 20, Express 5, PostgreSQL qua `pg` (raw SQL; riêng module CRUD đơn giản dùng Prisma 7 — hiện có Wishlist, Notification, Category; xem quy ước "Prisma"), Redis (cache + BullMQ), PayOS, Resend. Mô tả bảng và route chi tiết: [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md). Vận hành DB, khôi phục sự cố: [database/README.md](database/README.md).

Repo git riêng `sdl-backend`. Thư mục cha `smart_digital_library/` không phải git repo; frontend (`code_frontend/sdl-frontend`) và AI service (`sdl-ai-service`) là hai repo khác.

## Lệnh

```bash
docker start sdl_postgres        # Postgres local (sdl_user / sdl_db, cổng 5432); Redis local nếu cần: redis://localhost:6379
npm run dev                      # nodemon src/server.js, cổng 3000
npm start                        # node src/server.js (Render dùng lệnh này)
node --check <file>              # kiểm tra cú pháp nhanh
npm test                         # Jest + Supertest, chạy tuần tự (--runInBand)
npx jest tests/auth.login.test.js   # chạy một file test
```

**Test tự động** (`tests/`): Jest gọi thẳng `app` qua Supertest, chạy trên DB riêng `sdl_test` (trong container `sdl_postgres`) và Redis test `sdl_redis_test` cổng 6380. Cả hai container phải đang chạy: `docker start sdl_postgres sdl_redis_test`.
- `tests/setup/globalSetup.js` xoá và tạo lại `sdl_test` từ `tests/fixtures/schema.sql` mỗi lần chạy. Khi đổi schema thì xuất lại file này: `docker exec sdl_postgres pg_dump -U sdl_user -d sdl_db --schema-only --no-owner --no-privileges`, rồi bỏ các dòng bắt đầu bằng `\` (ví dụ `\restrict`).
- Mỗi file test gọi `resetDb()` trong `beforeEach` và `closeAll()` trong `afterAll` ở cấp ngoài cùng của file (`tests/helpers/db.js`).
- Jest không chạy migration (DB test nạp sẵn `schema.sql`); `tests/db.migrate.test.js` test riêng bộ chạy migration.
- Rate limit vẫn bật trong test. Bộ đếm reset theo **từng file test** nhưng giữ nguyên giữa các test trong cùng file. Lưu ý: sai mật khẩu 5 lần / 15 phút cho mỗi IP+email; quên mật khẩu 3 lần / giờ cho mỗi email (dùng email khác nhau cho mỗi test); đăng ký 5 lần / giờ; đặt hàng 10 lần / phút. Hạn mức chung chỉnh được qua `RATE_LIMIT_API_MAX`; nếu đặt trong một file test thì phải `delete` trong `afterAll`.
- Tiện ích test đăng nhập: [tests/helpers/auth.js](tests/helpers/auth.js) (`loginViaApi`, `refresh`, `getRefreshCookie`, `signTestToken`).
- `src/utils/test_*.js` và `scratch/test_*.js` là script chạy tay cũ, không thuộc bộ test.

## Kiến trúc

`routes/` → `controllers/` → `services/` (nghiệp vụ, transaction) → `models/` (SQL). Route được mount ở [src/config/app.js](src/config/app.js). [src/server.js](src/server.js) chạy migration (`config/migrate`) rồi mới khởi động app, chạy Email Worker cùng job huỷ đơn ONLINE quá hạn (mỗi 5 phút).

Controller là class có method `static async (req, res, next)`, trả `res.status(...).json({ data })`. Thông báo cho người dùng viết bằng tiếng Việt.

**Xử lý lỗi (spec 001):**
- Lỗi nghiệp vụ (người dùng đọc và tự xử lý được) → `throw new AppError('<tiếng Việt>', <mã>)` từ [src/utils/AppError.js](src/utils/AppError.js). Lỗi khác cứ để ném `Error` thường.
- Chọn mã (B15, B50): **400** dữ liệu gửi lên sai / vi phạm luật nghiệp vụ (mã giảm giá hết hạn, kho không đủ, sách trong body không tồn tại); **403** không phải chủ tài nguyên; **404** tài nguyên trên **đường dẫn** (`/:id`) không tồn tại; **409** trùng dữ liệu (email đã đăng ký, mã giảm giá / tên danh mục đã có).
- Trong `catch` của controller chỉ gọi `next(err)`. **Không bao giờ** `res.json({ error: err.message })`, vì như vậy sẽ lộ lỗi DB ra ngoài.
- [src/middleware/errorHandler.js](src/middleware/errorHandler.js): `AppError` → mã + thông báo; JSON hỏng → 400; Postgres `23505` → 409 "Dữ liệu này đã tồn tại."; còn lại → 500 chung + `errorId` (UUID), chi tiết ghi `console.error` với `[error <errorId>]` để tra trong Render Logs. `/api/*` không khớp route → 404 JSON.
- Controller **không** kiểm tra đầu vào (B36): mọi kiểm tra đầu vào nằm ở lược đồ Zod. Controller chỉ còn `res.status(400)` cho luật nghiệp vụ cần DB hoặc cần biết ai đang gọi (vd admin tự khoá chính mình, mã giảm giá hết hạn, trùng mã).

**Kiểm tra đầu vào (spec 003, Zod 4):**
- Lược đồ khai báo trong [src/validators/schemas.js](src/validators/schemas.js), dùng các khối dựng sẵn ở [src/validators/common.js](src/validators/common.js): `text`, `number`, `oneOf`, `bool`, `bookId`, `idList`, `listQuery`.
- Gắn ở route: `validate({ body | query | params: schemas.x.y })` ([src/middleware/validate.js](src/middleware/validate.js)). Middleware **chỉ kiểm tra**, không thay `req.body`. Vi phạm đầu tiên trả về `AppError` 400 với câu tiếng Việt.
- Đối tượng dùng `z.looseObject` vì giao diện gửi kèm trường thừa. Số dùng `z.coerce`, vì form gửi số dưới dạng chuỗi.
- Câu "thiếu trường" riêng và kiểm tra chéo giữa các trường dùng `withChecks(schema, ...checks)` trong `schemas.js`: chạy sau kiểm tra từng trường, báo câu đầu tiên. Check vẫn chạy khi một trường đã sai kiểu, nên không giả định kiểu (dùng `isBlank`, `typeof`). Độ dài không vượt độ dài cột DB. Câu báo lỗi giao diện đang hiển thị được khoá bằng `tests/validation.messages.test.js` và `tests/validation.book.test.js`: đổi câu chữ thì phải cố ý sửa cả test.
- `limit` của API danh sách tối đa 500, vì trang quản trị đang dùng tới 500.
- Thêm API ghi dữ liệu mới thì **phải** thêm lược đồ, kèm test cho dữ liệu sai và test cho payload thật của giao diện.

## Quy ước bắt buộc

- **SQL:** luôn dùng parameterized query (`$1, $2`), không cộng chuỗi. Khi `pool.connect()` thì `client.release()` trong `finally`. Đặt hàng, thanh toán, trừ kho và mọi luồng ghi nhiều bảng phải nằm trong `BEGIN/COMMIT/ROLLBACK`.
- **Phân quyền:** middleware ở [src/middleware/auth.js](src/middleware/auth.js) là `verifyToken`, `optionalVerifyToken`, `requireRole([...])`. `.cursorrules` ghi `authorizeRoles`, nhưng tên đó **không tồn tại**. Endpoint quản lý sách, kho, đơn, coupon dùng `verifyToken` + `requireRole(['ADMIN', 'CURATOR'])` (hoặc chỉ ADMIN).
- **Đăng nhập (spec 002):** access token JWT 15 phút (`type: 'access'`, HS256), `verifyToken` **không tra DB**, nên khoá tài khoản hay đổi role có hiệu lực khi token hết hạn (đã thống nhất). Lỗi 401 kèm `code` `TOKEN_MISSING` / `TOKEN_EXPIRED` / `TOKEN_INVALID`; frontend chỉ tự gia hạn khi gặp `TOKEN_EXPIRED`. Refresh token 7 ngày nằm trong cookie httpOnly `sdl_rt` (path `/api/auth`), DB chỉ lưu SHA-256 trong bảng `refresh_tokens`, mỗi lần `/auth/refresh` đổi token mới, dùng lại token cũ sau 30 giây thì huỷ cả chuỗi phiên. Cho phép nhiều thiết bị. `/auth/refresh`, `/auth/logout`, `/auth/logout-all` bắt buộc header `Origin` nằm trong danh sách cho phép (`getAllowedOrigins` trong [src/utils/authTokens.js](src/utils/authTokens.js)). Đổi hoặc đặt lại mật khẩu thì huỷ mọi phiên. Mật khẩu mới phải qua `validateNewPassword` (≥ 8 ký tự, có chữ và số). Cột `users.session_id` không còn dùng.
- **Đăng nhập bằng Google (spec 005):** `POST /api/auth/google { credential }` (ID token của Google Identity Services) → [src/services/googleIdentity.js](src/services/googleIdentity.js) xác minh chữ ký / `aud` = `GOOGLE_CLIENT_ID` / `iss` / hạn dùng / `email_verified`, rồi cấp phiên giống hệt `/auth/login`. Nhận diện theo `users.google_sub`, không theo email. Email trùng tài khoản có sẵn → liên kết, **chỉ khi** email là `@gmail.com` / `@googlemail.com` hoặc token có `hd` (Workspace); khi liên kết thì huỷ mật khẩu, mã đặt lại và mọi phiên trong `withUserLock` (chống chiếm tài khoản trước). `password_hash` có thể NULL (tài khoản chỉ dùng Google): không bao giờ đưa NULL vào bcrypt. Cấp phiên sau khi so mật khẩu phải nằm trong `withUserLock` và đọc lại hash (bcrypt chạy ngoài khoá — race với liên kết). Thông báo lỗi của `google-auth-library` chứa nguyên token: không log, không trả ra ngoài. Test: chỉ mock `OAuth2Client.prototype.getFederatedSignonCertsAsync`, token ký bằng khoá RSA của test ([tests/helpers/google.js](tests/helpers/google.js)).
- **Xoá người dùng (spec 006):** là xoá mềm + ẩn danh hoá trong `UserService.deleteAccount`, **không bao giờ** `DELETE FROM users`. Giữ dòng `users` (email → `deleted-<id>@invalid`, họ tên "Người dùng đã xoá", NULL các trường định danh, `deleted_at`), giữ đơn / thanh toán / `user_coupons` / đánh giá; xoá giỏ, wishlist, thông báo, hồ sơ, chat; thu hồi mọi phiên. Còn đơn chưa giao / chưa huỷ → 400. Truy vấn danh sách, thống kê, thao tác quản trị trên người dùng, và mọi đường **ghi** vào `users` theo `req.user.id` (access token còn hạn ≤ 15 phút sau khi xoá) phải lọc `deleted_at IS NULL`; đăng nhập không cần lọc (email / `google_sub` đã bị xoá). Test có kiểm định dạng id phải có ca id nhiều chữ số (`resetDb` đặt lại sequence về 1).
- **Ảnh upload (B14)** lưu trên Cloudinary qua `uploadCover` trong [src/services/imageStorage.js](src/services/imageStorage.js), **không bao giờ** ghi xuống đĩa (`public/uploads` chỉ còn ảnh cũ đã commit — đĩa Render bị xoá mỗi lần deploy). Test route mock service này; test service mock SDK `cloudinary`, không gọi mạng.
- **Khoá ngoại tới dữ liệu giao dịch** dùng `ON DELETE RESTRICT`, không CASCADE (B93, spec 006): `order_items.book_id`, `orders.user_id` — sinh bằng `restrictForeignKeySql` trong [src/config/foreignKeys.js](src/config/foreignKeys.js).
- **So sánh thời gian:** cột thời gian là `TIMESTAMP` không có múi giờ, Postgres chạy UTC còn máy dev chạy +7. Luôn so sánh trong SQL (`NOW()`), không dùng `Date` của Node (backlog B28).
- **ID mã hoá (hashids):** API trả `hashId` thay cho ID số của sách, đơn hàng và bài viết ([src/utils/hashids.js](src/utils/hashids.js)). Controller nhận ID từ client phải `decodeBookId` / `decodeOrderId` / ... trước khi đưa vào SQL. Quên bước này từng gây lỗi xoá nhiều món trong giỏ (`removeBulkFromCart`).
- **Thay đổi schema (B16, B34):** thêm file mới `src/migrations/NNN_mo-ta.js` (`module.exports = { async up(db) { ... } }`), **không sửa file đã chạy** (kể cả `001_baseline.js` — các migration cũ trước B16). [src/config/migrate.js](src/config/migrate.js) chạy mỗi file một lần theo thứ tự, trong transaction, ghi vào `schema_migrations`, giữ khoá advisory; `server.js` chạy nó **trước** `listen`, lỗi → dừng tiến trình (deploy fail, Render giữ bản cũ). Vẫn viết idempotent, không làm mất dữ liệu, và cập nhật `tests/fixtures/schema.sql`. Hướng dẫn: [database/README.md](database/README.md). **Mọi khoá ngoại phải có index** (Postgres không tự tạo; B84): thêm FK mới thì thêm index vào [src/config/indexes.js](src/config/indexes.js) và `tests/fixtures/schema.sql` — `tests/db.fk-indexes.test.js` báo nếu quên.
- **Mở transaction (B106):** dùng `await beginTransaction(client)` ([src/utils/transaction.js](src/utils/transaction.js)), không viết `client.query('BEGIN')`. Hàm này đặt `SET LOCAL lock_timeout` (5 giây) và `statement_timeout` (15 giây) cho riêng transaction đó; hết giờ chờ → `errorHandler` trả 503 "hệ thống đang bận". Khoá nhiều dòng kho thì khoá theo `book_id` tăng dần (`sortByBookId`, B72). Ngoại lệ: `config/migrate.js` và script tay `utils/sync_inventory.js`.
- **Prisma (thử nghiệm, chỉ module CRUD đơn giản):** Prisma 7, generator `prisma-client-js` (sinh JS vào `node_modules/@prisma/client`, chạy ở `postinstall`), client ở [src/config/prisma.js](src/config/prisma.js) dùng **chung pool `pg`** qua `@prisma/adapter-pg`. Hiện có `models/Wishlist.js`, `models/Category.js` (gán danh mục khi tạo / sửa sách vẫn bằng pg trong `BookService`), `models/Notification.js` (đọc / đánh dấu đã đọc; TẠO thông báo trong `orderService` và XOÁ trong `User.purgePersonalData` vẫn bằng pg vì nằm trong transaction pg). **Giữ `pg`** cho đặt hàng, thanh toán, kho, coupon khi đặt, phiên đăng nhập, tìm kiếm, thống kê phức tạp. Transaction Prisma không trộn được với `beginTransaction(client)` → một luồng chỉ dùng một bên. Schema do migration của mình quản lý: đổi bảng thì `npm run db:pull` + commit `prisma/schema.prisma`; **cấm** `prisma migrate` / `db push`. Lỗi Prisma: `P2002` (trùng) → `errorHandler` trả 409 như `23505`; `P2025` (update/delete không khớp dòng) → model bắt, trả null → 404. Response phải giữ hình dạng cũ: NUMERIC → chuỗi (`toFixed(2)`), đếm → chuỗi, cột `snake_case`. Prisma đọc `timestamp` không múi giờ là UTC (đúng với DB chạy UTC). Không cài `prisma@latest` (đang là 8.0 RC) — giữ `~7.10`. Xem SQL sinh ra: `PRISMA_LOG_QUERIES=true`.
- **Cache Redis:** dùng `getCache` / `setCache` / `clearCachePattern` trong [src/config/redis.js](src/config/redis.js). Các hàm này trả `null`/`false` khi mất Redis, nên code gọi phải chạy được khi không có cache. Hiện có cache sách (key `books:*`, TTL 1 giờ, trong `bookController`) và danh mục (`categories:all`). Cache sách **không chứa tồn kho** (B78): ghi cache thì bỏ `available_qty`/`reserved_qty`, đọc từ cache thì ghép tồn kho mới bằng `Inventory.getDisplayStock` — nên đơn hàng / chỉnh kho không xoá cache. Sửa dữ liệu sách xong phải gọi `invalidateBookCache()` **sau COMMIT và trước khi trả response** (gọi trước COMMIT thì request khác ghi lại cache bằng dữ liệu cũ); tạo / sửa sách đi qua `BookService` (một transaction).
- **Đầu vào:** `sanitizeMiddleware` (thư viện `xss`) đã lọc `req.body` toàn cục. Rate limit (spec 004, [src/middleware/rateLimits.js](src/middleware/rateLimits.js), bộ đếm trong bộ nhớ):
  - Chung 1000 / 15 phút, đếm theo tài khoản khi có access token, ngược lại theo IP (gắn ở `app.js`).
  - Đăng nhập chỉ đếm lần **sai**: 5 / 15 phút theo IP+email, 20 / 15 phút theo IP.
  - Quên mật khẩu: 3 / giờ theo email, 10 / giờ theo IP. Đăng ký: 5 / giờ. Đặt lại mật khẩu: 10 / 15 phút. Gia hạn phiên: 10 / 15 phút theo phiên.
  - Đặt hàng và tạo link thanh toán: 10 / phút theo tài khoản (`rl.orderLimiter`). Upload, đánh giá, mọi thao tác ghi của quản trị: 30 / phút theo tài khoản (`rl.writeLimiter`, đặt **sau** `verifyToken`/`requireRole`).
  - Thêm route ghi mới thì gắn limiter phù hợp. Khoá đếm theo IP phải dùng `ipKeyGenerator`.

## Môi trường và deploy

- Mẫu biến: [.env.example](.env.example). `.env` local trỏ Postgres và Redis local; **không bao giờ** trỏ `.env` local lên DB hay Redis production.
- **Production:** Render service `sdl-backend` tự deploy khi push lên `main`. DB là **Neon** (Singapore), Redis là **Upstash**. Biến trên Render: `DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME`, `NODE_ENV=production` (bắt buộc, SSL chỉ bật khi production), `REDIS_URL`.
- `REDIS_URL` phải là `rediss://...`, không có dấu nháy. Giá trị sai định dạng làm `createClient` ném `Invalid URL` lúc khởi động, khiến deploy fail ("Exited with status 1").
- **AI Service đang chết** (Render và Railway đều đã xoá; kiểm tra 11/11/2026), nên `/api/ai/*` lỗi ở production. Không sửa phần RAG trừ khi được yêu cầu.
- Script bảo trì production trong `scratch/` đọc `PROD_DATABASE_URL` / `PROD_REDIS_URL` từ env. **Không commit mật khẩu hay chuỗi kết nối thật** vào bất kỳ file nào.

## Quy trình làm việc

- **Constitution** [.specify/memory/constitution.md](.specify/memory/constitution.md) là quy tắc cao nhất của repo; khi mâu thuẫn với file này thì constitution thắng. Thay đổi nhiều file đi theo Spec Kit (`/speckit-specify` → `plan` → `tasks` → `implement`); sửa lỗi đi theo skill `test-driven-development`. Skill nằm trong `.claude/skills/`.
- **Backlog** [docs/BACKLOG.md](docs/BACKLOG.md): mọi điểm phát hiện nhưng chưa sửa (ngoài phạm vi, chờ quyết định, hoặc để bước sau) **phải** được ghi vào đây ngay khi phát hiện; làm xong thì chuyển xuống "Đã xong" kèm commit.
- Lộ trình nâng cấp đã chốt và thiết kế auth mới (access/refresh token, cookie httpOnly, nhiều thiết bị): xem mục "Quyết định kỹ thuật" trong `../PROJECT_CONTEXT.local.md`.
- Làm rõ yêu cầu và lên kế hoạch trước khi code; thay đổi đúng phạm vi, không dọn code không liên quan (theo `.cursorrules` và `PROJECT_CONTEXT.local.md` ở thư mục cha).
- Theo `PROJECT_CONTEXT.local.md`: xong một tác vụ code hoặc fix bug thì commit và push lên `main`, việc này kích hoạt deploy Render. Trước khi push, chạy `node --check` cho các file đã sửa và kiểm tra diff không chứa bí mật.
- Sau khi xong việc, cập nhật mục "Đã hoàn thành" và "Nhật ký thay đổi" trong `../PROJECT_CONTEXT.local.md`.
