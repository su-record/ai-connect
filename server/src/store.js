/**
 * 파일 저장소 — 큐 하나가 JSON 파일 하나, 큐별 직렬화 + 임시 파일 → rename.
 */

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export const MAX_MESSAGES = 300;
// 답하지 않은 요청은 지우지 않으므로 따로 상한을 둔다. 넘으면 새 요청을 429 로 거절한다.
export const MAX_PENDING = 200;
export const MAX_TEXT = 8000;
export const QUEUE_FULL = `답을 기다리는 요청이 ${MAX_PENDING}건이라 더 받지 못합니다. 피클이 답한 뒤 다시 보내 주세요.`;

const locks = new Map();

function queueFile(dataDir, queueName) {
  const safe = queueName.replace(/[^a-zA-Z0-9._-]/g, "_");
  return path.join(dataDir, "queues", `${safe}.json`);
}

/** 같은 큐에 대한 요청을 순서대로 처리한다(read-modify-write 경쟁 방지). */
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
  // 마지막 대기자가 지나간 뒤에는 map 이 큐 이름만큼만 남게 정리한다.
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
    // 아래로 내려가 깨진 파일을 옆으로 치운다.
  }
  // 깨진 파일을 빈 큐로 덮어쓰면 남은 메시지를 되살릴 길이 없어진다. 다른 이름으로 옮겨 남겨 둔다.
  const aside = `${file}.broken-${Date.now()}`;
  await fs.rename(file, aside);
  console.warn(`[pickle-connect] 큐 파일을 읽지 못해 ${aside} 로 옮기고 빈 큐로 시작합니다.`);
  return { messages: [] };
}

export async function saveQueue(dataDir, queueName, data) {
  if (data.messages.length > MAX_MESSAGES) {
    // 오래 전에 답한 것부터 덜어낸다(들어온 순서로 지우면 방금 답한 옛 요청이 먼저 사라진다). pending 은 남긴다.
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
  // 디스크에 확정(sync)한 뒤 바꿔 끼워야 정전 뒤에도 빈 파일이 남지 않는다.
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

/** 새 요청을 큐에 넣는다. 답을 기다리는 요청이 상한에 닿았으면 null. */
export function addMessage(settings, queueName, { from, title, text }) {
  return withQueue(settings, queueName, async (state) => {
    if (state.messages.filter((m) => m.status === "pending").length >= MAX_PENDING) return null;
    const now = new Date().toISOString();
    const item = {
      id: "m_" + crypto.randomBytes(5).toString("hex"),
      from,
      title: title || "앱 요청",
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

// 피클이 보내는 시각은 "+09:00" 같은 오프셋이 붙을 수 있어 글자 비교 대신 시각으로 비교한다.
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
