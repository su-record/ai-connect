/**
 * 테스트용 가짜 Cloudflare 환경.
 * 실제 Durable Object 없이 PickleQueue 인스턴스를 메모리 저장소에 붙여 씁니다.
 */
import { PickleQueue } from "../src/index.js";

function memoryStorage() {
  const map = new Map();
  return {
    map,
    async get(key) {
      return map.has(key) ? structuredClone(map.get(key)) : undefined;
    },
    async put(key, value) {
      map.set(key, structuredClone(value));
    },
    async delete(key) {
      return map.delete(key);
    },
    async list() {
      return new Map(map);
    },
  };
}

export function makeEnv({ tokens = [] } = {}) {
  const instances = new Map();

  const namespace = {
    idFromName(name) {
      return name;
    },
    get(id) {
      if (!instances.has(id)) {
        const storage = memoryStorage();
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
