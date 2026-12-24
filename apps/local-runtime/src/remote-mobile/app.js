/* Vanthor Remote — paired-device phone page (vanilla JS, no build step).
 *
 * Security posture:
 *   - every request uses credentials:'omit' so the owner session cookie is
 *     never sent to /api/v1/remote-mobile/* (those routes ignore cookies anyway);
 *   - the device credential lives only in sessionStorage, never localStorage,
 *     never the URL; it is delivered once from /pairings/collect;
 *   - a command shows "Executed" only when the server host record says
 *     executed:true with a non-null receipt. Offline/queued commands are
 *     explicitly "not sent"; disconnects never flip pending to executed.
 *   - the service worker never caches /api/ responses.
 */
(function () {
  'use strict';

  var API = '/api/v1/remote-mobile';
  var K = {
    credential: 'shall.remote.credential',
    connectionId: 'shall.remote.connectionId',
    ackSeq: 'shall.remote.ackSeq',
    claimToken: 'shall.remote.claimToken',
    meta: 'shall.remote.meta',
    chat: 'shall.remote.chat',
    outbox: 'shall.remote.outbox'
  };
  var EMERGENCY_STATEMENT = 'Emergency Stop requires a reachable, awake desktop host. A sleeping, powered-off, fully quit or offline host cannot receive this request; remote wake is not supported and delivery of an offline stop is not guaranteed. Treat a request as not delivered until the host confirms execution.';
  var STATUS_LABEL = {
    sending: 'Sending…',
    waiting_for_connection: 'Waiting for connection — not sent',
    pending_offline: 'Queued on this device — not sent',
    pending_host_receipt: 'Received by host — awaiting receipt',
    not_confirmed: 'Not confirmed — connection lost',
    executed: 'Executed — host receipt',
    failed: 'Host reported failed',
    rejected: 'Host rejected',
    cancelled: 'Cancelled',
    not_sent: 'Not received by host'
  };

  var S = {
    credential: null, connectionId: null, ackSeq: 0, claimToken: null,
    meta: null, chat: [], outbox: [], online: true, active: false,
    snapshot: null, snapshotRequested: false, lastSync: null, busy: false,
    claimPoll: 0, pollTimer: null, toastTimer: null
  };

  function $(id) { return document.getElementById(id); }
  function enc(v) { return encodeURIComponent(String(v)); }
  function nowIso() { return new Date().toISOString(); }
  function newCommandId() {
    var uuid;
    if (window.crypto && typeof window.crypto.randomUUID === 'function') uuid = window.crypto.randomUUID();
    else {
      var a = new Uint8Array(16);
      if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(a);
      else for (var i = 0; i < 16; i++) a[i] = Math.floor(Math.random() * 256);
      uuid = Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    }
    return 'c_' + uuid;
  }
  function ssGet(key) { try { return window.sessionStorage.getItem(key); } catch (e) { return null; } }
  function ssSet(key, value) { try { if (value === null || value === undefined) window.sessionStorage.removeItem(key); else window.sessionStorage.setItem(key, value); } catch (e) { /* storage unavailable: keep in memory only */ } }
  function persist() {
    ssSet(K.credential, S.credential);
    ssSet(K.connectionId, S.connectionId);
    ssSet(K.ackSeq, String(S.ackSeq || 0));
    ssSet(K.claimToken, S.claimToken);
    ssSet(K.chat, JSON.stringify(S.chat.slice(-200)));
    ssSet(K.outbox, JSON.stringify(S.outbox));
    ssSet(K.meta, S.meta ? JSON.stringify(S.meta) : null);
  }
  function loadStored() {
    S.credential = ssGet(K.credential) || null;
    S.connectionId = ssGet(K.connectionId) || null;
    var ack = Number(ssGet(K.ackSeq)); S.ackSeq = Number.isInteger(ack) && ack >= 0 ? ack : 0;
    S.claimToken = ssGet(K.claimToken) || null;
    try { S.meta = JSON.parse(ssGet(K.meta) || 'null'); } catch (e) { S.meta = null; }
    try { var c = JSON.parse(ssGet(K.chat) || '[]'); S.chat = Array.isArray(c) ? c : []; } catch (e) { S.chat = []; }
    try { var o = JSON.parse(ssGet(K.outbox) || '[]'); S.outbox = Array.isArray(o) ? o : []; } catch (e) { S.outbox = []; }
    S.online = navigator.onLine !== false;
  }
  function clearLocal() {
    S.credential = null; S.connectionId = null; S.ackSeq = 0; S.claimToken = null;
    S.meta = null; S.chat = []; S.outbox = []; S.snapshot = null; S.lastSync = null; S.active = false;
    Object.keys(K).forEach(function (name) { ssSet(K[name], null); });
  }

  // ------------------------------------------------------------------ fetch
  function api(path, opts) {
    opts = opts || {};
    var headers = {};
    var token = opts.token !== undefined ? opts.token : (opts.claim ? S.claimToken : S.credential);
    if (token) headers.authorization = 'Bearer ' + token;
    var init = { method: opts.method || 'GET', headers: headers, credentials: 'omit', cache: 'no-store' };
    if (opts.body !== undefined) { headers['content-type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
    return fetch(API + path, init).then(function (res) {
      setOnline(true);
      return res.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
        if (!res.ok) {
          var err = new Error((data && data.error) || ('Request failed (' + res.status + ')'));
          err.status = res.status; err.code = (data && data.code) || 'http_error'; err.details = data && data.details;
          throw err;
        }
        return data;
      });
    }, function () {
      setOnline(false);
      var err = new Error('The desktop host is unreachable.');
      err.network = true;
      throw err;
    });
  }

  function setOnline(online) {
    var changed = S.online !== online;
    S.online = online;
    paintConnection();
    if (changed && online) scheduleReconnect();
  }
  function paintConnection() {
    var badge = $('conn-badge'); var banner = $('offline-banner');
    if (!S.active) {
      badge.className = 'badge badge-idle';
      badge.textContent = S.claimToken ? 'Waiting for desktop' : 'Not paired';
      banner.hidden = true;
      return;
    }
    if (S.online) { badge.className = 'badge badge-online'; badge.textContent = 'Connected'; banner.hidden = true; }
    else { badge.className = 'badge badge-offline'; badge.textContent = 'Offline'; banner.hidden = false; }
  }
  var reconnectTimer = 0;
  function scheduleReconnect() {
    if (reconnectTimer) return;
    reconnectTimer = window.setTimeout(function () {
      reconnectTimer = 0;
      if (!S.active || !S.credential || !S.online) return;
      syncNow({ refreshSnapshot: false }).then(function () { flushOutbox(); });
    }, 250);
  }

  function toast(message) {
    var el = $('toast'); if (!el) return;
    el.textContent = message; el.hidden = false;
    if (S.toastTimer) window.clearTimeout(S.toastTimer);
    S.toastTimer = window.setTimeout(function () { el.hidden = true; }, 4200);
  }

  function showOnly(id) {
    ['view-loading', 'view-pair', 'view-awaiting', 'view-revoked', 'view-main'].forEach(function (name) {
      var el = $(name); if (el) el.hidden = name !== id;
    });
  }

  // ------------------------------------------------------------------ pairing
  function showPair(message) {
    stopClaimPoll();
    showOnly('view-pair');
    S.active = false;
    var err = $('pair-error');
    if (message) { err.textContent = message; err.hidden = false; } else err.hidden = true;
    paintConnection();
  }

  function showAwaiting() {
    showOnly('view-awaiting');
    S.active = false;
    $('awaiting-error').hidden = true;
    $('awaiting-pairing').textContent = S.claimPairingId ? ('Pairing ' + S.claimPairingId) : '';
    $('awaiting-text').textContent = 'Checking the pairing…';
    paintConnection();
    stopClaimPoll();
    pollClaimOnce();
  }

  function stopClaimPoll() { if (S.claimPoll) { window.clearTimeout(S.claimPoll); S.claimPoll = 0; } }

  function pollClaimOnce() {
    if (!S.claimToken) { showPair(); return; }
    S.claimPoll = 0;
    api('/pairings/collect', { method: 'POST', body: {}, claim: true }).then(function (r) {
      if (r && r.status === 'paired' && r.credential) { onPaired(r); return; }
      $('awaiting-text').textContent = 'Waiting for the desktop owner to confirm this device…';
      if (r && r.expiresAt) $('awaiting-text').textContent += ' Pairing session expires ' + formatTime(r.expiresAt) + '.';
      S.claimPoll = window.setTimeout(pollClaimOnce, 1500);
    }, function (e) {
      if (e.network) {
        $('awaiting-text').textContent = 'Offline — still waiting to reach the desktop host…';
        S.claimPoll = window.setTimeout(pollClaimOnce, 3000);
        return;
      }
      var err = $('awaiting-error');
      err.textContent = e.message || 'Pairing failed.'; err.hidden = false;
      $('awaiting-text').textContent = 'This pairing session cannot continue.';
    });
  }

  function onPaired(r) {
    stopClaimPoll();
    S.credential = r.credential;
    S.connectionId = null;
    S.ackSeq = 0;
    S.claimToken = null;
    S.active = true;
    S.meta = {
      label: r.label || '', scopes: r.scopes || [], approvalScopeIds: r.approvalScopeIds || [],
      credentialExpiresAt: r.credentialExpiresAt || null, hostId: r.hostId || null
    };
    S.chat = []; S.outbox = [];
    persist();
    openSession().catch(function () { /* openSession handles errors */ });
  }

  function openSession() {
    return api('/session', { method: 'POST', body: S.connectionId ? { connectionId: S.connectionId } : {} }).then(function (r) {
      S.active = true;
      S.connectionId = r.connection.connectionId;
      S.meta = {
        label: r.credential.label || '', scopes: r.scopes || [],
        approvalScopeIds: r.approvalScopeIds || [], credentialExpiresAt: r.credential.expiresAt || null,
        hostId: r.hostId || null
      };
      persist();
      enterMain();
      return syncNow({ refreshSnapshot: true }).then(loadCommands);
    });
  }

  function enterMain() {
    showOnly('view-main');
    paintConnection();
    renderDevice();
    renderSnapshot();
    renderChat();
    renderSyncMeta();
    startCommandPolling();
  }

  function enterFromCache() {
    S.active = true;
    showOnly('view-main');
    paintConnection();
    renderDevice();
    renderSnapshot();
    renderChat();
    renderSyncMeta();
    startCommandPolling();
  }

  function renderDevice() {
    var meta = S.meta || {};
    $('device-label').textContent = meta.label || 'Paired phone';
    var scopes = document.querySelector('#device-scopes');
    scopes.textContent = '';
    (meta.scopes || []).forEach(function (scope) {
      var chip = document.createElement('span'); chip.className = 'chip info'; chip.textContent = scope;
      scopes.appendChild(chip);
    });
    $('device-expires').textContent = meta.credentialExpiresAt ? formatTime(meta.credentialExpiresAt) : '—';
    var canSubmit = (meta.scopes || []).indexOf('submit_prompts') >= 0;
    $('compose-denied').hidden = canSubmit;
    $('prompt-form').hidden = !canSubmit;
    var canApprove = (meta.scopes || []).indexOf('approve_scoped') >= 0;
    $('view-approvals').hidden = !canApprove;
    if (canApprove) {
      var sel = $('approval-scope'); sel.textContent = '';
      var ids = meta.approvalScopeIds || [];
      if (!ids.length) {
        var none = document.createElement('option'); none.value = ''; none.textContent = 'No approval scopes granted'; sel.appendChild(none);
        $('approval-submit').disabled = true;
      } else {
        ids.forEach(function (id) { var o = document.createElement('option'); o.value = id; o.textContent = id; sel.appendChild(o); });
        $('approval-submit').disabled = false;
      }
      $('approval-note').textContent = 'Granted approval scopes: ' + (ids.length ? ids.join(', ') : 'none');
    }
    $('view-emergency').hidden = (meta.scopes || []).indexOf('emergency_stop') < 0;
    $('emergency-honesty').textContent = EMERGENCY_STATEMENT;
  }

  // ------------------------------------------------------------------ sync/snapshot
  function formatTime(iso) {
    try { return new Date(iso).toLocaleString(); } catch (e) { return String(iso || ''); }
  }
  function persistAck() { ssSet(K.ackSeq, String(S.ackSeq || 0)); }

  function syncNow(opts) {
    opts = opts || {};
    if (!S.credential || !S.connectionId) return Promise.resolve();
    if (!S.online) { paintConnection(); return Promise.resolve(); }
    return api('/sync', { method: 'POST', body: { connectionId: S.connectionId, lastAckSeq: S.ackSeq } }).then(function (r) {
      S.lastSync = { at: nowIso(), sequence: r.toSeq, replayed: r.replayedCount || 0, gap: r.gap === true, resyncRequired: r.resyncRequired === true };
      if (r.gap) toast('Missed events — the view was resynced from a fresh snapshot.');
      if (r.viewAvailable && r.snapshot) { S.snapshot = r.snapshot; renderSnapshot(); }
      var previous = S.ackSeq;
      S.ackSeq = r.toSeq; persistAck();
      if (r.replayed && r.replayed.length) applyReplayedEvents(r.replayed);
      renderSyncMeta();
      if (typeof r.toSeq === 'number' && r.toSeq !== previous) {
        return api('/events/ack', { method: 'POST', body: { connectionId: S.connectionId, seq: r.toSeq } }).catch(function () { /* ack retry is harmless: replay is idempotent */ });
      }
      return null;
    }).then(function () {
      if (opts.refreshSnapshot) return loadSnapshot(true);
      return null;
    }).then(function () {
      return flushOutbox();
    }).catch(function (e) { return handleApiError(e); });
  }

  function applyReplayedEvents(events) {
    var touched = false;
    events.forEach(function (ev) {
      if (ev && ev.type === 'command.settled' && ev.payload && ev.payload.clientCommandId) {
        var entry = S.chat.find(function (x) { return x.clientCommandId === ev.payload.clientCommandId; });
        if (entry) {
          if (ev.payload.outcome) entry.status = ev.payload.outcome;
          entry.executed = ev.payload.executed === true && Boolean(ev.payload.receipt);
          if (ev.payload.receipt) entry.receipt = ev.payload.receipt;
          touched = true;
        }
      }
    });
    if (touched) { persist(); renderChat(); }
  }

  function loadSnapshot(refresh) {
    if (!S.credential || !S.connectionId) return Promise.resolve();
    return api('/snapshot?connectionId=' + enc(S.connectionId) + (refresh ? '&refresh=1' : '')).then(function (snap) {
      S.snapshot = snap; S.snapshotRequested = true; renderSnapshot();
    }).catch(function (e) {
      if (e.code === 'scope_denied') { S.snapshot = null; renderSnapshot(true); return; }
      return handleApiError(e);
    });
  }

  function renderSnapshot(denied) {
    var empty = $('snapshot-empty'); var body = $('snapshot-body'); var rev = $('snapshot-rev');
    var snap = S.snapshot;
    var meta = S.meta || {};
    if (denied) {
      rev.textContent = '';
      empty.hidden = false; body.hidden = true;
      empty.textContent = 'This device is not granted the view scope, so it cannot read queue/Goals snapshots.';
      return;
    }
    if (!snap || !snap.data || Object.keys(snap.data).length === 0) {
      rev.textContent = snap ? ('rev ' + snap.revision) : '';
      empty.hidden = false; body.hidden = true;
      empty.textContent = (meta.scopes || []).indexOf('view') < 0
        ? 'This device is not granted the view scope.'
        : 'No view snapshot yet. Pull Refresh to ask the desktop for a fresh read-only snapshot.';
      return;
    }
    empty.hidden = true; body.hidden = false;
    rev.textContent = 'rev ' + snap.revision + ' · seq ' + snap.sequence;
    var view = snap.data.mobileView || null;
    var counts = $('queue-counts'); counts.textContent = '';
    var queue = view && view.queue ? view.queue : null;
    var goals = view && view.goals ? view.goals : null;
    if (queue && queue.counts) {
      [['queued', 'Queued'], ['running', 'Running'], ['completed', 'Completed'], ['failed', 'Failed']].forEach(function (pair) {
        var cell = document.createElement('div'); cell.className = 'count';
        var b = document.createElement('b'); b.textContent = String(queue.counts[pair[0]] || 0);
        var s = document.createElement('span'); s.textContent = pair[1];
        cell.appendChild(b); cell.appendChild(s); counts.appendChild(cell);
      });
    }
    var ql = $('queue-list'); ql.textContent = '';
    var qitems = queue && Array.isArray(queue.items) ? queue.items : [];
    if (!qitems.length) {
      var li = document.createElement('li'); li.className = 'empty'; li.textContent = queue && queue.unavailable ? 'Queue data is unavailable.' : 'Queue is empty.';
      ql.appendChild(li);
    }
    qitems.forEach(function (item) {
      var li = document.createElement('li');
      var title = document.createElement('div'); title.className = 'item-title'; title.textContent = item.title || item.id;
      var metaRow = document.createElement('div'); metaRow.className = 'item-meta';
      var chip = document.createElement('span'); chip.className = 'chip ' + (item.status === 'running' ? 'info' : (item.status === 'failed' ? 'err' : (item.status === 'completed' ? 'ok' : 'off')));
      chip.textContent = item.status; metaRow.appendChild(chip);
      if (item.priority) { var pr = document.createElement('span'); pr.textContent = 'priority ' + item.priority; metaRow.appendChild(pr); }
      if (item.steps) { var st = document.createElement('span'); st.textContent = item.steps.completed + '/' + item.steps.total + ' steps'; metaRow.appendChild(st); }
      li.appendChild(title); li.appendChild(metaRow); ql.appendChild(li);
    });
    var gl = $('goal-list'); gl.textContent = '';
    var gitems = goals && Array.isArray(goals.items) ? goals.items : [];
    if (!gitems.length) {
      var gli = document.createElement('li'); gli.className = 'empty'; gli.textContent = goals && goals.unavailable ? 'Goals data is unavailable.' : 'No Goals.';
      gl.appendChild(gli);
    }
    gitems.forEach(function (goal) {
      var li = document.createElement('li');
      var title = document.createElement('div'); title.className = 'item-title'; title.textContent = goal.title || goal.id;
      var metaRow = document.createElement('div'); metaRow.className = 'item-meta';
      var chip = document.createElement('span'); chip.className = 'chip ' + (goal.state === 'completed' ? 'ok' : (['paused', 'blocked', 'needs_action'].indexOf(goal.state) >= 0 ? 'warn' : 'info'));
      chip.textContent = goal.state; metaRow.appendChild(chip);
      if (typeof goal.progressPercent === 'number') {
        var pct = document.createElement('span'); pct.textContent = 'progress ' + Math.round(goal.progressPercent) + '%';
        if (goal.criteriaTotal) pct.textContent += ' · ' + goal.criteriaVerified + '/' + goal.criteriaTotal + ' criteria';
        metaRow.appendChild(pct);
      }
      li.appendChild(title);
      if (typeof goal.progressPercent === 'number') {
        var bar = document.createElement('progress'); bar.max = 100; bar.value = Math.max(0, Math.min(100, goal.progressPercent));
        li.appendChild(bar);
      }
      li.appendChild(metaRow); gl.appendChild(li);
    });
    $('snapshot-meta').textContent = 'Snapshot generated ' + formatTime(snap.generatedAt) + ' · revision ' + snap.revision + ' · read-only';
  }

  function renderSyncMeta() {
    var el = $('session-meta'); if (!el) return;
    if (!S.online) { el.textContent = S.lastSync ? 'Offline · last sync ' + formatTime(S.lastSync.at) : 'Offline'; return; }
    if (!S.lastSync) { el.textContent = 'Not synced yet'; return; }
    var text = 'Synced ' + formatTime(S.lastSync.at) + ' · seq ' + S.lastSync.sequence;
    if (S.lastSync.replayed) text += ' · replayed ' + S.lastSync.replayed;
    if (S.lastSync.gap) text += ' · gap → snapshot resync';
    el.textContent = text;
  }

  // ------------------------------------------------------------------ commands
  function statusLabel(status) { return STATUS_LABEL[status] || String(status || 'Unknown'); }
  function statusClass(status) {
    if (status === 'executed') return 'ok';
    if (status === 'pending_host_receipt') return 'info';
    if (status === 'failed' || status === 'rejected' || status === 'cancelled') return 'err';
    if (status === 'pending_offline' || status === 'waiting_for_connection' || status === 'sending' || status === 'not_confirmed' || status === 'not_sent') return 'warn';
    return 'off';
  }

  function receiptSummary(receipt) {
    if (receipt === null || receipt === undefined) return '';
    if (typeof receipt === 'string') return receipt.slice(0, 200);
    var keys = ['kind', 'summary', 'stopId', 'control', 'status', 'note', 'message'];
    var parts = [];
    keys.forEach(function (k) { if (receipt[k] !== undefined && receipt[k] !== null) parts.push(k + ': ' + String(receipt[k]).slice(0, 120)); });
    if (!parts.length) { try { return JSON.stringify(receipt).slice(0, 200); } catch (e) { return ''; } }
    return parts.join(' · ');
  }

  function commandText(kind, payload, emergency) {
    if (kind === 'submit_prompt') return (payload && typeof payload.prompt === 'string') ? payload.prompt : '';
    if (kind === 'approve_scoped') return 'Scoped approval · ' + ((payload && payload.approvalId) || '') + ' · ' + ((payload && payload.scopeId) || '');
    if (kind === 'emergency_stop') {
      var scope = (emergency && emergency.scope) || (payload && payload.scope) || {};
      return 'Emergency stop · ' + (scope.type || '') + (scope.id ? (': ' + scope.id) : '');
    }
    return kind || '';
  }

  function mergeServerCommand(cmd) {
    if (!cmd || !cmd.clientCommandId) return;
    var entry = S.chat.find(function (x) { return x.clientCommandId === cmd.clientCommandId; });
    if (!entry) {
      entry = {
        clientCommandId: cmd.clientCommandId, kind: cmd.kind, text: commandText(cmd.kind, cmd.payload, cmd.emergency),
        createdAt: cmd.acceptedAt || nowIso(), status: 'not_sent', executed: false
      };
      S.chat.push(entry);
    }
    if (cmd.kind === 'submit_prompt' && cmd.payload && typeof cmd.payload.prompt === 'string' && !entry.text) entry.text = cmd.payload.prompt;
    if (cmd.kind === 'approve_scoped') entry.text = commandText(cmd.kind, cmd.payload, cmd.emergency);
    if (cmd.kind === 'emergency_stop') { entry.kind = 'emergency_stop'; entry.text = commandText(cmd.kind, cmd.payload, cmd.emergency); }
    entry.status = cmd.displayStatus || cmd.status || entry.status;
    entry.executed = cmd.executed === true;
    entry.receipt = cmd.receipt === undefined ? entry.receipt : cmd.receipt;
    entry.message = cmd.viewMessage || entry.message || '';
    entry.emergency = cmd.emergency || entry.emergency || null;
    var idx = S.outbox.findIndex(function (o) { return o.clientCommandId === cmd.clientCommandId; });
    if (idx >= 0) S.outbox.splice(idx, 1);
    persist();
  }

  function renderChat() {
    var list = $('chat-list'); list.textContent = '';
    $('chat-empty').hidden = S.chat.length > 0;
    var sorted = S.chat.slice().sort(function (a, b) {
      return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
    });
    sorted.forEach(function (entry) {
      var li = document.createElement('li'); li.className = 'msg out';
      li.setAttribute('data-command-id', entry.clientCommandId || '');
      li.setAttribute('data-status', entry.status || '');
      var body = document.createElement('div'); body.className = 'msg-body'; body.textContent = entry.text || commandText(entry.kind, entry.payload, entry.emergency);
      var meta = document.createElement('div'); meta.className = 'msg-meta';
      var chip = document.createElement('span'); chip.className = 'chip ' + statusClass(entry.status); chip.textContent = statusLabel(entry.status);
      var id = document.createElement('span'); id.className = 'mono'; id.textContent = entry.clientCommandId || '';
      var time = document.createElement('span'); time.textContent = entry.createdAt ? formatTime(entry.createdAt) : '';
      meta.appendChild(chip); meta.appendChild(id); meta.appendChild(time);
      li.appendChild(body); li.appendChild(meta);
      if (entry.message && (entry.status === 'failed' || entry.status === 'rejected')) {
        var msg = document.createElement('div'); msg.className = 'msg-receipt error'; msg.textContent = entry.message; li.appendChild(msg);
      }
      if (entry.receipt) {
        var rc = document.createElement('div'); rc.className = 'msg-receipt'; rc.textContent = 'Host receipt · ' + receiptSummary(entry.receipt); li.appendChild(rc);
      }
      if (entry.kind === 'emergency_stop') {
        var em = document.createElement('div'); em.className = 'msg-receipt'; em.textContent = EMERGENCY_STATEMENT; li.appendChild(em);
      }
      list.appendChild(li);
    });
  }

  function postCommand(entry) {
    if (entry.kind === 'emergency_stop') {
      return api('/emergency-stop', { method: 'POST', body: { connectionId: S.connectionId, clientCommandId: entry.clientCommandId, scope: entry.payload.scope } }).then(function (r) {
        if (r.command && !r.command.emergency) r.command.emergency = { statement: EMERGENCY_STATEMENT, executed: false, pendingHostReceipt: true };
        return r;
      });
    }
    return api('/commands', { method: 'POST', body: { connectionId: S.connectionId, clientCommandId: entry.clientCommandId, kind: entry.kind, payload: entry.payload } });
  }

  function submitKind(kind, payload, text) {
    var entry = {
      clientCommandId: newCommandId(), kind: kind, payload: payload, text: text,
      createdAt: nowIso(), status: S.online ? 'sending' : 'pending_offline', executed: false
    };
    S.chat.push(entry); persist(); renderChat();
    var outEntry = { clientCommandId: entry.clientCommandId, kind: kind, payload: payload, text: text, createdAt: entry.createdAt };
    if (!S.online) {
      S.outbox.push(outEntry); entry.status = 'pending_offline'; persist(); renderChat();
      toast('Offline — saved on this device only. Not sent, not executed.');
      return Promise.resolve();
    }
    return postCommand(outEntry).then(function (r) {
      mergeServerCommand(r.command); renderChat();
      return r;
    }, function (e) {
      if (e.network) {
        entry.status = 'pending_offline'; entry.message = 'Host unreachable — queued on this device only.';
        S.outbox.push(outEntry); persist(); renderChat();
        toast('Host unreachable — queued on this device only. Not executed.');
        return null;
      }
      if (e.status === 401 || e.code === 'credential_revoked' || e.code === 'credential_expired') {
        entry.status = 'failed'; entry.message = e.message; persist(); renderChat();
        return handleApiError(e);
      }
      entry.status = e.code === 'scope_denied' ? 'rejected' : 'failed';
      entry.message = e.message; persist(); renderChat(); toast(e.message);
      return null;
    });
  }

  function flushOutbox() {
    if (!S.online || !S.active || !S.connectionId || !S.outbox.length) return Promise.resolve();
    var entry = S.outbox[0];
    var chat = S.chat.find(function (x) { return x.clientCommandId === entry.clientCommandId; });
    if (chat) { chat.status = 'sending'; renderChat(); }
    return postCommand(entry).then(function (r) {
      var i = S.outbox.findIndex(function (o) { return o.clientCommandId === entry.clientCommandId; });
      if (i >= 0) S.outbox.splice(i, 1);
      mergeServerCommand(r.command); renderChat();
      return flushOutbox();
    }, function (e) {
      if (e.network) {
        if (chat) { chat.status = 'waiting_for_connection'; chat.message = e.message; }
        persist(); renderChat(); return null;
      }
      if (e.status === 401 || e.code === 'credential_revoked' || e.code === 'credential_expired') {
        if (chat) { chat.status = 'failed'; chat.message = e.message; }
        persist(); renderChat();
        return handleApiError(e);
      }
      // Validation/scope/rate failure: the host rejected it — drop from the pending
      // queue and show the failure honestly; never retry a rejected command forever.
      var idx = S.outbox.findIndex(function (o) { return o.clientCommandId === entry.clientCommandId; });
      if (idx >= 0) S.outbox.splice(idx, 1);
      if (chat) { chat.status = e.code === 'scope_denied' ? 'rejected' : 'failed'; chat.message = e.message; }
      persist(); renderChat(); toast(e.message);
      return flushOutbox();
    });
  }

  function loadCommands() {
    if (!S.credential || !S.connectionId || !S.online) return Promise.resolve();
    return api('/commands?connectionId=' + enc(S.connectionId)).then(function (r) {
      (r.commands || []).forEach(function (cmd) { mergeServerCommand(cmd); });
      renderChat();
    }).catch(function (e) { return handleApiError(e); });
  }

  function startCommandPolling() {
    if (S.pollTimer) return;
    S.pollTimer = window.setInterval(function () {
      if (!S.active || !S.credential || !S.online || document.visibilityState !== 'visible') return;
      loadCommands().catch(function () { /* e handled */ });
    }, 4000);
  }

  function handleApiError(e) {
    if (!e) return Promise.resolve();
    if (e.network) { setOnline(false); return Promise.resolve(); }
    if (e.code === 'credential_revoked' || e.code === 'credential_expired') return showRevokedFor(e.code);
    if (e.status === 401) {
      var has = S.credential;
      clearLocal();
      showPair(has && e.code === 'credential_invalid' ? 'This device credential is no longer valid. Pair this device again.' : 'Sign in by pairing this device again.');
      return Promise.resolve();
    }
    if (e.status === 403 && e.code === 'scope_denied') { toast(e.message || 'This device does not have that permission.'); return Promise.resolve(); }
    if (e.status === 404 && e.code === 'connection_not_found') {
      var old = S.connectionId; S.connectionId = null; persist();
      return api('/session', { method: 'POST', body: {} }).then(function (r) {
        S.connectionId = r.connection.connectionId; persist(); renderDevice();
        return syncNow({ refreshSnapshot: true }).then(loadCommands);
      }).catch(function (err) { return handleApiError(err); });
    }
    toast(e.message || 'Request failed.');
    return Promise.resolve();
  }

  function showRevokedFor(code) {
    S.active = false;
    stopClaimPoll();
    if (S.pollTimer) { window.clearInterval(S.pollTimer); S.pollTimer = null; }
    var meta = S.meta || {};
    $('revoked-title').textContent = code === 'credential_expired' ? 'This device pairing expired' : 'This device was revoked';
    $('revoked-text').textContent = code === 'credential_expired'
      ? 'The paired credential reached its expiry. Pair this device again on the desktop.'
      : 'The desktop owner revoked this device’s credential. Its open connection was closed immediately and the phone cannot read or submit anything.';
    $('revoked-text').textContent += ' ' + (meta.label ? ('Device: ' + meta.label + '. ') : '') + ' Pair again to continue.';
    clearLocal();
    showOnly('view-revoked');
    paintConnection();
    return Promise.resolve();
  }

  // ------------------------------------------------------------------ UI events
  function pairSubmit(event) {
    event.preventDefault();
    if (S.busy) return;
    var qr = ($('pair-qr').value || '').trim();
    var code = ($('pair-code').value || '').trim();
    var pairingId = ($('pair-pairing-id').value || '').trim();
    var devName = ($('pair-device-name').value || '').trim() || 'Phone';
    var platform = $('pair-platform').value || 'other';
    var err = $('pair-error'); err.hidden = true;
    if (!qr && !code) { err.textContent = 'Enter the manual pairing code, or paste the QR payload text.'; err.hidden = false; return; }
    var body = qr ? { qrPayload: qr, device: { name: devName, platform: platform } }
      : { manualCode: code, device: { name: devName, platform: platform } };
    if (!qr && pairingId) body.pairingId = pairingId;
    S.busy = true; $('pair-submit').disabled = true;
    api('/pairings/claim', { method: 'POST', body: body, token: null }).then(function (r) {
      S.claimToken = r.claimSession.token;
      S.claimPairingId = r.claim.pairingId;
      persist();
      $('pair-code').value = ''; $('pair-qr').value = '';
      showAwaiting();
    }, function (e) {
      err.textContent = e.network ? 'The desktop host is unreachable. Check the address and try again.'
        : (e.message || 'Pairing failed.') + (e.code ? ' (' + e.code + ')' : '');
      err.hidden = false;
    }).then(function () { S.busy = false; $('pair-submit').disabled = false; });
  }

  function cancelPairing() {
    var token = S.claimToken;
    stopClaimPoll();
    var done = function () { S.claimToken = null; S.claimPairingId = null; persist(); showPair(); };
    if (!token) { done(); return; }
    api('/pairings/session', { method: 'DELETE', token: token, claim: true }).then(done, done);
  }

  function promptSubmit(event) {
    event.preventDefault();
    var input = $('prompt-input');
    var text = (input.value || '').trim();
    if (!text) { input.focus(); return; }
    if (text.length > 20000) { toast('Prompt is longer than 20000 characters.'); return; }
    input.value = ''; updatePromptCount();
    submitKind('submit_prompt', { prompt: text }, text);
  }

  function updatePromptCount() { $('prompt-count').textContent = (($('prompt-input').value || '').length) + ' / 20000'; }

  function approvalSubmit(event) {
    event.preventDefault();
    var approvalId = ($('approval-id').value || '').trim();
    var scopeId = $('approval-scope').value || '';
    if (!approvalId || !scopeId) { toast('An approval ID and a granted approval scope are required.'); return; }
    $('approval-id').value = '';
    submitKind('approve_scoped', { approvalId: approvalId, scopeId: scopeId, risk: 'low' },
      'Scoped approval · ' + approvalId + ' · ' + scopeId);
  }

  function emergencySubmit(event) {
    event.preventDefault();
    var type = $('emergency-type').value || 'task';
    var id = ($('emergency-id').value || '').trim();
    if (type !== 'account' && !id) { toast('A scope ID is required for task, project or workspace.'); return; }
    var scope = type === 'account' ? { type: 'account' } : { type: type, id: id };
    var label = type === 'account' ? 'the whole account' : (type + ' ' + id);
    if (!window.confirm('Request an emergency stop for ' + label + '? The host must be reachable and awake; the request is not executed until the desktop host confirms with a receipt.')) return;
    $('emergency-id').value = '';
    submitKind('emergency_stop', { scope: scope }, commandText('emergency_stop', { scope: scope }, { scope: scope }));
  }

  function refreshNow() {
    var btn = $('refresh-btn'); if (btn.disabled) return;
    btn.disabled = true;
    var chain = S.online ? syncNow({ refreshSnapshot: true }) : Promise.resolve();
    chain.then(function () {
      if (S.online) { toast('Refreshed from the desktop host.'); }
      else toast('Offline — cannot refresh; queued items stay on this device.');
    }).then(function () { btn.disabled = false; });
  }

  function logout() {
    if (!window.confirm('Log out on this phone? The credential is removed from this tab. The desktop pairing stays active until revoked there.')) return;
    var had = S.connectionId;
    var finish = function () { clearLocal(); window.location.reload(); };
    if (S.online && S.credential && had) {
      api('/session', { method: 'DELETE', body: { connectionId: had } }).then(finish, finish);
    } else finish();
  }

  function loadTravel() {
    if (!S.connectionId || !S.online) { $('travel-out').textContent = 'Offline — cannot check readiness.'; return; }
    $('travel-out').textContent = 'Checking…';
    api('/travel-readiness?connectionId=' + enc(S.connectionId)).then(function (r) {
      var out = $('travel-out'); out.textContent = '';
      var report = r.report || {};
      var overall = report.overall || {};
      var head = document.createElement('div'); head.className = 'travel-line';
      var chip = document.createElement('span'); chip.className = 'chip ' + (overall.status === 'Ready' ? 'ok' : (overall.status === 'Needs attention' ? 'warn' : 'off'));
      chip.textContent = overall.status || 'Untested'; head.appendChild(chip);
      head.appendChild(document.createTextNode(overall.summary || ''));
      out.appendChild(head);
      (report.checklist || []).forEach(function (item) {
        var line = document.createElement('div'); line.className = 'travel-line';
        var c = document.createElement('span'); c.className = 'chip ' + (item.status === 'Ready' ? 'ok' : (item.status === 'Needs attention' ? 'warn' : 'off'));
        c.textContent = item.status || 'Untested'; line.appendChild(c);
        line.appendChild(document.createTextNode((item.title || item.key) + ' — ' + (item.summary || '')));
        out.appendChild(line);
      });
      var g = report.guarantees || {};
      var gl = document.createElement('p'); gl.className = 'muted small';
      gl.textContent = 'Remote wake: ' + (g.remoteWakeSupported ? 'supported' : 'not supported') + ' · Offline emergency-stop delivery: ' + (g.offlineEmergencyStopGuaranteed ? 'guaranteed' : 'not guaranteed') + ' · Off-LAN: not verified.';
      out.appendChild(gl);
    }).catch(function (e) { $('travel-out').textContent = e.message || 'Travel readiness is unavailable.'; });
  }

  function boot() {
    loadStored();
    paintConnection();

    $('pair-form').addEventListener('submit', pairSubmit);
    $('awaiting-check').addEventListener('click', function () { stopClaimPoll(); $('awaiting-text').textContent = 'Checking the pairing…'; pollClaimOnce(); });
    $('awaiting-cancel').addEventListener('click', cancelPairing);
    $('revoked-reset').addEventListener('click', function () { clearLocal(); window.location.reload(); });
    $('prompt-form').addEventListener('submit', promptSubmit);
    $('prompt-input').addEventListener('input', updatePromptCount);
    $('approval-form').addEventListener('submit', approvalSubmit);
    $('emergency-form').addEventListener('submit', emergencySubmit);
    $('emergency-type').addEventListener('change', function () { $('emergency-id').disabled = $('emergency-type').value === 'account'; });
    $('refresh-btn').addEventListener('click', refreshNow);
    $('logout-btn').addEventListener('click', logout);
    $('travel-btn').addEventListener('click', loadTravel);
    $('loading-retry').addEventListener('click', function () { window.location.reload(); });

    window.addEventListener('online', function () { setOnline(true); });
    window.addEventListener('offline', function () { setOnline(false); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && S.active && S.online) { syncNow({ refreshSnapshot: false }); }
    });

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/remote/sw.js', { scope: '/remote/' }).catch(function () { /* PWA shell still works online */ });
    }

    if (S.credential) {
      api('/session?connectionId=' + enc(S.connectionId || '')).then(function (r) {
        if (!r.active) return showRevokedFor(r.state === 'expired' ? 'credential_expired' : 'credential_revoked');
        S.active = true;
        if (r.connection && r.connection.deviceId === r.credential.deviceId) S.connectionId = r.connection.connectionId;
        S.meta = {
          label: r.credential.label || '', scopes: r.scopes || [], approvalScopeIds: r.approvalScopeIds || [],
          credentialExpiresAt: r.credential.expiresAt || null, hostId: r.hostId || null
        };
        persist();
        if (!S.connectionId) return openSession();
        enterMain();
        return syncNow({ refreshSnapshot: true }).then(loadCommands);
      }, function (e) {
        if (e.network) {
          if (S.meta) { enterFromCache(); toast('Offline — showing this device’s cached screen. Nothing is sent.'); }
          else { showOnly('view-loading'); $('loading-text').textContent = 'Offline — the desktop host is unreachable.'; $('loading-retry').hidden = false; paintConnection(); }
          return;
        }
        if (e.status === 401) {
          clearLocal(); showPair('This device credential is no longer valid. Pair this device again.'); return;
        }
        toast(e.message || 'Could not check this device.');
      });
      return;
    }
    if (S.claimToken) { showAwaiting(); return; }
    showPair();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
