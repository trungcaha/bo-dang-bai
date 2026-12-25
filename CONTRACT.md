# Hợp đồng API cục bộ của Bộ đăng bài

Phiên bản hợp đồng: **1**. Spec gốc: `.scratch/bo-dang-bai-da-nen-tang/spec.md`.

Bộ đăng bài là tiến trình Node riêng (AGPL-3.0) do MUSE khởi chạy. MUSE (mã đóng) chỉ nói chuyện với nó qua HTTP theo hợp đồng này. Bộ đăng bài giả dùng trong pytest: `tests/helpers/fake_bo_dang_bai.py`; test hợp đồng: `tests/test_bo_dang_bai_contract.py`. Bộ đăng bài thật phải qua cùng bộ test này.

## 1. Khởi chạy

MUSE chạy `node.exe <bản build>` với các biến môi trường:

| Biến | Ý nghĩa |
|---|---|
| `BDB_PORT` | Cổng nghe. Bộ đăng bài **chỉ nghe `127.0.0.1`**. Cổng cố định, chỉnh được trong MUSE. |
| `BDB_SESSION_KEY` | Khoá phiên ngẫu nhiên, MUSE sinh mới mỗi lần khởi chạy. |
| `BDB_HEALTH_TOKEN` | Mã ngẫu nhiên mỗi lần khởi chạy, trả ở `/health` để MUSE kiểm Địa chỉ công khai. |
| `BDB_MEDIA_ROOT` | Thư mục video của MUSE. `/media` chỉ phục vụ tệp nằm trong thư mục này. |
| `BDB_SHOP_NAME`, `BDB_CONTACT_EMAIL` | Điền vào trang pháp lý. |
| `BDB_POST_TIMEOUT_MS` | Thời gian tối đa chờ nền tảng xử lý bài đăng (mặc định 25 phút = `1500000` ms, ngắn hơn ngưỡng chờ HTTP 30 phút của MUSE). |
| `JWT_SECRET` | Khoá ngẫu nhiên cố định theo máy (MUSE sinh và cất trong kho DPAPI) để mã hoá nội bộ (ví dụ Skool) sống sót qua các lần khởi động lại. Không bao giờ dùng chuỗi cố định chung. |
| `FRONTEND_URL` | **Địa chỉ công khai** khách khai trong MUSE (HTTPS, không có `/` cuối). |
| Khoá App riêng | Đúng tên biến provider đọc, ví dụ `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET`, `YOUTUBE_CLIENT_ID`... Danh sách theo nền tảng: `muse_studio/core/platform_catalog.py` (`env_keys`). |

App Google dùng chung cho YouTube và Google My Business được truyền qua `YOUTUBE_CLIENT_ID/SECRET`; MUSE không đặt `GOOGLE_GMB_CLIENT_ID/SECRET`, provider GMB tự dùng khoá YouTube.

Khoá App riêng đổi thì MUSE khởi động lại Bộ đăng bài (khoá phiên và `BDB_HEALTH_TOKEN` cũng đổi theo).

## 2. Hai nhóm đường dẫn

### 2.1 Đường công khai (đi qua Địa chỉ công khai được)

Không cần khoá phiên, chấp nhận header tunnel.

| Method | Đường dẫn | Mô tả |
|---|---|---|
| GET | `/health` | `{"ok": true, "service": "bo-dang-bai", "contract": 1, "healthToken": "<BDB_HEALTH_TOKEN>"}` |
| GET | `/integrations/social/<identifier>?code=...&state=...` | Callback đăng nhập. Xem mục 4. |
| GET | `/media/<mã tạm>` | Phục vụ một tệp video. Xem mục 6. |
| GET | `/privacy`, `/terms`, `/data-deletion` | Trang pháp lý HTML, có tên shop và email liên hệ. |

### 2.2 Đường điều khiển (chỉ MUSE trên máy này)

Mọi đường còn lại. Mỗi yêu cầu phải:

1. Có header **`X-Bdb-Session: <BDB_SESSION_KEY>`**. Thiếu hoặc sai → `403` kind `forbidden`.
2. **Không** có header chuyển tiếp của tunnel: `CF-Connecting-IP`, `CF-Ray`, `X-Forwarded-For`, `X-Forwarded-Host`, `X-Real-IP`, `Forwarded`. Có bất kỳ header nào → `403` kind `forbidden` (kể cả khi khoá phiên đúng), vì yêu cầu đi qua tunnel cũng tới từ 127.0.0.1.

Body yêu cầu và trả lời đều là JSON UTF-8.

## 3. Lỗi

Mọi lỗi trả JSON:

```json
{"error": {"kind": "<kind>", "message": "<chữ tiếng Anh gốc từ nền tảng hoặc Bộ đăng bài>"}}
```

MUSE **phân nhánh theo `kind`**, không theo mã HTTP.

| kind | HTTP | Nghĩa | MUSE làm gì |
|---|---|---|---|
| `refresh-token` | 401 | Token kênh hết hạn/bị thu hồi (kể cả khi provider báo `disconnect`). | Gọi `/refresh` nếu có refresh token; vẫn lỗi thì báo "Đăng nhập lại". |
| `bad-body` | 422 | Nền tảng từ chối nội dung/cài đặt bài. `message` là lý do. | Báo khách, không thử lại. |
| `retry` | 503 | Lỗi tạm thời trước khi nền tảng nhận bài (giới hạn tốc độ, nền tảng chưa mở kết nối). | Thử lại sau. |
| `uncertain` | 504 | Không chắc bài đã lên nền tảng hay chưa (quá hạn chờ xử lý, đứt kết nối hoặc lỗi lạ sau khi gọi nền tảng). | Ghi "Chờ xác nhận", nhắc khách kiểm tra kênh, **không** tự đăng lại. |
| `missing-app` | 409 | Thiếu khoá App riêng cho nền tảng. Có thêm `"missingEnv": [...]`. | Dẫn sang màn App riêng. |
| `forbidden` | 403 | Sai khoá phiên hoặc có header tunnel. | Lỗi lập trình/tấn công. |
| `not-found` | 404 | Đường dẫn hoặc `provider` không có. | — |
| `invalid-request` | 400 | Body thiếu trường bắt buộc / JSON hỏng. | Lỗi lập trình. |

Ba kind đầu là kết quả `handleErrors` của provider, trả nguyên `message`. Khi bài đã lên nền tảng nhưng bước sau lỗi (Postiz `published_with_error`, ví dụ YouTube từ chối ảnh bìa), `bad-body` kèm thêm `postId` và `releaseURL` để MUSE không đăng lại.

## 4. Nối kênh

### `GET /providers`

```json
{"providers": [
  {"identifier": "facebook", "name": "Facebook Page", "kind": "oauth",
   "isBetweenSteps": true, "refreshCron": false,
   "tools": [],
   "customFields": null, "ready": false, "missingEnv": ["FACEBOOK_APP_ID", "FACEBOOK_APP_SECRET"]},
  {"identifier": "wordpress", "name": "WordPress", "kind": "form", "isBetweenSteps": false, "refreshCron": false,
   "tools": [{"methodName": "postTypes", "description": "Get list of post types", "dataSchema": []}],
   "customFields": [{"key": "domain", "label": "Domain URL", "type": "text", "validation": "..."},
                    {"key": "username", "label": "Username", "type": "text", "validation": "..."},
                    {"key": "password", "label": "Password", "type": "password", "validation": "...", "hint": "..."}],
   "ready": true, "missingEnv": []}
]}
```

`kind` ∈ `oauth` | `form` | `bot` | `cookie`. Chỉ có 16 nền tảng trong danh mục. `ready` = đủ biến khoá; nền tảng `oauth` còn cần `FRONTEND_URL`, thiếu thì `missingEnv` có `FRONTEND_URL`.

### `POST /auth-url` (kind `oauth`)

Yêu cầu: `{"provider": "facebook"}` → `{"url": "https://...", "state": "<ngẫu nhiên>", "codeVerifier": "..."}`.

`url` có `redirect_uri = FRONTEND_URL/integrations/social/<identifier>`. Bộ đăng bài nhớ `state` do chính nó phát (hết hạn sau 1 giờ, dùng một lần). Thiếu khoá → `missing-app`.

### `GET /integrations/social/<identifier>` (công khai)

- `state` không do Bộ đăng bài phát, đã dùng, hết hạn, hoặc không khớp `<identifier>` → `400`, trang HTML báo lỗi, **không** gọi `authenticate`.
- Hợp lệ → gọi `authenticate({code, codeVerifier})`, lưu kết quả theo `state`, trả `200` trang HTML "Đã nối, quay lại MUSE". Token **không** nằm trong trang HTML.

### `GET /auth-result?state=<state>` (kênh nội bộ để MUSE lấy token)

```json
{"status": "pending"}
{"status": "done", "provider": "facebook", "token": <AuthTokenDetails>}
{"status": "error", "provider": "facebook", "error": {"kind": "...", "message": "..."}}
```

`state` lạ → `not-found`. Kết quả `done`/`error` chỉ trả **một lần** rồi xoá.

`AuthTokenDetails`:

```json
{"id": "...", "name": "...", "username": "...", "picture": "https://...",
 "accessToken": "...", "refreshToken": "...", "expiresIn": 5184000}
```

`refreshToken`, `expiresIn`, `picture` có thể thiếu.

### `POST /authenticate` (kind `form`, `bot`, `cookie`)

Yêu cầu: `{"provider": "wordpress", "fields": {"domain": "...", "username": "...", "password": "..."}}`.

- `form`: `fields` theo `customFields` của `/providers`.
- `cookie` (Skool): `fields` là cookie MUSE lấy từ trình duyệt tích hợp: `{"client_id": "...", "auth_token": "..."}`.
- `bot` (Telegram): `fields` là `{"chatId": "..."}` (từ `/telegram-updates`) hoặc `{"code": "<mã khách gửi cho bot trong kênh>"}`.

Trả `AuthTokenDetails`. Thông tin sai → `bad-body`. Không dùng `/authenticate` cho kind `oauth`.

### `POST /telegram-info` và `POST /telegram-updates` (bot Telegram 1:1 Postiz)

- `/telegram-info` (không cần body) → `{"id": "...", "username": "<bot_username>", "name": "..."}` (từ `getMe`, rỗng nếu chưa gọi được).
- `/telegram-updates`: `{"word": "<mã>", "offset": <số tuỳ chọn>}` → hỏi một vòng `getUpdates` khớp `/connect <mã>`:
  - Khớp → `{"status": "matched", "chatId": "..."}`.
  - Chưa thấy → `{"status": "pending", "lastChatId": <offset kế tiếp>}`.

### `POST /pages` và `POST /page-info` (nền tảng `isBetweenSteps`)

`/pages`: `{"provider": "facebook", "accessToken": "..."}` → `{"pages": [{"id": "...", "name": "...", "username": "...", "picture": "..."}]}` (hỗ trợ cả `pages()` lẫn `companies()` cho `linkedin-page`).

`/page-info`: `{"provider": "facebook", "accessToken": "...", "page": {"id": "..."}}` → `AuthTokenDetails` của Trang/kênh đó (token riêng của Trang). MUSE gọi một lần cho mỗi Trang khách chọn. `page.id` lạ → `bad-body`.

### `POST /refresh`

`{"provider": "youtube", "refreshToken": "..."}` → `AuthTokenDetails` mới. Hỏng → `refresh-token`.

### `POST /tool` (chỉ hàm gắn `@Tool` hoặc `@DashboardFunction` trên provider)

`{"provider": "discord", "method": "channels", "integration": {...}, "data": {...}}` → `{"output": [...]}`. Hàm không có metadata `@Tool`/`@DashboardFunction` → `not-found`.

## 5. Đăng bài và số liệu

Đối tượng `integration` MUSE gửi kèm mỗi yêu cầu (MUSE giữ token, Bộ đăng bài không lưu):

```json
{"id": "<id kênh trên nền tảng>", "accessToken": "...", "refreshToken": "...",
 "profile": "<username>", "customInstanceDetails": "<chuỗi, chỉ form/cookie/bot>"}
```

### `POST /post`

```json
{"provider": "youtube",
 "integration": {...},
 "post": {"message": "Nội dung", "settings": {"title": "...", "type": "public"},
          "media": [{"type": "video", "path": "D:/Videos/MUSE Studio/a.mp4"}]}}
```

- `media[].path` là đường dẫn tệp trên máy, phải nằm trong `BDB_MEDIA_ROOT` (không thì `bad-body`). Với nền tảng kéo video qua URL, Bộ đăng bài tự cấp mã tạm và đưa `FRONTEND_URL/media/<mã tạm>` cho provider.
- `settings` theo DTO cài đặt của provider; sai → `bad-body`.
- Bộ đăng bài tự chạy `postPending` → (`checkPostStatus` lặp tới `ready`) → `finalizePost` cho đến `completed`, rồi mới trả lời.

Trả: `{"postId": "...", "releaseURL": "https://...", "status": "completed"}`. Lỗi: `refresh-token` / `bad-body` / `retry` / `uncertain`.

### `POST /analytics`

`{"provider": "facebook", "integration": {...}, "days": 7}` → `{"analytics": [{"label": "Impressions", "percentageChange": 0, "data": [{"date": "2026-11-14", "total": "12"}]}]}`.

### `POST /post-analytics`

`{"provider": "facebook", "integration": {...}, "postId": "...", "days": 7}` → cùng dạng `{"analytics": [...]}`.

Nền tảng không có số liệu → `{"analytics": []}`.

## 6. `/media/<mã tạm>` (công khai)

- Mã tạm ngẫu nhiên, trỏ đúng một tệp, hết hạn khi bài đăng xong hoặc sau 24 giờ.
- Mã sai/hết hạn, hoặc tệp nằm ngoài `BDB_MEDIA_ROOT` (kể cả qua `..` hay liên kết) → `404`.
- Không có `Range` → `200`, đủ tệp, `Accept-Ranges: bytes`.
- `Range: bytes=a-b` → `206`, `Content-Range: bytes a-b/<tổng>`, đúng byte a..b. Range ngoài tệp → `416`.
- `HEAD` trả cùng header như `GET`, không có thân (provider hỏi kích thước tệp bằng `HEAD` trước khi tải theo khúc).
- Mã tạm giữ đuôi tệp (ví dụ `<ngẫu nhiên>.mp4`), vì provider nhận biết video qua đuôi `mp4` trong đường dẫn.
