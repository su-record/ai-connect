import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";
import { saveRelayConfig } from "./relay-config.js";

const HOSTED_RELAY = "https://vica.torylabs.dev";
const REQUEST_TIMEOUT_MS = 10000;

function relayBase(input) {
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error("Enter a valid relay URL.");
  }
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((!local && url.protocol !== "https:") || url.username || url.password || url.search || url.hash) {
    throw new Error("Use a relay HTTPS URL without credentials, query parameters, or a fragment.");
  }
  const path = url.pathname.replace(/\/+$/, "").replace(/\/(?:mcp|health)$/, "");
  return url.origin + path;
}

async function readToken() {
  if (!process.stdin.isTTY) throw new Error("Run this command in a terminal to enter the relay token privately.");
  const sink = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const prompt = createInterface({ input: process.stdin, output: sink, terminal: true });
  const controller = new AbortController();
  prompt.once("SIGINT", () => controller.abort());
  prompt.once("close", () => controller.abort());
  process.stderr.write("Relay token (hidden): ");
  try {
    const token = (await prompt.question("", { signal: controller.signal })).trim();
    if (!token) throw new Error("A relay token is required.");
    return token;
  } finally {
    prompt.close();
    process.stderr.write("\n");
  }
}

async function checkRelay(url, token) {
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${url}/api/messages?limit=1`, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return response.status;
  }
  const payload = await response.json().catch(() => null);
  if (payload?.ok !== true || !Array.isArray(payload.messages)) {
    throw new Error("The server did not return an AI Connect message list.");
  }
  return response.status;
}

async function setup() {
  const usage = "Use --hosted or --url <relay-url>.";
  let values;
  try {
    ({ values } = parseArgs({ options: { hosted: { type: "boolean" }, url: { type: "string" } } }));
  } catch {
    throw new Error(usage);
  }
  const { hosted, url: input } = values;
  if (Boolean(hosted) === Boolean(input)) throw new Error(usage);
  const url = hosted ? HOSTED_RELAY : relayBase(input);
  let token = hosted ? await readToken() : "";
  let status = await checkRelay(url, token);
  if (status === 401 && !token) {
    token = await readToken();
    status = await checkRelay(url, token);
  }
  if (status < 200 || status >= 300) throw new Error(`The relay returned HTTP ${status}.`);
  saveRelayConfig({ url, token });
  console.log("AI Connect relay verified and saved. Open a new Codex chat to use it.");
}

setup().catch((error) => {
  console.error(error.name === "AbortError" ? "AI Connect setup canceled." : `AI Connect setup failed: ${error.message}`);
  process.exitCode = 1;
});
