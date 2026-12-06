/* AI Connect UI — disconnect, copy, tabs, startup.
 * index.html loads them in order: base → gate → active → bridge → main. The files share top-level names (state, $, api …). */
'use strict';

/* ── Disconnect / reset ──────────────────────────────── */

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
      // If the backend could not clear the settings, leave the screen as is. Looking disconnected would confuse the next open.
      toast((res && res.detail) || 'Could not disconnect');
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
    toast('Disconnected');
  });
}

/* ── Copy ────────────────────────────────────────────── */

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
        btn.textContent = 'Copied';
        setTimeout(function () { btn.textContent = 'Copy'; }, 1500);
      } else {
        toast('Text selected — long-press to copy');
      }
    });
  });
}

/* ── Tabs ────────────────────────────────────────────── */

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
  try { sessionStorage.setItem('vc_tab', name); } catch (e) { /* ignore */ }
  window.scrollTo({ top: 0, behavior: 'auto' });
}

/* ── Startup ─────────────────────────────────────────── */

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
      // Clear the input on mode change so different kinds of keys do not get mixed up.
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
    this.textContent = hidden ? 'Hide' : 'Show';
    this.setAttribute('aria-label', hidden ? 'Hide token' : 'Show token');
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
    btn.textContent = 'Checking';
    api('POST', 'api/ping', connPayload()).then(function (res) {
      btn.disabled = false;
      btn.textContent = 'Check connection';
      renderChecks($('#checksConn'), res && res.checks, !!(res && res.reachable), (res && res.detail) || '');
      var ok = !!(res && res.reachable);
      setLed(ok ? 'on' : 'err', ok ? 'Connected' : 'No response');
      markConnected(ok, (res && res.detail) || '');
      toast((res && res.detail) || (ok ? 'Responding' : 'No response'));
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
