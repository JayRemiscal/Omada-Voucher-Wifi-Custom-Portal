import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createPortalServer } from './server.js';

const qrSandbox = { TextEncoder };
vm.runInNewContext(fs.readFileSync(new URL('./public/qr.js', import.meta.url), 'utf8'), qrSandbox);
const qr = qrSandbox.KendraQR;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kendra-portal-test-'));
const dbPath = path.join(tmpDir, 'test.db');

const { server, db } = createPortalServer({
  dbPath,
  omadaMode: 'demo',
  adminPath: '/admin',
  counterPath: '/counter',
  counterPin: '',
  adminAllowIps: [],
  adminPassword: 'test-secret-password',
  defaultTheme: 'christmas-newyear'
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;

async function req(route, method = 'GET', body = null, cookie = '') {
  const headers = { Accept: 'application/json' };
  if (cookie) headers.Cookie = cookie;
  if (body !== null) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, json, text };
}

try {
  // 1. Static portal pages & shared theme image assets
  for (const asset of [
    '/',
    '/admin',
    '/public/portal.css',
    '/public/portal.js',
    '/public/admin.css',
    '/public/admin.js',
    '/assets/christmas-newyear/holiday-emblem.png',
    '/assets/christmas-newyear/img/holiday-village.jpg',
    '/assets/normal/wifi-emblem.png',
    '/assets/normal/img/everyday-backdrop.jpg'
  ]) {
    const r = await req(asset);
    assert.equal(r.status, 200, `Expected 200 for ${asset}, got ${r.status}`);
  }
  console.log('PASS 1: Portal HTML, Admin HTML, CSS/JS, and all theme images return 200 OK');

  // 2. Redeem DEMO5H on Phone A
  const macA = 'AA-BB-CC-11-22-01';
  const macB = 'AA-BB-CC-11-22-02';
  const macC = 'AA-BB-CC-11-22-03';

  const redeem = await req('/api/portal/redeem', 'POST', { code: 'DEMO5H', clientMac: macA });
  assert.equal(redeem.status, 200);
  assert.equal(redeem.json.session.status, 'active');
  assert.equal(redeem.json.session.code, 'DEMO5H');
  const initialExpiresAt = redeem.json.session.expiresAt;
  console.log('PASS 2: Voucher activation works and binds to clientMac');

  // 3. Second device cannot share active voucher
  const shareAttempt = await req('/api/portal/redeem', 'POST', { code: 'DEMO5H', clientMac: macB });
  assert.equal(shareAttempt.status, 403);
  console.log('PASS 3: Single-device voucher lock rejects second device');

  // 4. Pause session on Phone A, wait ~2.2s, then Resume and assert paused time is added back!
  await sleep(400);
  const paused = await req('/api/portal/pause', 'POST', { clientMac: macA });
  assert.equal(paused.status, 200);
  assert.equal(paused.json.session.status, 'paused');
  const remainingAtPause = paused.json.session.remainingSeconds;
  assert.ok(remainingAtPause > 17990 && remainingAtPause <= 18000);

  await sleep(2200);

  const resumed = await req('/api/portal/resume', 'POST', { clientMac: macA });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.json.session.status, 'active');
  assert.ok(resumed.json.addedSeconds >= 2, `Expected >= 2s added back, got ${resumed.json.addedSeconds}`);
  assert.ok(
    resumed.json.newExpiresAt >= initialExpiresAt + 2000,
    `Expected newExpiresAt (${resumed.json.newExpiresAt}) >= initialExpiresAt + 2000 (${initialExpiresAt + 2000})`
  );
  assert.ok(
    Math.abs(resumed.json.session.remainingSeconds - remainingAtPause) <= 1,
    `Expected remainingSeconds (${resumed.json.session.remainingSeconds}) to match paused remaining (${remainingAtPause})`
  );
  console.log(`PASS 4: Pause -> wait 2.2s -> Resume added +${resumed.json.addedSeconds}s back onto expiresAt cleanly`);

  // 5. Strict 1-MAC = 1-Gift enforcement across Phone B & Phone C
  const giftB1 = await req('/api/portal/gift/claim', 'POST', { clientMac: macB });
  assert.equal(giftB1.status, 200);
  assert.equal(giftB1.json.alreadyClaimed, false);
  assert.ok(giftB1.json.code.length === 8);

  const giftB2 = await req('/api/portal/gift/claim', 'POST', { clientMac: macB });
  assert.equal(giftB2.status, 200);
  assert.equal(giftB2.json.alreadyClaimed, true);
  assert.equal(giftB2.json.code, giftB1.json.code, 'Same MAC must never get a second gift code');

  const giftC = await req('/api/portal/gift/claim', 'POST', { clientMac: macC });
  assert.equal(giftC.status, 200);
  assert.equal(giftC.json.alreadyClaimed, false);
  assert.notEqual(giftC.json.code, giftB1.json.code, 'Different MAC must receive a different unique gift code');

  // Redeem Phone B's exclusive gift voucher
  const redeemGiftB = await req('/api/portal/redeem', 'POST', { code: giftB1.json.code, clientMac: macB });
  assert.equal(redeemGiftB.status, 200);
  assert.equal(redeemGiftB.json.session.isGift, true);
  console.log(`PASS 5: Strict 1-MAC = 1-Gift works (${macB} -> ${giftB1.json.code}, ${macC} -> ${giftC.json.code})`);

  // 6. Admin auth, theme switching, voucher generation, pause logs
  const unauthDash = await req('/api/admin/dashboard');
  assert.equal(unauthDash.status, 401);

  const loginRes = await req('/api/admin/login', 'POST', { password: 'test-secret-password' });
  assert.equal(loginRes.status, 200);
  const adminCookie = loginRes.headers.get('set-cookie').split(';')[0];

  const switchTheme = await req('/api/admin/settings', 'POST', { activeTheme: 'normal' }, adminCookie);
  assert.equal(switchTheme.status, 200);
  assert.equal(switchTheme.json.settings.activeTheme, 'normal');

  const stateAfterSwitch = await req(`/api/portal/state?clientMac=${macC}`);
  assert.equal(stateAfterSwitch.json.theme, 'normal');

  const gen = await req('/api/admin/vouchers/generate', 'POST', {
    count: 5, durationMinutes: 300, pricePhp: 5, prefix: 'K5'
  }, adminCookie);
  assert.equal(gen.status, 200);
  assert.equal(gen.json.count, 5);

  const dash = await req('/api/admin/dashboard', 'GET', null, adminCookie);
  assert.equal(dash.status, 200);
  assert.equal(dash.json.stats.activeSessions, 2);
  assert.ok(dash.json.pauseLogs.some((l) => l.action === 'resume' && l.added_seconds >= 2));
  console.log('PASS 6: Admin auth, live theme switching, voucher generation, and pause logs all passed');

  // 7. Security headers, directory safety, and path traversal rejection
  const homeRes = await req('/');
  assert.equal(homeRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(homeRes.headers.get('x-frame-options'), 'SAMEORIGIN');
  const dirRes = await req('/public/');
  assert.ok(dirRes.status === 403 || dirRes.status === 404, `Directory request under /public/ must be blocked, got ${dirRes.status}`);
  const travRes = await req('/public/..%2f.env');
  assert.ok(travRes.status === 403 || travRes.status === 404, `Traversal blocked, got ${travRes.status}`);
  console.log('PASS 7: Security headers, directory check, and path traversal protection verified');

  // 8. Cross-origin CSRF block on Admin POST + concurrent double-pause guard
  const csrfRes = await fetch(`${baseUrl}/api/admin/settings`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: adminCookie,
      Origin: 'http://evil-site.example'
    },
    body: JSON.stringify({ activeTheme: 'christmas-newyear' })
  });
  assert.equal(csrfRes.status, 403, 'Cross-origin admin POST must be blocked');

  const [p1, p2] = await Promise.all([
    req('/api/portal/pause', 'POST', { clientMac: macA }),
    req('/api/portal/pause', 'POST', { clientMac: macA })
  ]);
  const statuses = [p1.status, p2.status].sort();
  assert.equal(statuses[0], 200, 'Exactly one concurrent pause should succeed');
  assert.ok(statuses[1] === 429 || statuses[1] === 404 || statuses[1] === 409, `Second concurrent pause blocked (${statuses[1]})`);
  console.log('PASS 8: CSRF origin check and concurrent double-pause race lock verified');

  // 10. Top-Up / Stack Voucher (on paused session AND active session)
  const topupWhilePaused = await req('/api/portal/topup', 'POST', { code: 'DEMO10H', clientMac: macA });
  assert.equal(topupWhilePaused.status, 200);
  assert.equal(topupWhilePaused.json.action, 'topup');
  assert.equal(topupWhilePaused.json.session.status, 'paused');
  assert.ok(topupWhilePaused.json.session.remainingSeconds > 53000, 'Expected ~15 hours remaining after stacking 10h onto 5h');

  const resumeAfterTopup = await req('/api/portal/resume', 'POST', { clientMac: macA });
  assert.equal(resumeAfterTopup.status, 200);
  assert.equal(resumeAfterTopup.json.session.status, 'active');

  const topupWhileActive = await req('/api/portal/topup', 'POST', { code: 'DEMO15H', clientMac: macA });
  assert.equal(topupWhileActive.status, 200);
  assert.ok(topupWhileActive.json.session.remainingSeconds > 107000, 'Expected ~30 hours remaining after stacking 15h');
  console.log('PASS 10: Top-Up / Stack Voucher works on both paused and active sessions');

  // 11. Sales & Revenue Tracker + 30-day Daily Sales series (DEMO5H ₱5 + DEMO10H ₱10 + DEMO15H ₱15 = ₱30; free gift = ₱0)
  const salesDash = await req('/api/admin/dashboard', 'GET', null, adminCookie);
  assert.equal(salesDash.status, 200);
  assert.equal(salesDash.json.sales.todayPhp, 30, `Expected ₱30 today, got ₱${salesDash.json.sales.todayPhp}`);
  assert.equal(salesDash.json.sales.todayCount, 3);
  assert.equal(salesDash.json.sales.byPlan.length, 3);
  assert.equal(salesDash.json.sales.daily.length, 30, 'Expected 30-day daily sales series');
  const todayBar = salesDash.json.sales.daily[29];
  assert.equal(todayBar.totalPhp, 30);
  assert.equal(todayBar.count, 3);
  assert.ok(salesDash.json.portalUrl.startsWith('http://'));
  console.log('PASS 11: Sales & Revenue tracker + 30-day daily chart accurately sums ₱30 across 3 paid vouchers');

  // 12. Max Pause Hold Days expiry
  const setHold = await req('/api/admin/settings', 'POST', { maxPauseHoldDays: 7 }, adminCookie);
  assert.equal(setHold.status, 200);
  assert.equal(setHold.json.settings.maxPauseHoldDays, 7);
  const pauseB = await req('/api/portal/pause', 'POST', { clientMac: macB });
  assert.equal(pauseB.status, 200);
  // Backdate paused_at by 8 days to simulate long hold expiry
  db.prepare(`UPDATE vouchers SET paused_at = ? WHERE assigned_mac = ? AND status = 'paused'`)
    .run(Date.now() - 8 * 86400 * 1000, macB);
  const expiredResume = await req('/api/portal/resume', 'POST', { clientMac: macB });
  assert.equal(expiredResume.status, 410, 'Paused voucher held > 7 days must expire on resume');
  console.log('PASS 12: Max Pause Hold Days cleanly expires over-held paused vouchers');

  // 13. Automatic Daily SQLite Backup + Manual Backup API
  assert.ok(salesDash.json.backups.length >= 1, 'Expected initial automatic daily backup on startup');
  const manualBackup = await req('/api/admin/backup', 'POST', {}, adminCookie);
  assert.equal(manualBackup.status, 200);
  assert.ok(manualBackup.json.backup.size > 4096);
  assert.ok(manualBackup.json.backups.length >= 2);
  console.log(`PASS 13: Daily + manual SQLite VACUUM INTO backups verified (${manualBackup.json.backup.file})`);

  // 14. Offline QR Code Generator verification
  const qrMat = qr.buildMatrix('http://192.168.123.36/');
  assert.equal(qrMat.size, 25, 'Expected Version 2 (25x25) QR matrix for 22-byte URL');
  // Verify top-left finder center (3,3) is dark and dark module (size-8, 8) = (17,8) is dark
  assert.equal(qrMat.grid[3][3], 1);
  assert.equal(qrMat.grid[3][21], 1);
  assert.equal(qrMat.grid[21][3], 1);
  assert.equal(qrMat.grid[17][8], 1);
  const qrSvg = qr.toSvg('http://192.168.123.36/');
  assert.ok(qrSvg.startsWith('<svg ') && qrSvg.includes('viewBox="0 0 33 33"'));
  console.log('PASS 14: Offline ISO-18004 QR Code SVG generator verified');

  // 15. Voucher code format options (numbers, letters, words, word-only, alphanumeric + prefix/length)
  const genNumbers = await req('/api/admin/vouchers/generate', 'POST', {
    count: 5, durationMinutes: 300, pricePhp: 5, codeFormat: 'numbers', codeLength: 6
  }, adminCookie);
  assert.equal(genNumbers.status, 200);
  assert.equal(genNumbers.json.vouchers.length, 5);
  for (const v of genNumbers.json.vouchers) {
    assert.match(v.code, /^[1-9]\d{5}$/, `Expected 6-digit number code, got ${v.code}`);
  }

  const genLetters = await req('/api/admin/vouchers/generate', 'POST', {
    count: 5, durationMinutes: 300, pricePhp: 5, codeFormat: 'letters', codeLength: 8
  }, adminCookie);
  assert.equal(genLetters.status, 200);
  for (const v of genLetters.json.vouchers) {
    assert.match(v.code, /^[A-Z]{8}$/, `Expected 8-letter code, got ${v.code}`);
  }

  const genWords = await req('/api/admin/vouchers/generate', 'POST', {
    count: 5, durationMinutes: 300, pricePhp: 5, codeFormat: 'words', prefix: 'K5'
  }, adminCookie);
  assert.equal(genWords.status, 200);
  for (const v of genWords.json.vouchers) {
    assert.match(v.code, /^K5[A-Z]{3,5}\d{3}$/, `Expected prefix+WORD+3digits code, got ${v.code}`);
  }

  const genTwoWords = await req('/api/admin/vouchers/generate', 'POST', {
    count: 5, durationMinutes: 300, pricePhp: 5, codeFormat: 'word-only'
  }, adminCookie);
  assert.equal(genTwoWords.status, 200);
  for (const v of genTwoWords.json.vouchers) {
    assert.match(v.code, /^[A-Z]{6,10}$/, `Expected two-word code, got ${v.code}`);
  }
  console.log('PASS 15: Voucher code formats (numbers, letters, words, word-only) verified');

  // 16. Portal CSRF (Origin + Referer + strict Content-Type: application/json) & CSP header
  assert.ok(homeRes.headers.get('content-security-policy')?.includes("script-src 'self'"));
  const portalCsrfOrigin = await fetch(`${baseUrl}/api/portal/pause`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' },
    body: JSON.stringify({ clientMac: macA })
  });
  assert.equal(portalCsrfOrigin.status, 403, 'Cross-origin portal POST must be blocked');
  const portalCsrfReferer = await fetch(`${baseUrl}/api/portal/pause`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Referer: 'http://evil.example/page' },
    body: JSON.stringify({ clientMac: macA })
  });
  assert.equal(portalCsrfReferer.status, 403, 'Cross-origin Referer portal POST must be blocked');
  const portalNonJson = await fetch(`${baseUrl}/api/portal/pause`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ clientMac: macA })
  });
  assert.equal(portalNonJson.status, 415, 'Non-JSON Content-Type on portal POST must return 415');
  console.log('PASS 16: Portal CSRF (Origin, Referer, strict JSON Content-Type) and CSP verified');

  // 17. Admin Unbind MAC preserves remaining time for a rotated-MAC device (paid + gift safe)
  const macD = 'AA-BB-CC-11-22-04';
  const unbindRes = await req('/api/admin/session/unbind', 'POST', { code: 'DEMO5H' }, adminCookie);
  assert.equal(unbindRes.status, 200);
  assert.ok(unbindRes.json.remainingSeconds > 100000, 'Unbind must preserve stacked remaining time');
  const rebindOnNewMac = await req('/api/portal/redeem', 'POST', { code: 'DEMO5H', clientMac: macD });
  assert.equal(rebindOnNewMac.status, 200);
  assert.equal(rebindOnNewMac.json.session.clientMac, macD);
  assert.ok(rebindOnNewMac.json.session.remainingSeconds > 100000);

  // Also ensure unbinding an active gift voucher never re-enters the public gift pool or collides in gift_claims
  const redeemGiftC = await req('/api/portal/redeem', 'POST', { code: giftC.json.code, clientMac: macC });
  assert.equal(redeemGiftC.status, 200);
  const unbindGiftC = await req('/api/admin/session/unbind', 'POST', { code: giftC.json.code }, adminCookie);
  assert.equal(unbindGiftC.status, 200);
  const giftD = await req('/api/portal/gift/claim', 'POST', { clientMac: macD });
  assert.equal(giftD.status, 200);
  assert.notEqual(giftD.json.code, giftC.json.code, 'Unbound gift voucher must NOT be re-dispensed to another MAC');
  console.log('PASS 17: Admin Unbind MAC cleanly transfers remaining time (paid & gift-pool safe)');

  // 18. Escalating failed voucher guess lockout (5 wrong codes -> 429 cooldown)
  for (let i = 0; i < 5; i++) {
    const wrong = await req('/api/portal/redeem', 'POST', { code: `INVALID${i}`, clientMac: macC });
    assert.equal(wrong.status, 404);
  }
  const lockedRedeem = await req('/api/portal/redeem', 'POST', { code: 'DEMO20H', clientMac: macC });
  assert.equal(lockedRedeem.status, 429, 'Redeem should lock out after 5 wrong voucher guesses');
  console.log('PASS 18: Escalating failed-voucher guess lockout verified');

  // 19. Live mode fresh DB seeds zero public demo/gift codes + ADMIN_ALLOW_IPS + custom ADMIN_PATH
  const liveDbPath = path.join(tmpDir, 'live-check.db');
  const liveSrv = createPortalServer({
    dbPath: liveDbPath,
    omadaMode: 'live',
    adminPath: '/kendra-boss',
    adminPassword: 'live-secret-password',
    adminAllowIps: ['192.168.123.36']
  });
  await new Promise((resolve) => liveSrv.server.listen(0, '127.0.0.1', resolve));
  try {
    const liveCount = liveSrv.db.prepare('SELECT COUNT(*) AS n FROM vouchers').get().n;
    assert.equal(liveCount, 0, 'Fresh LIVE DB must not auto-seed public demo or gift codes');
    const livePort = liveSrv.server.address().port;
    const oldAdminPath = await fetch(`http://127.0.0.1:${livePort}/admin`);
    assert.equal(oldAdminPath.status, 404, 'Old /admin path must return 404 when ADMIN_PATH is customized');
    const directAdminHtml = await fetch(`http://127.0.0.1:${livePort}/public/admin.html`);
    assert.equal(directAdminHtml.status, 404, 'Direct /public/admin.html must be blocked');
    const blockedAdminHtml = await fetch(`http://127.0.0.1:${livePort}/kendra-boss`);
    assert.equal(blockedAdminHtml.status, 403, 'Custom admin path must reject IPs outside ADMIN_ALLOW_IPS');
    const blockedAdminApi = await fetch(`http://127.0.0.1:${livePort}/api/admin/dashboard`);
    assert.equal(blockedAdminApi.status, 403, 'Admin API must reject IPs outside ADMIN_ALLOW_IPS');
  } finally {
    await new Promise((resolve) => liveSrv.server.close(resolve));
  }

  // Also confirm custom ADMIN_PATH returns 200 when IP is allowed
  const customPathSrv = createPortalServer({
    dbPath: path.join(tmpDir, 'custom-path.db'),
    omadaMode: 'demo',
    adminPath: 'kendra-secret-panel',
    adminPassword: 'test-password'
  });
  await new Promise((resolve) => customPathSrv.server.listen(0, '127.0.0.1', resolve));
  try {
    const cpPort = customPathSrv.server.address().port;
    assert.equal((await fetch(`http://127.0.0.1:${cpPort}/kendra-secret-panel`)).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${cpPort}/admin`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${cpPort}/public/admin.html`)).status, 404);
  } finally {
    await new Promise((resolve) => customPathSrv.server.close(resolve));
  }
  console.log('PASS 19: Clean LIVE DB seeding, custom ADMIN_PATH, and ADMIN_ALLOW_IPS verified');

  // 20. Direct Chrome login (no Omada query params) auto-enriches site/AP/SSID/radioId + retries band 0->1
  const directDbPath = path.join(tmpDir, 'direct-chrome.db');
  const directSrv = createPortalServer({
    dbPath: directDbPath,
    omadaMode: 'demo',
    adminPassword: 'direct-test-password'
  });
  await new Promise((resolve) => directSrv.server.listen(0, '127.0.0.1', resolve));
  try {
    const dPort = directSrv.server.address().port;
    const dReq = async (route, method = 'GET', body = null) => {
      const headers = { Accept: 'application/json' };
      if (body !== null) headers['Content-Type'] = 'application/json';
      const r = await fetch(`http://127.0.0.1:${dPort}${route}`, {
        method, headers, body: body !== null ? JSON.stringify(body) : undefined
      });
      return { status: r.status, json: await r.json() };
    };

    // First user connects via Omada captive portal popup (with full Omada parameters)
    const popupRedeem = await dReq('/api/portal/redeem', 'POST', {
      code: 'DEMO5H',
      clientMac: 'AA-BB-CC-11-22-05',
      apMac: 'AA-BB-CC-DD-EE-01',
      ssidName: 'Kendra Voucher WiFi',
      radioId: 0,
      site: '660000000000000000000001'
    });
    assert.equal(popupRedeem.status, 200);

    // Second user opens Chrome directly (NO apMac, NO ssidName, NO radioId, NO site)
    const chromeRedeem = await dReq('/api/portal/redeem', 'POST', {
      code: 'DEMO10H',
      clientMac: 'AA-BB-CC-11-22-06'
    });
    assert.equal(chromeRedeem.status, 200);
    const savedRow = directSrv.db.prepare('SELECT ap_mac, ssid_name, radio_id, site FROM vouchers WHERE code = ?').get('DEMO10H');
    assert.equal(savedRow.ap_mac, 'AA-BB-CC-DD-EE-01');
    assert.equal(savedRow.ssid_name, 'Kendra Voucher WiFi');
    assert.equal(savedRow.radio_id, 0);
    assert.equal(savedRow.site, '660000000000000000000001');

    // Also verify live Omada band-roaming retry (tries radioId 0, fails, retries radioId 1, succeeds)
    const triedRadios = [];
    directSrv.omada.mode = 'live';
    directSrv.omada.resolveSiteKey = async (s) => s || '660000000000000000000001';
    directSrv.omada.authenticatedPost = async (_path, payload) => {
      triedRadios.push(payload.radioId);
      if (payload.radioId === 1) return { status: 200, json: { errorCode: 0, result: {} } };
      return { status: 200, json: { errorCode: -41502, msg: 'Failed to authenticate.' } };
    };
    const bandRes = await directSrv.omada.authorizeClient({
      clientMac: 'AA-BB-CC-11-22-07',
      apMac: 'AA-BB-CC-DD-EE-01',
      ssidName: 'Kendra Voucher WiFi',
      site: '660000000000000000000001',
      radioId: 0,
      radioIdInferred: true
    }, 3600);
    assert.equal(bandRes.ok, true);
    assert.equal(bandRes.radioId, 1);
    assert.deepEqual(triedRadios, [0, 1]);
  } finally {
    await new Promise((resolve) => directSrv.server.close(resolve));
  }
  console.log('PASS 20: Direct Chrome login auto-enriches Omada site/AP/SSID/radioId and retries 2.4/5 GHz band');

  // 21-24. Quick-Sell Counter (no duplicate dispenses + auto-generate), Editable Plans & Banner,
  //        Customer Device Nicknames, and 1-Click Bonus/Extend Time (active & paused)
  const qs1 = await req('/api/admin/vouchers/quick-sell', 'POST', {
    minutes: 300, pricePhp: 5, label: '5 hours (₱5)', codeFormat: 'words'
  }, adminCookie);
  assert.equal(qs1.status, 200);
  assert.ok(qs1.json.voucher.code);

  const qs2 = await req('/api/admin/vouchers/quick-sell', 'POST', {
    minutes: 300, pricePhp: 5, label: '5 hours (₱5)', codeFormat: 'words'
  }, adminCookie);
  assert.equal(qs2.status, 200);
  assert.notEqual(qs2.json.voucher.code, qs1.json.voucher.code, 'Back-to-back Quick-Sell must never hand out the same code twice');

  const qsFresh = await req('/api/admin/vouchers/quick-sell', 'POST', {
    minutes: 1440, pricePhp: 25, label: '24 hours (₱25)', codeFormat: 'numbers', codeLength: 8
  }, adminCookie);
  assert.equal(qsFresh.status, 200);
  assert.equal(qsFresh.json.reusedStock, false);
  assert.match(qsFresh.json.voucher.code, /^[1-9]\d{7}$/);
  console.log('PASS 21: Quick-Sell Counter pulls unique undispensed stock and auto-generates when empty');

  const planBannerRes = await req('/api/admin/settings', 'POST', {
    bannerEnabled: true,
    bannerTone: 'promo',
    bannerText: 'Promo: ₱20 gets 24 hours today!',
    plans: [
      { label: '5 hours', minutes: 300, pricePhp: 5 },
      { label: '12 hours', minutes: 720, pricePhp: 10 },
      { label: '24 hours', minutes: 1440, pricePhp: 20 }
    ]
  }, adminCookie);
  assert.equal(planBannerRes.status, 200);
  assert.equal(planBannerRes.json.settings.plans.length, 3);
  const portalWithBanner = await req(`/api/portal/state?clientMac=${macD}`);
  assert.equal(portalWithBanner.status, 200);
  assert.equal(portalWithBanner.json.banner.enabled, true);
  assert.equal(portalWithBanner.json.banner.text, 'Promo: ₱20 gets 24 hours today!');
  assert.equal(portalWithBanner.json.plans.length, 3);
  assert.equal(portalWithBanner.json.plans[2].minutes, 1440);
  console.log('PASS 22: Editable Voucher Plans & Live Announcement Banner verified');

  const nickRes = await req('/api/admin/device/note', 'POST', {
    clientMac: macD, nickname: 'Kuya Mark'
  }, adminCookie);
  assert.equal(nickRes.status, 200);
  assert.equal(nickRes.json.nickname, 'Kuya Mark');

  const beforeExtend = (await req('/api/admin/dashboard', 'GET', null, adminCookie)).json.sessions.find((s) => s.code === 'DEMO5H');
  assert.equal(beforeExtend.deviceName, 'Kuya Mark');
  const extActive = await req('/api/admin/session/extend', 'POST', { code: 'DEMO5H', minutes: 30 }, adminCookie);
  assert.equal(extActive.status, 200);
  assert.equal(extActive.json.addedSeconds, 1800);
  assert.ok(extActive.json.remainingSeconds >= beforeExtend.remainingSeconds + 1795);

  // Pause DEMO5H and extend while paused too
  await req('/api/admin/session/pause', 'POST', { clientMac: macD }, adminCookie);
  const beforePausedExt = (await req('/api/admin/dashboard', 'GET', null, adminCookie)).json.sessions.find((s) => s.code === 'DEMO5H');
  const extPaused = await req('/api/admin/session/extend', 'POST', { code: 'DEMO5H', minutes: 60 }, adminCookie);
  assert.equal(extPaused.status, 200);
  assert.equal(extPaused.json.remainingSeconds, beforePausedExt.remainingSeconds + 3600);
  const afterExtDash = await req('/api/admin/dashboard', 'GET', null, adminCookie);
  assert.ok(afterExtDash.json.pauseLogs.some((l) => l.action === 'extend' && l.device_name === 'Kuya Mark'));
  console.log('PASS 23 & 24: Customer Device Nicknames and 1-Click Bonus/Extend Time (active & paused) verified');

  // 25-27. Standalone Counter QR Dispenser (separate Cashier PIN isolation, Admin stock dispense,
  //        Cancel & Return to Stock, Live Scanned/Connected status polling, custom COUNTER_PATH)
  const counterDbPath = path.join(tmpDir, 'counter-test.db');
  const counterSrv = createPortalServer({
    dbPath: counterDbPath,
    omadaMode: 'demo',
    adminPath: '/admin',
    counterPath: '/kendra-qr',
    counterPin: '2580',
    adminAllowIps: [],
    adminPassword: 'owner-admin-password'
  });
  await new Promise((resolve) => counterSrv.server.listen(0, '127.0.0.1', resolve));
  try {
    const cPort = counterSrv.server.address().port;
    const cReq = async (route, method = 'GET', body = null, cookie = '') => {
      const headers = { Accept: 'application/json' };
      if (cookie) headers.Cookie = cookie;
      if (body !== null) headers['Content-Type'] = 'application/json';
      const r = await fetch(`http://127.0.0.1:${cPort}${route}`, {
        method, headers, body: body !== null ? JSON.stringify(body) : undefined
      });
      const text = await r.text();
      let json = null;
      try { json = JSON.parse(text); } catch {}
      return { status: r.status, headers: r.headers, json };
    };

    // Custom COUNTER_PATH serves 200; /counter and /public/counter.html return 404
    assert.equal((await cReq('/kendra-qr')).status, 200);
    assert.equal((await cReq('/counter')).status, 404);
    assert.equal((await cReq('/public/counter.html')).status, 404);
    assert.equal((await cReq('/api/counter/overview')).status, 401);

    // Cashier logs in with separate COUNTER_PIN ('2580') -> allowed on /api/counter/*, BLOCKED on /api/admin/*
    const cLogin = await cReq('/api/counter/login', 'POST', { pin: '2580' });
    assert.equal(cLogin.status, 200);
    const counterCookie = cLogin.headers.get('set-cookie').split(';')[0];
    assert.equal((await cReq('/api/admin/dashboard', 'GET', null, counterCookie)).status, 401, 'Counter PIN must NOT grant Admin access');

    // Overview shows 1 stock of DEMO5H (5h ₱5) and 1 stock of DEMO10H (10h ₱10)
    const ov1 = await cReq('/api/counter/overview', 'GET', null, counterCookie);
    assert.equal(ov1.status, 200);
    const plan5 = ov1.json.planStock.find((p) => p.pricePhp === 5);
    assert.equal(plan5.available, 1);

    // Dispense 1 ₱5 voucher -> returns scanUrl with ?voucher=DEMO5H
    const disp1 = await cReq('/api/counter/dispense', 'POST', { minutes: 300, pricePhp: 5 }, counterCookie);
    assert.equal(disp1.status, 200);
    assert.equal(disp1.json.voucher.code, 'DEMO5H');
    assert.ok(disp1.json.scanUrl.includes('?voucher=DEMO5H'));

    // Second dispense for ₱5 when stock is 0 returns 404 (never silently auto-generates)
    const dispEmpty = await cReq('/api/counter/dispense', 'POST', { minutes: 300, pricePhp: 5 }, counterCookie);
    assert.equal(dispEmpty.status, 404);

    // Release unused voucher back to stock -> stock returns to 1 and can be dispensed again
    const rel = await cReq('/api/counter/release', 'POST', { code: 'DEMO5H' }, counterCookie);
    assert.equal(rel.status, 200);
    const dispAgain = await cReq('/api/counter/dispense', 'POST', { minutes: 300, pricePhp: 5 }, counterCookie);
    assert.equal(dispAgain.status, 200);
    assert.equal(dispAgain.json.voucher.code, 'DEMO5H');

    // Status polling: claimed=false before scan, claimed=true after customer redeems, and release blocked (409)
    const stBefore = await cReq('/api/counter/status?code=DEMO5H', 'GET', null, counterCookie);
    assert.equal(stBefore.status, 200);
    assert.equal(stBefore.json.claimed, false);

    const custScan = await cReq('/api/portal/redeem', 'POST', { code: 'DEMO5H', clientMac: 'AA-BB-CC-11-22-09' });
    assert.equal(custScan.status, 200);

    const stAfter = await cReq('/api/counter/status?code=DEMO5H', 'GET', null, counterCookie);
    assert.equal(stAfter.status, 200);
    assert.equal(stAfter.json.claimed, true);
    const relUsed = await cReq('/api/counter/release', 'POST', { code: 'DEMO5H' }, counterCookie);
    assert.equal(relUsed.status, 409, 'Already-used voucher cannot be returned to stock');
  } finally {
    await new Promise((resolve) => counterSrv.server.close(resolve));
  }
  console.log('PASS 25-27: Standalone Counter QR Dispenser (PIN isolation, stock dispense, release, live scan status) verified');

  // 28. Security & Voucher-Sharing Alerts (different MAC tries owned voucher -> unread alert + log + ack)
  const alertDashBefore = await req('/api/admin/dashboard', 'GET', null, adminCookie);
  assert.equal(alertDashBefore.status, 200);
  assert.ok(alertDashBefore.json.unreadAlertCount >= 1, 'Expected unread voucher_share_attempt alert from PASS 3');
  const shareAlert = alertDashBefore.json.alerts.find(
    (a) => a.alert_type === 'voucher_share_attempt' && a.voucher_code === 'DEMO5H' && a.client_mac === macB
  );
  assert.ok(shareAlert, 'Expected voucher_share_attempt alert recording owner MAC and trying MAC');
  assert.equal(shareAlert.owner_mac, macA);
  assert.ok(
    alertDashBefore.json.pauseLogs.some((l) => l.action === 'share_blocked' && l.voucher_code === 'DEMO5H'),
    'Expected share_blocked entry in Activity Log'
  );
  const ackRes = await req('/api/admin/alerts/ack', 'POST', {}, adminCookie);
  assert.equal(ackRes.status, 200);
  assert.equal(ackRes.json.unreadAlertCount, 0);
  console.log('PASS 28: Voucher-sharing security alerts (detect, display owner vs trying MAC, dismiss) verified');

  // 29. Double-gift blocking & alerting (2nd gift redeem by same MAC + repeat claim after 15s)
  const dgSrv = createPortalServer({
    dbPath: path.join(tmpDir, 'double-gift.db'),
    omadaMode: 'demo',
    adminPath: '/admin',
    counterPath: '/counter',
    adminAllowIps: [],
    adminPassword: 'dg-password'
  });
  await new Promise((resolve) => dgSrv.server.listen(0, '127.0.0.1', resolve));
  try {
    const dgPort = dgSrv.server.address().port;
    const dgReq = async (route, method = 'GET', body = null, cookie = '') => {
      const headers = { Accept: 'application/json' };
      if (cookie) headers.Cookie = cookie;
      if (body !== null) headers['Content-Type'] = 'application/json';
      const r = await fetch(`http://127.0.0.1:${dgPort}${route}`, {
        method, headers, body: body !== null ? JSON.stringify(body) : undefined
      });
      return { status: r.status, headers: r.headers, json: await r.json() };
    };
    const dgLogin = await dgReq('/api/admin/login', 'POST', { password: 'dg-password' });
    const dgCookie = dgLogin.headers.get('set-cookie').split(';')[0];

    const gMac = 'AA-BB-CC-99-88-77';
    // Claim 1st free gift
    const firstClaim = await dgReq('/api/portal/gift/claim', 'POST', { clientMac: gMac });
    assert.equal(firstClaim.status, 200);
    // Generate another unreserved gift voucher and try to redeem it on the same MAC
    const genExtra = await dgReq('/api/admin/vouchers/generate', 'POST', {
      count: 1, durationMinutes: 60, pricePhp: 0, note: 'FREE GIFT EXTRA', isGift: true
    }, dgCookie);
    const extraCode = genExtra.json.vouchers[0].code;
    const secondRedeem = await dgReq('/api/portal/redeem', 'POST', { code: extraCode, clientMac: gMac });
    assert.equal(secondRedeem.status, 403, 'Device that already claimed 1 gift must be blocked from redeeming a 2nd gift');

    const dgDash = await dgReq('/api/admin/dashboard', 'GET', null, dgCookie);
    assert.ok(dgDash.json.unreadAlertCount >= 1, 'Expected unread double_gift_attempt alert');
    assert.ok(
      dgDash.json.alerts.some((a) => a.alert_type === 'double_gift_attempt' && a.voucher_code === extraCode && a.client_mac === gMac),
      'Expected double_gift_attempt alert in Admin dashboard'
    );
    assert.ok(
      dgDash.json.pauseLogs.some((l) => l.action === 'double_gift' && l.voucher_code === extraCode),
      'Expected double_gift entry in Activity Log'
    );
  } finally {
    await new Promise((resolve) => dgSrv.server.close(resolve));
  }
  console.log('PASS 29: Double-gift blocking and Admin alert flagging verified');

  // 30. Tiered Pause (minPausePricePhp = 10 -> ₱5 is continuous, ₱10+ or ₱10+ top-up unlocks Pause)
  const tpSrv = createPortalServer({
    dbPath: path.join(tmpDir, 'tiered-pause.db'),
    omadaMode: 'demo',
    adminPath: '/admin',
    counterPath: '/counter',
    adminAllowIps: [],
    adminPassword: 'tp-password'
  });
  await new Promise((resolve) => tpSrv.server.listen(0, '127.0.0.1', resolve));
  try {
    const tpPort = tpSrv.server.address().port;
    const tpReq = async (route, method = 'GET', body = null, cookie = '') => {
      const headers = { Accept: 'application/json' };
      if (cookie) headers.Cookie = cookie;
      if (body !== null) headers['Content-Type'] = 'application/json';
      const r = await fetch(`http://127.0.0.1:${tpPort}${route}`, {
        method, headers, body: body !== null ? JSON.stringify(body) : undefined
      });
      return { status: r.status, headers: r.headers, json: await r.json() };
    };
    const tpLogin = await tpReq('/api/admin/login', 'POST', { password: 'tp-password' });
    const tpCookie = tpLogin.headers.get('set-cookie').split(';')[0];

    const setMin = await tpReq('/api/admin/settings', 'POST', { minPausePricePhp: 10 }, tpCookie);
    assert.equal(setMin.status, 200);
    assert.equal(setMin.json.settings.minPausePricePhp, 10);

    // Phone 1 redeems ₱5 (DEMO5H) -> canPause=false and Pause returns 403
    const m5 = 'AA-BB-CC-55-00-01';
    const r5 = await tpReq('/api/portal/redeem', 'POST', { code: 'DEMO5H', clientMac: m5 });
    assert.equal(r5.status, 200);
    assert.equal(r5.json.session.canPause, false);
    const blockedPause = await tpReq('/api/portal/pause', 'POST', { clientMac: m5 });
    assert.equal(blockedPause.status, 403, '₱5 voucher must not be allowed to pause when minPausePricePhp=10');

    // Topping up that ₱5 session with a ₱10 voucher (DEMO10H) immediately unlocks Pause!
    const topup10 = await tpReq('/api/portal/topup', 'POST', { code: 'DEMO10H', clientMac: m5 });
    assert.equal(topup10.status, 200);
    assert.equal(topup10.json.session.canPause, true);
    const unlockedPause = await tpReq('/api/portal/pause', 'POST', { clientMac: m5 });
    assert.equal(unlockedPause.status, 200);

    // Phone 2 redeems ₱15 (DEMO15H) directly -> canPause=true immediately
    const m15 = 'AA-BB-CC-55-00-02';
    const r15 = await tpReq('/api/portal/redeem', 'POST', { code: 'DEMO15H', clientMac: m15 });
    assert.equal(r15.status, 200);
    assert.equal(r15.json.session.canPause, true);
    assert.equal((await tpReq('/api/portal/pause', 'POST', { clientMac: m15 })).status, 200);
  } finally {
    await new Promise((resolve) => tpSrv.server.close(resolve));
  }
  console.log('PASS 30: Tiered Pause (₱5 continuous, ₱10+ or ₱10+ top-up unlocks Pause) verified');

  // 31. Multi-AP + split 2.4G/5G Multi-SSID roaming & direct Chrome login fallback
  const mapSrv = createPortalServer({
    dbPath: path.join(tmpDir, 'multi-ap.db'),
    omadaMode: 'demo',
    omadaApMac: 'AA-BB-CC-DD-EE-01,AA-BB-CC-DD-EE-02',
    omadaSsid: 'Kendra Voucher WiFi,Kendra Voucher WiFi 5G',
    adminPath: '/admin',
    counterPath: '/counter',
    adminAllowIps: [],
    adminPassword: 'map-password'
  });
  await new Promise((resolve) => mapSrv.server.listen(0, '127.0.0.1', resolve));
  try {
    const triedPairs = [];
    mapSrv.omada.mode = 'live';
    mapSrv.omada.resolveSiteKey = async (s) => s || '660000000000000000000001';
    mapSrv.omada.authenticatedPost = async (_path, payload) => {
      triedPairs.push(`${payload.apMac}|${payload.ssidName}|${payload.radioId}`);
      // Simulate customer connected to 2nd AP (EAP225-Outdoor) on the split 5G SSID (radioId=1)
      if (payload.apMac === 'AA-BB-CC-DD-EE-02' && payload.ssidName === 'Kendra Voucher WiFi 5G' && payload.radioId === 1) {
        return { status: 200, json: { errorCode: 0, result: {} } };
      }
      return { status: 200, json: { errorCode: -41502, msg: 'Failed to authenticate.' } };
    };

    const enriched = mapSrv.engine.enrichOmadaContext({ clientMac: 'AA-BB-CC-77-00-01' });
    assert.deepEqual(enriched.apMacCandidates, ['AA-BB-CC-DD-EE-01', 'AA-BB-CC-DD-EE-02']);
    assert.deepEqual(enriched.ssidCandidates, ['Kendra Voucher WiFi', 'Kendra Voucher WiFi 5G']);

    const roamRes = await mapSrv.omada.authorizeClient(enriched, 3600);
    assert.equal(roamRes.ok, true);
    assert.equal(roamRes.apMac, 'AA-BB-CC-DD-EE-02');
    assert.equal(roamRes.ssidName, 'Kendra Voucher WiFi 5G');
    assert.equal(roamRes.radioId, 1);
    assert.ok(triedPairs.includes('AA-BB-CC-DD-EE-02|Kendra Voucher WiFi 5G|1'));
  } finally {
    await new Promise((resolve) => mapSrv.server.close(resolve));
  }
  console.log('PASS 31: Multi-AP & split 2.4G/5G Multi-SSID roaming fallback verified');

  // 32. First-Time 15-Minute Free Trial (strictly brand-new devices only; blocks existing devices & pausing)
  const trSrv = createPortalServer({
    dbPath: path.join(tmpDir, 'trial-suki.db'),
    omadaMode: 'demo',
    adminPath: '/admin',
    counterPath: '/counter',
    adminAllowIps: [],
    adminPassword: 'ts-password'
  });
  await new Promise((resolve) => trSrv.server.listen(0, '127.0.0.1', resolve));
  const trBase = `http://127.0.0.1:${trSrv.server.address().port}`;
  try {
    const tsReq = async (urlPath, method = 'GET', body = null, cookie = '') => {
      const headers = { Accept: 'application/json' };
      if (cookie) headers.Cookie = cookie;
      if (body) {
        headers['Content-Type'] = 'application/json';
        headers.Origin = trBase;
      }
      const r = await fetch(`${trBase}${urlPath}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, headers: r.headers, json: await r.json() };
    };
    const tsLogin = await tsReq('/api/admin/login', 'POST', { password: 'ts-password' });
    const tsCookie = tsLogin.headers.get('set-cookie').split(';')[0];

    // Existing device (redeemed a paid voucher earlier) MUST NOT be eligible for the 15-min trial
    const existingMac = 'AA-BB-CC-88-00-01';
    assert.equal((await tsReq('/api/portal/redeem', 'POST', { code: 'DEMO5H', clientMac: existingMac })).status, 200);
    // Even after revoking its voucher, pause_logs + vouchers history keeps it ineligible forever
    assert.equal((await tsReq('/api/admin/session/revoke', 'POST', { code: 'DEMO5H' }, tsCookie)).status, 200);
    const existingState = await tsReq(`/api/portal/state?clientMac=${existingMac}`);
    assert.equal(existingState.json.trial.eligible, false, 'Existing device must not see first-time trial');
    assert.equal(existingState.json.trial.showButton, false);
    const existingClaim = await tsReq('/api/portal/trial/claim', 'POST', { clientMac: existingMac });
    assert.equal(existingClaim.status, 403, 'Existing device must be rejected from claiming trial');

    // Brand-new device IS eligible and gets 15 minutes immediately (continuous / non-pausable, 0 Suki stamps)
    const brandNewMac = 'AA-BB-CC-88-00-02';
    const newState = await tsReq(`/api/portal/state?clientMac=${brandNewMac}`);
    assert.equal(newState.json.trial.eligible, true);
    assert.equal(newState.json.trial.showButton, true);
    assert.equal(newState.json.trial.minutes, 15);

    const claimTrial = await tsReq('/api/portal/trial/claim', 'POST', { clientMac: brandNewMac });
    assert.equal(claimTrial.status, 200);
    assert.equal(claimTrial.json.action, 'trial');
    assert.equal(claimTrial.json.session.durationSeconds, 15 * 60);
    assert.equal(claimTrial.json.session.canPause, false, 'Free trial must not be pausable');
    assert.equal(claimTrial.json.suki.stamps, 0, 'Free trial must not award a Suki stamp');
    assert.equal((await tsReq('/api/portal/pause', 'POST', { clientMac: brandNewMac })).status, 403);

    // After trial expires/revoked, same device cannot claim a 2nd trial
    assert.equal((await tsReq('/api/admin/session/revoke', 'POST', { code: claimTrial.json.code }, tsCookie)).status, 200);
    const secondTrial = await tsReq('/api/portal/trial/claim', 'POST', { clientMac: brandNewMac });
    assert.equal(secondTrial.status, 403, 'Device must never get a second trial');

    // 33. Suki Stamp Card Loyalty Rewards (stamps, anti-duplicate, extend active session, fresh activation, carryover)
    const setSuki = await tsReq('/api/admin/settings', 'POST', {
      sukiEnabled: true,
      sukiTargetStamps: 3,
      sukiRewardMinutes: 60,
      sukiMinPricePhp: 5
    }, tsCookie);
    assert.equal(setSuki.status, 200);
    assert.equal(setSuki.json.settings.sukiTargetStamps, 3);
    assert.equal(setSuki.json.settings.sukiRewardMinutes, 60);

    // Generate 5 paid ₱5 vouchers and 1 free ₱0 test voucher
    const genPaid = await tsReq('/api/admin/vouchers/generate', 'POST', {
      count: 5, durationMinutes: 60, pricePhp: 5, note: 'Suki test paid'
    }, tsCookie);
    const paidCodes = genPaid.json.vouchers.map((v) => v.code);
    const genFree = await tsReq('/api/admin/vouchers/generate', 'POST', {
      count: 1, durationMinutes: 30, pricePhp: 0, note: 'Free test'
    }, tsCookie);
    const freeCode = genFree.json.vouchers[0].code;

    const sukiMac = 'AA-BB-CC-88-00-03';
    // Free ₱0 voucher gives 0 stamps
    const rFree = await tsReq('/api/portal/redeem', 'POST', { code: freeCode, clientMac: sukiMac });
    assert.equal(rFree.status, 200);
    assert.equal(rFree.json.suki.stamps, 0);
    assert.equal((await tsReq('/api/admin/session/revoke', 'POST', { code: freeCode }, tsCookie)).status, 200);

    // Paid #1 -> 1/3 stamps
    const r1 = await tsReq('/api/portal/redeem', 'POST', { code: paidCodes[0], clientMac: sukiMac });
    assert.equal(r1.status, 200);
    assert.equal(r1.json.suki.stamps, 1);

    // Unbind & re-redeem Paid #1 -> MUST stay 1/3 (cannot farm 2 stamps from 1 voucher!)
    assert.equal((await tsReq('/api/admin/session/unbind', 'POST', { code: paidCodes[0] }, tsCookie)).status, 200);
    const r1Again = await tsReq('/api/portal/redeem', 'POST', { code: paidCodes[0], clientMac: sukiMac });
    assert.equal(r1Again.status, 200);
    assert.equal(r1Again.json.suki.stamps, 1, 'Re-redeeming unbound voucher must NOT award duplicate stamp');

    // Trying to claim before 3 stamps fails (400)
    assert.equal((await tsReq('/api/portal/suki/claim', 'POST', { clientMac: sukiMac })).status, 400);

    // Paid #2, #3, #4 via top-up -> 4/3 stamps (1 surplus carryover!)
    assert.equal((await tsReq('/api/portal/topup', 'POST', { code: paidCodes[1], clientMac: sukiMac })).json.suki.stamps, 2);
    const r3 = await tsReq('/api/portal/topup', 'POST', { code: paidCodes[2], clientMac: sukiMac });
    assert.equal(r3.json.suki.stamps, 3);
    assert.equal(r3.json.suki.canClaim, true);
    const r4 = await tsReq('/api/portal/topup', 'POST', { code: paidCodes[3], clientMac: sukiMac });
    assert.equal(r4.json.suki.stamps, 4);

    // Claim Suki Reward while ACTIVE -> extends live session by +60m and keeps 1 surplus stamp (4 - 3 = 1)!
    const beforeRem = r4.json.session.remainingSeconds;
    const claimActive = await tsReq('/api/portal/suki/claim', 'POST', { clientMac: sukiMac });
    assert.equal(claimActive.status, 200);
    assert.equal(claimActive.json.mode, 'extended');
    assert.ok(claimActive.json.session.remainingSeconds >= beforeRem + 3590);
    assert.equal(claimActive.json.suki.stamps, 1, 'Surplus stamp should carry over to next Suki card');
    assert.equal(claimActive.json.suki.rewardsEarned, 1);

    // End active session, add 2 more stamps (1 + 2 = 3), then claim Suki Reward from LOGIN screen (no active session)
    assert.equal((await tsReq('/api/admin/session/revoke', 'POST', { code: paidCodes[0] }, tsCookie)).status, 200);
    assert.equal((await tsReq('/api/portal/redeem', 'POST', { code: paidCodes[4], clientMac: sukiMac })).json.suki.stamps, 2);
    assert.equal((await tsReq('/api/portal/topup', 'POST', { code: 'DEMO10H', clientMac: sukiMac })).json.suki.stamps, 3);
    assert.equal((await tsReq('/api/admin/session/revoke', 'POST', { code: paidCodes[4] }, tsCookie)).status, 200);

    const claimFresh = await tsReq('/api/portal/suki/claim', 'POST', { clientMac: sukiMac });
    assert.equal(claimFresh.status, 200);
    assert.equal(claimFresh.json.mode, 'activated');
    assert.equal(claimFresh.json.session.durationSeconds, 60 * 60);
    assert.equal(claimFresh.json.suki.stamps, 0);
    assert.equal(claimFresh.json.suki.rewardsEarned, 2);

    // Admin dashboard reports trialClaimsCount & sukiRewardsCount accurately
    const dash = await tsReq('/api/admin/dashboard', 'GET', null, tsCookie);
    assert.equal(dash.json.stats.trialClaimsCount, 1);
    assert.equal(dash.json.stats.sukiRewardsCount, 2);

    // 34. Customer Messages & Feedback Inbox (offline submit, per-MAC privacy, Admin 2-way reply, rate limit, delete)
    const msgMacA = 'AA-BB-CC-99-00-01';
    const msgMacB = 'AA-BB-CC-99-00-02';

    const send1 = await tsReq('/api/portal/feedback', 'POST', {
      clientMac: msgMacA,
      senderName: 'Juan',
      category: 'buy',
      rating: 5,
      message: 'Pa-buy po ng 10php voucher, nasa outdoor po ako.'
    });
    assert.equal(send1.status, 200);
    assert.equal(send1.json.messages.length, 1);
    const msgId = send1.json.id;

    // Different device B must NOT see device A's private messages
    const threadB = await tsReq(`/api/portal/feedback?clientMac=${msgMacB}`);
    assert.equal(threadB.status, 200);
    assert.equal(threadB.json.messages.length, 0, 'Other device must never see another customer messages');

    // Admin sees 1 unread message and sends a reply
    const dashBeforeReply = await tsReq('/api/admin/dashboard', 'GET', null, tsCookie);
    assert.equal(dashBeforeReply.json.unreadMessageCount, 1);
    assert.equal(dashBeforeReply.json.messages[0].sender_name, 'Juan');

    const rep = await tsReq('/api/admin/feedback/reply', 'POST', {
      id: msgId,
      reply: 'Sige po! Eto code mo: TEST1234'
    }, tsCookie);
    assert.equal(rep.status, 200);
    assert.equal(rep.json.unreadMessageCount, 0);

    // Device A sees latestReplyAt in /api/portal/state and reads Admin's reply in /api/portal/feedback
    const stateA = await tsReq(`/api/portal/state?clientMac=${msgMacA}`);
    assert.ok(stateA.json.inbox.latestReplyAt > 0);
    const threadA = await tsReq(`/api/portal/feedback?clientMac=${msgMacA}`);
    assert.equal(threadA.json.messages[0].adminReply, 'Sige po! Eto code mo: TEST1234');

    // Spam rate limit: 2nd and 3rd succeed, 4th within 10 mins is blocked with 429
    assert.equal((await tsReq('/api/portal/feedback', 'POST', { clientMac: msgMacA, message: 'Message 2' })).status, 200);
    assert.equal((await tsReq('/api/portal/feedback', 'POST', { clientMac: msgMacA, message: 'Message 3' })).status, 200);
    assert.equal((await tsReq('/api/portal/feedback', 'POST', { clientMac: msgMacA, message: 'Spam 4' })).status, 429);

    // Admin delete message works cleanly
    const del = await tsReq('/api/admin/feedback/delete', 'POST', { id: msgId }, tsCookie);
    assert.equal(del.status, 200);
  } finally {
    await new Promise((resolve) => trSrv.server.close(resolve));
  }
  console.log('PASS 32, 33 & 34: First-Time Trial, Suki Stamp Card & 2-Way Customer Messages Inbox verified');

  // 9. Admin brute-force lockout after 5 wrong passwords (run last since it locks this IP)
  for (let i = 0; i < 5; i++) {
    const bad = await req('/api/admin/login', 'POST', { password: `wrong-${i}` });
    assert.equal(bad.status, 401);
  }
  const locked = await req('/api/admin/login', 'POST', { password: 'test-secret-password' });
  assert.equal(locked.status, 429, 'Admin login should lock out after 5 failed attempts');
  console.log('PASS 9: Admin brute-force login lockout verified');

  console.log('\nALL 34 SECURITY, MULTI-AP, TRIAL, SUKI LOYALTY, INBOX & COUNTER QR TESTS PASSED SUCCESSFULLY!');
} finally {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
