# Kiểm toán lịch ngày ở P708

## Nguyên nhân và thay đổi

- Đọc production ngày 02/12/2026 theo giờ Việt Nam, ở revision 639. Phòng có sáu thành viên, kỳ 11 kết thúc ngày 28/11 và kỳ 12 chưa tồn tại. Thành viên chỉ được cập nhật ngày trong dòng hóa đơn của chính mình thuộc kỳ đã mở. Kỳ tháng 11 không có sai khác giữa dữ liệu cá nhân của tài khoản đang liên kết và ngày ở chung. Việc kiểm toán production chỉ đọc.
- Kiểm thử Chromium trước sửa chọn An từ tài khoản Bình. UI vẫn hiện Bình vì lần vẽ kế tiếp tự ghi đè lựa chọn theo quyền sửa. Lần vẽ hiện tách lựa chọn hiển thị khỏi điều kiện sửa. Danh sách theo ngày đọc từ bản ghi Firestore của phòng. [Giao diện lịch](../src/features/billing-cycle-history.js)
- Giao diện cũ thay cả lưới khi trạng thái ngày thay đổi và chờ máy chủ trả về mới tô ngày. Giao diện mới giữ các nút khi các ngày của kỳ giống nhau, tô tạm ngày đang lưu, chặn nhấp lặp cùng ngày trong lúc chờ và lấy lại giá trị xác nhận khi giao dịch lỗi. Thông báo thành công xuất hiện sau xác nhận của Firestore. [Giao diện lịch](../src/features/billing-cycle-history.js)
- Kỳ mặc định trước đây dựa vào tháng của thiết bị. Mặc định mới dùng giờ Việt Nam và biên kỳ 29–28. Khóa ISO được giữ cho kỳ mới. Khóa số cũ được tra trong biên kỳ thật để ngày 28 ở cuối kỳ và ngày 31 khi chuyển năm rơi đúng ngày. Dữ liệu cá nhân cũ được hợp nhất theo ngày để giữ các ngày đã lưu trong phòng. [Hàm ngày và kỳ](../src/core/billing-cycle-period.js) · [Giao dịch đồng bộ](../src/core/p708-secure-sync-engine.js)
- Khi tải lại, quá trình khôi phục xác thực tạo trạng thái trống theo kỳ mặc định. Lần vẽ từ trạng thái trống ghi đè kỳ người dùng vừa chọn. Giữ lựa chọn kỳ trong lúc xóa dữ liệu của phiên cũ để lịch mở lại đúng kỳ. [Khôi phục phiên](../src/boot/app-start.js)
- Nếu kỳ trước thiếu dòng của người dùng, lịch lấy người đầu tiên để hiển thị. Khi chuyển kỳ, lựa chọn xem tự động từng được mang sang và có thể làm cả lưới chỉ đọc. Thành viên hiện được ưu tiên dòng của mình khi chuyển kỳ, trừ khi đã chủ động chọn xem người khác. [Lựa chọn thành viên](../src/features/app-actions2.js)
- Safari mô phỏng bị hộp cài PWA chặn thao tác vì hộp được tự mở qua bộ hẹn giờ. Hướng dẫn vẫn có thể mở từ thẻ trên trang chủ khi người dùng bấm. [Hướng dẫn cài PWA](../src/features/mobile-install-guide.js)

## Quyền và chuẩn bị triển khai

Giữ các quy tắc Firestore hiện hành. Trưởng phòng quản lý kỳ, tài khoản thành viên đang hoạt động và được liên kết chỉ sửa dòng của mình trong kỳ mở, người chưa đăng nhập bị từ chối. Firestore lưu chung và truyền cập nhật qua snapshot. Bản ghi cá nhân tương thích được cập nhật cùng giao dịch. [Quy tắc Firestore](../firestore-secure.rules)

Workflow dùng quyền quản trị đã có để mở kỳ hiện tại còn thiếu. Nó chỉ thêm một khóa kỳ mới, tạo các dòng thành viên với số tiền bằng 0 và ngày ở trống, giữ kỳ cũ và kiểm tra giao nhau với kỳ tùy chỉnh. Hai lượt chạy đồng thời chỉ tạo một kỳ. Lịch tự động kiểm tra sau nửa đêm giờ Việt Nam. [Workflow mở kỳ](../.github/workflows/production-attendance-period.yml) · [Mã giao dịch](../.github/current-attendance-period.mjs)

Khi phát hành, chạy thủ công workflow **P708 Open Attendance Period** trên `main` với mặc định `apply=false` và đối chiếu kết quả. Kiểm toán ngày 02/12 cho thấy kỳ cần mở là 29/11/2026 – 28/12/2026. Chạy lại với `apply=true` để tạo kỳ, rồi triển khai bản PWA. Đây là thao tác tạo kỳ trống. Các kỳ và dữ liệu đã có được giữ nguyên. Để hoàn tác tự động hóa, vô hiệu workflow hoặc hoàn tác commit và giữ lại kỳ đã tạo, cùng các lượt điểm danh đã ghi.

## Xác minh thiết bị

Trên iPhone, kiểm tra Safari và bản PWA từ Màn hình chính. Trên Android kiểm tra Chrome và bản đã cài. Với hai tài khoản thành viên khác nhau, vào **Điện nước → Kỳ hiện tại**, bấm cùng một ngày, đối chiếu **Thành viên ở lại theo ngày**, tải lại và kiểm tra lại. Tắt mạng, thử bấm một ngày khác và kiểm tra màn hình báo ngoại tuyến. Bật lại mạng, cập nhật nếu PWA hiện nút đổi phiên bản, rồi thử lưu lại.

Các bài trình duyệt dùng Firebase Auth, Firestore và Hosting Emulator. iPhone và Android PWA chạy bằng hồ sơ thiết bị Playwright. Việc kiểm tra Safari trên macOS và PWA trên điện thoại thật cần các thiết bị tương ứng.
