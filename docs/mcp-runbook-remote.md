# Runbook — `java-demo-mcp` (remote Streamable HTTP)

Moves the same **8-tool** MCP server off the local machine by exposing
`mcp-server/server.mjs` over **MCP Streamable HTTP** with
`mcp-server/http.mjs`. Tool names and arguments do not change, so existing
OpenCode calls keep working.

> Start with the [local runbook](./mcp-runbook-local.md) if the API or
> `server.mjs` is not set up yet.

---

## 1. Overview

```
OpenCode (anywhere) ──HTTPS──▶ http.mjs ──stdio──▶ server.mjs ──HTTP──▶ Spring API
```

- **Transport:** MCP **Streamable HTTP** (`POST /mcp`, optional SSE).
- **Auth:** bearer token (`Authorization: Bearer …`) or `X-API-Key`.
- **Upstream:** the same Spring API, which must be reachable **from the MCP
  host**.
- **Local behavior:** unchanged; `server.mjs` remains the single source of
  tools and API calls.

| File | Purpose |
| --- | --- |
| `mcp-server/http.mjs` | Streamable HTTP wrapper around `server.mjs`. |
| `mcp-server/server.mjs` | The unchanged stdio MCP server. |
| `opencode.json` | Contains the disabled `java-demo-mcp-remote` entry. |
| `docs/mcp-runbook-remote.md` | This document. |

---

## 2. Prerequisites

- The [local runbook](./mcp-runbook-local.md) is complete: the API responds and
  `server.mjs` lists 8 tools.
- Node.js `v26.5.0` (any recent LTS works).
- OpenCode V2 `v2.4.5`.
- A host that OpenCode can reach over the network.
- **The MCP host can reach the Spring API.** This is the most common migration
  mistake.

| Option | `JAVA_DEMO_API_BASE` |
| --- | --- |
| **Co-locate MCP with the API** (recommended) | `http://localhost:8080/api` |
| API on another host | `https://api.example.com/api` (reachable and authenticated) |
| Keep MCP local, expose via tunnel | Not a true migration; the laptop stays in the path |

---

## 3. Run the HTTP transport

```bash
# on the host that can reach the Spring API
export JAVA_DEMO_API_BASE=http://localhost:8080/api
export MCP_AUTH_TOKEN="$(openssl rand -hex 32)"
export MCP_HOST=127.0.0.1      # 0.0.0.0 only for direct LAN testing, never public
export MCP_PORT=3001

node mcp-server/http.mjs
```

| Endpoint | Purpose |
| --- | --- |
| `POST /mcp` | MCP Streamable HTTP (JSON-RPC) |
| `GET /mcp` | SSE stream (heartbeat; no unsolicited messages) |
| `DELETE /mcp` | End the session |
| `GET /health` | Liveness probe (unauthenticated) |

When `MCP_AUTH_TOKEN` is set, requests need `Authorization: Bearer <token>` (or
`X-API-Key: <token>`). Without it, the server warns and accepts anyone.

```bash
curl -s http://127.0.0.1:3001/health

curl -s -X POST http://127.0.0.1:3001/mcp \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $MCP_AUTH_TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

---

## 4. TLS and service

Terminate TLS at a reverse proxy; keep the Node process on loopback. Caddy:

```caddyfile
mcp.example.com {
  reverse_proxy 127.0.0.1:3001
}
```

Minimal systemd unit:

```ini
[Unit]
Description=java-demo-mcp (Streamable HTTP)
After=network.target

[Service]
WorkingDirectory=/opt/opencode-java-demo
Environment=JAVA_DEMO_API_BASE=http://localhost:8080/api
Environment=MCP_HOST=127.0.0.1
Environment=MCP_PORT=3001
# /etc/java-demo-mcp.env contains: MCP_AUTH_TOKEN=<token>
EnvironmentFile=/etc/java-demo-mcp.env
ExecStart=/usr/bin/node mcp-server/http.mjs
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

---

## 5. Configure OpenCode V2

`opencode.json` ships a **disabled** remote entry next to the local one:

```jsonc
{
  "mcp": {
    "servers": {
      "java-demo-mcp-remote": {
        "type": "remote",
        "url": "https://mcp.example.com/mcp",
        "protocol": "legacy",
        "oauth": false,
        "headers": {
          "Authorization": "Bearer {env:MCP_AUTH_TOKEN}"
        },
        "disabled": true
      }
    }
  }
}
```

To enable it:

1. Replace `url` with the real endpoint.
2. Remove `"disabled": true`.
3. Make `MCP_AUTH_TOKEN` available to OpenCode.

Or add it with the CLI:

```bash
opencode mcp add java-demo-mcp-remote \
  --url https://mcp.example.com/mcp \
  --header 'Authorization=Bearer {env:MCP_AUTH_TOKEN}'
```

- `type: "remote"` + an absolute `url` selects Streamable HTTP.
- `oauth: false` because authentication is a bearer header.
- `protocol: "legacy"` keeps the stable `initialize` handshake.
- Using the **same name** (`java-demo-mcp`) replaces the local entry. A
  different name keeps both, and tools are called as
  `tools["java-demo-mcp-remote"].…`.
- If `{env:MCP_AUTH_TOKEN}` resolves empty in the running service, export it
  before OpenCode starts (or use `{file:~/.config/opencode/mcp-token}`).

---

## 6. Verify

```bash
cd /Users/tianbaobao/Desktop/opencode/repo/opencode-java-demo
opencode mcp list
# ✓ java-demo-mcp         connected
# ✓ java-demo-mcp-remote  connected
```

Then `/mcps` in the TUI and ask: “List every product from
`java-demo-mcp-remote`.”

---

## 7. Same-host testing caveat

On this machine, OpenCode's shared service returned `ECONNREFUSED` for
`http://127.0.0.1:3001/mcp`, but connected successfully through the LAN IP
(`http://10.110.16.4:3001/mcp`). For a same-host test, bind
`MCP_HOST=0.0.0.0` and use the LAN IP (or a tunnel). Confirm the endpoint with
`curl` first, then `opencode mcp list`.

---

## 8. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `failed: ECONNREFUSED` | `http.mjs` not running, wrong URL/port, or loopback blocked | `curl <url>/health`; use the LAN IP or a tunnel; see [§7](#7-same-host-testing-caveat). |
| `401 unauthorized` | Token missing or mismatched | Check `MCP_AUTH_TOKEN` on the server and in OpenCode (or the `{file:…}` value). |
| TLS / certificate error | Wrong hostname or proxy cert | `curl -v https://<host>/mcp`; check the reverse-proxy config. |
| Server connects but `tools=0` | `http.mjs` child failed to start | Run `node mcp-server/server.mjs` manually; check the wrapper's stderr. |
| Tool calls return `fetch failed` | API not reachable from the MCP host | From that host: `curl -s http://localhost:8080/api/.well-known/health`. |
| ~30 s delay, then works | `server/discover` probe timing out | Keep `"protocol": "legacy"`. |
| Tools exist but return 404 | Wrong context path | `JAVA_DEMO_API_BASE` must end with `/api`. |
| Requests time out | Slow upstream | Raise `MCP_REQUEST_TIMEOUT_MS` (default `120000`). |

---

## 9. Security, teardown, and rollback

- **Always set `MCP_AUTH_TOKEN`** for a remote deployment; without it the server
  warns and accepts anyone.
- **Terminate TLS** at Caddy/Nginx; bind `MCP_HOST=127.0.0.1` behind the proxy.
  Use `0.0.0.0` only for direct LAN testing.
- **Keep the Spring API private**; expose only the MCP endpoint.
- **Do not inline secrets.** Store the token in an env file or
  `~/.config/opencode/mcp-token` and reference it as `{env:…}` / `{file:…}`.
- **Disable/remove:** toggle or delete `java-demo-mcp-remote` in
  `opencode.json`.
- **Stop the service:** `systemctl stop java-demo-mcp` (or kill the process).
- **Remove the proxy route** and rotate/revoke `MCP_AUTH_TOKEN`.
- The local `java-demo-mcp` entry is untouched and keeps working.

---

## 10. TL;DR

```bash
# 1. Run the HTTP transport on a host that can reach the API
export JAVA_DEMO_API_BASE=http://localhost:8080/api
export MCP_AUTH_TOKEN="$(openssl rand -hex 32)"
export MCP_HOST=0.0.0.0 MCP_PORT=3001
node mcp-server/http.mjs

# 2. Check it
curl -s http://<host>:3001/health

# 3. Enable java-demo-mcp-remote in opencode.json:
#    set the real url, remove "disabled": true, keep the bearer header

# 4. Verify from the project root
opencode mcp list             # => ✓ java-demo-mcp-remote  connected

# 5. Ask OpenCode
#    "List every product from java-demo-mcp-remote"
```
