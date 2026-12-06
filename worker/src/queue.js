/**
 * Durable Object — one queue per token.
 *
 * Each message gets its own storage key ("m:<id>"). Older versions kept every message under a single "state" key,
 * but one key cannot exceed 8MB, so once long requests and replies piled up the queue could no longer be saved.
 * If the old key is still there, it is migrated once on first open.
 */

const MAX_MESSAGES = 300;
export const MAX_PENDING = 200;
export const MAX_TEXT = 8000;
const PREFIX = "m:";
const BATCH = 128; // max keys per put/delete call

export class PickleQueue {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.migrated = false;
  }

  async migrate() {
    if (this.migrated) return;
    const legacy = await this.state.storage.get("state");
    if (legacy && Array.isArray(legacy.messages)) {
      const entries = legacy.messages.filter((m) => m && m.id).map((m) => [PREFIX + m.id, m]);
      for (let i = 0; i < entries.length; i += BATCH) {
        await this.state.storage.put(Object.fromEntries(entries.slice(i, i + BATCH)));
      }
      await this.state.storage.delete("state");
    }
    this.migrated = true;
  }

  async all() {
    return Array.from((await this.state.storage.list({ prefix: PREFIX })).values());
  }

  async one(id) {
    return id ? (await this.state.storage.get(PREFIX + id)) || null : null;
  }

  // When answered messages pile up, delete the ones answered longest ago first. Unanswered requests are never deleted.
  async trim(messages) {
    const extra = messages.length - MAX_MESSAGES;
    if (extra <= 0) return;
    const keys = messages
      .filter((m) => m.status !== "pending")
      .sort((a, b) => timeOf(a.reply_at || a.at) - timeOf(b.reply_at || b.at))
      .slice(0, extra)
      .map((m) => PREFIX + m.id);
    for (let i = 0; i < keys.length; i += BATCH) await this.state.storage.delete(keys.slice(i, i + BATCH));
  }

  async fetch(request) {
    let body;
    try {
      body = await request.json();
    } catch {
      return respond({ ok: false, error: "bad_request" }, 400);
    }
    const op = str(body.op);
    const payload = body.payload && typeof body.payload === "object" ? body.payload : {};
    await this.migrate();

    if (op === "inbox") {
      const list = (await this.all())
        .filter((m) => (payload.includeAnswered ? true : m.status === "pending"))
        .sort((a, b) => String(a.at).localeCompare(String(b.at)));
      return respond({ ok: true, messages: list.map(publicMessage) });
    }

    if (op === "ask") {
      const messages = await this.all();
      if (messages.filter((m) => m.status === "pending").length >= MAX_PENDING) {
        return respond({ ok: false, error: "queue_full" }, 429);
      }
      const taken = new Set(messages.map((m) => m.id));
      let id;
      do id = "m_" + randomHex(5);
      while (taken.has(id));
      const now = new Date().toISOString();
      const message = {
        id,
        from: str(payload.from) || "app",
        title: str(payload.title) || "App request",
        text: str(payload.text).slice(0, MAX_TEXT),
        status: "pending",
        reply: null,
        reply_at: null,
        at: now,
        created_at: now,
      };
      await this.state.storage.put(PREFIX + id, message);
      await this.trim([...messages, message]);
      return respond({ ok: true, message: publicMessage(message) });
    }

    if (op === "reply") {
      const message = await this.one(str(payload.id));
      if (!message) return respond({ ok: false, error: "message_not_found" }, 404);
      message.reply = str(payload.text).slice(0, MAX_TEXT);
      message.reply_at = str(payload.at) || new Date().toISOString();
      message.status = "answered";
      await this.state.storage.put(PREFIX + message.id, message);
      return respond({ ok: true, message: publicMessage(message) });
    }

    if (op === "status") {
      const message = await this.one(str(payload.id));
      if (!message) return respond({ ok: false, error: "message_not_found" }, 404);
      return respond({ ok: true, message: publicMessage(message) });
    }

    if (op === "messages") {
      const status = str(payload.status) || "all";
      const limit = Math.min(Math.max(parseInt(payload.limit, 10) || 20, 1), 100);
      const list = (await this.all())
        .filter((m) => status === "all" || m.status === status)
        .sort((a, b) => String(b.at).localeCompare(String(a.at)))
        .slice(0, limit);
      return respond({ ok: true, messages: list.map(publicMessage) });
    }

    if (op === "stats") {
      const messages = await this.all();
      const pending = messages.filter((m) => m.status === "pending").length;
      return respond({ ok: true, pending, answered: messages.length - pending, total: messages.length });
    }

    return respond({ ok: false, error: "unknown_op" }, 400);
  }
}

function publicMessage(message) {
  return {
    id: message.id,
    from: message.from || "app",
    title: message.title || "",
    text: message.text,
    status: message.status,
    at: message.at,
    reply: message.reply || null,
    reply_at: message.reply_at || null,
  };
}

function respond(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

function str(value) {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

// Pickle may send timestamps with offsets like "+09:00", so compare them as times, not strings.
function timeOf(value) {
  return Date.parse(value || "") || 0;
}

function randomHex(bytes) {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return Array.from(buffer, (b) => b.toString(16).padStart(2, "0")).join("");
}
