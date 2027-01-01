(function () {
  const loginScreen = document.getElementById('login-screen');
  const dashScreen = document.getElementById('dashboard-screen');
  const loginError = document.getElementById('login-error');
  const dashAlert = document.getElementById('dash-alert');
  const posterDialog = document.getElementById('poster-dialog');
  const posterUrlInput = document.getElementById('poster-url-input');
  const posterQrBox = document.getElementById('poster-qr-box');
  const posterUrlCaption = document.getElementById('poster-url-caption');
  const posterRatesPreview = document.getElementById('poster-rates-preview');
  const quickSellDialog = document.getElementById('quicksell-dialog');
  const quickSellGrid = document.getElementById('quicksell-grid');
  const genPresetsEl = document.getElementById('gen-presets');
  const plansEditorList = document.getElementById('plans-editor-list');
  const sessionSearchInput = document.getElementById('session-search');
  const voucherSearchInput = document.getElementById('voucher-search');
  const logSearchInput = document.getElementById('log-search');
  const logFilterSelect = document.getElementById('log-filter');
  const msgFilterSelect = document.getElementById('msg-filter');

  let dashData = null;
  let lastGeneratedVouchers = [];
  let lastQuickSell = null;
  let lastQuickSellPlan = null;
  let editablePlans = [];
  let plansDirty = false;
  let salesChartDays = 7;
  let selectedChartDate = '';
  let alertTimer = null;
  const replyDrafts = new Map();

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

    const counterLink = document.getElementById('link-counter-qr');
    if (counterLink && data.counterPath) {
      counterLink.href = data.counterPath;
    }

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
      renderSalesChart(data.sales.daily || []);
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
    const tsEl = document.getElementById('stat-trials-suki');
    if (tsEl) tsEl.textContent = `${data.stats.trialClaimsCount || 0} / ${data.stats.sukiRewardsCount || 0}`;

    // Tab count badges & Security Alert banner
    const sessBadge = document.getElementById('tab-badge-sessions');
    const vouchBadge = document.getElementById('tab-badge-vouchers');
    const alertBadge = document.getElementById('tab-badge-alerts');
    if (sessBadge) sessBadge.textContent = String((data.stats.activeSessions || 0) + (data.stats.pausedSessions || 0));
    if (vouchBadge) vouchBadge.textContent = String(data.stats.unusedPaid || 0);

    const unreadAlerts = Number(data.unreadAlertCount || 0);
    const unreadMsgs = Number(data.unreadMessageCount || 0);
    const msgBadge = document.getElementById('tab-badge-messages');
    if (msgBadge) {
      msgBadge.hidden = unreadMsgs === 0;
      msgBadge.textContent = `💬 ${unreadMsgs}`;
    }
    if (alertBadge) {
      alertBadge.hidden = unreadAlerts === 0;
      alertBadge.textContent = `⚠ ${unreadAlerts}`;
    }
    const titleParts = [];
    if (unreadAlerts > 0) titleParts.push(`⚠${unreadAlerts}`);
    if (unreadMsgs > 0) titleParts.push(`💬${unreadMsgs}`);
    document.title = titleParts.length
      ? `(${titleParts.join(' ')}) Kendra WiFi Admin`
      : 'Kendra Voucher WiFi — Admin';
    renderAlerts(data.alerts || [], unreadAlerts);
    renderMessages(data.messages || [], unreadMsgs);

    // Settings
    document.querySelectorAll('.theme-option').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.theme === data.settings.activeTheme);
    });
    document.getElementById('set-gift-enabled').checked = data.settings.giftEnabled;
    document.getElementById('set-gift-until').value = data.settings.giftValidUntil || '';
    document.getElementById('set-gift-label').value = data.settings.giftLabel || '';
    document.getElementById('set-max-pauses').value = data.settings.maxPausesPerVoucher || 0;
    document.getElementById('set-pause-hold-days').value = data.settings.maxPauseHoldDays || 0;
    document.getElementById('set-min-pause-price').value = data.settings.minPausePricePhp || 0;
    document.getElementById('set-banner-enabled').checked = Boolean(data.settings.bannerEnabled);
    document.getElementById('set-banner-tone').value = data.settings.bannerTone || 'promo';
    document.getElementById('set-banner-text').value = data.settings.bannerText || '';
    document.getElementById('set-trial-enabled').checked = Boolean(data.settings.trialEnabled);
    document.getElementById('set-trial-minutes').value = data.settings.trialMinutes || 15;
    document.getElementById('set-suki-enabled').checked = Boolean(data.settings.sukiEnabled);
    document.getElementById('set-suki-target').value = data.settings.sukiTargetStamps || 5;
    document.getElementById('set-suki-reward-mins').value = data.settings.sukiRewardMinutes || 120;
    document.getElementById('set-suki-min-price').value = data.settings.sukiMinPricePhp || 5;

    const DEFAULT_PLANS = [
      { label: '5 hours', minutes: 300, pricePhp: 5 },
      { label: '10 hours', minutes: 600, pricePhp: 10 },
      { label: '15 hours', minutes: 900, pricePhp: 15 },
      { label: '20 hours', minutes: 1200, pricePhp: 20 }
    ];
    const plans = Array.isArray(data.settings.plans) && data.settings.plans.length
      ? data.settings.plans
      : DEFAULT_PLANS;
    renderQuickSellButtons(plans, data.vouchers || []);
    renderGeneratorPresets(plans);
    renderPosterRatesPreview(plans);
    if (!plansDirty) {
      editablePlans = plans.map((p) => ({ ...p }));
      renderPlansEditor();
    }

    renderSessions();
    renderVouchers();
    renderLogs();
  }

  function renderLogs() {
    if (!dashData) return;
    const logsBody = document.getElementById('logs-body');
    const q = (logSearchInput.value || '').trim().toLowerCase();
    const actionFilter = logFilterSelect.value || 'all';
    const list = (dashData.pauseLogs || []).filter((l) => {
      if (actionFilter !== 'all') {
        if (actionFilter === 'expire') {
          if (l.action !== 'expire' && l.action !== 'pause_expire') return false;
        } else if (l.action !== actionFilter) {
          return false;
        }
      }
      if (!q) return true;
      return (
        String(l.voucher_code || '').toLowerCase().includes(q) ||
        String(l.client_mac || '').toLowerCase().includes(q) ||
        String(l.device_name || '').toLowerCase().includes(q) ||
        String(l.action || '').toLowerCase().includes(q)
      );
    });
    if (!list.length) {
      logsBody.innerHTML = `<tr><td colspan="4" class="empty">${q || actionFilter !== 'all' ? 'No activity matches your search.' : 'No activity yet.'}</td></tr>`;
      return;
    }
    logsBody.innerHTML = list.map((l) => {
      const cls =
        (l.action === 'share_blocked' || l.action === 'double_gift' || l.action === 'double_trial') ? 'alert-danger'
          : l.action === 'trial' ? 'trial'
          : l.action === 'suki_reward' ? 'suki'
          : l.action === 'extend' ? 'extend'
          : (l.action === 'topup' || l.action === 'unbind') ? 'topup'
          : (l.action === 'resume' || l.action === 'activate') ? 'active'
          : l.action === 'pause' ? 'paused'
          : 'expired';
      const who = l.device_name ? `${l.device_name} (${l.client_mac})` : l.client_mac;
      return `
        <tr>
          <td><span class="pill ${cls}">${escapeHtml(l.action)}</span></td>
          <td class="mono">${escapeHtml(l.voucher_code)}<br><small style="color:#64748b">${escapeHtml(who)}</small></td>
          <td>${l.added_seconds > 0 ? `+${formatDur(l.added_seconds)}` : '—'}</td>
          <td>${new Date(l.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}</td>
        </tr>
      `;
    }).join('');
  }

  function renderAlerts(alerts, unreadCount) {
    const bar = document.getElementById('security-alert-bar');
    const barTitle = document.getElementById('sec-alert-title');
    const barPreview = document.getElementById('sec-alert-preview');
    const listEl = document.getElementById('alerts-list');
    const ackAllCardBtn = document.getElementById('btn-ack-all-card');

    if (unreadCount > 0) {
      const latestUnread = alerts.find((a) => !a.acknowledged) || alerts[0];
      bar.hidden = false;
      barTitle.textContent = `⚠ ${unreadCount} Unread Security / Sharing Alert${unreadCount > 1 ? 's' : ''}`;
      barPreview.textContent = latestUnread ? latestUnread.message : '';
      ackAllCardBtn.hidden = false;
    } else {
      bar.hidden = true;
      ackAllCardBtn.hidden = true;
    }

    if (!alerts.length) {
      listEl.innerHTML = '<p class="muted small" style="margin:0;">No sharing or security alerts — everything looks clean.</p>';
      return;
    }

    const activeCodes = new Set((dashData?.sessions || []).map((s) => s.code));
    listEl.innerHTML = alerts.map((a) => {
      const isShare = a.alert_type === 'voucher_share_attempt';
      const isDoubleGift = a.alert_type === 'double_gift_attempt' || a.alert_type === 'gift_ip_blocked';
      const typeLabel =
        isShare ? 'SHARE ATTEMPT'
          : isDoubleGift ? 'DOUBLE GIFT'
          : a.alert_type === 'double_trial_attempt' ? 'REPEAT TRIAL'
          : a.alert_type === 'code_guess_lockout' ? 'GUESS LOCKOUT'
          : a.alert_type.toUpperCase();
      const ownerDisp = a.owner_name ? `${a.owner_name} (${a.owner_mac})` : a.owner_mac;
      const clientDisp = a.client_name ? `${a.client_name} (${a.client_mac})` : a.client_mac;
      const when = new Date(a.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
      const detailLine = isShare
        ? `Owner: ${ownerDisp || 'Unknown'} ← Tried by: ${clientDisp || 'Unknown'}${a.client_ip ? ` (${a.client_ip})` : ''}`
        : a.message;
      const canUnbind = isShare && a.voucher_code && activeCodes.has(a.voucher_code);
      return `
        <div class="alert-item ${a.acknowledged ? '' : 'unread'}">
          <div class="alert-item-main">
            <div class="alert-item-head">
              <span class="pill alert-danger">${escapeHtml(typeLabel)}</span>
              ${a.acknowledged ? '' : '<span class="pill alert-new">NEW</span>'}
              ${a.voucher_code ? `<strong class="mono">${escapeHtml(a.voucher_code)}</strong>` : ''}
              <small style="color:#64748b">${escapeHtml(when)}</small>
            </div>
            <div class="alert-item-desc">${escapeHtml(detailLine)}</div>
          </div>
          <div class="actions-cell">
            ${canUnbind ? `<button type="button" class="btn ghost small" data-unbind-code="${escapeHtml(a.voucher_code)}" title="Unbind if this was the same customer with a rotated MAC">Unbind</button>` : ''}
            ${a.acknowledged ? '' : `<button type="button" class="btn ghost small" data-ack-alert="${a.id}">Dismiss</button>`}
          </div>
        </div>
      `;
    }).join('');
  }

  function renderMessages(allMsgs, unreadCount, force = false) {
    const bar = document.getElementById('customer-msg-bar');
    const barTitle = document.getElementById('cust-msg-title');
    const barPreview = document.getElementById('cust-msg-preview');
    const listEl = document.getElementById('messages-list');
    const readAllCardBtn = document.getElementById('btn-read-all-card');
    if (!listEl) return;

    if (unreadCount > 0) {
      const latest = allMsgs.find((m) => !m.is_read) || allMsgs[0];
      const who = latest ? (latest.sender_name || latest.device_name || latest.client_mac || latest.client_ip || 'Customer') : 'Customer';
      bar.hidden = false;
      barTitle.textContent = `💬 ${unreadCount} Unread Customer Message${unreadCount > 1 ? 's' : ''}`;
      barPreview.textContent = latest ? `${who}: ${latest.message}` : '';
      readAllCardBtn.hidden = false;
    } else {
      bar.hidden = true;
      readAllCardBtn.hidden = true;
    }

    // Do not wipe an active reply box while Admin is typing during 10s auto-refresh
    if (!force && document.activeElement && listEl.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') {
      return;
    }

    const filter = msgFilterSelect ? msgFilterSelect.value : 'all';
    const filtered = allMsgs.filter((m) => {
      if (filter === 'unread') return !m.is_read;
      if (filter !== 'all') return m.category === filter;
      return true;
    });

    if (!filtered.length) {
      listEl.innerHTML = `<p class="muted small" style="margin:0;">${filter === 'all' ? 'No customer messages or feedback yet.' : 'No messages match this filter.'}</p>`;
      return;
    }

    const catMeta = {
      buy: { label: 'BUY VOUCHER', cls: 'msg-buy' },
      issue: { label: 'SLOW / ISSUE', cls: 'msg-issue' },
      feedback: { label: 'FEEDBACK', cls: 'msg-feedback' },
      suggestion: { label: 'SUGGESTION', cls: 'msg-suggestion' }
    };

    listEl.innerHTML = filtered.map((m) => {
      const cm = catMeta[m.category] || catMeta.feedback;
      const stars = Number(m.rating || 0) > 0 ? `<span class="msg-stars" title="${m.rating}/5">${'★'.repeat(m.rating)}${'☆'.repeat(5 - m.rating)}</span>` : '';
      const namePart = m.sender_name || m.device_name || 'Guest';
      const idPart = m.client_mac || m.client_ip || '';
      const voucherPart = m.voucher_code ? ` · <span class="mono">${escapeHtml(m.voucher_code)}</span>` : '';
      const when = new Date(m.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      const draft = replyDrafts.get(m.id) ?? '';
      return `
        <div class="msg-item ${m.is_read ? '' : 'unread'}">
          <div class="msg-head">
            <div class="msg-head-left">
              <span class="pill ${cm.cls}">${cm.label}</span>
              ${m.is_read ? '' : '<span class="pill alert-new">NEW</span>'}
              ${stars}
              <strong>${escapeHtml(namePart)}</strong>
              ${idPart ? `<small class="mono" style="color:#64748b">${escapeHtml(idPart)}</small>` : ''}
              <small style="color:#64748b">${voucherPart}</small>
            </div>
            <small style="color:#64748b">${escapeHtml(when)}</small>
          </div>
          <div class="msg-body">${escapeHtml(m.message)}</div>
          ${m.admin_reply ? `<div class="msg-reply-box"><strong>Your Reply:</strong> ${escapeHtml(m.admin_reply)}</div>` : ''}
          <form class="msg-reply-form" data-reply-form="${m.id}">
            <input type="text" class="msg-reply-input" data-reply-input="${m.id}" maxlength="400" value="${escapeHtml(draft)}" placeholder="${m.admin_reply ? 'Update reply to customer…' : 'Write a reply (shows on their portal)…'}">
            <button type="submit" class="btn primary small">${m.admin_reply ? 'Update Reply' : 'Send Reply'}</button>
            ${m.is_read ? '' : `<button type="button" class="btn ghost small" data-read-msg="${m.id}">Mark Read</button>`}
            <button type="button" class="btn danger small" data-del-msg="${m.id}">Delete</button>
          </form>
        </div>
      `;
    }).join('');
  }

  function renderSalesChart(dailyAll) {
    const chartEl = document.getElementById('sales-chart');
    const metaEl = document.getElementById('sales-chart-meta');
    const detailEl = document.getElementById('sales-chart-detail');
    if (!chartEl) return;

    const slice = (dailyAll || []).slice(-salesChartDays);
    if (!slice.length) {
      chartEl.className = 'sales-chart';
      chartEl.innerHTML = '<p class="muted small" style="margin:auto;text-align:center;">Restart backend once to load daily chart data.</p>';
      metaEl.textContent = `Last ${salesChartDays} days`;
      detailEl.hidden = true;
      return;
    }

    const totalRange = slice.reduce((acc, d) => acc + Number(d.totalPhp || 0), 0);
    const totalVouchers = slice.reduce((acc, d) => acc + Number(d.count || 0), 0);
    const peak = Math.max(...slice.map((d) => Number(d.totalPhp || 0)), 0);
    const avg = Math.round(totalRange / slice.length);
    const scaleMax = Math.max(peak, 1);

    metaEl.textContent = `Last ${slice.length} days · Total ${formatPhp(totalRange)} (${totalVouchers} vouchers) · Avg ${formatPhp(avg)}/day · Peak ${formatPhp(peak)}`;
    chartEl.className = `sales-chart cols-${salesChartDays}`;

    const lastIdx = slice.length - 1;
    chartEl.innerHTML = slice.map((d, idx) => {
      const val = Number(d.totalPhp || 0);
      const pct = val > 0 ? Math.max(8, Math.round((val / scaleMax) * 100)) : 3;
      const isToday = idx === lastIdx;
      const isSelected = selectedChartDate === d.date;
      const dayNum = d.date.slice(8);
      const labelHtml = salesChartDays === 7
        ? `${escapeHtml(d.shortDay)}<small>${escapeHtml(d.label)}</small>`
        : salesChartDays === 14
          ? `${escapeHtml(dayNum)}`
          : (idx % 5 === 0 || isToday ? `${escapeHtml(dayNum)}` : '&nbsp;');
      const tip = `${d.label} (${d.shortDay}): ${formatPhp(val)} · ${d.count} voucher(s)`;
      return `
        <button type="button" class="chart-col${isToday ? ' today' : ''}${isSelected ? ' selected' : ''}"
                data-chart-date="${escapeHtml(d.date)}" title="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">
          <span class="chart-val${val === 0 ? ' zero' : ''}">${val > 0 ? formatPhp(val) : '—'}</span>
          <span class="chart-bar-track">
            <span class="chart-bar${val === 0 ? ' empty' : ''}" style="height:${pct}%"></span>
          </span>
          <span class="chart-lbl">${labelHtml}</span>
        </button>
      `;
    }).join('');

    const activeDay = slice.find((d) => d.date === selectedChartDate) || slice[lastIdx];
    if (activeDay) {
      detailEl.hidden = false;
      detailEl.textContent = `${activeDay.label} (${activeDay.shortDay}): ${formatPhp(activeDay.totalPhp)} across ${activeDay.count} paid voucher(s)`;
    }
  }

  function renderQuickSellButtons(plans, vouchers) {
    quickSellGrid.innerHTML = plans.map((p, idx) => {
      const secs = Number(p.minutes) * 60;
      const stock = vouchers.filter((v) =>
        v.status === 'unused' && !v.is_gift && !v.assigned_mac && !v.dispensed_at &&
        v.duration_seconds === secs && v.price_php === Number(p.pricePhp)
      ).length;
      return `
        <button type="button" class="qs-plan-btn" data-qs-index="${idx}">
          <span class="qs-plan-price">${formatPhp(p.pricePhp)}</span>
          <span class="qs-plan-label">${escapeHtml(p.label)}</span>
          <span class="qs-plan-stock">${stock > 0 ? `${stock} ready in stock` : 'Auto-generates fresh'}</span>
        </button>
      `;
    }).join('');
  }

  function renderGeneratorPresets(plans) {
    const planChips = plans.map((p) => {
      const shortDur = p.minutes >= 60 && p.minutes % 60 === 0 ? `${p.minutes / 60}h` : `${p.minutes}m`;
      const note = `${p.label} (${formatPhp(p.pricePhp)})`;
      return `<button type="button" class="chip" data-mins="${p.minutes}" data-price="${p.pricePhp}" data-note="${escapeHtml(note)}" data-gift="0">${escapeHtml(shortDur)} · ${formatPhp(p.pricePhp)}</button>`;
    }).join('');
    genPresetsEl.innerHTML = planChips +
      `<button type="button" class="chip gift" data-mins="60" data-price="0" data-note="FREE HOLIDAY GIFT (1 hr)" data-gift="1">1h · Free Gift</button>`;
  }

  function renderPosterRatesPreview(plans) {
    if (!posterRatesPreview) return;
    const minPause = Number(dashData?.settings?.minPausePricePhp || 0);
    posterRatesPreview.innerHTML = plans.map((p) => {
      const tag = minPause > 0 && Number(p.pricePhp || 0) >= minPause ? ' · ⏸ Pause' : '';
      return `<span><strong>${escapeHtml(p.label)}</strong> · ${formatPhp(p.pricePhp)}${tag}</span>`;
    }).join('');
  }

  function renderPlansEditor() {
    if (!editablePlans.length) {
      plansEditorList.innerHTML = '<p class="muted small" style="margin:0;">No plans loaded yet. Restart the backend if you just updated, or click <strong>+ Add Plan</strong>.</p>';
      return;
    }
    plansEditorList.innerHTML = editablePlans.map((p, i) => `
      <div class="plan-row" data-plan-idx="${i}">
        <label class="field">
          <span>Plan Label</span>
          <input type="text" data-plan-field="label" value="${escapeHtml(p.label)}" placeholder="e.g. 5 hours" maxlength="30">
        </label>
        <label class="field">
          <span>Minutes</span>
          <input type="number" data-plan-field="minutes" value="${p.minutes}" min="1" max="43200" placeholder="300">
        </label>
        <label class="field">
          <span>Price (₱)</span>
          <input type="number" data-plan-field="pricePhp" value="${p.pricePhp}" min="0" max="99999" placeholder="5">
        </label>
        <button type="button" class="btn ghost small plan-rm-btn" data-remove-plan="${i}" ${editablePlans.length <= 1 ? 'disabled' : ''} title="Remove plan">×</button>
      </div>
    `).join('');
  }

  function renderSessions() {
    if (!dashData) return;
    const q = (sessionSearchInput.value || '').trim().toLowerCase();
    const list = (dashData.sessions || []).filter((s) => {
      if (!q) return true;
      return (
        String(s.code || '').toLowerCase().includes(q) ||
        String(s.clientMac || '').toLowerCase().includes(q) ||
        String(s.deviceName || '').toLowerCase().includes(q)
      );
    });
    const sessBody = document.getElementById('sessions-body');
    if (!list.length) {
      sessBody.innerHTML = `<tr><td colspan="7" class="empty">${q ? 'No sessions match your search.' : 'No active or paused sessions right now.'}</td></tr>`;
      return;
    }
    const sukiEnabled = Boolean(dashData.settings?.sukiEnabled);
    const sukiTarget = Number(dashData.settings?.sukiTargetStamps || 5);
    sessBody.innerHTML = list.map((s) => `
      <tr>
        <td class="mono">${escapeHtml(s.code)}${s.isGift ? '<span class="pill gift">Gift</span>' : ''}</td>
        <td>
          <div class="cust-cell">
            <div>
              ${s.deviceName ? `<span class="cust-name">${escapeHtml(s.deviceName)}</span>` : ''}
              <span class="cust-mac">${escapeHtml(s.clientMac)}</span>${sukiEnabled ? `<span class="suki-inline-badge" title="Suki Stamps">★ ${Number(s.sukiStamps || 0)}/${sukiTarget}</span>` : ''}
            </div>
            <button type="button" class="icon-edit-btn" data-rename-mac="${escapeHtml(s.clientMac)}" data-current-name="${escapeHtml(s.deviceName || '')}" title="Set customer nickname">✎</button>
          </div>
        </td>
        <td><span class="pill ${s.status}">${s.status}</span></td>
        <td>${formatDur(s.remainingSeconds)}</td>
        <td>${s.status === 'paused' ? formatDur(s.pausedForSeconds) : '—'}</td>
        <td>+${formatDur(s.totalPausedSeconds)}</td>
        <td class="actions-cell">
          ${s.status === 'active'
            ? `<button class="btn warn small" data-pause-mac="${escapeHtml(s.clientMac)}">Pause</button>`
            : `<button class="btn primary small" data-resume-mac="${escapeHtml(s.clientMac)}">Resume</button>`}
          <button class="btn extend small" data-extend-code="${escapeHtml(s.code)}" data-extend-mins="30" title="Add +30 minutes bonus time">+30m</button>
          <button class="btn extend small" data-extend-code="${escapeHtml(s.code)}" data-extend-mins="60" title="Add +1 hour bonus time">+1h</button>
          <button class="btn ghost small" data-unbind-code="${escapeHtml(s.code)}" title="Unbind device MAC so customer can re-enter this code on a new/rotated MAC">Unbind</button>
          <button class="btn danger small" data-revoke-code="${escapeHtml(s.code)}">Revoke</button>
        </td>
      </tr>
    `).join('');
  }

  function renderVouchers() {
    if (!dashData) return;
    const filter = document.getElementById('voucher-filter').value;
    const q = (voucherSearchInput.value || '').trim().toLowerCase();
    const list = dashData.vouchers.filter((v) => {
      if (filter === 'gift' && !v.is_gift) return false;
      if (filter !== 'all' && filter !== 'gift' && v.status !== filter) return false;
      if (!q) return true;
      return (
        String(v.code || '').toLowerCase().includes(q) ||
        String(v.note || '').toLowerCase().includes(q) ||
        String(v.assigned_mac || '').toLowerCase().includes(q) ||
        String(v.device_name || '').toLowerCase().includes(q)
      );
    });
    const body = document.getElementById('vouchers-body');
    if (!list.length) {
      body.innerHTML = '<tr><td colspan="4" class="empty">No vouchers match this filter.</td></tr>';
      return;
    }
    body.innerHTML = list.map((v) => `
      <tr>
        <td class="mono">
          ${escapeHtml(v.code)}${v.is_gift ? '<span class="pill gift">Gift</span>' : ''}
          ${v.device_name ? `<br><small style="color:#0f766e">${escapeHtml(v.device_name)}</small>` : ''}
        </td>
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

  // Printable cut-out voucher sheet with Scan-to-Connect QR codes
  function openVoucherPrintSheet(vouchers, titleText) {
    if (!vouchers || !vouchers.length) {
      showAlert('No vouchers to print.', true);
      return;
    }
    const portalUrl = ((dashData && dashData.portalUrl) || `${window.location.origin}/`).replace(/\/+$/, '') + '/';
    const cardsHtml = vouchers.map((v) => {
      const secs = v.durationSeconds ?? v.duration_seconds ?? 0;
      const price = v.pricePhp ?? v.price_php ?? 0;
      const isGift = Boolean(v.isGift ?? v.is_gift);
      const badge = isGift ? 'FREE GIFT' : (price > 0 ? formatPhp(price) : 'VOUCHER');
      const scanUrl = `${portalUrl}?voucher=${encodeURIComponent(v.code)}`;
      let qrSvg = '';
      try {
        qrSvg = window.KendraQR.toSvg(scanUrl, { pixelSize: 66, quietZone: 2, fg: '#0f4c54', bg: '#ffffff' });
      } catch {}
      return `
        <div class="ticket">
          <div class="t-top">
            <span class="t-brand">Kendra Voucher WiFi</span>
            <span class="t-price">${escapeHtml(badge)}</span>
          </div>
          <div class="t-body">
            <div class="t-qr">${qrSvg}</div>
            <div class="t-info">
              <div class="t-code">${escapeHtml(v.code)}</div>
              <div class="t-meta"><strong>${escapeHtml(formatDur(secs))}</strong> &middot; 1 Device</div>
              <div class="t-foot">Scan QR or visit ${escapeHtml(portalUrl)}</div>
            </div>
          </div>
        </div>
      `;
    }).join('');

    const w = window.open('', '_blank', 'width=940,height=720');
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
  .ticket{border:1.5px dashed #64748b;border-radius:10px;padding:10px 11px;break-inside:avoid;background:#fff}
  .t-top{display:flex;justify-content:space-between;align-items:center;margin-bottom:7px}
  .t-brand{font-size:10.5px;font-weight:800;color:#0f4c54;text-transform:uppercase;letter-spacing:.4px}
  .t-price{font-size:11.5px;font-weight:800;padding:2px 7px;border-radius:999px;background:#e6f7f5;color:#0f4c54}
  .t-body{display:flex;align-items:center;gap:9px}
  .t-qr{flex:none;line-height:0;border:1px solid #e2e8f0;border-radius:6px;padding:2px;background:#fff}
  .t-info{min-width:0;flex:1}
  .t-code{font-family:ui-monospace,Consolas,monospace;font-size:16.5px;font-weight:800;letter-spacing:1.1px;text-align:center;padding:6px 4px;border-radius:6px;background:#f8fafc;border:1px solid #e2e8f0;color:#0f172a;overflow-wrap:anywhere}
  .t-meta{text-align:center;font-size:11.5px;color:#334155;margin-top:5px}
  .t-foot{text-align:center;font-size:9px;color:#64748b;margin-top:3px;word-break:break-all}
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
    const plans = (dashData && dashData.settings && dashData.settings.plans) || [
      { label: '5 hours', pricePhp: 5 },
      { label: '10 hours', pricePhp: 10 },
      { label: '15 hours', pricePhp: 15 },
      { label: '20 hours', pricePhp: 20 }
    ];
    const minPause = Number(dashData?.settings?.minPausePricePhp || 0);
    const ratesCols = Math.min(4, Math.max(1, plans.length));
    const ratesHtml = plans.map((p) => {
      const tag = minPause > 0
        ? `<small style="display:block;font-size:11px;margin-top:3px;font-weight:700;color:${Number(p.pricePhp || 0) >= minPause ? '#0f766e' : '#94a3b8'}">${Number(p.pricePhp || 0) >= minPause ? '⏸ Pause & Resume' : 'Continuous'}</small>`
        : '';
      return `<div><strong>${formatPhp(p.pricePhp)}</strong><span>${escapeHtml(p.label)}</span>${tag}</div>`;
    }).join('');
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
  .rates{display:grid;grid-template-columns:repeat(${ratesCols},1fr);gap:10px;padding:16px;border-radius:14px;background:#f0fdfa;border:1.5px solid #99f6e4}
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
    <div class="rates">${ratesHtml}</div>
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
        maxPauseHoldDays: Number(document.getElementById('set-pause-hold-days').value || 0),
        minPausePricePhp: Number(document.getElementById('set-min-pause-price').value || 0),
        bannerEnabled: document.getElementById('set-banner-enabled').checked,
        bannerTone: document.getElementById('set-banner-tone').value,
        bannerText: document.getElementById('set-banner-text').value,
        trialEnabled: document.getElementById('set-trial-enabled').checked,
        trialMinutes: Number(document.getElementById('set-trial-minutes').value || 15),
        sukiEnabled: document.getElementById('set-suki-enabled').checked,
        sukiTargetStamps: Number(document.getElementById('set-suki-target').value || 5),
        sukiRewardMinutes: Number(document.getElementById('set-suki-reward-mins').value || 120),
        sukiMinPricePhp: Number(document.getElementById('set-suki-min-price').value || 5)
      });
      showAlert('Portal settings, Trial, and Suki Stamp Card saved.');
      await refresh();
    } catch (err) {
      showAlert(err.message, true);
    }
  });

  // Preset voucher buttons (delegated since plans are dynamic)
  genPresetsEl.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip[data-mins]');
    if (!chip) return;
    document.getElementById('gen-mins').value = chip.dataset.mins;
    document.getElementById('gen-price').value = chip.dataset.price;
    document.getElementById('gen-note').value = chip.dataset.note;
    document.getElementById('gen-is-gift').checked = chip.dataset.gift === '1';
  });

  // Quick-Sell Counter flow
  async function runQuickSell(plan) {
    if (!plan) return;
    lastQuickSellPlan = plan;
    try {
      const res = await api('/api/admin/vouchers/quick-sell', 'POST', {
        minutes: plan.minutes,
        pricePhp: plan.pricePhp,
        label: `${plan.label} (${formatPhp(plan.pricePhp)})`,
        codeFormat: genFormatEl.value,
        codeLength: Number(genLengthEl.value),
        prefix: genPrefixEl.value
      });
      lastQuickSell = res.voucher;
      const portalBase = ((dashData && dashData.portalUrl) || `${window.location.origin}/`).replace(/\/+$/, '') + '/';
      const scanUrl = `${portalBase}?voucher=${encodeURIComponent(res.voucher.code)}`;
      document.getElementById('qs-plan-badge').textContent = `${plan.label} · ${formatPhp(plan.pricePhp)}`;
      document.getElementById('qs-source-badge').textContent = res.reusedStock ? 'From stock' : 'Freshly generated';
      document.getElementById('qs-code').textContent = res.voucher.code;
      document.getElementById('qs-qr-box').innerHTML = window.KendraQR.toSvg(scanUrl, {
        pixelSize: 210, quietZone: 4, fg: '#0f4c54', bg: '#ffffff'
      });
      if (!quickSellDialog.open) quickSellDialog.showModal();
      await refresh();
    } catch (err) {
      showAlert(err.message, true);
    }
  }

  quickSellGrid.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-qs-index]');
    if (!btn || !dashData) return;
    const plan = (dashData.settings.plans || [])[Number(btn.dataset.qsIndex)];
    runQuickSell(plan);
  });
  quickSellDialog.addEventListener('click', (e) => { if (e.target === quickSellDialog) quickSellDialog.close(); });
  document.getElementById('btn-qs-copy').addEventListener('click', () => {
    if (!lastQuickSell) return;
    if (navigator.clipboard) navigator.clipboard.writeText(lastQuickSell.code).catch(() => {});
    showAlert(`Copied ${lastQuickSell.code} to clipboard.`);
  });
  document.getElementById('btn-qs-print').addEventListener('click', () => {
    if (!lastQuickSell) return;
    openVoucherPrintSheet([lastQuickSell], `Kendra Voucher — ${lastQuickSell.code}`);
  });
  document.getElementById('btn-qs-another').addEventListener('click', () => {
    runQuickSell(lastQuickSellPlan);
  });

  // Editable Voucher Plans
  plansEditorList.addEventListener('input', (e) => {
    const row = e.target.closest('[data-plan-idx]');
    const field = e.target.getAttribute('data-plan-field');
    if (!row || !field) return;
    const idx = Number(row.dataset.planIdx);
    if (!editablePlans[idx]) return;
    plansDirty = true;
    editablePlans[idx][field] = field === 'label' ? e.target.value : Number(e.target.value || 0);
  });
  plansEditorList.addEventListener('click', (e) => {
    const rm = e.target.getAttribute('data-remove-plan');
    if (rm === null) return;
    if (editablePlans.length <= 1) return;
    plansDirty = true;
    editablePlans.splice(Number(rm), 1);
    renderPlansEditor();
  });
  document.getElementById('btn-add-plan').addEventListener('click', () => {
    if (editablePlans.length >= 8) {
      showAlert('Maximum of 8 plans reached.', true);
      return;
    }
    plansDirty = true;
    editablePlans.push({ label: '24 hours', minutes: 1440, pricePhp: 25 });
    renderPlansEditor();
  });
  document.getElementById('btn-save-plans').addEventListener('click', async () => {
    try {
      await api('/api/admin/settings', 'POST', { plans: editablePlans });
      plansDirty = false;
      showAlert('Voucher plans & portal rates updated!');
      await refresh();
    } catch (err) {
      showAlert(err.message, true);
    }
  });

  sessionSearchInput.addEventListener('input', renderSessions);
  voucherSearchInput.addEventListener('input', renderVouchers);
  logSearchInput.addEventListener('input', renderLogs);
  logFilterSelect.addEventListener('change', renderLogs);
  if (msgFilterSelect) {
    msgFilterSelect.addEventListener('change', () => {
      if (dashData) renderMessages(dashData.messages || [], Number(dashData.unreadMessageCount || 0), true);
    });
  }
  const messagesListEl = document.getElementById('messages-list');
  if (messagesListEl) {
    messagesListEl.addEventListener('input', (e) => {
      const id = Number(e.target.getAttribute('data-reply-input') || 0);
      if (id) replyDrafts.set(id, e.target.value);
    });
    messagesListEl.addEventListener('submit', async (e) => {
      const form = e.target.closest('[data-reply-form]');
      if (!form) return;
      e.preventDefault();
      const id = Number(form.getAttribute('data-reply-form') || 0);
      const input = form.querySelector('[data-reply-input]');
      const reply = (input ? input.value : '').trim();
      if (!reply) {
        showAlert('Please type a reply first.', true);
        return;
      }
      try {
        await api('/api/admin/feedback/reply', 'POST', { id, reply });
        replyDrafts.delete(id);
        if (input) input.blur();
        showAlert('Reply sent to customer portal!');
        await refresh();
      } catch (err) {
        showAlert(err.message, true);
      }
    });
  }

  // Daily Sales Chart range toggle, bar tap detail, and CSV download
  const salesRangeGroup = document.getElementById('sales-range-group');
  if (salesRangeGroup) {
    salesRangeGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-days]');
      if (!btn) return;
      salesChartDays = Number(btn.dataset.days) || 7;
      salesRangeGroup.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      if (dashData && dashData.sales) renderSalesChart(dashData.sales.daily || []);
    });
  }
  const salesChartEl = document.getElementById('sales-chart');
  if (salesChartEl) {
    salesChartEl.addEventListener('click', (e) => {
      const col = e.target.closest('[data-chart-date]');
      if (!col || !dashData?.sales?.daily) return;
      selectedChartDate = col.dataset.chartDate;
      renderSalesChart(dashData.sales.daily);
    });
  }
  const exportCsvBtn = document.getElementById('btn-export-sales-csv');
  if (exportCsvBtn) {
    exportCsvBtn.addEventListener('click', () => {
      const rows = (dashData?.sales?.daily || []).slice(-salesChartDays);
      if (!rows.length) {
        showAlert('No daily sales data available yet.', true);
        return;
      }
      const lines = ['Date,Day,Vouchers,Sales_PHP'];
      for (const r of rows) {
        lines.push(`${r.date},${r.shortDay},${r.count},${r.totalPhp}`);
      }
      const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `kendra-daily-sales-${salesChartDays}d.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showAlert(`Downloaded ${salesChartDays}-day sales CSV.`);
    });
  }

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
    const extendCode = e.target.getAttribute('data-extend-code');
    const extendMins = e.target.getAttribute('data-extend-mins');
    const renameMac = e.target.getAttribute('data-rename-mac');
    const unbindCode = e.target.getAttribute('data-unbind-code');
    const revokeCode = e.target.getAttribute('data-revoke-code');
    const deleteCode = e.target.getAttribute('data-delete-code');
    const ackAlertId = e.target.getAttribute('data-ack-alert');
    const readMsgId = e.target.getAttribute('data-read-msg');
    const delMsgId = e.target.getAttribute('data-del-msg');
    try {
      if (ackAlertId) {
        await api('/api/admin/alerts/ack', 'POST', { id: Number(ackAlertId) });
        await refresh();
      } else if (readMsgId) {
        await api('/api/admin/feedback/read', 'POST', { id: Number(readMsgId) });
        await refresh();
      } else if (delMsgId) {
        await api('/api/admin/feedback/delete', 'POST', { id: Number(delMsgId) });
        replyDrafts.delete(Number(delMsgId));
        showAlert('Deleted message.');
        await refresh();
      } else if (pauseMac) {
        const r = await api('/api/admin/session/pause', 'POST', { clientMac: pauseMac });
        showAlert(r.message);
        await refresh();
      } else if (resumeMac) {
        const r = await api('/api/admin/session/resume', 'POST', { clientMac: resumeMac });
        showAlert(r.message);
        await refresh();
      } else if (extendCode) {
        const mins = Number(extendMins || 30);
        const r = await api('/api/admin/session/extend', 'POST', { code: extendCode, minutes: mins });
        showAlert(r.message);
        await refresh();
      } else if (renameMac) {
        const current = e.target.getAttribute('data-current-name') || '';
        const name = window.prompt(`Customer nickname for ${renameMac} (leave blank to clear):`, current);
        if (name === null) return;
        await api('/api/admin/device/note', 'POST', { clientMac: renameMac, nickname: name });
        showAlert(name.trim() ? `Saved nickname "${name.trim()}".` : `Cleared nickname for ${renameMac}.`);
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

  // Section Tab Navigation (Overview / Sessions & Logs / Vouchers / Settings & Plans)
  const navTabs = [...document.querySelectorAll('.nav-tab[data-tab]')];
  const tabPanels = [...document.querySelectorAll('.tab-panel[data-tab-panel]')];

  function activateTab(tabName) {
    const valid = navTabs.some((b) => b.dataset.tab === tabName) ? tabName : 'overview';
    for (const btn of navTabs) {
      const isActive = btn.dataset.tab === valid;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    }
    for (const panel of tabPanels) {
      panel.hidden = panel.dataset.tabPanel !== valid;
    }
    try { localStorage.setItem('kendra_admin_tab', valid); } catch {}
  }

  for (const btn of navTabs) {
    btn.addEventListener('click', () => activateTab(btn.dataset.tab));
  }
  document.querySelectorAll('[data-jump-tab]').forEach((el) => {
    el.addEventListener('click', () => activateTab(el.dataset.jumpTab));
  });

  document.getElementById('btn-view-alerts').addEventListener('click', () => {
    activateTab('sessions');
    const card = document.getElementById('alerts-card');
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  const ackAllHandler = async () => {
    try {
      await api('/api/admin/alerts/ack', 'POST', {});
      showAlert('Marked all security alerts as read.');
      await refresh();
    } catch (err) {
      showAlert(err.message, true);
    }
  };
  document.getElementById('btn-ack-all-bar').addEventListener('click', ackAllHandler);
  document.getElementById('btn-ack-all-card').addEventListener('click', ackAllHandler);

  document.getElementById('btn-view-messages').addEventListener('click', () => {
    activateTab('sessions');
    const card = document.getElementById('messages-card');
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  const readAllMsgsHandler = async () => {
    try {
      await api('/api/admin/feedback/read', 'POST', {});
      showAlert('Marked all customer messages as read.');
      await refresh();
    } catch (err) {
      showAlert(err.message, true);
    }
  };
  document.getElementById('btn-read-all-bar').addEventListener('click', readAllMsgsHandler);
  document.getElementById('btn-read-all-card').addEventListener('click', readAllMsgsHandler);

  try {
    const hashTab = (window.location.hash || '').replace(/^#/, '');
    const savedTab = localStorage.getItem('kendra_admin_tab') || 'overview';
    activateTab(hashTab || savedTab);
  } catch {
    activateTab('overview');
  }

  refresh();
  window.setInterval(() => {
    if (!dashScreen.hidden) refresh();
  }, 10000);
})();
