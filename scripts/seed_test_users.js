require('dotenv').config();

// B38: mật khẩu KHÔNG ghi trong repo (repo public) — đặt SEED_PASSWORD trong .env local hoặc truyền khi chạy.
// Kiểm tra TRƯỚC khi nạp database.js (nạp là chạy migration ngay) để thiếu biến thì dừng sạch.
const password = process.env.SEED_PASSWORD;
if (!password || password.length < 8) {
    console.error('❌ Thieu SEED_PASSWORD (it nhat 8 ky tu). Vi du: SEED_PASSWORD=... npm run seed:users');
    process.exit(1);
}

const pool = require('../src/config/database');
const bcrypt = require('bcryptjs');

async function seedTestUsers() {
    const passwordHash = await bcrypt.hash(password, 10);

    const testUsers = [
        { email: 'admin@test.vn', fullName: 'Quản trị viên', role: 'ADMIN' },
        { email: 'curator@test.vn', fullName: 'Người quản thủ', role: 'CURATOR' },
        { email: 'customer@test.vn', fullName: 'Khách hàng', role: 'CUSTOMER' }
    ];

    try {
        console.log('⏳ Dang tao 3 tai khoan thu nghiem...');
        for (const user of testUsers) {
            const userQuery = `
                INSERT INTO users (email, password_hash, role, is_active)
                VALUES ($1, $2, $3, true)
                ON CONFLICT (email) 
                DO UPDATE SET 
                    password_hash = EXCLUDED.password_hash,
                    role = EXCLUDED.role,
                    is_active = true
                RETURNING id, email, role;
            `;
            const res = await pool.query(userQuery, [user.email, passwordHash, user.role]);
            const userId = res.rows[0].id;

            const profileQuery = `
                INSERT INTO user_profiles (user_id, full_name)
                VALUES ($1, $2)
                ON CONFLICT (user_id)
                DO UPDATE SET
                    full_name = EXCLUDED.full_name;
            `;
            await pool.query(profileQuery, [userId, user.fullName]);

            console.log(`✅ Da tao/cap nhat tai khoan: ${res.rows[0].email} [${res.rows[0].role}]`);
        }
        console.log('\n🎉 Da khoi tao thanh cong 3 tai khoan local test!');
        console.log('Mat khau: gia tri SEED_PASSWORD (khong in ra).');
    } catch (err) {
        console.error('❌ Loi khi khoi tao tai khoan test:', err.message);
    } finally {
        pool.end();
    }
}

seedTestUsers();
