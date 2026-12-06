/* --------------------------------------------------------------------------
 * OpenAPI 3.1 (ChatGPT Custom GPT Actions · Grok custom actions)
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
      title: "AI Connect Relay",
      version,
      description:
        "A relay server for sending asynchronous requests to the user's Pickle (personal AI assistant) and checking replies. " +
        "Send with ask_pickle to get an id, then poll status for the reply. Pickle usually takes a few minutes to reply.",
    },
    servers: [{ url: origin, description: "This relay server" }],
    paths: {
      "/api/ask": {
        post: {
          operationId: "askPickle",
          summary: "Send a request to Pickle",
          description:
            "Queues an asynchronous request for Pickle and returns a message id. The reply does not come right away; it usually takes a few minutes.",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    text: { type: "string", description: "The request to pass to Pickle" },
                    title: { type: "string", description: "Short title (optional)" },
                  },
                  required: ["text"],
                },
              },
            },
          },
          responses: {
            "202": {
              description: "Request accepted",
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
            "400": { description: "Missing text" },
            "401": { description: "Token required" },
          },
        },
      },
      "/api/status": {
        get: {
          operationId: "checkPickleReply",
          summary: "Check Pickle's reply",
          description: "Checks the status of a request id and Pickle's reply. When status is answered, reply holds the answer.",
          parameters: [
            {
              name: "id",
              in: "query",
              required: true,
              description: "Message id returned by askPickle",
              schema: { type: "string" },
            },
          ],
          responses: {
            "200": {
              description: "Message status",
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
            "404": { description: "No such id" },
            "401": { description: "Token required" },
          },
        },
      },
      "/api/messages": {
        get: {
          operationId: "listPickleMessages",
          summary: "List Pickle messages",
          description: "Lists recent requests and replies, newest first. Use status to pick pending/answered/all.",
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
              description: "Message list",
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
            "401": { description: "Token required" },
          },
        },
      },
      "/health": {
        get: {
          operationId: "relayHealth",
          summary: "Relay server status",
          description: "Checks whether the relay server is up.",
          responses: {
            "200": {
              description: "OK",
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
