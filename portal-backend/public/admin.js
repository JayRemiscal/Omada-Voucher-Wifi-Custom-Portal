(function () {
  const loginScreen = document.getElementById('login-screen');
  const dashScreen = document.getElementById('dashboard-screen');
  const loginError = document.getElementById('login-error');
  const dashAlert = document.getElementById('dash-alert');
  const posterDialog = document.getElementById('poster-dialog');
  const posterUrlInput = document.getElementById('poster-url-input');
  const posterQrBox = document.getElementById('poster-qr-box');
  const posterUrlCaption = document.getElementById('poster-url-caption');

  let dashData = null;
  let lastGeneratedVouchers = [];
  let alertTimer = null;

  function showAlert(msg, isError = false) {
    window.clearTimeout(alertTimer);
    dashAlert.textContent = msg;
    dashAlert.className = 'alert' + (isError ? ' error' : '');
    dashAlert.hidden = false;
    alertTimer = window.setTimeout(() => { dashAlert.hidden = true; }, 5000);
  }

  function formatDur(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0 && m === 0 && rem === 0) return `${h} hr${h > 1 ? 's' : ''}`;
    if (h > 0) return `${h}h ${m}m ${rem}s`;
    if (m > 0) return `${m}m ${rem}s`;
    return `${rem}s`;
  }

  function formatPhp(n) {
    return `\u20B1${Number(n || 0).toLocaleString()}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function api(url, method = 'GET', body = null) {
    const opts = { method, headers: { Accept: 'application/json' } };
    const payload = method !== 'GET' && body === null ? {} : body;
    if (payload !== null) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(payload);
    }
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({ ok: false, error: 'Invalid response' }));
    if (res.status === 401) {
      dashScreen.hidden = true;
      loginScreen.hidden = false;
      throw new Error(data.error || 'Unauthorized');
    }
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Error ${res.status}`);
    }
    return data;
  }

  function renderDashboard(data) {
    dashData = data;
    loginScreen.hidden = true;
    dashScreen.hidden = false;

    const modeBadge = document.getElementById('omada-mode-badge');
    modeBadge.textContent = data.omada.mode === 'live' ? 'LIVE OMADA' : 'DEMO MODE';
    modeBadge.className = 'mode-badge' + (data.omada.mode === 'live' ? ' live' : '');

    // Sales & Revenue
    if (data.sales) {
      document.getElementById('sales-today').textContent = formatPhp(data.sales.todayPhp);
      document.getElementById('sales-today-count').textContent = `${data.sales.todayCount} voucher(s)`;
      document.getElementById('sales-week').textContent = formatPhp(data.sales.weekPhp);
      document.getElementById('sales-week-count').textContent = `${data.sales.weekCount} voucher(s)`;
      document.getElementById('sales-month').textContent = formatPhp(data.sales.monthPhp);
      document.getElementById('sales-month-count').textContent = `${data.sales.monthCount} voucher(s)`;
      document.getElementById('sales-all').textContent = formatPhp(data.sales.allTimePhp);
      document.getElementById('sales-all-count').textContent = `${data.sales.allTimeCount} voucher(s)`;

      const planEl = document.getElementById('sales-by-plan');
      if (data.sales.byPlan && data.sales.byPlan.length) {
        planEl.innerHTML = data.sales.byPlan
          .map((p) => `<span class="plan-chip">${formatPhp(p.pricePhp)} plan &times; ${p.count} = ${formatPhp(p.totalPhp)}</span>`)
          .join('');
      } else {
        planEl.innerHTML = '<span class="muted small" style="margin:0;">Paid voucher sales will appear here automatically as customers connect.</span>';
      }
    }

    // Backup status
    const bEl = document.getElementById('backup-status-text');
    if (data.backups && data.backups.length) {
      const latest = data.backups[0];
      const kb = Math.round(latest.size / 1024);
      const when = new Date(latest.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      bEl.textContent = `Backup: ${when} (${kb} KB) · ${data.backups.length} saved`;
      bEl.title = latest.file;
    } else {
      bEl.textContent = 'Daily backups: ready';
    }

    // Stats
    document.getElementById('stat-active').textContent = data.stats.activeSessions;
    document.getElementById('stat-paused').textContent = data.stats.pausedSessions;
    document.getElementById('stat-unused-paid').textContent = data.stats.unusedPaid;
    document.getElementById('stat-unused-gifts').textContent = data.stats.unusedGifts;
    document.getElementById('stat-paused-saved').textContent = formatDur(data.stats.totalPausedSecondsSaved);

    // Settings
    document.querySelectorAll('.theme-option').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.theme === data.settings.activeTheme);
    });
    document.getElementById('set-gift-enabled').checked = data.settings.giftEnabled;
    document.getElementById('set-gift-until').value = data.settings.giftValidUntil || '';
    document.getElementById('set-gift-label').value = data.settings.giftLabel || '';
    document.getElementById('set-max-pauses').value = data.settings.maxPausesPerVoucher || 0;
    document.getElementById('set-pause-hold-days').value = data.settings.maxPauseHoldDays || 0;

    // Live & paused sessions
    const sessBody = document.getElementById('sessions-body');
    if (!data.sessions.length) {
      sessBody.innerHTML = '<tr><td colspan="7" class="empty">No active or paused sessions right now.</td></tr>';
    } else {
      sessBody.innerHTML = data.sessions.map((s) => `
        <tr>
          <td class="mono">${escapeHtml(s.code)}${s.isGift ? '<span class="pill gift">Gift</span>' : ''}</td>
          <td class="mono">${escapeHtml(s.clientMac)}</td>
          <td><span class="pill ${s.status}">${s.status}</span></td>
          <td>${formatDur(s.remainingSeconds)}</td>
          <td>${s.status === 'paused' ? formatDur(s.pausedForSeconds) : '—'}</td>
          <td>+${formatDur(s.totalPausedSeconds)}</td>
          <td class="actions-cell">
            ${s.status === 'active'
              ? `<button class="btn warn small" data-pause-mac="${escapeHtml(s.clientMac)}">Pause</button>`
              : `<button class="btn primary small" data-resume-mac="${escapeHtml(s.clientMac)}">Resume</button>`}
            <button class="btn ghost small" data-unbind-code="${escapeHtml(s.code)}" title="Unbind device MAC so customer can re-enter this code on a new/rotated MAC">Unbind</button>
            <button class="btn danger small" data-revoke-code="${escapeHtml(s.code)}">Revoke</button>
          </td>
        </tr>
      `).join('');
    }

    renderVouchers();

    // Activity logs
    const logsBody = document.getElementById('logs-body');
    if (!data.pauseLogs.length) {
      logsBody.innerHTML = '<tr><td colspan="4" class="empty">No activity yet.</td></tr>';
    } else {
      logsBody.innerHTML = data.pauseLogs.map((l) => {
        const cls =
          (l.action === 'topup' || l.action === 'unbind') ? 'topup'
            : (l.action === 'resume' || l.action === 'activate') ? 'active'
            : l.action === 'pause' ? 'paused'
            : 'expired';
        return `
          <tr>
            <td><span class="pill ${cls}">${escapeHtml(l.action)}</span></td>
            <td class="mono">${escapeHtml(l.voucher_code)}<br><small style="color:#64748b">${escapeHtml(l.client_mac)}</small></td>
            <td>${l.added_seconds > 0 ? `+${formatDur(l.added_seconds)}` : '—'}</td>
            <td>${new Date(l.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}</td>
          </tr>
        `;
      }).join('');
    }
  }

  function renderVouchers() {
    if (!dashData) return;
    const filter = document.getElementById('voucher-filter').value;
    const list = dashData.vouchers.filter((v) => {
      if (filter === 'all') return true;
      if (filter === 'gift') return Boolean(v.is_gift);
      return v.status === filter;
    });
    const body = document.getElementById('vouchers-body');
    if (!list.length) {
      body.innerHTML = '<tr><td colspan="4" class="empty">No vouchers match this filter.</td></tr>';
      return;
    }
    body.innerHTML = list.map((v) => `
      <tr>
        <td class="mono">${escapeHtml(v.code)}${v.is_gift ? '<span class="pill gift">Gift</span>' : ''}</td>
        <td>${formatDur(v.duration_seconds)}${v.price_php ? ` · ${formatPhp(v.price_php)}` : ''}</td>
        <td><span class="pill ${v.status}">${v.status}</span></td>
        <td>
          ${v.status === 'unused'
            ? `<button class="btn ghost small" data-delete-code="${escapeHtml(v.code)}">Delete</button>`
            : '—'}
        </td>
      </tr>
    `).join('');
  }

  // Printable cut-out voucher sheet
  function openVoucherPrintSheet(vouchers, titleText) {
    if (!vouchers || !vouchers.length) {
      showAlert('No vouchers to print.', true);
      return;
    }
    const portalUrl = (dashData && dashData.portalUrl) || `${window.location.origin}/`;
    const cardsHtml = vouchers.map((v) => {
      const secs = v.durationSeconds ?? v.duration_seconds ?? 0;
      const price = v.pricePhp ?? v.price_php ?? 0;
      const isGift = Boolean(v.isGift ?? v.is_gift);
      const badge = isGift ? 'FREE GIFT' : (price > 0 ? formatPhp(price) : 'VOUCHER');
      return `
        <div class="ticket">
          <div class="t-top">
            <span class="t-brand">Kendra Voucher WiFi</span>
            <span class="t-price">${escapeHtml(badge)}</span>
          </div>
          <div class="t-code">${escapeHtml(v.code)}</div>
          <div class="t-meta"><strong>${escapeHtml(formatDur(secs))}</strong> &middot; 1 Device Only</div>
          <div class="t-foot">Bahay Ni Kendra &middot; Pause/Resume: ${escapeHtml(portalUrl)}</div>
        </div>
      `;
    }).join('');

    const w = window.open('', '_blank', 'width=900,height=700');
    if (!w) {
      showAlert('Pop-up blocked — please allow pop-ups to print vouchers.', true);
      return;
    }
    w.document.write(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${escapeHtml(titleText)}</title>
<style>
  *{box-sizing:border-box} body{font-family:"Segoe UI",system-ui,sans-serif;margin:16px;color:#0f172a}
  .bar{display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;padding-bottom:10px;border-bottom:1px solid #cbd5e1}
  .bar button{padding:9px 16px;border-radius:8px;border:0;background:#0d9488;color:#fff;font-weight:700;cursor:pointer}
  .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
  .ticket{border:1.5px dashed #64748b;border-radius:10px;padding:11px 12px;break-inside:avoid;background:#fff}
  .t-top{display:flex;justify-content:space-between;align-items:center;margin-bottom:7px}
  .t-brand{font-size:11px;font-weight:800;color:#0f4c54;text-transform:uppercase;letter-spacing:.4px}
  .t-price{font-size:12px;font-weight:800;padding:2px 7px;border-radius:999px;background:#e6f7f5;color:#0f4c54}
  .t-code{font-family:ui-monospace,Consolas,monospace;font-size:19px;font-weight:800;letter-spacing:1.4px;text-align:center;padding:7px 4px;border-radius:7px;background:#f8fafc;border:1px solid #e2e8f0;color:#0f172a;overflow-wrap:anywhere}
  .t-meta{text-align:center;font-size:12px;color:#334155;margin-top:6px}
  .t-foot{text-align:center;font-size:9.5px;color:#64748b;margin-top:4px;word-break:break-all}
  @media print{.bar{display:none} body{margin:8mm}}
</style></head><body>
  <div class="bar"><strong>${escapeHtml(titleText)} (${vouchers.length} tickets)</strong><button onclick="window.print()">Print Sheet</button></div>
  <div class="grid">${cardsHtml}</div>
</body></html>`);
    w.document.close();
  }

  // Printable Counter QR Poster
  function renderPosterQr() {
    const url = (posterUrlInput.value || '').trim() || `${window.location.origin}/`;
    posterUrlCaption.textContent = url;
    try {
      posterQrBox.innerHTML = window.KendraQR.toSvg(url, { pixelSize: 220, quietZone: 4, fg: '#0f4c54', bg: '#ffffff' });
    } catch (err) {
      posterQrBox.textContent = err.message;
    }
  }

  function openPosterPrintWindow() {
    const url = (posterUrlInput.value || '').trim() || `${window.location.origin}/`;
    const svg = window.KendraQR.toSvg(url, { pixelSize: 320, quietZone: 4, fg: '#0f4c54', bg: '#ffffff' });
    const w = window.open('', '_blank', 'width=800,height=950');
    if (!w) {
      showAlert('Pop-up blocked — please allow pop-ups to print the QR poster.', true);
      return;
    }
    w.document.write(`<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Kendra Voucher WiFi — Counter QR Poster</title>
<style>
  *{box-sizing:border-box} body{font-family:"Segoe UI",system-ui,sans-serif;margin:0;padding:24px;display:flex;flex-direction:column;align-items:center;background:#f8fafc;color:#0f172a}
  .bar{margin-bottom:16px} .bar button{padding:10px 20px;border-radius:10px;border:0;background:#0d9488;color:#fff;font-size:15px;font-weight:700;cursor:pointer}
  .poster{width:170mm;max-width:100%;padding:26px 24px;border-radius:22px;border:4px solid #0d9488;background:#fff;text-align:center}
  .tag{display:inline-block;padding:5px 14px;border-radius:999px;background:#e6f7f5;color:#0f4c54;font-weight:800;font-size:13px;letter-spacing:1.2px;text-transform:uppercase}
  h1{margin:12px 0 4px;font-size:38px;color:#0f4c54;letter-spacing:-1px}
  .sub{font-size:18px;color:#475569;margin:0 0 22px;font-weight:600}
  .qr{display:inline-block;padding:14px;border:2px solid #cbd5e1;border-radius:18px;background:#fff}
  .cta{font-size:22px;font-weight:800;color:#0f172a;margin:20px 0 6px}
  .url{font-family:ui-monospace,Consolas,monospace;font-size:18px;font-weight:700;color:#0d9488;margin-bottom:22px}
  .rates{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;padding:16px;border-radius:14px;background:#f0fdfa;border:1.5px solid #99f6e4}
  .rates strong{display:block;font-size:26px;color:#0f4c54}
  .rates span{font-size:14px;color:#475569;font-weight:600}
  .foot{margin-top:18px;font-size:15px;color:#334155;font-weight:600}
  @media print{.bar{display:none} body{padding:0;background:#fff}}
</style></head><body>
  <div class="bar"><button onclick="window.print()">Print Counter Poster</button></div>
  <div class="poster">
    <div class="tag">Bahay Ni Kendra</div>
    <h1>Kendra Voucher WiFi</h1>
    <p class="sub">Fast &amp; Reliable Voucher Wi-Fi with Pause &amp; Resume</p>
    <div class="qr">${svg}</div>
    <div class="cta">Scan to Check Time, Pause, Resume, or Add Voucher</div>
    <div class="url">${escapeHtml(url)}</div>
    <div class="rates">
      <div><strong>₱5</strong><span>5 hours</span></div>
      <div><strong>₱10</strong><span>10 hours</span></div>
      <div><strong>₱15</strong><span>15 hours</span></div>
      <div><strong>₱20</strong><span>20 hours</span></div>
    </div>
    <p class="foot">Buy vouchers at Bahay Ni Kendra &middot; Tap Pause Time anytime you take a break!</p>
  </div>
</body></html>`);
    w.document.close();
  }

  async function refresh() {
    try {
      const data = await api('/api/admin/dashboard');
      renderDashboard(data);
    } catch {
      // Unauthenticated -> login screen shown automatically
    }
  }

  // Login / Logout
  document.getElementById('admin-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    loginError.hidden = true;
    try {
      await api('/api/admin/login', 'POST', {
        password: document.getElementById('admin-password').value
      });
      document.getElementById('admin-password').value = '';
      await refresh();
    } catch (err) {
      loginError.textContent = err.message;
      loginError.hidden = false;
    }
  });

  document.getElementById('btn-logout').addEventListener('click', async () => {
    await api('/api/admin/logout', 'POST');
    dashScreen.hidden = true;
    loginScreen.hidden = false;
  });

  document.getElementById('btn-refresh').addEventListener('click', refresh);

  document.getElementById('btn-test-omada').addEventListener('click', async () => {
    try {
      const res = await api('/api/admin/omada/test', 'POST');
      showAlert(res.message);
    } catch (err) {
      showAlert(err.message, true);
    }
  });

  document.getElementById('btn-backup-now').addEventListener('click', async () => {
    try {
      const res = await api('/api/admin/backup', 'POST');
      showAlert(`Saved database backup: ${res.backup.file} (${Math.round(res.backup.size / 1024)} KB)`);
      await refresh();
    } catch (err) {
      showAlert(err.message, true);
    }
  });

  document.getElementById('btn-open-poster').addEventListener('click', () => {
    posterUrlInput.value = (dashData && dashData.portalUrl) || `${window.location.origin}/`;
    renderPosterQr();
    posterDialog.showModal();
  });
  posterUrlInput.addEventListener('input', renderPosterQr);
  document.getElementById('btn-print-poster').addEventListener('click', openPosterPrintWindow);
  posterDialog.addEventListener('click', (e) => { if (e.target === posterDialog) posterDialog.close(); });

  // Theme picker
  document.querySelectorAll('.theme-option').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api('/api/admin/settings', 'POST', { activeTheme: btn.dataset.theme });
        showAlert(`Active portal theme switched to "${btn.dataset.theme}".`);
        await refresh();
      } catch (err) {
        showAlert(err.message, true);
      }
    });
  });

  // Settings form
  document.getElementById('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/admin/settings', 'POST', {
        giftEnabled: document.getElementById('set-gift-enabled').checked,
        giftValidUntil: document.getElementById('set-gift-until').value,
        giftLabel: document.getElementById('set-gift-label').value,
        maxPausesPerVoucher: Number(document.getElementById('set-max-pauses').value || 0),
        maxPauseHoldDays: Number(document.getElementById('set-pause-hold-days').value || 0)
      });
      showAlert('Portal settings saved.');
      await refresh();
    } catch (err) {
      showAlert(err.message, true);
    }
  });

  // Preset voucher buttons
  document.querySelectorAll('.chip[data-mins]').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.getElementById('gen-mins').value = chip.dataset.mins;
      document.getElementById('gen-price').value = chip.dataset.price;
      document.getElementById('gen-note').value = chip.dataset.note;
      document.getElementById('gen-is-gift').checked = chip.dataset.gift === '1';
    });
  });

  // Voucher format selector & live sample preview
  const genFormatEl = document.getElementById('gen-format');
  const genLengthEl = document.getElementById('gen-length');
  const genPrefixEl = document.getElementById('gen-prefix');
  const genPreviewEl = document.getElementById('gen-preview');

  try {
    const savedFormat = localStorage.getItem('kendra_gen_format');
    const savedLength = localStorage.getItem('kendra_gen_length');
    if (savedFormat && genFormatEl.querySelector(`option[value="${savedFormat}"]`)) {
      genFormatEl.value = savedFormat;
    }
    if (savedLength && genLengthEl.querySelector(`option[value="${savedLength}"]`)) {
      genLengthEl.value = savedLength;
    }
  } catch {}

  function updateGenPreview() {
    const fmt = genFormatEl.value;
    const len = Number(genLengthEl.value) || 8;
    const prefix = (genPrefixEl.value || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8);
    const isWordMode = fmt === 'words' || fmt === 'word-only';
    genLengthEl.disabled = isWordMode;

    let sample = '';
    if (fmt === 'numbers') {
      sample = prefix + '4829173592'.slice(0, len);
    } else if (fmt === 'letters') {
      sample = prefix + 'KRMXTWNPQJ'.slice(0, len);
    } else if (fmt === 'words') {
      sample = prefix + 'MANGO482';
    } else if (fmt === 'word-only') {
      sample = prefix + 'BLUESTAR';
    } else {
      sample = prefix + 'X7F9K2M4P8'.slice(0, len);
    }
    genPreviewEl.innerHTML = `Sample code: <code>${escapeHtml(sample)}</code>`;
  }

  genFormatEl.addEventListener('change', () => {
    try { localStorage.setItem('kendra_gen_format', genFormatEl.value); } catch {}
    updateGenPreview();
  });
  genLengthEl.addEventListener('change', () => {
    try { localStorage.setItem('kendra_gen_length', genLengthEl.value); } catch {}
    updateGenPreview();
  });
  genPrefixEl.addEventListener('input', updateGenPreview);
  updateGenPreview();

  // Generate vouchers
  document.getElementById('gen-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/admin/vouchers/generate', 'POST', {
        count: Number(document.getElementById('gen-count').value),
        durationMinutes: Number(document.getElementById('gen-mins').value),
        pricePhp: Number(document.getElementById('gen-price').value),
        note: document.getElementById('gen-note').value,
        prefix: genPrefixEl.value,
        codeFormat: genFormatEl.value,
        codeLength: Number(genLengthEl.value),
        isGift: document.getElementById('gen-is-gift').checked
      });
      lastGeneratedVouchers = res.vouchers || [];
      document.getElementById('generated-title').textContent = `Generated ${res.count} Voucher Code(s)`;
      document.getElementById('generated-codes').textContent = lastGeneratedVouchers.map((v) => v.code).join('\n');
      document.getElementById('generated-box').hidden = false;
      showAlert(`Generated ${res.count} new voucher code(s).`);
      await refresh();
    } catch (err) {
      showAlert(err.message, true);
    }
  });

  document.getElementById('btn-copy-generated').addEventListener('click', () => {
    const text = document.getElementById('generated-codes').textContent;
    if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {});
    showAlert('Copied generated codes to clipboard.');
  });

  document.getElementById('btn-print-generated').addEventListener('click', () => {
    openVoucherPrintSheet(lastGeneratedVouchers, 'Kendra Voucher WiFi — New Vouchers');
  });

  document.getElementById('btn-print-unused').addEventListener('click', () => {
    const unused = (dashData && dashData.vouchers || []).filter((v) => v.status === 'unused' && !v.is_gift);
    openVoucherPrintSheet(unused, 'Kendra Voucher WiFi — Unused Paid Vouchers');
  });

  document.getElementById('voucher-filter').addEventListener('change', renderVouchers);

  // Delegated session & voucher actions
  document.body.addEventListener('click', async (e) => {
    const pauseMac = e.target.getAttribute('data-pause-mac');
    const resumeMac = e.target.getAttribute('data-resume-mac');
    const unbindCode = e.target.getAttribute('data-unbind-code');
    const revokeCode = e.target.getAttribute('data-revoke-code');
    const deleteCode = e.target.getAttribute('data-delete-code');
    try {
      if (pauseMac) {
        const r = await api('/api/admin/session/pause', 'POST', { clientMac: pauseMac });
        showAlert(r.message);
        await refresh();
      } else if (resumeMac) {
        const r = await api('/api/admin/session/resume', 'POST', { clientMac: resumeMac });
        showAlert(r.message);
        await refresh();
      } else if (unbindCode) {
        if (!window.confirm(`Unbind ${unbindCode} from its current device MAC? Remaining time will be kept so the customer can re-enter this code.`)) return;
        const r = await api('/api/admin/session/unbind', 'POST', { code: unbindCode });
        showAlert(r.message);
        await refresh();
      } else if (revokeCode) {
        await api('/api/admin/session/revoke', 'POST', { code: revokeCode });
        showAlert(`Revoked voucher ${revokeCode}.`);
        await refresh();
      } else if (deleteCode) {
        await api('/api/admin/vouchers/delete', 'POST', { code: deleteCode });
        showAlert(`Deleted unused voucher ${deleteCode}.`);
        await refresh();
      }
    } catch (err) {
      showAlert(err.message, true);
    }
  });

  refresh();
  window.setInterval(() => {
    if (!dashScreen.hidden) refresh();
  }, 10000);
})();
