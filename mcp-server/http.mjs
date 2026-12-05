#!/usr/bin/env node
/**
 * java-demo-mcp — Streamable HTTP transport.
 *
 * Wraps the existing stdio MCP server (`server.mjs`) and exposes it as an
 * MCP Streamable HTTP endpoint so a *remote* OpenCode client can connect.
 *
 *   OpenCode (remote) ──HTTPS──▶ http.mjs ──stdio──▶ server.mjs ──HTTP──▶ Spring API
 *
 * Why a wrapper: `server.mjs` stays the single source of truth for tools and
 * upstream calls. This file only adapts the transport.
 *
 * Environment:
 *   MCP_HOST          bind address        (default 127.0.0.1)
 *   MCP_PORT          port                (default 3001)
 *   MCP_PATH          endpoint path       (default /mcp)
 *   MCP_AUTH_TOKEN    if set, require `Authorization: Bearer <token>`
 *                     (or `X-API-Key: <token>`)
 *   MCP_REQUEST_TIMEOUT_MS  per-request timeout (default 120000)
 *   JAVA_DEMO_API_BASE, etc. are passed through to server.mjs unchanged.
 *
 * Logs go to stderr so the HTTP response stream is never polluted.
 */

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_NAME = "java-demo-mcp";

const HOST = process.env.MCP_HOST || "127.0.0.1";
const PORT = Number(process.env.MCP_PORT || 3001);
const MCP_PATH = process.env.MCP_PATH || "/mcp";
const AUTH_TOKEN = process.env.MCP_AUTH_TOKEN || "";
const REQUEST_TIMEOUT_MS = Number(process.env.MCP_REQUEST_TIMEOUT_MS || 120000);
const SERVER_ENTRY = path.join(__dirname, "server.mjs");

// ---------------------------------------------------------------------------
// stdio child: one long-lived `server.mjs`, requests matched by rewritten id
// ---------------------------------------------------------------------------
const child = spawn(process.execPath, [SERVER_ENTRY], {
  stdio: ["pipe", "pipe", "inherit"],
  env: process.env,
});

const pending = new Map(); // internalId -> { resolve, reject, timer }
let nextId = 1;
let stdoutBuffer = "";

child.stdout.on("data", (chunk) => {
  stdoutBuffer += chunk;
  let index;
  while ((index = stdoutBuffer.indexOf("\n")) >= 0) {
    const line = stdoutBuffer.slice(0, index).trim();
    stdoutBuffer = stdoutBuffer.slice(index + 1);
    if (!line) continue;

    let message;
    try {
      message = JSON.parse(line);
    } catch {
      console.error(`[${SERVER_NAME}] non-JSON line from server.mjs: ${line}`);
      continue;
    }
    if (message.id === undefined || message.id === null) continue;

    const waiter = pending.get(message.id);
    if (waiter) {
      clearTimeout(waiter.timer);
      pending.delete(message.id);
      waiter.resolve(message);
    }
  }
});

child.on("exit", (code, signal) => {
  console.error(`[${SERVER_NAME}] server.mjs exited code=${code} signal=${signal}`);
  for (const [, waiter] of pending) {
    clearTimeout(waiter.timer);
    waiter.reject(new Error("MCP stdio server exited"));
  }
  pending.clear();
  process.exit(1);
});

/**
 * Forward one JSON-RPC message to server.mjs.
 * Notifications return null (nothing to send back).
 * Request ids are rewritten so concurrent clients cannot collide.
 */
function forward(message) {
  const isNotification = message.id === undefined || message.id === null;
  if (isNotification) {
    child.stdin.write(JSON.stringify(message) + "\n");
    return Promise.resolve(null);
  }

  const originalId = message.id;
  const internalId = nextId++;
  const outbound = { ...message, id: internalId };

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(internalId);
      reject(new Error(`MCP request timed out after ${REQUEST_TIMEOUT_MS}ms`));
    }, REQUEST_TIMEOUT_MS);

    pending.set(internalId, {
      timer,
      resolve: (response) => resolve({ ...response, id: originalId }),
      reject,
    });

    child.stdin.write(JSON.stringify(outbound) + "\n");
  });
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------
function sendJson(res, status, body, extraHeaders = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(data),
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(data);
}

function isAuthorized(req) {
  if (!AUTH_TOKEN) return true;
  if (req.headers["authorization"] === `Bearer ${AUTH_TOKEN}`) return true;
  if (req.headers["x-api-key"] === AUTH_TOKEN) return true;
  return false;
}

async function readBody(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 5_000_000) throw new Error("request body too large");
  }
  return raw;
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------
const server = createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  // Public liveness probe (no secrets, no auth).
  if (req.method === "GET" && url.pathname === "/health") {
    return sendJson(res, 200, {
      status: "ok",
      server: SERVER_NAME,
      transport: "streamable-http",
      endpoint: MCP_PATH,
    });
  }

  if (url.pathname !== MCP_PATH) {
    return sendJson(res, 404, { error: "not found", endpoint: MCP_PATH });
  }

  // MCP Streamable HTTP: optional server->client SSE stream. This server does
  // not initiate messages, so keep the stream open with heartbeats.
  if (req.method === "GET") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-store",
      Connection: "keep-alive",
    });
    res.write(": connected\n\n");
    const heartbeat = setInterval(() => res.write(": ping\n\n"), 15000);
    req.on("close", () => clearInterval(heartbeat));
    return;
  }

  if (req.method === "DELETE") {
    res.writeHead(204);
    return res.end();
  }

  if (req.method !== "POST") {
    res.writeHead(405, { Allow: "GET, POST, DELETE" });
    return res.end();
  }

  if (!isAuthorized(req)) {
    return sendJson(res, 401, { error: "unauthorized" });
  }

  let message;
  try {
    message = JSON.parse(await readBody(req));
  } catch (err) {
    return sendJson(res, 400, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: err.message || "Parse error" },
    });
  }

  try {
    if (Array.isArray(message)) {
      const results = await Promise.all(message.map(forward));
      const responses = results.filter(Boolean);
      if (responses.length === 0) {
        res.writeHead(202);
        return res.end();
      }
      return sendJson(res, 200, responses);
    }

    const response = await forward(message);
    if (!response) {
      res.writeHead(202);
      return res.end();
    }
    return sendJson(res, 200, response);
  } catch (err) {
    return sendJson(res, 500, {
      jsonrpc: "2.0",
      id: message?.id ?? null,
      error: { code: -32603, message: err.message || "Internal error" },
    });
  }
});

server.listen(PORT, HOST, () => {
  console.error(
    `[${SERVER_NAME}] streamable HTTP ready on http://${HOST}:${PORT}${MCP_PATH}` +
      `${AUTH_TOKEN ? " (bearer auth required)" : " (NO AUTH — bind to localhost or add MCP_AUTH_TOKEN)"}`
  );
});

function shutdown() {
  server.close(() => process.exit(0));
  try {
    child.kill("SIGTERM");
  } catch {
    /* ignore */
  }
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
