# Runbook — `java-demo-mcp` (local stdio)

Exposes the Spring Boot demo API to **OpenCode V2** through the local MCP server
**`java-demo-mcp`** over **stdio**. Once connected, you can read and write
products in natural language.

> **Moving MCP off this machine?** See the
> [remote runbook](./mcp-runbook-remote.md).

> **Seeing `Database is not empty and has no session table`?**
> That is a legacy-binary problem, not an MCP problem — see
> [§6 Recovery](#6-recovery-database-error).

---

## 1. Overview

```
┌────────────────────┐   MCP / stdio    ┌──────────────────────────┐   HTTP/JSON   ┌────────────────────────────┐
│  OpenCode V2       │  (JSON-RPC 2.0)  │  mcp-server/server.mjs   │   fetch()     │  Spring Boot demo API      │
│  (agent / TUI)     │ ◀──────────────▶ │  java-demo-mcp           │ ────────────▶ │  http://localhost:8080/api │
└────────────────────┘                  └──────────────────────────┘               └────────────────────────────┘
```

- **Transport:** MCP **stdio** (newline-delimited JSON-RPC 2.0).
- **Upstream:** the running Spring Boot service at `http://localhost:8080/api`.
- **Dependencies:** Node.js only (uses the built-in `fetch`; no `npm install`).

| File | Purpose |
| --- | --- |
| `mcp-server/server.mjs` | The MCP server: 8 tools, proxied to the REST API. |
| `mcp-server/http.mjs` | Remote-only Streamable HTTP wrapper; see the [remote runbook](./mcp-runbook-remote.md). |
| `opencode.json` | Project config; registers the local server and a disabled remote entry. |
| `docs/mcp-runbook-local.md` | This document. |
| `docs/mcp-runbook-remote.md` | Remote deployment. |

---

## 2. Current environment

| Item | Value | Check |
| --- | --- | --- |
| Node.js | `v26.5.0` | `node --version` |
| Java | `openjdk 26.0.1` | `java --version` |
| Maven | `3.9.16` | `mvn --version` |
| OpenCode V2 | `v2.4.5` | `opencode --version` |
| Legacy OpenCode V1 | `1.19.6` | `~/.opencode/bin/opencode --version` |
| Effective database | `~/.local/share/opencode/opencode.db` | `opencode debug paths` |

Notes for this machine:

- **`opencode` is already V2.** `~/.local/bin/opencode` is a symlink to
  `~/.local/bin/opencode-v2`, and `~/.local/bin` precedes `~/.opencode/bin` on
  `PATH`. If `opencode --version` ever prints `1.19.x`, see
  [§6](#6-recovery-database-error).
- **`OPENCODE_DB` is unset**, so V2 uses its default database,
  `~/.local/share/opencode/opencode.db`. The `opencode-v2.db` file is an
  alternate database, used only if you explicitly set `OPENCODE_DB` to it.
  Confirm with `opencode debug paths | grep '^db'`.
- **`OPENCODE_CONFIG` points at another project** (`…/opencode-demo/opencode.json`),
  but the project config is still discovered from the current directory.
- No `npm install` is required.

---

## 3. Setup

### 3.1 Start and verify the API

```bash
mvn spring-boot:run
# or: java -jar target/demo-1.0.0.jar

curl -s http://localhost:8080/api/.well-known/health
# {"apiVersion":"1.0.0","datetime":"…","status":"OK","hostInstanceId":"…"}
curl -s http://localhost:8080/api/products
# [{"id":1,"name":"Laptop",…}]
```

If these fail, fix the API first — the MCP server only proxies HTTP.

### 3.2 The MCP server

`mcp-server/server.mjs` reads JSON-RPC from **stdin**, answers `initialize`,
`tools/list`, and `tools/call`, calls `JAVA_DEMO_API_BASE` (default
`http://localhost:8080/api`), writes responses to **stdout**, and logs only to
**stderr**.

| Tool | Upstream call | Arguments |
| --- | --- | --- |
| `health_check` | `GET /.well-known/health` | — |
| `say_hello` | `GET /hello` | — |
| `greet` | `GET /greet` | — |
| `list_products` | `GET /products` | — |
| `get_product` | `GET /products/{id}` | `id` |
| `create_product` | `POST /products` | `name`, `price` (`description` optional) |
| `update_product` | `GET` then `PUT /products/{id}` | `id` + one of `name`/`description`/`price` |
| `delete_product` | `DELETE /products/{id}` | `id` |

`update_product` reads the current product, merges the supplied fields, then
`PUT`s the full object, so partial updates are safe.

Quick standalone check (no OpenCode):

```bash
echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' \
  | node mcp-server/server.mjs
# → JSON listing the 8 tools
```

### 3.3 Register the local server in OpenCode V2

V2 uses **`mcp.servers`** (the V1 flat shape `mcp.<name>` is legacy). The
actual `opencode.json` also has an unrelated `provider.plus7` block; the local
MCP part is:

```jsonc
{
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

- `type: "local"` — spawn the command and speak MCP over stdio.
- `cwd: "."` — resolve to the workspace/project directory.
- `protocol: "legacy"` — use the stable `initialize` handshake and skip the
  `server/discover` probe (avoids a ~30 s startup wait).
- `environment` — override the upstream base URL without editing code.

The file also ships a **disabled** `java-demo-mcp-remote` entry; see the
[remote runbook](./mcp-runbook-remote.md) before enabling it.

To register globally instead:

```bash
opencode mcp add java-demo-mcp --global \
  --env JAVA_DEMO_API_BASE=http://localhost:8080/api \
  -- node "$PWD/mcp-server/server.mjs"
```

Use an absolute path for global registration (there is no project `cwd`).

---

## 4. Verify the connection

Run from the **project root** so `opencode.json` is discovered:

```bash
opencode --version     # must print: opencode v2.4.5
opencode mcp list      # must print: ✓ java-demo-mcp  connected
```

Also check the log and the TUI:

```bash
grep "mcp connected" ~/.local/share/opencode/log/opencode.log | tail -1
# … message="mcp connected" server=java-demo-mcp tools=8 …
```

In the TUI, `/mcps` shows `✓ java-demo-mcp  connected`.

> From `$HOME` the CLI prints `No MCP servers configured` — that is config
> discovery, not a failure.

---

## 5. Use the API through OpenCode

**Natural language** (recommended):

```text
List every product exposed by the java-demo-mcp server.
Create a product named "Tablet" with description "Latest tablet" and price 499.99.
Update product 1 and set its price to 899.99.
Delete product 3.
```

**Code Mode** (the default). Tools are grouped by server name; hyphens require
bracket notation:

```js
await tools["java-demo-mcp"].list_products({});
await tools["java-demo-mcp"].health_check({});
await tools["java-demo-mcp"].create_product({
  name: "Tablet",
  description: "Latest tablet",
  price: 499.99,
});
await tools["java-demo-mcp"].update_product({ id: 1, price: 899.99 });
await tools["java-demo-mcp"].delete_product({ id: 3 });
```

Each call returns a formatted string such as:

```text
GET /products -> 200

[
  { "id": 1, "name": "Laptop", "description": "High-performance laptop", "price": 899.99 },
  ...
]
```

> To expose raw tool names on the provider's native tool list instead, set
> `"codemode": false` on the server entry.

---

## 6. Recovery: database error

### Symptom

```text
$ opencode mcp list
Error: Unexpected error

Database is not empty and has no session table
```

The running V2 server may still be healthy (`mcp connected server=java-demo-mcp
tools=8`); only the CLI is crashing.

### Cause

This machine has two OpenCode installs:

| Role | Binary | Version | Notes |
| --- | --- | --- | --- |
| **V2 (current)** | `~/.local/bin/opencode-v2` | `v2.4.5` | Understands `mcp.servers`. |
| V1 (legacy) | `~/.opencode/bin/opencode` | `1.19.6` | Expects a `session` table and the old flat `mcp.<name>` config. |
| V1 (alternate) | `~/.opencode/bin/opencode-v1` | `1.19.3` | Same legacy behavior. |

The error occurs when plain `opencode` resolves to a **V1 binary** while the
active database is in a **V2 schema** (for example, an `opencode-v2.db` with
`session_v2` but no `session`). V1 aborts because it cannot find `session`; and
even with a compatible DB it does not understand `mcp.servers`.

> **This machine is already fixed:** `opencode` is V2, `opencode mcp list`
> works, and `OPENCODE_DB` is unset (effective DB: `opencode.db`). Use this
> section only if the error reappears.

### Diagnose

```bash
which -a opencode                 # ~/.local/bin (V2) then ~/.opencode/bin (V1)
opencode --version                # should be: opencode v2.4.5
echo "OPENCODE_DB=$OPENCODE_DB"   # may be empty
opencode debug paths | grep '^db' # effective database path
```

### Fix

`~/.local/bin` is before `~/.opencode/bin` on `PATH`, so point `opencode` at V2:

```bash
ln -sfn "$HOME/.local/bin/opencode-v2" "$HOME/.local/bin/opencode"
hash -r

command -v opencode   # -> /Users/…/.local/bin/opencode
opencode --version    # -> opencode v2.4.5
```

Or skip the symlink and call V2 directly: `opencode-v2 mcp list`.

### Verify

```bash
cd /Users/tianbaobao/Desktop/opencode/repo/opencode-java-demo
opencode mcp list                 # ✓ java-demo-mcp  connected
```

### Roll back the symlink

```bash
rm "$HOME/.local/bin/opencode" && hash -r
# V1 returns; V2 stays at ~/.local/bin/opencode-v2
```

### Rules

- Run MCP commands from the **project directory**; from `$HOME` the CLI
  correctly reports `No MCP servers configured`.
- Use the **V2 binary** for V2 `mcp.servers`; V1 cannot read that shape.
- `OPENCODE_DB` is optional. Leave it unset for the default `opencode.db`, or
  set it explicitly to use another database.
- Never delete a database to “fix” this — it is a binary/schema mismatch, not
  corruption.

---

## 7. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `Database is not empty and has no session table` | V1 binary active, or V1 pointed at a V2-schema DB | Use V2; see [§6](#6-recovery-database-error). |
| `No MCP servers configured` | Ran outside the project dir, or a stale `OPENCODE_CONFIG` | `cd` to the project root; retry with `env -u OPENCODE_CONFIG opencode mcp list`. |
| Server absent / `tools=0` | `node` not on `PATH`, or wrong `cwd` | Use absolute paths; run `node mcp-server/server.mjs` manually. |
| `Error: fetch failed` | API not running / wrong port | `curl -s http://localhost:8080/api/.well-known/health`; check `JAVA_DEMO_API_BASE`. |
| ~30 s delay, then works | `server/discover` probe timing out | Keep `"protocol": "legacy"`. |
| Tools exist but return 404 | Wrong context path | API base must end with `/api`. |
| `create_product` returns 400 | Missing `name` / `price` | Provide both; `description` is optional. |
| Config not picked up | Wrong filename or directory | Use `opencode.json` (or `opencode.jsonc`) at the project root. |

Inspect the raw server:

```bash
echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' \
  | node mcp-server/server.mjs
```

> For remote failures (`ECONNREFUSED`, `401`, TLS), see the
> [remote troubleshooting](./mcp-runbook-remote.md#8-troubleshooting).

---

## 8. Teardown and security

- **Disable:** add `"disabled": true` to `java-demo-mcp`.
- **Remove:** delete the `java-demo-mcp` block from `opencode.json`.
- **Stop the API:** `Ctrl+C` in the `mvn spring-boot:run` terminal.
- **Undo the V2 symlink:** `rm ~/.local/bin/opencode && hash -r`.
- The local transport binds **no port**; it only talks stdio and forwards to the
  API as an unauthenticated local client. Keep the API on `localhost`.
- Never log secrets to **stdout** (it would corrupt JSON-RPC); this server logs
  to **stderr** only. For credentials, use `{env:NAME}` references instead of
  hard-coding them.

---

## 9. TL;DR

```bash
# 1. API up
curl -s http://localhost:8080/api/.well-known/health

# 2. Config present (mcp.servers.java-demo-mcp)
cat opencode.json

# 3. V2 binary
opencode --version            # => opencode v2.4.5
# if 1.19.x:
ln -sfn ~/.local/bin/opencode-v2 ~/.local/bin/opencode && hash -r

# 4. Connected (from the project root)
opencode mcp list             # => ✓ java-demo-mcp  connected

# 5. Ask OpenCode
#    "List every product from java-demo-mcp"
```
