import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { URL } from 'node:url';
import zlib from 'node:zlib';
import { BackupManager } from './src/backup.js';
import { config, normalizeAdminPath, normalizeCounterPath, PORTAL_ASSETS_ROOT, ROOT_DIR } from './src/config.js';
import { getSettings, initDatabase, sanitizePlans, updateSetting } from './src/db.js';
import { getPrimaryLanIpv4, startMdnsResponder } from './src/mdnsResponder.js';
import { OmadaClient } from './src/omadaClient.js';
import { normalizeMac, PauseEngine } from './src/pauseEngine.js';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

const ALLOWED_THEME_ASSETS = new Map([
  ['/assets/christmas-newyear/holiday-emblem.png', path.join(PORTAL_ASSETS_ROOT, 'christmas-newyear', 'holiday-emblem.png')],
  ['/assets/christmas-newyear/img/holiday-village.jpg', path.join(PORTAL_ASSETS_ROOT, 'christmas-newyear', 'img', 'holiday-village.jpg')],
  ['/assets/normal/wifi-emblem.png', path.join(PORTAL_ASSETS_ROOT, 'normal', 'wifi-emblem.png')],
  ['/assets/normal/img/everyday-backdrop.jpg', path.join(PORTAL_ASSETS_ROOT, 'normal', 'img', 'everyday-backdrop.jpg')]
]);

function readJsonBody(req, maxBytes = 64 * 1024, { requireJsonContentType = true } = {}) {
  if (requireJsonContentType) {
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (!ct.includes('application/json')) {
      return Promise.reject(Object.assign(new Error('Content-Type must be application/json.'), { statusCode: 415 }));
    }
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'"
};

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders
  });
  res.end(body);
}

const COMPRESSIBLE_EXTS = new Set(['.html', '.css', '.js', '.json']);
const STATIC_CACHE = new Map();

function getCachedFile(filePath) {
  let stat;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
  } catch {
    return null;
  }
  const mtimeMs = Math.floor(stat.mtimeMs);
  const cached = STATIC_CACHE.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === stat.size) {
    return cached;
  }
  const raw = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const gzipped = COMPRESSIBLE_EXTS.has(ext) && raw.length > 512 ? zlib.gzipSync(raw, { level: 6 }) : null;
  const etag = `W/"${stat.size.toString(16)}-${mtimeMs.toString(16)}"`;
  const entry = {
    mtimeMs,
    size: stat.size,
    contentType: MIME_TYPES[ext] || 'application/octet-stream',
    raw,
    gzipped,
    etag
  };
  STATIC_CACHE.set(filePath, entry);
  return entry;
}

function sendFile(req, res, filePath, cacheControl = 'no-cache') {
  const entry = getCachedFile(filePath);
  if (!entry) {
    res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const inm = req.headers['if-none-match'];
  if (inm && inm === entry.etag) {
    res.writeHead(304, {
      ...SECURITY_HEADERS,
      ETag: entry.etag,
      'Cache-Control': cacheControl
    });
    res.end();
    return;
  }

  const acceptEnc = String(req.headers['accept-encoding'] || '');
  const useGzip = Boolean(entry.gzipped && /\bgzip\b/i.test(acceptEnc));
  const payload = useGzip ? entry.gzipped : entry.raw;
  const headers = {
    ...SECURITY_HEADERS,
    'Content-Type': entry.contentType,
    'Cache-Control': cacheControl,
    ETag: entry.etag,
    Vary: 'Accept-Encoding',
    'Content-Length': payload.length
  };
  if (useGzip) headers['Content-Encoding'] = 'gzip';
  res.writeHead(200, headers);
  res.end(payload);
}

class RateLimiter {
  constructor() {
    this.buckets = new Map();
  }

  check(key, limit, windowMs, consume = true) {
    const now = Date.now();
    let arr = this.buckets.get(key) || [];
    arr = arr.filter((t) => now - t < windowMs);
    if (arr.length >= limit) {
      this.buckets.set(key, arr);
      const retrySec = Math.ceil((windowMs - (now - arr[0])) / 1000);
      return { allowed: false, retrySec };
    }
    if (consume) {
      arr.push(now);
      this.buckets.set(key, arr);
    }
    return { allowed: true, retrySec: 0 };
  }

  record(key) {
    const arr = this.buckets.get(key) || [];
    arr.push(Date.now());
    this.buckets.set(key, arr);
  }

  prune() {
    const now = Date.now();
    for (const [key, arr] of this.buckets.entries()) {
      const kept = arr.filter((t) => now - t < 15 * 60 * 1000);
      if (kept.length) this.buckets.set(key, kept);
      else this.buckets.delete(key);
    }
  }
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function safeCompare(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function createPortalServer(overrides = {}) {
  const cfg = { ...config, ...overrides };
  cfg.adminPath = normalizeAdminPath(cfg.adminPath);
  cfg.counterPath = normalizeCounterPath(cfg.counterPath);
  if (cfg.counterPath === cfg.adminPath) {
    cfg.counterPath = cfg.adminPath === '/counter' ? '/cashier' : '/counter';
  }
  const effectiveCounterPin = cfg.counterPin || cfg.adminPassword;
  const omada = new OmadaClient(cfg);
  const db = initDatabase(cfg.dbPath, cfg.defaultTheme, { seedDemo: omada.isDemo() });
  const engine = new PauseEngine(db, omada, cfg);
  const backups = new BackupManager(db, cfg.dbPath, 7);

  // Create today's automatic daily backup on startup (non-fatal)
  try {
    backups.runBackup({ force: false });
  } catch (err) {
    console.warn(`Initial daily backup skipped: ${err.message}`);
  }

  const sessionSecret = crypto.randomBytes(32);
  const counterSecret = crypto.randomBytes(32);
  const publicDir = path.join(ROOT_DIR, 'public');
  const rateLimiter = new RateLimiter();

  const isSameOriginRequest = (req) => {
    const reqHost = String(req.headers.host || '').toLowerCase();
    const origin = req.headers.origin;
    if (origin) {
      try {
        return new URL(origin).host.toLowerCase() === reqHost;
      } catch {
        return false;
      }
    }
    const referer = req.headers.referer;
    if (referer) {
      try {
        return new URL(referer).host.toLowerCase() === reqHost;
      } catch {
        return false;
      }
    }
    return true;
  };

  const adminAllowSet = new Set(
    (Array.isArray(cfg.adminAllowIps) ? cfg.adminAllowIps : [])
      .map((ip) => String(ip).replace(/^::ffff:/, '').trim())
      .filter(Boolean)
  );
  const isAdminIpAllowed = (ip) => {
    if (adminAllowSet.size === 0) return true;
    const clean = String(ip || '').replace(/^::ffff:/, '').trim();
    return adminAllowSet.has(clean);
  };

  const signAdminCookie = (expMs) => {
    const sig = crypto.createHmac('sha256', sessionSecret).update(String(expMs)).digest('hex');
    return `${expMs}.${sig}`;
  };

  const isAdminAuthenticated = (req) => {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies.kendra_admin;
    if (!token || !token.includes('.')) return false;
    const [expStr, sig] = token.split('.');
    const expMs = Number(expStr);
    if (!expMs || Date.now() > expMs) return false;
    const expected = crypto.createHmac('sha256', sessionSecret).update(expStr).digest('hex');
    return safeCompare(sig, expected);
  };

  const signCounterCookie = (expMs) => {
    const sig = crypto.createHmac('sha256', counterSecret).update(String(expMs)).digest('hex');
    return `${expMs}.${sig}`;
  };

  const isCounterAuthenticated = (req) => {
    if (isAdminAuthenticated(req)) return true;
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies.kendra_counter;
    if (!token || !token.includes('.')) return false;
    const [expStr, sig] = token.split('.');
    const expMs = Number(expStr);
    if (!expMs || Date.now() > expMs) return false;
    const expected = crypto.createHmac('sha256', counterSecret).update(expStr).digest('hex');
    return safeCompare(sig, expected);
  };

  // Sweep expired sessions & rate-limit buckets periodically every 30s
  const sweepTimer = setInterval(() => {
    try {
      engine.expireStaleSessions();
      rateLimiter.prune();
    } catch {
      // Keep running even if a sweep hiccups
    }
  }, 30000);
  sweepTimer.unref();

  // Check hourly to ensure a fresh daily SQLite backup exists
  const backupTimer = setInterval(() => {
    try {
      backups.runBackup({ force: false });
    } catch {
      // Keep running even if backup fails
    }
  }, 60 * 60 * 1000);
  backupTimer.unref();

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;
      const method = req.method || 'GET';

      const getClientIp = () => {
        const raw = req.socket?.remoteAddress || '';
        return String(raw).replace(/^::ffff:/, '').trim();
      };

      // Static theme images shared from existing optimized folders
      if (method === 'GET' && ALLOWED_THEME_ASSETS.has(pathname)) {
        sendFile(req, res, ALLOWED_THEME_ASSETS.get(pathname), 'public, max-age=86400');
        return;
      }

      // Public frontend files
      if (method === 'GET' && pathname === '/manifest.json') {
        sendFile(req, res, path.join(publicDir, 'manifest.json'), 'public, max-age=3600');
        return;
      }
      if (method === 'GET' && (pathname === '/' || pathname === '/portal' || pathname === '/status')) {
        // Capture Omada captive-portal redirect parameters asynchronously (never block HTML paint!)
        const qMac = url.searchParams.get('clientMac') || url.searchParams.get('cid') || '';
        const qAp = url.searchParams.get('apMac') || url.searchParams.get('ap') || '';
        const qGw = url.searchParams.get('gatewayMac') || '';
        const qSsid = url.searchParams.get('ssidName') || url.searchParams.get('ssid') || '';
        const qRadio = url.searchParams.get('radioId') ?? url.searchParams.get('rid') ?? '';
        const qVid = url.searchParams.get('vid') ?? '';
        const qSite = url.searchParams.get('site') || '';
        if (qMac && (qAp || qGw || qSite)) {
          const clientIp = getClientIp();
          (async () => {
            try {
              let targetMac = normalizeMac(qMac);
              if (!omada.isDemo()) {
                const arpMac = await engine.lookupMacFromArp(clientIp);
                if (arpMac && arpMac !== targetMac) targetMac = '';
              }
              if (targetMac) {
                engine.rememberRedirectContext(targetMac, {
                  apMac: qAp,
                  gatewayMac: qGw,
                  ssidName: qSsid,
                  radioId: qRadio,
                  vid: qVid,
                  site: qSite
                });
              }
            } catch {}
          })();
        }
        sendFile(req, res, path.join(publicDir, 'portal.html'), 'no-cache');
        return;
      }
      if (method === 'GET' && (pathname === cfg.adminPath || pathname === `${cfg.adminPath}/`)) {
        if (!isAdminIpAllowed(getClientIp())) {
          res.writeHead(403, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Admin dashboard is restricted to authorized management IPs.');
          return;
        }
        sendFile(req, res, path.join(publicDir, 'admin.html'), 'no-cache');
        return;
      }
      if (method === 'GET' && (pathname === cfg.counterPath || pathname === `${cfg.counterPath}/`)) {
        sendFile(req, res, path.join(publicDir, 'counter.html'), 'no-cache');
        return;
      }
      if (method === 'GET' && pathname.startsWith('/public/')) {
        const rel = pathname.slice('/public/'.length);
        const resolved = path.resolve(publicDir, rel);
        if (!resolved.startsWith(publicDir + path.sep)) {
          sendJson(res, 403, { ok: false, error: 'Forbidden' });
          return;
        }
        const baseName = path.basename(resolved).toLowerCase();
        if (baseName === 'admin.html' || baseName === 'portal.html' || baseName === 'counter.html') {
          res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        sendFile(req, res, resolved, 'no-cache');
        return;
      }

      const DEMO_MACS = new Set(['AA-BB-CC-11-22-01', 'AA-BB-CC-11-22-02', 'AA-BB-CC-11-22-03']);

      // In LIVE mode, prefer network-verified hardware MAC (ARP / Omada) over untrusted browser params
      // so a client cannot spoof another user's MAC to pause them or drain the 1-MAC gift pool.
      const resolveClientMac = async (explicitMac) => {
        const ip = getClientIp();
        let clean = normalizeMac(explicitMac || '');
        if (!omada.isDemo() && DEMO_MACS.has(clean)) {
          clean = '';
        }

        if (omada.isDemo()) {
          return clean;
        }

        // 1. Hardware-verified MAC from LAN ARP table (authoritative on same-subnet Wi-Fi)
        const fromArp = await engine.lookupMacFromArp(ip);
        if (fromArp) return fromArp;

        // 2. Controller-verified MAC from Omada active client list
        const fromOmada = normalizeMac(await omada.findMacByIp(ip));
        if (fromOmada) {
          engine.touchClientIp(fromOmada, ip);
          return fromOmada;
        }

        // 3. Fallback for routed/Layer-3 topologies (disabled when STRICT_HARDWARE_MAC=true)
        if (!cfg.strictHardwareMac && clean) {
          engine.touchClientIp(clean, ip);
          return clean;
        }
        return engine.findMacByClientIp(ip);
      };

      // === CUSTOMER PORTAL API ===
      if (pathname.startsWith('/api/portal/') && method !== 'GET') {
        if (!isSameOriginRequest(req)) {
          sendJson(res, 403, { ok: false, error: 'Cross-origin request blocked.' });
          return;
        }
      }

      if (method === 'GET' && pathname === '/api/portal/state') {
        const stateRl = rateLimiter.check(`state:${getClientIp()}`, 60, 60 * 1000);
        if (!stateRl.allowed) {
          sendJson(res, 429, { ok: false, error: `Too many refresh requests. Please wait ${stateRl.retrySec}s.` });
          return;
        }
        const settings = getSettings(db);
        const clientMac = await resolveClientMac(url.searchParams.get('clientMac') || url.searchParams.get('cid') || '');
        const previewTheme = url.searchParams.get('theme');
        const effectiveTheme =
          previewTheme === 'christmas-newyear' || previewTheme === 'normal'
            ? previewTheme
            : settings.activeTheme;

        const session = clientMac ? engine.getClientSession(clientMac) : null;
        if (!omada.isDemo()) {
          console.log(`[portal/state] ip=${getClientIp()} mac=${clientMac || 'none'} session=${session ? `${session.code}(${session.status})` : 'none'}`);
        }
        const gift = engine.getGiftStatus(clientMac);
        const trial = engine.getTrialStatus(clientMac, getClientIp(), !omada.isDemo());
        const suki = engine.getSukiStatus(clientMac);
        const inbox = engine.getClientInboxSummary(clientMac, getClientIp());

        sendJson(res, 200, {
          ok: true,
          theme: effectiveTheme,
          activeTheme: settings.activeTheme,
          maxPausesPerVoucher: settings.maxPausesPerVoucher,
          minPausePricePhp: settings.minPausePricePhp,
          plans: settings.plans,
          banner: {
            enabled: settings.bannerEnabled && Boolean(settings.bannerText.trim()),
            text: settings.bannerText,
            tone: settings.bannerTone
          },
          omadaMode: omada.mode,
          clientMac: clientMac || null,
          session,
          trial: {
            ...trial,
            showButton: trial.eligible && !session
          },
          suki,
          inbox,
          gift: {
            ...gift,
            // Only show floating gift on the Christmas × New Year theme
            showFloating: effectiveTheme === 'christmas-newyear' && gift.enabled && !session
          },
          demoHints: omada.isDemo() ? ['DEMO5H', 'DEMO10H', 'TEST2M'] : undefined
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/portal/redeem') {
        const ip = getClientIp();
        const failKey = `redeem_fail:${ip}`;
        const failRl = rateLimiter.check(failKey, 5, 5 * 60 * 1000, false);
        if (!failRl.allowed) {
          sendJson(res, 429, { ok: false, error: `Too many wrong voucher codes. Please try again in ${Math.ceil(failRl.retrySec / 60)} min.` });
          return;
        }
        const rl = rateLimiter.check(`redeem:${ip}`, 12, 60 * 1000);
        if (!rl.allowed) {
          sendJson(res, 429, { ok: false, error: `Too many voucher attempts. Please wait ${rl.retrySec}s.` });
          return;
        }
        const body = await readJsonBody(req);
        try {
          const result = await engine.redeemVoucher(body.code, {
            clientMac: await resolveClientMac(body.clientMac || body.cid),
            clientIp: ip,
            apMac: body.apMac || body.ap,
            gatewayMac: body.gatewayMac,
            ssidName: body.ssidName || body.ssid,
            radioId: body.radioId,
            vid: body.vid,
            site: body.site
          });
          sendJson(res, 200, {
            ok: true,
            ...result,
            redirectUrl: body.originUrl || body.redirectUrl || null
          });
        } catch (err) {
          if (err.statusCode === 404) {
            rateLimiter.record(failKey);
            const afterFail = rateLimiter.check(failKey, 5, 5 * 60 * 1000, false);
            if (!afterFail.allowed) {
              engine.recordAlert({
                alertType: 'code_guess_lockout',
                voucherCode: String(body.code || '').trim().slice(0, 24),
                clientIp: ip,
                message: `IP ${ip} hit 5 wrong voucher guesses and was locked out for 5 minutes.`
              });
            }
          }
          throw err;
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/portal/topup') {
        const ip = getClientIp();
        const failKey = `redeem_fail:${ip}`;
        const failRl = rateLimiter.check(failKey, 5, 5 * 60 * 1000, false);
        if (!failRl.allowed) {
          sendJson(res, 429, { ok: false, error: `Too many wrong voucher codes. Please try again in ${Math.ceil(failRl.retrySec / 60)} min.` });
          return;
        }
        const rl = rateLimiter.check(`redeem:${ip}`, 12, 60 * 1000);
        if (!rl.allowed) {
          sendJson(res, 429, { ok: false, error: `Too many voucher attempts. Please wait ${rl.retrySec}s.` });
          return;
        }
        const body = await readJsonBody(req);
        try {
          const result = await engine.topUpVoucher(body.code, {
            clientMac: await resolveClientMac(body.clientMac || body.cid),
            clientIp: ip,
            apMac: body.apMac || body.ap,
            gatewayMac: body.gatewayMac,
            ssidName: body.ssidName || body.ssid,
            radioId: body.radioId,
            vid: body.vid,
            site: body.site
          });
          sendJson(res, 200, { ok: true, ...result });
        } catch (err) {
          if (err.statusCode === 404) {
            rateLimiter.record(failKey);
            const afterFail = rateLimiter.check(failKey, 5, 5 * 60 * 1000, false);
            if (!afterFail.allowed) {
              engine.recordAlert({
                alertType: 'code_guess_lockout',
                voucherCode: String(body.code || '').trim().slice(0, 24),
                clientIp: ip,
                message: `IP ${ip} hit 5 wrong voucher guesses and was locked out for 5 minutes.`
              });
            }
          }
          throw err;
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/portal/pause') {
        const rl = rateLimiter.check(`pause:${getClientIp()}`, 10, 60 * 1000);
        if (!rl.allowed) {
          sendJson(res, 429, { ok: false, error: `Please wait ${rl.retrySec}s before pausing again.` });
          return;
        }
        const body = await readJsonBody(req);
        const result = await engine.pauseSession({
          clientMac: await resolveClientMac(body.clientMac || body.cid),
          clientIp: getClientIp(),
          apMac: body.apMac || body.ap,
          gatewayMac: body.gatewayMac,
          ssidName: body.ssidName || body.ssid,
          radioId: body.radioId,
          vid: body.vid,
          site: body.site
        });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (method === 'POST' && pathname === '/api/portal/resume') {
        const rl = rateLimiter.check(`resume:${getClientIp()}`, 10, 60 * 1000);
        if (!rl.allowed) {
          sendJson(res, 429, { ok: false, error: `Please wait ${rl.retrySec}s before resuming again.` });
          return;
        }
        const body = await readJsonBody(req);
        const result = await engine.resumeSession({
          clientMac: await resolveClientMac(body.clientMac || body.cid),
          clientIp: getClientIp(),
          apMac: body.apMac || body.ap,
          gatewayMac: body.gatewayMac,
          ssidName: body.ssidName || body.ssid,
          radioId: body.radioId,
          vid: body.vid,
          site: body.site
        });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (method === 'POST' && pathname === '/api/portal/gift/claim') {
        const ip = getClientIp();
        const rl = rateLimiter.check(`gift:${ip}`, 5, 60 * 1000);
        if (!rl.allowed) {
          sendJson(res, 429, { ok: false, error: 'Too many gift requests. Please wait a moment.' });
          return;
        }
        const body = await readJsonBody(req);
        const claim = engine.claimGift(
          await resolveClientMac(body.clientMac || body.cid),
          ip,
          !omada.isDemo()
        );
        sendJson(res, 200, { ok: true, ...claim });
        return;
      }

      if (method === 'POST' && pathname === '/api/portal/trial/claim') {
        const ip = getClientIp();
        const rl = rateLimiter.check(`trial:${ip}`, 5, 60 * 1000);
        if (!rl.allowed) {
          sendJson(res, 429, { ok: false, error: 'Too many trial requests. Please wait a moment.' });
          return;
        }
        const body = await readJsonBody(req);
        const result = await engine.claimFirstTimeTrial(
          {
            clientMac: await resolveClientMac(body.clientMac || body.cid),
            clientIp: ip,
            apMac: body.apMac || body.ap,
            gatewayMac: body.gatewayMac,
            ssidName: body.ssidName || body.ssid,
            radioId: body.radioId,
            vid: body.vid,
            site: body.site
          },
          !omada.isDemo()
        );
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (method === 'POST' && pathname === '/api/portal/suki/claim') {
        const ip = getClientIp();
        const rl = rateLimiter.check(`suki:${ip}`, 8, 60 * 1000);
        if (!rl.allowed) {
          sendJson(res, 429, { ok: false, error: 'Too many reward requests. Please wait a moment.' });
          return;
        }
        const body = await readJsonBody(req);
        const result = await engine.claimSukiReward({
          clientMac: await resolveClientMac(body.clientMac || body.cid),
          clientIp: ip,
          apMac: body.apMac || body.ap,
          gatewayMac: body.gatewayMac,
          ssidName: body.ssidName || body.ssid,
          radioId: body.radioId,
          vid: body.vid,
          site: body.site
        });
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (method === 'GET' && pathname === '/api/portal/feedback') {
        const ip = getClientIp();
        const rl = rateLimiter.check(`feedback_get:${ip}`, 30, 60 * 1000);
        if (!rl.allowed) {
          sendJson(res, 429, { ok: false, error: 'Please wait a moment before refreshing messages.' });
          return;
        }
        const clientMac = await resolveClientMac(url.searchParams.get('clientMac') || url.searchParams.get('cid') || '');
        const thread = engine.getClientMessages(clientMac, ip);
        sendJson(res, 200, { ok: true, ...thread });
        return;
      }

      if (method === 'POST' && pathname === '/api/portal/feedback') {
        const ip = getClientIp();
        const body = await readJsonBody(req);
        const clientMac = await resolveClientMac(body.clientMac || body.cid);
        const rlKey = `feedback:${clientMac || ip}`;
        const rl = rateLimiter.check(rlKey, 3, 10 * 60 * 1000);
        if (!rl.allowed) {
          sendJson(res, 429, {
            ok: false,
            error: `You can send up to 3 messages every 10 minutes. Please wait ${Math.ceil(rl.retrySec / 60)} min.`
          });
          return;
        }
        const result = engine.submitCustomerMessage({
          clientMac,
          clientIp: ip,
          senderName: body.senderName,
          category: body.category,
          rating: body.rating,
          message: body.message
        });
        sendJson(res, 200, result);
        return;
      }

      // === STANDALONE COUNTER QR DISPENSER API ===
      if (pathname.startsWith('/api/counter/')) {
        if (method !== 'GET' && !isSameOriginRequest(req)) {
          sendJson(res, 403, { ok: false, error: 'Cross-origin request blocked.' });
          return;
        }

        if (method === 'POST' && pathname === '/api/counter/login') {
          const loginKey = `counter_login:${getClientIp()}`;
          const rl = rateLimiter.check(loginKey, 5, 15 * 60 * 1000, false);
          if (!rl.allowed) {
            sendJson(res, 429, { ok: false, error: `Too many wrong PIN attempts. Try again in ${Math.ceil(rl.retrySec / 60)} min.` });
            return;
          }
          const body = await readJsonBody(req);
          const candidate = String(body.pin || body.password || '');
          const validPin = safeCompare(candidate, effectiveCounterPin) || safeCompare(candidate, cfg.adminPassword);
          if (!validPin) {
            rateLimiter.record(loginKey);
            sendJson(res, 401, { ok: false, error: 'Incorrect Counter PIN.' });
            return;
          }
          const expMs = Date.now() + 24 * 3600 * 1000;
          const cookieVal = signCounterCookie(expMs);
          sendJson(
            res,
            200,
            { ok: true },
            { 'Set-Cookie': `kendra_counter=${encodeURIComponent(cookieVal)}; HttpOnly; Path=/; SameSite=Strict; Max-Age=86400` }
          );
          return;
        }

        if (method === 'POST' && pathname === '/api/counter/logout') {
          sendJson(
            res,
            200,
            { ok: true },
            { 'Set-Cookie': 'kendra_counter=; HttpOnly; Path=/; SameSite=Strict; Max-Age=0' }
          );
          return;
        }

        if (!isCounterAuthenticated(req)) {
          sendJson(res, 401, { ok: false, error: 'Counter PIN required.' });
          return;
        }

        if (method === 'GET' && pathname === '/api/counter/overview') {
          const settings = getSettings(db);
          const overview = engine.counterGetOverview(settings.plans);
          const lanIp = getPrimaryLanIpv4();
          const portPart = cfg.port === 80 ? '' : `:${cfg.port}`;
          sendJson(res, 200, {
            ok: true,
            portalUrl: `http://${lanIp}${portPart}/`,
            hasCustomPin: Boolean(cfg.counterPin),
            isAdmin: isAdminAuthenticated(req),
            ...overview
          });
          return;
        }

        if (method === 'POST' && pathname === '/api/counter/dispense') {
          const body = await readJsonBody(req);
          const voucher = engine.counterDispenseVoucher(body);
          const lanIp = getPrimaryLanIpv4();
          const portPart = cfg.port === 80 ? '' : `:${cfg.port}`;
          const portalUrl = `http://${lanIp}${portPart}/`;
          sendJson(res, 200, {
            ok: true,
            voucher,
            scanUrl: `${portalUrl}?voucher=${encodeURIComponent(voucher.code)}`
          });
          return;
        }

        if (method === 'POST' && pathname === '/api/counter/release') {
          const body = await readJsonBody(req);
          const result = engine.counterReleaseVoucher(body.code);
          sendJson(res, 200, { ok: true, ...result });
          return;
        }

        if (method === 'GET' && pathname === '/api/counter/status') {
          const code = url.searchParams.get('code') || '';
          const status = engine.counterGetVoucherStatus(code);
          sendJson(res, 200, { ok: true, ...status });
          return;
        }
      }

      // === ADMIN AUTH & MANAGEMENT API ===
      if (pathname.startsWith('/api/admin/') && !isAdminIpAllowed(getClientIp())) {
        sendJson(res, 403, { ok: false, error: 'Admin API is restricted to authorized management IPs.' });
        return;
      }
      if (method === 'POST' && pathname === '/api/admin/login') {
        if (!isSameOriginRequest(req)) {
          sendJson(res, 403, { ok: false, error: 'Cross-origin request blocked.' });
          return;
        }
        const loginKey = `admin_login:${getClientIp()}`;
        const rl = rateLimiter.check(loginKey, 5, 15 * 60 * 1000, false);
        if (!rl.allowed) {
          sendJson(res, 429, { ok: false, error: `Too many failed login attempts. Try again in ${Math.ceil(rl.retrySec / 60)} min.` });
          return;
        }
        const body = await readJsonBody(req);
        if (!safeCompare(body.password || '', cfg.adminPassword)) {
          rateLimiter.record(loginKey);
          sendJson(res, 401, { ok: false, error: 'Incorrect admin password.' });
          return;
        }
        const expMs = Date.now() + 12 * 3600 * 1000;
        const cookieVal = signAdminCookie(expMs);
        sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': `kendra_admin=${encodeURIComponent(cookieVal)}; HttpOnly; Path=/; SameSite=Strict; Max-Age=43200` }
        );
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/logout') {
        if (!isSameOriginRequest(req)) {
          sendJson(res, 403, { ok: false, error: 'Cross-origin request blocked.' });
          return;
        }
        sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': 'kendra_admin=; HttpOnly; Path=/; SameSite=Strict; Max-Age=0' }
        );
        return;
      }

      if (pathname.startsWith('/api/admin/')) {
        if (method !== 'GET' && !isSameOriginRequest(req)) {
          sendJson(res, 403, { ok: false, error: 'Cross-origin request blocked.' });
          return;
        }
        if (!isAdminAuthenticated(req)) {
          sendJson(res, 401, { ok: false, error: 'Admin login required.' });
          return;
        }

        if (method === 'GET' && pathname === '/api/admin/dashboard') {
          engine.expireStaleSessions();
          const settings = getSettings(db);
          const now = Date.now();

          const counts = db.prepare(`
            SELECT
              SUM(CASE WHEN status = 'unused' AND is_gift = 0 THEN 1 ELSE 0 END) AS unusedPaid,
              SUM(CASE WHEN status = 'unused' AND is_gift = 1 AND assigned_mac IS NULL AND code NOT IN (SELECT voucher_code FROM gift_claims) THEN 1 ELSE 0 END) AS unusedGifts,
              SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS activeSessions,
              SUM(CASE WHEN status = 'paused' THEN 1 ELSE 0 END) AS pausedSessions,
              SUM(CASE WHEN status = 'expired' THEN 1 ELSE 0 END) AS expiredVouchers,
              COALESCE(SUM(total_paused_seconds), 0) AS totalPausedSecondsSaved
            FROM vouchers
          `).get();

          const sessionRows = db.prepare(`
            SELECT v.*, dn.nickname AS device_name,
                   (SELECT COUNT(*) FROM suki_stamps ss WHERE ss.client_mac = v.assigned_mac AND ss.redeemed_reward_id IS NULL) AS suki_stamps
            FROM vouchers v
            LEFT JOIN device_notes dn ON dn.client_mac = v.assigned_mac
            WHERE v.status IN ('active', 'paused')
            ORDER BY CASE v.status WHEN 'active' THEN 0 ELSE 1 END, v.activated_at DESC
          `).all();

          const sessions = sessionRows.map((row) => {
            if (row.status === 'active') {
              return {
                code: row.code,
                clientMac: row.assigned_mac,
                deviceName: row.device_name || '',
                sukiStamps: Number(row.suki_stamps || 0),
                status: 'active',
                isGift: Boolean(row.is_gift),
                note: row.note,
                remainingSeconds: Math.max(0, Math.ceil(((row.expires_at || 0) - now) / 1000)),
                pausedForSeconds: 0,
                totalPausedSeconds: row.total_paused_seconds,
                pauseCount: row.pause_count,
                expiresAt: row.expires_at
              };
            }
            return {
              code: row.code,
              clientMac: row.assigned_mac,
              deviceName: row.device_name || '',
              sukiStamps: Number(row.suki_stamps || 0),
              status: 'paused',
              isGift: Boolean(row.is_gift),
              note: row.note,
              remainingSeconds: row.remaining_seconds,
              pausedForSeconds: row.paused_at ? Math.max(0, Math.floor((now - row.paused_at) / 1000)) : 0,
              totalPausedSeconds: row.total_paused_seconds,
              pauseCount: row.pause_count,
              expiresAt: row.expires_at
            };
          });

          const vouchers = db.prepare(`
            SELECT v.code, v.duration_seconds, v.price_php, v.note, v.is_gift, v.status, v.assigned_mac,
                   v.remaining_seconds, v.total_paused_seconds, v.pause_count, v.valid_until,
                   v.dispensed_at, v.created_at, dn.nickname AS device_name
            FROM vouchers v
            LEFT JOIN device_notes dn ON dn.client_mac = v.assigned_mac
            ORDER BY CASE v.status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 WHEN 'unused' THEN 2 ELSE 3 END,
                     v.created_at DESC, v.code ASC
            LIMIT 250
          `).all();

          const giftClaims = db.prepare(`
            SELECT gc.client_mac, gc.voucher_code, gc.claimed_at, v.status
            FROM gift_claims gc
            LEFT JOIN vouchers v ON v.code = gc.voucher_code
            ORDER BY gc.claimed_at DESC
            LIMIT 50
          `).all();

          const pauseLogs = db.prepare(`
            SELECT pl.*, dn.nickname AS device_name
            FROM pause_logs pl
            LEFT JOIN device_notes dn ON dn.client_mac = pl.client_mac
            ORDER BY pl.id DESC LIMIT 150
          `).all();

          const alerts = db.prepare(`
            SELECT sa.*,
                   dn_owner.nickname AS owner_name,
                   dn_client.nickname AS client_name
            FROM security_alerts sa
            LEFT JOIN device_notes dn_owner ON dn_owner.client_mac = sa.owner_mac
            LEFT JOIN device_notes dn_client ON dn_client.client_mac = sa.client_mac
            ORDER BY sa.acknowledged ASC, sa.id DESC
            LIMIT 60
          `).all();

          const unreadAlertCount = db
            .prepare('SELECT COUNT(*) AS n FROM security_alerts WHERE acknowledged = 0')
            .get().n;

          const messages = db.prepare(`
            SELECT cm.*, dn.nickname AS device_name
            FROM customer_messages cm
            LEFT JOIN device_notes dn ON dn.client_mac = cm.client_mac
            ORDER BY cm.is_read ASC, cm.id DESC
            LIMIT 100
          `).all();

          const unreadMessageCount = db
            .prepare('SELECT COUNT(*) AS n FROM customer_messages WHERE is_read = 0')
            .get().n;

          // Sales & Revenue tracker (local day / 7-day / month / all-time from activated paid vouchers)
          const nowDate = new Date(now);
          const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
          const startOfWeek = startOfToday - 6 * 86400 * 1000;
          const startOfMonth = new Date(nowDate.getFullYear(), nowDate.getMonth(), 1).getTime();

          const salesSummary = db.prepare(`
            SELECT
              COALESCE(SUM(CASE WHEN activated_at >= ? THEN price_php ELSE 0 END), 0) AS todayPhp,
              COALESCE(SUM(CASE WHEN activated_at >= ? THEN 1 ELSE 0 END), 0) AS todayCount,
              COALESCE(SUM(CASE WHEN activated_at >= ? THEN price_php ELSE 0 END), 0) AS weekPhp,
              COALESCE(SUM(CASE WHEN activated_at >= ? THEN 1 ELSE 0 END), 0) AS weekCount,
              COALESCE(SUM(CASE WHEN activated_at >= ? THEN price_php ELSE 0 END), 0) AS monthPhp,
              COALESCE(SUM(CASE WHEN activated_at >= ? THEN 1 ELSE 0 END), 0) AS monthCount,
              COALESCE(SUM(price_php), 0) AS allTimePhp,
              COUNT(*) AS allTimeCount
            FROM vouchers
            WHERE activated_at IS NOT NULL AND is_gift = 0 AND price_php > 0
          `).get(startOfToday, startOfToday, startOfWeek, startOfWeek, startOfMonth, startOfMonth);

          const salesByPlan = db.prepare(`
            SELECT price_php AS pricePhp, COUNT(*) AS count, COALESCE(SUM(price_php), 0) AS totalPhp
            FROM vouchers
            WHERE activated_at IS NOT NULL AND is_gift = 0 AND price_php > 0
            GROUP BY price_php
            ORDER BY price_php ASC
          `).all();

          // Daily sales series for the last 30 local calendar days (oldest -> today)
          const startOf30Days = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 29).getTime();
          const recentPaidRows = db.prepare(`
            SELECT activated_at, price_php
            FROM vouchers
            WHERE activated_at IS NOT NULL AND activated_at >= ? AND is_gift = 0 AND price_php > 0
          `).all(startOf30Days);

          const dailyBuckets = new Map();
          const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
          const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
          const toDayKey = (d) =>
            `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

          for (let offset = 29; offset >= 0; offset--) {
            const d = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - offset);
            const key = toDayKey(d);
            dailyBuckets.set(key, {
              date: key,
              label: `${monthNames[d.getMonth()]} ${d.getDate()}`,
              shortDay: dayNames[d.getDay()],
              totalPhp: 0,
              count: 0
            });
          }
          for (const row of recentPaidRows) {
            const key = toDayKey(new Date(row.activated_at));
            const bucket = dailyBuckets.get(key);
            if (bucket) {
              bucket.totalPhp += Number(row.price_php || 0);
              bucket.count += 1;
            }
          }
          const dailySales = [...dailyBuckets.values()];

          const lanIp = getPrimaryLanIpv4();
          const portPart = cfg.port === 80 ? '' : `:${cfg.port}`;

          const trialClaimsCount = db.prepare('SELECT COUNT(*) AS n FROM trial_claims').get().n;
          const sukiRewardsCount = db.prepare('SELECT COUNT(*) AS n FROM suki_rewards').get().n;

          sendJson(res, 200, {
            ok: true,
            serverTime: now,
            portalUrl: `http://${lanIp}${portPart}/`,
            counterPath: cfg.counterPath,
            settings,
            omada: {
              mode: omada.mode,
              url: cfg.omadaUrl,
              controllerId: cfg.omadaControllerId,
              site: cfg.omadaSite,
              hasOperator: Boolean(cfg.omadaOperatorUser && cfg.omadaOperatorPass)
            },
            stats: {
              unusedPaid: counts.unusedPaid || 0,
              unusedGifts: counts.unusedGifts || 0,
              activeSessions: counts.activeSessions || 0,
              pausedSessions: counts.pausedSessions || 0,
              expiredVouchers: counts.expiredVouchers || 0,
              totalPausedSecondsSaved: counts.totalPausedSecondsSaved || 0,
              claimedGifts: giftClaims.length,
              trialClaimsCount,
              sukiRewardsCount
            },
            sales: {
              todayPhp: salesSummary.todayPhp || 0,
              todayCount: salesSummary.todayCount || 0,
              weekPhp: salesSummary.weekPhp || 0,
              weekCount: salesSummary.weekCount || 0,
              monthPhp: salesSummary.monthPhp || 0,
              monthCount: salesSummary.monthCount || 0,
              allTimePhp: salesSummary.allTimePhp || 0,
              allTimeCount: salesSummary.allTimeCount || 0,
              byPlan: salesByPlan,
              daily: dailySales
            },
            backups: backups.listBackups(),
            sessions,
            vouchers,
            giftClaims,
            pauseLogs,
            alerts,
            unreadAlertCount,
            messages,
            unreadMessageCount
          });
          return;
        }

        if (method === 'POST' && pathname === '/api/admin/settings') {
          const body = await readJsonBody(req);
          if (body.activeTheme === 'christmas-newyear' || body.activeTheme === 'normal') {
            updateSetting(db, 'active_theme', body.activeTheme);
          }
          if (typeof body.giftEnabled === 'boolean') {
            updateSetting(db, 'gift_enabled', body.giftEnabled ? '1' : '0');
          }
          if (typeof body.giftValidUntil === 'string') {
            updateSetting(db, 'gift_valid_until', body.giftValidUntil.trim());
          }
          if (typeof body.giftLabel === 'string' && body.giftLabel.trim()) {
            updateSetting(db, 'gift_label', body.giftLabel.trim().slice(0, 80));
          }
          if (body.maxPausesPerVoucher !== undefined) {
            updateSetting(db, 'max_pauses_per_voucher', Math.max(0, Number(body.maxPausesPerVoucher) || 0));
          }
          if (body.maxPauseHoldDays !== undefined) {
            updateSetting(db, 'max_pause_hold_days', Math.max(0, Math.min(365, Number(body.maxPauseHoldDays) || 0)));
          }
          if (body.minPausePricePhp !== undefined) {
            updateSetting(db, 'min_pause_price_php', Math.max(0, Math.min(9999, Math.floor(Number(body.minPausePricePhp) || 0))));
          }
          if (typeof body.bannerEnabled === 'boolean') {
            updateSetting(db, 'banner_enabled', body.bannerEnabled ? '1' : '0');
          }
          if (typeof body.bannerText === 'string') {
            updateSetting(db, 'banner_text', body.bannerText.trim().slice(0, 160));
          }
          if (body.bannerTone === 'promo' || body.bannerTone === 'info' || body.bannerTone === 'warn') {
            updateSetting(db, 'banner_tone', body.bannerTone);
          }
          if (Array.isArray(body.plans)) {
            updateSetting(db, 'plans_json', JSON.stringify(sanitizePlans(body.plans)));
          }
          if (typeof body.trialEnabled === 'boolean') {
            updateSetting(db, 'trial_enabled', body.trialEnabled ? '1' : '0');
          }
          if (body.trialMinutes !== undefined) {
            updateSetting(db, 'trial_minutes', Math.min(Math.max(1, Math.floor(Number(body.trialMinutes) || 15)), 120));
          }
          if (typeof body.sukiEnabled === 'boolean') {
            updateSetting(db, 'suki_enabled', body.sukiEnabled ? '1' : '0');
          }
          if (body.sukiTargetStamps !== undefined) {
            updateSetting(db, 'suki_target_stamps', Math.min(Math.max(2, Math.floor(Number(body.sukiTargetStamps) || 5)), 20));
          }
          if (body.sukiRewardMinutes !== undefined) {
            updateSetting(db, 'suki_reward_minutes', Math.min(Math.max(10, Math.floor(Number(body.sukiRewardMinutes) || 120)), 1440));
          }
          if (body.sukiMinPricePhp !== undefined) {
            updateSetting(db, 'suki_min_price_php', Math.min(Math.max(1, Math.floor(Number(body.sukiMinPricePhp) || 5)), 9999));
          }
          sendJson(res, 200, { ok: true, settings: getSettings(db) });
          return;
        }

        if (method === 'POST' && pathname === '/api/admin/vouchers/quick-sell') {
          const body = await readJsonBody(req);
          const result = engine.quickSellVoucher(body);
          sendJson(res, 200, { ok: true, ...result });
          return;
        }

        if (method === 'POST' && pathname === '/api/admin/session/extend') {
          const body = await readJsonBody(req);
          const result = await engine.adminExtendSession(String(body.code || '').trim(), body.minutes);
          sendJson(res, 200, { ok: true, ...result });
          return;
        }

        if (method === 'POST' && pathname === '/api/admin/device/note') {
          const body = await readJsonBody(req);
          const result = engine.setDeviceNote(body.clientMac, body.nickname);
          sendJson(res, 200, { ok: true, ...result });
          return;
        }

        if (method === 'POST' && pathname === '/api/admin/alerts/ack') {
          const body = await readJsonBody(req);
          const result = engine.acknowledgeAlerts(body.id);
          sendJson(res, 200, result);
          return;
        }

        if (method === 'POST' && pathname === '/api/admin/feedback/reply') {
          const body = await readJsonBody(req);
          const result = engine.replyCustomerMessage(body.id, body.reply);
          sendJson(res, 200, result);
          return;
        }

        if (method === 'POST' && pathname === '/api/admin/feedback/read') {
          const body = await readJsonBody(req);
          const result = engine.markMessagesRead(body.id);
          sendJson(res, 200, result);
          return;
        }

        if (method === 'POST' && pathname === '/api/admin/feedback/delete') {
          const body = await readJsonBody(req);
          const result = engine.deleteCustomerMessage(body.id);
          sendJson(res, 200, result);
          return;
        }

        if (method === 'POST' && pathname === '/api/admin/backup') {
          const info = backups.runBackup({ force: true });
          sendJson(res, 200, { ok: true, backup: info, backups: backups.listBackups() });
          return;
        }

        if (method === 'POST' && pathname === '/api/admin/vouchers/generate') {
          const body = await readJsonBody(req);
          const created = engine.generateVouchers(body);
          sendJson(res, 200, { ok: true, count: created.length, vouchers: created });
          return;
        }

        if (method === 'POST' && pathname === '/api/admin/vouchers/delete') {
          const body = await readJsonBody(req);
          const code = String(body.code || '').trim();
          const row = db.prepare('SELECT status FROM vouchers WHERE code = ?').get(code);
          if (!row) {
            sendJson(res, 404, { ok: false, error: 'Voucher not found.' });
            return;
          }
          if (row.status !== 'unused') {
            sendJson(res, 409, { ok: false, error: 'Only unused vouchers can be deleted (use Revoke for active/paused).' });
            return;
          }
          db.prepare('DELETE FROM vouchers WHERE code = ?').run(code);
          sendJson(res, 200, { ok: true, code });
          return;
        }

        if (method === 'POST' && pathname === '/api/admin/session/pause') {
          const body = await readJsonBody(req);
          const result = await engine.pauseSession({ clientMac: body.clientMac, adminOverride: true });
          sendJson(res, 200, { ok: true, ...result });
          return;
        }

        if (method === 'POST' && pathname === '/api/admin/session/resume') {
          const body = await readJsonBody(req);
          const result = await engine.resumeSession({ clientMac: body.clientMac });
          sendJson(res, 200, { ok: true, ...result });
          return;
        }

        if (method === 'POST' && pathname === '/api/admin/session/unbind') {
          const body = await readJsonBody(req);
          const result = await engine.adminUnbindVoucher(String(body.code || '').trim());
          sendJson(res, 200, { ok: true, ...result });
          return;
        }

        if (method === 'POST' && pathname === '/api/admin/session/revoke') {
          const body = await readJsonBody(req);
          const result = await engine.adminRevokeVoucher(String(body.code || '').trim());
          sendJson(res, 200, { ok: true, ...result });
          return;
        }

        if (method === 'POST' && pathname === '/api/admin/omada/test') {
          const result = await omada.testConnection();
          sendJson(res, 200, { ok: true, ...result });
          return;
        }
      }

      sendJson(res, 404, { ok: false, error: 'Route not found' });
    } catch (err) {
      const status = err.statusCode || 500;
      sendJson(res, status, { ok: false, error: err.message || 'Internal server error' });
    }
  });

  server.headersTimeout = 15000;
  server.requestTimeout = 30000;
  server.keepAliveTimeout = 5000;

  server.on('close', () => {
    clearInterval(sweepTimer);
    clearInterval(backupTimer);
    try {
      db.close();
    } catch {
      // Ignore close error
    }
  });

  return { server, db, engine, omada, backups, config: cfg };
}

// Start standalone server when executed directly
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(ROOT_DIR, 'server.js')) {
  const { server, config: cfg } = createPortalServer();
  server.listen(cfg.port, cfg.host, () => {
    const displayHost = cfg.host === '0.0.0.0' ? '127.0.0.1' : cfg.host;
    const portSuffix = cfg.port === 80 ? '' : `:${cfg.port}`;
    console.log(`Kendra Voucher WiFi Backend running (${cfg.omadaMode.toUpperCase()} mode) on port ${cfg.port}`);
    console.log(`  Portal : http://${displayHost}${portSuffix}/`);
    console.log(`  Counter: http://${displayHost}${portSuffix}${cfg.counterPath}`);
    console.log(`  Admin  : http://${displayHost}${portSuffix}${cfg.adminPath}`);
    const mdnsSock = startMdnsResponder('kendra.local');
    server.headersTimeout = 15000;
  server.requestTimeout = 30000;
  server.keepAliveTimeout = 5000;

  server.on('close', () => {
      try { mdnsSock.close(); } catch {}
    });
  });
}
