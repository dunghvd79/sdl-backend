// B93: dòng hàng của đơn (order_items) là dữ liệu lịch sử — xoá sách KHÔNG được kéo theo.
// Khoá ngoại cũ là ON DELETE CASCADE → đổi sang RESTRICT: sách đã có trong đơn thì DB từ chối xoá (lỗi 23503),
// controller trả 400 và hướng dẫn chuyển sang trạng thái Tạm ẩn.
// Idempotent: chỉ đổi khi còn khoá ngoại không phải RESTRICT; cả khối DO là một câu lệnh nên chạy nguyên tử.
const ORDER_ITEMS_BOOK_FK_RESTRICT_SQL = `
    DO $$
    DECLARE fk record;
    BEGIN
        FOR fk IN
            SELECT conname FROM pg_constraint
            WHERE contype = 'f' AND conrelid = 'order_items'::regclass AND confrelid = 'books'::regclass
              AND confdeltype <> 'r'
        LOOP
            EXECUTE format('ALTER TABLE order_items DROP CONSTRAINT %I', fk.conname);
        END LOOP;

        IF NOT EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE contype = 'f' AND conrelid = 'order_items'::regclass AND confrelid = 'books'::regclass
        ) THEN
            ALTER TABLE order_items ADD CONSTRAINT order_items_book_id_fkey
                FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE RESTRICT;
        END IF;
    END $$;
`;

module.exports = { ORDER_ITEMS_BOOK_FK_RESTRICT_SQL };
