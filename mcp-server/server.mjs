#!/usr/bin/env node
/**
 * java-demo-mcp
 *
 * A dependency-free local MCP (Model Context Protocol) server that exposes the
 * Spring Boot demo REST API over the MCP stdio transport.
 *
 * It speaks newline-delimited JSON-RPC 2.0 on stdin/stdout and calls the
 * running Spring Boot service (default http://localhost:8080/api).
 *
 * Configure the upstream API base with the JAVA_DEMO_API_BASE env var.
 *
 * IMPORTANT: never write to stdout except MCP protocol messages. All logs go
 * to stderr so the JSON-RPC stream stays clean.
 */

import { createInterface } from "node:readline";

const SERVER_NAME = "java-demo-mcp";
const SERVER_VERSION = "1.0.0";
const API_BASE = (process.env.JAVA_DEMO_API_BASE || "http://localhost:8080/api").replace(/\/+$/, "");

// ---------------------------------------------------------------------------
// Tool catalog
// ---------------------------------------------------------------------------
const tools = [
  {
    name: "health_check",
    description: "Check that the Spring Boot demo API is up. Calls GET /api/.well-known/health.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "say_hello",
    description: "Return the plain-text greeting from GET /api/hello.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "greet",
    description: "Return the JSON greeting from GET /api/greet.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_products",
    description: "List every product. Calls GET /api/products.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_product",
    description: "Fetch one product by id. Calls GET /api/products/{id}.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer", description: "Product id" },
      },
      required: ["id"],
    },
  },
  {
    name: "create_product",
    description: "Create a product. Calls POST /api/products.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Product name" },
        description: { type: "string", description: "Product description" },
        price: { type: "number", description: "Product price" },
      },
      required: ["name", "price"],
    },
  },
  {
    name: "update_product",
    description:
      "Update a product. Omitted fields keep their current value. Calls PUT /api/products/{id}.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer", description: "Product id" },
        name: { type: "string", description: "New product name" },
        description: { type: "string", description: "New product description" },
        price: { type: "number", description: "New product price" },
      },
      required: ["id"],
    },
  },
  {
    name: "delete_product",
    description: "Delete a product by id. Calls DELETE /api/products/{id}.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer", description: "Product id" },
      },
      required: ["id"],
    },
  },
];

// ---------------------------------------------------------------------------
// Upstream HTTP helpers
// ---------------------------------------------------------------------------
async function callApi(method, path, body) {
  const url = `${API_BASE}${path}`;
  const headers = { Accept: "application/json, text/plain, */*" };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const response = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, statusText: response.statusText, ok: response.ok, body: text };
}

function formatResult(method, path, response) {
  const head = `${method} ${path} -> ${response.status}${
    response.statusText ? " " + response.statusText : ""
  }`;
  let body = response.body;
  if (body) {
    try {
      body = JSON.stringify(JSON.parse(body), null, 2);
    } catch {
      // keep non-JSON bodies as-is
    }
  }
  const text = body ? `${head}\n\n${body}` : `${head}\n\n(empty response body)`;
  return { content: [{ type: "text", text }], isError: !response.ok };
}

function errorResult(message) {
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

function requireId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 0) {
    throw new Error("`id` must be a non-negative integer");
  }
  return id;
}

// ---------------------------------------------------------------------------
// Tool dispatch
// ---------------------------------------------------------------------------
async function callTool(name, args) {
  switch (name) {
    case "health_check":
      return formatResult("GET", "/.well-known/health", await callApi("GET", "/.well-known/health"));

    case "say_hello":
      return formatResult("GET", "/hello", await callApi("GET", "/hello"));

    case "greet":
      return formatResult("GET", "/greet", await callApi("GET", "/greet"));

    case "list_products":
      return formatResult("GET", "/products", await callApi("GET", "/products"));

    case "get_product": {
      const id = requireId(args.id);
      const path = `/products/${id}`;
      return formatResult("GET", path, await callApi("GET", path));
    }

    case "create_product": {
      if (args.name === undefined || args.name === null || args.name === "") {
        return errorResult("`name` is required");
      }
      if (args.price === undefined || args.price === null) {
        return errorResult("`price` is required");
      }
      const body = { name: String(args.name), price: Number(args.price) };
      if (args.description !== undefined && args.description !== null) {
        body.description = String(args.description);
      }
      return formatResult("POST", "/products", await callApi("POST", "/products", body));
    }

    case "update_product": {
      const id = requireId(args.id);
      const path = `/products/${id}`;
      if (args.name === undefined && args.description === undefined && args.price === undefined) {
        return errorResult("provide at least one of `name`, `description`, or `price`");
      }
      const current = await callApi("GET", path);
      if (current.status === 404) {
        return errorResult(`product ${id} not found`);
      }
      if (!current.ok) {
        return formatResult("GET", path, current);
      }
      let existing = {};
      try {
        existing = JSON.parse(current.body);
      } catch {
        return errorResult(`could not parse product ${id} from upstream`);
      }
      const body = {
        name: args.name !== undefined ? String(args.name) : existing.name,
        description:
          args.description !== undefined ? String(args.description) : existing.description,
        price: args.price !== undefined ? Number(args.price) : existing.price,
      };
      return formatResult("PUT", path, await callApi("PUT", path, body));
    }

    case "delete_product": {
      const id = requireId(args.id);
      const path = `/products/${id}`;
      return formatResult("DELETE", path, await callApi("DELETE", path));
    }

    default:
      return errorResult(`unknown tool: ${name}`);
  }
}

// ---------------------------------------------------------------------------
// JSON-RPC plumbing
// ---------------------------------------------------------------------------
function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function reply(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function replyError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

async function handleMessage(message) {
  const { id, method, params } = message;
  const isNotification = id === undefined || id === null;

  try {
    switch (method) {
      case "initialize":
        reply(id, {
          // Echo the client's requested revision; this server implements the
          // stable MCP tool surface used by older ("legacy") clients.
          protocolVersion: params?.protocolVersion || "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
          instructions:
            `Tools for the local Spring Boot demo API at ${API_BASE}. ` +
            "Use list_products/get_product to read, create_product/update_product/delete_product to write.",
        });
        return;

      case "notifications/initialized":
      case "initialized":
        // Notification: no response.
        return;

      case "ping":
        reply(id, {});
        return;

      case "tools/list":
        reply(id, { tools });
        return;

      case "tools/call": {
        try {
          const result = await callTool(params?.name, params?.arguments || {});
          reply(id, result);
        } catch (err) {
          reply(id, errorResult(err?.message || String(err)));
        }
        return;
      }

      default:
        if (!isNotification) {
          replyError(id, -32601, `Method not found: ${method}`);
        }
        return;
    }
  } catch (err) {
    if (!isNotification) {
      replyError(id, -32603, err?.message || String(err));
    }
  }
}

// Process messages strictly in order so async tool calls cannot interleave.
let queue = Promise.resolve();
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    // Ignore malformed input rather than corrupting the stream.
    return;
  }
  queue = queue.then(() => handleMessage(message)).catch((err) => {
    console.error(`[${SERVER_NAME}] handler error:`, err);
  });
});

rl.on("close", () => {
  queue.finally(() => process.exit(0));
});

process.on("SIGTERM", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));

console.error(`[${SERVER_NAME}] v${SERVER_VERSION} ready; upstream API base: ${API_BASE}`);
