import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const INITIAL_GIFT_CODES = [
  'kYaqVZty', 'qdFhGLjn', 'bGBwBeeK', 'TpdBfKBp', 'uTpNErLv',
  'yNzDWqkZ', 'PWiaxiJz', 'GiPqgacD', 'dhzUdeLy', 'BQBwtpNp',
  'fSSxiEFE', 'HFKbJExY', 'cFxweNxw', 'BEzytwjC', 'eQWTRerg',
  'JtjRgCQC', 'uZjguLHZ', 'nDePsPZU', 'yTAYyfDj', 'ySwNqnjN',
  'zKzNcufq', 'ygxfbgTu', 'HgukitMA', 'exeEUAur', 'yQNuiABc'
];

export const DEFAULT_PLANS = [
  { label: '5 hours', minutes: 300, pricePhp: 5 },
  { label: '10 hours', minutes: 600, pricePhp: 10 },
  { label: '15 hours', minutes: 900, pricePhp: 15 },
  { label: '20 hours', minutes: 1200, pricePhp: 20 }
];

export function sanitizePlans(raw) {
  let list = raw;
  if (typeof raw === 'string') {
    try { list = JSON.parse(raw); } catch { return DEFAULT_PLANS.map((p) => ({ ...p })); }
  }
  if (!Array.isArray(list) || !list.length) {
    return DEFAULT_PLANS.map((p) => ({ ...p }));
  }
  const clean = [];
  for (const item of list.slice(0, 8)) {
    const minutes = Math.min(Math.max(1, Math.floor(Number(item?.minutes) || 0)), 43200);
    const pricePhp = Math.min(Math.max(0, Math.floor(Number(item?.pricePhp) || 0)), 99999);
    const fallbackLabel = minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60} hours` : `${minutes} mins`;
    const label = String(item?.label || '').trim().slice(0, 30) || fallbackLabel;
    clean.push({ label, minutes, pricePhp });
  }
  return clean.length ? clean : DEFAULT_PLANS.map((p) => ({ ...p }));
}

const DEMO_VOUCHERS = [
  { code: 'DEMO5H', duration: 5 * 3600, price: 5, note: '5 Hours (Demo)' },
  { code: 'DEMO10H', duration: 10 * 3600, price: 10, note: '10 Hours (Demo)' },
  { code: 'DEMO15H', duration: 15 * 3600, price: 15, note: '15 Hours (Demo)' },
  { code: 'DEMO20H', duration: 20 * 3600, price: 20, note: '20 Hours (Demo)' },
  { code: 'TEST2M', duration: 2 * 60, price: 0, note: '2 Minutes Quick Test' }
];

export function initDatabase(dbPath, defaultTheme = 'christmas-newyear', { seedDemo = true } = {}) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vouchers (
      code TEXT PRIMARY KEY,
      duration_seconds INTEGER NOT NULL,
      price_php INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      is_gift INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'unused',
      assigned_mac TEXT,
      ap_mac TEXT,
      gateway_mac TEXT,
      ssid_name TEXT,
      radio_id INTEGER,
      vid INTEGER,
      site TEXT,
      activated_at INTEGER,
      expires_at INTEGER,
      paused_at INTEGER,
      remaining_seconds INTEGER NOT NULL,
      total_paused_seconds INTEGER NOT NULL DEFAULT 0,
      pause_count INTEGER NOT NULL DEFAULT 0,
      valid_until TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_vouchers_mac_status
      ON vouchers(assigned_mac, status);
  `);

  // Safe migration: add last_ip & dispensed_at columns
  const cols = db.prepare('PRAGMA table_info(vouchers)').all();
  if (!cols.some((c) => c.name === 'last_ip')) {
    db.exec('ALTER TABLE vouchers ADD COLUMN last_ip TEXT');
  }
  if (!cols.some((c) => c.name === 'dispensed_at')) {
    db.exec('ALTER TABLE vouchers ADD COLUMN dispensed_at INTEGER');
  }
  if (!cols.some((c) => c.name === 'pause_allowed')) {
    db.exec('ALTER TABLE vouchers ADD COLUMN pause_allowed INTEGER');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_vouchers_ip_status ON vouchers(last_ip, status);');

  db.exec(`
    CREATE TABLE IF NOT EXISTS device_notes (
      client_mac TEXT PRIMARY KEY,
      nickname TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS security_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      alert_type TEXT NOT NULL,
      voucher_code TEXT NOT NULL DEFAULT '',
      owner_mac TEXT NOT NULL DEFAULT '',
      client_mac TEXT NOT NULL DEFAULT '',
      client_ip TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL,
      acknowledged INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_security_alerts_ack_time
      ON security_alerts(acknowledged, created_at DESC);
  `);

  db.exec(`

    CREATE TABLE IF NOT EXISTS gift_claims (
      client_mac TEXT PRIMARY KEY,
      voucher_code TEXT NOT NULL UNIQUE,
      claimed_at INTEGER NOT NULL,
      client_ip TEXT
    );

    CREATE TABLE IF NOT EXISTS trial_claims (
      client_mac TEXT PRIMARY KEY,
      voucher_code TEXT NOT NULL UNIQUE,
      claimed_at INTEGER NOT NULL,
      client_ip TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_trial_claims_ip_time
      ON trial_claims(client_ip, claimed_at);

    CREATE TABLE IF NOT EXISTS suki_stamps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_mac TEXT NOT NULL,
      voucher_code TEXT NOT NULL UNIQUE,
      price_php INTEGER NOT NULL DEFAULT 0,
      redeemed_reward_id INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_suki_stamps_mac_unredeemed
      ON suki_stamps(client_mac, redeemed_reward_id);

    CREATE TABLE IF NOT EXISTS suki_rewards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_mac TEXT NOT NULL,
      voucher_code TEXT NOT NULL UNIQUE,
      stamps_used INTEGER NOT NULL,
      reward_minutes INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS customer_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_mac TEXT NOT NULL DEFAULT '',
      client_ip TEXT NOT NULL DEFAULT '',
      voucher_code TEXT NOT NULL DEFAULT '',
      sender_name TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'feedback',
      rating INTEGER NOT NULL DEFAULT 0,
      message TEXT NOT NULL,
      admin_reply TEXT NOT NULL DEFAULT '',
      replied_at INTEGER,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_customer_messages_mac_time
      ON customer_messages(client_mac, id DESC);
    CREATE INDEX IF NOT EXISTS idx_customer_messages_read_time
      ON customer_messages(is_read, id DESC);

    CREATE TABLE IF NOT EXISTS pause_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      voucher_code TEXT NOT NULL,
      client_mac TEXT NOT NULL,
      action TEXT NOT NULL,
      paused_duration_seconds INTEGER NOT NULL DEFAULT 0,
      added_seconds INTEGER NOT NULL DEFAULT 0,
      remaining_seconds INTEGER NOT NULL DEFAULT 0,
      new_expires_at INTEGER,
      created_at INTEGER NOT NULL
    );
  `);

  // Safe migration: add client_ip column to gift_claims for 24h per-IP anti-randomization guard
  const giftCols = db.prepare('PRAGMA table_info(gift_claims)').all();
  if (!giftCols.some((c) => c.name === 'client_ip')) {
    db.exec('ALTER TABLE gift_claims ADD COLUMN client_ip TEXT');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_gift_claims_ip_time ON gift_claims(client_ip, claimed_at);');

  const setDefault = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  setDefault.run('active_theme', defaultTheme);
  setDefault.run('gift_enabled', '1');
  setDefault.run('gift_valid_until', '2027-01-03');
  setDefault.run('gift_label', 'Free 1-Hour Holiday Gift WiFi');
  setDefault.run('max_pauses_per_voucher', '0'); // 0 = unlimited pauses
  setDefault.run('max_pause_hold_days', '0');    // 0 = paused vouchers never auto-expire
  setDefault.run('min_pause_price_php', '0');    // 0 = all plans can pause; e.g. 10 = ₱10+ only
  setDefault.run('plans_json', JSON.stringify(DEFAULT_PLANS));
  setDefault.run('banner_enabled', '0');
  setDefault.run('banner_text', '');
  setDefault.run('banner_tone', 'promo');
  setDefault.run('trial_enabled', '1');
  setDefault.run('trial_minutes', '15');
  setDefault.run('suki_enabled', '1');
  setDefault.run('suki_target_stamps', '5');
  setDefault.run('suki_reward_minutes', '120');
  setDefault.run('suki_min_price_php', '5');

  const now = Date.now();
  const voucherCount = db.prepare('SELECT COUNT(*) AS n FROM vouchers').get().n;
  if (seedDemo && voucherCount === 0) {
    const insertVoucher = db.prepare(`
      INSERT OR IGNORE INTO vouchers (
        code, duration_seconds, price_php, note, is_gift, status,
        remaining_seconds, valid_until, created_at
      ) VALUES (?, ?, ?, ?, ?, 'unused', ?, ?, ?)
    `);

    for (const v of DEMO_VOUCHERS) {
      insertVoucher.run(v.code, v.duration, v.price, v.note, 0, v.duration, null, now);
    }
    for (const code of INITIAL_GIFT_CODES) {
      insertVoucher.run(code, 3600, 0, 'FREE HOLIDAY GIFT (1 hr)', 1, 3600, '2027-01-03', now);
    }
  }

  return db;
}

export function getSettings(db) {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const map = {};
  for (const r of rows) map[r.key] = r.value;
  const tone = map.banner_tone === 'info' || map.banner_tone === 'warn' ? map.banner_tone : 'promo';
  return {
    activeTheme: map.active_theme === 'normal' ? 'normal' : 'christmas-newyear',
    giftEnabled: map.gift_enabled === '1',
    giftValidUntil: map.gift_valid_until || '2027-01-03',
    giftLabel: map.gift_label || 'Free Holiday Gift WiFi',
    maxPausesPerVoucher: Number(map.max_pauses_per_voucher || 0),
    maxPauseHoldDays: Number(map.max_pause_hold_days || 0),
    minPausePricePhp: Number(map.min_pause_price_php || 0),
    plans: sanitizePlans(map.plans_json),
    bannerEnabled: map.banner_enabled === '1',
    bannerText: map.banner_text || '',
    bannerTone: tone,
    trialEnabled: map.trial_enabled === '1',
    trialMinutes: Math.min(Math.max(1, Math.floor(Number(map.trial_minutes || 15))), 120),
    sukiEnabled: map.suki_enabled === '1',
    sukiTargetStamps: Math.min(Math.max(2, Math.floor(Number(map.suki_target_stamps || 5))), 20),
    sukiRewardMinutes: Math.min(Math.max(10, Math.floor(Number(map.suki_reward_minutes || 120))), 1440),
    sukiMinPricePhp: Math.min(Math.max(1, Math.floor(Number(map.suki_min_price_php || 5))), 9999)
  };
}

export function updateSetting(db, key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}
