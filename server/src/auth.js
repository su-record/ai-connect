/**
 * Auth and queue names (same rules as the Worker).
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
  // Fallback for apps that cannot set headers (custom connector URLs, etc.).
  return (url.searchParams.get("token") || url.searchParams.get("key") || "").trim();
}

export function tokenAllowed(token, expected) {
  if (!expected.length) return true; // personal mode / open server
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
  // The token is the queue name. Only a hash is used so the raw token never appears in a file name.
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
