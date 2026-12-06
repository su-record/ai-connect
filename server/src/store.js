/**
 * File store — one JSON file per queue, per-queue serialization + temp file → rename.
 */

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export const MAX_MESSAGES = 300;
// Unanswered requests are never deleted, so they get their own cap. Past it, new requests are rejected with 429.
export const MAX_PENDING = 200;
export const MAX_TEXT = 8000;
export const QUEUE_FULL = `${MAX_PENDING} requests are already pending, so no new ones can be accepted. Try again after Pickle replies.`;

const locks = new Map();

function queueFile(dataDir, queueName) {
  const safe = queueName.replace(/[^a-zA-Z0-9._-]/g, "_");
  return path.join(dataDir, "queues", `${safe}.json`);
}

/** Process requests for the same queue in order (prevents read-modify-write races). */
export function withQueue(settings, queueName, fn) {
  const previous = locks.get(queueName) || Promise.resolve();
  const run = previous.then(async () => {
    const data = await loadQueue(settings.dataDir, queueName);
    return fn(data);
  });
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  locks.set(queueName, tail);
  // Once the last waiter is done, drop the entry so the map doesn't grow with every queue name.
  tail.then(() => {
    if (locks.get(queueName) === tail) locks.delete(queueName);
  });
  return run;
}

async function loadQueue(dataDir, queueName) {
  const file = queueFile(dataDir, queueName);
  let raw;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return { messages: [] };
    throw err;
  }
  try {
    const saved = JSON.parse(raw);
    if (saved && Array.isArray(saved.messages)) return saved;
  } catch {
    // Fall through and move the broken file aside.
  }
  // Overwriting a broken file with an empty queue would make its messages unrecoverable. Keep it under another name.
  const aside = `${file}.broken-${Date.now()}`;
  await fs.rename(file, aside);
  console.warn(`[ai-connect] Could not read the queue file; moved it to ${aside} and starting with an empty queue.`);
  return { messages: [] };
}

export async function saveQueue(dataDir, queueName, data) {
  if (data.messages.length > MAX_MESSAGES) {
    // Trim the ones answered longest ago first (deleting in arrival order would drop an old request that was just answered). Keep pending ones.
    const drop = data.messages.length - MAX_MESSAGES;
    const dropIds = new Set(
      data.messages
        .filter((m) => m.status !== "pending")
        .sort((a, b) => timeOf(a.reply_at || a.at) - timeOf(b.reply_at || b.at))
        .slice(0, drop)
        .map((m) => m.id),
    );
    data.messages = data.messages.filter((m) => !dropIds.has(m.id));
  }
  const file = queueFile(dataDir, queueName);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  // Sync to disk before swapping so a power loss can't leave an empty file.
  const handle = await fs.open(tmp, "w");
  try {
    await handle.writeFile(JSON.stringify(data, null, 2), "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
}

/** Add a new request to the queue. Returns null once pending requests hit the cap. */
export function addMessage(settings, queueName, { from, title, text }) {
  return withQueue(settings, queueName, async (state) => {
    if (state.messages.filter((m) => m.status === "pending").length >= MAX_PENDING) return null;
    const now = new Date().toISOString();
    const item = {
      id: "m_" + crypto.randomBytes(5).toString("hex"),
      from,
      title: title || "App request",
      text: text.slice(0, MAX_TEXT),
      status: "pending",
      reply: null,
      reply_at: null,
      at: now,
      created_at: now,
    };
    state.messages.push(item);
    await saveQueue(settings.dataDir, queueName, state);
    return publicMessage(item);
  });
}

// Pickle may send timestamps with offsets like "+09:00", so compare them as times, not strings.
function timeOf(value) {
  return Date.parse(value || "") || 0;
}

export function publicMessage(message) {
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
