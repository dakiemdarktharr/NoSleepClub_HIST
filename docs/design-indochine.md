# Hướng thiết kế Nếp Phố

## Ý tưởng

"Nếp" vừa là nếp sống, vừa là nếp gấp. Cả trang là một cuốn sách giấy dựng: ba công trình là ba trang, và mọi thứ chuyển động bằng cách **gấp**.

- **Sách:** nếp gấp nằm ngang màn hình. Phía trên là cảnh giấy dựng, phía dưới là vỉa hè gạch bông. Cuộn trang để lật; công trình xẹp phẳng rồi dựng lên.
- **Tờ gấp:** ảnh, gợi ý quan sát, câu chuyện và ghi chú nằm trên một tờ giấy xếp nếp, mở ra khi cuộn tới.
- **Chuyển trang:** bình phong năm nếp mang con rồng do chủ dự án vẽ.
- **Hộp thoại, menu, thẻ kết quả:** mở quanh một cạnh giấy, không phóng to hay trượt mờ.

## Tokens

- Giấy ngà `#ede5d3`, giấy sáng `#f8f3e8`, mực xanh `#243b32`, đỏ sơn son `#8e3e34`, nét đồng `#9c8852`. Mỗi trang sách có một màu nền: mực, đỏ, lục `#a9bba6`, vàng `#c99b49`, mực.
- Một họ chữ: Noto Serif Variable. Tít dùng độ rộng 62,5% và độ đậm 900; chữ đọc dùng độ rộng thường. Các subset được đóng gói cùng app, không gọi font từ bên thứ ba.
- Góc vuông ở mọi nơi vì giấy cắt không bo góc. Chỉ nút quay video và vòng chờ là hình tròn.
- Bốn cỡ chữ: 13, 16, 20, 28 px, cộng một cỡ tít cho mỗi trang.

## Giữ và bỏ

Giữ: tên, màu, con rồng, gạch bông, chữ serif báo cũ, ảnh và nguồn ảnh. Thay: cổng chọn ngôn ngữ, màn chọn vai trò User / Dev, máy đánh chữ và hiệu ứng iris. Tiếng Anh là mặc định; các tiếng khác nằm ở đầu trang.

Không đặt họa tiết lên video đang nhận diện hoặc lên bản đồ. Không có phần trăm "tự tin" giả. Thông tin kỹ thuật và kiểm thử chỉ mở khi cần.

## Chuyển động

- Cuộn là đồng hồ duy nhất của cuốn sách, nên người xem luôn điều khiển được tốc độ và chiều.
- Cảnh 3D chỉ vẽ khi có gì đó đang đổi. Không có chuyển động lặp vô hạn, trừ vòng chờ.
- Khi hệ điều hành yêu cầu giảm chuyển động: chuyển trang tức thì, tờ gấp nằm phẳng, sách chỉ lật theo tay cuộn.
- Không có WebGL: dùng ảnh tĩnh trong `public/book/`.
