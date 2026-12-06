/* 피클 커넥트 화면 — STEP 2 활성 화면 — 연결된 서버 정보 표시.
 * index.html 이 base → gate → active → bridge → main 순서로 불러온다. 파일끼리 맨 윗단 이름(state, $, api …)을 함께 쓴다. */
'use strict';

/* ── STEP 2 · 활성 화면 ──────────────────────────────── */

function renderActive() {
  var act = state.activation || blankActivation();
  $('#gate').hidden = true;
  $('#activeView').hidden = false;
  $('#btnSyncTop').hidden = false;
  $('#confirmBar').hidden = true;
  $('#linkbar').hidden = false;

  editSetMode(!!act.demo);

  var host = act.host || hostOf(act.relay_url) || '—';
  $('#relayHost').textContent = host;

  if (act.demo) {
    $('#lbLed').className = 'led demo';
    $('#lbTitle').textContent = '테스트 모드';
    $('#lbSub').textContent = '중계 서버 미연결 · 이 기기에서만 기록';
    setLed('demo', '테스트');
    markConnected(false, '중계 서버 미연결');
    document.body.classList.remove('live');
    $('#demoBanner').hidden = false;
    $('#btnSync').disabled = true;
    $('#btnSync').title = '테스트 모드에서는 동기화할 수 없습니다';
    $('#btnSyncTop').disabled = true;
  } else {
    $('#lbLed').className = 'led on';
    $('#lbTitle').textContent = '활성화됨';
    $('#lbSub').textContent = (act.mode === 'byos' ? '개인 서버 · ' : '월 구독 · ') + host;
    $('#demoBanner').hidden = true;
    $('#btnSync').disabled = false;
    $('#btnSync').title = '';
    $('#btnSyncTop').disabled = false;
    var ok = !!(state.lastSync && state.lastSync.ok);
    if (state.lastSync) {
      setLed(ok ? 'on' : 'err', ok ? '연결됨' : '응답 없음');
      markConnected(ok, (state.lastSync && state.lastSync.detail) || '');
    } else {
      setLed('idle', '미확인');
      markConnected(false, '');
    }
  }

  renderConn();
  renderLog();
  renderStats();
}

function editSetMode(demo) {
  // 게이트 폼 상태도 활성 설정과 맞춰 둔다(연결 끊기 후 다시 그릴 때 사용).
  setMode(state.activation && state.activation.mode === 'byos' ? 'byos' : 'hosted');
  if (demo) { $('#lbLed').className = 'led demo'; }
}

function renderConn() {
  var act = state.activation || blankActivation();
  var host = act.host || hostOf(act.relay_url) || '—';
  $('#cState').textContent = act.demo ? '테스트 모드 (중계 서버 미연결)' : '활성화됨';
  $('#cState').className = act.demo ? 'warn' : 'ok';
  $('#cMode').textContent = act.mode === 'byos' ? '개인 서버 구축 · URL 연결' : '월 구독 · 토큰 연결';
  $('#cHost').textContent = host;
  $('#cToken').textContent = act.has_token ? '저장됨' : (act.mode === 'byos' ? '없음 (열린 서버)' : '없음');
  $('#cSync').textContent = state.lastSync
    ? fmtTime(state.lastSync.at) + (state.lastSync.ok ? ' · 정상' : ' · 실패')
    : '아직 없음';

  var base = act.relay_url || ('https://' + host);
  $('#epInbox').textContent = 'GET  ' + base + '/api/pickle/inbox';
  $('#epReply').textContent = 'POST ' + base + '/api/pickle/reply';
  $('#epHealth').textContent = 'GET  ' + base + '/health';
}
