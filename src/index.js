// RM UDID — 取得 iPhone / iPad UDID 的單一 Cloudflare Worker 網站
//
// 流程：
// 1. 使用者在 Safari 開啟首頁並下載 Profile Service 描述檔。
// 2. 使用者在 iOS「設定」安裝描述檔。
// 3. iOS 將 UDID、PRODUCT、VERSION 以簽署 plist POST 到 /callback。
// 4. Worker 解析後以 301 導回 /result，資料只放在 URL fragment。
// 5. 結果頁讀取 fragment 後立即從網址列移除，不寫入任何資料庫。

export const VERSION = "v2026.12.14-4";
const MAX_CALLBACK_BYTES = 128 * 1024;
const ALLOWED_ATTRIBUTES = new Set(["UDID", "PRODUCT", "VERSION"]);
// 商店結帳整合：?return=<商店結帳頁> 時，callback 取得 UDID 後跳回商店
// 並帶 udid 自動填入。return 只允許 RM STUDIO 商店路徑，防 open redirect。
export const ALLOWED_RETURN_PREFIX = "https://rmtechstudio.github.io/RM-STUDIO-Store/";

export function validateReturnUrl(value) {
  if (typeof value !== "string" || !value.startsWith(ALLOWED_RETURN_PREFIX)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname !== "rmtechstudio.github.io") return null;
    if (!url.pathname.startsWith("/RM-STUDIO-Store/")) return null;
    return url;
  } catch {
    return null;
  }
}

// 商店是 hash 路由（#/checkout），udid 要放進 hash 的 query 才讀得到。
export function buildReturnRedirect(returnUrl, udid) {
  const url = new URL(returnUrl.toString());
  if (url.hash) {
    const sep = url.hash.includes("?") ? "&" : "?";
    url.hash = `${url.hash}${sep}udid=${encodeURIComponent(udid)}`;
  } else {
    url.searchParams.set("udid", udid);
  }
  return url.toString();
}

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
        "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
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
  header{display:flex;align-items:center;gap:12px;padding:6px 2px 34px}
  .logo{width:42px;height:42px;border-radius:12px;background:var(--text);color:var(--bg);display:grid;place-items:center;font-weight:900;letter-spacing:-.04em}
  .brand{font-weight:850;letter-spacing:.08em}.brand small{display:block;margin-top:2px;color:var(--muted);font-size:12px;letter-spacing:.14em}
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
    <div class="logo" aria-hidden="true">RM</div>
    <div class="brand">RM STUDIO<small>DEVICE IDENTIFIER</small></div>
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
  try {
    var returnParam = new URLSearchParams(window.location.search).get('return') || '';
    if (returnParam.indexOf('https://rmtechstudio.github.io/RM-STUDIO-Store/') === 0) {
      downloadButton.href = '/profile.mobileconfig?return=' + encodeURIComponent(returnParam);
      downloadHint.textContent = '你正在為商店訂單取得 UDID：下載並安裝描述檔後，會自動跳回商店結帳頁並填好 UDID，不用複製貼上。';
    }
  } catch (error) { /* 維持一般流程 */ }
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
    const callback = new URL("/callback", url.origin);
    const returnUrl = validateReturnUrl(url.searchParams.get("return") || "");
    if (returnUrl) callback.searchParams.set("return", returnUrl.toString());
    const profile = buildProfile(callback.toString());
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
    const returnUrl = validateReturnUrl(url.searchParams.get("return") || "");
    if (returnUrl) {
      return new Response(null, {
        status: 301,
        headers: {
          Location: buildReturnRedirect(returnUrl, udid),
          "Cache-Control": "no-store, max-age=0",
          "Referrer-Policy": "no-referrer",
        },
      });
    }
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
