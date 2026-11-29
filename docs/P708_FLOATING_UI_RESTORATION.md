# Khôi phục giao diện biểu đồ nổi của P708

## Mốc tham chiếu

`f99b4f0` là mốc cuối trước khi bố cục hero có biểu đồ nổi được thay bằng dashboard mới. Mốc này có `hero-visual`, `preview-shell`, hoạt ảnh `previewFloat` và biểu đồ điện nước thật. `0619c0b` là bản trước đợt tinh gọn gần nhất. Ở mốc đó biểu đồ đã là thẻ tĩnh trong phần dưới trang chủ. Chi tiết “biểu đồ điện nước trôi nổi” xác định mốc `f99b4f0`. [Mã giao diện cũ](https://github.com/phatnbt/truc_nhat/tree/f99b4f0) · [Mốc ngay trước đợt tinh gọn](https://github.com/phatnbt/truc_nhat/tree/0619c0b)

## Phần khôi phục

- [index.html](../index.html) đặt lại bố cục hero hai cột, tiêu đề gradient, thanh thông tin và biểu đồ trong khung nổi. Hai ô cạnh biểu đồ dùng tiến độ và số tiền thực tế. Trên điện thoại, biểu đồ dùng trọn hàng để giữ đủ sáu nhãn tháng.
- [landing-ui.css](../landing-ui.css) phục hồi nền aurora, bề mặt kính, góc bo và bóng đổ, chuyển động nhẹ của khung biểu đồ, kiểu nút và thanh điều hướng nổi. Lịch trực, điện nước, vật dụng và nhật ký dùng cùng bộ màu và bề mặt. Bố cục mobile giữ khoảng chừa cho safe area, nút chạm và hộp thoại.
- [src/boot/app-start.js](../src/boot/app-start.js) áp dụng chế độ ban đêm theo thiết bị khi chưa có lựa chọn. Nút trên thanh đầu trang lưu lựa chọn và cập nhật màu thanh trạng thái. Quá trình nạp trang chọn màu trước khi tải CSS. Chế độ giảm chuyển động tắt hiệu ứng nổi.

## Nghiệp vụ và kiểm thử

- Giữ đường dẫn **Trực nhật của tôi**, lượt trực tiếp theo, xác nhận và yêu cầu làm lại, điểm danh, quyền thành viên và đồng bộ. Giữ thêm, sửa, xóa vật dụng cùng lịch sử khoản chi. Biểu đồ dùng dữ liệu hiện có. Mục hoạt động và thú ảo tiếp tục thu gọn.
- Firebase, quyền Firestore, API, dữ liệu phòng và các luồng khởi động PWA tiếp tục dùng mã hiện tại. HTML, bộ nạp và service worker dùng mã bản phát hành `20261129-2`.
- [Bài kiểm thử trình duyệt](../.github/browser-qa.mjs) kiểm tra giao diện ban đêm, tải lại, thao tác trực nhật và vật dụng. [Bài kiểm thử hình ảnh](../.github/visual-qa.mjs) kiểm tra khung biểu đồ, gradient, giảm chuyển động và kích thước từ 320 đến 1440 px. Hồ sơ iPhone và Android PWA được chạy bằng Playwright trên trình mô phỏng.
