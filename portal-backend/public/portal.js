(function () {
  function sanitizeHttpUrl(raw) {
    if (!raw || typeof raw !== 'string') return '';
    try {
      const parsed = new URL(raw.trim());
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.href;
      }
    } catch {}
    return '';
  }

  const qs = new URLSearchParams(window.location.search);
  const urlCtx = {
    clientMac: qs.get('clientMac') || qs.get('cid') || '',
    apMac: qs.get('apMac') || qs.get('ap') || '',
    gatewayMac: qs.get('gatewayMac') || '',
    ssidName: qs.get('ssidName') || qs.get('ssid') || '',
    radioId: qs.get('radioId') || qs.get('rid') || '',
    vid: qs.get('vid') || '',
    site: qs.get('site') || '',
    originUrl: sanitizeHttpUrl(qs.get('originUrl') || qs.get('redirectUrl') || '')
  };
  let savedOmadaCtx = {};
  try {
    savedOmadaCtx = JSON.parse(localStorage.getItem('kendra_omada_ctx') || '{}') || {};
  } catch {}
  if (urlCtx.clientMac) {
    savedOmadaCtx = { ...savedOmadaCtx, ...Object.fromEntries(Object.entries(urlCtx).filter(([, v]) => v !== '')) };
    try { localStorage.setItem('kendra_omada_ctx', JSON.stringify(savedOmadaCtx)); } catch {}
  }
  const omadaCtx = urlCtx.clientMac ? urlCtx : savedOmadaCtx;
  const previewThemeParam = qs.get('theme') || '';
  let pendingScannedVoucher = (qs.get('voucher') || qs.get('code') || '').trim();
  if (pendingScannedVoucher && window.history && window.history.replaceState) {
    const cleanParams = new URLSearchParams(window.location.search);
    cleanParams.delete('voucher');
    cleanParams.delete('code');
    const qsStr = cleanParams.toString();
    window.history.replaceState({}, '', `${window.location.pathname}${qsStr ? `?${qsStr}` : ''}`);
  }

  const el = {
    html: document.documentElement,
    metaTheme: document.getElementById('meta-theme-color'),
    favicon: document.getElementById('favicon-link'),
    emblem: document.getElementById('theme-emblem'),
    eyebrowText: document.getElementById('eyebrow-text'),
    greeting: document.getElementById('greeting'),
    intro: document.getElementById('intro-copy'),
    footer: document.getElementById('portal-footer'),
    portalBanner: document.getElementById('portal-banner'),
    ratesList: document.getElementById('rates-list'),
    lowTimeAlert: document.getElementById('low-time-alert'),
    notice: document.getElementById('oper-hint'),
    loginView: document.getElementById('login-view'),
    sessionView: document.getElementById('session-view'),
    loginForm: document.getElementById('login-form'),
    voucherInput: document.getElementById('voucherCode'),
    btnLogin: document.getElementById('button-login'),
    btnText: document.getElementById('btn-text'),
    btnSpinner: document.getElementById('btn-spinner'),
    sessionBox: document.getElementById('session-box'),
    sessionBadgeText: document.getElementById('session-badge-text'),
    sessionCodeChip: document.getElementById('session-code-chip'),
    timerRemaining: document.getElementById('timer-remaining'),
    timerCaption: document.getElementById('timer-caption'),
    metaExpiryLabel: document.getElementById('meta-expiry-label'),
    metaExpiryVal: document.getElementById('meta-expiry-val'),
    metaRemainingPauses: document.getElementById('meta-remaining-pauses'),
    metaPausesVal: document.getElementById('meta-pauses-val'),
    btnPause: document.getElementById('btn-pause'),
    btnResume: document.getElementById('btn-resume'),
    btnResumeText: document.getElementById('btn-resume-text'),
    btnBrowse: document.getElementById('btn-browse'),
    btnSaveShortcut: document.getElementById('btn-save-shortcut'),
    demoBar: document.getElementById('demo-bar'),
    demoDevice: document.getElementById('demo-device'),
    giftFloat: document.getElementById('gift-float'),
    giftDialog: document.getElementById('gift-dialog'),
    giftCodeVal: document.getElementById('gift-code-value'),
    giftLabel: document.getElementById('gift-label'),
    giftCopyBtn: document.getElementById('gift-copy-btn'),
    giftCopyText: document.getElementById('gift-copy-text'),
    giftApplyBtn: document.getElementById('gift-apply-btn'),
    helpDialog: document.getElementById('help'),
    helpBtn: document.getElementById('help-button'),
    shortcutDialog: document.getElementById('shortcut-dialog'),
    shortcutSteps: document.getElementById('shortcut-steps'),
    shortcutUrlText: document.getElementById('shortcut-url-text'),
    shortcutCopyBtn: document.getElementById('shortcut-copy-btn'),
    shortcutCopyText: document.getElementById('shortcut-copy-text'),
    btnTopupOpen: document.getElementById('btn-topup-open'),
    topupDialog: document.getElementById('topup-dialog'),
    topupForm: document.getElementById('topup-form'),
    topupCode: document.getElementById('topupCode'),
    topupError: document.getElementById('topup-error'),
    btnTopupSubmit: document.getElementById('btn-topup-submit'),
    topupBtnText: document.getElementById('topup-btn-text')
  };

  let state = {
    omadaMode: '',
    theme: 'christmas-newyear',
    maxPausesPerVoucher: 0,
    minPausePricePhp: 0,
    session: null,
    sessionSyncedAt: 0,
    gift: null,
    claimedGiftCode: ''
  };
  let noticeTimer = null;
  let giftMotionStop = null;

  function activeMac() {
    if (omadaCtx.clientMac) return omadaCtx.clientMac;
    if (state.omadaMode === 'demo') {
      if (el.demoDevice) return el.demoDevice.value;
      return localStorage.getItem('kendra_demo_mac') || 'AA-BB-CC-11-22-01';
    }
    return '';
  }

  function formatHMS(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return [h, m, sec].map((n) => String(n).padStart(2, '0')).join(':');
  }

  function formatShortDuration(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${sec}s`;
    return `${sec}s`;
  }

  function formatClockTime(ms) {
    if (!ms) return '--:--';
    return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  function showNotice(msg, tone = 'error', persistMs = 4500) {
    window.clearTimeout(noticeTimer);
    el.notice.textContent = msg;
    el.notice.className = 'notice' + (tone === 'success' ? ' success' : tone === 'info' ? ' info' : '');
    el.notice.style.display = 'block';
    if (persistMs > 0) {
      noticeTimer = window.setTimeout(() => {
        el.notice.style.display = 'none';
      }, persistMs);
    }
  }

  function hideNotice() {
    window.clearTimeout(noticeTimer);
    el.notice.style.display = 'none';
  }

  function applyBanner(banner) {
    if (!el.portalBanner) return;
    if (banner && banner.enabled && banner.text) {
      el.portalBanner.textContent = banner.text;
      const tone = banner.tone === 'info' || banner.tone === 'warn' ? banner.tone : 'promo';
      el.portalBanner.className = `portal-banner ${tone}`;
      el.portalBanner.hidden = false;
    } else {
      el.portalBanner.hidden = true;
    }
  }

  function applyPlans(plans, minPausePricePhp = 0) {
    if (!el.ratesList || !Array.isArray(plans) || !plans.length) return;
    const minPause = Number(minPausePricePhp || 0);
    el.ratesList.innerHTML = '';
    for (const p of plans) {
      const wrap = document.createElement('div');
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = p.label || '';
      dd.textContent = `\u20B1${Number(p.pricePhp || 0).toLocaleString()}`;
      if (minPause > 0) {
        const perk = document.createElement('span');
        const hasPause = Number(p.pricePhp || 0) >= minPause;
        perk.className = hasPause ? 'rate-perk' : 'rate-perk muted';
        perk.textContent = hasPause ? '\u23F8 Pause' : 'Continuous';
        wrap.appendChild(perk);
      }
      wrap.appendChild(dt);
      wrap.appendChild(dd);
      el.ratesList.appendChild(wrap);
    }
  }

  function applyTheme(themeName) {
    const t = themeName === 'normal' ? 'normal' : 'christmas-newyear';
    state.theme = t;
    el.html.setAttribute('data-theme', t);
    if (t === 'normal') {
      el.metaTheme.content = '#3b8bd4';
      el.emblem.src = '/assets/normal/wifi-emblem.png';
      el.emblem.width = 260;
      el.emblem.height = 144;
      el.eyebrowText.textContent = 'Fast & Reliable WiFi';
      el.greeting.innerHTML = 'Welcome!<span class="greeting-sub" id="greeting-sub"></span>';
      el.footer.innerHTML = `&copy; ${new Date().getFullYear()} Kendra Voucher WiFi`;
    } else {
      el.metaTheme.content = '#081a3d';
      el.emblem.src = '/assets/christmas-newyear/holiday-emblem.png';
      el.emblem.width = 340;
      el.emblem.height = 147;
      el.eyebrowText.innerHTML = 'Season&rsquo;s Greetings &middot; 2027';
      el.greeting.innerHTML = 'Merry Christmas<span class="greeting-sub" id="greeting-sub">&amp; Happy New Year!</span>';
      el.footer.innerHTML = '&copy; 2026&ndash;2027 Kendra Voucher WiFi';
    }
  }

  async function api(url, method = 'GET', body = null) {
    const opts = { method, headers: { Accept: 'application/json' } };
    if (body !== null) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({ ok: false, error: 'Unexpected server response.' }));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  function renderView() {
    const s = state.session;
    if (!s) {
      el.loginView.hidden = false;
      el.sessionView.hidden = true;
      el.intro.textContent = 'Enter your voucher code to get online.';
    } else {
      el.loginView.hidden = true;
      el.sessionView.hidden = false;
      const isPaused = s.status === 'paused';
      const canPause = s.canPause !== false;
      const minPause = Number(s.minPausePricePhp ?? state.minPausePricePhp ?? 0);
      el.sessionBox.classList.toggle('is-paused', isPaused);
      el.sessionBadgeText.textContent = isPaused ? 'Paused' : 'Connected';
      el.sessionCodeChip.textContent = s.code;
      el.intro.textContent = isPaused
        ? 'Your Wi-Fi timer is paused. Tap Resume Time whenever you\u2019re ready to reconnect.'
        : canPause
          ? 'You are connected! You can pause your timer anytime if you need a break.'
          : `You are connected! Continuous plan \u2014 add a \u20B1${minPause}+ voucher anytime to unlock Pause & Resume.`;
      el.btnPause.hidden = isPaused || !canPause;
      el.btnResume.hidden = !isPaused;
      el.btnBrowse.hidden = isPaused;
      el.btnBrowse.href = sanitizeHttpUrl(omadaCtx.originUrl) || 'https://www.google.com';

      const maxPauses = Number(s.maxPausesPerVoucher ?? state.maxPausesPerVoucher ?? 0);
      const usedPauses = Number(s.pauseCount || 0);
      if (!canPause && !isPaused) {
        el.metaRemainingPauses.textContent = `\u20B1${minPause}+ only`;
        el.btnPause.disabled = true;
      } else if (maxPauses > 0) {
        const left = Math.max(0, maxPauses - usedPauses);
        el.metaRemainingPauses.textContent = `${left} left`;
        el.btnPause.disabled = left === 0;
      } else {
        el.metaRemainingPauses.textContent = 'Unlimited';
        el.btnPause.disabled = false;
      }
      el.metaPausesVal.textContent = String(usedPauses);
      el.btnResumeText.textContent = 'Resume Time';
      renderLiveTick();
    }

    // Floating gift visibility
    const showGift = Boolean(state.gift && state.gift.showFloating && !s);
    if (showGift) {
      el.giftFloat.hidden = false;
      el.giftFloat.classList.remove('gift-retired');
      startGiftFloating();
    } else {
      stopGiftFloating();
      el.giftFloat.hidden = true;
    }
  }

  function renderLiveTick() {
    const s = state.session;
    if (!s) return;
    const elapsedSinceSync = Math.floor((Date.now() - state.sessionSyncedAt) / 1000);

    if (s.status === 'active') {
      const rem = Math.max(0, s.remainingSeconds - elapsedSinceSync);
      el.timerRemaining.textContent = formatHMS(rem);
      el.timerCaption.textContent = 'Remaining Wi-Fi Time';
      el.metaExpiryLabel.textContent = 'Expires at';
      el.metaExpiryVal.textContent = formatClockTime(s.expiresAt);
      if (el.lowTimeAlert) {
        el.lowTimeAlert.hidden = !(rem > 0 && rem <= 900);
      }
      if (rem === 0) {
        // Re-sync with server when timer reaches zero
        loadPortalState();
      }
    } else {
      el.timerRemaining.textContent = formatHMS(s.remainingSeconds);
      el.timerCaption.textContent = 'Remaining Wi-Fi Time';
      el.metaExpiryLabel.textContent = 'Expires at';
      el.metaExpiryVal.textContent = 'Paused';
      el.btnResumeText.textContent = 'Resume Time';
      if (el.lowTimeAlert) {
        el.lowTimeAlert.hidden = true;
      }
    }
  }

  // Smooth full-screen roaming gift animation
  function startGiftFloating() {
    if (giftMotionStop) return;
    const prefersReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const pad = 14;
    let gx = Math.max(pad, window.innerWidth - 108);
    let gy = Math.max(pad, Math.min(window.innerHeight * 0.22, window.innerHeight - 108));
    const baseSpeed = window.innerWidth < 600 ? 50 : 66;
    let vx = -baseSpeed * 0.85;
    let vy = baseSpeed * 0.62;
    let paused = false;
    let running = true;
    let swayTime = 0;
    let lastTs = 0;
    let rafId = 0;

    const place = (x, y) => {
      el.giftFloat.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`;
    };
    place(gx, gy);

    const onEnter = (e) => { if (e.pointerType === 'mouse') paused = true; };
    const onLeave = (e) => { if (e.pointerType === 'mouse') paused = false; };
    const onResize = () => {
      const maxX = Math.max(pad, window.innerWidth - el.giftFloat.offsetWidth - pad);
      const maxY = Math.max(pad, window.innerHeight - el.giftFloat.offsetHeight - pad);
      gx = Math.min(Math.max(gx, pad), maxX);
      gy = Math.min(Math.max(gy, pad), maxY);
      place(gx, gy);
    };

    el.giftFloat.addEventListener('pointerenter', onEnter);
    el.giftFloat.addEventListener('pointerleave', onLeave);
    window.addEventListener('resize', onResize);

    if (!prefersReduced) {
      const tick = (ts) => {
        if (!running) return;
        if (!lastTs) lastTs = ts;
        const dt = Math.min((ts - lastTs) / 1000, 0.05);
        lastTs = ts;
        if (!paused && !document.hidden && !el.giftDialog.open && !el.helpDialog.open) {
          swayTime += dt;
          const maxX = Math.max(pad, window.innerWidth - el.giftFloat.offsetWidth - pad);
          const maxY = Math.max(pad, window.innerHeight - el.giftFloat.offsetHeight - pad);
          gx += (vx + Math.sin(swayTime * 1.4) * 14) * dt;
          gy += (vy + Math.cos(swayTime * 1.8) * 16) * dt;
          if (gx <= pad) { gx = pad; vx = Math.abs(vx); }
          else if (gx >= maxX) { gx = maxX; vx = -Math.abs(vx); }
          if (gy <= pad) { gy = pad; vy = Math.abs(vy); }
          else if (gy >= maxY) { gy = maxY; vy = -Math.abs(vy); }
          place(gx, gy);
        }
        rafId = window.requestAnimationFrame(tick);
      };
      rafId = window.requestAnimationFrame(tick);
    }

    giftMotionStop = () => {
      running = false;
      window.cancelAnimationFrame(rafId);
      el.giftFloat.removeEventListener('pointerenter', onEnter);
      el.giftFloat.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('resize', onResize);
      giftMotionStop = null;
    };
  }

  function stopGiftFloating() {
    if (giftMotionStop) giftMotionStop();
  }

  async function loadPortalState() {
    try {
      const mac = activeMac();
      const params = new URLSearchParams();
      if (mac) params.set('clientMac', mac);
      if (previewThemeParam) params.set('theme', previewThemeParam);
      const query = params.toString();
      let data = await api(`/api/portal/state${query ? `?${query}` : ''}`);

      // If server confirms Demo Mode and we haven't passed a demo device MAC yet, fetch for selected demo phone
      if (data.omadaMode === 'demo' && !mac && el.demoDevice) {
        state.omadaMode = 'demo';
        const demoParams = new URLSearchParams({ clientMac: el.demoDevice.value });
        if (previewThemeParam) demoParams.set('theme', previewThemeParam);
        data = await api(`/api/portal/state?${demoParams.toString()}`);
      }

      state.omadaMode = data.omadaMode;
      state.maxPausesPerVoucher = Number(data.maxPausesPerVoucher || 0);
      state.minPausePricePhp = Number(data.minPausePricePhp || 0);
      if (data.clientMac && !omadaCtx.clientMac) {
        omadaCtx.clientMac = data.clientMac;
        try {
          localStorage.setItem('kendra_omada_ctx', JSON.stringify({ ...omadaCtx, clientMac: data.clientMac }));
        } catch {}
      }
      state.session = data.session;
      state.sessionSyncedAt = Date.now();
      state.gift = data.gift;

      applyTheme(data.theme);
      applyBanner(data.banner);
      applyPlans(data.plans, state.minPausePricePhp);
      el.demoBar.hidden = data.omadaMode !== 'demo' || Boolean(omadaCtx.clientMac);
      renderView();

      // Handle Scan-to-Connect QR (?voucher=CODE) once on initial load
      if (pendingScannedVoucher) {
        const scanned = pendingScannedVoucher;
        pendingScannedVoucher = '';
        if (state.session) {
          if (el.topupDialog && el.topupCode) {
            el.topupError.style.display = 'none';
            el.topupCode.value = scanned;
            el.topupDialog.showModal();
          }
        } else {
          el.voucherInput.value = scanned;
          el.voucherInput.classList.remove('voucher-applied');
          void el.voucherInput.offsetWidth;
          el.voucherInput.classList.add('voucher-applied');
          redeemCode(scanned);
        }
      }
    } catch (err) {
      showNotice(err.message);
    }
  }

  async function redeemCode(code) {
    hideNotice();
    const clean = String(code || '').trim();
    if (!clean) {
      showNotice('Please enter your voucher code.');
      el.voucherInput.focus();
      return;
    }

    el.btnLogin.setAttribute('aria-busy', 'true');
    el.btnText.textContent = 'Connecting\u2026';
    el.btnSpinner.style.display = 'inline-block';
    try {
      const data = await api('/api/portal/redeem', 'POST', {
        ...omadaCtx,
        clientMac: activeMac(),
        code: clean
      });
      state.session = data.session;
      state.sessionSyncedAt = Date.now();
      if (state.gift) state.gift.showFloating = false;
      el.voucherInput.value = '';
      showNotice(data.message || 'Connected!', 'success', 6000);
      renderView();
    } catch (err) {
      showNotice(err.message, 'error', 5000);
    } finally {
      el.btnLogin.removeAttribute('aria-busy');
      el.btnText.textContent = 'Connect to Internet';
      el.btnSpinner.style.display = 'none';
    }
  }

  // Event wiring
  el.loginForm.addEventListener('submit', (e) => {
    e.preventDefault();
    redeemCode(el.voucherInput.value);
  });

  el.voucherInput.addEventListener('input', hideNotice);

  el.btnPause.addEventListener('click', async () => {
    el.btnPause.disabled = true;
    try {
      const data = await api('/api/portal/pause', 'POST', {
        ...omadaCtx,
        clientMac: activeMac()
      });
      state.session = data.session;
      state.sessionSyncedAt = Date.now();
      showNotice(data.message, 'info', 6000);
      renderView();
    } catch (err) {
      showNotice(err.message);
    } finally {
      el.btnPause.disabled = false;
    }
  });

  el.btnResume.addEventListener('click', async () => {
    el.btnResume.disabled = true;
    try {
      const data = await api('/api/portal/resume', 'POST', {
        ...omadaCtx,
        clientMac: activeMac()
      });
      state.session = data.session;
      state.sessionSyncedAt = Date.now();
      showNotice(data.message, 'success', 7000);
      renderView();
    } catch (err) {
      showNotice(err.message);
    } finally {
      el.btnResume.disabled = false;
    }
  });

  // Floating Gift Click -> calls strict backend 1-MAC = 1-Gift dispenser
  el.giftFloat.addEventListener('click', async () => {
    try {
      const data = await api('/api/portal/gift/claim', 'POST', { clientMac: activeMac() });
      state.claimedGiftCode = data.code;
      el.giftCodeVal.textContent = data.code;
      el.giftLabel.textContent = data.label + (data.validUntil ? ` (Valid until ${data.validUntil})` : '');
      el.giftDialog.showModal();
      // Mark claimed locally so floating gift smoothly retires
      if (state.gift) state.gift.showFloating = false;
      el.giftFloat.classList.add('gift-retired');
      window.setTimeout(() => {
        stopGiftFloating();
        el.giftFloat.hidden = true;
      }, 320);
    } catch (err) {
      showNotice(err.message, 'info', 5000);
      loadPortalState();
    }
  });

  el.giftDialog.addEventListener('click', (e) => {
    if (e.target === el.giftDialog) el.giftDialog.close();
  });

  el.giftCopyBtn.addEventListener('click', () => {
    const code = state.claimedGiftCode;
    if (!code) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code).catch(() => {});
    }
    el.giftCopyText.textContent = 'Copied!';
    window.setTimeout(() => { el.giftCopyText.textContent = 'Copy'; }, 1600);
  });

  el.giftApplyBtn.addEventListener('click', () => {
    const code = state.claimedGiftCode;
    el.giftDialog.close();
    if (!code) return;
    el.voucherInput.value = code;
    el.voucherInput.classList.remove('voucher-applied');
    void el.voucherInput.offsetWidth;
    el.voucherInput.classList.add('voucher-applied');
    redeemCode(code);
  });

  el.helpBtn.addEventListener('click', () => el.helpDialog.showModal());
  el.helpDialog.addEventListener('click', (e) => {
    if (e.target === el.helpDialog) el.helpDialog.close();
  });

  // Home Screen Shortcut helper (native install prompt when HTTPS, clear visual modal over HTTP)
  let deferredInstallPrompt = null;
  const isStandalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
    || window.navigator.standalone === true;
  if (isStandalone && el.btnSaveShortcut) {
    el.btnSaveShortcut.hidden = true;
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
  });

  function copyTextSafely(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(() => {
        const tmp = document.createElement('textarea');
        tmp.value = text;
        tmp.setAttribute('readonly', '');
        tmp.style.position = 'fixed';
        tmp.style.opacity = '0';
        document.body.appendChild(tmp);
        tmp.select();
        try { document.execCommand('copy'); } catch {}
        document.body.removeChild(tmp);
      });
    }
    const tmp = document.createElement('textarea');
    tmp.value = text;
    tmp.setAttribute('readonly', '');
    tmp.style.position = 'fixed';
    tmp.style.opacity = '0';
    document.body.appendChild(tmp);
    tmp.select();
    try { document.execCommand('copy'); } catch {}
    document.body.removeChild(tmp);
    return Promise.resolve();
  }

  function populateShortcutInstructions() {
    const ua = navigator.userAgent || '';
    const isIos = /iphone|ipad|ipod/i.test(ua);
    const isAndroidWebView = /android/i.test(ua) && (/;\s*wv\)/i.test(ua) || /captiveportal/i.test(ua));
    const isSamsung = /samsungbrowser/i.test(ua);
    const portalHomeUrl = `${window.location.origin}/`;

    el.shortcutUrlText.textContent = portalHomeUrl;

    let steps;
    if (isIos) {
      steps = [
        'Tap the <strong>Share</strong> icon (square with upward arrow) at the bottom of Safari.',
        'Scroll down and tap <strong>Add to Home Screen</strong>.',
        'Tap <strong>Add</strong> at the top-right to place the <strong>Kendra WiFi</strong> icon on your Home Screen.'
      ];
    } else if (isAndroidWebView) {
      steps = [
        'You are inside the Wi-Fi Sign-in popup. Tap <strong>Copy Link</strong> below first.',
        'Open <strong>Google Chrome</strong> and paste the link in the address bar.',
        'In Chrome, tap <strong>⋮</strong> (top-right) &rarr; <strong>Add to Home screen</strong> &rarr; <strong>Add</strong>.'
      ];
    } else if (isSamsung) {
      steps = [
        'Tap the <strong>Menu (☰)</strong> button at the bottom-right.',
        'Tap <strong>Add page to</strong> &rarr; <strong>Home screen</strong>.',
        'Tap <strong>Add</strong> to save the <strong>Kendra WiFi</strong> icon.'
      ];
    } else {
      steps = [
        'Tap the <strong>⋮</strong> menu button at the top-right of Chrome.',
        'Tap <strong>Add to Home screen</strong> (or <strong>Create shortcut</strong>).',
        'Tap <strong>Add</strong> — you&rsquo;ll get a <strong>Kendra WiFi</strong> icon right on your Home Screen!'
      ];
    }
    el.shortcutSteps.innerHTML = steps.map((s) => `<li>${s}</li>`).join('');
  }

  if (el.btnSaveShortcut) {
    el.btnSaveShortcut.addEventListener('click', async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        const choice = await deferredInstallPrompt.userChoice.catch(() => null);
        deferredInstallPrompt = null;
        if (choice && choice.outcome === 'accepted') {
          el.btnSaveShortcut.hidden = true;
          showNotice('Kendra WiFi shortcut added to your Home Screen!', 'success', 5000);
          return;
        }
      }
      populateShortcutInstructions();
      el.shortcutDialog.showModal();
    });
  }

  if (el.shortcutDialog) {
    el.shortcutDialog.addEventListener('click', (e) => {
      if (e.target === el.shortcutDialog) el.shortcutDialog.close();
    });
  }

  if (el.shortcutCopyBtn) {
    el.shortcutCopyBtn.addEventListener('click', async () => {
      await copyTextSafely(`${window.location.origin}/`);
      el.shortcutCopyText.textContent = 'Copied!';
      window.setTimeout(() => { el.shortcutCopyText.textContent = 'Copy Link'; }, 1800);
    });
  }

  // Add Voucher / Top-Up Time Modal
  if (el.lowTimeAlert && el.topupDialog) {
    el.lowTimeAlert.addEventListener('click', () => {
      el.topupError.style.display = 'none';
      el.topupCode.value = '';
      el.topupDialog.showModal();
      el.topupCode.focus();
    });
  }
  if (el.btnTopupOpen && el.topupDialog) {
    el.btnTopupOpen.addEventListener('click', () => {
      el.topupError.style.display = 'none';
      el.topupCode.value = '';
      el.topupDialog.showModal();
      el.topupCode.focus();
    });
    el.topupDialog.addEventListener('click', (e) => {
      if (e.target === el.topupDialog) el.topupDialog.close();
    });
    el.topupCode.addEventListener('input', () => {
      el.topupError.style.display = 'none';
    });
    el.topupForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = el.topupCode.value.trim();
      if (!code) return;
      el.topupError.style.display = 'none';
      el.btnTopupSubmit.disabled = true;
      el.topupBtnText.textContent = 'Adding Time\u2026';
      try {
        const data = await api('/api/portal/topup', 'POST', {
          ...omadaCtx,
          clientMac: activeMac(),
          code
        });
        state.session = data.session;
        state.sessionSyncedAt = Date.now();
        el.topupDialog.close();
        showNotice(data.message || 'Time added!', 'success', 6000);
        renderView();
      } catch (err) {
        el.topupError.textContent = err.message;
        el.topupError.style.display = 'block';
      } finally {
        el.btnTopupSubmit.disabled = false;
        el.topupBtnText.textContent = 'Add Time Now';
      }
    });
  }

  // Demo controls
  if (el.demoDevice) {
    const savedMac = localStorage.getItem('kendra_demo_mac');
    if (savedMac && [...el.demoDevice.options].some((o) => o.value === savedMac)) {
      el.demoDevice.value = savedMac;
    }
    el.demoDevice.addEventListener('change', () => {
      localStorage.setItem('kendra_demo_mac', el.demoDevice.value);
      hideNotice();
      loadPortalState();
    });
  }
  document.querySelectorAll('.demo-chip[data-fill]').forEach((btn) => {
    btn.addEventListener('click', () => {
      el.voucherInput.value = btn.getAttribute('data-fill');
      el.voucherInput.focus();
    });
  });

  // Tick timer display smoothly every second
  window.setInterval(renderLiveTick, 1000);
  loadPortalState();
})();
