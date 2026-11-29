# Trực nhật, vật dụng và giao diện P708

## Kiểm toán chức năng

| Nhóm | Chức năng và thay đổi |
| --- | --- |
| **Giữ lại** | Đăng nhập Google, liên kết tài khoản, quản lý thành viên và quyền trưởng phòng. Phân công theo điểm, đổi việc, lịch sử, yêu cầu làm lại, ngày ở, kỳ điện nước 29–28, chi chung, nhật ký và thú ảo tiếp tục dùng các luồng hiện có. Giữ bốn mục điều hướng chính. |
| **Nâng cấp** | Trang chủ đưa việc của tôi, người phụ trách và tiến độ tuần lên đầu. Hiển thị lượt tiếp theo đã được phân công, trạng thái kết nối và ngày hoàn thành. Danh sách vật dụng có nút sửa và xóa theo từng mục. |
| **Sửa lỗi** | Bộ lọc cá nhân và tuần lịch được lưu trong đường dẫn. Trang cá nhân chọn tuần chứa ngày hiện tại tại Việt Nam. Điểm danh cá nhân ghi riêng trạng thái của thành viên để dữ liệu lịch cũ không làm gián đoạn thao tác. Trưởng phòng xóa vật dụng qua giao dịch kiểm tra phiên, quyền và phiên bản dữ liệu trước khi ghi. Biểu mẫu cũ bị từ chối khi vật dụng vừa đổi hoặc đã bị xóa. |
| **Hợp nhất** | Việc cá nhân và lịch cả phòng dùng cùng bảng lịch, quy trình xác nhận và nguồn dữ liệu. Thông tin thành viên, hoạt động và biểu đồ chi phí được gộp vào một mục mở rộng. Vườn thú ảo đặt trong mục có thể thu gọn. |
| **Loại bỏ** | Bỏ nút làm mới nhắc việc chỉ vẽ lại giao diện, nút nhắc việc cá nhân trùng chức năng và hình minh họa thú ảo lặp trên trang chủ. Xóa bản sao mô-đun sửa dữ liệu ở thư mục gốc vì bộ nạp chỉ sử dụng bản trong `src/features`. Chuyển kiểm thử trùng thành viên sang mô-đun thực tế. |

## Nguyên nhân và bản sửa mobile

Playwright WebKit tái hiện lỗi khi thành viên mở việc của mình rồi tải lại. Bộ lọc trở về **Cả phòng** vì bộ lọc và tuần nằm trong bộ nhớ của trang. Lần vẽ nền đầu tiên còn có thể chọn lịch mới đăng gần nhất, kể cả lịch tương lai.

`#my-cleaning` mở lịch chứa ngày hiện tại tại Việt Nam. Đường dẫn có `?week=YYYY-MM-DD` giữ nguyên tuần khi quay lại, mở trực tiếp hoặc tải lại. Người dùng bấm **Mở việc của tôi** hoặc **Lượt tiếp theo** ngay trên trang chủ. Ở màn hình nhỏ, các công việc được trình bày theo thẻ, nút chính có vùng chạm tối thiểu 44 px và hộp kiểm tra công việc tính chiều cao theo vùng hiển thị.

Khi duyệt checklist, ngày hoàn thành dùng thời điểm duyệt do Firestore ghi. Xác nhận trực tiếp của trưởng phòng ghi giờ UTC từ trình duyệt. Cả hai hiển thị theo `Asia/Ho_Chi_Minh`. Các hàng lịch sử thiếu thời điểm vẫn hiển thị trạng thái đã lưu. Dấu thời gian không được suy ra từ ngày tạo lịch.

## Dữ liệu và phạm vi triển khai

- Thao tác xóa yêu cầu xác nhận kèm tên vật dụng. Giao dịch chỉ xóa mục tồn kho, giữ khoản chi liên kết và số tiền đã chia. Firestore ghi nhật ký cùng giao dịch. Việc xóa lặp lại không tạo thêm khoản chi hoặc bản ghi xóa.
- Luồng realtime, phân quyền Firestore, cấu trúc Hosting và các thư viện runtime được tái sử dụng. Bản phát hành `20261129-1` cập nhật cùng lúc HTML, bộ nạp và service worker. Không chạy migration dữ liệu.
- [Trang và CSS](../index.html), [kiểu giao diện](../landing-ui.css), [đường dẫn](../src/core/app-core2.js), [chọn lịch và ngày hoàn thành](../src/core/app-core1.js), [trang chủ](../src/features/app-dashboard.js), [danh sách trực](../src/features/app-render.js), [vật dụng](../src/features/room-resources.js), [giao dịch Firestore](../src/core/p708-secure-sync-engine.js) và [service worker](../sw.js).

## Kiểm thử

- Bộ kiểm thử trình duyệt kiểm tra việc cá nhân tuần hiện tại và tuần sau qua chạm, mở trực tiếp và tải lại. Kịch bản đi tiếp qua checklist, xác nhận, yêu cầu làm lại, EXP, đổi công việc, đồng bộ giữa trình duyệt và ngày hiển thị ở hai múi giờ khác nhau.
- Kịch bản vật dụng thêm mới, ghi khoản chi, sửa số lượng và tình trạng, hủy xác nhận xóa, kiểm tra quyền thành viên và bản sửa cũ, sau đó đối chiếu tồn kho và khoản chi trên Firestore.
- Giao diện được kiểm tra ở bảy độ rộng từ 320 tới 1440 px và hai chế độ sáng/tối. Kiểm thử PWA dựa trên các trình duyệt và hồ sơ thiết bị mô phỏng. Việc cài từ màn hình chính, OAuth với tài khoản thực và bàn phím ảo trên iPhone/Android thật cần được kiểm chứng trên thiết bị thật.
- [Luồng trình duyệt và Firestore](../.github/browser-qa.mjs), [khởi động PWA](../.github/mobile-boot-qa.mjs), [giao diện](../.github/visual-qa.mjs) và [GitHub Actions](https://github.com/phatnbt/truc_nhat/actions/workflows/qa.yml).
