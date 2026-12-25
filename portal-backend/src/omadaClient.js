import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';

/**
 * Zero-dependency TP-Link Omada Controller External Portal API Client.
 * Supports:
 *  - OMADA_MODE=demo : Local simulation mode (no controller required)
 *  - OMADA_MODE=live : Real Omada Controller v4.1.5+ / v5.x / v6.x Hotspot API
 */
export class OmadaClient {
  constructor(cfg) {
    this.mode = cfg.omadaMode === 'live' ? 'live' : 'demo';
    this.baseUrl = cfg.omadaUrl;
    this.controllerId = cfg.omadaControllerId || '';
    this.defaultSite = cfg.omadaSite || 'Default';
    this.operatorUser = cfg.omadaOperatorUser || '';
    this.operatorPass = cfg.omadaOperatorPass || '';
    this.timeUnit = cfg.omadaTimeUnit === 'sec' ? 'sec' : 'ms';
    this.allowSelfSigned = cfg.omadaAllowSelfSigned !== false;

    this.csrfToken = null;
    this.sessionCookie = null;
    this.loggedInAt = 0;
    this.resolvedSiteKey = null;
    this.clientListUnsupported = false;
    this.clientIpCache = { map: new Map(), fetchedAt: 0, pending: null };

    this.httpsAgent = new https.Agent({
      rejectUnauthorized: !this.allowSelfSigned
    });
  }

  isDemo() {
    return this.mode !== 'live';
  }

  request(method, pathOrUrl, body = null, extraHeaders = {}) {
    return new Promise((resolve, reject) => {
      const fullUrl = pathOrUrl.startsWith('http')
        ? new URL(pathOrUrl)
        : new URL(`${this.baseUrl}${pathOrUrl}`);
      const isHttps = fullUrl.protocol === 'https:';
      const payload = body !== null ? JSON.stringify(body) : null;

      const headers = {
        Accept: 'application/json',
        ...extraHeaders
      };
      if (payload !== null) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(payload);
      }

      const req = (isHttps ? https : http).request(
        {
          hostname: fullUrl.hostname,
          port: fullUrl.port || (isHttps ? 443 : 80),
          path: fullUrl.pathname + fullUrl.search,
          method,
          headers,
          agent: isHttps ? this.httpsAgent : undefined,
          timeout: 10000
        },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            let json = null;
            try {
              json = raw ? JSON.parse(raw) : null;
            } catch {
              json = { raw };
            }
            resolve({
              status: res.statusCode || 0,
              headers: res.headers,
              json
            });
          });
        }
      );

      req.on('timeout', () => {
        req.destroy(new Error('Omada controller request timed out'));
      });
      req.on('error', reject);
      if (payload !== null) req.write(payload);
      req.end();
    });
  }

  async ensureControllerId() {
    if (this.controllerId) return this.controllerId;
    const res = await this.request('GET', '/api/info');
    const id = res.json?.result?.omadacId;
    if (!id) {
      throw new Error('Could not discover OMADA_CONTROLLER_ID from /api/info');
    }
    this.controllerId = id;
    return id;
  }

  extractSessionCookie(setCookieHeaders) {
    if (!setCookieHeaders) return null;
    const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];
    const parts = [];
    for (const item of list) {
      const pair = String(item).split(';')[0].trim();
      if (pair) parts.push(pair);
    }
    return parts.length ? parts.join('; ') : null;
  }

  async ensureOperatorSession(force = false) {
    if (!this.operatorUser || !this.operatorPass) {
      throw new Error('OMADA_OPERATOR_USER and OMADA_OPERATOR_PASS must be set in .env for live mode');
    }
    // Reuse session token for up to 20 minutes unless forced to re-login
    if (!force && this.csrfToken && this.sessionCookie && Date.now() - this.loggedInAt < 20 * 60 * 1000) {
      return;
    }

    const cid = await this.ensureControllerId();
    const res = await this.request('POST', `/${cid}/api/v2/hotspot/login`, {
      name: this.operatorUser,
      password: this.operatorPass
    });

    if (res.status !== 200 || !res.json || res.json.errorCode !== 0) {
      const msg = res.json?.msg || `HTTP ${res.status}`;
      throw new Error(`Omada hotspot operator login failed: ${msg}`);
    }

    const token = res.json.result?.token;
    const cookie = this.extractSessionCookie(res.headers['set-cookie']);
    if (!token || !cookie) {
      throw new Error('Omada operator login succeeded but did not return token/cookie');
    }

    this.csrfToken = token;
    this.sessionCookie = cookie;
    this.loggedInAt = Date.now();
  }

  async authenticatedPost(pathSuffix, payload, retried = false) {
    await this.ensureOperatorSession(retried);
    const cid = await this.ensureControllerId();
    const res = await this.request('POST', `/${cid}${pathSuffix}`, payload, {
      'Csrf-Token': this.csrfToken,
      Cookie: this.sessionCookie
    });

    // If Omada says session/token expired, retry once with a fresh operator login
    if (!retried && (res.status === 401 || res.json?.errorCode === -1200 || res.json?.errorCode === -30109)) {
      return this.authenticatedPost(pathSuffix, payload, true);
    }
    return res;
  }

  async authenticatedGet(pathSuffix, retried = false) {
    await this.ensureOperatorSession(retried);
    const cid = await this.ensureControllerId();
    const res = await this.request('GET', `/${cid}${pathSuffix}`, null, {
      'Csrf-Token': this.csrfToken,
      Cookie: this.sessionCookie
    });
    if (!retried && (res.status === 401 || res.json?.errorCode === -1200 || res.json?.errorCode === -30109)) {
      return this.authenticatedGet(pathSuffix, true);
    }
    return res;
  }

  async resolveSiteKey(requestedSite) {
    if (requestedSite) return requestedSite;
    if (this.resolvedSiteKey) return this.resolvedSiteKey;

    // Try matching OMADA_SITE name (e.g. "bahay ni kendra") to Omada's internal site key/id
    for (const ep of ['/api/v2/hotspot/sites?currentPage=1&currentPageSize=100', '/api/v2/sites?currentPage=1&currentPageSize=100']) {
      try {
        const res = await this.authenticatedGet(ep);
        const list = res.json?.result?.data || res.json?.result;
        if (Array.isArray(list)) {
          const match = list.find(
            (s) =>
              String(s.key || '').toLowerCase() === this.defaultSite.toLowerCase() ||
              String(s.id || '').toLowerCase() === this.defaultSite.toLowerCase() ||
              String(s.name || '').toLowerCase() === this.defaultSite.toLowerCase()
          );
          if (match) {
            this.resolvedSiteKey = match.key || match.id || match.name;
            return this.resolvedSiteKey;
          }
        }
      } catch {
        // Ignore and try fallback
      }
    }
    this.resolvedSiteKey = this.defaultSite;
    return this.resolvedSiteKey;
  }

  /**
   * Authorize a client MAC on Omada for `durationSeconds`.
   */
  async authorizeClient(ctx, durationSeconds) {
    const secs = Math.max(1, Math.ceil(Number(durationSeconds) || 0));
    if (this.isDemo()) {
      return {
        ok: true,
        mode: 'demo',
        radioId: ctx.radioId !== undefined && ctx.radioId !== null && ctx.radioId !== '' ? Number(ctx.radioId) : undefined,
        message: `[DEMO] Authorized ${ctx.clientMac} for ${secs}s`
      };
    }

    const siteKey = await this.resolveSiteKey(ctx.site);
    const timeVal = this.timeUnit === 'sec' ? secs : secs * 1000;

    const sendAuth = async (radioIdOverride) => {
      const payload = {
        clientMac: ctx.clientMac,
        site: siteKey,
        time: timeVal,
        authType: 4
      };
      if (ctx.apMac) payload.apMac = ctx.apMac;
      if (ctx.gatewayMac) payload.gatewayMac = ctx.gatewayMac;
      if (ctx.ssidName) payload.ssidName = ctx.ssidName;
      if (radioIdOverride !== undefined && radioIdOverride !== null && radioIdOverride !== '') {
        payload.radioId = Number(radioIdOverride);
      }
      if (ctx.vid !== undefined && ctx.vid !== null && ctx.vid !== '') {
        payload.vid = Number(ctx.vid);
      }
      return this.authenticatedPost('/api/v2/hotspot/extPortal/auth', payload);
    };

    const primaryRadio = ctx.radioId !== undefined && ctx.radioId !== null && ctx.radioId !== ''
      ? Number(ctx.radioId)
      : undefined;

    let res = await sendAuth(primaryRadio);
    if (res.status === 200 && res.json && res.json.errorCode === 0) {
      return { ok: true, mode: 'live', radioId: primaryRadio, result: res.json.result };
    }

    // If radioId was inferred (e.g. direct Chrome visit without Omada query params) and the
    // phone is connected on another Wi-Fi band (2.4 GHz=0, 5 GHz=1, 6 GHz=2), retry cleanly.
    if (ctx.apMac && ctx.radioIdInferred) {
      const candidates = [0, 1, 2].filter((r) => r !== primaryRadio);
      for (const altRadio of candidates) {
        const retryRes = await sendAuth(altRadio);
        if (retryRes.status === 200 && retryRes.json && retryRes.json.errorCode === 0) {
          return { ok: true, mode: 'live', radioId: altRadio, result: retryRes.json.result };
        }
        res = retryRes;
      }
    }

    const errMsg = res.json?.msg || `Omada error ${res.json?.errorCode ?? res.status}`;
    throw new Error(`Omada authorize failed: ${errMsg}`);
  }

  /**
   * Unauthorize (disconnect internet for) a client MAC when paused or expired.
   * Tries Omada's direct unauth command first; if the Hotspot Operator account
   * only has extPortal/auth rights, cleanly revokes by setting remaining time to 1s.
   */
  async unauthorizeClient(ctx) {
    if (this.isDemo()) {
      return {
        ok: true,
        mode: 'demo',
        message: `[DEMO] Unauthorized ${ctx.clientMac} (internet paused)`
      };
    }

    const siteKey = await this.resolveSiteKey(ctx.site);
    const site = encodeURIComponent(siteKey);
    const mac = encodeURIComponent(ctx.clientMac);

    // Primary attempt: Omada site client unauthorize command
    try {
      const res = await this.authenticatedPost(`/api/v2/sites/${site}/cmd/clients/${mac}/unauth`, {});
      if (res.status === 200 && res.json && res.json.errorCode === 0) {
        return { ok: true, mode: 'live', method: 'unauth' };
      }
    } catch {
      // Fall through to 1-second revoke fallback
    }

    // Fallback: overwrite client authorization duration to 1 second via extPortal/auth
    await this.authorizeClient(ctx, 1);
    return { ok: true, mode: 'live', method: 'short-expiry-revoke' };
  }

  /**
   * Look up an active Wi-Fi client's MAC address by LAN IP via Omada Controller API
   * (cached for 4 seconds with in-flight deduplication; automatically skipped if the
   * least-privilege Hotspot Operator role cannot read client lists).
   */
  async findMacByIp(rawIp) {
    if (this.isDemo() || this.clientListUnsupported) return '';
    const ip = String(rawIp || '').replace(/^::ffff:/, '').trim();
    if (!ip || ip === '127.0.0.1' || ip === '::1') return '';

    const now = Date.now();
    if (now - this.clientIpCache.fetchedAt < 4000) {
      return this.clientIpCache.map.get(ip) || '';
    }

    if (!this.clientIpCache.pending) {
      this.clientIpCache.pending = (async () => {
        const nextMap = new Map();
        let blockedCount = 0;
        const endpoints = [];
        try {
          const siteKey = encodeURIComponent(await this.resolveSiteKey());
          endpoints.push(
            `/api/v2/hotspot/sites/${siteKey}/clients?currentPage=1&currentPageSize=200`,
            `/api/v2/sites/${siteKey}/clients?currentPage=1&currentPageSize=200&filters.active=true`
          );
          for (const ep of endpoints) {
            const res = await this.authenticatedGet(ep);
            const code = res.json?.errorCode;
            if (code === -1505 || code === -30102 || code === -1600 || res.status === 403) {
              blockedCount += 1;
              continue;
            }
            const rows = res.json?.result?.data;
            if (Array.isArray(rows)) {
              for (const c of rows) {
                const cIp = String(c.ip || '').trim();
                if (cIp && c.mac && !nextMap.has(cIp)) {
                  nextMap.set(cIp, String(c.mac));
                }
              }
            }
          }
          if (endpoints.length > 0 && blockedCount === endpoints.length) {
            this.clientListUnsupported = true;
          }
        } catch {
          // Non-fatal fallback
        }
        this.clientIpCache.map = nextMap;
        this.clientIpCache.fetchedAt = Date.now();
        this.clientIpCache.pending = null;
        return nextMap;
      })();
    }

    const map = await this.clientIpCache.pending;
    return map.get(ip) || '';
  }

  async testConnection() {
    if (this.isDemo()) {
      return {
        ok: true,
        mode: 'demo',
        message: 'Running in Local Demo Mode. Set OMADA_MODE=live and operator credentials in .env to connect to your Omada Controller.'
      };
    }
    await this.ensureOperatorSession(true);
    this.resolvedSiteKey = null;
    const siteKey = await this.resolveSiteKey();
    return {
      ok: true,
      mode: 'live',
      controllerId: this.controllerId,
      url: this.baseUrl,
      site: siteKey,
      message: `Connected to Omada Controller (${this.controllerId}) · Site key: ${siteKey}`
    };
  }
}
