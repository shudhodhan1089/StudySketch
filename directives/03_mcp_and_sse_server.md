# Directive 03: MCP & SSE Server

## Goal
Run a single Python process (`execution/mcp_server.py`) that exposes ultra-lean MCP tools, an MCP UI resource, room REST/SSE endpoints, and the static whiteboard UI over either `stdio` (local) or `http` (remote/web).

## Hard Constraints
- Expose **at most 2 MCP tools**: `sketch_diagram` and `update_sketch`.
- Every MCP tool docstring MUST be **strictly under 40 words** to keep per-turn context overhead minimal.
- Tool responses MUST stay concise (under 50 tokens) and return clickable Markdown links using `BOARD_URL`.

## MCP Tools & Resources
1. `sketch_diagram(nodes, edges=None, dir="LR", room_id=None) -> str`
   - Validates input via `schema_validator.validate_and_clean`.
   - With `room_id`: sets room in `RoomStore` and returns `[Open Live StudySketch]({BOARD_URL}/?room={room_id})`.
   - Without `room_id`: encodes `#d=` token and returns `[Open StudySketch]({BOARD_URL}/#d={token})`.
2. `update_sketch(room_id, add_nodes=None, add_edges=None, remove_ids=None) -> str`
   - Applies `SketchPatch` via `RoomStore.apply_patch`, broadcasts to SSE subscribers, and returns concise summary + room link.
3. Resource `ui://studysketch/board` (`mime_type="text/html"`):
   - Serves `web/index.html` with inlined `web/styles.css` and `web/app.js` so MCP-Apps-capable clients can render the whiteboard inline without external relative asset issues.

## Room Store & SSE Lifecycle (`execution/room_store.py`)
- `RoomStore(ttl_seconds=7200)` keeps room state and `set[asyncio.Queue]` subscribers in memory.
- `subscribe(room_id)` yields initial/updated `data: <json>\n\n` events and `: keepalive\n\n` every 20 seconds so proxies (Render/Cloudflare) keep idle SSE connections open.
- `cleanup_expired()` prunes rooms inactive longer than `ttl_seconds`.

## FastAPI HTTP App & Routing Order
1. `GET /health` -> `{"status": "ok", "rooms": <count>}`
2. `GET /api/rooms/{room_id}` -> room JSON (404 if missing)
3. `GET /api/rooms/{room_id}/stream` -> `StreamingResponse` (`text/event-stream`)
4. Mount FastMCP Streamable HTTP app at `/mcp` with lifespan management.
5. Mount `web/` static files at `/` LAST so API and `/mcp` routes take precedence.

## CLI Entrypoint
- `--transport`: `stdio` (default) or `http`
- `--host`: defaults to `HOST` env or `127.0.0.1`
- `--port`: defaults to `PORT` env or `8000`

## Edge Cases & Learnings
- `mcp>=2.0` (`mcp-2.3.0`) renamed `FastMCP` to `MCPServer` (`from mcp.server.mcpserver import MCPServer`).
- When mounting `mcp.streamable_http_app(streamable_http_path="/mcp", ...)` inside FastAPI, extend `app.router.routes` with `mcp_http_app.routes` (instead of `app.mount("/mcp", ...)`) to avoid 307 trailing-slash redirects on `POST /mcp`, and run `async with mcp.session_manager.run():` inside FastAPI's `lifespan` AFTER calling `streamable_http_app(...)`.
- Disable DNS rebinding host restrictions (`TransportSecuritySettings(enable_dns_rebinding_protection=False)`) so hosted deployments (Render/Fly) and test clients are not rejected with HTTP 421 Invalid Host.
- Always insert the repository root into `sys.path` in `execution/*.py` so direct invocations like `python execution/mcp_server.py` resolve `execution.*` imports regardless of working directory.
