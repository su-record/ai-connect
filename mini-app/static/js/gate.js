/* AI Connect UI — status display and the STEP 1 activation screen (connection type, get-a-token button).
 * index.html loads them in order: base → gate → active → bridge → main. The files share top-level names (state, $, api …). */
'use strict';

/* ── Status display ──────────────────────────────────── */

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
  if (!act || !act.active) { return 'Inactive'; }
  if (act.demo) { return 'Test mode'; }
  return 'Activated';
}

/* ── STEP 1 · Gate ───────────────────────────────────── */

function setMode(mode) {
  state.mode = mode === 'byos' ? 'byos' : 'hosted';
  var byos = state.mode === 'byos';
  $$('.mode').forEach(function (m) {
    m.setAttribute('aria-checked', m.getAttribute('data-mode') === state.mode ? 'true' : 'false');
  });
  $('#fieldUrl').hidden = !byos;
  $('#byosAssist').hidden = !byos;
  $('#hostedAssist').hidden = byos;
  $('#btnActivate').textContent = byos ? 'Connect to your server' : 'Connect with a token';
  $('#tokenLabel').textContent = byos ? 'Auth token' : 'Auth token';
  $('#tokenOpt').hidden = !byos;
  $('#tokenHint').textContent = byos
    ? 'Only if your server requires a token. Otherwise leave it blank.'
    : 'The token issued at ' + hostOf(HOSTED_RELAY) + ' after you subscribe';
  $('#gToken').placeholder = byos ? 'Leave blank if none' : 'Your issued token';
}

// Get-a-token button: turns on automatically once the sign-up page is open; otherwise stays disabled.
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
    $('#issueMeta').textContent = 'Subscribe · ' + hostOf(TOKEN_ISSUE_URL);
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
    .catch(function () { /* If the check fails, stay disabled */ });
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
  setLed('idle', 'Inactive');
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
  // If no token is saved on this device, try filling in the backend's last settings once.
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
    .catch(function () { /* Leave the fields blank if there is nothing */ });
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
    // If connected without a token, drop the old one. Left in place, it would be sent to the new server on the next sync.
    if (sent && sent.auth_token) { setKey(KEYS.token, sent.auth_token); } else { removeKey(KEYS.token); }
  }
}

function busy(flag) {
  var btn = $('#btnActivate');
  btn.disabled = flag;
  btn.textContent = flag ? 'Checking connection…' : (state.mode === 'byos' ? 'Connect to your server' : 'Connect with a token');
}

function submitGate(ev) {
  if (ev) { ev.preventDefault(); }
  gateError('');
  $('#demoOffer').hidden = true;
  $('#checks').hidden = true;

  var payload = { mode: state.mode };
  if (state.mode === 'byos') {
    var url = ($('#gUrl').value || '').trim();
    if (!url) { gateError('Enter the relay server URL'); $('#gUrl').focus(); return; }
    payload.relay_url = url;
    var tk = ($('#gToken').value || '').trim();
    if (tk) { payload.auth_token = tk; }
  } else {
    var token = ($('#gToken').value || '').trim();
    if (!token) { gateError('Enter your issued token'); $('#gToken').focus(); return; }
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
      toast(res.demo ? 'Opened in test mode' : (res.detail || 'Activated'));
      if (!res.demo) { doSync({ silent: false }); }
      return;
    }
    renderChecks($('#checks'), res && res.checks, !!(res && res.reachable), (res && res.detail) || '');
    $('#demoOffer').hidden = false;
    $('#demoTitle').textContent = 'Could not connect';
    $('#demoDetail').textContent = ((res && res.detail) || 'Could not reach the relay server') +
      ' — to try the screens without a server, open in test mode.';
    try { $('#demoOffer').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) { /* ignore */ }
    toast((res && res.detail) || 'Could not reach the relay server');
  });
}

function openDemo() {
  var payload = state.pending || { mode: state.mode };
  payload.demo = true;
  api('POST', 'api/activate', payload).then(function (res) {
    if (res && res.activated) {
      rememberActivation(res.activation, payload);
      renderActive();
      toast('Opened in test mode');
    } else {
      toast((res && res.detail) || 'Could not open test mode');
    }
  });
}
