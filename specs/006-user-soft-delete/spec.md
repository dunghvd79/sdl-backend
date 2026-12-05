# Feature Specification: Xoá tài khoản người dùng bằng xoá mềm + ẩn danh hoá

**Feature Branch**: `main` (làm trực tiếp, theo quy trình của repo)

**Created**: 05/12/2026

**Status**: Draft

**Input**: User description: "Xoá tài khoản người dùng bằng xoá mềm + ẩn danh hoá cho Pigeon Bookstore (backlog B94), thay cho xoá cứng hiện nay. [...] Đơn hàng, dòng hàng, thanh toán giữ nguyên, KỂ CẢ thông tin giao hàng lưu trong đơn; đánh giá sách giữ nguyên, hiển thị tên 'Người dùng đã xoá'; khoá ngoại orders.user_id đổi sang RESTRICT [...]" (nguyên văn đầy đủ: backlog B94 trong `docs/BACKLOG.md`)

## Bối cảnh

Hiện nay, khi quản trị viên bấm "Xóa tài khoản người dùng", hệ thống xoá vĩnh viễn tài khoản **cùng toàn bộ đơn hàng, dòng hàng, đánh giá, lịch sử dùng mã giảm giá** của người đó. Doanh thu, thống kê bán hàng, lịch sử kho và điểm đánh giá của sách vì thế thay đổi ngược về quá khứ. Ngoài ra, hệ thống không có cách nào ngăn một lệnh xoá trực tiếp vào dữ liệu làm mất đơn hàng.

Chủ dự án đã chốt (05/12/2026): "Khoá" và "Xoá" là hai hành động riêng; "Xoá" giữ lại mọi dữ liệu giao dịch nhưng xoá thông tin định danh của tài khoản.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Xoá tài khoản mà không mất dữ liệu giao dịch (Priority: P1)

Quản trị viên xoá tài khoản của một khách hàng (khách yêu cầu, hoặc tài khoản rác). Sau khi xoá, mọi đơn hàng khách đã đặt vẫn còn nguyên — số tiền, sách đã mua, trạng thái, thông tin người nhận — nên doanh thu, thống kê và hoá đơn in lại không thay đổi. Các đánh giá khách đã viết vẫn hiển thị, nhưng dưới tên "Người dùng đã xoá".

**Why this priority**: Đây là lý do của tính năng: hành động xoá hiện tại làm mất dữ liệu tài chính, không thể khôi phục.

**Independent Test**: Tạo khách có 2 đơn hàng (1 đã giao, 1 đã huỷ) và 1 đánh giá; ghi lại doanh thu, số đơn, điểm trung bình của sách; xoá khách; so sánh lại — mọi con số giống hệt, đơn và đánh giá vẫn còn.

**Acceptance Scenarios**:

1. **Given** khách có đơn hàng đã giao, **When** quản trị viên xoá tài khoản, **Then** đơn hàng, dòng hàng, thanh toán vẫn còn nguyên, kể cả tên / SĐT / địa chỉ người nhận lưu trong đơn; tổng doanh thu và số đơn trên trang thống kê không đổi.
2. **Given** khách đã viết đánh giá cho một cuốn sách, **When** tài khoản bị xoá, **Then** đánh giá vẫn hiển thị trên trang sách với tên người viết là "Người dùng đã xoá"; điểm trung bình và số lượt đánh giá của sách không đổi.
3. **Given** tài khoản vừa bị xoá, **When** xem dữ liệu tài khoản đó, **Then** không còn email thật, họ tên thật, SĐT, địa chỉ, mật khẩu, liên kết Google, mã đặt lại mật khẩu; họ tên là "Người dùng đã xoá"; có ghi nhận thời điểm xoá.
4. **Given** khách có giỏ hàng, danh sách yêu thích, thông báo, hồ sơ mở rộng và lịch sử trò chuyện với trợ lý AI, **When** tài khoản bị xoá, **Then** các dữ liệu đó bị xoá.
5. **Given** quản trị viên đang đăng nhập, **When** tự xoá tài khoản của chính mình, **Then** bị từ chối với thông báo "Không thể tự xóa tài khoản của chính mình!" (giữ quy tắc hiện có).

---

### User Story 2 - Tài khoản đã xoá không thể dùng lại; email được giải phóng (Priority: P1)

Sau khi bị xoá, người đó không thể vào lại tài khoản cũ bằng bất kỳ cách nào. Nếu muốn quay lại cửa hàng, họ đăng ký mới bằng chính email cũ và nhận một tài khoản hoàn toàn mới, không thấy dữ liệu của tài khoản cũ.

**Why this priority**: Nếu tài khoản đã xoá vẫn đăng nhập được (qua phiên còn hạn, Google, hay đặt lại mật khẩu) thì "xoá" không có ý nghĩa và là lỗ hổng bảo mật.

**Independent Test**: Đăng nhập khách trên một thiết bị → admin xoá tài khoản → phiên trên thiết bị đó không gia hạn được; đăng nhập mật khẩu, đăng nhập Google, quên mật khẩu bằng email cũ đều không vào được tài khoản cũ; đăng ký lại bằng email cũ thành công và tài khoản mới không có đơn hàng nào.

**Acceptance Scenarios**:

1. **Given** khách đang đăng nhập trên một hay nhiều thiết bị, **When** tài khoản bị xoá, **Then** mọi phiên đăng nhập bị thu hồi: lần gia hạn phiên kế tiếp thất bại và người dùng phải đăng nhập lại.
2. **Given** tài khoản đã xoá, **When** đăng nhập bằng email và mật khẩu cũ, **Then** bị từ chối với cùng thông báo như khi email không tồn tại (không tiết lộ rằng tài khoản từng tồn tại).
3. **Given** tài khoản đã xoá từng liên kết Google, **When** người đó đăng nhập bằng Google với cùng tài khoản Google, **Then** hệ thống không đưa họ vào tài khoản cũ (tạo tài khoản khách hàng mới như một người dùng Google lần đầu).
4. **Given** tài khoản đã xoá, **When** yêu cầu quên mật khẩu bằng email cũ, **Then** không có email đặt lại mật khẩu nào trỏ tới tài khoản cũ (phản hồi giống hệt trường hợp email không tồn tại).
5. **Given** tài khoản đã xoá, **When** đăng ký bằng email cũ, **Then** đăng ký thành công; tài khoản mới không có đơn hàng, đánh giá, giỏ hàng của tài khoản cũ.

---

### User Story 3 - Quản trị viên phân biệt "Khoá" và "Xoá" (Priority: P2)

Trên trang quản lý người dùng, quản trị viên thấy rõ: "Khoá" là tạm thời, mở lại được; "Xoá" là vĩnh viễn, xoá thông tin cá nhân nhưng giữ lịch sử mua hàng. Tài khoản đã xoá không còn nằm lẫn trong danh sách người dùng.

**Why this priority**: Câu cảnh báo hiện tại ("xóa vĩnh viễn ... lịch sử đơn hàng, đánh giá...") sẽ sai sau thay đổi; quản trị viên cần biết chính xác điều gì xảy ra trước khi bấm.

**Independent Test**: Mở hộp xác nhận xoá — nội dung mô tả đúng hành vi mới; xoá xong, người đó biến khỏi danh sách; thử mở khoá tài khoản đã xoá bị từ chối.

**Acceptance Scenarios**:

1. **Given** quản trị viên bấm "Xóa" một người dùng, **When** hộp xác nhận hiện ra, **Then** câu cảnh báo nói rõ: thông tin cá nhân và đăng nhập bị xoá vĩnh viễn, không hoàn tác; đơn hàng và đánh giá được giữ lại (ẩn danh); nếu chỉ muốn tạm chặn thì dùng "Khoá".
2. **Given** một tài khoản đã bị xoá, **When** quản trị viên xem danh sách người dùng, **Then** tài khoản đó không xuất hiện.
3. **Given** một tài khoản đã bị xoá, **When** quản trị viên tìm cách mở khoá, đổi vai trò hoặc xoá lần nữa, **Then** hệ thống từ chối như với người dùng không tồn tại.

---

### User Story 4 - Dữ liệu giao dịch được bảo vệ ở tầng lưu trữ (Priority: P2)

Bất kể lệnh xoá đến từ đâu (giao diện, script bảo trì, thao tác tay vào cơ sở dữ liệu), việc xoá hẳn một tài khoản đã có đơn hàng bị chính cơ sở dữ liệu từ chối.

**Why this priority**: Lớp phòng thủ cuối, giống cách đã làm cho sách (B93): sửa ở một chỗ trong mã nguồn không ngăn được đường khác.

**Independent Test**: Thử xoá hẳn trực tiếp một tài khoản có đơn hàng → bị từ chối, đơn còn nguyên; tài khoản chưa từng đặt hàng thì vẫn có thể xoá hẳn bằng tay khi cần dọn dữ liệu.

**Acceptance Scenarios**:

1. **Given** tài khoản có ít nhất một đơn hàng, **When** có lệnh xoá hẳn dòng tài khoản, **Then** lệnh bị từ chối, đơn hàng còn nguyên.
2. **Given** hệ thống đang chạy với dữ liệu thật, **When** bản cập nhật được triển khai, **Then** ràng buộc bảo vệ được áp dụng mà không làm mất hay thay đổi dữ liệu nào, và chạy lại nhiều lần không lỗi.

---

### Edge Cases

- **Khách còn đơn đang xử lý** (chờ thanh toán, đã xác nhận, đang đóng gói, đang giao): việc xoá bị từ chối với thông báo yêu cầu hoàn tất hoặc huỷ các đơn đó trước. Lý do: đơn chờ thanh toán trực tuyến vẫn có thể nhận tiền, đơn đang giao cần liên hệ người nhận.
- **Xoá tài khoản nhân viên** (quản trị viên / biên tập viên): được phép như khách hàng (trừ tự xoá chính mình); vai trò không còn tác dụng vì tài khoản không đăng nhập được.
- **Hai quản trị viên cùng xoá một người cùng lúc**: chỉ một lần xoá có hiệu lực, lần còn lại nhận "không tìm thấy người dùng"; dữ liệu không bị ẩn danh hoá hai lần sai lệch.
- **Đăng ký lại bằng email cũ ngay sau khi xoá**: thành công; hai tài khoản không bao giờ trùng email.
- **Mã định danh người dùng không hợp lệ hoặc không tồn tại** trên đường dẫn: trả "không tìm thấy", không lộ lỗi hệ thống.
- **Đơn cũ của tài khoản đã xoá** trên trang quản trị đơn hàng: vẫn mở được, hiển thị khách là "Người dùng đã xoá", thông tin giao hàng giữ nguyên; in lại hoá đơn ra kết quả như trước khi xoá.
- **Mã giảm giá đã dùng**: lịch sử dùng mã gắn với đơn được giữ, để giới hạn lượt dùng và thống kê mã giảm giá không đổi.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Hệ thống MUST giữ nguyên mọi đơn hàng, dòng hàng, thanh toán và lịch sử dùng mã giảm giá của tài khoản bị xoá, kể cả tên / SĐT / địa chỉ người nhận lưu trong đơn.
- **FR-002**: Khi xoá, hệ thống MUST thay thông tin định danh của tài khoản: email thành một địa chỉ không dùng được để nhận thư, duy nhất theo tài khoản; họ tên thành "Người dùng đã xoá"; xoá SĐT, địa chỉ, mật khẩu, liên kết Google, mã đặt lại mật khẩu và hạn của nó.
- **FR-003**: Hệ thống MUST ghi nhận thời điểm xoá và đánh dấu tài khoản không còn hoạt động.
- **FR-004**: Hệ thống MUST thu hồi mọi phiên đăng nhập của tài khoản ngay khi xoá.
- **FR-005**: Hệ thống MUST xoá giỏ hàng, danh sách yêu thích, thông báo, hồ sơ mở rộng và lịch sử trò chuyện với trợ lý AI của tài khoản bị xoá.
- **FR-006**: Hệ thống MUST giữ các đánh giá của tài khoản bị xoá và hiển thị tên người viết là "Người dùng đã xoá" ở mọi nơi đánh giá được hiển thị.
- **FR-007**: Toàn bộ thao tác xoá (FR-002 → FR-005) MUST thành công cùng nhau hoặc không thay đổi gì.
- **FR-008**: Hệ thống MUST từ chối xoá tài khoản còn đơn hàng chưa ở trạng thái cuối (đã giao hoặc đã huỷ), với thông báo tiếng Việt nêu cách xử lý.
- **FR-009**: Hệ thống MUST từ chối quản trị viên tự xoá chính mình (giữ quy tắc hiện có).
- **FR-010**: Tài khoản đã xoá MUST không đăng nhập được bằng mật khẩu, Google, hay đặt lại mật khẩu; các phản hồi MUST giống hệt trường hợp tài khoản không tồn tại.
- **FR-011**: Email cũ của tài khoản đã xoá MUST đăng ký lại được và tạo ra tài khoản mới tách biệt hoàn toàn.
- **FR-012**: Tài khoản đã xoá MUST không xuất hiện trong danh sách người dùng của quản trị; mọi thao tác quản trị lên tài khoản đã xoá (mở khoá, đổi vai trò, xoá lại) MUST bị từ chối như với người dùng không tồn tại.
- **FR-013**: Tầng lưu trữ MUST từ chối xoá hẳn một tài khoản đã có đơn hàng; việc áp dụng ràng buộc này trên dữ liệu thật MUST không làm mất dữ liệu và chạy lại được nhiều lần.
- **FR-014**: Hộp xác nhận xoá trên trang quản trị MUST mô tả đúng hành vi mới (xoá vĩnh viễn thông tin cá nhân, giữ đơn hàng và đánh giá ẩn danh, gợi ý dùng "Khoá" nếu chỉ muốn tạm chặn).
- **FR-015**: Thống kê doanh thu và số đơn MUST không đổi sau khi xoá tài khoản; số liệu đếm người dùng / khách hàng MUST không tính tài khoản đã xoá.

### Key Entities

- **Tài khoản người dùng**: thêm trạng thái "đã xoá" (thời điểm xoá). Một tài khoản đã xoá vẫn tồn tại để đơn hàng và đánh giá còn chỗ tham chiếu, nhưng không còn thông tin định danh và không dùng được.
- **Đơn hàng**: chứng từ giao dịch, độc lập với vòng đời tài khoản; mang sẵn bản sao thông tin người nhận tại thời điểm đặt.
- **Đánh giá**: gắn với tài khoản; khi tài khoản đã xoá thì hiển thị ẩn danh nhưng vẫn tính vào điểm của sách.
- **Dữ liệu cá nhân phụ** (giỏ hàng, yêu thích, thông báo, hồ sơ mở rộng, lịch sử trò chuyện AI): không có giá trị lịch sử, bị xoá cùng tài khoản.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Sau khi xoá một tài khoản có đơn hàng, tổng doanh thu, số đơn, số dòng hàng và điểm trung bình / số lượt đánh giá của mọi cuốn sách liên quan giống hệt trước khi xoá (0 sai lệch).
- **SC-002**: 0 trường thông tin định danh (email thật, họ tên, SĐT, địa chỉ, mật khẩu, liên kết Google, mã đặt lại mật khẩu) còn lại trên tài khoản đã xoá.
- **SC-003**: 100% các đường vào tài khoản cũ (phiên đang mở, đăng nhập mật khẩu, Google, đặt lại mật khẩu) bị chặn ngay sau khi xoá; không cần chờ phiên hết hạn để không gia hạn được nữa.
- **SC-004**: Người dùng đã bị xoá có thể đăng ký lại bằng email cũ ngay lập tức, thành công ở lần thử đầu tiên.
- **SC-005**: 0 cách xoá hẳn tài khoản có đơn hàng thành công, kể cả thao tác trực tiếp vào cơ sở dữ liệu.
- **SC-006**: Quản trị viên đọc hộp xác nhận xoá hiểu đúng rằng đơn hàng được giữ lại (câu cảnh báo không còn nhắc "xoá lịch sử đơn hàng").

## Assumptions

- Giữ thông tin giao hàng trong đơn là có căn cứ: đơn hàng là chứng từ giao dịch cần lưu (chủ dự án chốt 05/12/2026). Xoá dữ liệu giao hàng trong đơn sau một thời hạn lưu trữ là ngoài phạm vi.
- Khách hàng chưa có chức năng tự xoá tài khoản; chỉ quản trị viên xoá. Tự xoá là ngoài phạm vi (có thể làm sau, dùng lại cùng quy trình).
- Lịch sử dùng mã giảm giá gắn với đơn hàng nên được giữ (để giới hạn lượt dùng mỗi người và thống kê mã không đổi), dù yêu cầu ban đầu không nhắc tới.
- Hồ sơ mở rộng và lịch sử trò chuyện AI là dữ liệu cá nhân không có giá trị giao dịch nên bị xoá (giống hành vi hiện tại).
- Không có giao diện xem / khôi phục tài khoản đã xoá; xoá là vĩnh viễn.
- Từ chối xoá khi còn đơn đang xử lý: chủ dự án xác nhận 05/12/2026.
- Tính năng chỉ dựa vào các cơ chế sẵn có: khoá tài khoản, thu hồi phiên (spec 002), đăng nhập Google theo định danh Google (spec 005).
