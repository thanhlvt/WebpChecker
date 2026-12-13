# Hướng dẫn Chạy & Sử dụng: WebP Animated Inspector & Editor

## 1. Yêu cầu môi trường
- **Node.js** & **npm**
- **Rust** (`rustc`, `cargo` — `x86_64-pc-windows-msvc`)
- **MSVC C++ Build Tools** (Visual Studio C++ / `cl.exe`) để biên dịch `libwebp-sys2`

> **Lưu ý trên Windows:** Nếu terminal hiện tại mở từ trước khi cài Rust và báo không tìm thấy `cargo`, hãy mở terminal mới hoặc chạy tạm lệnh:
> ```powershell
> $env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
> ```

---

## 2. Cách chạy ứng dụng

Mở terminal tại thư mục gốc dự án (`d:\Work\VideoEditor\WebpChecker`):

### Chạy Development Mode (khuyên dùng)
```powershell
npm run tauri dev
```
Lệnh này sẽ tự khởi động Vite dev server (`http://localhost:1420`) và biên dịch + mở cửa sổ ứng dụng desktop Tauri.

### Đóng gói bản Release (`.exe` / Installer)
```powershell
npm run tauri build
```
Sau khi build hoàn tất:
- File thực thi: `src-tauri\target\release\webp-inspector.exe`
- Bộ cài đặt: `src-tauri\target\release\bundle\`

---

## 3. Chạy kiểm thử (Tests)

```powershell
# Chạy Frontend unit tests + Full-App E2E test (Vitest)
npm test

# Kiểm tra TypeScript & build production frontend
npm run build
```

```powershell
# Chạy Rust unit tests + Real-Engine 6-Step E2E test
cd src-tauri
cargo test
```

---

## 4. Hướng dẫn sử dụng nhanh

### Mở file WebP
- Bấm nút **Open WebP** trên thanh công cụ để chọn file `.webp`, hoặc **kéo thả** trực tiếp file `.webp` vào cửa sổ ứng dụng.

### Soi kênh màu, Alpha & Pixel (Viewport + Inspector)
- **4 chế độ hiển thị WebGL2 tức thì:**
  - `RGBA`: ảnh composited trên nền caro (checkerboard screen-space).
  - `RGB`: bỏ qua kênh Alpha (`a = 1.0`) để phát hiện lỗi viền màu (halo/fringing) tại các pixel trong suốt.
  - `Alpha`: hiển thị kênh Alpha dạng thang xám.
  - `Heatmap`: tô màu nổi bật các pixel bán trong suốt (`0 < a < 1`).
- **Raw Patch:** xem dữ liệu patch thô của từng chunk `ANMF` (khi chưa chỉnh sửa timeline).
- **Pan & Zoom:** giữ chuột trái/giữa và kéo để di chuyển; cuộn chuột để phóng to/thu nhỏ tại vị trí con trỏ (tự chuyển `NEAREST` khi zoom `> 100%`). Có nút **Fit** và **100%**.
- **Eyedropper:** rê chuột trên ảnh để xem tọa độ `(x, y)` và giá trị `RGBA` + mã Hex ở thanh trạng thái phía dưới.
- **Inspector (bên phải):** xem chi tiết container RIFF, cờ `VP8X`, thông số `ANIM`, từng chunk `ANMF` và danh sách RIFF chunks.

### Phát lại (Playback) & Filmstrip Timeline
- Dùng cụm điều khiển trên Toolbar hoặc phím tắt:
  - `Space`: Play / Pause
  - `ArrowLeft` / `ArrowRight`: Lùi / Tiến 1 frame
- Tùy chọn tốc độ `0.25x`, `0.5x`, `1x`, `2x` và bật/tắt **Loop**.
- Click vào thumbnail trên **Timeline** hoặc kéo thanh **Scrub** để nhảy nhanh tới frame bất kỳ.

### Chỉnh sửa & Lưu file Animated WebP
- **Sắp xếp lại frame:** Kéo thả trực tiếp các thẻ frame trên Timeline.
- **Sửa thời lượng frame:** Nhập trực tiếp số `ms` ngay trên thẻ frame và nhấn `Enter` hoặc click ra ngoài.
- **Thao tác từng frame** (thanh thao tác trên Timeline hoặc **chuột phải** vào thẻ frame):
  - **Export PNG:** xuất frame ra file `.png` giữ nguyên Straight Alpha.
  - **Replace Image:** thay frame bằng ảnh ngoài (`.png`, `.jpg`, `.bmp`, `.webp`), tự căn chỉnh theo **Fit Mode** (`PadCenter`, `Contain`, `Cover`, `Stretch`).
  - **Insert Before / Insert After** hoặc nút **Add Frames:** chèn một hoặc nhiều ảnh mới vào Timeline.
  - **Duplicate / Delete:** nhân bản hoặc xóa frame (phím `Delete`).
- **Hoàn tác / Làm lại:** `Ctrl+Z` (Undo), `Ctrl+Y` hoặc `Ctrl+Shift+Z` (Redo).
- **Lưu Animated WebP:** nhấn `Ctrl+S` hoặc bấm **Save WebP** để mở hộp thoại chọn **Lossless / Lossy**, **Quality (`0–100`)**, **Method (`0–6`)**, **Allow Mixed**, **Preserve Exact RGB (`alpha=0`)**, và **Loop Count**, theo dõi tiến trình encode và xem thống kê dung lượng sau khi lưu.
