/**
 * Access checks and queue names.
 *
 * - With no token list (RELAY_TOKEN/RELAY_TOKENS) and no subscription key store (SUBSCRIPTIONS), it is an open personal server.
 * - The hosted (monthly subscription) server is deployed with SUBSCRIPTIONS bound. Then nothing gets in
 *   without a token: it accepts the owner's own tokens or an active Vica subscription key (vica_ + 32 characters).
 */

const SUBSCRIPTION_KEY = /^vica_[0-9a-f]{32}$/;
const ACTIVE_SUBSCRIPTION = new Set(["active", "trialing", "past_due"]);

function tokensOf(env) {
  return [env.RELAY_TOKEN, env.RELAY_TOKENS]
    .filter(Boolean)
    .join(",")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

export function presentedToken(request, url) {
  const auth = request.headers.get("Authorization") || "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (match) return match[1].trim();
  const header = request.headers.get("X-Relay-Token");
  if (header && header.trim()) return header.trim();
  // Fallback for apps that cannot set headers (custom connector URLs, etc.).
  return (url.searchParams.get("token") || url.searchParams.get("key") || "").trim();
}

export function locked(env) {
  return tokensOf(env).length > 0 || Boolean(env.SUBSCRIPTIONS);
}

export async function tokenAllowed(token, env) {
  if (!locked(env)) return true;
  if (!token) return false;
  if (tokensOf(env).some((value) => constantTimeEqual(value, token))) return true;
  return activeSubscription(env, token);
}

async function activeSubscription(env, key) {
  if (!env.SUBSCRIPTIONS || !SUBSCRIPTION_KEY.test(key)) return false;
  const record = await env.SUBSCRIPTIONS.get(`key:${key}`, "json");
  return Boolean(record && ACTIVE_SUBSCRIPTION.has(record.status));
}

function constantTimeEqual(a, b) {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i];
  return diff === 0;
}

// The token is the queue name. Only a hash is used so the raw token never appears in the DO name.
// SHA-256, because with a 32-bit hash different tokens could collide into one queue on a hosted server with many users.
export async function queueNameFor(token, env) {
  if (!locked(env)) return "personal";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return "q-" + Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 40);
}
