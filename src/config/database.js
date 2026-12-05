const { Pool } = require('pg');
require('dotenv').config();

const pool = new Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
    port: process.env.DB_PORT,
    ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false
});

// Kết nối đang rảnh bị DB cắt (Neon tạm dừng khi vắng khách, mạng chập...) → pg phát 'error' trên pool.
// Không có listener thì Node coi là lỗi không ai bắt và tắt cả server. Pool đã tự bỏ kết nối hỏng,
// lần sau cần sẽ mở kết nối mới — chỉ cần ghi log.
pool.on('error', (err) => {
    console.error('[db] Kết nối rảnh trong pool bị lỗi, đã loại bỏ:', err.message);
});

// Test connection + migration tự động khi khởi động.
// Bỏ qua khi chạy Jest: DB test đã được nạp schema sẵn (tests/setup/globalSetup.js),
// và migration chạy song song sẽ giành DB với test (ví dụ setval lại sequence).
if (process.env.NODE_ENV !== 'test') pool.query('SELECT NOW()', async (err, res) => {
    if (err) {
        console.error('❌ Lỗi kết nối Database:', err.message);
    } else {
        console.log('✅ Database đã kết nối lúc:', res.rows[0].now);
        
        // Tự động tạo bảng book_images cho bộ sưu tập ảnh chi tiết nếu chưa có
        try {
            await pool.query(`
                CREATE TABLE IF NOT EXISTS book_images (
                    id SERIAL PRIMARY KEY,
                    book_id INT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                    image_url TEXT NOT NULL,
                    display_order INT NOT NULL DEFAULT 0,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                );
            `);
            console.log('✅ Migration: Đã kiểm tra/tạo bảng book_images thành công.');
        } catch (imgTableErr) {
            console.error('❌ Migration book_images gặp lỗi:', imgTableErr.message);
        }
        
        // B88: đã bỏ các câu `ADD CONSTRAINT unique_cart_book / unique_inventory_book / unique_coupons_code`: bảng đã
        // có UNIQUE gốc từ schema (cart_items(cart_id, book_id), inventory PK(book_id), coupons(code)), các câu này
        // chỉ tạo index thứ hai y hệt. Bản thừa trên DB cũ được xoá ở cuối (dropDuplicateIndexSql).

        // Dọn mã giảm giá trùng (khác nhau chỉ ở hoa / thường), giữ bản có id nhỏ nhất
        try {
            const cleanCouponsRes = await pool.query(`
                DELETE FROM coupons
                WHERE id NOT IN (
                    SELECT MIN(id)
                    FROM coupons
                    GROUP BY UPPER(code)
                );
            `);
            if (cleanCouponsRes.rowCount > 0) {
                console.log(`✅ Migration: Đã dọn dẹp ${cleanCouponsRes.rowCount} mã giảm giá bị trùng lặp.`);
            }
        } catch (migErr) {
            console.error('❌ Migration dọn mã giảm giá trùng gặp lỗi:', migErr.message);
        }

        // Tự động kiểm tra cấu trúc bảng orders và cập nhật các dòng có created_at bị NULL về thời gian hiện tại
        try {
            const colsRes = await pool.query(`
                SELECT column_name 
                FROM information_schema.columns 
                WHERE table_name = 'orders'
            `);
            console.log('📊 Cấu trúc bảng orders (các cột):', colsRes.rows.map(r => r.column_name).join(', '));

            // Tự động kiểm tra/thêm cột cancel_reason nếu chưa có
            await pool.query(`
                ALTER TABLE orders 
                ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
            `);
            console.log('✅ Migration: Đã kiểm tra/thêm cột cancel_reason vào bảng orders.');

            // Tự động kiểm tra/thêm cột is_bestseller vào bảng books nếu chưa có
            await pool.query(`
                ALTER TABLE books 
                ADD COLUMN IF NOT EXISTS is_bestseller BOOLEAN DEFAULT FALSE;
            `);
            console.log('✅ Migration: Đã kiểm tra/thêm cột is_bestseller vào bảng books.');

            // Tự động sửa lỗi used_count = NULL trên bảng coupons
            try {
                // Đảm bảo cột used_count có giá trị mặc định là 0
                await pool.query(`
                    ALTER TABLE coupons 
                    ALTER COLUMN used_count SET DEFAULT 0;
                `);
                console.log('✅ Migration: Đã thiết lập DEFAULT 0 cho cột used_count bảng coupons.');

                // Cập nhật tất cả các coupon có used_count bị NULL về 0
                const couponUpdate = await pool.query(`
                    UPDATE coupons 
                    SET used_count = 0 
                    WHERE used_count IS NULL;
                `);
                if (couponUpdate.rowCount > 0) {
                    console.log(`✅ Migration: Đã tự động cập nhật used_count từ NULL về 0 cho ${couponUpdate.rowCount} mã giảm giá.`);
                }
            } catch (couponErr) {
                console.error('❌ Migration coupons gặp lỗi:', couponErr.message);
            }

            const updateRes = await pool.query(`
                UPDATE orders 
                SET created_at = CURRENT_TIMESTAMP 
                WHERE created_at IS NULL
            `);
            const updateRes2 = await pool.query(`
                UPDATE orders 
                SET updated_at = CURRENT_TIMESTAMP 
                WHERE updated_at IS NULL
            `);
            if (updateRes.rowCount > 0 || updateRes2.rowCount > 0) {
                console.log(`✅ Migration: Đã tự động cập nhật timestamps cho đơn hàng bị NULL (created_at: ${updateRes.rowCount}, updated_at: ${updateRes2.rowCount}).`);
            }

            // Tự động sửa lỗi created_at = NULL trên bảng inventory_transactions
            try {
                // Thiết lập DEFAULT CURRENT_TIMESTAMP cho created_at trên bảng inventory_transactions nếu chưa có
                await pool.query(`
                    ALTER TABLE inventory_transactions 
                    ALTER COLUMN created_at SET DEFAULT CURRENT_TIMESTAMP;
                `);
                console.log('✅ Migration: Đã thiết lập DEFAULT CURRENT_TIMESTAMP cho cột created_at bảng inventory_transactions.');

                // Quét cập nhật các dòng đang bị NULL về thời gian hiện tại
                const txUpdate = await pool.query(`
                    UPDATE inventory_transactions 
                    SET created_at = CURRENT_TIMESTAMP 
                    WHERE created_at IS NULL;
                `);
                if (txUpdate.rowCount > 0) {
                    console.log(`✅ Migration: Đã tự động cập nhật created_at từ NULL về CURRENT_TIMESTAMP cho ${txUpdate.rowCount} dòng lịch sử kho.`);
                }
            } catch (txErr) {
                console.error('❌ Migration inventory_transactions timestamps gặp lỗi:', txErr.message);
            }

            // Tự động sửa lỗi created_at = NULL trên bảng users
            try {
                // Đảm bảo cột created_at tồn tại và có giá trị mặc định là CURRENT_TIMESTAMP
                await pool.query(`
                    ALTER TABLE users 
                    ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;
                `);
                await pool.query(`
                    ALTER TABLE users 
                    ALTER COLUMN created_at SET DEFAULT CURRENT_TIMESTAMP;
                `);
                console.log('✅ Migration: Đã kiểm tra/thiết lập DEFAULT CURRENT_TIMESTAMP cho cột created_at bảng users.');

                // Quét cập nhật các dòng đang bị NULL về thời gian hiện tại
                const userUpdate = await pool.query(`
                    UPDATE users 
                    SET created_at = CURRENT_TIMESTAMP 
                    WHERE created_at IS NULL;
                `);
                if (userUpdate.rowCount > 0) {
                    console.log(`✅ Migration: Đã tự động cập nhật created_at từ NULL về CURRENT_TIMESTAMP cho ${userUpdate.rowCount} người dùng.`);
                }
            } catch (userErr) {
                console.error('❌ Migration users timestamps gặp lỗi:', userErr.message);
            }

            // Tự động kiểm tra/thêm cột session_id vào bảng users nếu chưa có
            try {
                await pool.query(`
                    ALTER TABLE users 
                    ADD COLUMN IF NOT EXISTS session_id VARCHAR(255);
                `);
                console.log('✅ Migration: Đã kiểm tra/thêm cột session_id vào bảng users.');
            } catch (sessionColErr) {
                console.error('❌ Migration users session_id gặp lỗi:', sessionColErr.message);
            }

            // Tự động kiểm tra/thêm cột reset_password_token và reset_password_expires vào bảng users
            try {
                await pool.query(`
                    ALTER TABLE users 
                    ADD COLUMN IF NOT EXISTS reset_password_token VARCHAR(255),
                    ADD COLUMN IF NOT EXISTS reset_password_expires TIMESTAMP;
                `);
                console.log('✅ Migration: Đã kiểm tra/thêm cột reset_password_token và reset_password_expires vào bảng users.');
            } catch (resetColErr) {
                console.error('❌ Migration users reset password columns gặp lỗi:', resetColErr.message);
            }

            // Tự động kiểm tra và sửa lỗi id bị NULL hoặc trùng lặp trên bảng users (tự phục hồi dữ liệu)
            try {
                // 1. Quét tìm xem có dòng nào id bị NULL không
                const nullIdRes = await pool.query(`SELECT COUNT(*) FROM users WHERE id IS NULL`);
                const nullCount = parseInt(nullIdRes.rows[0].count);
                if (nullCount > 0) {
                    console.log(`⚠️ Phát hiện ${nullCount} người dùng bị NULL id. Đang tự động sửa...`);
                    // Gán tạm id theo sequence
                    await pool.query(`
                        UPDATE users 
                        SET id = nextval(pg_get_serial_sequence('users', 'id'))
                        WHERE id IS NULL;
                    `);
                    console.log('✅ Đã sửa các id bị NULL.');
                }

                // 2. Kiểm tra xem có id nào bị trùng lặp không (nếu thiếu constraint PRIMARY KEY)
                const dupIdRes = await pool.query(`
                    SELECT id, COUNT(*) 
                    FROM users 
                    GROUP BY id 
                    HAVING COUNT(*) > 1
                `);
                if (dupIdRes.rows.length > 0) {
                    console.log(`⚠️ Phát hiện ${dupIdRes.rows.length} id bị trùng lặp trong bảng users! Đang tự động phân bổ lại id...`);
                    // Phân bổ lại id cho các dòng trùng lặp (chỉ giữ lại 1 dòng có id cũ, các dòng khác update lên id mới)
                    for (const row of dupIdRes.rows) {
                        const targetId = row.id;
                        // Lấy danh sách các ctid của các dòng trùng lặp
                        const rowsRes = await pool.query(`SELECT ctid FROM users WHERE id = $1`, [targetId]);
                        // Giữ dòng đầu tiên, các dòng sau update
                        for (let i = 1; i < rowsRes.rows.length; i++) {
                            const ctid = rowsRes.rows[i].ctid;
                            await pool.query(`
                                UPDATE users 
                                SET id = nextval(pg_get_serial_sequence('users', 'id'))
                                WHERE ctid = $1;
                            `, [ctid]);
                        }
                    }
                    console.log('✅ Đã phân bổ lại các id trùng lặp thành công.');
                }

                // 3. Đồng bộ hóa generator sequence cho users(id) để tránh lỗi trùng lặp khi insert mới
                await pool.query(`
                    SELECT setval(
                        pg_get_serial_sequence('users', 'id'), 
                        COALESCE((SELECT MAX(id) FROM users), 0)
                    );
                `);
                console.log('✅ Migration users id sequence: Đã đồng bộ hóa sequence generator thành công.');
            } catch (userKeyErr) {
                console.error('❌ Migration users keys/id gặp lỗi:', userKeyErr.message);
            }

            // Tự động kiểm tra/thêm cột is_featured vào bảng articles nếu chưa có
            try {
                await pool.query(`
                    ALTER TABLE articles 
                    ADD COLUMN IF NOT EXISTS is_featured BOOLEAN DEFAULT FALSE;
                `);
                console.log('✅ Migration: Đã kiểm tra/thêm cột is_featured vào bảng articles.');
            } catch (artErr) {
                console.error('❌ Migration articles is_featured gặp lỗi:', artErr.message);
            }

            // Tự động dọn dẹp các dòng trùng lặp trong bảng articles nếu có (giữ lại bản ghi đầu tiên)
            try {
                const cleanArticlesRes = await pool.query(`
                    DELETE FROM articles 
                    WHERE ctid NOT IN (
                        SELECT MIN(ctid) 
                        FROM articles 
                        GROUP BY id
                    );
                `);
                if (cleanArticlesRes.rowCount > 0) {
                    console.log(`✅ Migration articles: Đã dọn dẹp ${cleanArticlesRes.rowCount} bài viết bị trùng lặp.`);
                }
            } catch (cleanArtErr) {
                console.error('❌ Migration articles cleanup gặp lỗi:', cleanArtErr.message);
            }

            // Đảm bảo cột id có ràng buộc PRIMARY KEY nếu chưa có
            try {
                await pool.query(`
                    ALTER TABLE articles ADD PRIMARY KEY (id);
                `);
            } catch (pkErr) {
                if (pkErr.code === '42P16' || pkErr.message.includes('already exists') || pkErr.message.includes('already a primary key') || pkErr.message.includes('multiple primary keys')) {
                    console.log('ℹ️ Migration articles: Ràng buộc PRIMARY KEY cho articles đã tồn tại. Bỏ qua.');
                } else {
                    console.error('❌ Migration articles PRIMARY KEY gặp lỗi:', pkErr.message);
                }
            }

            // Đảm bảo đồng bộ hóa sequence generator của bảng articles để tránh lỗi unique constraint articles_pkey
            try {
                await pool.query(`
                    SELECT setval(
                        pg_get_serial_sequence('articles', 'id'), 
                        COALESCE((SELECT MAX(id) FROM articles), 0)
                    );
                `);
                console.log('✅ Migration articles: Đã đồng bộ hóa sequence generator thành công.');
            } catch (seqErr) {
                console.error('❌ Migration articles sequence reset gặp lỗi:', seqErr.message);
            }

            // Đảm bảo cột created_at trong bảng articles có DEFAULT CURRENT_TIMESTAMP và cập nhật các dòng đang bị NULL
            try {
                await pool.query(`
                    ALTER TABLE articles 
                    ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;
                `);
                await pool.query(`
                    ALTER TABLE articles 
                    ALTER COLUMN created_at SET DEFAULT CURRENT_TIMESTAMP;
                `);
                console.log('✅ Migration articles: Đã kiểm tra/thiết lập DEFAULT CURRENT_TIMESTAMP cho cột created_at.');

                const artUpdate = await pool.query(`
                    UPDATE articles 
                    SET created_at = CURRENT_TIMESTAMP 
                    WHERE created_at IS NULL;
                `);
                if (artUpdate.rowCount > 0) {
                    console.log(`✅ Migration articles: Đã tự động cập nhật created_at từ NULL về CURRENT_TIMESTAMP cho ${artUpdate.rowCount} bài viết.`);
                }
            } catch (artDateErr) {
                console.error('❌ Migration articles created_at gặp lỗi:', artDateErr.message);
            }

            // Tự động kiểm tra/tạo bảng reviews và bổ sung ràng buộc UNIQUE(book_id, user_id)
            try {
                await pool.query(`
                    CREATE TABLE IF NOT EXISTS reviews (
                        id SERIAL PRIMARY KEY,
                        book_id INT REFERENCES books(id) ON DELETE CASCADE,
                        user_id INT REFERENCES users(id) ON DELETE CASCADE,
                        rating INT CHECK (rating >= 1 AND rating <= 5) NOT NULL,
                        comment TEXT,
                        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                        UNIQUE(book_id, user_id)
                    );
                `);
                console.log('✅ Migration: Đã kiểm tra/tạo bảng reviews.');

                // Dọn dẹp trùng lặp
                const cleanReviewsRes = await pool.query(`
                    DELETE FROM reviews 
                    WHERE id NOT IN (
                        SELECT MAX(id) 
                        FROM reviews 
                        GROUP BY book_id, user_id
                    );
                `);
                if (cleanReviewsRes.rowCount > 0) {
                    console.log(`✅ Migration reviews: Đã dọn dẹp ${cleanReviewsRes.rowCount} đánh giá bị trùng lặp.`);
                }

                // B88: UNIQUE (book_id, user_id) đã có từ CREATE TABLE reviews — không thêm bản thứ hai

                // Quét cập nhật các dòng đang bị NULL về thời gian hiện tại
                const revUpdate = await pool.query(`
                    UPDATE reviews 
                    SET created_at = CURRENT_TIMESTAMP 
                    WHERE created_at IS NULL;
                `);
                if (revUpdate.rowCount > 0) {
                    console.log(`✅ Migration reviews: Đã tự động cập nhật created_at từ NULL về CURRENT_TIMESTAMP cho ${revUpdate.rowCount} đánh giá.`);
                }
            } catch (revErr) {
                if (revErr.code === '42P16' || revErr.code === '42710' || revErr.message.includes('already exists') || revErr.message.includes('already a unique constraint')) {
                    console.log('ℹ️ Migration reviews: Ràng buộc UNIQUE cho reviews đã được đảm bảo. Bỏ qua.');
                } else {
                    console.error('❌ Migration reviews gặp lỗi:', revErr.message);
                }
            }
        } catch (orderErr) {
            console.error('❌ Lỗi kiểm tra/cập nhật bảng orders hoặc coupons:', orderErr.message);
        }

        // Bảng refresh token cho đăng nhập nhiều thiết bị (spec 002). Chỉ lưu băm SHA-256.
        try {
            await pool.query(`
                CREATE TABLE IF NOT EXISTS refresh_tokens (
                    id SERIAL PRIMARY KEY,
                    user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    token_hash CHAR(64) NOT NULL UNIQUE,
                    family_id UUID NOT NULL,
                    expires_at TIMESTAMP NOT NULL,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    revoked_at TIMESTAMP NULL,
                    revoked_reason VARCHAR(20) NULL,
                    user_agent TEXT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id);
                CREATE INDEX IF NOT EXISTS idx_refresh_tokens_family ON refresh_tokens(family_id);
            `);
            console.log('✅ Migration: Đã kiểm tra/tạo bảng refresh_tokens.');
        } catch (rtErr) {
            console.error('❌ Migration refresh_tokens gặp lỗi:', rtErr.message);
        }

        // B55: email không phân biệt hoa thường — chặn hai tài khoản chỉ khác kiểu chữ, và giúp
        // `WHERE LOWER(email) = $1` dùng được index. Không sửa dữ liệu cũ. Nếu DB đã có email trùng khác
        // kiểu chữ thì tạo index thất bại: chỉ ghi log (server vẫn chạy, findByEmail vẫn đúng), xử lý tay.
        try {
            await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_key ON users (LOWER(email))');
            console.log('✅ Migration: Đã kiểm tra/tạo unique index users_email_lower_key.');
        } catch (emailErr) {
            console.error('❌ Migration users_email_lower_key gặp lỗi (có email trùng khác kiểu chữ?):', emailErr.message);
        }

        // Spec 005 — đăng nhập bằng Google: mã định danh Google (sub), thời điểm email được xác minh,
        // tài khoản chỉ dùng Google không có mật khẩu (password_hash NULL). Không sửa dữ liệu cũ.
        try {
            await pool.query(`
                ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub VARCHAR(255);
                ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMP;
                ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
                CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub_key ON users (google_sub);
            `);
            console.log('✅ Migration: Đã kiểm tra/thêm google_sub, email_verified_at; password_hash cho phép NULL.');
        } catch (googleErr) {
            console.error('❌ Migration đăng nhập Google gặp lỗi:', googleErr.message);
        }

        // B75: mỗi link PayOS một orderCode riêng lấy từ sequence (dải ≥ 1 tỉ để không trùng orderCode = id đơn
        // của link kiểu cũ) + lưu checkout_url để "Thanh toán lại" dùng lại link còn hiệu lực
        try {
            await pool.query(`
                ALTER TABLE payments ADD COLUMN IF NOT EXISTS checkout_url TEXT;
                ALTER TABLE payments ADD COLUMN IF NOT EXISTS payos_order_code BIGINT;
                CREATE SEQUENCE IF NOT EXISTS payos_order_code_seq START WITH 1000000000;
                CREATE UNIQUE INDEX IF NOT EXISTS payments_payos_order_code_key ON payments (payos_order_code);
            `);
            console.log('✅ Migration: Đã kiểm tra/thêm payments.checkout_url, payments.payos_order_code.');
        } catch (payosCodeErr) {
            console.error('❌ Migration payments.payos_order_code gặp lỗi:', payosCodeErr.message);
        }

        // Spec 006 — xoá tài khoản là xoá mềm + ẩn danh hoá: NULL = tài khoản đang tồn tại
        try {
            await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP NULL');
            console.log('✅ Migration: Đã kiểm tra/thêm users.deleted_at.');
        } catch (deletedAtErr) {
            console.error('❌ Migration users.deleted_at gặp lỗi:', deletedAtErr.message);
        }

        // B70: luật kho ở tầng DB — số lượng không âm, giữ chỗ không vượt tồn kho (available_qty là hàng
        // đang có trong kho, GỒM phần giữ chỗ). Nếu dữ liệu cũ vi phạm thì ALTER thất bại, không đổi gì:
        // chỉ ghi log (server vẫn chạy), sửa dữ liệu tay rồi deploy lại.
        try {
            await pool.query(`
                DO $$ BEGIN
                    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_qty_check') THEN
                        ALTER TABLE inventory ADD CONSTRAINT inventory_qty_check CHECK (
                            available_qty >= 0 AND reserved_qty >= 0 AND sold_qty >= 0
                            AND reserved_qty <= available_qty
                        );
                    END IF;
                END $$;
            `);
            console.log('✅ Migration: Đã kiểm tra/thêm ràng buộc inventory_qty_check.');
        } catch (invErr) {
            console.error('❌ Migration inventory_qty_check gặp lỗi (dữ liệu kho cũ vi phạm?):', invErr.message);
        }

        // B93: xoá sách không được xoá theo dòng hàng của đơn cũ — khoá ngoại order_items → books thành RESTRICT
        try {
            const { ORDER_ITEMS_BOOK_FK_RESTRICT_SQL } = require('./foreignKeys');
            await pool.query(ORDER_ITEMS_BOOK_FK_RESTRICT_SQL);
            console.log('✅ Migration: Khoá ngoại order_items → books là ON DELETE RESTRICT.');
        } catch (fkErr) {
            console.error('❌ Migration khoá ngoại order_items → books gặp lỗi:', fkErr.message);
        }

        // Spec 006: xoá người dùng là xoá mềm — không đường nào xoá cứng khách có đơn làm mất đơn hàng
        try {
            const { ORDERS_USER_FK_RESTRICT_SQL } = require('./foreignKeys');
            await pool.query(ORDERS_USER_FK_RESTRICT_SQL);
            console.log('✅ Migration: Khoá ngoại orders → users là ON DELETE RESTRICT.');
        } catch (fkErr) {
            console.error('❌ Migration khoá ngoại orders → users gặp lỗi:', fkErr.message);
        }

        // B84: index cho mọi khoá ngoại (danh sách và lý do trong config/indexes.js). Từng câu riêng: bảng nào
        // chưa có (vd bảng của AI service) thì chỉ ghi log, các index khác vẫn được tạo. Bảng còn nhỏ nên
        // CREATE INDEX thường (khoá ghi trong vài mili-giây) là đủ, không cần CONCURRENTLY.
        const { FK_INDEXES, createIndexSql } = require('./indexes');
        let fkIndexFailures = 0;
        for (const index of FK_INDEXES) {
            try {
                await pool.query(createIndexSql(index));
            } catch (idxErr) {
                fkIndexFailures++;
                console.error(`❌ Migration index ${index.name} gặp lỗi:`, idxErr.message);
            }
        }
        console.log(`✅ Migration: Đã kiểm tra/tạo ${FK_INDEXES.length - fkIndexFailures}/${FK_INDEXES.length} index khoá ngoại.`);

        // B88: xoá index trùng lặp — chỉ khi còn một index tương đương khác (xem config/indexes.js)
        const { DUPLICATE_INDEXES, dropDuplicateIndexSql } = require('./indexes');
        for (const index of DUPLICATE_INDEXES) {
            try {
                await pool.query(dropDuplicateIndexSql(index));
            } catch (dupErr) {
                console.error(`❌ Migration xoá index trùng ${index.name} gặp lỗi:`, dupErr.message);
            }
        }
        console.log('✅ Migration: Đã kiểm tra/xoá index trùng lặp.');
    }
});

module.exports = pool;