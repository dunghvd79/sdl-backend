const { Pool } = require('pg');
const bcrypt = require('bcryptjs');

require('dotenv').config();
const productionConnectionString = process.env.PROD_DATABASE_URL;
if (!productionConnectionString) { console.error('❌ Thiếu biến môi trường PROD_DATABASE_URL (chuỗi kết nối Neon). Xem database/README.md.'); process.exit(1); }

const pool = new Pool({
    connectionString: productionConnectionString,
    ssl: {
        rejectUnauthorized: false
    }
});

// B38: mật khẩu KHÔNG ghi trong repo (repo public) — truyền qua biến môi trường khi chạy, không in ra
const password = process.env.SEED_PASSWORD;
if (!password || password.length < 12) { console.error('❌ Thiếu SEED_PASSWORD hoặc ngắn hơn 12 ký tự (tài khoản này nằm trên production).'); process.exit(1); }

async function seedProductionUsers() {
    const passwordHash = await bcrypt.hash(password, 10);

    const testUsers = [
        { email: 'admin@test.vn', fullName: 'Quản trị viên', role: 'ADMIN' },
        { email: 'curator@test.vn', fullName: 'Người quản thủ', role: 'CURATOR' },
        { email: 'customer@test.vn', fullName: 'Khách hàng', role: 'CUSTOMER' }
    ];

    try {
        console.log('⏳ Đang tạo 3 tài khoản thử nghiệm trên Production...');
        for (const user of testUsers) {
            const userQuery = `
                INSERT INTO users (email, password_hash, full_name, role, is_active)
                VALUES ($1, $2, $3, $4, true)
                ON CONFLICT (email) 
                DO UPDATE SET 
                password_hash = EXCLUDED.password_hash,
                full_name = EXCLUDED.full_name,
                role = EXCLUDED.role
                -- Không đụng is_active: tài khoản đã bị admin khoá (B38) thì chạy lại script cũng không mở khoá
                RETURNING id, email, role;
            `;
            const res = await pool.query(userQuery, [user.email, passwordHash, user.fullName, user.role]);
            const userId = res.rows[0].id;

            const profileQuery = `
                INSERT INTO user_profiles (user_id, full_name)
                VALUES ($1, $2)
                ON CONFLICT (user_id)
                DO UPDATE SET
                full_name = EXCLUDED.full_name;
            `;
            await pool.query(profileQuery, [userId, user.fullName]);

            console.log(`✅ Đã tạo tài khoản: ${res.rows[0].email} [${res.rows[0].role}]`);
        }
        console.log('\n🎉 Khởi tạo tài khoản trên Production thành công!');
        console.log('Mật khẩu: giá trị SEED_PASSWORD bạn đã truyền vào (không in ra).');
    } catch (err) {
        console.error('❌ Lỗi khi khởi tạo tài khoản trên Production:', err.message);
    } finally {
        await pool.end();
    }
}

seedProductionUsers();
