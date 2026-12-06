/* AI Connect UI — shared base: storage keys, view state, small helpers, backend calls.
 * index.html loads them in order: base → gate → active → bridge → main. The files share top-level names (state, $, api …). */
'use strict';

var $ = function (sel, root) { return (root || document).querySelector(sel); };
var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

// One key per item. Only read on load; written only on actions such as taps and input.
var KEYS = { url: 'relay_url', token: 'auth_token', mode: 'relay_mode', activation: 'activation' };

var boot = window.initialData || {};
var HOSTED_RELAY = boot.hosted_relay || 'https://vica.torylabs.dev';
// Token sign-up (subscription) page. Off by default; turned on when the backend reports the page is open.
var TOKEN_ISSUE_URL = String(boot.token_issue_url || 'https://vica.torylabs.dev/subscribe').trim();
var TOKEN_ISSUE_ENABLED = boot.token_issue_enabled === true;

function hostOf(url) {
  return String(url || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
}

function getKey(key) {
  try { return localStorage.getItem(key) || ''; } catch (e) { return ''; }
}
function setKey(key, value) {
  try { if (localStorage.getItem(key) !== value) { localStorage.setItem(key, value); } } catch (e) { /* ignore */ }
}
function removeKey(key) {
  try { localStorage.removeItem(key); } catch (e) { /* ignore */ }
}

var DEFAULT_MODE = 'byos';

function blankActivation() {
  return { active: false, demo: false, mode: DEFAULT_MODE, relay_url: '', host: '', has_token: false };
}

var state = {
  messages: Array.isArray(boot.messages) ? boot.messages.slice() : [],
  activation: boot.activation || null,
  lastSync: boot.last_sync || null,
  mode: (boot.activation && boot.activation.active && boot.activation.mode) || getKey(KEYS.mode) || DEFAULT_MODE,
  pending: null
};

// Draw the first screen from the saved activation flag (avoids a flicker before the backend answers).
if (!state.activation) {
  var flag = getKey(KEYS.activation);
  if (flag === 'active' || flag === 'demo') {
    var u = getKey(KEYS.url);
    state.activation = {
      active: true, demo: flag === 'demo', mode: getKey(KEYS.mode) || DEFAULT_MODE,
      relay_url: u, host: hostOf(u), has_token: !!getKey(KEYS.token)
    };
  } else {
    state.activation = blankActivation();
  }
}

/* ── Small helpers ───────────────────────────────────── */

function el(tag, cls, text) {
  var node = document.createElement(tag);
  if (cls) { node.className = cls; }
  if (text !== undefined && text !== null) { node.textContent = String(text); }
  return node;
}

function pad2(n) { return (n < 10 ? '0' : '') + n; }

function fmtTime(value) {
  if (!value) { return '—'; }
  var d = new Date(value);
  if (isNaN(d.getTime())) { return String(value); }
  return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function timeValue(value) {
  var d = new Date(value);
  return isNaN(d.getTime()) ? 0 : d.getTime();
}

var toastTimer = null;
function toast(message) {
  var box = $('#toast');
  box.textContent = message;
  box.hidden = false;
  void box.offsetWidth;
  box.classList.add('show');
  if (toastTimer) { clearTimeout(toastTimer); }
  toastTimer = setTimeout(function () {
    box.classList.remove('show');
    setTimeout(function () { box.hidden = true; }, 220);
  }, 2600);
}

function api(method, path, body) {
  var opts = { method: method, headers: { 'Accept': 'application/json' } };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  return fetch(path, opts).then(function (res) {
    return res.text().then(function (raw) {
      var data = null;
      try { data = raw ? JSON.parse(raw) : {}; } catch (e) { data = null; }
      if (!data || typeof data !== 'object') { data = {}; }
      if (!res.ok && !data.detail) { data.detail = 'HTTP ' + res.status; }
      return data;
    });
  }).catch(function (err) {
    return {
      ok: false,
      detail: 'Could not reach the backend' + (err && err.message ? ' (' + err.message + ')' : '')
    };
  });
}
