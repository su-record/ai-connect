/**
 * 테스트용 가짜 Cloudflare 환경.
 * 실제 Durable Object 없이 PickleQueue 인스턴스를 메모리 저장소에 붙여 씁니다.
 */
import { PickleQueue } from "../src/index.js";

// 실제 DO 저장소처럼 put·delete 는 여러 키를 한 번에 받고(최대 128), list 는 prefix 로 거른다.
function memoryStorage() {
  const map = new Map();
  return {
    map,
    async get(key) {
      return map.has(key) ? structuredClone(map.get(key)) : undefined;
    },
    async put(key, value) {
      const entries = typeof key === "object" ? Object.entries(key) : [[key, value]];
      if (entries.length > 128) throw new Error("put: 한 번에 128개를 넘길 수 없음");
      for (const [k, v] of entries) map.set(k, structuredClone(v));
    },
    async delete(key) {
      const keys = Array.isArray(key) ? key : [key];
      if (keys.length > 128) throw new Error("delete: 한 번에 128개를 넘길 수 없음");
      let count = 0;
      for (const k of keys) count += map.delete(k) ? 1 : 0;
      return Array.isArray(key) ? count : count > 0;
    },
    async list({ prefix = "" } = {}) {
      return new Map([...map].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b)));
    },
  };
}

// 구독 키 저장소(KV) 흉내. records: { "vica_...": "active" }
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

  const env = { QUEUES: namespace, RELAY_NAME: "pickle-connect-relay" };
  if (tokens.length) env.RELAY_TOKENS = tokens.join(",");
  if (subscriptions) env.SUBSCRIPTIONS = memoryKv(subscriptions);
  // 시험에서 큐 저장소를 직접 들여다보거나 예전 형식을 심을 때 쓴다(열거되지 않게 둔다).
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
