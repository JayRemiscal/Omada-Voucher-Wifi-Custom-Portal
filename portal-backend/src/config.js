import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');
export const PORTAL_ASSETS_ROOT = path.resolve(ROOT_DIR, '..');

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const out = {};
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

const fileEnv = loadDotEnv(path.join(ROOT_DIR, '.env'));
const env = (key, fallback = '') => {
  if (process.env[key] !== undefined && process.env[key] !== '') return process.env[key];
  if (fileEnv[key] !== undefined && fileEnv[key] !== '') return fileEnv[key];
  return fallback;
};

export function normalizeRoutePath(raw, fallback = '/admin') {
  let clean = String(raw || '').trim().replace(/\\+/g, '/').replace(/\/+/g, '/');
  if (!clean) return fallback;
  if (!clean.startsWith('/')) clean = '/' + clean;
  clean = clean.replace(/\/+$/, '');
  if (
    !clean ||
    clean === '/' ||
    clean === '/portal' ||
    clean === '/status' ||
    clean === '/manifest.json' ||
    clean.startsWith('/api') ||
    clean.startsWith('/public') ||
    clean.startsWith('/assets') ||
    !/^\/[A-Za-z0-9/_-]+$/.test(clean)
  ) {
    return fallback;
  }
  return clean;
}

export function normalizeAdminPath(raw) {
  return normalizeRoutePath(raw, '/admin');
}

export function normalizeCounterPath(raw) {
  return normalizeRoutePath(raw, '/counter');
}

export const config = {
  port: Number(env('PORT', '3000')),
  host: env('HOST', '0.0.0.0'),
  adminPath: normalizeAdminPath(env('ADMIN_PATH', '/admin')),
  adminPassword: env('ADMIN_PASSWORD', 'kendra2026'),
  counterPath: normalizeCounterPath(env('COUNTER_PATH', '/counter')),
  counterPin: env('COUNTER_PIN', ''),
  defaultTheme: env('DEFAULT_THEME', 'christmas-newyear'),
  dbPath: env('DB_PATH', path.join(ROOT_DIR, 'data', 'portal.db')),
  omadaMode: env('OMADA_MODE', 'demo').toLowerCase(),
  omadaUrl: env('OMADA_URL', 'https://127.0.0.1:8043').replace(/\/+$/, ''),
  omadaControllerId: env('OMADA_CONTROLLER_ID', ''),
  omadaSite: env('OMADA_SITE', 'Default'),
  omadaApMac: env('OMADA_AP_MAC', ''),
  omadaSsid: env('OMADA_SSID', ''),
  omadaRadioId: env('OMADA_RADIO_ID', ''),
  omadaOperatorUser: env('OMADA_OPERATOR_USER', ''),
  omadaOperatorPass: env('OMADA_OPERATOR_PASS', ''),
  omadaTimeUnit: env('OMADA_TIME_UNIT', 'ms').toLowerCase(),
  omadaAllowSelfSigned: env('OMADA_ALLOW_SELF_SIGNED', 'true').toLowerCase() !== 'false',
  strictHardwareMac: env('STRICT_HARDWARE_MAC', 'false').toLowerCase() === 'true',
  adminAllowIps: env('ADMIN_ALLOW_IPS', '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
};
