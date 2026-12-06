/* AI Connect UI — message bridge: list, sync, test requests, replies.
 * index.html loads them in order: base → gate → active → bridge → main. The files share top-level names (state, $, api …). */
'use strict';

/* ── Bridge ──────────────────────────────────────────── */

function computeStats() {
  var pending = 0, done = 0;
  state.messages.forEach(function (m) {
    if (m.status === 'done') { done += 1; } else { pending += 1; }
  });
  return { pending: pending, done: done, total: state.messages.length };
}

function renderStats() {
  var s = computeStats();
  $('#statPending').textContent = s.pending;
  $('#statDone').textContent = s.done;
  $('#statTotal').textContent = s.total;
}

function pill(status) {
  var map = { pending: ['PENDING', 'pending', 'Awaiting Pickle reply'],
              queued: ['QUEUED', 'queued', 'In outbox'],
              done: ['DONE', 'done', 'Round trip complete'] };
  var item = map[status] || map.pending;
  var node = el('span', 'pill ' + item[1], item[0]);
  node.title = item[2];
  return node;
}

function composer(m) {
  var box = el('div', 'composer');
  var toggle = el('button', 'ghost small', 'Write reply');
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', 'false');

  var panel = el('div', 'composer-panel');
  panel.hidden = true;

  var ta = document.createElement('textarea');
  ta.placeholder = 'Reply from Pickle · or use ‘Hand off to Pickle’ above';
  ta.rows = 3;
  ta.maxLength = 4000;

  var row = el('div', 'composer-row');
  var send = el('button', 'primary small', 'Send');
  send.type = 'button';
  var note = el('span', 'hint mono', '');

  toggle.addEventListener('click', function () {
    panel.hidden = !panel.hidden;
    toggle.setAttribute('aria-expanded', panel.hidden ? 'false' : 'true');
    toggle.textContent = panel.hidden ? 'Write reply' : 'Close';
    if (!panel.hidden) { ta.focus(); }
  });

  send.addEventListener('click', function () {
    var text = ta.value.trim();
    if (!text) { note.textContent = 'Enter a message'; return; }
    send.disabled = true;
    send.textContent = 'Sending';
    var payload = connPayload();
    payload.id = m.id;
    payload.text = text;
    api('POST', 'api/reply', payload).then(function (res) {
      send.disabled = false;
      send.textContent = 'Send';
      if (res && res.message) {
        applyMessage(res.message);
        renderLog();
        renderStats();
        toast(res.detail || 'Recorded');
      } else {
        note.textContent = (res && res.detail) || 'Send failed';
      }
    });
  });

  row.appendChild(send);
  row.appendChild(note);
  panel.appendChild(ta);
  panel.appendChild(row);
  box.appendChild(toggle);
  box.appendChild(panel);
  return box;
}

function messageCard(m) {
  var wrap = el('article', 'msg');
  wrap.setAttribute('data-status', m.status || 'pending');
  if (m.direction === 'reply') { wrap.setAttribute('data-dir', 'reply'); }

  var rail = el('div', 'rail');
  rail.appendChild(el('span', 'pt'));
  wrap.appendChild(rail);

  var card = el('div', 'card');

  var top = el('div', 'card-top');
  var idBox = el('div', 'card-id');
  idBox.appendChild(el('span', 'dir', m.direction === 'reply' ? 'PICKLE → APP' : 'APP → PICKLE'));
  idBox.appendChild(el('span', 'mid mono', m.id));
  top.appendChild(idBox);
  top.appendChild(pill(m.status));
  card.appendChild(top);

  if (m.title && m.title !== m.id) { card.appendChild(el('h3', 'card-title', m.title)); }
  if (m.body) { card.appendChild(el('p', 'card-body', m.body)); }

  var meta = el('div', 'card-meta mono');
  var ts = el('span', 'ts', fmtTime(m.at));
  ts.title = String(m.at || '');
  meta.appendChild(ts);
  if (m.source) {
    var label = m.source === 'relay' ? 'relay' : (m.source === 'demo' ? 'demo' : 'local');
    meta.appendChild(el('span', 'tag', label));
  }
  if (m.status === 'queued' && m.delivery) {
    meta.appendChild(el('span', 'tag warn', m.delivery === 'retry' ? 'Awaiting retry' : 'In outbox'));
  }
  card.appendChild(meta);

  if (m.reply_text) {
    var reply = el('div', 'reply');
    reply.appendChild(el('div', 'reply-head mono', 'PICKLE → APP'));
    reply.appendChild(el('p', 'card-body', m.reply_text));
    if (m.reply_at) { reply.appendChild(el('div', 'card-meta mono', fmtTime(m.reply_at))); }
    card.appendChild(reply);
  }

  if (m.status !== 'done') { card.appendChild(composer(m)); }

  wrap.appendChild(card);
  return wrap;
}

function renderLog() {
  var log = $('#log');
  log.textContent = '';
  var items = state.messages.slice().sort(function (a, b) {
    return timeValue(b.at) - timeValue(a.at);
  });
  if (!items.length) {
    log.hidden = true;
    $('#emptyState').hidden = false;
    return;
  }
  log.hidden = false;
  $('#emptyState').hidden = true;
  items.forEach(function (m) { log.appendChild(messageCard(m)); });
}

function applyMessage(m) {
  var found = false;
  state.messages = state.messages.map(function (x) {
    if (x.id === m.id) { found = true; return m; }
    return x;
  });
  if (!found) { state.messages.unshift(m); }
}

function isComposing() {
  return !!document.querySelector('.composer-panel:not([hidden])');
}

function connPayload() {
  var act = state.activation || {};
  var p = {};
  var url = act.relay_url || getKey(KEYS.url);
  var token = getKey(KEYS.token);
  if (url) { p.relay_url = url; }
  if (token) { p.auth_token = token; }
  return p;
}

function doSync(opts) {
  opts = opts || {};
  var act = state.activation || {};
  if (!act.active) { return Promise.resolve(); }
  if (act.demo) {
    if (!opts.silent) { toast('Sync is unavailable in test mode'); }
    return Promise.resolve();
  }
  var payload = connPayload();
  if (!payload.relay_url) {
    if (!opts.silent) { toast('No connection settings'); }
    return Promise.resolve();
  }
  if (!opts.silent) { setBusy(true); }
  return api('POST', 'api/sync', payload).then(function (res) {
    if (!opts.silent) { setBusy(false); }
    if (res && Array.isArray(res.messages)) {
      state.messages = res.messages;
      renderLog();
      renderStats();
    }
    if (res && res.ok) {
      state.lastSync = { at: new Date().toISOString(), ok: true, detail: res.detail || '' };
      setLed('on', 'Connected');
      markConnected(true, res.detail || '');
      $('#cSync').textContent = fmtTime(new Date().toISOString()) + ' · OK';
      if (!opts.silent) { toast(res.detail || 'Sync complete'); }
    } else {
      state.lastSync = { at: new Date().toISOString(), ok: false, detail: (res && res.detail) || '' };
      setLed('err', 'No response');
      markConnected(false, (res && res.detail) || '');
      $('#cSync').textContent = 'Failed · ' + ((res && res.detail) || 'Connection failed');
      if (!opts.silent) { toast((res && res.detail) || 'Could not reach the relay server'); }
    }
  });
}

function setBusy(flag) {
  ['#btnSync', '#btnSyncTop'].forEach(function (sel) {
    var b = $(sel);
    if (!b) { return; }
    b.disabled = flag;
    if (sel === '#btnSync') { b.textContent = flag ? 'Syncing' : 'Sync'; }
    else { b.classList.toggle('spin', flag); }
  });
}

function addTestRequest() {
  var btn = $('#btnTest');
  if (btn.disabled) { return; }
  btn.disabled = true;
  api('POST', 'api/test-request', {}).then(function (res) {
    btn.disabled = false;
    if (res && res.message) {
      state.messages = Array.isArray(res.messages) ? res.messages : state.messages;
      renderLog();
      renderStats();
      toast('Test request added');
    } else {
      toast((res && res.detail) || 'Could not add a test request');
    }
  });
}
