// HTML pages served on the public address: login result and legal pages.
// Shop name and email come from MUSE (BDB_SHOP_NAME, BDB_CONTACT_EMAIL).
import { escapeHtml as e } from './http-util';

export function htmlPage(title: string, body: string) {
  return `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(title)}</title>
<style>body{font-family:system-ui,Segoe UI,Arial,sans-serif;max-width:760px;margin:40px auto;padding:0 16px;line-height:1.6;color:#1f2328}h1{font-size:1.6em}h2{font-size:1.15em;margin-top:1.6em}.muted{color:#656d76}</style>
</head><body>${body}</body></html>`;
}

export const loginDonePage = () =>
  htmlPage(
    'Đã nối kênh',
    '<h1>Đã nối kênh</h1><p>Đăng nhập xong. Hãy quay lại MUSE Studio để tiếp tục.</p><p class="muted">Connected. You can close this tab and return to MUSE Studio.</p>'
  );

export const loginFailedPage = () =>
  htmlPage(
    'Chưa nối được kênh',
    '<h1>Chưa nối được kênh</h1><p>Nền tảng từ chối đăng nhập. Hãy quay lại MUSE Studio để xem lý do và thử lại.</p><p class="muted">The platform refused the login. Return to MUSE Studio for details.</p>'
  );

export const loginInvalidPage = () =>
  htmlPage(
    'Liên kết không hợp lệ',
    '<h1>Liên kết đăng nhập không hợp lệ</h1><p>Liên kết này đã dùng, đã hết hạn hoặc không do MUSE Studio tạo. Hãy bấm nối kênh lại trong MUSE Studio.</p><p class="muted">This login link is invalid or expired.</p>'
  );

type Shop = { shopName: string; contactEmail: string; publicUrl: string };

function legalBody(kind: 'privacy' | 'terms' | 'data-deletion', s: Shop) {
  const shop = e(s.shopName || 'This shop');
  const email = e(s.contactEmail);
  const mail = email ? `<a href="mailto:${email}">${email}</a>` : '';
  const contact = `<h2>Liên hệ / Contact</h2><p>${shop}${mail ? ` — ${mail}` : ''}</p>`;
  if (kind === 'privacy') {
    return `<h1>Chính sách quyền riêng tư / Privacy Policy</h1>
<p><strong>${shop}</strong> uses this app only to publish its own content to its own social media accounts and pages, and to read the statistics of those posts.</p>
<h2>Data we access</h2><p>Basic profile information of the connected account or page (id, name, username, picture), the access tokens the platform issues, and statistics of the posts we publish.</p>
<h2>How data is stored</h2><p>Tokens and settings are stored encrypted on the shop's own computer. They are not sold, shared with third parties or sent to any other server; they are only sent to the platform they belong to.</p>
<h2>Bằng tiếng Việt</h2><p>${shop} chỉ dùng ứng dụng này để đăng nội dung của chính mình lên tài khoản/Trang của chính mình và xem số liệu bài đăng. Token được mã hoá và lưu trên máy của shop, không chia sẻ cho bên thứ ba.</p>
${contact}`;
  }
  if (kind === 'terms') {
    return `<h1>Điều khoản sử dụng / Terms of Service</h1>
<p>This app is operated by <strong>${shop}</strong> for its own use: publishing its own posts and videos to accounts it owns or manages.</p>
<p>The app is provided as is. Content published through it must follow the terms of each platform. ${shop} may stop using the app at any time.</p>
<h2>Bằng tiếng Việt</h2><p>Ứng dụng do ${shop} vận hành để tự đăng bài lên tài khoản của mình. Nội dung đăng phải tuân thủ điều khoản của từng nền tảng.</p>
${contact}`;
  }
  return `<h1>Hướng dẫn xoá dữ liệu / Data Deletion Instructions</h1>
<p>To delete the data this app holds about you:</p>
<ol><li>Remove the app from your account settings on the platform (for Facebook: Settings &amp; privacy → Settings → Apps and websites → Remove).</li>
<li>Or email ${mail || shop} asking for deletion; all tokens and data about your account are deleted from the shop's computer within 30 days.</li></ol>
<h2>Bằng tiếng Việt</h2><p>Gỡ ứng dụng trong phần cài đặt của nền tảng, hoặc gửi email tới ${mail || shop} để yêu cầu xoá; dữ liệu sẽ được xoá trong vòng 30 ngày.</p>
${contact}`;
}

const LEGAL_TITLES = {
  privacy: 'Privacy Policy',
  terms: 'Terms of Service',
  'data-deletion': 'Data Deletion Instructions',
} as const;

export function legalPage(kind: keyof typeof LEGAL_TITLES, s: Shop) {
  return htmlPage(`${LEGAL_TITLES[kind]} — ${s.shopName || ''}`, legalBody(kind, s));
}
