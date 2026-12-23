# ZChat — Ứng dụng nhắn tin cá nhân & Khoảnh khắc Locket

Ứng dụng web nhắn tin thời gian thực lấy cảm hứng từ Zalo & Messenger, tích hợp thêm tính năng chụp ảnh đăng tức thì giống Locket cho điện thoại.

## Tính năng chính
- **Xác thực & Bảo mật**: Đăng ký với tên hiển thị, email, tên đăng nhập, mật khẩu (hash `scrypt`), xác nhận email bằng mã OTP 6 số ở lần đầu và lưu trạng thái vĩnh viễn trong SQLite.
- **Nhắn tin thời gian thực (Socket.IO)**:
  - Chat 1-1 & Nhóm chat (tách tab riêng, tạo nhóm, thêm thành viên, đổi tên, rời nhóm).
  - Trạng thái online, đang nhập (`...`), đã xem kèm avatar, thả cảm xúc, trả lời, ghim tin nhắn, thu hồi tin nhắn, tìm kiếm tin nhắn.
  - Gửi ảnh & tệp (kéo-thả hoặc dán `Ctrl+V`), gom toàn bộ vào mục **Kho chung**.
- **Locket (Khoảnh khắc)**:
  - Giao diện tối ưu cho điện thoại với thanh điều hướng dưới cùng và nút camera nổi bật.
  - Chụp ảnh 1:1 trực tiếp, lật camera trước/sau, thêm lời nhắn, bảng tin vuốt dọc, lưới lịch sử 3 cột, thả cảm xúc và trả lời thẳng vào tin nhắn 1-1.
- **Tùy chỉnh giao diện**: Bảng màu Ngọc Lam & Tím kính mờ (Glassmorphism), bong bóng dịu mắt kiểu Zalo, thanh điều hướng ngang trên cùng, cho phép tự đổi màu, kiểu bong bóng, chế độ Sáng/Tối và ẩn/hiện từng nút.

## Cài đặt & Chạy
```bash
npm install
node server.js
```
Mở trình duyệt tại `http://localhost:3000`.
