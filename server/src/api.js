/**
 * Pickle-side endpoints (inbox, reply) and external-AI endpoints (ask, status, list).
 */

import { readJson, sendJson, str } from "./shared.js";
import { MAX_TEXT, QUEUE_FULL, addMessage, publicMessage, saveQueue, withQueue } from "./store.js";

export async function handleInbox(res, settings, queue, url) {
  const includeAnswered = ["1", "all", "answered", "true"].includes(
    (url.searchParams.get("all") || url.searchParams.get("include") || "").toLowerCase(),
  );
  const data = await withQueue(settings, queue, async (state) => {
    const list = state.messages
      .filter((m) => (includeAnswered ? true : m.status === "pending"))
      .sort((a, b) => String(a.at).localeCompare(String(b.at)));
    return { messages: list.map(publicMessage) };
  });
  return sendJson(res, {
    ok: true,
    count: data.messages.length,
    messages: data.messages, // [{ id, from, title, text, at, status }]
    at: new Date().toISOString(),
  });
}

export async function handleReply(res, req, settings, queue) {
  const body = await readJson(req);
  const id = str(body.id || body.message_id);
  const text = str(body.text || body.reply || body.answer);
  if (!id) return sendJson(res, { ok: false, error: "missing_id", detail: "id is required." }, 400);
  if (!text) return sendJson(res, { ok: false, error: "missing_text", detail: "text (or reply) is required." }, 400);

  const result = await withQueue(settings, queue, async (state) => {
    const index = state.messages.findIndex((m) => m.id === id);
    if (index === -1) return { code: 404 };
    const message = state.messages[index];
    message.reply = text.slice(0, MAX_TEXT);
    message.reply_at = str(body.at) || new Date().toISOString();
    message.status = "answered";
    await saveQueue(settings.dataDir, queue, state);
    return { code: 200, message: publicMessage(message) };
  });

  if (result.code === 404) {
    return sendJson(res, { ok: false, error: "message_not_found", detail: `No message with id ${id}.` }, 404);
  }
  return sendJson(res, { ok: true, id, status: "answered", message: result.message });
}

export async function handleAsk(res, req, settings, queue, origin) {
  const body = await readJson(req);
  const text = str(body.text || body.prompt || body.message || body.body || body.content);
  if (!text) {
    return sendJson(res, { ok: false, error: "missing_text", detail: "text (or prompt/message) is required." }, 400);
  }
  const title = str(body.title || body.subject).slice(0, 120);
  const from = str(body.from || body.source).slice(0, 40) || "app";

  const message = await addMessage(settings, queue, { from, title, text });
  if (!message) return sendJson(res, { ok: false, error: "queue_full", detail: QUEUE_FULL }, 429);

  return sendJson(
    res,
    {
      ok: true,
      id: message.id,
      status: message.status,
      message,
      poll: {
        method: "GET",
        url: `${origin}/api/status?id=${encodeURIComponent(message.id)}`,
      },
      hint: "Pickle replies asynchronously. Check status in a few minutes.",
    },
    202,
  );
}

export async function handleStatus(res, settings, queue, id, origin) {
  if (!id) {
    const data = await withQueue(settings, queue, async (state) => {
      const pending = state.messages.filter((m) => m.status === "pending").length;
      return { pending, answered: state.messages.length - pending, total: state.messages.length };
    });
    return sendJson(res, { ok: true, ...data, at: new Date().toISOString() });
  }

  const message = await withQueue(settings, queue, async (state) => {
    const found = state.messages.find((m) => m.id === id);
    return found ? publicMessage(found) : null;
  });
  if (!message) {
    return sendJson(res, { ok: false, error: "message_not_found", id, detail: `No message with id ${id}.` }, 404);
  }

  return sendJson(res, {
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

export async function handleMessages(res, settings, queue, url) {
  const status = (url.searchParams.get("status") || "all").toLowerCase();
  const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "20", 10) || 20, 1), 100);
  const messages = await withQueue(settings, queue, async (state) => {
    const list = state.messages
      .filter((m) => status === "all" || m.status === status)
      .slice()
      .sort((a, b) => String(b.at).localeCompare(String(a.at)))
      .slice(0, limit);
    return list.map(publicMessage);
  });
  return sendJson(res, { ok: true, count: messages.length, messages });
}
