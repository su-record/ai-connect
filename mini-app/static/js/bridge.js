/* AI 커넥트 화면 — 메시지 브릿지 — 목록, 동기화, 테스트 요청, 답장.
 * index.html 이 base → gate → active → bridge → main 순서로 불러온다. 파일끼리 맨 윗단 이름(state, $, api …)을 함께 쓴다. */
'use strict';

/* ── 브릿지 ──────────────────────────────────────────── */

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
  var map = { pending: ['PENDING', 'pending', '피클 응답 대기'],
              queued: ['QUEUED', 'queued', '발송 대기'],
              done: ['DONE', 'done', '왕복 완료'] };
  var item = map[status] || map.pending;
  var node = el('span', 'pill ' + item[1], item[0]);
  node.title = item[2];
  return node;
}

function composer(m) {
  var box = el('div', 'composer');
  var toggle = el('button', 'ghost small', '응답 작성');
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', 'false');

  var panel = el('div', 'composer-panel');
  panel.hidden = true;

  var ta = document.createElement('textarea');
  ta.placeholder = '피클이 보낼 답 · 또는 위의 ‘피클에게 맡기기’로 처리';
  ta.rows = 3;
  ta.maxLength = 4000;

  var row = el('div', 'composer-row');
  var send = el('button', 'primary small', '전송');
  send.type = 'button';
  var note = el('span', 'hint mono', '');

  toggle.addEventListener('click', function () {
    panel.hidden = !panel.hidden;
    toggle.setAttribute('aria-expanded', panel.hidden ? 'false' : 'true');
    toggle.textContent = panel.hidden ? '응답 작성' : '닫기';
    if (!panel.hidden) { ta.focus(); }
  });

  send.addEventListener('click', function () {
    var text = ta.value.trim();
    if (!text) { note.textContent = '내용을 입력하세요'; return; }
    send.disabled = true;
    send.textContent = '전송 중';
    var payload = connPayload();
    payload.id = m.id;
    payload.text = text;
    api('POST', 'api/reply', payload).then(function (res) {
      send.disabled = false;
      send.textContent = '전송';
      if (res && res.message) {
        applyMessage(res.message);
        renderLog();
        renderStats();
        toast(res.detail || '기록했습니다');
      } else {
        note.textContent = (res && res.detail) || '전송 실패';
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
    meta.appendChild(el('span', 'tag warn', m.delivery === 'retry' ? '재전송 대기' : '발송 대기'));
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
    if (!opts.silent) { toast('테스트 모드에서는 동기화할 수 없습니다'); }
    return Promise.resolve();
  }
  var payload = connPayload();
  if (!payload.relay_url) {
    if (!opts.silent) { toast('연결 설정이 없습니다'); }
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
      setLed('on', '연결됨');
      markConnected(true, res.detail || '');
      $('#cSync').textContent = fmtTime(new Date().toISOString()) + ' · 정상';
      if (!opts.silent) { toast(res.detail || '동기화 완료'); }
    } else {
      state.lastSync = { at: new Date().toISOString(), ok: false, detail: (res && res.detail) || '' };
      setLed('err', '응답 없음');
      markConnected(false, (res && res.detail) || '');
      $('#cSync').textContent = '실패 · ' + ((res && res.detail) || '연결 실패');
      if (!opts.silent) { toast((res && res.detail) || '중계 서버에 닿지 못했습니다'); }
    }
  });
}

function setBusy(flag) {
  ['#btnSync', '#btnSyncTop'].forEach(function (sel) {
    var b = $(sel);
    if (!b) { return; }
    b.disabled = flag;
    if (sel === '#btnSync') { b.textContent = flag ? '동기화 중' : '동기화'; }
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
      toast('테스트 요청을 넣었습니다');
    } else {
      toast((res && res.detail) || '넣지 못했습니다');
    }
  });
}
