/* 피클 커넥트 화면 — 공통 바탕 — 저장 키, 화면 상태, 작은 도우미, 백엔드 호출.
 * index.html 이 base → gate → active → bridge → main 순서로 불러온다. 파일끼리 맨 윗단 이름(state, $, api …)을 함께 쓴다. */
'use strict';

var $ = function (sel, root) { return (root || document).querySelector(sel); };
var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

// 항목별 개별 키. 로드할 때는 읽기만 하고, 탭·입력 같은 동작에서만 쓴다.
var KEYS = { url: 'relay_url', token: 'auth_token', mode: 'relay_mode', activation: 'activation' };

var boot = window.initialData || {};
var HOSTED_RELAY = boot.hosted_relay || 'https://vica.torylabs.dev';
// 토큰 발급(월 구독) 페이지. 기본은 비활성이고, 백엔드가 페이지가 열렸다고 답하면 켠다.
var TOKEN_ISSUE_URL = String(boot.token_issue_url || 'https://vica.torylabs.dev/subscribe').trim();
var TOKEN_ISSUE_ENABLED = boot.token_issue_enabled === true;

function hostOf(url) {
  return String(url || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
}

function getKey(key) {
  try { return localStorage.getItem(key) || ''; } catch (e) { return ''; }
}
function setKey(key, value) {
  try { if (localStorage.getItem(key) !== value) { localStorage.setItem(key, value); } } catch (e) { /* 무시 */ }
}
function removeKey(key) {
  try { localStorage.removeItem(key); } catch (e) { /* 무시 */ }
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

// 첫 화면은 저장된 활성화 표시로 먼저 그린다(백엔드 답이 오기 전 깜빡임 방지).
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

/* ── 작은 도우미 ─────────────────────────────────────── */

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
      detail: '백엔드에 닿지 못했습니다' + (err && err.message ? ' (' + err.message + ')' : '')
    };
  });
}
