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

  // Safe migration: add last_ip column for seamless http://kendra.wifi/ revisits
  const cols = db.prepare('PRAGMA table_info(vouchers)').all();
  if (!cols.some((c) => c.name === 'last_ip')) {
    db.exec('ALTER TABLE vouchers ADD COLUMN last_ip TEXT');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_vouchers_ip_status ON vouchers(last_ip, status);');

  db.exec(`

    CREATE TABLE IF NOT EXISTS gift_claims (
      client_mac TEXT PRIMARY KEY,
      voucher_code TEXT NOT NULL UNIQUE,
      claimed_at INTEGER NOT NULL,
      client_ip TEXT
    );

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
  return {
    activeTheme: map.active_theme === 'normal' ? 'normal' : 'christmas-newyear',
    giftEnabled: map.gift_enabled === '1',
    giftValidUntil: map.gift_valid_until || '2027-01-03',
    giftLabel: map.gift_label || 'Free Holiday Gift WiFi',
    maxPausesPerVoucher: Number(map.max_pauses_per_voucher || 0),
    maxPauseHoldDays: Number(map.max_pause_hold_days || 0)
  };
}

export function updateSetting(db, key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}
