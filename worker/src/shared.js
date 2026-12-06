/**
 * Values and small helpers shared by the endpoints — building responses, reading bodies, calling the queue (Durable Object).
 */

import { MAX_PENDING } from "./queue.js";

export const VERSION = "1.2.0";

export const SERVICE = "ai-connect-relay";

export const QUEUE_FULL = `${MAX_PENDING} requests are already pending, so no new ones can be accepted. Try again after Pickle replies.`;

export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, Accept, X-Relay-Token, Mcp-Session-Id, MCP-Protocol-Version",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

export async function queueRpc(env, queueName, op, payload) {
  const id = env.QUEUES.idFromName(queueName);
  const stub = env.QUEUES.get(id);
  const response = await stub.fetch("https://pickle-queue/rpc", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ op, payload: payload || {} }),
  });
  const data = await response.json();
  return { status: response.status, data };
}

export async function readJson(request) {
  try {
    const data = await request.json();
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

export function str(value) {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

export function trim(text, max) {
  const value = str(text).replace(/\s+/g, " ");
  return value.length > max ? value.slice(0, max - 1) + "…" : value;
}

export function randomHex(bytes) {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return Array.from(buffer, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...CORS_HEADERS,
      ...headers,
    },
  });
}
