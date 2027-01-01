import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { getSettings } from './db.js';

const VOUCHER_WORDS = [
  'SUN', 'SKY', 'SEA', 'BAY', 'JOY', 'FUN', 'WIN', 'PRO', 'ACE', 'MAX',
  'GEM', 'RAY', 'ZEN', 'FOX', 'OWL', 'BEE', 'CAT', 'DOG', 'KOI', 'DEW',
  'BLUE', 'GOLD', 'PINK', 'MINT', 'LIME', 'RUBY', 'JADE', 'AQUA', 'CYAN', 'ROSE',
  'STAR', 'MOON', 'WAVE', 'WIND', 'RAIN', 'SNOW', 'LEAF', 'TREE', 'PALM', 'SAND',
  'COOL', 'FAST', 'GOOD', 'BEST', 'NICE', 'KIND', 'WARM', 'PURE', 'TRUE', 'FREE',
  'HERO', 'KING', 'DUKE', 'CHEF', 'BOSS', 'TEAM', 'CLUB', 'HOME', 'CAFE', 'SHOP',
  'CAKE', 'MILK', 'SODA', 'PEAR', 'PLUM', 'KIWI', 'CORN', 'RICE', 'TACO', 'SOUP',
  'BIRD', 'FISH', 'BEAR', 'DEER', 'DUCK', 'FROG', 'LION', 'SEAL', 'SWAN', 'WOLF',
  'BELL', 'GIFT', 'GLOW', 'HALO', 'KITE', 'LAMP', 'NOTE', 'RING', 'SAIL', 'WISH',
  'MANGO', 'SUNNY', 'HAPPY', 'LUCKY', 'SWEET', 'FRESH', 'SMILE', 'PEACE', 'LIGHT', 'SPARK',
  'CLOUD', 'OCEAN', 'BEACH', 'CORAL', 'PEARL', 'RIVER', 'BLOOM', 'FLAME', 'FROST', 'STORM',
  'APPLE', 'BERRY', 'CHOCO', 'CREAM', 'GRAPE', 'HONEY', 'LEMON', 'MELON', 'MOCHA', 'PEACH',
  'PANDA', 'TIGER', 'EAGLE', 'KOALA', 'OTTER', 'ROBIN', 'SHARK', 'WHALE', 'ZEBRA', 'LOTUS'
];

const VOUCHER_ALPHABETS = {
  alphanumeric: 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789',
  letters: 'ABCDEFGHJKLMNPQRSTUVWXYZ',
  numbers: '0123456789'
};

const VALID_CODE_FORMATS = new Set(['alphanumeric', 'numbers', 'letters', 'words', 'word-only']);
const VALID_MESSAGE_CATEGORIES = new Set(['feedback', 'issue', 'buy', 'suggestion']);

function buildRandomCode(format, length, prefix) {
  if (format === 'words') {
    const word = VOUCHER_WORDS[crypto.randomInt(0, VOUCHER_WORDS.length)];
    const digits = String(crypto.randomInt(100, 1000));
    return prefix + word + digits;
  }
  if (format === 'word-only') {
    const i1 = crypto.randomInt(0, VOUCHER_WORDS.length);
    let i2 = crypto.randomInt(0, VOUCHER_WORDS.length - 1);
    if (i2 >= i1) i2 += 1;
    return prefix + VOUCHER_WORDS[i1] + VOUCHER_WORDS[i2];
  }
  const alphabet = VOUCHER_ALPHABETS[format] || VOUCHER_ALPHABETS.alphanumeric;
  let rand = '';
  for (let i = 0; i < length; i++) {
    // Avoid leading zero on unprefixed numeric codes so spreadsheets/printouts stay exact
    if (format === 'numbers' && i === 0 && !prefix) {
      rand += String(crypto.randomInt(1, 10));
    } else {
      rand += alphabet[crypto.randomInt(0, alphabet.length)];
    }
  }
  return prefix + rand;
}

/**
 * Normalize MAC address into Omada's canonical uppercase hyphen format: AA-BB-CC-DD-EE-FF
 */
export function normalizeMac(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const hex = raw.replace(/[^a-fA-F0-9]/g, '').toUpperCase();
  if (hex.length !== 12) return '';
  return hex.match(/.{2}/g).join('-');
}

export function formatDuration(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m}m ${sec}s`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

function isPastValidDate(validUntil) {
  if (!validUntil) return false;
  const parts = String(validUntil).split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return false;
  const endOfDay = new Date(parts[0], parts[1] - 1, parts[2], 23, 59, 59, 999).getTime();
  return Date.now() > endOfDay;
}

export class PauseEngine {
  constructor(db, omadaClient, omadaDefaults = {}) {
    this.db = db;
    this.omada = omadaClient;
    this.omadaDefaults = omadaDefaults || {};
    this.activeLocks = new Set();
    this.arpCache = { map: new Map(), fetchedAt: 0, pending: null };
    this.recentRedirectCtx = new Map();
  }

  /**
   * Record a security / voucher-sharing alert for the Admin dashboard (auto-pruned to latest 200).
   */
  recordAlert({ alertType, voucherCode = '', ownerMac = '', clientMac = '', clientIp = '', message = '' }) {
    try {
      const now = Date.now();
      const cleanIp = String(clientIp || '').replace(/^::ffff:/, '').trim();
      this.db.prepare(`
        INSERT INTO security_alerts (alert_type, voucher_code, owner_mac, client_mac, client_ip, message, acknowledged, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 0, ?)
      `).run(
        String(alertType || 'notice'),
        String(voucherCode || ''),
        normalizeMac(ownerMac) || String(ownerMac || ''),
        normalizeMac(clientMac) || String(clientMac || ''),
        cleanIp,
        String(message || '').slice(0, 260),
        now
      );
      this.db.prepare(`
        DELETE FROM security_alerts
        WHERE id NOT IN (SELECT id FROM security_alerts ORDER BY id DESC LIMIT 200)
      `).run();
    } catch {
      // Never block portal flow if alert logging fails
    }
  }

  acknowledgeAlerts(id = null) {
    if (id !== null && id !== undefined && id !== '') {
      this.db.prepare('UPDATE security_alerts SET acknowledged = 1 WHERE id = ?').run(Number(id));
    } else {
      this.db.prepare('UPDATE security_alerts SET acknowledged = 1 WHERE acknowledged = 0').run();
    }
    const unread = this.db.prepare('SELECT COUNT(*) AS n FROM security_alerts WHERE acknowledged = 0').get().n;
    return { ok: true, unreadAlertCount: unread };
  }

  /**
   * Cache Omada redirect query params per client MAC (captured when the phone's OS
   * captive portal probe hits `/` or `/api/portal/state`) so direct browser visits
   * still know this device's exact apMac, ssidName, radioId, and Omada site key.
   */
  rememberRedirectContext(rawMac, rawCtx = {}) {
    const mac = normalizeMac(rawMac);
    if (!mac) return;
    const apMac = normalizeMac(rawCtx.apMac || '');
    const gatewayMac = normalizeMac(rawCtx.gatewayMac || '');
    const ssidName = typeof rawCtx.ssidName === 'string' ? rawCtx.ssidName.trim().slice(0, 64) : '';
    const site = typeof rawCtx.site === 'string' ? rawCtx.site.trim().slice(0, 64) : '';
    const radioId = rawCtx.radioId !== undefined && rawCtx.radioId !== null && rawCtx.radioId !== '' && !Number.isNaN(Number(rawCtx.radioId))
      ? Number(rawCtx.radioId)
      : undefined;
    const vid = rawCtx.vid !== undefined && rawCtx.vid !== null && rawCtx.vid !== '' && !Number.isNaN(Number(rawCtx.vid))
      ? Number(rawCtx.vid)
      : undefined;

    if (!apMac && !gatewayMac && !ssidName && !site && radioId === undefined) return;
    if (this.recentRedirectCtx.size > 500) {
      const oldestKey = this.recentRedirectCtx.keys().next().value;
      if (oldestKey) this.recentRedirectCtx.delete(oldestKey);
    }
    const prev = this.recentRedirectCtx.get(mac) || {};
    this.recentRedirectCtx.set(mac, {
      apMac: apMac || prev.apMac || '',
      gatewayMac: gatewayMac || prev.gatewayMac || '',
      ssidName: ssidName || prev.ssidName || '',
      site: site || prev.site || '',
      radioId: radioId !== undefined ? radioId : prev.radioId,
      vid: vid !== undefined ? vid : prev.vid,
      seenAt: Date.now()
    });
  }

  /**
   * Read the most recent Omada-verified site/AP/SSID context from past authorized vouchers
   * (plus optional `.env` overrides). Safe from spoofing because vouchers only persist
   * context after a real Omada authorization succeeded.
   */
  getVerifiedSiteDefaults() {
    const row = this.db
      .prepare(`
        SELECT ap_mac, gateway_mac, ssid_name, radio_id, vid, site
        FROM vouchers
        WHERE site IS NOT NULL AND (ap_mac IS NOT NULL OR gateway_mac IS NOT NULL)
        ORDER BY activated_at DESC
        LIMIT 1
      `)
      .get();

    const dbComboRows = this.db
      .prepare(`
        SELECT ap_mac, ssid_name, radio_id, MAX(activated_at) AS last_used
        FROM vouchers
        WHERE ap_mac IS NOT NULL AND ap_mac != ''
        GROUP BY ap_mac, ssid_name, radio_id
        ORDER BY last_used DESC
        LIMIT 12
      `)
      .all();

    const envApList = String(this.omadaDefaults.omadaApMac || '')
      .split(',')
      .map((s) => normalizeMac(s))
      .filter(Boolean);
    const envSsidList = String(this.omadaDefaults.omadaSsid || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const knownApMacs = [];
    for (const m of [...envApList, ...dbComboRows.map((r) => normalizeMac(r.ap_mac))]) {
      if (m && !knownApMacs.includes(m)) knownApMacs.push(m);
    }
    const knownSsids = [];
    for (const s of [...envSsidList, ...dbComboRows.map((r) => String(r.ssid_name || '').trim())]) {
      if (s && !knownSsids.includes(s)) knownSsids.push(s);
    }
    const knownCombos = dbComboRows.map((r) => ({
      apMac: normalizeMac(r.ap_mac),
      ssidName: String(r.ssid_name || '').trim() || knownSsids[0] || '',
      radioId: r.radio_id !== null && r.radio_id !== undefined ? Number(r.radio_id) : 0
    })).filter((c) => c.apMac);

    const envRadio = this.omadaDefaults.omadaRadioId;
    const parsedEnvRadio = envRadio !== undefined && envRadio !== null && envRadio !== '' && !Number.isNaN(Number(envRadio))
      ? Number(envRadio)
      : undefined;

    return {
      apMac: knownApMacs[0] || (row?.ap_mac || ''),
      knownApMacs,
      knownSsids,
      knownCombos,
      gatewayMac: row?.gateway_mac || '',
      ssidName: knownSsids[0] || (row?.ssid_name || ''),
      radioId: parsedEnvRadio !== undefined ? parsedEnvRadio : (row?.radio_id !== null && row?.radio_id !== undefined ? Number(row.radio_id) : 0),
      vid: row?.vid !== null && row?.vid !== undefined ? Number(row.vid) : undefined,
      site: row?.site || ''
    };
  }

  /**
   * Fill missing Omada extPortal/auth parameters (site key, apMac, ssidName, radioId)
   * when a customer opens the portal directly in Chrome without Omada's query params
   * or roams between multiple EAPs / split 2.4G & 5G SSIDs.
   */
  enrichOmadaContext(incoming = {}, voucher = null) {
    const mac = normalizeMac(incoming.clientMac || voucher?.assigned_mac || '');
    const cached = mac ? this.recentRedirectCtx.get(mac) : null;
    const freshCached = cached && (Date.now() - cached.seenAt < 2 * 3600 * 1000) ? cached : null;
    const defaults = this.getVerifiedSiteDefaults();

    const hasVal = (v) => v !== undefined && v !== null && v !== '';
    const pick = (...vals) => vals.find(hasVal);

    const apMac = normalizeMac(pick(incoming.apMac, freshCached?.apMac, voucher?.ap_mac, defaults.apMac) || '');
    const gatewayMac = normalizeMac(pick(incoming.gatewayMac, freshCached?.gatewayMac, voucher?.gateway_mac, defaults.gatewayMac) || '');
    const ssidName = pick(incoming.ssidName, freshCached?.ssidName, voucher?.ssid_name, defaults.ssidName) || '';
    const site = pick(incoming.site, freshCached?.site, voucher?.site, defaults.site) || '';
    const vid = pick(incoming.vid, freshCached?.vid, voucher?.vid, defaults.vid);

    const explicitRadio = pick(incoming.radioId, freshCached?.radioId, voucher?.radio_id);
    const radioId = hasVal(explicitRadio) ? Number(explicitRadio) : (apMac ? Number(defaults.radioId ?? 0) : undefined);
    // Allow automatic band + multi-AP + multi-SSID fallback whenever the live request didn't supply them
    const radioIdInferred = !hasVal(incoming.radioId) && Boolean(apMac);
    const apMacCandidates = [];
    if (apMac) apMacCandidates.push(apMac);
    if (!hasVal(incoming.apMac)) {
      for (const cand of [freshCached?.apMac, voucher?.ap_mac, ...defaults.knownApMacs]) {
        const norm = normalizeMac(cand || '');
        if (norm && !apMacCandidates.includes(norm)) apMacCandidates.push(norm);
      }
    }
    const ssidCandidates = [];
    if (ssidName) ssidCandidates.push(ssidName);
    if (!hasVal(incoming.ssidName)) {
      for (const s of [freshCached?.ssidName, voucher?.ssid_name, ...defaults.knownSsids]) {
        const clean = String(s || '').trim();
        if (clean && !ssidCandidates.includes(clean)) ssidCandidates.push(clean);
      }
    }
    const comboCandidates = (!hasVal(incoming.apMac) || !hasVal(incoming.ssidName) || !hasVal(incoming.radioId))
      ? defaults.knownCombos
      : [];

    return {
      clientMac: mac,
      clientIp: incoming.clientIp || null,
      apMac: apMac || undefined,
      apMacCandidates,
      ssidName: ssidName || undefined,
      ssidCandidates,
      comboCandidates,
      gatewayMac: gatewayMac || undefined,
      radioId,
      radioIdInferred,
      vid: hasVal(vid) ? Number(vid) : undefined,
      site: site || undefined
    };
  }

  async withLock(key, fn) {
    if (this.activeLocks.has(key)) {
      throw Object.assign(new Error('Another request is already in progress. Please wait a moment.'), { statusCode: 429 });
    }
    this.activeLocks.add(key);
    try {
      return await fn();
    } finally {
      this.activeLocks.delete(key);
    }
  }

  /**
   * Sweep expired active sessions (and over-held paused sessions if max_pause_hold_days > 0).
   */
  expireStaleSessions(now = Date.now()) {
    const expiredActive = this.db
      .prepare(`SELECT code, assigned_mac FROM vouchers WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?`)
      .all(now);

    const settings = getSettings(this.db);
    let expiredPaused = [];
    if (settings.maxPauseHoldDays > 0) {
      const cutoff = now - settings.maxPauseHoldDays * 86400 * 1000;
      expiredPaused = this.db
        .prepare(`SELECT code, assigned_mac FROM vouchers WHERE status = 'paused' AND paused_at IS NOT NULL AND paused_at <= ?`)
        .all(cutoff);
    }

    if (!expiredActive.length && !expiredPaused.length) return 0;

    const markExpired = this.db.prepare(
      `UPDATE vouchers SET status = 'expired', remaining_seconds = 0, paused_at = NULL WHERE code = ?`
    );
    const logExpire = this.db.prepare(`
      INSERT INTO pause_logs (voucher_code, client_mac, action, paused_duration_seconds, added_seconds, remaining_seconds, new_expires_at, created_at)
      VALUES (?, ?, ?, 0, 0, 0, NULL, ?)
    `);

    for (const row of expiredActive) {
      markExpired.run(row.code);
      logExpire.run(row.code, row.assigned_mac || 'UNKNOWN', 'expire', now);
    }
    for (const row of expiredPaused) {
      markExpired.run(row.code);
      logExpire.run(row.code, row.assigned_mac || 'UNKNOWN', 'pause_expire', now);
    }
    return expiredActive.length + expiredPaused.length;
  }

  /**
   * Look up an active/paused clientMac by their last seen LAN IP (for clean revisits).
   */
  findMacByClientIp(rawIp) {
    const ip = String(rawIp || '').replace(/^::ffff:/, '').trim();
    if (!ip || ip === '127.0.0.1' || ip === '::1') return '';
    this.expireStaleSessions();
    const row = this.db
      .prepare(`
        SELECT assigned_mac FROM vouchers
        WHERE last_ip = ? AND status IN ('active', 'paused') AND assigned_mac IS NOT NULL
        ORDER BY activated_at DESC
        LIMIT 1
      `)
      .get(ip);
    return row ? row.assigned_mac : '';
  }

  /**
   * Record latest LAN IP for a known MAC so cross-browser revisits (e.g. WebView -> Chrome) work instantly.
   */
  touchClientIp(clientMac, rawIp) {
    const mac = normalizeMac(clientMac);
    const ip = String(rawIp || '').replace(/^::ffff:/, '').trim();
    if (!mac || !ip || ip === '127.0.0.1' || ip === '::1') return;
    this.db
      .prepare(`UPDATE vouchers SET last_ip = ? WHERE assigned_mac = ? AND status IN ('active', 'paused')`)
      .run(ip, mac);
  }

  /**
   * Parse `arp -a` output into a Map<IPv4, MAC> with a 4-second cache and in-flight
   * deduplication so concurrent portal refreshes never spawn redundant OS processes.
   * Note: On Windows, `arp -a` must be called with NO IP argument.
   */
  _fetchArpTable() {
    const now = Date.now();
    if (now - this.arpCache.fetchedAt < 4000) {
      return Promise.resolve(this.arpCache.map);
    }
    if (this.arpCache.pending) {
      return this.arpCache.pending;
    }
    const args = process.platform === 'win32' ? ['-a'] : ['-an'];
    this.arpCache.pending = new Promise((resolve) => {
      execFile('arp', args, { timeout: 2000 }, (err, stdout) => {
        const nextMap = new Map();
        if (!err && stdout) {
          const re = /(\d{1,3}(?:\.\d{1,3}){3})[^\r\n]*?([0-9a-fA-F]{2}[:-](?:[0-9a-fA-F]{2}[:-]){4}[0-9a-fA-F]{2})/g;
          let m;
          while ((m = re.exec(stdout)) !== null) {
            const mac = normalizeMac(m[2]);
            if (mac && mac !== 'FF-FF-FF-FF-FF-FF') {
              nextMap.set(m[1], mac);
            }
          }
        }
        this.arpCache.map = nextMap;
        this.arpCache.fetchedAt = Date.now();
        this.arpCache.pending = null;
        resolve(nextMap);
      });
    });
    return this.arpCache.pending;
  }

  async lookupMacFromArp(rawIp) {
    const ip = String(rawIp || '').replace(/^::ffff:/, '').trim();
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) || ip === '127.0.0.1') {
      return '';
    }
    const map = await this._fetchArpTable();
    const mac = map.get(ip) || '';
    if (mac) this.touchClientIp(mac, ip);
    return mac;
  }

  canVoucherPause(voucher, settings) {
    if (voucher.pause_allowed === 0) return false;
    const minPrice = Number(settings?.minPausePricePhp || 0);
    if (minPrice <= 0) return true;
    if (voucher.pause_allowed === 1) return true;
    return Number(voucher.price_php || 0) >= minPrice;
  }

  /**
   * Build live session snapshot for a clientMac.
   */
  getClientSession(clientMac) {
    const mac = normalizeMac(clientMac);
    if (!mac) return null;

    const now = Date.now();
    this.expireStaleSessions(now);

    const row = this.db
      .prepare(`
        SELECT * FROM vouchers
        WHERE assigned_mac = ? AND status IN ('active', 'paused')
        ORDER BY activated_at DESC
        LIMIT 1
      `)
      .get(mac);

    if (!row) return null;

    const settings = getSettings(this.db);
    const canPause = this.canVoucherPause(row, settings);

    if (row.status === 'active') {
      const remainingMs = Math.max(0, (row.expires_at || 0) - now);
      if (remainingMs <= 0) {
        this.db.prepare(`UPDATE vouchers SET status = 'expired', remaining_seconds = 0 WHERE code = ?`).run(row.code);
        return null;
      }
      return {
        code: row.code,
        status: 'active',
        clientMac: mac,
        isGift: Boolean(row.is_gift),
        note: row.note,
        pricePhp: row.price_php,
        durationSeconds: row.duration_seconds,
        remainingSeconds: Math.ceil(remainingMs / 1000),
        activatedAt: row.activated_at,
        expiresAt: row.expires_at,
        pausedAt: null,
        pausedForSeconds: 0,
        totalPausedSeconds: row.total_paused_seconds,
        pauseCount: row.pause_count,
        maxPausesPerVoucher: settings.maxPausesPerVoucher,
        canPause,
        minPausePricePhp: settings.minPausePricePhp,
        serverTime: now
      };
    }

    // status === 'paused'
    const pausedForSeconds = row.paused_at ? Math.max(0, Math.floor((now - row.paused_at) / 1000)) : 0;
    return {
      code: row.code,
      status: 'paused',
      clientMac: mac,
      isGift: Boolean(row.is_gift),
      note: row.note,
      pricePhp: row.price_php,
      durationSeconds: row.duration_seconds,
      remainingSeconds: row.remaining_seconds,
      activatedAt: row.activated_at,
      expiresAt: row.expires_at,
      pausedAt: row.paused_at,
      pausedForSeconds,
      projectedExpiresAt: (row.expires_at || now) + pausedForSeconds * 1000,
      totalPausedSeconds: row.total_paused_seconds,
      pauseCount: row.pause_count,
      maxPausesPerVoucher: settings.maxPausesPerVoucher,
      canPause: true,
      minPausePricePhp: settings.minPausePricePhp,
      serverTime: now
    };
  }

  /**
   * Activate a voucher (or seamlessly resume/re-auth if already bound to this MAC).
   */
  async redeemVoucher(rawCode, ctx) {
    const code = String(rawCode || '').trim();
    const mac = normalizeMac(ctx.clientMac);
    if (!code) throw Object.assign(new Error('Please enter your voucher code.'), { statusCode: 400 });
    if (!mac) throw Object.assign(new Error('Missing or invalid client MAC address.'), { statusCode: 400 });

    return this.withLock(`mac:${mac}`, async () => {
      const now = Date.now();
      this.expireStaleSessions(now);

      // Exact match first, then case-insensitive match for human-typed demo/paid codes
      let voucher = this.db.prepare('SELECT * FROM vouchers WHERE code = ?').get(code);
      if (!voucher) {
        voucher = this.db.prepare('SELECT * FROM vouchers WHERE UPPER(code) = UPPER(?)').get(code);
      }
      if (!voucher) {
        throw Object.assign(new Error('Voucher code is incorrect.'), { statusCode: 404 });
      }
      if (voucher.valid_until && isPastValidDate(voucher.valid_until)) {
        this.db.prepare(`UPDATE vouchers SET status = 'expired', remaining_seconds = 0 WHERE code = ?`).run(voucher.code);
        throw Object.assign(new Error('This voucher has expired.'), { statusCode: 410 });
      }
      if (voucher.status === 'expired') {
        throw Object.assign(new Error('This voucher has already expired.'), { statusCode: 410 });
      }

      // Check single-device ownership lock
      if (voucher.assigned_mac && voucher.assigned_mac !== mac) {
        this.recordAlert({
          alertType: voucher.is_gift ? 'double_gift_attempt' : 'voucher_share_attempt',
          voucherCode: voucher.code,
          ownerMac: voucher.assigned_mac,
          clientMac: mac,
          clientIp: ctx.clientIp || '',
          message: voucher.is_gift
            ? `Double gift / sharing attempt: device ${mac} tried redeeming gift ${voucher.code} reserved for ${voucher.assigned_mac}.`
            : `Different device (${mac}) tried to redeem voucher ${voucher.code} owned by ${voucher.assigned_mac} (${voucher.status}).`
        });
        this.db.prepare(`
          INSERT INTO pause_logs (voucher_code, client_mac, action, paused_duration_seconds, added_seconds, remaining_seconds, new_expires_at, created_at)
          VALUES (?, ?, ?, 0, 0, ?, NULL, ?)
        `).run(voucher.code, mac, voucher.is_gift ? 'double_gift' : 'share_blocked', voucher.remaining_seconds || 0, now);
        throw Object.assign(new Error('This voucher is already bound to another device.'), { statusCode: 403 });
      }

      // Enforce strict 1 free gift per device even if an unreserved gift code is typed manually
      if (voucher.is_gift) {
        const prevClaim = this.db
          .prepare('SELECT voucher_code FROM gift_claims WHERE client_mac = ? AND voucher_code != ? LIMIT 1')
          .get(mac, voucher.code);
        const prevGiftVoucher = prevClaim
          ? { code: prevClaim.voucher_code }
          : this.db
              .prepare('SELECT code FROM vouchers WHERE assigned_mac = ? AND is_gift = 1 AND code != ? LIMIT 1')
              .get(mac, voucher.code);
        if (prevGiftVoucher) {
          this.recordAlert({
            alertType: 'double_gift_attempt',
            voucherCode: voucher.code,
            ownerMac: mac,
            clientMac: mac,
            clientIp: ctx.clientIp || '',
            message: `Double gift attempt: device ${mac} already used gift ${prevGiftVoucher.code} and tried redeeming a 2nd gift (${voucher.code}).`
          });
          this.db.prepare(`
            INSERT INTO pause_logs (voucher_code, client_mac, action, paused_duration_seconds, added_seconds, remaining_seconds, new_expires_at, created_at)
            VALUES (?, ?, 'double_gift', 0, 0, 0, NULL, ?)
          `).run(voucher.code, mac, now);
          throw Object.assign(new Error('Only 1 free gift voucher is allowed per device.'), { statusCode: 403 });
        }
      }

      // If this MAC already owns this voucher and it's paused -> resume it (adds paused time back!)
      if (voucher.status === 'paused' && voucher.assigned_mac === mac) {
        return this._resumeSessionUnlocked({ ...ctx, clientMac: mac });
      }

      // If this MAC already owns this voucher and it's active -> re-authorize remaining time
      if (voucher.status === 'active' && voucher.assigned_mac === mac) {
        const remainingSeconds = Math.max(1, Math.ceil(((voucher.expires_at || 0) - now) / 1000));
        const authCtx = this.enrichOmadaContext({ ...ctx, clientMac: mac }, voucher);
        const omadaRes = await this.omada.authorizeClient(authCtx, remainingSeconds);
        if (omadaRes?.apMac) authCtx.apMac = omadaRes.apMac;
        if (omadaRes?.ssidName) authCtx.ssidName = omadaRes.ssidName;
        if (omadaRes?.radioId !== undefined) authCtx.radioId = omadaRes.radioId;
        this.saveClientContext(voucher.code, authCtx);
        return {
          action: 'reauthorized',
          message: 'Welcome back! Your active session has been reconnected.',
          session: this.getClientSession(mac),
          omada: omadaRes
        };
      }

      // Check if this device already has a DIFFERENT active or paused voucher
      const existing = this.getClientSession(mac);
      if (existing && existing.code !== voucher.code) {
        throw Object.assign(
          new Error(`You already have an ${existing.status} voucher (${existing.code}). Finish or resume it first.`),
          { statusCode: 409 }
        );
      }

      // Guard against two different devices racing to redeem the exact same unused voucher
      return this.withLock(`code:${voucher.code}`, async () => {
        const remainingSeconds = voucher.duration_seconds;
        const expiresAt = now + remainingSeconds * 1000;
        const authCtx = this.enrichOmadaContext({ ...ctx, clientMac: mac }, voucher);

        // Authorize on Omada first so we don't burn a voucher if Omada fails
        const omadaRes = await this.omada.authorizeClient(authCtx, remainingSeconds);
        if (omadaRes?.apMac) authCtx.apMac = omadaRes.apMac;
        if (omadaRes?.ssidName) authCtx.ssidName = omadaRes.ssidName;
        if (omadaRes?.radioId !== undefined) authCtx.radioId = omadaRes.radioId;

        const upd = this.db.prepare(`
          UPDATE vouchers
          SET status = 'active',
              assigned_mac = ?,
              last_ip = COALESCE(?, last_ip),
              ap_mac = COALESCE(?, ap_mac),
              gateway_mac = COALESCE(?, gateway_mac),
              ssid_name = COALESCE(?, ssid_name),
              radio_id = COALESCE(?, radio_id),
              vid = COALESCE(?, vid),
              site = COALESCE(?, site),
              activated_at = ?,
              expires_at = ?,
              paused_at = NULL,
              remaining_seconds = ?
          WHERE code = ? AND status = 'unused' AND (assigned_mac IS NULL OR assigned_mac = ?)
        `).run(
          mac,
          authCtx.clientIp || null,
          authCtx.apMac || null,
          authCtx.gatewayMac || null,
          authCtx.ssidName || null,
          authCtx.radioId !== undefined && authCtx.radioId !== '' ? Number(authCtx.radioId) : null,
          authCtx.vid !== undefined && authCtx.vid !== '' ? Number(authCtx.vid) : null,
          authCtx.site || null,
          now,
          expiresAt,
          remainingSeconds,
          voucher.code,
          mac
        );

        if (upd.changes !== 1) {
          throw Object.assign(new Error('This voucher was already claimed by another device.'), { statusCode: 409 });
        }

        this.db.prepare(`
          INSERT INTO pause_logs (voucher_code, client_mac, action, paused_duration_seconds, added_seconds, remaining_seconds, new_expires_at, created_at)
          VALUES (?, ?, 'activate', 0, 0, ?, ?, ?)
        `).run(voucher.code, mac, remainingSeconds, expiresAt, now);

        const stampRes = this.awardSukiStamp(mac, voucher.code, voucher.price_php, Boolean(voucher.is_gift), now);
        let msg = `Connected! ${formatDuration(remainingSeconds)} Wi-Fi activated.`;
        if (stampRes.awarded && stampRes.suki?.enabled) {
          msg += stampRes.suki.canClaim
            ? ` Suki Card FULL (${stampRes.suki.stamps}/${stampRes.suki.targetStamps}) — tap Claim FREE Bonus!`
            : ` Suki Stamp ${stampRes.suki.stamps}/${stampRes.suki.targetStamps}!`;
        }

        return {
          action: 'activated',
          message: msg,
          session: this.getClientSession(mac),
          suki: stampRes.suki,
          sukiStampAwarded: stampRes.awarded,
          omada: omadaRes
        };
      });
    });
  }

  /**
   * Pause an active session:
   * - Records pausedAt + exact remainingSeconds
   * - Unauthorizes client on Omada so internet stops while paused
   */
  async pauseSession(ctx) {
    const mac = normalizeMac(ctx.clientMac);
    if (!mac) throw Object.assign(new Error('Missing or invalid client MAC address.'), { statusCode: 400 });
    return this.withLock(`mac:${mac}`, () => this._pauseSessionUnlocked({ ...ctx, clientMac: mac }));
  }

  async _pauseSessionUnlocked(ctx) {
    const mac = ctx.clientMac;
    const now = Date.now();
    this.expireStaleSessions(now);

    const voucher = this.db
      .prepare(`SELECT * FROM vouchers WHERE assigned_mac = ? AND status = 'active' ORDER BY activated_at DESC LIMIT 1`)
      .get(mac);

    if (!voucher) {
      throw Object.assign(new Error('No active Wi-Fi session found to pause.'), { statusCode: 404 });
    }

    const settings = getSettings(this.db);
    if (!ctx.adminOverride && !this.canVoucherPause(voucher, settings)) {
      throw Object.assign(
        new Error(`Pause & Resume is available on ₱${settings.minPausePricePhp}+ plans. Add a ₱${settings.minPausePricePhp}+ voucher to unlock Pause!`),
        { statusCode: 403 }
      );
    }
    if (settings.maxPausesPerVoucher > 0 && voucher.pause_count >= settings.maxPausesPerVoucher) {
      throw Object.assign(
        new Error(`Maximum pause limit (${settings.maxPausesPerVoucher}) reached for this voucher.`),
        { statusCode: 403 }
      );
    }

    const remainingMs = (voucher.expires_at || 0) - now;
    if (remainingMs <= 1000) {
      this.db.prepare(`UPDATE vouchers SET status = 'expired', remaining_seconds = 0 WHERE code = ?`).run(voucher.code);
      throw Object.assign(new Error('Your voucher time has already expired.'), { statusCode: 410 });
    }

    const remainingSeconds = Math.ceil(remainingMs / 1000);
    const omadaCtx = this.mergeStoredContext(voucher, { ...ctx, clientMac: mac });

    // Unauthorize on Omada so internet is paused immediately
    const omadaRes = await this.omada.unauthorizeClient(omadaCtx);

    const upd = this.db.prepare(`
      UPDATE vouchers
      SET status = 'paused',
          last_ip = COALESCE(?, last_ip),
          paused_at = ?,
          remaining_seconds = ?,
          pause_count = pause_count + 1
      WHERE code = ? AND status = 'active'
    `).run(ctx.clientIp || null, now, remainingSeconds, voucher.code);

    if (upd.changes !== 1) {
      throw Object.assign(new Error('Session state changed while pausing. Please refresh.'), { statusCode: 409 });
    }

    this.db.prepare(`
      INSERT INTO pause_logs (voucher_code, client_mac, action, paused_duration_seconds, added_seconds, remaining_seconds, new_expires_at, created_at)
      VALUES (?, ?, 'pause', 0, 0, ?, ?, ?)
    `).run(voucher.code, mac, remainingSeconds, voucher.expires_at, now);

    return {
      action: 'paused',
      message: `Time paused with ${formatDuration(remainingSeconds)} remaining.`,
      session: this.getClientSession(mac),
      omada: omadaRes
    };
  }

  /**
   * Resume a paused session:
   * - Calculates exact pausedDurationMs = now - paused_at
   * - Adds pausedDurationMs directly onto expires_at (newExpiresAt = expires_at + pausedDurationMs)
   * - Re-authorizes client on Omada for their restored remaining time!
   */
  async resumeSession(ctx) {
    const mac = normalizeMac(ctx.clientMac);
    if (!mac) throw Object.assign(new Error('Missing or invalid client MAC address.'), { statusCode: 400 });
    return this.withLock(`mac:${mac}`, () => this._resumeSessionUnlocked({ ...ctx, clientMac: mac }));
  }

  async _resumeSessionUnlocked(ctx) {
    const mac = ctx.clientMac;
    const now = Date.now();
    const voucher = this.db
      .prepare(`SELECT * FROM vouchers WHERE assigned_mac = ? AND status = 'paused' ORDER BY activated_at DESC LIMIT 1`)
      .get(mac);

    if (!voucher) {
      throw Object.assign(new Error('No paused Wi-Fi session found to resume.'), { statusCode: 404 });
    }

    if (voucher.valid_until && isPastValidDate(voucher.valid_until)) {
      this.db.prepare(`UPDATE vouchers SET status = 'expired', remaining_seconds = 0 WHERE code = ?`).run(voucher.code);
      throw Object.assign(new Error('This voucher validity window has ended.'), { statusCode: 410 });
    }

    const pausedAt = voucher.paused_at || now;
    const pausedDurationMs = Math.max(0, now - pausedAt);
    const settings = getSettings(this.db);
    if (settings.maxPauseHoldDays > 0 && pausedDurationMs > settings.maxPauseHoldDays * 86400 * 1000) {
      this.db.prepare(`UPDATE vouchers SET status = 'expired', remaining_seconds = 0, paused_at = NULL WHERE code = ?`).run(voucher.code);
      this.db.prepare(`
        INSERT INTO pause_logs (voucher_code, client_mac, action, paused_duration_seconds, added_seconds, remaining_seconds, new_expires_at, created_at)
        VALUES (?, ?, 'pause_expire', ?, 0, 0, NULL, ?)
      `).run(voucher.code, mac, Math.floor(pausedDurationMs / 1000), now);
      throw Object.assign(
        new Error(`This voucher expired because it stayed paused for over ${settings.maxPauseHoldDays} day(s).`),
        { statusCode: 410 }
      );
    }
    const addedSeconds = Math.floor(pausedDurationMs / 1000);

    // Core mechanic: add exact paused duration onto original expiration timestamp!
    const oldExpiresAt = voucher.expires_at || (pausedAt + voucher.remaining_seconds * 1000);
    const newExpiresAt = oldExpiresAt + pausedDurationMs;
    const remainingSeconds = Math.max(1, Math.ceil((newExpiresAt - now) / 1000));

    const omadaCtx = this.mergeStoredContext(voucher, { ...ctx, clientMac: mac });
    const omadaRes = await this.omada.authorizeClient(omadaCtx, remainingSeconds);
    if (omadaRes?.apMac) omadaCtx.apMac = omadaRes.apMac;
    if (omadaRes?.ssidName) omadaCtx.ssidName = omadaRes.ssidName;
    if (omadaRes?.radioId !== undefined) omadaCtx.radioId = omadaRes.radioId;

    const upd = this.db.prepare(`
      UPDATE vouchers
      SET status = 'active',
          last_ip = COALESCE(?, last_ip),
          ap_mac = COALESCE(?, ap_mac),
          ssid_name = COALESCE(?, ssid_name),
          radio_id = COALESCE(?, radio_id),
          site = COALESCE(?, site),
          expires_at = ?,
          paused_at = NULL,
          remaining_seconds = ?,
          total_paused_seconds = total_paused_seconds + ?
      WHERE code = ? AND status = 'paused'
    `).run(
      ctx.clientIp || null,
      omadaCtx.apMac || null,
      omadaCtx.ssidName || null,
      omadaCtx.radioId !== undefined && omadaCtx.radioId !== '' ? Number(omadaCtx.radioId) : null,
      omadaCtx.site || null,
      newExpiresAt,
      remainingSeconds,
      addedSeconds,
      voucher.code
    );

    if (upd.changes !== 1) {
      throw Object.assign(new Error('Session state changed while resuming. Please refresh.'), { statusCode: 409 });
    }

    this.db.prepare(`
      INSERT INTO pause_logs (voucher_code, client_mac, action, paused_duration_seconds, added_seconds, remaining_seconds, new_expires_at, created_at)
      VALUES (?, ?, 'resume', ?, ?, ?, ?, ?)
    `).run(voucher.code, mac, addedSeconds, addedSeconds, remainingSeconds, newExpiresAt, now);

    return {
      action: 'resumed',
      addedSeconds,
      pausedDurationSeconds: addedSeconds,
      newExpiresAt,
      message: 'Resumed! Your Wi-Fi session is active again.',
      session: this.getClientSession(mac),
      omada: omadaRes
    };
  }

  /**
   * Top-Up / Stack a new unused voucher directly onto an active or paused session
   * so customers don't have to wait until 00:00:00 before adding more time.
   */
  async topUpVoucher(rawCode, ctx) {
    const code = String(rawCode || '').trim();
    const mac = normalizeMac(ctx.clientMac);
    if (!code) throw Object.assign(new Error('Please enter a voucher code to add.'), { statusCode: 400 });
    if (!mac) throw Object.assign(new Error('Missing or invalid client MAC address.'), { statusCode: 400 });

    const existingSession = this.getClientSession(mac);
    if (!existingSession) {
      return this.redeemVoucher(code, ctx);
    }

    return this.withLock(`mac:${mac}`, async () => {
      const now = Date.now();
      this.expireStaleSessions(now);

      const current = this.db
        .prepare(`SELECT * FROM vouchers WHERE assigned_mac = ? AND status IN ('active', 'paused') ORDER BY activated_at DESC LIMIT 1`)
        .get(mac);
      if (!current) {
        throw Object.assign(new Error('Your previous session expired. Please connect with your new voucher normally.'), { statusCode: 409 });
      }

      let topup = this.db.prepare('SELECT * FROM vouchers WHERE code = ?').get(code);
      if (!topup) {
        topup = this.db.prepare('SELECT * FROM vouchers WHERE UPPER(code) = UPPER(?)').get(code);
      }
      if (!topup) {
        throw Object.assign(new Error('Voucher code is incorrect.'), { statusCode: 404 });
      }
      if (topup.code === current.code) {
        throw Object.assign(new Error('This voucher is already active on your device.'), { statusCode: 409 });
      }
      if (topup.valid_until && isPastValidDate(topup.valid_until)) {
        this.db.prepare(`UPDATE vouchers SET status = 'expired', remaining_seconds = 0 WHERE code = ?`).run(topup.code);
        throw Object.assign(new Error('This voucher has expired.'), { statusCode: 410 });
      }
      if (topup.assigned_mac && topup.assigned_mac !== mac) {
        this.recordAlert({
          alertType: topup.is_gift ? 'double_gift_attempt' : 'voucher_share_attempt',
          voucherCode: topup.code,
          ownerMac: topup.assigned_mac,
          clientMac: mac,
          clientIp: ctx.clientIp || '',
          message: topup.is_gift
            ? `Double gift / sharing attempt: device ${mac} tried topping up with gift ${topup.code} reserved for ${topup.assigned_mac}.`
            : `Different device (${mac}) tried to top-up with voucher ${topup.code} owned by ${topup.assigned_mac} (${topup.status}).`
        });
        this.db.prepare(`
          INSERT INTO pause_logs (voucher_code, client_mac, action, paused_duration_seconds, added_seconds, remaining_seconds, new_expires_at, created_at)
          VALUES (?, ?, ?, 0, 0, ?, NULL, ?)
        `).run(topup.code, mac, topup.is_gift ? 'double_gift' : 'share_blocked', topup.remaining_seconds || 0, now);
        throw Object.assign(new Error('This voucher is already bound to another device.'), { statusCode: 403 });
      }
      if (topup.is_gift) {
        const prevClaim = this.db
          .prepare('SELECT voucher_code FROM gift_claims WHERE client_mac = ? AND voucher_code != ? LIMIT 1')
          .get(mac, topup.code);
        const prevGiftVoucher = prevClaim
          ? { code: prevClaim.voucher_code }
          : this.db
              .prepare('SELECT code FROM vouchers WHERE assigned_mac = ? AND is_gift = 1 AND code != ? LIMIT 1')
              .get(mac, topup.code);
        if (prevGiftVoucher) {
          this.recordAlert({
            alertType: 'double_gift_attempt',
            voucherCode: topup.code,
            ownerMac: mac,
            clientMac: mac,
            clientIp: ctx.clientIp || '',
            message: `Double gift top-up attempt: device ${mac} already had gift ${prevGiftVoucher.code} and tried stacking a 2nd gift (${topup.code}).`
          });
          this.db.prepare(`
            INSERT INTO pause_logs (voucher_code, client_mac, action, paused_duration_seconds, added_seconds, remaining_seconds, new_expires_at, created_at)
            VALUES (?, ?, 'double_gift', 0, 0, 0, NULL, ?)
          `).run(topup.code, mac, now);
          throw Object.assign(new Error('Only 1 free gift voucher is allowed per device.'), { statusCode: 403 });
        }
      }
      if (topup.status !== 'unused') {
        throw Object.assign(new Error('This voucher has already been used.'), { statusCode: 409 });
      }

      return this.withLock(`code:${topup.code}`, async () => {
        const addedSeconds = topup.duration_seconds;
        const addedMs = addedSeconds * 1000;
        let newExpiresAt;
        let newRemainingSeconds;
        let omadaRes = null;

        if (current.status === 'active') {
          const baseExp = Math.max(now, current.expires_at || now);
          newExpiresAt = baseExp + addedMs;
          newRemainingSeconds = Math.max(1, Math.ceil((newExpiresAt - now) / 1000));
          const omadaCtx = this.mergeStoredContext(current, { ...ctx, clientMac: mac });
          omadaRes = await this.omada.authorizeClient(omadaCtx, newRemainingSeconds);
        } else {
          // Currently paused: extend saved remaining time without unpausing
          newRemainingSeconds = (current.remaining_seconds || 0) + addedSeconds;
          newExpiresAt = (current.expires_at || (now + (current.remaining_seconds || 0) * 1000)) + addedMs;
        }

        this.db.exec('BEGIN IMMEDIATE');
        try {
          const consume = this.db.prepare(`
            UPDATE vouchers
            SET status = 'expired',
                assigned_mac = ?,
                last_ip = COALESCE(?, last_ip),
                activated_at = ?,
                expires_at = ?,
                remaining_seconds = 0,
                note = CASE WHEN note = '' THEN ? ELSE note || ' · ' || ? END
            WHERE code = ? AND status = 'unused' AND (assigned_mac IS NULL OR assigned_mac = ?)
          `).run(
            mac,
            ctx.clientIp || null,
            now,
            now,
            `Stacked onto ${current.code}`,
            `Stacked onto ${current.code}`,
            topup.code,
            mac
          );

          if (consume.changes !== 1) {
            this.db.exec('ROLLBACK');
            throw Object.assign(new Error('This voucher was already used.'), { statusCode: 409 });
          }

          const settings = getSettings(this.db);
          const unlocksPause = settings.minPausePricePhp > 0 && Number(topup.price_php || 0) >= settings.minPausePricePhp;
          this.db.prepare(`
            UPDATE vouchers
            SET duration_seconds = duration_seconds + ?,
                remaining_seconds = ?,
                expires_at = ?,
                pause_allowed = CASE WHEN ? = 1 THEN 1 ELSE pause_allowed END,
                last_ip = COALESCE(?, last_ip)
            WHERE code = ?
          `).run(addedSeconds, newRemainingSeconds, newExpiresAt, unlocksPause ? 1 : 0, ctx.clientIp || null, current.code);

          this.db.prepare(`
            INSERT INTO pause_logs (voucher_code, client_mac, action, paused_duration_seconds, added_seconds, remaining_seconds, new_expires_at, created_at)
            VALUES (?, ?, 'topup', 0, ?, ?, ?, ?)
          `).run(`${current.code}+${topup.code}`, mac, addedSeconds, newRemainingSeconds, newExpiresAt, now);

          this.db.exec('COMMIT');
        } catch (err) {
          try { this.db.exec('ROLLBACK'); } catch {}
          throw err;
        }

        const stampRes = this.awardSukiStamp(mac, topup.code, topup.price_php, Boolean(topup.is_gift), now);
        let msg = `Added ${formatDuration(addedSeconds)} to your remaining Wi-Fi time!`;
        if (stampRes.awarded && stampRes.suki?.enabled) {
          msg += stampRes.suki.canClaim
            ? ` Suki Card FULL (${stampRes.suki.stamps}/${stampRes.suki.targetStamps}) — tap Claim FREE Bonus!`
            : ` Suki Stamp ${stampRes.suki.stamps}/${stampRes.suki.targetStamps}!`;
        }

        return {
          action: 'topup',
          stackedCode: topup.code,
          addedSeconds,
          message: msg,
          session: this.getClientSession(mac),
          suki: stampRes.suki,
          sukiStampAwarded: stampRes.awarded,
          omada: omadaRes
        };
      });
    });
  }

  /**
   * Strict 1-MAC = 1-Gift voucher dispenser (backed by SQLite UNIQUE constraint).
   */
  getGiftStatus(clientMac) {
    const settings = getSettings(this.db);
    const mac = normalizeMac(clientMac);
    const expired = isPastValidDate(settings.giftValidUntil);
    const availableCount = this.db
      .prepare(`
        SELECT COUNT(*) AS n FROM vouchers
        WHERE is_gift = 1 AND status = 'unused' AND assigned_mac IS NULL
          AND code NOT IN (SELECT voucher_code FROM gift_claims)
      `)
      .get().n;

    let claimed = null;
    if (mac) {
      claimed = this.db.prepare('SELECT voucher_code, claimed_at FROM gift_claims WHERE client_mac = ?').get(mac);
    }

    return {
      enabled: settings.giftEnabled && !expired && availableCount > 0 && !claimed,
      giftEnabledSetting: settings.giftEnabled,
      expired,
      validUntil: settings.giftValidUntil,
      label: settings.giftLabel,
      availableCount,
      alreadyClaimed: Boolean(claimed),
      claimedCode: claimed ? claimed.voucher_code : null
    };
  }

  claimGift(clientMac, clientIp = '', enforceIpCap = false) {
    const settings = getSettings(this.db);
    const mac = normalizeMac(clientMac);
    const ip = String(clientIp || '').replace(/^::ffff:/, '').trim();
    if (!mac) throw Object.assign(new Error('Missing or invalid client MAC address.'), { statusCode: 400 });
    if (!settings.giftEnabled) throw Object.assign(new Error('Holiday gift promo is currently disabled.'), { statusCode: 403 });
    if (isPastValidDate(settings.giftValidUntil)) {
      throw Object.assign(new Error('The holiday gift promo has ended.'), { statusCode: 410 });
    }

    // Strict 1-MAC = 1-Gift check
    const existing = this.db.prepare('SELECT voucher_code, claimed_at FROM gift_claims WHERE client_mac = ?').get(mac);
    if (existing) {
      // Flag deliberate repeat gift claim attempts (ignore accidental double-taps within 15s)
      if (Date.now() - (existing.claimed_at || 0) > 15000) {
        this.recordAlert({
          alertType: 'double_gift_attempt',
          voucherCode: existing.voucher_code,
          ownerMac: mac,
          clientMac: mac,
          clientIp: ip,
          message: `Double gift claim attempt: device ${mac} already claimed ${existing.voucher_code} and tried claiming another free gift.`
        });
        this.db.prepare(`
          INSERT INTO pause_logs (voucher_code, client_mac, action, paused_duration_seconds, added_seconds, remaining_seconds, new_expires_at, created_at)
          VALUES (?, ?, 'double_gift', 0, 0, 0, NULL, ?)
        `).run(existing.voucher_code, mac, Date.now());
      }
      return {
        alreadyClaimed: true,
        code: existing.voucher_code,
        label: settings.giftLabel,
        validUntil: settings.giftValidUntil,
        message: 'You already claimed your 1 holiday gift for this device.'
      };
    }

    // In live mode, block rapid MAC-randomization repeat claims from the same LAN IP within 24 hours
    if (enforceIpCap && ip && ip !== '127.0.0.1' && ip !== '::1') {
      const recentIpClaim = this.db
        .prepare('SELECT client_mac, voucher_code FROM gift_claims WHERE client_ip = ? AND claimed_at >= ? LIMIT 1')
        .get(ip, Date.now() - 24 * 3600 * 1000);
      if (recentIpClaim) {
        this.recordAlert({
          alertType: 'double_gift_attempt',
          voucherCode: recentIpClaim.voucher_code || '',
          ownerMac: recentIpClaim.client_mac || '',
          clientMac: mac,
          clientIp: ip,
          message: `Double gift attempt (same IP ${ip}): device ${mac} tried claiming a 2nd gift within 24h after ${recentIpClaim.client_mac} already claimed ${recentIpClaim.voucher_code}.`
        });
        this.db.prepare(`
          INSERT INTO pause_logs (voucher_code, client_mac, action, paused_duration_seconds, added_seconds, remaining_seconds, new_expires_at, created_at)
          VALUES (?, ?, 'double_gift', 0, 0, 0, NULL, ?)
        `).run(recentIpClaim.voucher_code || 'GIFT', mac, Date.now());
        throw Object.assign(
          new Error('A holiday gift has already been claimed from this connection today.'),
          { statusCode: 429 }
        );
      }
    }

    // Atomically reserve 1 unused gift voucher for this MAC
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const nextGift = this.db
        .prepare(`
          SELECT code, duration_seconds FROM vouchers
          WHERE is_gift = 1 AND status = 'unused' AND assigned_mac IS NULL
            AND code NOT IN (SELECT voucher_code FROM gift_claims)
          ORDER BY created_at ASC, code ASC LIMIT 1
        `)
        .get();

      if (!nextGift) {
        this.db.exec('ROLLBACK');
        throw Object.assign(new Error('All holiday gift vouchers have been claimed! Happy Holidays!'), { statusCode: 410 });
      }

      const now = Date.now();
      this.db
        .prepare('INSERT INTO gift_claims (client_mac, voucher_code, claimed_at, client_ip) VALUES (?, ?, ?, ?)')
        .run(mac, nextGift.code, now, ip || null);
      this.db.prepare('UPDATE vouchers SET assigned_mac = ? WHERE code = ?').run(mac, nextGift.code);
      this.db.exec('COMMIT');

      return {
        alreadyClaimed: false,
        code: nextGift.code,
        durationSeconds: nextGift.duration_seconds,
        label: settings.giftLabel,
        validUntil: settings.giftValidUntil,
        message: 'Congratulations! Here is your exclusive holiday gift voucher.'
      };
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw err;
    }
  }

  /**
   * Check whether a device MAC has EVER connected / used any voucher, gift, trial, or stamp before.
   * Ensures the First-Time Free Trial is strictly limited to genuinely brand-new devices.
   */
  hasDeviceHistory(rawMac) {
    const mac = normalizeMac(rawMac);
    if (!mac) return true;
    if (this.db.prepare('SELECT 1 FROM trial_claims WHERE client_mac = ? LIMIT 1').get(mac)) return true;
    if (this.db.prepare('SELECT 1 FROM vouchers WHERE assigned_mac = ? LIMIT 1').get(mac)) return true;
    if (this.db.prepare('SELECT 1 FROM pause_logs WHERE client_mac = ? LIMIT 1').get(mac)) return true;
    if (this.db.prepare('SELECT 1 FROM gift_claims WHERE client_mac = ? LIMIT 1').get(mac)) return true;
    if (this.db.prepare('SELECT 1 FROM suki_stamps WHERE client_mac = ? LIMIT 1').get(mac)) return true;
    return false;
  }

  /**
   * Check eligibility for the First-Time Free Trial (brand-new devices only).
   */
  getTrialStatus(clientMac, clientIp = '', enforceIpCap = false) {
    const settings = getSettings(this.db);
    const mac = normalizeMac(clientMac);
    const ip = String(clientIp || '').replace(/^::ffff:/, '').trim();
    const base = {
      enabled: settings.trialEnabled,
      minutes: settings.trialMinutes,
      eligible: false,
      reason: 'disabled'
    };
    if (!settings.trialEnabled) return base;
    if (!mac) return { ...base, reason: 'no_mac' };
    if (this.hasDeviceHistory(mac)) return { ...base, reason: 'existing_device' };

    if (enforceIpCap && ip && ip !== '127.0.0.1' && ip !== '::1') {
      const recentIp = this.db
        .prepare('SELECT 1 FROM trial_claims WHERE client_ip = ? AND claimed_at >= ? LIMIT 1')
        .get(ip, Date.now() - 24 * 3600 * 1000);
      if (recentIp) return { ...base, reason: 'ip_used_today' };
    }

    return { ...base, eligible: true, reason: 'eligible' };
  }

  /**
   * Immediately activate a one-time free trial for a brand-new device (never seen before).
   */
  async claimFirstTimeTrial(ctx, enforceIpCap = false) {
    const mac = normalizeMac(ctx.clientMac);
    const ip = String(ctx.clientIp || '').replace(/^::ffff:/, '').trim();
    if (!mac) {
      throw Object.assign(new Error('Could not detect your device MAC address. Please reconnect to Wi-Fi and try again.'), { statusCode: 400 });
    }

    return this.withLock(`mac:${mac}`, async () => {
      const now = Date.now();
      this.expireStaleSessions(now);
      const settings = getSettings(this.db);
      if (!settings.trialEnabled) {
        throw Object.assign(new Error('The first-time free trial is currently disabled.'), { statusCode: 403 });
      }
      if (this.hasDeviceHistory(mac)) {
        throw Object.assign(
          new Error(`The free ${settings.trialMinutes}-minute trial is only available for brand-new first-time devices.`),
          { statusCode: 403 }
        );
      }

      if (enforceIpCap && ip && ip !== '127.0.0.1' && ip !== '::1') {
        const recentIp = this.db
          .prepare('SELECT client_mac, voucher_code FROM trial_claims WHERE client_ip = ? AND claimed_at >= ? LIMIT 1')
          .get(ip, now - 24 * 3600 * 1000);
        if (recentIp) {
          this.recordAlert({
            alertType: 'double_trial_attempt',
            voucherCode: recentIp.voucher_code || '',
            ownerMac: recentIp.client_mac || '',
            clientMac: mac,
            clientIp: ip,
            message: `Repeat trial attempt (same IP ${ip}): device ${mac} tried claiming a 2nd free trial within 24h after ${recentIp.client_mac}.`
          });
          this.db.prepare(`
            INSERT INTO pause_logs (voucher_code, client_mac, action, paused_duration_seconds, added_seconds, remaining_seconds, new_expires_at, created_at)
            VALUES (?, ?, 'double_trial', 0, 0, 0, NULL, ?)
          `).run(recentIp.voucher_code || 'TRIAL', mac, now);
          throw Object.assign(
            new Error('A first-time free trial was already claimed from this connection today.'),
            { statusCode: 429 }
          );
        }
      }

      const trialMinutes = settings.trialMinutes;
      const trialSeconds = trialMinutes * 60;
      const expiresAt = now + trialSeconds * 1000;

      // Generate a unique TRIAL code
      let trialCode = '';
      for (let i = 0; i < 30; i++) {
        const candidate = buildRandomCode('alphanumeric', 6, 'TRIAL');
        if (!this.db.prepare('SELECT 1 FROM vouchers WHERE code = ?').get(candidate)) {
          trialCode = candidate;
          break;
        }
      }
      if (!trialCode) {
        throw Object.assign(new Error('Could not generate a trial session code. Please try again.'), { statusCode: 500 });
      }

      const authCtx = this.enrichOmadaContext({ ...ctx, clientMac: mac });
      const omadaRes = await this.omada.authorizeClient(authCtx, trialSeconds);
      if (omadaRes?.apMac) authCtx.apMac = omadaRes.apMac;
      if (omadaRes?.ssidName) authCtx.ssidName = omadaRes.ssidName;
      if (omadaRes?.radioId !== undefined) authCtx.radioId = omadaRes.radioId;

      this.db.exec('BEGIN IMMEDIATE');
      try {
        if (this.hasDeviceHistory(mac)) {
          this.db.exec('ROLLBACK');
          throw Object.assign(
            new Error(`The free ${trialMinutes}-minute trial is only available for brand-new first-time devices.`),
            { statusCode: 403 }
          );
        }

        this.db.prepare(`
          INSERT INTO vouchers (
            code, duration_seconds, price_php, note, is_gift, status,
            assigned_mac, last_ip, ap_mac, gateway_mac, ssid_name, radio_id, vid, site,
            activated_at, expires_at, paused_at, remaining_seconds,
            total_paused_seconds, pause_count, valid_until, pause_allowed, created_at
          ) VALUES (?, ?, 0, ?, 0, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 0, 0, NULL, 0, ?)
        `).run(
          trialCode,
          trialSeconds,
          `First-Time Free Trial (${trialMinutes}m)`,
          mac,
          ip || null,
          authCtx.apMac || null,
          authCtx.gatewayMac || null,
          authCtx.ssidName || null,
          authCtx.radioId !== undefined && authCtx.radioId !== '' ? Number(authCtx.radioId) : null,
          authCtx.vid !== undefined && authCtx.vid !== '' ? Number(authCtx.vid) : null,
          authCtx.site || null,
          now,
          expiresAt,
          trialSeconds,
          now
        );

        this.db.prepare(`
          INSERT INTO trial_claims (client_mac, voucher_code, claimed_at, client_ip)
          VALUES (?, ?, ?, ?)
        `).run(mac, trialCode, now, ip || null);

        this.db.prepare(`
          INSERT INTO pause_logs (voucher_code, client_mac, action, paused_duration_seconds, added_seconds, remaining_seconds, new_expires_at, created_at)
          VALUES (?, ?, 'trial', 0, ?, ?, ?, ?)
        `).run(trialCode, mac, trialSeconds, trialSeconds, expiresAt, now);

        this.db.exec('COMMIT');
      } catch (err) {
        try { this.db.exec('ROLLBACK'); } catch {}
        throw err;
      }

      return {
        action: 'trial',
        code: trialCode,
        minutes: trialMinutes,
        message: `Welcome to Kendra WiFi! Your free ${trialMinutes}-minute trial is now active.`,
        session: this.getClientSession(mac),
        suki: this.getSukiStatus(mac),
        omada: omadaRes
      };
    });
  }

  /**
   * Read a device's Suki Loyalty Stamp Card progress.
   */
  getSukiStatus(clientMac) {
    const settings = getSettings(this.db);
    const mac = normalizeMac(clientMac);
    const targetStamps = settings.sukiTargetStamps;
    const rewardMinutes = settings.sukiRewardMinutes;
    const minPricePhp = settings.sukiMinPricePhp;

    if (!settings.sukiEnabled) {
      return {
        enabled: false,
        stamps: 0,
        targetStamps,
        rewardMinutes,
        minPricePhp,
        canClaim: false,
        remainingToReward: targetStamps,
        rewardsEarned: 0
      };
    }

    if (!mac) {
      return {
        enabled: true,
        stamps: 0,
        targetStamps,
        rewardMinutes,
        minPricePhp,
        canClaim: false,
        remainingToReward: targetStamps,
        rewardsEarned: 0
      };
    }

    const stamps = this.db
      .prepare('SELECT COUNT(*) AS n FROM suki_stamps WHERE client_mac = ? AND redeemed_reward_id IS NULL')
      .get(mac).n;
    const rewardsEarned = this.db
      .prepare('SELECT COUNT(*) AS n FROM suki_rewards WHERE client_mac = ?')
      .get(mac).n;

    return {
      enabled: true,
      stamps,
      targetStamps,
      rewardMinutes,
      minPricePhp,
      canClaim: stamps >= targetStamps,
      remainingToReward: Math.max(0, targetStamps - stamps),
      rewardsEarned
    };
  }

  /**
   * Award 1 Suki stamp for a paid voucher activation/top-up (UNIQUE on voucher_code prevents duplicates).
   */
  awardSukiStamp(rawMac, voucherCode, pricePhp, isGift = false, now = Date.now()) {
    const settings = getSettings(this.db);
    const mac = normalizeMac(rawMac);
    if (!settings.sukiEnabled || !mac || isGift || Number(pricePhp || 0) < settings.sukiMinPricePhp) {
      return { awarded: false, suki: this.getSukiStatus(mac) };
    }
    const res = this.db.prepare(`
      INSERT OR IGNORE INTO suki_stamps (client_mac, voucher_code, price_php, redeemed_reward_id, created_at)
      VALUES (?, ?, ?, NULL, ?)
    `).run(mac, String(voucherCode || ''), Math.floor(Number(pricePhp || 0)), now);

    return { awarded: res.changes === 1, suki: this.getSukiStatus(mac) };
  }

  /**
   * Redeem a full Suki Stamp Card for free bonus Wi-Fi time:
   * - If the device already has an active/paused session -> extends it directly!
   * - If the device has no active session -> activates a fresh free SUKI reward session immediately!
   */
  async claimSukiReward(ctx) {
    const mac = normalizeMac(ctx.clientMac);
    const ip = String(ctx.clientIp || '').replace(/^::ffff:/, '').trim();
    if (!mac) {
      throw Object.assign(new Error('Could not detect your device MAC address.'), { statusCode: 400 });
    }

    return this.withLock(`mac:${mac}`, async () => {
      const now = Date.now();
      this.expireStaleSessions(now);
      const settings = getSettings(this.db);
      if (!settings.sukiEnabled) {
        throw Object.assign(new Error('Suki Stamp Card rewards are currently disabled.'), { statusCode: 403 });
      }

      const target = settings.sukiTargetStamps;
      const rewardMinutes = settings.sukiRewardMinutes;
      const rewardSeconds = rewardMinutes * 60;
      const rewardMs = rewardSeconds * 1000;

      const stampRows = this.db.prepare(`
        SELECT id FROM suki_stamps
        WHERE client_mac = ? AND redeemed_reward_id IS NULL
        ORDER BY id ASC
        LIMIT ?
      `).all(mac, target);

      if (stampRows.length < target) {
        const need = target - stampRows.length;
        throw Object.assign(
          new Error(`Collect ${need} more paid voucher${need > 1 ? 's' : ''} (₱${settings.sukiMinPricePhp}+) to unlock your free Suki reward!`),
          { statusCode: 400 }
        );
      }

      let rewardCode = '';
      for (let i = 0; i < 30; i++) {
        const candidate = buildRandomCode('alphanumeric', 6, 'SUKI');
        if (
          !this.db.prepare('SELECT 1 FROM vouchers WHERE code = ?').get(candidate) &&
          !this.db.prepare('SELECT 1 FROM suki_rewards WHERE voucher_code = ?').get(candidate)
        ) {
          rewardCode = candidate;
          break;
        }
      }
      if (!rewardCode) {
        throw Object.assign(new Error('Could not generate Suki reward code. Please try again.'), { statusCode: 500 });
      }

      const current = this.db
        .prepare(`SELECT * FROM vouchers WHERE assigned_mac = ? AND status IN ('active', 'paused') ORDER BY activated_at DESC LIMIT 1`)
        .get(mac);

      const stampIds = stampRows.map((r) => r.id);
      const idPlaceholders = stampIds.map(() => '?').join(',');

      if (current) {
        // Extend the customer's existing active or paused session
        let newExpiresAt;
        let newRemainingSeconds;
        let omadaRes = null;

        if (current.status === 'active') {
          newExpiresAt = Math.max(now, current.expires_at || now) + rewardMs;
          newRemainingSeconds = Math.max(1, Math.ceil((newExpiresAt - now) / 1000));
          const omadaCtx = this.mergeStoredContext(current, { ...ctx, clientMac: mac });
          omadaRes = await this.omada.authorizeClient(omadaCtx, newRemainingSeconds);
        } else {
          newRemainingSeconds = Math.max(0, Number(current.remaining_seconds || 0)) + rewardSeconds;
          newExpiresAt = (current.expires_at || (now + (current.remaining_seconds || 0) * 1000)) + rewardMs;
        }

        this.db.exec('BEGIN IMMEDIATE');
        try {
          const ins = this.db.prepare(`
            INSERT INTO suki_rewards (client_mac, voucher_code, stamps_used, reward_minutes, created_at)
            VALUES (?, ?, ?, ?, ?)
          `).run(mac, `${current.code}+${rewardCode}`, target, rewardMinutes, now);
          const rewardId = Number(ins.lastInsertRowid);

          const mark = this.db.prepare(`
            UPDATE suki_stamps
            SET redeemed_reward_id = ?
            WHERE id IN (${idPlaceholders}) AND client_mac = ? AND redeemed_reward_id IS NULL
          `).run(rewardId, ...stampIds, mac);

          if (mark.changes !== target) {
            this.db.exec('ROLLBACK');
            throw Object.assign(new Error('Suki stamps were already redeemed. Please refresh.'), { statusCode: 409 });
          }

          this.db.prepare(`
            UPDATE vouchers
            SET duration_seconds = duration_seconds + ?,
                remaining_seconds = ?,
                expires_at = ?,
                last_ip = COALESCE(?, last_ip)
            WHERE code = ? AND status IN ('active', 'paused')
          `).run(rewardSeconds, newRemainingSeconds, newExpiresAt, ip || null, current.code);

          this.db.prepare(`
            INSERT INTO pause_logs (voucher_code, client_mac, action, paused_duration_seconds, added_seconds, remaining_seconds, new_expires_at, created_at)
            VALUES (?, ?, 'suki_reward', 0, ?, ?, ?, ?)
          `).run(`${current.code}+${rewardCode}`, mac, rewardSeconds, newRemainingSeconds, newExpiresAt, now);

          this.db.exec('COMMIT');
        } catch (err) {
          try { this.db.exec('ROLLBACK'); } catch {}
          throw err;
        }

        return {
          action: 'suki_reward',
          mode: 'extended',
          code: current.code,
          rewardMinutes,
          addedSeconds: rewardSeconds,
          message: `Suki Reward claimed! Added +${formatDuration(rewardSeconds)} FREE Wi-Fi to your session!`,
          session: this.getClientSession(mac),
          suki: this.getSukiStatus(mac),
          omada: omadaRes
        };
      }

      // No active session -> activate a fresh Suki reward session immediately
      const expiresAt = now + rewardMs;
      const authCtx = this.enrichOmadaContext({ ...ctx, clientMac: mac });
      const omadaRes = await this.omada.authorizeClient(authCtx, rewardSeconds);
      if (omadaRes?.apMac) authCtx.apMac = omadaRes.apMac;
      if (omadaRes?.ssidName) authCtx.ssidName = omadaRes.ssidName;
      if (omadaRes?.radioId !== undefined) authCtx.radioId = omadaRes.radioId;

      this.db.exec('BEGIN IMMEDIATE');
      try {
        const ins = this.db.prepare(`
          INSERT INTO suki_rewards (client_mac, voucher_code, stamps_used, reward_minutes, created_at)
          VALUES (?, ?, ?, ?, ?)
        `).run(mac, rewardCode, target, rewardMinutes, now);
        const rewardId = Number(ins.lastInsertRowid);

        const mark = this.db.prepare(`
          UPDATE suki_stamps
          SET redeemed_reward_id = ?
          WHERE id IN (${idPlaceholders}) AND client_mac = ? AND redeemed_reward_id IS NULL
        `).run(rewardId, ...stampIds, mac);

        if (mark.changes !== target) {
          this.db.exec('ROLLBACK');
          throw Object.assign(new Error('Suki stamps were already redeemed. Please refresh.'), { statusCode: 409 });
        }

        this.db.prepare(`
          INSERT INTO vouchers (
            code, duration_seconds, price_php, note, is_gift, status,
            assigned_mac, last_ip, ap_mac, gateway_mac, ssid_name, radio_id, vid, site,
            activated_at, expires_at, paused_at, remaining_seconds,
            total_paused_seconds, pause_count, valid_until, pause_allowed, created_at
          ) VALUES (?, ?, 0, ?, 0, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 0, 0, NULL, NULL, ?)
        `).run(
          rewardCode,
          rewardSeconds,
          `Suki Stamp Reward (${rewardMinutes}m)`,
          mac,
          ip || null,
          authCtx.apMac || null,
          authCtx.gatewayMac || null,
          authCtx.ssidName || null,
          authCtx.radioId !== undefined && authCtx.radioId !== '' ? Number(authCtx.radioId) : null,
          authCtx.vid !== undefined && authCtx.vid !== '' ? Number(authCtx.vid) : null,
          authCtx.site || null,
          now,
          expiresAt,
          rewardSeconds,
          now
        );

        this.db.prepare(`
          INSERT INTO pause_logs (voucher_code, client_mac, action, paused_duration_seconds, added_seconds, remaining_seconds, new_expires_at, created_at)
          VALUES (?, ?, 'suki_reward', 0, ?, ?, ?, ?)
        `).run(rewardCode, mac, rewardSeconds, rewardSeconds, expiresAt, now);

        this.db.exec('COMMIT');
      } catch (err) {
        try { this.db.exec('ROLLBACK'); } catch {}
        throw err;
      }

      return {
        action: 'suki_reward',
        mode: 'activated',
        code: rewardCode,
        rewardMinutes,
        addedSeconds: rewardSeconds,
        message: `Suki Reward claimed! ${formatDuration(rewardSeconds)} FREE Wi-Fi is now active!`,
        session: this.getClientSession(mac),
        suki: this.getSukiStatus(mac),
        omada: omadaRes
      };
    });
  }

  /**
   * Generate a batch of unique voucher codes for Bahay Ni Kendra.
   */
  generateVouchers({
    count = 10,
    durationMinutes = 300,
    pricePhp = 5,
    note = '',
    isGift = false,
    validUntil = null,
    prefix = '',
    codeFormat = 'alphanumeric',
    codeLength
  }) {
    const qty = Math.min(Math.max(1, Number(count) || 1), 100);
    const durationSeconds = Math.max(60, Math.round((Number(durationMinutes) || 60) * 60));
    const price = Math.max(0, Number(pricePhp) || 0);
    const cleanPrefix = String(prefix || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8);
    const format = VALID_CODE_FORMATS.has(String(codeFormat || '').toLowerCase())
      ? String(codeFormat).toLowerCase()
      : 'alphanumeric';
    const rawLen = codeLength !== undefined && codeLength !== null && codeLength !== ''
      ? Number(codeLength)
      : (cleanPrefix ? 6 : 8);
    const length = Math.min(Math.max(4, Number.isFinite(rawLen) ? Math.floor(rawLen) : 8), 12);

    const insert = this.db.prepare(`
      INSERT INTO vouchers (code, duration_seconds, price_php, note, is_gift, status, remaining_seconds, valid_until, created_at)
      VALUES (?, ?, ?, ?, ?, 'unused', ?, ?, ?)
    `);

    const created = [];
    const now = Date.now();
    const maxAttempts = Math.max(500, qty * 50);
    let attempts = 0;

    this.db.exec('BEGIN IMMEDIATE');
    try {
      while (created.length < qty) {
        if (++attempts > maxAttempts) {
          throw Object.assign(new Error('Could not generate enough unique codes. Try a longer code length or different format.'), { statusCode: 409 });
        }
        const code = buildRandomCode(format, length, cleanPrefix);
        const exists = this.db.prepare('SELECT 1 FROM vouchers WHERE UPPER(code) = UPPER(?)').get(code);
        if (exists) continue;
        insert.run(code, durationSeconds, price, note || `${Math.round(durationSeconds / 60)} mins`, isGift ? 1 : 0, durationSeconds, validUntil || null, now);
        created.push({ code, durationSeconds, pricePhp: price, isGift: Boolean(isGift) });
      }
      this.db.exec('COMMIT');
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw err;
    }
    return created;
  }

  /**
   * Counter Quick-Sell: grab 1 undispensed unused voucher matching the plan (so two customers
   * standing in line never receive the same code), or auto-generate 1 fresh code on the spot.
   */
  quickSellVoucher({ minutes = 300, pricePhp = 5, label = '', codeFormat = 'alphanumeric', codeLength, prefix = '' }) {
    const mins = Math.min(Math.max(1, Math.floor(Number(minutes) || 60)), 43200);
    const durationSeconds = mins * 60;
    const price = Math.max(0, Math.floor(Number(pricePhp) || 0));
    const noteText = String(label || '').trim() || `${mins >= 60 && mins % 60 === 0 ? `${mins / 60} hours` : `${mins} mins`} (₱${price})`;
    const now = Date.now();

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db
        .prepare(`
          SELECT code, duration_seconds, price_php, note
          FROM vouchers
          WHERE status = 'unused' AND is_gift = 0 AND assigned_mac IS NULL AND dispensed_at IS NULL
            AND duration_seconds = ? AND price_php = ?
          ORDER BY created_at ASC, code ASC
          LIMIT 1
        `)
        .get(durationSeconds, price);

      if (existing) {
        this.db.prepare('UPDATE vouchers SET dispensed_at = ? WHERE code = ?').run(now, existing.code);
        this.db.exec('COMMIT');
        return {
          reusedStock: true,
          voucher: {
            code: existing.code,
            durationSeconds: existing.duration_seconds,
            pricePhp: existing.price_php,
            note: existing.note || noteText,
            isGift: false
          }
        };
      }
      this.db.exec('ROLLBACK');
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw err;
    }

    // No undispensed stock left for this plan -> generate 1 fresh code and mark it dispensed
    const [fresh] = this.generateVouchers({
      count: 1,
      durationMinutes: mins,
      pricePhp: price,
      note: noteText,
      isGift: false,
      prefix,
      codeFormat,
      codeLength
    });
    this.db.prepare('UPDATE vouchers SET dispensed_at = ? WHERE code = ?').run(now, fresh.code);
    return {
      reusedStock: false,
      voucher: { ...fresh, note: noteText }
    };
  }

  /**
   * Standalone Counter QR Dispenser: strictly pulls 1 unused admin-generated voucher
   * matching the selected plan (price & duration), marking it dispensed so two customers
   * never receive the same QR. Never auto-creates vouchers without admin approval.
   */
  counterDispenseVoucher({ minutes, pricePhp }) {
    const mins = Math.min(Math.max(1, Math.floor(Number(minutes) || 0)), 43200);
    const durationSeconds = mins * 60;
    const price = Math.max(0, Math.floor(Number(pricePhp) || 0));
    const now = Date.now();

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db
        .prepare(`
          SELECT code, duration_seconds, price_php, note
          FROM vouchers
          WHERE status = 'unused' AND is_gift = 0 AND assigned_mac IS NULL AND dispensed_at IS NULL
            AND duration_seconds = ? AND price_php = ?
          ORDER BY created_at ASC, code ASC
          LIMIT 1
        `)
        .get(durationSeconds, price);

      if (!row) {
        this.db.exec('ROLLBACK');
        throw Object.assign(
          new Error(`No unused ₱${price} vouchers left in stock. Generate more in the Admin Dashboard first.`),
          { statusCode: 404 }
        );
      }

      this.db.prepare('UPDATE vouchers SET dispensed_at = ? WHERE code = ?').run(now, row.code);
      this.db.exec('COMMIT');

      return {
        code: row.code,
        durationSeconds: row.duration_seconds,
        pricePhp: row.price_php,
        note: row.note || '',
        dispensedAt: now
      };
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw err;
    }
  }

  /**
   * Return an unused dispensed voucher back to available counter stock (e.g. if customer cancelled).
   */
  counterReleaseVoucher(rawCode) {
    const code = String(rawCode || '').trim();
    if (!code) throw Object.assign(new Error('Voucher code is required.'), { statusCode: 400 });
    const row = this.db.prepare('SELECT code, status, assigned_mac, dispensed_at FROM vouchers WHERE code = ?').get(code);
    if (!row) throw Object.assign(new Error('Voucher not found.'), { statusCode: 404 });
    if (row.status !== 'unused' || row.assigned_mac) {
      throw Object.assign(new Error('Customer already used this voucher — it cannot be returned to stock.'), { statusCode: 409 });
    }
    this.db.prepare('UPDATE vouchers SET dispensed_at = NULL WHERE code = ? AND status = \'unused\'').run(row.code);
    return { ok: true, code: row.code, message: `Returned ${row.code} back to available stock.` };
  }

  /**
   * Read stock counts per plan + any currently dispensed-but-unused pending QR codes.
   */
  counterGetOverview(plans) {
    this.expireStaleSessions();
    const list = Array.isArray(plans) ? plans : [];
    const countStmt = this.db.prepare(`
      SELECT COUNT(*) AS n
      FROM vouchers
      WHERE status = 'unused' AND is_gift = 0 AND assigned_mac IS NULL AND dispensed_at IS NULL
        AND duration_seconds = ? AND price_php = ?
    `);

    const planStock = list.map((p) => {
      const secs = Math.floor(Number(p.minutes) || 0) * 60;
      const price = Math.floor(Number(p.pricePhp) || 0);
      const available = countStmt.get(secs, price).n;
      return {
        label: p.label,
        minutes: p.minutes,
        pricePhp: price,
        available
      };
    });

    const pending = this.db
      .prepare(`
        SELECT code, duration_seconds, price_php, note, dispensed_at
        FROM vouchers
        WHERE status = 'unused' AND is_gift = 0 AND assigned_mac IS NULL AND dispensed_at IS NOT NULL
        ORDER BY dispensed_at DESC
        LIMIT 20
      `)
      .all()
      .map((r) => ({
        code: r.code,
        durationSeconds: r.duration_seconds,
        pricePhp: r.price_php,
        note: r.note || '',
        dispensedAt: r.dispensed_at
      }));

    return { planStock, pending };
  }

  /**
   * Poll live activation status of a displayed QR voucher so the Counter screen
   * automatically celebrates as soon as the customer scans & connects.
   */
  counterGetVoucherStatus(rawCode) {
    const code = String(rawCode || '').trim();
    if (!code) throw Object.assign(new Error('Voucher code is required.'), { statusCode: 400 });
    const row = this.db
      .prepare('SELECT code, status, assigned_mac, activated_at, dispensed_at FROM vouchers WHERE code = ?')
      .get(code);
    if (!row) throw Object.assign(new Error('Voucher not found.'), { statusCode: 404 });
    return {
      code: row.code,
      status: row.status,
      claimed: row.status !== 'unused' || Boolean(row.assigned_mac),
      activatedAt: row.activated_at || null,
      dispensedAt: row.dispensed_at || null
    };
  }

  /**
   * 1-click admin bonus/extend time on an active or paused session (syncs immediately to Omada).
   */
  async adminExtendSession(code, addMinutes) {
    const mins = Math.min(Math.max(1, Math.floor(Number(addMinutes) || 0)), 1440);
    const voucher = this.db.prepare('SELECT * FROM vouchers WHERE code = ?').get(code);
    if (!voucher) throw Object.assign(new Error('Voucher not found.'), { statusCode: 404 });
    if (voucher.status !== 'active' && voucher.status !== 'paused') {
      throw Object.assign(new Error('Only active or paused sessions can be extended.'), { statusCode: 409 });
    }

    const now = Date.now();
    const addedSeconds = mins * 60;
    const addedMs = addedSeconds * 1000;
    let newExpiresAt;
    let newRemainingSeconds;
    let omadaRes = null;

    if (voucher.status === 'active') {
      newExpiresAt = Math.max(now, voucher.expires_at || now) + addedMs;
      newRemainingSeconds = Math.max(1, Math.ceil((newExpiresAt - now) / 1000));
      const omadaCtx = this.mergeStoredContext(voucher, { clientMac: voucher.assigned_mac });
      omadaRes = await this.omada.authorizeClient(omadaCtx, newRemainingSeconds);
    } else {
      newRemainingSeconds = Math.max(0, Number(voucher.remaining_seconds || 0)) + addedSeconds;
      newExpiresAt = (voucher.expires_at || (now + (voucher.remaining_seconds || 0) * 1000)) + addedMs;
    }

    this.db.prepare(`
      UPDATE vouchers
      SET expires_at = ?,
          remaining_seconds = ?,
          duration_seconds = duration_seconds + ?
      WHERE code = ? AND status IN ('active', 'paused')
    `).run(newExpiresAt, newRemainingSeconds, addedSeconds, voucher.code);

    this.db.prepare(`
      INSERT INTO pause_logs (voucher_code, client_mac, action, paused_duration_seconds, added_seconds, remaining_seconds, new_expires_at, created_at)
      VALUES (?, ?, 'extend', 0, ?, ?, ?, ?)
    `).run(voucher.code, voucher.assigned_mac || 'UNKNOWN', addedSeconds, newRemainingSeconds, newExpiresAt, now);

    return {
      ok: true,
      code: voucher.code,
      addedSeconds,
      remainingSeconds: newRemainingSeconds,
      message: `Added +${formatDuration(addedSeconds)} bonus time to ${voucher.code}!`,
      omada: omadaRes
    };
  }

  /**
   * Save or clear a friendly customer nickname for a device MAC address.
   */
  setDeviceNote(rawMac, rawNickname) {
    const mac = normalizeMac(rawMac);
    if (!mac) throw Object.assign(new Error('Invalid device MAC address.'), { statusCode: 400 });
    const nickname = String(rawNickname || '').trim().slice(0, 40);
    if (!nickname) {
      this.db.prepare('DELETE FROM device_notes WHERE client_mac = ?').run(mac);
      return { ok: true, clientMac: mac, nickname: '' };
    }
    this.db.prepare(`
      INSERT INTO device_notes (client_mac, nickname, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(client_mac) DO UPDATE SET nickname = excluded.nickname, updated_at = excluded.updated_at
    `).run(mac, nickname, Date.now());
    return { ok: true, clientMac: mac, nickname };
  }

  async adminUnbindVoucher(code) {
    const voucher = this.db.prepare('SELECT * FROM vouchers WHERE code = ?').get(code);
    if (!voucher) throw Object.assign(new Error('Voucher not found.'), { statusCode: 404 });
    if (voucher.status !== 'active' && voucher.status !== 'paused') {
      throw Object.assign(new Error('Only active or paused sessions can be unbound.'), { statusCode: 409 });
    }

    const now = Date.now();
    const remainingSeconds = voucher.status === 'active'
      ? Math.max(0, Math.ceil(((voucher.expires_at || 0) - now) / 1000))
      : Math.max(0, Number(voucher.remaining_seconds || 0));

    if (remainingSeconds <= 0) {
      this.db.prepare(`UPDATE vouchers SET status = 'expired', remaining_seconds = 0, paused_at = NULL WHERE code = ?`).run(code);
      throw Object.assign(new Error('This voucher has no remaining time left.'), { statusCode: 410 });
    }

    if (voucher.assigned_mac && voucher.status === 'active') {
      try {
        await this.omada.unauthorizeClient(this.mergeStoredContext(voucher, { clientMac: voucher.assigned_mac }));
      } catch {
        // Still proceed to unbind in DB
      }
    }

    this.db.prepare(`
      UPDATE vouchers
      SET status = 'unused',
          assigned_mac = NULL,
          last_ip = NULL,
          activated_at = NULL,
          expires_at = NULL,
          paused_at = NULL,
          duration_seconds = ?,
          remaining_seconds = ?
      WHERE code = ?
    `).run(remainingSeconds, remainingSeconds, code);

    this.db.prepare(`
      INSERT INTO pause_logs (voucher_code, client_mac, action, paused_duration_seconds, added_seconds, remaining_seconds, new_expires_at, created_at)
      VALUES (?, ?, 'unbind', 0, 0, ?, NULL, ?)
    `).run(code, voucher.assigned_mac || 'UNKNOWN', remainingSeconds, now);

    return {
      ok: true,
      code,
      remainingSeconds,
      message: `Unbound ${code} (${formatDuration(remainingSeconds)} preserved). Customer can now re-enter this code on their device.`
    };
  }

  async adminRevokeVoucher(code) {
    const voucher = this.db.prepare('SELECT * FROM vouchers WHERE code = ?').get(code);
    if (!voucher) throw Object.assign(new Error('Voucher not found.'), { statusCode: 404 });

    if (voucher.assigned_mac && voucher.status === 'active') {
      try {
        await this.omada.unauthorizeClient(this.mergeStoredContext(voucher, { clientMac: voucher.assigned_mac }));
      } catch {
        // Still mark expired in DB
      }
    }

    const now = Date.now();
    this.db.prepare(`UPDATE vouchers SET status = 'expired', remaining_seconds = 0, paused_at = NULL WHERE code = ?`).run(code);
    if (voucher.assigned_mac) {
      this.db.prepare(`
        INSERT INTO pause_logs (voucher_code, client_mac, action, paused_duration_seconds, added_seconds, remaining_seconds, new_expires_at, created_at)
        VALUES (?, ?, 'revoke', 0, 0, 0, NULL, ?)
      `).run(code, voucher.assigned_mac, now);
    }
    return { ok: true, code };
  }

  saveClientContext(code, ctx) {
    this.db.prepare(`
      UPDATE vouchers
      SET last_ip = COALESCE(?, last_ip),
          ap_mac = COALESCE(?, ap_mac),
          gateway_mac = COALESCE(?, gateway_mac),
          ssid_name = COALESCE(?, ssid_name),
          radio_id = COALESCE(?, radio_id),
          vid = COALESCE(?, vid),
          site = COALESCE(?, site)
      WHERE code = ?
    `).run(
      ctx.clientIp || null,
      ctx.apMac || null,
      ctx.gatewayMac || null,
      ctx.ssidName || null,
      ctx.radioId !== undefined && ctx.radioId !== '' ? Number(ctx.radioId) : null,
      ctx.vid !== undefined && ctx.vid !== '' ? Number(ctx.vid) : null,
      ctx.site || null,
      code
    );
  }

  mergeStoredContext(voucher, incoming) {
    return this.enrichOmadaContext(incoming, voucher);
  }

  /**
   * Submit a direct message or feedback from a customer device (works even offline before login).
   */
  submitCustomerMessage({ clientMac = '', clientIp = '', senderName = '', category = 'feedback', rating = 0, message = '' }) {
    const cleanMessage = String(message || '').replace(/\r\n/g, '\n').trim();
    if (cleanMessage.length < 2) {
      throw Object.assign(new Error('Please enter a short message (at least 2 characters).'), { statusCode: 400 });
    }
    if (cleanMessage.length > 400) {
      throw Object.assign(new Error('Message is too long (maximum 400 characters).'), { statusCode: 400 });
    }

    const mac = normalizeMac(clientMac || '');
    const ip = String(clientIp || '').replace(/^::ffff:/, '').trim();
    const cat = VALID_MESSAGE_CATEGORIES.has(String(category || '').toLowerCase())
      ? String(category).toLowerCase()
      : 'feedback';
    const stars = Math.min(Math.max(0, Math.floor(Number(rating) || 0)), 5);
    let cleanName = String(senderName || '').trim().slice(0, 40);
    if (!cleanName && mac) {
      const noteRow = this.db.prepare('SELECT nickname FROM device_notes WHERE client_mac = ?').get(mac);
      if (noteRow && noteRow.nickname) cleanName = String(noteRow.nickname).trim().slice(0, 40);
    }

    let voucherCode = '';
    if (mac) {
      const sess = this.db
        .prepare(`SELECT code FROM vouchers WHERE assigned_mac = ? AND status IN ('active', 'paused') ORDER BY activated_at DESC LIMIT 1`)
        .get(mac);
      if (sess) voucherCode = sess.code;
    }

    const now = Date.now();
    const ins = this.db.prepare(`
      INSERT INTO customer_messages (
        client_mac, client_ip, voucher_code, sender_name, category, rating,
        message, admin_reply, replied_at, is_read, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, '', NULL, 0, ?)
    `).run(mac, ip, voucherCode, cleanName, cat, stars, cleanMessage, now);

    // Keep storage tidy: auto-prune beyond latest 300 messages
    this.db.prepare(`
      DELETE FROM customer_messages
      WHERE id NOT IN (SELECT id FROM customer_messages ORDER BY id DESC LIMIT 300)
    `).run();

    const id = Number(ins.lastInsertRowid);
    const thread = this.getClientMessages(mac, ip);
    return {
      ok: true,
      id,
      message: 'Message sent to Admin! You can check back here for a reply.',
      item: thread.messages.find((m) => m.id === id) || null,
      messages: thread.messages,
      latestReplyAt: thread.latestReplyAt
    };
  }

  /**
   * Fetch this device's own message history + Admin replies (never leaks other customers' messages).
   */
  getClientMessages(clientMac = '', clientIp = '') {
    const mac = normalizeMac(clientMac || '');
    const ip = String(clientIp || '').replace(/^::ffff:/, '').trim();
    let rows = [];
    if (mac) {
      rows = this.db.prepare(`
        SELECT id, sender_name, category, rating, message, admin_reply, replied_at, created_at
        FROM customer_messages
        WHERE client_mac = ?
        ORDER BY id DESC
        LIMIT 15
      `).all(mac);
    } else if (ip) {
      rows = this.db.prepare(`
        SELECT id, sender_name, category, rating, message, admin_reply, replied_at, created_at
        FROM customer_messages
        WHERE client_mac = '' AND client_ip = ?
        ORDER BY id DESC
        LIMIT 15
      `).all(ip);
    }
    let latestReplyAt = 0;
    const messages = rows.map((r) => {
      const repAt = Number(r.replied_at || 0);
      if (repAt > latestReplyAt) latestReplyAt = repAt;
      return {
        id: r.id,
        senderName: r.sender_name || '',
        category: r.category || 'feedback',
        rating: Number(r.rating || 0),
        message: r.message || '',
        adminReply: r.admin_reply || '',
        repliedAt: repAt || null,
        createdAt: r.created_at
      };
    });
    return { messages, latestReplyAt };
  }

  /**
   * Lightweight summary for `/api/portal/state` so the Message Admin button can highlight new Admin replies.
   */
  getClientInboxSummary(clientMac = '', clientIp = '') {
    const mac = normalizeMac(clientMac || '');
    const ip = String(clientIp || '').replace(/^::ffff:/, '').trim();
    let row = null;
    if (mac) {
      row = this.db.prepare(`
        SELECT COUNT(*) AS total, COALESCE(MAX(replied_at), 0) AS latestReplyAt
        FROM customer_messages
        WHERE client_mac = ?
      `).get(mac);
    } else if (ip) {
      row = this.db.prepare(`
        SELECT COUNT(*) AS total, COALESCE(MAX(replied_at), 0) AS latestReplyAt
        FROM customer_messages
        WHERE client_mac = '' AND client_ip = ?
      `).get(ip);
    }
    return {
      totalCount: Number(row?.total || 0),
      latestReplyAt: Number(row?.latestReplyAt || 0)
    };
  }

  replyCustomerMessage(id, rawReply) {
    const msgId = Math.floor(Number(id) || 0);
    if (!msgId) throw Object.assign(new Error('Invalid message ID.'), { statusCode: 400 });
    const reply = String(rawReply || '').replace(/\r\n/g, '\n').trim();
    if (!reply) throw Object.assign(new Error('Please type a reply message.'), { statusCode: 400 });
    if (reply.length > 400) throw Object.assign(new Error('Reply is too long (maximum 400 characters).'), { statusCode: 400 });

    const now = Date.now();
    const upd = this.db.prepare(`
      UPDATE customer_messages
      SET admin_reply = ?, replied_at = ?, is_read = 1
      WHERE id = ?
    `).run(reply, now, msgId);
    if (upd.changes !== 1) {
      throw Object.assign(new Error('Customer message not found.'), { statusCode: 404 });
    }
    const unreadMessageCount = this.db.prepare('SELECT COUNT(*) AS n FROM customer_messages WHERE is_read = 0').get().n;
    return { ok: true, id: msgId, adminReply: reply, repliedAt: now, unreadMessageCount };
  }

  markMessagesRead(id = null) {
    if (id !== null && id !== undefined && id !== '') {
      this.db.prepare('UPDATE customer_messages SET is_read = 1 WHERE id = ?').run(Number(id));
    } else {
      this.db.prepare('UPDATE customer_messages SET is_read = 1 WHERE is_read = 0').run();
    }
    const unreadMessageCount = this.db.prepare('SELECT COUNT(*) AS n FROM customer_messages WHERE is_read = 0').get().n;
    return { ok: true, unreadMessageCount };
  }

  deleteCustomerMessage(id) {
    const msgId = Math.floor(Number(id) || 0);
    if (!msgId) throw Object.assign(new Error('Invalid message ID.'), { statusCode: 400 });
    const del = this.db.prepare('DELETE FROM customer_messages WHERE id = ?').run(msgId);
    if (del.changes !== 1) {
      throw Object.assign(new Error('Customer message not found.'), { statusCode: 404 });
    }
    const unreadMessageCount = this.db.prepare('SELECT COUNT(*) AS n FROM customer_messages WHERE is_read = 0').get().n;
    return { ok: true, id: msgId, unreadMessageCount };
  }
}
