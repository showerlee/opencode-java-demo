# Runbook — `java-demo-mcp` (OpenCode V2 ⇄ Spring Boot REST API)

This runbook documents, step by step, how the local Spring Boot demo API is
exposed to **OpenCode V2** through a local **MCP (Model Context Protocol)
server** named **`java-demo-mcp`**.

After completing it, you can ask OpenCode (in natural language) to read and
write products, and OpenCode will call the Spring Boot API through MCP tools.

---

## 1. Overview

```
┌────────────────────┐    MCP over stdio     ┌──────────────────────────┐    HTTP/JSON     ┌───────────────────────────┐
│  OpenCode V2       │  (JSON-RPC 2.0)       │  mcp-server/server.mjs   │  fetch()         │  Spring Boot demo API     │
│  (agent / TUI)     │ ◀───────────────────▶ │  java-demo-mcp           │ ───────────────▶ │  http://localhost:8080/api │
└────────────────────┘                       └──────────────────────────┘                  └───────────────────────────┘
```

- **Transport:** MCP **stdio** (newline-delimited JSON-RPC 2.0).
- **Upstream:** the already-running Spring Boot service on `http://localhost:8080/api`.
- **Server name:** `java-demo-mcp`.
- **Dependencies:** none beyond Node.js (uses the built-in global `fetch`).

### Files created by this setup

| Path | Purpose |
| --- | --- |
| `mcp-server/server.mjs` | The local MCP server. Declares 8 tools and proxies them to the REST API. |
| `opencode.json` | Project OpenCode V2 config; registers the server under `mcp.servers`. |
| `MCP-RUNBOOK.md` | This document. |

---

## 2. Prerequisites

| Tool | Version used | Check |
| --- | --- | --- |
| Node.js | `v26.5.0` (any recent LTS works) | `node --version` |
| Spring Boot API | Java 21+ / Maven 3.9+ | `java --version` · `mvn --version` |
| OpenCode V2 | supports `opencode debug v2` | `opencode --version` |

> The MCP server uses Node's built-in `fetch`, so **no `npm install` is required**.

---

## 3. Step 1 — Run and verify the Spring Boot API

The API is a standard Spring Boot app (context path `/api`, port `8080`).

```bash
# From the project root
mvn spring-boot:run
# ...or run the packaged jar
# java -jar target/demo-1.0.0.jar
```

Verify the API is up before wiring MCP to it:

```bash
curl http://localhost:8080/api/.well-known/health
# {"apiVersion":"1.0.0","datetime":"...","status":"OK","hostInstanceId":"..."}

curl http://localhost:8080/api/products
# [{"id":1,"name":"Laptop",...}]
```

> If these fail, fix the API first. The MCP server only proxies HTTP; it does
> not host the API.

---

## 4. Step 2 — The MCP server (`mcp-server/server.mjs`)

The server is a small, dependency-free Node ESM script. It:

1. Reads newline-delimited JSON-RPC messages from **stdin**.
2. Answers `initialize`, `tools/list`, and `tools/call`.
3. For each tool call, performs an HTTP `fetch` against
   `JAVA_DEMO_API_BASE` (default `http://localhost:8080/api`).
4. Writes JSON-RPC responses to **stdout**.
5. Logs only to **stderr** (never pollute the protocol stream).

### Exposed tools

| MCP tool | Upstream HTTP call | Required arguments |
| --- | --- | --- |
| `health_check` | `GET /.well-known/health` | — |
| `say_hello` | `GET /hello` | — |
| `greet` | `GET /greet` | — |
| `list_products` | `GET /products` | — |
| `get_product` | `GET /products/{id}` | `id` |
| `create_product` | `POST /products` | `name`, `price` (`description` optional) |
| `update_product` | `GET` then `PUT /products/{id}` | `id` + at least one of `name`/`description`/`price` |
| `delete_product` | `DELETE /products/{id}` | `id` |

`update_product` first reads the current product, merges the supplied fields,
then `PUT`s the full object, so partial updates are safe.

### Test the server standalone (no OpenCode)

```bash
cd /Users/tianbaobao/Desktop/opencode/repo/opencode-java-demo

node --input-type=module <<'EOF'
import { spawn } from 'node:child_process';
const child = spawn(process.execPath, ['mcp-server/server.mjs'], { stdio: ['pipe','pipe','inherit'] });
let buf = '';
child.stdout.on('data', d => {
  buf += d; let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (line) console.log(JSON.stringify(JSON.parse(line), null, 2));
  }
});
const send = o => child.stdin.write(JSON.stringify(o) + '\n');
send({ jsonrpc:'2.0', id:1, method:'initialize', params:{ protocolVersion:'2025-06-18', capabilities:{}, clientInfo:{ name:'harness', version:'1.0' } } });
send({ jsonrpc:'2.0', method:'notifications/initialized' });
send({ jsonrpc:'2.0', id:2, method:'tools/list' });
send({ jsonrpc:'2.0', id:3, method:'tools/call', params:{ name:'list_products', arguments:{} } });
setTimeout(() => { child.kill(); process.exit(0); }, 2000);
EOF
```

Expected: an `initialize` result, a `tools/list` result with 8 tools, and a
`tools/call` result whose `text` contains the JSON product list.

---

## 5. Step 3 — Configure OpenCode V2

OpenCode V2 registers MCP servers under **`mcp.servers`** (V1's flat
`mcp.<name>` shape is legacy — do **not** use it for new servers).

The project config `opencode.json` created by this setup:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "java-demo-mcp": {
        "type": "local",
        "command": ["node", "mcp-server/server.mjs"],
        "cwd": ".",
        "protocol": "legacy",
        "environment": {
          "JAVA_DEMO_API_BASE": "http://localhost:8080/api"
        }
      }
    }
  }
}
```

Field notes:

- **`type: "local"`** — OpenCode spawns the command and talks MCP over stdio.
- **`command`** — executable + args. `node` must be on `PATH`.
- **`cwd: "."`** — resolves to the workspace (project) directory.
- **`protocol: "legacy"`** — our server implements the stable `initialize`
  handshake; this skips the `server/discover` probe that only newer servers
  support, avoiding a startup-time wait.
- **`environment`** — overrides the upstream API base URL without editing code.

### Optional: make it global (all projects)

Add the same server object under `mcp.servers` in
`~/.config/opencode/opencode.json`, or use the CLI:

```bash
opencode mcp add java-demo-mcp --global -- \
  node /Users/tianbaobao/Desktop/opencode/repo/opencode-java-demo/mcp-server/server.mjs
```

> Use an absolute path when registering globally, because a global server has
> no project `cwd`.

---

## 6. Step 4 — Reload and verify the connection

OpenCode watches config files and reloads MCP servers live — **no restart
needed**. After saving `opencode.json`, verify:

### Option A — OpenCode log (authoritative)

```bash
grep "mcp connected" ~/.local/share/opencode/log/opencode.log | tail -1
```

Expected:

```text
... message="mcp connected" server=java-demo-mcp tools=8 ...
```

### Option B — Inside OpenCode

Run `/mcps` in the TUI. You should see:

```text
✓ java-demo-mcp  connected
```

### Option C — CLI

```bash
opencode mcp list
```

> If `opencode mcp list` errors with
> `Database is not empty and has no session table`, that is a pre-existing
> local DB/CLI version mismatch, not an MCP problem. Use Option A or `/mcps`.

---

## 7. Step 5 — Use the API through OpenCode

### Natural language (recommended)

Once connected, just ask. Examples:

```text
List every product exposed by the java-demo-mcp server.

Create a product named "Tablet" with description "Latest tablet" and price 499.99.

Update product 1 and set its price to 899.99.

Delete product 3.
```

### Explicit tool calls (Code Mode)

Under Code Mode, tools are grouped by the normalized server name. Because the
server name contains hyphens, use bracket notation:

```js
// list products
await tools["java-demo-mcp"].list_products({});

// health check
await tools["java-demo-mcp"].health_check({});

// create a product
await tools["java-demo-mcp"].create_product({
  name: "Tablet",
  description: "Latest tablet",
  price: 499.99,
});

// partial update (merges with current values)
await tools["java-demo-mcp"].update_product({ id: 1, price: 899.99 });

// delete
await tools["java-demo-mcp"].delete_product({ id: 3 });
```

Each call returns a formatted string such as:

```text
GET /products -> 200

[
  { "id": 1, "name": "Laptop", "description": "High-performance laptop", "price": 999.99 },
  ...
]
```

> Prefer **Code Mode** (the default). If you instead want the raw tool names on
> the provider's native tool list, set `"codemode": false` on the server entry.

---

## 8. Configuration reference

| Setting | Default | Where |
| --- | --- | --- |
| Upstream API base | `http://localhost:8080/api` | `environment.JAVA_DEMO_API_BASE` |
| Transport | stdio | `type: "local"` |
| Protocol | `legacy` | `protocol` |
| Working directory | workspace | `cwd` |
| Timeout | OpenCode defaults | `timeout` (optional) |
| Tool exposure | Code Mode | `codemode` (optional) |

Common V2 MCP fields: `type`, `command`, `cwd`, `environment`, `disabled`,
`codemode`, `timeout`, `protocol`, `pool`.

---

## 9. Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `mcp connected ... tools=0` or server absent | `node` not on `PATH` or wrong `cwd` | Use absolute paths; confirm `node mcp-server/server.mjs` runs manually. |
| Tool calls return `Error: fetch failed` | Spring API not running / wrong port | `curl http://localhost:8080/api/.well-known/health`; check `JAVA_DEMO_API_BASE`. |
| Connection takes ~30s then works | `server/discover` probe timing out | Keep `"protocol": "legacy"`. |
| `opencode mcp list` → *Database is not empty and has no session table* | Pre-existing local DB/CLI mismatch | Verify via log line `mcp connected` or `/mcps`. |
| Tools exist but 404 | Wrong context path | API base must end with `/api`. |
| `create_product` 400 | Missing `name`/`price` | Provide both; `description` is optional. |
| Config not picked up | Wrong filename | Project config must be `opencode.json` (or `opencode.jsonc`) at project root. |

Debug the raw server quickly:

```bash
echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | node mcp-server/server.mjs
```

---

## 10. Teardown / disable

- **Disable without deleting:** add `"disabled": true` to the `java-demo-mcp` entry.
- **Remove:** delete the `java-demo-mcp` block from `opencode.json`.
- **Stop the API:** `Ctrl+C` in the `mvn spring-boot:run` terminal.
- The MCP server is spawned on demand and exits with OpenCode; nothing runs in
  the background.

---

## 11. Security notes

- The MCP server binds **no network port**; it only talks stdio to OpenCode.
- It forwards to the API as an unauthenticated local client. Keep the API
  bound to `localhost`; do not expose it publicly without auth.
- Never log secrets to **stdout** — that would corrupt the JSON-RPC stream.
  This server logs to **stderr** only.
- For remote/authenticated APIs, put credentials in `environment` using
  `{env:NAME}` references instead of hard-coding them in `opencode.json`.

---

## 12. TL;DR

```bash
# 1. API is running
curl http://localhost:8080/api/.well-known/health

# 2. MCP server exists
node mcp-server/server.mjs   # (spawned by OpenCode; not run by hand)

# 3. Project config exists
cat opencode.json            # mcp.servers.java-demo-mcp

# 4. Confirm OpenCode connected it
grep "mcp connected" ~/.local/share/opencode/log/opencode.log | tail -1
# => mcp connected server=java-demo-mcp tools=8

# 5. Ask OpenCode
#    "List every product from java-demo-mcp"
```
