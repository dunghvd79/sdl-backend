// Khoá ngoại tới dữ liệu giao dịch (đơn hàng, dòng hàng) phải là ON DELETE RESTRICT: xoá sách / người dùng
// KHÔNG được kéo theo dữ liệu lịch sử. Các khoá ngoại cũ là ON DELETE CASCADE → đổi sang RESTRICT; DB từ chối
// xoá bằng lỗi 23503.
// - B93: order_items.book_id → books (xoá sách đã bán → 400, hướng dẫn "Tạm ẩn")
// - Spec 006: orders.user_id → users (xoá người dùng là xoá mềm + ẩn danh hoá, không xoá dòng users)
// Idempotent: chỉ đổi khi còn khoá ngoại không phải RESTRICT; cả khối DO là một câu lệnh nên chạy nguyên tử.
// Các tham số là hằng số trong code (không nhận dữ liệu người dùng).
function restrictForeignKeySql({ table, column, refTable, name }) {
    return `
    DO $$
    DECLARE fk record;
    BEGIN
        FOR fk IN
            SELECT conname FROM pg_constraint
            WHERE contype = 'f' AND conrelid = '${table}'::regclass AND confrelid = '${refTable}'::regclass
              AND confdeltype <> 'r'
        LOOP
            EXECUTE format('ALTER TABLE ${table} DROP CONSTRAINT %I', fk.conname);
        END LOOP;

        IF NOT EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE contype = 'f' AND conrelid = '${table}'::regclass AND confrelid = '${refTable}'::regclass
        ) THEN
            ALTER TABLE ${table} ADD CONSTRAINT ${name}
                FOREIGN KEY (${column}) REFERENCES ${refTable}(id) ON DELETE RESTRICT;
        END IF;
    END $$;
`;
}

const ORDER_ITEMS_BOOK_FK_RESTRICT_SQL = restrictForeignKeySql({
    table: 'order_items', column: 'book_id', refTable: 'books', name: 'order_items_book_id_fkey'
});

const ORDERS_USER_FK_RESTRICT_SQL = restrictForeignKeySql({
    table: 'orders', column: 'user_id', refTable: 'users', name: 'orders_user_id_fkey'
});

module.exports = { ORDER_ITEMS_BOOK_FK_RESTRICT_SQL, ORDERS_USER_FK_RESTRICT_SQL };
