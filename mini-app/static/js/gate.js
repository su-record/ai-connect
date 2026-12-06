/* 피클 커넥트 화면 — 상태 표시와 STEP 1 활성화 화면(연결 방식 고르기, 토큰 발급 버튼).
 * index.html 이 base → gate → active → bridge → main 순서로 불러온다. 파일끼리 맨 윗단 이름(state, $, api …)을 함께 쓴다. */
'use strict';

/* ── 상태 표시 ───────────────────────────────────────── */

function setLed(kind, text) {
  var led = $('#led');
  led.className = 'led' + (kind ? ' ' + kind : '');
  $('#ledText').textContent = text;
}

function markConnected(ok, detail) {
  document.body.classList.toggle('live', !!ok);
  $('#nodeRelay').setAttribute('data-state', ok ? 'on' : 'err');
  if (detail) { $('#relayHost').title = detail; }
}

function activationLabel(act) {
  if (!act || !act.active) { return '미활성'; }
  if (act.demo) { return '테스트 모드'; }
  return '활성화됨';
}

/* ── STEP 1 · 게이트 ─────────────────────────────────── */

function setMode(mode) {
  state.mode = mode === 'byos' ? 'byos' : 'hosted';
  var byos = state.mode === 'byos';
  $$('.mode').forEach(function (m) {
    m.setAttribute('aria-checked', m.getAttribute('data-mode') === state.mode ? 'true' : 'false');
  });
  $('#fieldUrl').hidden = !byos;
  $('#byosAssist').hidden = !byos;
  $('#hostedAssist').hidden = byos;
  $('#btnActivate').textContent = byos ? '개인 서버로 연결하기' : '토큰으로 연결하기';
  $('#tokenLabel').textContent = byos ? '인증 토큰' : '인증 토큰';
  $('#tokenOpt').hidden = !byos;
  $('#tokenHint').textContent = byos
    ? '서버에 토큰을 걸었을 때만 넣으세요. 없으면 비워 두고 시작합니다.'
    : '월 구독 후 ' + hostOf(HOSTED_RELAY) + ' 에서 발급받은 토큰';
  $('#gToken').placeholder = byos ? '없으면 비워 두세요' : '발급받은 토큰';
}

// 토큰 발급 버튼: 발급 페이지가 열렸는지 확인해 자동으로 켜고, 아니면 비활성으로 둔다.
var issueOpen = false;

function applyIssueOpen(open, url) {
  var link = $('#issueLink');
  var btn = $('#btnIssueToken');
  var note = $('#issueNote');
  var candidate = String(url || '').trim();
  if (/^https?:\/\//i.test(candidate)) { TOKEN_ISSUE_URL = candidate; }
  var ready = !!open && /^https?:\/\//i.test(TOKEN_ISSUE_URL);
  issueOpen = ready;
  if (ready) {
    link.href = TOKEN_ISSUE_URL;
    $('#issueMeta').textContent = '월 구독 결제 · ' + hostOf(TOKEN_ISSUE_URL);
    link.hidden = false;
    btn.hidden = true;
    note.hidden = true;
    return;
  }
  link.hidden = true;
  btn.hidden = false;
  btn.disabled = true;
  note.hidden = false;
}

function checkIssueStatus() {
  if (TOKEN_ISSUE_ENABLED) { applyIssueOpen(true, TOKEN_ISSUE_URL); return; }
  fetch('api/hosted-status', { headers: { 'Accept': 'application/json' } })
    .then(function (res) { return res.json(); })
    .then(function (data) {
      if (!data || typeof data !== 'object') { return; }
      applyIssueOpen(data.subscribe_open === true, data.url || TOKEN_ISSUE_URL);
    })
    .catch(function () { /* 확인이 안 되면 비활성 상태를 유지한다 */ });
}

function setupIssueButton() {
  applyIssueOpen(false, TOKEN_ISSUE_URL);
  checkIssueStatus();
}

function gateError(message) {
  var box = $('#gateErr');
  box.textContent = message || '';
  box.hidden = !message;
}

function showGate(opts) {
  opts = opts || {};
  $('#gate').hidden = false;
  $('#activeView').hidden = true;
  $('#btnSyncTop').hidden = true;
  $('#confirmBar').hidden = true;
  $('#linkbar').hidden = false;
  setLed('idle', '미활성');
  markConnected(false, '');
  document.body.classList.remove('live');
  if (opts.clearFields) {
    state.mode = DEFAULT_MODE;
    setMode(state.mode);
    $('#gUrl').value = '';
    $('#gToken').value = '';
  } else {
    setMode(state.mode);
    $('#gUrl').value = getKey(KEYS.url);
    $('#gToken').value = getKey(KEYS.token);
  }
  $('#checks').hidden = true;
  $('#demoOffer').hidden = true;
  gateError('');
  window.scrollTo({ top: 0, behavior: 'auto' });
  // 저장된 토큰이 이 기기에 없으면 백엔드의 마지막 설정을 한 번 채워 본다.
  if (!opts.clearFields && !$('#gToken').value) { hydrateFromBackend(); }
}

function hydrateFromBackend() {
  fetch('api/settings', { headers: { 'Accept': 'application/json' } })
    .then(function (res) { return res.json(); })
    .then(function (data) {
      if (!data || typeof data !== 'object') { return; }
      if (!$('#gToken').value && data.auth_token) { $('#gToken').value = data.auth_token; }
      if (!$('#gUrl').value && data.relay_url && data.relay_url !== HOSTED_RELAY) {
        $('#gUrl').value = data.relay_url;
      }
    })
    .catch(function () { /* 없으면 빈 칸으로 둔다 */ });
}

function renderChecks(box, checks, reachable, detail) {
  if (!box) { return; }
  box.textContent = '';
  if (!checks || !checks.length) { box.hidden = true; return; }
  box.hidden = false;

  var head = el('div', 'checks-head');
  head.appendChild(el('span', 'mono', reachable ? 'CHECK OK' : 'CHECK FAILED'));
  head.appendChild(el('span', 'dim', detail || ''));
  box.appendChild(head);

  checks.forEach(function (c) {
    var row = el('div', 'check');
    row.setAttribute('data-ok', c.ok ? '1' : '0');
    row.appendChild(el('span', 'check-dot'));
    row.appendChild(el('span', 'check-name mono', c.name));
    row.appendChild(el('span', 'check-meta mono',
      (c.status ? 'HTTP ' + c.status : (c.error ? 'ERR' : '—')) + ' · ' + c.ms + 'ms'));
    if (c.error) { row.appendChild(el('div', 'check-err mono', c.error)); }
    box.appendChild(row);
  });
}

function rememberActivation(act, sent) {
  state.activation = act || blankActivation();
  state.mode = state.activation.mode || state.mode;
  setKey(KEYS.mode, state.mode);
  if (state.activation.active) {
    setKey(KEYS.activation, state.activation.demo ? 'demo' : 'active');
    if (state.activation.relay_url) { setKey(KEYS.url, state.activation.relay_url); }
    // 토큰 없이 연결했으면 예전 토큰을 지운다. 남겨 두면 다음 동기화 때 새 서버로 실려 간다.
    if (sent && sent.auth_token) { setKey(KEYS.token, sent.auth_token); } else { removeKey(KEYS.token); }
  }
}

function busy(flag) {
  var btn = $('#btnActivate');
  btn.disabled = flag;
  btn.textContent = flag ? '연결 확인 중…' : (state.mode === 'byos' ? '개인 서버로 연결하기' : '토큰으로 연결하기');
}

function submitGate(ev) {
  if (ev) { ev.preventDefault(); }
  gateError('');
  $('#demoOffer').hidden = true;
  $('#checks').hidden = true;

  var payload = { mode: state.mode };
  if (state.mode === 'byos') {
    var url = ($('#gUrl').value || '').trim();
    if (!url) { gateError('중계 서버 URL을 넣어 주세요'); $('#gUrl').focus(); return; }
    payload.relay_url = url;
    var tk = ($('#gToken').value || '').trim();
    if (tk) { payload.auth_token = tk; }
  } else {
    var token = ($('#gToken').value || '').trim();
    if (!token) { gateError('발급받은 토큰을 넣어 주세요'); $('#gToken').focus(); return; }
    payload.auth_token = token;
  }

  state.pending = payload;
  busy(true);
  api('POST', 'api/activate', payload).then(function (res) {
    busy(false);
    if (res && res.activated) {
      if (Array.isArray(res.messages)) { state.messages = res.messages; }
      rememberActivation(res.activation, payload);
      renderActive();
      toast(res.demo ? '테스트 모드로 열었습니다' : (res.detail || '활성화되었습니다'));
      if (!res.demo) { doSync({ silent: false }); }
      return;
    }
    renderChecks($('#checks'), res && res.checks, !!(res && res.reachable), (res && res.detail) || '');
    $('#demoOffer').hidden = false;
    $('#demoTitle').textContent = '연결하지 못했습니다';
    $('#demoDetail').textContent = ((res && res.detail) || '중계 서버에 닿지 못했습니다') +
      ' — 서버 없이 화면 흐름만 보려면 테스트 모드로 열 수 있습니다.';
    try { $('#demoOffer').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) { /* 무시 */ }
    toast((res && res.detail) || '중계 서버에 닿지 못했습니다');
  });
}

function openDemo() {
  var payload = state.pending || { mode: state.mode };
  payload.demo = true;
  api('POST', 'api/activate', payload).then(function (res) {
    if (res && res.activated) {
      rememberActivation(res.activation, payload);
      renderActive();
      toast('테스트 모드로 열었습니다');
    } else {
      toast((res && res.detail) || '테스트 모드를 열지 못했습니다');
    }
  });
}
