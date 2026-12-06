/**
 * Fake Cloudflare environment for tests.
 * Runs PickleQueue instances on in-memory storage instead of a real Durable Object.
 */
import { PickleQueue } from "../src/index.js";

// Like real DO storage, put/delete take several keys at once (up to 128) and list filters by prefix.
function memoryStorage() {
  const map = new Map();
  return {
    map,
    async get(key) {
      return map.has(key) ? structuredClone(map.get(key)) : undefined;
    },
    async put(key, value) {
      const entries = typeof key === "object" ? Object.entries(key) : [[key, value]];
      if (entries.length > 128) throw new Error("put: cannot pass more than 128 keys at once");
      for (const [k, v] of entries) map.set(k, structuredClone(v));
    },
    async delete(key) {
      const keys = Array.isArray(key) ? key : [key];
      if (keys.length > 128) throw new Error("delete: cannot pass more than 128 keys at once");
      let count = 0;
      for (const k of keys) count += map.delete(k) ? 1 : 0;
      return Array.isArray(key) ? count : count > 0;
    },
    async list({ prefix = "" } = {}) {
      return new Map([...map].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b)));
    },
  };
}

// Mock subscription key store (KV). records: { "vica_...": "active" }
function memoryKv(records) {
  return {
    async get(key, type) {
      const name = key.replace(/^key:/, "");
      if (!(name in records)) return null;
      const record = { key: name, status: records[name] };
      return type === "json" ? record : JSON.stringify(record);
    },
  };
}

export function makeEnv({ tokens = [], subscriptions = null } = {}) {
  const instances = new Map();
  const storages = new Map();

  const namespace = {
    idFromName(name) {
      return name;
    },
    get(id) {
      if (!instances.has(id)) {
        const storage = memoryStorage();
        storages.set(id, storage);
        const instance = new PickleQueue({ storage }, {});
        instances.set(id, instance);
      }
      const instance = instances.get(id);
      return {
        fetch(input, init) {
          const request =
            input instanceof Request ? input : new Request(typeof input === "string" ? input : input.url, init);
          return instance.fetch(request);
        },
      };
    },
  };

  const env = { QUEUES: namespace, RELAY_NAME: "ai-connect-relay" };
  if (tokens.length) env.RELAY_TOKENS = tokens.join(",");
  if (subscriptions) env.SUBSCRIPTIONS = memoryKv(subscriptions);
  // Lets tests inspect queue storage directly or seed the old format (kept non-enumerable).
  Object.defineProperty(env, "storageOf", {
    value(name) {
      namespace.get(name);
      return storages.get(name);
    },
  });
  return env;
}

export async function call(worker, env, path, { method = "GET", body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  const request = new Request("https://relay.test" + path, init);
  const response = await worker.fetch(request, env);
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: response.status, headers: response.headers, data, text };
}
