// RM UDID — 取得 iPhone / iPad UDID 的單一 Cloudflare Worker 網站
//
// 流程：
// 1. 使用者在 Safari 開啟首頁並下載 Profile Service 描述檔。
// 2. 使用者在 iOS「設定」安裝描述檔。
// 3. iOS 將 UDID、PRODUCT、VERSION 以簽署 plist POST 到 /callback。
// 4. Worker 解析後以 301 導回 /result，資料只放在 URL fragment。
// 5. 結果頁讀取 fragment 後立即從網址列移除，不寫入任何資料庫。

export const VERSION = "v2026.12.14-2";
const MAX_CALLBACK_BYTES = 128 * 1024;
const ALLOWED_ATTRIBUTES = new Set(["UDID", "PRODUCT", "VERSION"]);

const LOGO_PNG_BASE64 =
  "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" +
  "O/pIo5YPNgWt8ZsqIHiE0HVnZydsRqrdHj16tKKiYvv27eXl5dDCvvrqq0OHDgUCAez/MFr1er3H46mqqlLzOiGAcWgHBsjAgiDc" +
  "vXsXri5s5Fgs1tPTc+zYsVOnTl28eJHTcqlNJhMUjTlz5ixYsECndZlT85raFvpSNputubl57ty5Fy5coH2tsYN2dHRg9MKWLVu8" +
  "Xm80Gi0rKyOEdHd3Hzt2rL29/auvvorH47C5cJHpdHrBggVPPvmk1WpFu0nW6+D/QJsSc1pmNH5PzVe6DyBgNjQ0BJ8TNrDZbI5E" +
  "IoWCPgAsQ+x16GrR3d394YcfopINbi0yLHCicDjs9/s//vhjVEsred2YZyWSyeTVq1dhDuDVCgaDbre7ra0NRb1EqwlG8iEyEpGX" +
  "ZbfbaWeTKbkYuk+UlpbW1dXduXMnEolgp0EI5tKlS7/85S/HxsZqampyudzg4OCxY8euX7+OBYNP4jl6PJ7y8nKsIhq3hl6DCBH2" +
  "/GAweOzYMZ3WXD0ejweDwTt37ly5cqWnp4fWQNF2UzU1NStXrqyqqqIJNZS2JtnbRFGcO3fuxo0bh4aGgsEgrSZBbPuzzz5rb2/3" +
  "+Xwul8vhcKDpREdHx/Hjx2/duhUOh1F9RuvszWbzihUrnnjiCRz5Ie3o2cYpgiBcvHjx9OnTPp/P4/EsWrSorq7O7Xaj3Ab2LQY7" +
  "eL3eurq6urq6CxcuiKKIpYyNlBSOlcZiseLi4mQymUqlXC4XfGZZlk+cONHQ0FBTU1NVVYXQHQrn0fmmo6Pjs88+S6VSJSUlQ0ND" +
  "69evn857Mp3Q6/XFxcUQEeD02e32SCSyf//+qqqquXPnNjQ0+P3+/fv3Hz58WNDaSttstng8rqpqcXExajunilPo6AKXy1VeXo4F" +
  "gE59qVQK/H7q1KkLFy6gUmx0dBRd1xC3pk4Zx3E2mw2RWk6rG6ZiEKfVoCuK4vP5Tp06deDAAaq8jNtFYNdYrVZVVUVRXLhw4apV" +
  "q3BkGpH8rW+1LMs2m239+vXHjx9vb29Hnyee58PhsE6ni0QikUjkX//1X8fGxlatWjU2NjY8PAy1mApA0WgU254oim63e9GiRZWV" +
  "lShqeciSqMeVUwrd9EAg0NXV9dOf/lRRFLvd/vLLL//TP/0TMgggvGcyGaSKxOPx5cuXv/76611dXXjqyHHG08Idh8WhaBPROY5D" +
  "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";

export function xmlEscape(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function xmlUnescape(value) {
  return String(value)
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

export function isValidUDID(value) {
  if (typeof value !== "string") return false;
  const udid = value.trim();
  return (
    /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}$/.test(udid) || // iPhone XS 以後常見格式
    /^[0-9A-Fa-f]{40}$/.test(udid) || // 較舊裝置格式
    /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/.test(udid)
  );
}

export function buildProfile(callbackURL, payloadUUID = crypto.randomUUID()) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <dict>
    <key>URL</key>
    <string>${xmlEscape(callbackURL)}</string>
    <key>DeviceAttributes</key>
    <array>
      <string>UDID</string>
      <string>PRODUCT</string>
      <string>VERSION</string>
    </array>
  </dict>
  <key>PayloadDisplayName</key>
  <string>RM UDID 裝置識別</string>
  <key>PayloadIdentifier</key>
  <string>com.rmstudio.udid.profile-service</string>
  <key>PayloadOrganization</key>
  <string>RM STUDIO</string>
  <key>PayloadDescription</key>
  <string>此臨時描述檔只會讀取 UDID、機型代碼與系統建置版本，用於申請個人證書，不會變更裝置設定。</string>
  <key>PayloadType</key>
  <string>Profile Service</string>
  <key>PayloadUUID</key>
  <string>${xmlEscape(payloadUUID)}</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
  <key>PayloadRemovalDisallowed</key>
  <false/>
</dict>
</plist>
`;
}

export function extractPlistText(bytes) {
  // iOS 回傳的是 PKCS#7 簽署內容，XML plist 會包在二進位資料裡。
  // plist 本身是 ASCII/UTF-8；以非嚴格 UTF-8 解碼後擷取 XML 區段即可。
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const xmlStart = text.indexOf("<?xml");
  const plistStart = text.indexOf("<plist");
  const start = xmlStart >= 0 ? xmlStart : plistStart;
  const endMarker = "</plist>";
  const end = text.lastIndexOf(endMarker);

  if (start >= 0 && end > start) {
    return text.slice(start, end + endMarker.length);
  }
  return text;
}

export function parseDeviceAttributes(text) {
  const attributes = {};
  const pattern = /<key>\s*([A-Z_]+)\s*<\/key>\s*<string>([\s\S]*?)<\/string>/g;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const key = match[1];
    if (!ALLOWED_ATTRIBUTES.has(key)) continue;
    attributes[key] = xmlUnescape(match[2]).trim();
  }
  return attributes;
}

export function encodeResultData(data) {
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function securityHeaders(contentType) {
  return {
    "Content-Type": contentType,
    "Cache-Control": "no-store, max-age=0",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  };
}

function htmlResponse(body, status = 200, method = "GET") {
  return new Response(method === "HEAD" ? null : body, {
    status,
    headers: {
      ...securityHeaders("text/html; charset=utf-8"),
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}

function textResponse(body, status = 200, contentType = "text/plain; charset=utf-8") {
  return new Response(body, { status, headers: securityHeaders(contentType) });
}

function errorPage(title, message) {
  return `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${xmlEscape(title)}｜RM UDID</title>
<style>
  :root{color-scheme:light dark;--bg:#f5f5f7;--card:#fff;--text:#111;--muted:#666;--line:#e5e5e5}
  @media(prefers-color-scheme:dark){:root{--bg:#000;--card:#111;--text:#fff;--muted:#aaa;--line:#2a2a2a}}
  *{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang TC","Microsoft JhengHei",sans-serif}
  main{max-width:560px;margin:0 auto;padding:72px 20px}.card{background:var(--card);border:1px solid var(--line);border-radius:24px;padding:28px}
  h1{font-size:28px;margin:0 0 12px}p{color:var(--muted);line-height:1.7}a{display:block;margin-top:24px;background:var(--text);color:var(--bg);text-align:center;text-decoration:none;font-weight:700;padding:15px;border-radius:14px}
</style>
</head>
<body><main><section class="card"><h1>${xmlEscape(title)}</h1><p>${xmlEscape(message)}</p><a href="/">回到首頁重新取得</a></section></main></body>
</html>`;
}

function homePage() {
  return `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#ffffff">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#000000">
<meta name="description" content="RM STUDIO UDID 取得工具，用於申請 iPhone / iPad 個人證書。">
<title>取得 UDID｜RM STUDIO</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>
  :root{
    color-scheme:light dark;
    --bg:#f5f5f7;--card:#ffffff;--card-2:#f0f0f2;--text:#111111;--muted:#66666d;
    --line:#e4e4e7;--button:#111111;--button-text:#ffffff;--success:#16803c;
    --warning-bg:#fff7e6;--warning-text:#7a4b00;--shadow:0 18px 50px rgba(0,0,0,.07);
  }
  @media(prefers-color-scheme:dark){
    :root{--bg:#000000;--card:#111113;--card-2:#1c1c1f;--text:#ffffff;--muted:#a1a1aa;
      --line:#2a2a2e;--button:#ffffff;--button-text:#000000;--success:#4ade80;
      --warning-bg:#2a1f08;--warning-text:#fbbf24;--shadow:none}
  }
  *{box-sizing:border-box}
  html{scroll-behavior:smooth}
  body{margin:0;background:var(--bg);color:var(--text);font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang TC","Microsoft JhengHei",sans-serif;-webkit-font-smoothing:antialiased}
  a{color:inherit}
  .wrap{width:min(100%,680px);margin:0 auto;padding:22px 18px calc(42px + env(safe-area-inset-bottom))}
  header{display:flex;flex-direction:column;align-items:flex-start;gap:10px;padding:6px 2px 34px}
  .brand-logo{display:block;width:min(220px,64vw);height:auto;background:#fff}
  .brand-sub{color:var(--muted);font-size:12px;font-weight:750;letter-spacing:.18em}
  .eyebrow{margin:0 0 10px;color:var(--muted);font-size:13px;font-weight:800;letter-spacing:.18em}
  h1{margin:0;font-size:clamp(40px,11vw,64px);line-height:1.04;letter-spacing:-.045em}
  .lead{margin:18px 0 30px;color:var(--muted);font-size:17px;line-height:1.75}
  .card{background:var(--card);border:1px solid var(--line);border-radius:26px;padding:24px;box-shadow:var(--shadow);margin:16px 0}
  .card h2{margin:0 0 18px;font-size:21px;letter-spacing:-.02em}
  .warning{display:none;background:var(--warning-bg);color:var(--warning-text);border-radius:18px;padding:16px 18px;line-height:1.65;font-weight:650;margin:0 0 16px}
  .warning.show{display:block}
  ol.steps{list-style:none;margin:0;padding:0;display:grid;gap:18px}
  ol.steps li{display:grid;grid-template-columns:34px 1fr;gap:13px;align-items:start}
  .num{width:34px;height:34px;border-radius:50%;background:var(--card-2);display:grid;place-items:center;font-weight:850}
  .step-title{font-weight:800;margin:4px 0 4px}.step-text{color:var(--muted);line-height:1.65}
  .path{font-weight:750;color:var(--text)}
  .primary{display:flex;align-items:center;justify-content:center;min-height:56px;margin-top:24px;border:0;border-radius:16px;background:var(--button);color:var(--button-text);font:inherit;font-weight:850;text-decoration:none;cursor:pointer;padding:14px 18px}
  .primary:active,.secondary:active{transform:scale(.99)}
  .hint{margin:14px 2px 0;color:var(--muted);font-size:14px;line-height:1.65;text-align:center}
  .result{display:none;border-color:color-mix(in srgb,var(--success) 45%,var(--line))}
  .result.show{display:block}
  .success{display:flex;align-items:center;gap:10px;color:var(--success);font-weight:900}
  .check{width:28px;height:28px;border-radius:50%;background:var(--success);color:#fff;display:grid;place-items:center;font-size:17px}
  @media(prefers-color-scheme:dark){.check{color:#052e16}}
  .label{margin:22px 0 8px;color:var(--muted);font-size:13px;font-weight:800;letter-spacing:.12em}
  .udid{background:var(--card-2);border:1px solid var(--line);border-radius:16px;padding:16px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:clamp(16px,4.6vw,20px);font-weight:750;line-height:1.5;word-break:break-all;user-select:all}
  .actions{display:grid;grid-template-columns:1fr;gap:10px;margin-top:14px}
  .actions .primary{margin-top:0}
  .secondary{display:none;align-items:center;justify-content:center;min-height:52px;border:1px solid var(--line);border-radius:16px;background:transparent;color:var(--text);font:inherit;font-weight:800;cursor:pointer;padding:12px 16px}
  .secondary.show{display:flex}
  .meta{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:14px}
  .meta div{background:var(--card-2);border-radius:14px;padding:13px 14px;min-width:0}
  .meta span{display:block;color:var(--muted);font-size:12px;font-weight:750;margin-bottom:4px}
  .meta strong{display:block;overflow-wrap:anywhere}
  .privacy{display:grid;gap:12px;color:var(--muted);line-height:1.7}
  .privacy p{margin:0}.privacy strong{color:var(--text)}
  details{border-top:1px solid var(--line);padding:16px 0}
  details:first-of-type{border-top:0;padding-top:2px}
  summary{cursor:pointer;font-weight:800;list-style:none}
  summary::-webkit-details-marker{display:none}
  details p{margin:10px 0 0;color:var(--muted);line-height:1.7}
  footer{padding:22px 4px 0;color:var(--muted);font-size:13px;line-height:1.7;text-align:center}
  @media(max-width:420px){.card{padding:21px}.meta{grid-template-columns:1fr}.wrap{padding-left:14px;padding-right:14px}}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <img class="brand-logo" src="/logo.png" alt="RM STUDIO" width="369" height="117">
    <div class="brand-sub">DEVICE IDENTIFIER</div>
  </header>

  <main>
    <p class="eyebrow">IPHONE / IPAD</p>
    <h1>取得你的 UDID</h1>
    <p class="lead">申請個人證書時需要裝置的 UDID。用 Safari 下載臨時描述檔並安裝後，頁面會自動顯示結果，不需要電腦。</p>

    <div id="browserWarning" class="warning" role="alert"></div>

    <section id="resultCard" class="card result" aria-live="polite">
      <div class="success"><span class="check" aria-hidden="true">✓</span><span>已成功取得 UDID</span></div>
      <div class="label">UDID</div>
      <div id="udidValue" class="udid"></div>
      <div class="actions">
        <button id="copyButton" class="primary" type="button">複製 UDID</button>
        <button id="shareButton" class="secondary" type="button">分享 UDID</button>
      </div>
      <div class="meta">
        <div><span>機型代碼</span><strong id="productValue">—</strong></div>
        <div><span>系統建置版本</span><strong id="versionValue">—</strong></div>
      </div>
      <p class="hint">複製後傳給客服即可。為了避免 UDID 留在網址列，結果顯示後已自動清除網址中的資料。</p>
    </section>

    <section class="card">
      <h2>操作步驟</h2>
      <ol class="steps">
        <li>
          <span class="num">1</span>
          <div><div class="step-title">下載描述檔</div><div class="step-text">請使用 iPhone 或 iPad 的 Safari 開啟本頁，點下方按鈕並允許下載。</div></div>
        </li>
        <li>
          <span class="num">2</span>
          <div><div class="step-title">到設定安裝</div><div class="step-text">開啟 <span class="path">設定 → 已下載描述檔</span>；若沒看到，前往 <span class="path">設定 → 一般 → VPN 與裝置管理</span>，點「RM UDID 裝置識別」並安裝。</div></div>
        </li>
        <li>
          <span class="num">3</span>
          <div><div class="step-title">回到 Safari 複製</div><div class="step-text">安裝完成後會自動跳回本頁並顯示 UDID，複製後傳給客服。</div></div>
        </li>
      </ol>
      <a id="downloadButton" class="primary" href="/profile.mobileconfig">下載描述檔</a>
      <p id="downloadHint" class="hint">iOS 可能顯示「未驗證」，這是未簽署描述檔的提示。安裝前可先檢查內容，裡面只有裝置識別用途。</p>
    </section>

    <section class="card">
      <h2>只讀取必要資料</h2>
      <div class="privacy">
        <p>描述檔只要求 <strong>UDID、機型代碼、系統建置版本</strong>，不會讀取 IMEI、序號、照片、訊息、位置或已安裝的 App，也不會變更裝置設定。</p>
        <p>結果只用來顯示與複製，<strong>不寫入資料庫</strong>。完成後若描述檔仍出現在「VPN 與裝置管理」，可以直接移除。</p>
      </div>
    </section>

    <section class="card">
      <h2>常見問題</h2>
      <details>
        <summary>下載後沒有自動跳到設定怎麼辦？</summary>
        <p>這是正常現象。請手動開啟「設定」，點最上方的「已下載描述檔」；或到「一般 → VPN 與裝置管理」找到 RM UDID 描述檔再安裝。</p>
      </details>
      <details>
        <summary>為什麼一定要用 Safari？</summary>
        <p>Facebook、Instagram、LINE 等 App 內建瀏覽器常無法正確處理描述檔。請複製本頁網址，貼到 Safari 開啟。</p>
      </details>
      <details>
        <summary>UDID 會因為更新 iOS 改變嗎？</summary>
        <p>不會。UDID 對應的是這台實體裝置；換新手機時才需要重新取得。</p>
      </details>
      <details>
        <summary>安裝後沒有跳回結果頁怎麼辦？</summary>
        <p>先確認描述檔已完成安裝，再回到 Safari 重新整理。若仍沒有結果，重新下載描述檔並再安裝一次。</p>
      </details>
    </section>
  </main>

  <footer>RM STUDIO · ${VERSION}<br>請勿把 UDID 公開貼在社團或留言區，直接傳給客服即可。</footer>
</div>

<script>
(function () {
  var warning = document.getElementById('browserWarning');
  var ua = navigator.userAgent || '';
  var isIOS = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
  var isInApp = /FBAN|FBAV|Instagram|Line\\/|MicroMessenger|Twitter|Threads/i.test(ua);
  var isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua);

  if (!isIOS) {
    warning.textContent = '請用要申請證書的 iPhone 或 iPad，透過 Safari 開啟這個網址。電腦無法取得手機的 UDID。';
    warning.classList.add('show');
  } else if (isInApp || !isSafari) {
    warning.textContent = '你目前可能不是使用 Safari。請複製網址並貼到 Safari 開啟，否則描述檔可能無法安裝。';
    warning.classList.add('show');
  }

  var downloadButton = document.getElementById('downloadButton');
  var downloadHint = document.getElementById('downloadHint');
  downloadButton.addEventListener('click', function () {
    downloadHint.textContent = '下載後請開啟「設定 → 已下載描述檔」並安裝；完成後會自動回到本頁。';
  });

  function decodeResult(value) {
    var base64 = value.replace(/-/g, '+').replace(/_/g, '/');
    while (base64.length % 4) base64 += '=';
    var binary = atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  function validUDID(value) {
    return /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}$/.test(value) ||
      /^[0-9A-Fa-f]{40}$/.test(value) ||
      /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/.test(value);
  }

  var currentUDID = '';
  try {
    var params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    var encoded = params.get('data');
    if (encoded) {
      var result = decodeResult(encoded);
      if (result && validUDID(result.udid || '')) {
        currentUDID = result.udid;
        document.getElementById('udidValue').textContent = result.udid;
        document.getElementById('productValue').textContent = result.product || '—';
        document.getElementById('versionValue').textContent = result.version || '—';
        document.getElementById('resultCard').classList.add('show');
        window.history.replaceState(null, '', window.location.pathname);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    }
  } catch (error) {
    // 網址資料損壞時維持首頁，讓使用者重新取得。
  }

  var copyButton = document.getElementById('copyButton');
  copyButton.addEventListener('click', async function () {
    if (!currentUDID) return;
    try {
      await navigator.clipboard.writeText(currentUDID);
    } catch (error) {
      var textarea = document.createElement('textarea');
      textarea.value = currentUDID;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      textarea.remove();
    }
    copyButton.textContent = '已複製 UDID';
    window.setTimeout(function () { copyButton.textContent = '複製 UDID'; }, 1800);
  });

  var shareButton = document.getElementById('shareButton');
  if (navigator.share) {
    shareButton.classList.add('show');
    shareButton.addEventListener('click', function () {
      if (!currentUDID) return;
      navigator.share({ title: '我的 UDID', text: currentUDID }).catch(function () {});
    });
  }
})();
</script>
</body>
</html>`;
}

function favicon() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#111"/><text x="32" y="40" text-anchor="middle" font-family="Arial,sans-serif" font-size="24" font-weight="800" fill="#fff">RM</text></svg>`;
}

export async function handleRequest(request) {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  if (url.pathname === "/health") {
    if (method !== "GET" && method !== "HEAD") return textResponse("Method Not Allowed", 405);
    return new Response(method === "HEAD" ? null : JSON.stringify({ ok: true, service: "rm-udid", version: VERSION }), {
      status: 200,
      headers: securityHeaders("application/json; charset=utf-8"),
    });
  }

  if (url.pathname === "/" || url.pathname === "/result") {
    if (method !== "GET" && method !== "HEAD") return textResponse("Method Not Allowed", 405);
    return htmlResponse(homePage(), 200, method);
  }

  if (url.pathname === "/logo.png") {
    if (method !== "GET" && method !== "HEAD") return textResponse("Method Not Allowed", 405);
    const binary = atob(LOGO_PNG_BASE64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Response(method === "HEAD" ? null : bytes, {
      status: 200,
      headers: {
        ...securityHeaders("image/png"),
        "Cache-Control": "public, max-age=86400",
      },
    });
  }

  if (url.pathname === "/favicon.svg") {
    if (method !== "GET" && method !== "HEAD") return textResponse("Method Not Allowed", 405);
    return new Response(method === "HEAD" ? null : favicon(), {
      status: 200,
      headers: {
        ...securityHeaders("image/svg+xml; charset=utf-8"),
        "Cache-Control": "public, max-age=86400",
      },
    });
  }

  if (url.pathname === "/profile.mobileconfig") {
    if (method !== "GET" && method !== "HEAD") return textResponse("Method Not Allowed", 405);
    const callbackURL = new URL("/callback", url.origin).toString();
    const profile = buildProfile(callbackURL);
    return new Response(method === "HEAD" ? null : profile, {
      status: 200,
      headers: {
        ...securityHeaders("application/x-apple-aspen-config; charset=utf-8"),
        "Content-Disposition": 'attachment; filename="RM-UDID.mobileconfig"',
      },
    });
  }

  if (url.pathname === "/callback") {
    if (method !== "POST") {
      return htmlResponse(
        errorPage("尚未取得 UDID", "請從首頁下載描述檔，並在 iOS「設定」完成安裝。"),
        405,
        method,
      );
    }

    const declaredLength = Number(request.headers.get("content-length") || 0);
    if (declaredLength > MAX_CALLBACK_BYTES) {
      return htmlResponse(errorPage("回傳資料過大", "裝置回傳的資料異常，請重新下載描述檔再試一次。"), 413);
    }

    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_CALLBACK_BYTES) {
      return htmlResponse(errorPage("沒有收到裝置資料", "請確認描述檔已安裝完成，再重新取得一次。"), 400);
    }

    const attributes = parseDeviceAttributes(extractPlistText(bytes));
    const udid = attributes.UDID || "";
    if (!isValidUDID(udid)) {
      return htmlResponse(errorPage("沒有收到有效的 UDID", "請重新下載描述檔並完成安裝；若問題持續，請截圖傳給客服。"), 400);
    }

    const product = /^[A-Za-z]+[0-9]+,[0-9]+$/.test(attributes.PRODUCT || "")
      ? attributes.PRODUCT
      : "";
    const version = /^[A-Za-z0-9._-]{1,32}$/.test(attributes.VERSION || "")
      ? attributes.VERSION
      : "";
    const data = encodeResultData({ udid, product, version });
    const location = new URL("/result", url.origin);
    location.hash = `data=${data}`;

    // Apple Profile Service 流程使用 301 將使用者帶回 Safari 結果頁。
    return new Response(null, {
      status: 301,
      headers: {
        Location: location.toString(),
        "Cache-Control": "no-store, max-age=0",
        "Referrer-Policy": "no-referrer",
      },
    });
  }

  return htmlResponse(errorPage("找不到這個頁面", "網址可能已失效，請回到首頁重新取得 UDID。"), 404, method);
}

export default {
  fetch(request) {
    return handleRequest(request);
  },
};
