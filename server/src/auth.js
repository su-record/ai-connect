/**
 * 인증 · 큐 이름 (Worker 와 같은 규칙).
 */

import crypto from "node:crypto";

export function tokensOf(env) {
  return [env.RELAY_TOKEN, env.RELAY_TOKENS]
    .filter(Boolean)
    .join(",")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

export function presentedToken(req, url) {
  const auth = req.headers.authorization || "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (match) return match[1].trim();
  const header = req.headers["x-relay-token"];
  if (header && String(header).trim()) return String(header).trim();
  // 헤더를 못 넣는 앱(커스텀 커넥터 URL 등)을 위한 대비책.
  return (url.searchParams.get("token") || url.searchParams.get("key") || "").trim();
}

export function tokenAllowed(token, expected) {
  if (!expected.length) return true; // 개인 모드 · 열린 서버
  if (!token) return false;
  return expected.some((value) => constantTimeEqual(value, token));
}

export function constantTimeEqual(a, b) {
  const left = Buffer.from(String(a), "utf8");
  const right = Buffer.from(String(b), "utf8");
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export function queueNameFor(token, expected) {
  if (!expected.length) return "personal";
  // 토큰이 곧 큐의 이름. 토큰 원문을 파일 이름에 남기지 않으려고 해시만 쓴다.
  return "q-" + fnv1a("" + token).toString(16).padStart(8, "0") + "-" + token.length;
}

export function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}
