/* --------------------------------------------------------------------------
 * OpenAPI 3.1 (ChatGPT Custom GPT Actions · Grok 커스텀 액션)
 * ------------------------------------------------------------------------ */

export function openapiSpec(origin, version) {
  const messageSchema = {
    type: "object",
    properties: {
      id: { type: "string" },
      status: { type: "string", enum: ["pending", "answered"] },
      title: { type: "string" },
      text: { type: "string" },
      from: { type: "string" },
      at: { type: "string" },
      reply: { type: ["string", "null"] },
      reply_at: { type: ["string", "null"] },
    },
    required: ["id", "status", "text"],
  };

  return {
    openapi: "3.1.0",
    info: {
      title: "Pickle Connect Relay",
      version,
      description:
        "사용자의 피클(개인 AI 비서)에게 비동기로 요청을 보내고 답장을 확인하는 중계 서버입니다. " +
        "ask_pickle 로 보내면 id 를 받고, status 로 답장을 폴링합니다. 피클의 답은 보통 몇 분 걸립니다.",
    },
    servers: [{ url: origin, description: "이 중계 서버" }],
    paths: {
      "/api/ask": {
        post: {
          operationId: "askPickle",
          summary: "피클에게 요청 보내기",
          description:
            "피클에게 비동기 요청을 넣고 메시지 id를 받습니다. 답장은 즉시 오지 않으며 보통 몇 분 걸립니다.",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    text: { type: "string", description: "피클에게 전달할 요청 내용" },
                    title: { type: "string", description: "짧은 제목(선택)" },
                  },
                  required: ["text"],
                },
              },
            },
          },
          responses: {
            "202": {
              description: "요청 접수",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      ok: { type: "boolean" },
                      id: { type: "string" },
                      status: { type: "string" },
                      message: messageSchema,
                      hint: { type: "string" },
                    },
                    required: ["ok", "id", "status"],
                  },
                },
              },
            },
            "400": { description: "text 가 없음" },
            "401": { description: "토큰 필요" },
          },
        },
      },
      "/api/status": {
        get: {
          operationId: "checkPickleReply",
          summary: "피클 답장 확인",
          description: "요청 id의 상태와 피클의 답장을 확인합니다. status가 answered 이면 reply에 답이 들어 있습니다.",
          parameters: [
            {
              name: "id",
              in: "query",
              required: true,
              description: "askPickle 이 돌려준 메시지 id",
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": {
              description: "메시지 상태",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      ok: { type: "boolean" },
                      id: { type: "string" },
                      status: { type: "string", enum: ["pending", "answered"] },
                      pending: { type: "boolean" },
                      reply: { type: ["string", "null"] },
                      title: { type: "string" },
                      text: { type: "string" },
                      at: { type: "string" },
                      answered_at: { type: ["string", "null"] },
                      message: messageSchema,
                    },
                    required: ["ok", "id", "status", "pending"],
                  },
                },
              },
            },
            "404": { description: "해당 id 없음" },
            "401": { description: "토큰 필요" },
          },
        },
      },
      "/api/messages": {
        get: {
          operationId: "listPickleMessages",
          summary: "피클 메시지 목록",
          description: "최근 요청과 답장을 최신 순으로 봅니다. status 로 pending/answered/all 을 고를 수 있습니다.",
          parameters: [
            {
              name: "status",
              in: "query",
              required: false,
              schema: { type: "string", enum: ["all", "pending", "answered"], default: "all" },
            },
            { name: "limit", in: "query", required: false, schema: { type: "integer", default: 20, minimum: 1, maximum: 100 } },
          ],
          responses: {
            "200": {
              description: "메시지 목록",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      ok: { type: "boolean" },
                      count: { type: "integer" },
                      messages: { type: "array", items: messageSchema },
                    },
                    required: ["ok", "count", "messages"],
                  },
                },
              },
            },
            "401": { description: "토큰 필요" },
          },
        },
      },
      "/health": {
        get: {
          operationId: "relayHealth",
          summary: "중계 서버 상태",
          description: "중계 서버가 살아 있는지 확인합니다.",
          responses: {
            "200": {
              description: "정상",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      ok: { type: "boolean" },
                      service: { type: "string" },
                      version: { type: "string" },
                      auth: { type: "string", enum: ["token", "open"] },
                    },
                    required: ["ok"],
                  },
                },
              },
            },
          },
        },
      },
    },
  };
}
