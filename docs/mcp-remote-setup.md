# Setup record — `java-demo-mcp-remote` (macOS, same-host)

This document records the **actual remote setup** applied on this machine. It
complements the [remote runbook](./mcp-runbook-remote.md) with the concrete
values, commands, and verification results.

- **Outcome:** both the local `java-demo-mcp` and the new
  `java-demo-mcp-remote` are connected; the local server was not modified.
- **Date:** 2026-12-05
- **Host:** `xxxMacBook-Pro.local` (`10.110.16.4` or `127.0.0.1`)
- **Project:** `/Users/tianbaobao/Desktop/opencode/repo/opencode-java-demo`

---

## 1. Final state

| Component | Value | Status |
| --- | --- | --- |
| Local MCP | `java-demo-mcp` — stdio, `mcp-server/server.mjs` | ✓ connected |
| Remote MCP | `java-demo-mcp-remote` — Streamable HTTP | ✓ connected |
| Remote endpoint | `http://10.110.16.4:3001/mcp` | ✓ healthy |
| Auth | Bearer token from `~/.config/opencode/mcp-token` (mode `600`) | ✓ enforced |
| Upstream API | `http://localhost:8080/api` | ✓ `200 OK` |
| API product count | 4 | ✓ |
| HTTP process | `mcp-server/http.mjs` | ✓ running |

```text
$ opencode mcp list
✓ java-demo-mcp         connected
✓ java-demo-mcp-remote  connected
```

```
OpenCode V2 ──stdio──▶ server.mjs ──HTTP──▶ Spring API
          └──HTTP───▶ http.mjs ──stdio──▶ server.mjs ──HTTP──▶ Spring API
```

Both paths expose the **same 8 tools** and call the same API.

---

## 2. What was configured

### 2.1 Bearer token

```bash
mkdir -p ~/.config/opencode
printf '%s' "$(openssl rand -hex 32)" > ~/.config/opencode/mcp-token
chmod 600 ~/.config/opencode/mcp-token
```

The token is **not** stored in `opencode.json`; the config references the file:

```jsonc
"headers": {
  "Authorization": "Bearer {file:~/.config/opencode/mcp-token}"
}
```

### 2.2 HTTP transport

Started from the project root:

```bash
cd /Users/tianbaobao/Desktop/opencode/repo/opencode-java-demo

nohup env \
  JAVA_DEMO_API_BASE=http://localhost:8080/api \
  MCP_AUTH_TOKEN="$(cat ~/.config/opencode/mcp-token)" \
  MCP_HOST=0.0.0.0 \
  MCP_PORT=3001 \
  node mcp-server/http.mjs \
  </dev/null \
  > ~/.local/state/opencode/java-demo-mcp-http.log 2>&1 &

echo $! > ~/.local/state/opencode/java-demo-mcp-http.pid
```

| Item | Path |
| --- | --- |
| PID file | `~/.local/state/opencode/java-demo-mcp-http.pid` |
| Log | `~/.local/state/opencode/java-demo-mcp-http.log` |
| Token | `~/.config/opencode/mcp-token` |

`MCP_HOST=0.0.0.0` is used because this is a same-host LAN test; see
[§6](#6-notes-and-caveats). For a real deployment, bind `127.0.0.1` and put a
TLS reverse proxy in front (see the [remote runbook](./mcp-runbook-remote.md)).

### 2.3 OpenCode remote entry

`opencode.json` now contains both servers; the local one is unchanged:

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
      },
      "java-demo-mcp-remote": {
        "type": "remote",
        "url": "http://10.110.16.4:3001/mcp",
        "protocol": "legacy",
        "oauth": false,
        "headers": {
          "Authorization": "Bearer {file:~/.config/opencode/mcp-token}"
        }
      }
    }
  }
}
```

---

## 3. Verification

### 3.1 Transport

```bash
# liveness (no auth)
curl -s http://10.110.16.4:3001/health
# {"status":"ok","server":"java-demo-mcp","transport":"streamable-http","endpoint":"/mcp"}

# authenticated tools/list
TOKEN="$(cat ~/.config/opencode/mcp-token)"
curl -s -X POST http://10.110.16.4:3001/mcp \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
# → 8 tools

# unauthenticated request
curl -s -o /dev/null -w '%{http_code}\n' \
  -X POST http://10.110.16.4:3001/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
# 401
```

### 3.2 Through OpenCode (Code Mode)

Local and remote return identical data:

```text
local  : GET /products -> 200, 4 products
remote : GET /products -> 200, 4 products
identical: true
```

Full write round-trip through the remote transport:

```text
remote create -> POST /products -> 201 (id 7)
remote get    -> GET /products/7 -> 200
local sees it -> true
remote delete -> DELETE /products/7 -> 204
final count   -> 4
```

Call the remote tools with bracket notation:

```js
await tools["java-demo-mcp-remote"].list_products({});
await tools["java-demo-mcp-remote"].create_product({
  name: "Tablet",
  description: "Latest tablet",
  price: 499.99,
});
```

### 3.3 Through OpenCode prompts (prompt mode)

Prompt mode is the normal TUI prompt: you describe the outcome in plain
language and the agent chooses the `java-demo-mcp-remote` tools for you. You do
not write Code Mode JavaScript.

Start from the project root so both server entries are discovered, then open the
TUI:

```bash
cd /Users/tianbaobao/Desktop/opencode/repo/opencode-java-demo
opencode
```

Confirm the connection with `/mcps`:

```text
✓ java-demo-mcp         connected
✓ java-demo-mcp-remote  connected
```

Then paste one of the prompts below. **Name the server explicitly** so the agent
routes the call to the remote transport instead of the local one.

Read-only:

```text
Use java-demo-mcp-remote to call health_check, then list every product with its
id, name, and price.
```

```text
Using java-demo-mcp-remote, call say_hello and greet and show the exact
responses.
```

Write round-trip:

```text
Using java-demo-mcp-remote, create a product named "PromptCheck" with
description "prompt-mode test" and price 2.50. Then fetch it by id to confirm,
delete it, and report the id, the create/get/delete status codes, and the final
product count.
```

Cross-check local vs remote:

```text
List all products through java-demo-mcp and through java-demo-mcp-remote, then
tell me whether the two results are identical.
```

Expected tool output looks like:

```text
GET /products -> 200
[ { "id": 1, "name": "Laptop", ... }, ... ]
```

```text
POST /products -> 201   (id 7)
GET /products/7 -> 200
DELETE /products/7 -> 204
final count -> 4
```

How to confirm the prompt really used the remote transport:

- The prompt names `java-demo-mcp-remote`; if unsure, ask the agent
  *"Which server namespace did you call?"* It should answer
  `java-demo-mcp-remote` / `tools["java-demo-mcp-remote"]`.
- The TUI shows the tool call, including the server namespace.
- **Force remote-only:** temporarily add `"disabled": true` to `java-demo-mcp`
  in `opencode.json`, run `/reload`, and repeat the prompt. The remote server
  still answers; remove `"disabled": true` afterward.
- The HTTP process must be up:
  `curl -s http://10.110.16.4:3001/health`.

> **Tools not being called?** OpenCode uses Code Mode by default, so the agent
> reaches MCP tools through `execute`. If your model will not pick them, set
> `"codemode": false` on `java-demo-mcp-remote` to put its tools on the
> provider's native tool list. The prompts above do not change.

---

## 4. Operations

```bash
# status
opencode mcp list
curl -s http://10.110.16.4:3001/health

# logs
tail -f ~/.local/state/opencode/java-demo-mcp-http.log

# stop
kill "$(cat ~/.local/state/opencode/java-demo-mcp-http.pid)"

# start (same command as §2.2)
cd /Users/tianbaobao/Desktop/opencode/repo/opencode-java-demo
nohup env \
  JAVA_DEMO_API_BASE=http://localhost:8080/api \
  MCP_AUTH_TOKEN="$(cat ~/.config/opencode/mcp-token)" \
  MCP_HOST=0.0.0.0 MCP_PORT=3001 \
  node mcp-server/http.mjs \
  </dev/null \
  > ~/.local/state/opencode/java-demo-mcp-http.log 2>&1 &
echo $! > ~/.local/state/opencode/java-demo-mcp-http.pid
```

### Persist across reboots (optional, not applied)

`nohup` survives the shell but not a reboot. On macOS, use a LaunchAgent as the
equivalent of the runbook's systemd unit. Create
`~/Library/LaunchAgents/ai.opencode.java-demo-mcp.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>ai.opencode.java-demo-mcp</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/zsh</string>
    <string>-lc</string>
    <string>cd /Users/tianbaobao/Desktop/opencode/repo/opencode-java-demo &amp;&amp; export JAVA_DEMO_API_BASE=http://localhost:8080/api MCP_HOST=0.0.0.0 MCP_PORT=3001 &amp;&amp; export MCP_AUTH_TOKEN="$(cat "$HOME/.config/opencode/mcp-token")" &amp;&amp; exec /opt/homebrew/bin/node mcp-server/http.mjs</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/Users/tianbaobao/.local/state/opencode/java-demo-mcp-http.log</string>
  <key>StandardErrorPath</key>
  <string>/Users/tianbaobao/.local/state/opencode/java-demo-mcp-http.log</string>
</dict>
</plist>
```

```bash
# stop the nohup process first to free the port
kill "$(cat ~/.local/state/opencode/java-demo-mcp-http.pid)"

launchctl bootstrap gui/$(id -u) \
  ~/Library/LaunchAgents/ai.opencode.java-demo-mcp.plist

# unload
launchctl bootout gui/$(id -u)/ai.opencode.java-demo-mcp
```

---

## 5. Rollback

To return to local-only without touching the local server:

1. Disable the remote entry by adding `"disabled": true` (or delete the
   `java-demo-mcp-remote` block) in `opencode.json`.
2. Stop the HTTP process:
   `kill "$(cat ~/.local/state/opencode/java-demo-mcp-http.pid)"`.
3. Optionally remove the token: `rm ~/.config/opencode/mcp-token`.

`java-demo-mcp` continues to work unchanged.

---

## 6. Notes and caveats

- **Use the LAN IP for same-host testing.** OpenCode's shared service returned
  `ECONNREFUSED` for `http://127.0.0.1:3001/mcp`, but connected successfully via
  `http://10.110.16.4:3001/mcp`.
- **The LAN IP is DHCP-assigned.** If it changes, update `url` in
  `opencode.json`. A stable hostname or tunnel avoids this.
- **Bearer auth is required.** Requests without the token get `401`. Keep
  `~/.config/opencode/mcp-token` at mode `600`.
- **This deployment is HTTP on the LAN**, suitable for a local test. For a real
  remote deployment, terminate TLS at a reverse proxy and keep the Node process
  on `127.0.0.1`.
- **The API must be reachable from the MCP host.** Here `http.mjs` runs on the
  same machine as the API, so `http://localhost:8080/api` works.
- **Startup order:** the Spring API must be up before useful tool calls; the
  MCP process can start earlier.
