import assert from "node:assert/strict";
import test from "node:test";
import {
  buildProfile,
  buildReturnRedirect,
  encodeResultData,
  handleRequest,
  isValidUDID,
  parseDeviceAttributes,
  validateReturnUrl,
} from "../src/index.js";

const ORIGIN = "https://rm-udid.rmcpmstore.workers.dev";
const SAMPLE_UDID = "00008110-001A2B3C4D5E6F70";

function decodeResult(encoded) {
  const base64 = encoded.replaceAll("-", "+").replaceAll("_", "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  return JSON.parse(Buffer.from(padded, "base64").toString("utf8"));
}

function callbackPlist() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>UDID</key><string>${SAMPLE_UDID}</string>
  <key>PRODUCT</key><string>iPhone16,2</string>
  <key>VERSION</key><string>23C54</string>
  <key>IMEI</key><string>should-not-be-kept</string>
</dict>
</plist>`;
}

test("首頁包含下載入口、步驟與版本標記", async () => {
  const response = await handleRequest(new Request(`${ORIGIN}/`));
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /取得你的 UDID/);
  assert.match(html, /href="\/profile\.mobileconfig"/);
  assert.match(html, /VPN 與裝置管理/);
  assert.match(html, /v2026\.12\.14-4/);
  assert.equal(response.headers.get("cache-control"), "no-store, max-age=0");
});

test("描述檔只要求 UDID、PRODUCT、VERSION", async () => {
  const response = await handleRequest(new Request(`${ORIGIN}/profile.mobileconfig`));
  const profile = await response.text();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /application\/x-apple-aspen-config/);
  assert.match(profile, /<string>https:\/\/rm-udid\.rmcpmstore\.workers\.dev\/callback<\/string>/);
  assert.match(profile, /<string>UDID<\/string>/);
  assert.match(profile, /<string>PRODUCT<\/string>/);
  assert.match(profile, /<string>VERSION<\/string>/);
  assert.doesNotMatch(profile, /IMEI|ICCID|SERIAL|DEVICE_NAME/);
  assert.match(profile, /<string>Profile Service<\/string>/);
});

test("buildProfile 會跳脫 callback URL", () => {
  const profile = buildProfile("https://example.com/callback?a=1&b=2", "UUID-1");
  assert.match(profile, /a=1&amp;b=2/);
  assert.match(profile, /<string>UUID-1<\/string>/);
});

test("callback 接受一般 plist 並以 301 導回結果頁", async () => {
  const response = await handleRequest(
    new Request(`${ORIGIN}/callback`, {
      method: "POST",
      body: callbackPlist(),
      headers: { "content-type": "application/x-apple-aspen-config" },
    }),
  );
  assert.equal(response.status, 301);
  const location = new URL(response.headers.get("location"));
  assert.equal(location.origin, ORIGIN);
  assert.equal(location.pathname, "/result");
  const encoded = new URLSearchParams(location.hash.slice(1)).get("data");
  assert.deepEqual(decodeResult(encoded), {
    udid: SAMPLE_UDID,
    product: "iPhone16,2",
    version: "23C54",
  });
});

test("callback 可解析包在 PKCS#7 二進位內容中的 plist", async () => {
  const prefix = new Uint8Array([0x30, 0x82, 0x04, 0x00, 0x06, 0x09, 0x2a]);
  const plist = new TextEncoder().encode(callbackPlist());
  const suffix = new Uint8Array([0x31, 0x82, 0x01, 0x00, 0xff, 0x00]);
  const body = new Uint8Array(prefix.length + plist.length + suffix.length);
  body.set(prefix, 0);
  body.set(plist, prefix.length);
  body.set(suffix, prefix.length + plist.length);

  const response = await handleRequest(
    new Request(`${ORIGIN}/callback`, { method: "POST", body }),
  );
  assert.equal(response.status, 301);
});

test("callback 拒絕無效或缺少 UDID 的資料", async () => {
  const invalid = await handleRequest(
    new Request(`${ORIGIN}/callback`, {
      method: "POST",
      body: "<plist><dict><key>UDID</key><string>not-a-udid</string></dict></plist>",
    }),
  );
  assert.equal(invalid.status, 400);

  const empty = await handleRequest(
    new Request(`${ORIGIN}/callback`, { method: "POST", body: "" }),
  );
  assert.equal(empty.status, 400);
});

test("UDID 格式驗證涵蓋新舊裝置", () => {
  assert.equal(isValidUDID(SAMPLE_UDID), true);
  assert.equal(isValidUDID("b01ea7bc2237fed21bfe403c6d2b942ddb3c12c3"), true);
  assert.equal(isValidUDID("1234"), false);
  assert.equal(isValidUDID("00008110-001A2B3C4D5E6F7Z"), false);
});

test("解析器只保留允許欄位，結果編碼可還原", () => {
  const attributes = parseDeviceAttributes(callbackPlist());
  assert.deepEqual(attributes, {
    UDID: SAMPLE_UDID,
    PRODUCT: "iPhone16,2",
    VERSION: "23C54",
  });
  assert.deepEqual(decodeResult(encodeResultData(attributes)), attributes);
});

test("health、404 與錯誤 method", async () => {
  const health = await handleRequest(new Request(`${ORIGIN}/health`));
  assert.deepEqual(await health.json(), {
    ok: true,
    service: "rm-udid",
    version: "v2026.12.14-4",
  });

  const missing = await handleRequest(new Request(`${ORIGIN}/missing`));
  assert.equal(missing.status, 404);

  const wrongMethod = await handleRequest(
    new Request(`${ORIGIN}/callback`, { method: "GET" }),
  );
  assert.equal(wrongMethod.status, 405);
});



test("return 白名單：只允許 RM STUDIO 商店，防 open redirect", () => {
  assert.ok(validateReturnUrl("https://rmtechstudio.github.io/RM-STUDIO-Store/#/checkout"));
  assert.equal(validateReturnUrl("https://evil.example/RM-STUDIO-Store/"), null);
  assert.equal(validateReturnUrl("https://rmtechstudio.github.io.evil.example/RM-STUDIO-Store/"), null);
  assert.equal(validateReturnUrl("https://rmtechstudio.github.io/Other/"), null);
  assert.equal(validateReturnUrl("http://rmtechstudio.github.io/RM-STUDIO-Store/"), null);
  assert.equal(validateReturnUrl(""), null);
  assert.equal(validateReturnUrl(null), null);
});

test("buildReturnRedirect 把 udid 放進 hash query", () => {
  const back = validateReturnUrl("https://rmtechstudio.github.io/RM-STUDIO-Store/#/checkout");
  assert.equal(buildReturnRedirect(back, SAMPLE_UDID),
    `https://rmtechstudio.github.io/RM-STUDIO-Store/#/checkout?udid=${SAMPLE_UDID}`);
});

test("callback 帶合法 return 時跳回商店結帳頁並帶 UDID", async () => {
  const ret = encodeURIComponent("https://rmtechstudio.github.io/RM-STUDIO-Store/#/checkout");
  const response = await handleRequest(
    new Request(`${ORIGIN}/callback?return=${ret}`, {
      method: "POST",
      body: callbackPlist(),
      headers: { "content-type": "application/x-apple-aspen-config" },
    }),
  );
  assert.equal(response.status, 301);
  assert.equal(response.headers.get("location"),
    `https://rmtechstudio.github.io/RM-STUDIO-Store/#/checkout?udid=${SAMPLE_UDID}`);
});

test("callback 帶不合法 return 時維持原結果頁", async () => {
  const ret = encodeURIComponent("https://evil.example/steal");
  const response = await handleRequest(
    new Request(`${ORIGIN}/callback?return=${ret}`, {
      method: "POST",
      body: callbackPlist(),
    }),
  );
  assert.equal(response.status, 301);
  const location = new URL(response.headers.get("location"));
  assert.equal(location.origin, ORIGIN);
  assert.equal(location.pathname, "/result");
});

test("profile 帶合法 return 時 callback URL 含 return，不合法則不帶", async () => {
  const ret = encodeURIComponent("https://rmtechstudio.github.io/RM-STUDIO-Store/#/checkout");
  const ok = await (await handleRequest(
    new Request(`${ORIGIN}/profile.mobileconfig?return=${ret}`))).text();
  assert.match(ok, /\/callback\?return=https%3A%2F%2Frmtechstudio\.github\.io/);
  const bad = await (await handleRequest(
    new Request(`${ORIGIN}/profile.mobileconfig?return=${encodeURIComponent("https://evil.example/")}`))).text();
  assert.match(bad, /<string>https:\/\/rm-udid\.rmcpmstore\.workers\.dev\/callback<\/string>/);
  assert.doesNotMatch(bad, /evil/);
});
