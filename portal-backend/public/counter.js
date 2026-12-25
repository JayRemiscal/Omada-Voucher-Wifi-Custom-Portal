(function () {
  const loginScreen = document.getElementById('login-screen');
  const counterScreen = document.getElementById('counter-screen');
  const loginError = document.getElementById('login-error');
  const counterAlert = document.getElementById('counter-alert');
  const plansGrid = document.getElementById('plans-grid');
  const pendingSection = document.getElementById('pending-section');
  const pendingList = document.getElementById('pending-list');

  const scanDialog = document.getElementById('scan-dialog');
  const scanPlanTitle = document.getElementById('scan-plan-title');
  const scanStatusBanner = document.getElementById('scan-status-banner');
  const scanStatusText = document.getElementById('scan-status-text');
  const scanQrBox = document.getElementById('scan-qr-box');
  const scanCodeEl = document.getElementById('scan-code');
  const btnScanReturn = document.getElementById('btn-scan-return');

  let overviewData = null;
  let activeVoucher = null;
  let pollTimer = null;
  let alertTimer = null;

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatPhp(n) {
    return `\u20B1${Number(n || 0).toLocaleString()}`;
  }

  function formatDur(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (h > 0 && m === 0) return `${h} hr${h > 1 ? 's' : ''}`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m} mins`;
  }

  function showAlert(msg, isError = false) {
    window.clearTimeout(alertTimer);
    counterAlert.textContent = msg;
    counterAlert.className = 'alert' + (isError ? ' error' : '');
    counterAlert.hidden = false;
    alertTimer = window.setTimeout(() => { counterAlert.hidden = true; }, 4500);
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
      stopPolling();
      counterScreen.hidden = true;
      loginScreen.hidden = false;
      throw new Error(data.error || 'Counter PIN required.');
    }
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Error ${res.status}`);
    }
    return data;
  }

  function stopPolling() {
    if (pollTimer) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function openQrModal(voucher, planLabel) {
    activeVoucher = voucher;
    const portalBase = ((overviewData && overviewData.portalUrl) || `${window.location.origin}/`).replace(/\/+$/, '') + '/';
    const scanUrl = `${portalBase}?voucher=${encodeURIComponent(voucher.code)}`;

    scanPlanTitle.textContent = `${formatPhp(voucher.pricePhp)} \u00B7 ${planLabel || formatDur(voucher.durationSeconds)}`;
    scanCodeEl.textContent = voucher.code;
    scanQrBox.innerHTML = window.KendraQR.toSvg(scanUrl, {
      pixelSize: 256,
      quietZone: 4,
      fg: '#0f4c54',
      bg: '#ffffff'
    });

    setScanStatus(false);
    if (!scanDialog.open) scanDialog.showModal();
    startStatusPolling(voucher.code);
  }

  function setScanStatus(connected) {
    if (connected) {
      scanStatusBanner.className = 'scan-status connected';
      scanStatusText.textContent = '\u2713 Scanned & Connected! Customer is now online.';
      btnScanReturn.hidden = true;
    } else {
      scanStatusBanner.className = 'scan-status waiting';
      scanStatusText.textContent = 'Waiting for customer to scan QR\u2026';
      btnScanReturn.hidden = false;
    }
  }

  function startStatusPolling(code) {
    stopPolling();
    pollTimer = window.setInterval(async () => {
      if (!scanDialog.open || !activeVoucher || activeVoucher.code !== code) {
        stopPolling();
        return;
      }
      try {
        const res = await api(`/api/counter/status?code=${encodeURIComponent(code)}`);
        if (res.claimed) {
          setScanStatus(true);
          stopPolling();
          refresh();
        }
      } catch {
        // Keep modal open on transient error
      }
    }, 2000);
  }

  function renderOverview(data) {
    overviewData = data;
    loginScreen.hidden = true;
    counterScreen.hidden = false;

    const plans = data.planStock || [];
    plansGrid.innerHTML = plans.map((p, idx) => {
      const hasStock = p.available > 0;
      return `
        <button type="button" class="plan-tile" data-plan-idx="${idx}" ${hasStock ? '' : 'disabled'}>
          <span class="tile-price">${formatPhp(p.pricePhp)}</span>
          <span class="tile-label">${escapeHtml(p.label)}</span>
          <span class="tile-cta">${hasStock ? 'Show Voucher QR' : 'Out of Stock'}</span>
          <span class="tile-stock ${hasStock ? '' : 'empty'}">
            ${hasStock ? `${p.available} available` : 'Generate more in Admin'}
          </span>
        </button>
      `;
    }).join('');

    const pending = data.pending || [];
    if (!pending.length) {
      pendingSection.hidden = true;
      pendingList.innerHTML = '';
    } else {
      pendingSection.hidden = false;
      pendingList.innerHTML = pending.map((v) => `
        <div class="pending-row">
          <div class="pending-meta">
            <span class="pending-code">${escapeHtml(v.code)}</span>
            <span class="pending-plan">${formatPhp(v.pricePhp)} &middot; ${escapeHtml(formatDur(v.durationSeconds))}</span>
          </div>
          <div class="pending-actions">
            <button type="button" class="btn primary small" data-reshow-code="${escapeHtml(v.code)}">Show QR</button>
            <button type="button" class="btn danger-soft small" data-return-code="${escapeHtml(v.code)}">Return to Stock</button>
          </div>
        </div>
      `).join('');
    }
  }

  async function refresh() {
    try {
      const data = await api('/api/counter/overview');
      renderOverview(data);
    } catch {
      // Unauthenticated -> PIN screen shown automatically
    }
  }

  // Login / Logout
  document.getElementById('counter-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    loginError.hidden = true;
    try {
      await api('/api/counter/login', 'POST', {
        pin: document.getElementById('counter-pin').value
      });
      document.getElementById('counter-pin').value = '';
      await refresh();
    } catch (err) {
      loginError.textContent = err.message;
      loginError.hidden = false;
    }
  });

  document.getElementById('btn-logout').addEventListener('click', async () => {
    stopPolling();
    if (scanDialog.open) scanDialog.close();
    await api('/api/counter/logout', 'POST');
    counterScreen.hidden = true;
    loginScreen.hidden = false;
  });

  document.getElementById('btn-refresh').addEventListener('click', refresh);

  // Tap plan card -> dispense 1 unused admin-generated voucher QR
  plansGrid.addEventListener('click', async (e) => {
    const tile = e.target.closest('[data-plan-idx]');
    if (!tile || tile.disabled || !overviewData) return;
    const plan = overviewData.planStock[Number(tile.dataset.planIdx)];
    if (!plan) return;
    tile.disabled = true;
    try {
      const res = await api('/api/counter/dispense', 'POST', {
        minutes: plan.minutes,
        pricePhp: plan.pricePhp
      });
      openQrModal(res.voucher, plan.label);
      await refresh();
    } catch (err) {
      showAlert(err.message, true);
      await refresh();
    }
  });

  // Pending list actions (Re-show QR or Return to Stock)
  pendingList.addEventListener('click', async (e) => {
    const reshow = e.target.getAttribute('data-reshow-code');
    const ret = e.target.getAttribute('data-return-code');
    if (reshow && overviewData) {
      const item = (overviewData.pending || []).find((v) => v.code === reshow);
      if (item) openQrModal(item);
    } else if (ret) {
      try {
        const res = await api('/api/counter/release', 'POST', { code: ret });
        showAlert(res.message);
        await refresh();
      } catch (err) {
        showAlert(err.message, true);
        await refresh();
      }
    }
  });

  // Modal actions
  const closeModal = () => {
    stopPolling();
    activeVoucher = null;
    if (scanDialog.open) scanDialog.close();
    refresh();
  };
  document.getElementById('btn-scan-close').addEventListener('click', closeModal);
  document.getElementById('btn-scan-done').addEventListener('click', closeModal);
  scanDialog.addEventListener('close', stopPolling);

  document.getElementById('btn-scan-copy').addEventListener('click', () => {
    if (!activeVoucher) return;
    if (navigator.clipboard) navigator.clipboard.writeText(activeVoucher.code).catch(() => {});
    showAlert(`Copied ${activeVoucher.code}.`);
  });

  btnScanReturn.addEventListener('click', async () => {
    if (!activeVoucher) return;
    try {
      const res = await api('/api/counter/release', 'POST', { code: activeVoucher.code });
      closeModal();
      showAlert(res.message);
    } catch (err) {
      showAlert(err.message, true);
      await refresh();
    }
  });

  refresh();
  window.setInterval(() => {
    if (!counterScreen.hidden && !scanDialog.open) refresh();
  }, 10000);
})();
