/**
 * 출입 확인과 큐 이름.
 *
 * - 토큰 목록(RELAY_TOKEN·RELAY_TOKENS)도 구독 키 저장소(SUBSCRIPTIONS)도 없으면 열린 개인 서버다.
 * - 호스팅(월 구독) 서버는 SUBSCRIPTIONS 를 붙여 배포한다. 그러면 토큰 없이는 못 들어오고,
 *   주인이 따로 건 토큰이나 사용 중인 비카 구독 키(vica_ + 32자리)를 받는다.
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
  // 헤더를 못 넣는 앱(커스텀 커넥터 URL 등)을 위한 대비책.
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

// 토큰이 곧 큐의 이름. 토큰 원문을 DO 이름에 남기지 않으려고 해시만 쓴다.
// 32비트 해시는 사용자가 많은 호스팅 서버에서 서로 다른 토큰이 같은 큐로 섞일 수 있어 SHA-256 을 쓴다.
export async function queueNameFor(token, env) {
  if (!locked(env)) return "personal";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return "q-" + Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 40);
}
