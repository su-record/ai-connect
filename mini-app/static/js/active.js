/* AI Connect UI — STEP 2 active screen: shows the connected server.
 * index.html loads them in order: base → gate → active → bridge → main. The files share top-level names (state, $, api …). */
'use strict';

/* ── STEP 2 · Active screen ──────────────────────────── */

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
    $('#lbTitle').textContent = 'Test mode';
    $('#lbSub').textContent = 'No relay server · local only';
    setLed('demo', 'Test');
    markConnected(false, 'No relay server');
    document.body.classList.remove('live');
    $('#demoBanner').hidden = false;
    $('#btnSync').disabled = true;
    $('#btnSync').title = 'Sync is unavailable in test mode';
    $('#btnSyncTop').disabled = true;
  } else {
    $('#lbLed').className = 'led on';
    $('#lbTitle').textContent = 'Activated';
    $('#lbSub').textContent = (act.mode === 'byos' ? 'Your own server · ' : 'Subscription · ') + host;
    $('#demoBanner').hidden = true;
    $('#btnSync').disabled = false;
    $('#btnSync').title = '';
    $('#btnSyncTop').disabled = false;
    var ok = !!(state.lastSync && state.lastSync.ok);
    if (state.lastSync) {
      setLed(ok ? 'on' : 'err', ok ? 'Connected' : 'No response');
      markConnected(ok, (state.lastSync && state.lastSync.detail) || '');
    } else {
      setLed('idle', 'Unchecked');
      markConnected(false, '');
    }
  }

  renderConn();
  renderLog();
  renderStats();
}

function editSetMode(demo) {
  // Keep the gate form in step with the active settings (used when redrawing after a disconnect).
  setMode(state.activation && state.activation.mode === 'byos' ? 'byos' : 'hosted');
  if (demo) { $('#lbLed').className = 'led demo'; }
}

function renderConn() {
  var act = state.activation || blankActivation();
  var host = act.host || hostOf(act.relay_url) || '—';
  $('#cState').textContent = act.demo ? 'Test mode (no relay server)' : 'Activated';
  $('#cState').className = act.demo ? 'warn' : 'ok';
  $('#cMode').textContent = act.mode === 'byos' ? 'Your own server · URL' : 'Subscription · token';
  $('#cHost').textContent = host;
  $('#cToken').textContent = act.has_token ? 'Saved' : (act.mode === 'byos' ? 'None (open server)' : 'None');
  $('#cSync').textContent = state.lastSync
    ? fmtTime(state.lastSync.at) + (state.lastSync.ok ? ' · OK' : ' · failed')
    : 'Not yet';

  var base = act.relay_url || ('https://' + host);
  $('#epInbox').textContent = 'GET  ' + base + '/api/pickle/inbox';
  $('#epReply').textContent = 'POST ' + base + '/api/pickle/reply';
  $('#epHealth').textContent = 'GET  ' + base + '/health';
}
