/* 피클 커넥트 화면 — 연결 끊기, 복사, 탭, 시작.
 * index.html 이 base → gate → active → bridge → main 순서로 불러온다. 파일끼리 맨 윗단 이름(state, $, api …)을 함께 쓴다. */
'use strict';

/* ── 연결 끊기 / 재설정 ──────────────────────────────── */

function askDisconnect() {
  $('#linkbar').hidden = true;
  $('#confirmBar').hidden = false;
}

function cancelDisconnect() {
  $('#confirmBar').hidden = true;
  $('#linkbar').hidden = false;
}

function doDisconnect() {
  var yes = $('#btnDisconnectYes');
  yes.disabled = true;
  api('POST', 'api/disconnect', {}).then(function (res) {
    yes.disabled = false;
    if (!res || res.ok !== true) {
      // 백엔드가 설정을 지우지 못했으면 화면도 그대로 둔다. 끊긴 것처럼 보이면 다시 열 때 헷갈린다.
      toast((res && res.detail) || '연결을 끊지 못했습니다');
      return;
    }
    removeKey(KEYS.token);
    removeKey(KEYS.url);
    removeKey(KEYS.activation);
    removeKey(KEYS.mode);
    state.mode = DEFAULT_MODE;
    state.activation = (res && res.activation) || blankActivation();
    state.activation.active = false;
    state.lastSync = null;
    state.messages = [];
    state.pending = null;
    cancelDisconnect();
    showGate({ clearFields: true });
    toast('연결을 끊었습니다');
  });
}

/* ── 복사 ────────────────────────────────────────────── */

function selectNode(node) {
  try {
    var range = document.createRange();
    range.selectNodeContents(node);
    var sel = window.getSelection();
    if (!sel) { return false; }
    sel.removeAllRanges();
    sel.addRange(range);
    return true;
  } catch (e) { return false; }
}

function wireCopyButtons() {
  $$('.copy').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var target = document.getElementById(btn.getAttribute('data-target'));
      if (!target) { return; }
      var selected = selectNode(target);
      var copied = false;
      if (selected) {
        try { copied = document.execCommand('copy'); } catch (e) { copied = false; }
      }
      if (copied) {
        var sel = window.getSelection();
        if (sel) { sel.removeAllRanges(); }
        btn.textContent = '복사됨';
        setTimeout(function () { btn.textContent = '복사'; }, 1500);
      } else {
        toast('텍스트를 선택해 뒀습니다 — 길게 눌러 복사하세요');
      }
    });
  });
}

/* ── 탭 ──────────────────────────────────────────────── */

function setTab(name) {
  var tabs = $$('.tab');
  var valid = false;
  tabs.forEach(function (t) {
    var on = t.getAttribute('data-tab') === name;
    if (on) { valid = true; }
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  if (!valid) { name = 'bridge'; }
  $$('.panel').forEach(function (p) {
    p.hidden = p.getAttribute('data-panel') !== name;
  });
  try { sessionStorage.setItem('vc_tab', name); } catch (e) { /* 무시 */ }
  window.scrollTo({ top: 0, behavior: 'auto' });
}

/* ── 시작 ────────────────────────────────────────────── */

function bootPage() {
  $('#modeHostedHost').textContent = hostOf(HOSTED_RELAY);
  wireCopyButtons();
  setupIssueButton();

  $$('.mode').forEach(function (m) {
    m.addEventListener('click', function () {
      setMode(m.getAttribute('data-mode'));
      setKey(KEYS.mode, state.mode);
      gateError('');
      $('#checks').hidden = true;
      $('#demoOffer').hidden = true;
      // 모드를 바꾸면 다른 종류의 열쇠가 섞이지 않게 입력칸을 비운다.
      $('#gToken').value = '';
      if (state.mode === 'hosted') {
        var saved = getKey(KEYS.token);
        if (saved) { $('#gToken').value = saved; }
      }
    });
  });

  $('#gateForm').addEventListener('submit', submitGate);
  $('#btnDemo').addEventListener('click', openDemo);

  ['#gUrl', '#gToken'].forEach(function (sel) {
    var input = $(sel);
    input.addEventListener('input', function () { gateError(''); });
  });

  $('#btnEye').addEventListener('click', function () {
    var field = $('#gToken');
    var hidden = field.getAttribute('type') === 'password';
    field.setAttribute('type', hidden ? 'text' : 'password');
    this.textContent = hidden ? '숨기기' : '보기';
    this.setAttribute('aria-label', hidden ? '토큰 숨기기' : '토큰 보기');
  });

  $('#btnTest').addEventListener('click', addTestRequest);
  $('#btnSync').addEventListener('click', function () { doSync(); });
  $('#btnSyncTop').addEventListener('click', function () { doSync(); });
  $('#btnGoActivate').addEventListener('click', askDisconnect);
  $('#btnDisconnect').addEventListener('click', askDisconnect);
  $('#btnDisconnect2').addEventListener('click', askDisconnect);
  $('#btnDisconnectYes').addEventListener('click', doDisconnect);
  $('#btnDisconnectNo').addEventListener('click', cancelDisconnect);

  $('#btnPingNow').addEventListener('click', function () {
    var btn = $('#btnPingNow');
    btn.disabled = true;
    btn.textContent = '확인 중';
    api('POST', 'api/ping', connPayload()).then(function (res) {
      btn.disabled = false;
      btn.textContent = '연결 확인';
      renderChecks($('#checksConn'), res && res.checks, !!(res && res.reachable), (res && res.detail) || '');
      var ok = !!(res && res.reachable);
      setLed(ok ? 'on' : 'err', ok ? '연결됨' : '응답 없음');
      markConnected(ok, (res && res.detail) || '');
      toast((res && res.detail) || (ok ? '응답합니다' : '응답이 없습니다'));
    });
  });

  $$('.tab').forEach(function (t) {
    t.addEventListener('click', function () { setTab(t.getAttribute('data-tab')); });
  });

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') { return; }
    if (!issueOpen) { checkIssueStatus(); }
    if (!state.activation || !state.activation.active || state.activation.demo) { return; }
    if (isComposing()) { return; }
    doSync({ silent: true });
  });

  if (state.activation && state.activation.active) {
    renderActive();
    var savedTab = 'bridge';
    try { savedTab = sessionStorage.getItem('vc_tab') || 'bridge'; } catch (e) { savedTab = 'bridge'; }
    setTab(savedTab);
    if (!state.activation.demo) { setTimeout(function () { doSync({ silent: true }); }, 500); }
  } else {
    showGate();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootPage);
} else {
  bootPage();
}
