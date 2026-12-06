/**
 * 피클 쪽 문(인박스·답장)과 외부 AI 쪽 문(요청·상태·목록).
 */

import { MAX_TEXT } from "./queue.js";
import { QUEUE_FULL, json, queueRpc, readJson, str } from "./shared.js";

export async function handleInbox(env, queue, url) {
  const includeAnswered = ["1", "all", "answered", "true"].includes(
    (url.searchParams.get("all") || url.searchParams.get("include") || "").toLowerCase(),
  );
  const { data } = await queueRpc(env, queue, "inbox", { includeAnswered });
  return json({
    ok: true,
    count: data.messages.length,
    messages: data.messages, // [{ id, from, title, text, at, status }]
    at: new Date().toISOString(),
  });
}

export async function handleReply(request, env, queue) {
  const body = await readJson(request);
  const id = str(body.id || body.message_id);
  const text = str(body.text || body.reply || body.answer);
  if (!id) return json({ ok: false, error: "missing_id", detail: "id 가 필요합니다." }, 400);
  if (!text) return json({ ok: false, error: "missing_text", detail: "text(또는 reply) 가 필요합니다." }, 400);

  const { status: code, data } = await queueRpc(env, queue, "reply", {
    id,
    text: text.slice(0, MAX_TEXT),
    at: str(body.at) || new Date().toISOString(),
  });
  if (code === 404) {
    return json({ ok: false, error: "message_not_found", detail: `id ${id} 메시지가 없습니다.` }, 404);
  }
  return json({ ok: true, id, status: "answered", message: data.message });
}

export async function handleAsk(request, env, queue, url) {
  const body = await readJson(request);
  const text = str(body.text || body.prompt || body.message || body.body || body.content);
  if (!text) {
    return json(
      { ok: false, error: "missing_text", detail: "text(또는 prompt/message) 가 필요합니다." },
      400,
    );
  }
  const title = str(body.title || body.subject).slice(0, 120);
  const from = str(body.from || body.source).slice(0, 40) || "app";

  const { status: code, data } = await queueRpc(env, queue, "ask", { text: text.slice(0, MAX_TEXT), title, from });
  if (code === 429) return json({ ok: false, error: "queue_full", detail: QUEUE_FULL }, 429);
  const message = data.message;
  return json(
    {
      ok: true,
      id: message.id,
      status: message.status,
      message,
      poll: {
        method: "GET",
        url: `${url.origin}/api/status?id=${encodeURIComponent(message.id)}`,
      },
      hint: "피클은 비동기로 답합니다. 몇 분 뒤 status 로 확인하세요.",
    },
    202,
  );
}

export async function handleStatus(env, queue, id, origin) {
  if (!id) {
    const { data } = await queueRpc(env, queue, "stats", {});
    return json({ ok: true, ...data, at: new Date().toISOString() });
  }
  const { status, data } = await queueRpc(env, queue, "status", { id });
  if (status === 404) {
    return json({ ok: false, error: "message_not_found", id, detail: `id ${id} 메시지가 없습니다.` }, 404);
  }
  const message = data.message;
  return json({
    ok: true,
    id: message.id,
    status: message.status, // pending | answered
    pending: message.status === "pending",
    reply: message.reply || null,
    title: message.title,
    text: message.text,
    from: message.from,
    at: message.at,
    answered_at: message.reply_at || null,
    message,
    ...(message.status === "pending" ? { poll_url: `${origin}/api/status?id=${encodeURIComponent(id)}` } : {}),
  });
}

export async function handleMessages(env, queue, url) {
  const status = (url.searchParams.get("status") || "all").toLowerCase();
  const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "20", 10) || 20, 1), 100);
  const { data } = await queueRpc(env, queue, "messages", { status, limit });
  return json({ ok: true, count: data.messages.length, messages: data.messages });
}
