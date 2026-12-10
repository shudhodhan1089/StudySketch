# Plan.md — StudySketch Build Specification

> **For Agents / Google Antigravity:** Read `AGENTS.md` first. You MUST follow the 3-layer architecture (`directives/`, `execution/`, `.tmp/`) and the self-annealing loop throughout this build. Do not skip phases or verification checks.

---

## 1. Mission & Product Goals

Build **StudySketch**, a free, open-source, Excalidraw-style hand-drawn diagramming tool and MCP server for students using **Claude (Desktop & Web Free)**, **Gemini (CLI & Web)**, and **ChatGPT (Desktop & Web Free)**.

### Hard Requirements
1. **Ultra-Low Token Usage:**
   * The AI NEVER outputs `(x, y)` coordinates, raw SVG, or Excalidraw JSON.
   * The AI outputs a compact node/edge JSON micro-schema (~60–100 tokens for a full diagram; ~25 tokens for incremental updates).
   * MCP tool docstrings MUST be **strictly under 40 words** each so they do not bloat per-turn context.
   * Expose **only 2 MCP tools**: `sketch_diagram` and `update_sketch`.
2. **Excalidraw-Like UI, Zero Bloat:**
   * Hand-drawn sketch style using **Rough.js** + automatic non-overlapping layout using **Dagre**.
   * Students can drag nodes (edges follow live), pan/zoom, switch layout direction (`LR` / `TB`), and export crisp **SVG** or **PNG**.
   * Zero frontend build step (plain HTML/CSS/JS with pinned CDN scripts).
3. **Universal AI Compatibility (Free Tiers Included):**
   * **Mode 1 — Stateless Hash (`#d=<zlib-b64>`):** Instant clickable link from `sketch_diagram`; works offline/stateless with zero database.
   * **Mode 2 — Live Incremental Room (`?room=<id>`):** Real-time updates via Server-Sent Events (SSE) when the AI calls `update_sketch` during a study session.
   * **Mode 3 — Plain Query Fallback (`?q=<url-encoded-json>`):** Lets **ChatGPT Free Web** (no custom MCP support) draw on the exact same whiteboard via a 2-line Custom Instruction.
   * **Mode 4 — MCP UI Resource (`ui://studysketch/board`):** Allows MCP-Apps-compatible clients to embed the whiteboard inline in chat.
4. **Zero-Cost Hosting:**
   * Single Python process runs locally (`--transport stdio`) or deploys free on Render/Fly.io (`--transport http`).

---

## 2. Agent Execution Protocol (Antigravity Rules)

1. **Follow `AGENTS.md` Strictly:**
   * Mirror `AGENTS.md` to `CLAUDE.md` and `GEMINI.md` if not already mirrored.
   * Put all SOPs in `directives/`.
   * Put all deterministic Python scripts and tests in `execution/`.
   * Put all generated test payloads, configs, and reports in `.tmp/` (never commit `.tmp/` or `.env`).
2. **Phase-Gated Execution:**
   * Complete Phase N and pass its **Verification Gate** before starting Phase N+1.
3. **Self-Annealing Rule:**
   * If any script, import, MCP SDK mount API, or test fails: read the full traceback → fix the script in `execution/` or `web/` → re-run the test → record the fix/edge case in the corresponding file inside `directives/`.
4. **No Hardcoded Paths or Secrets:**
   * Read `BOARD_URL`, `HOST`, `PORT`, and `ROOM_TTL_SECONDS` from `.env` (via `python-dotenv` or `os.getenv`) with local defaults (`http://localhost:8000`, `127.0.0.1`, `8000`, `7200`).

---

## 3. Target Repository Layout

Create this exact structure:

```text
studysketch/
├── AGENTS.md
├── CLAUDE.md                        # Exact copy of AGENTS.md
├── GEMINI.md                        # Exact copy of AGENTS.md
├── Plan.md                          # This specification
├── README.md                        # Student & developer quickstart
├── .env.example                     # Default environment variables
├── .gitignore                       # Ignores .tmp/, .env, __pycache__/, *.pyc, .venv/
├── requirements.txt                 # Pinned Python dependencies
├── render.yaml                      # One-click free Render deployment config
│
├── directives/                      # LAYER 1: Living SOPs
│   ├── 01_micro_schema.md
│   ├── 02_whiteboard_ui.md
│   ├── 03_mcp_and_sse_server.md
│   ├── 04_verification_and_annealing.md
│   └── 05_deployment_and_clients.md
│
├── execution/                       # LAYER 3: Deterministic Python Scripts
│   ├── __init__.py
│   ├── schema_validator.py          # Pydantic models + zlib/base64url codec
│   ├── room_store.py                # TTL room state + async SSE broadcaster
│   ├── mcp_server.py                # Unified FastMCP + FastAPI server
│   ├── generate_client_configs.py   # Writes ready-to-paste client configs to .tmp/configs/
│   └── verify_e2e.py                # Automated E2E + token-budget verification suite
│
├── web/                             # Frontend Whiteboard Deliverable
│   ├── index.html
│   ├── styles.css
│   └── app.js
│
└── .tmp/                            # Intermediates (Disposable, Git-Ignored)
    ├── sample_payloads/
    ├── configs/
    └── test_reports/
```

---

## 4. Data Contract (Single Source of Truth)

Every layer (Pydantic, MCP tools, SSE events, and `web/app.js`) MUST obey this contract.

### 4.1 Full Diagram (`SketchPayload`)
```json
{
  "dir": "LR",
  "nodes": [
    {"id": "1", "label": "Sunlight", "shape": "circle", "color": "#fef08a"},
    {"id": "2", "label": "Chloroplast", "shape": "box", "color": "#bbf7d0"},
    {"id": "3", "label": "Glucose + O2", "shape": "pill", "color": "#bfdbfe"}
  ],
  "edges": [
    {"from": "1", "to": "2", "label": "energy"},
    {"from": "2", "to": "3", "label": "produces"}
  ]
}
```

### 4.2 Incremental Update (`SketchPatch`)
```json
{
  "room_id": "bio-101",
  "add_nodes": [
    {"id": "4", "label": "ATP", "shape": "diamond", "color": "#fecaca"}
  ],
  "add_edges": [
    {"from": "2", "to": "4", "label": "stores"}
  ],
  "remove_ids": []
}
```

### 4.3 Validation Rules
* `dir`: `"LR"` (default) or `"TB"`.
* `nodes`: 1 to 60 items. Each node requires `id` (string, unique) and `label` (string, trimmed, max 60 chars). Optional: `shape` (`"box"` | `"circle"` | `"diamond"` | `"pill"`, default `"box"`), `color` (hex `#rgb` or `#rrggbb`, default `"#eef2ff"`).
* `edges`: 0 to 120 items. Keys MUST serialize as `"from"` and `"to"` (use Pydantic `Field(alias="from")` with `populate_by_name=True`). Optional: `label` (string, max 30 chars, default `""`).
* **Orphan Edge Handling:** If an edge references a node `id` not present in the graph, drop that edge gracefully rather than crashing, and log a warning.
* **Encoding (`#d=`):** `json.dumps(..., separators=(",", ":"))` → UTF-8 bytes → `zlib.compress(level=9)` → `base64.urlsafe_b64encode` (strip trailing `=` padding, re-pad on decode).

---

## 5. Phased Implementation Instructions

### Phase 1: Workspace Setup & Layer 1 Directives
1. Create all directories from Section 3.
2. Mirror `AGENTS.md` to `CLAUDE.md` and `GEMINI.md`.
3. Create `.gitignore`, `.env.example`:
   ```env
   BOARD_URL=http://localhost:8000
   HOST=127.0.0.1
   PORT=8000
   ROOM_TTL_SECONDS=7200
   ```
4. Create `requirements.txt`:
   ```text
   mcp>=1.6.0
   fastapi>=0.115.0
   uvicorn>=0.32.0
   pydantic>=2.9.0
   python-dotenv>=1.0.1
   httpx>=0.27.0
   pytest>=8.3.0
   ```
5. Install dependencies into a virtual environment (`.venv`) or active Python 3.11+ environment.
6. Write all 5 SOP files in `directives/`:
   * `01_micro_schema.md`: Goals, schema contract, validation rules, token limits, and edge cases.
   * `02_whiteboard_ui.md`: Rendering pipeline, Rough.js/Dagre CDN versions, 3 input modes, drag/zoom/export behavior.
   * `03_mcp_and_sse_server.md`: Tool signatures, <40-word docstring rule, dual transport (`stdio` vs `http`), SSE lifecycle, MCP UI resource.
   * `04_verification_and_annealing.md`: How to run `verify_e2e.py`, what constitutes pass/fail, and self-annealing rules.
   * `05_deployment_and_clients.md`: Render free deployment steps and client setup for Claude, Gemini, and ChatGPT.

**Verification Gate 1:** All directories, mirrored agent files, and 5 directives exist; `python -c "import mcp, fastapi, uvicorn, pydantic, httpx"` exits `0`.

---

### Phase 2: Deterministic Schema & URL Codec (`execution/schema_validator.py`)
Build `execution/schema_validator.py` with:
1. Pydantic v2 models: `Node`, `Edge`, `SketchPayload`, `SketchPatch`.
2. `validate_and_clean(data: dict) -> SketchPayload`: enforces defaults, deduplicates node IDs (last write wins or raises clear `ValueError`), drops orphan edges.
3. `encode_payload(payload: SketchPayload) -> str`: returns compact URL-safe token for `#d=`.
4. `decode_payload(token: str) -> SketchPayload`: handles missing base64 padding, inflates zlib, validates with Pydantic.
5. `build_board_url(board_url: str, payload: SketchPayload | None = None, room_id: str | None = None) -> str`:
   * If `room_id` is provided → `f"{board_url.rstrip('/')}/?room={room_id}"`
   * Otherwise → `f"{board_url.rstrip('/')}/#d={encode_payload(payload)}"`
6. CLI self-test: `python execution/schema_validator.py --self-test` writes a sample payload to `.tmp/sample_payloads/photosynthesis.json`, verifies round-trip encode/decode equality, tests orphan-edge cleanup, and asserts encoded token length is under 250 characters for a 5-node graph.

**Verification Gate 2:** `python execution/schema_validator.py --self-test` exits `0`.

---

### Phase 3: Mini-Excalidraw Frontend (`web/`)
Build a crisp, student-friendly, zero-build-step whiteboard in `web/`.

1. **`web/index.html`:**
   * Load pinned libraries:
     * `https://unpkg.com/roughjs@4.6.6/bundled/rough.js`
     * `https://unpkg.com/dagre@0.8.5/dist/dagre.min.js`
     * `https://unpkg.com/pako@2.1.0/dist/pako.min.js`
   * Minimal floating top-left toolbar:
     * Title badge (`StudySketch`)
     * Layout toggle button (`LR ↔ TB`)
     * `Fit View` button
     * `Export SVG` button
     * `Export PNG` button
     * Live status pill (hidden unless in `?room=` mode; shows `● Live: <room_id>` or `○ Reconnecting...`)
   * Full-viewport `<svg id="board">` with a subtle dot-grid background in `styles.css`.
   * Empty-state helper card (shown only when no `#d=`, `?q=`, or `?room=` is present) with a "Load Demo Diagram" button so anyone opening `/` sees it working immediately.

2. **`web/app.js`:**
   * **Input Loaders (in priority order):**
     1. `?room=<id>`: Fetches `GET /api/rooms/<id>` for initial state, then opens `EventSource('/api/rooms/<id>/stream')` to receive live updates (auto-reconnects with status indicator).
     2. `#d=<token>`: URL-safe base64 decode → `pako.inflate(..., { to: 'string' })` → `JSON.parse`.
     3. `?q=<json>`: `JSON.parse(decodeURIComponent(q))` (enables ChatGPT Free Web links).
   * **Layout & Sketch Renderer:**
     * Run `dagre.layout(g)` with `rankdir: data.dir || "LR"`, `nodesep: 55`, `ranksep: 85`, `marginx: 60`, `marginy: 60`.
     * Dynamic node sizing based on wrapped label text (wrap lines at ~18 chars, compute width/height so text never overflows).
     * Render all 4 shapes with Rough.js (`roughness: 1.5`, `fillStyle: "hachure"`, `strokeWidth: 2`):
       * `box`: `rc.rectangle(x, y, w, h, opts)`
       * `circle`: `rc.ellipse(cx, cy, w, h, opts)`
       * `diamond`: `rc.polygon([[cx, y], [x+w, cy], [cx, y+h], [x, cy]], opts)`
       * `pill`: `rc.path(...)` rounded rectangle with pill ends
     * Render edges with `rc.linearPath` + hand-drawn arrowhead at target border + white-backed pill behind edge label so text stays legible.
     * Maintain stable Rough.js `seed` per node/edge ID so shapes do NOT jitter when dragging or adding new nodes!
   * **Interactivity:**
     * **Drag nodes:** Pointer down/move/up on any node `<g>` updates that node's `(x, y)` in memory and re-renders connected edges smoothly (preserving manual positions even when new nodes arrive in live room mode).
     * **Pan & Zoom:** Mouse wheel zooms around cursor; dragging empty canvas pans `viewBox`. `Fit View` computes bounding box and centers diagram with padding.
     * **Export SVG & PNG:** Serializes clean SVG (with white background and embedded font styling) for `.svg` download; draws SVG onto an offscreen 2x retina `<canvas>` for crisp `.png` download.

**Verification Gate 3:** Serve `web/` locally or via FastAPI, verify with a headless check or script that `index.html`, `styles.css`, and `app.js` load with HTTP 200, contain no syntax errors (`node --check web/app.js` if Node is installed), and properly handle `#d=`, `?q=`, and `?room=` modes.

---

### Phase 4: Live Room Store & Unified MCP Server (`execution/room_store.py`, `execution/mcp_server.py`)

1. **`execution/room_store.py`:**
   * Class `RoomStore(ttl_seconds: int = 7200)`:
     * Stores rooms as `dict[str, RoomState]` (`payload: SketchPayload`, `updated_at: float`, `subscribers: set[asyncio.Queue]`).
     * `set_room(room_id, payload)`: replaces room diagram and broadcasts full state to all subscribers.
     * `apply_patch(room_id, patch: SketchPatch) -> SketchPayload`: creates room if missing, adds/updates `add_nodes`, removes any node/edge matching `remove_ids`, appends non-duplicate `add_edges`, cleans orphan edges, broadcasts updated payload to subscribers, returns updated payload.
     * `get_room(room_id) -> SketchPayload | None`
     * `subscribe(room_id) -> AsyncGenerator[str, None]`: yields SSE-formatted `data: <json>\n\n` events + periodic `: keepalive\n\n` every 20 seconds so proxies (Render/Cloudflare) do not drop idle connections.
     * `cleanup_expired()`: removes stale rooms older than `ttl_seconds`.

2. **`execution/mcp_server.py`:**
   * Initialize `FastMCP("studysketch")`.
   * **Tool 1: `sketch_diagram`** (Docstring MUST be < 40 words):
     ```python
     @mcp.tool()
     def sketch_diagram(
         nodes: list[dict],
         edges: list[dict] | None = None,
         dir: str = "LR",
         room_id: str | None = None,
     ) -> str:
         """Draw a hand-drawn diagram. Auto-layout handles coordinates.
         nodes: [{id, label, shape(box|circle|diamond|pill), color}]
         edges: [{from, to, label}]. Pass room_id for a live board."""
     ```
     * Validates with `schema_validator.validate_and_clean`.
     * If `room_id` is provided, updates `room_store.set_room(room_id, payload)` and returns `[Open Live StudySketch]({BOARD_URL}/?room={room_id})`.
     * Otherwise encodes `#d=` and returns `[Open StudySketch]({BOARD_URL}/#d={token})`.
     * Keep returned text under 50 tokens.
   * **Tool 2: `update_sketch`** (Docstring MUST be < 40 words):
     ```python
     @mcp.tool()
     def update_sketch(
         room_id: str,
         add_nodes: list[dict] | None = None,
         add_edges: list[dict] | None = None,
         remove_ids: list[str] | None = None,
     ) -> str:
         """Incrementally add or remove nodes/edges on a live StudySketch room."""
     ```
     * Applies patch to `room_store`, pushes SSE update, returns concise confirmation + room link (`Updated room {room_id} ({n} nodes, {e} edges): [View]({url})`).
   * **MCP UI Resource (`ui://studysketch/board`):**
     * Register `@mcp.resource("ui://studysketch/board", mime_type="text/html")` returning the HTML shell from `web/index.html` (with inlined CSS/JS or absolute asset links) so MCP-Apps-capable clients can display the canvas inline.
   * **FastAPI App (HTTP Mode):**
     * `GET /health` → `{"status": "ok", "rooms": <count>}`
     * `GET /api/rooms/{room_id}` → current room JSON (or 404)
     * `GET /api/rooms/{room_id}/stream` → `StreamingResponse(..., media_type="text/event-stream")`
     * Mount FastMCP Streamable HTTP app at `/mcp` (check the installed `mcp` SDK version's exact mount method—e.g., `mcp.streamable_http_app()` with lifespan management—and self-anneal if needed).
     * Mount `web/` static files at `/` (mounted LAST so `/mcp`, `/health`, and `/api/*` take precedence).
   * **CLI Entrypoint (`argparse`):**
     * `--transport` (`stdio` | `http`, default `stdio`)
     * `--host` (default from `HOST` env or `127.0.0.1`)
     * `--port` (default from `PORT` env or `8000`)

**Verification Gate 4:**
* `python execution/mcp_server.py --help` exits `0`.
* Starting `--transport http` responds `200 OK` on `/health` and `/`.

---

### Phase 5: Client Config Generator & Automated E2E Verification
1. **`execution/generate_client_configs.py`:**
   * Reads `BOARD_URL` and absolute path to `execution/mcp_server.py` + active Python executable.
   * Writes 4 ready-to-use files into `.tmp/configs/`:
     1. `claude_desktop_config.json` (local `stdio` config)
     2. `gemini_cli_settings.json` (both local `stdio` and remote `httpUrl` examples)
     3. `chatgpt_desktop_mcp.txt` (exact fields for ChatGPT Desktop Settings → MCP Servers)
     4. `chatgpt_free_web_custom_instruction.txt`:
        ```text
        When explaining concepts, processes, or study guides visually, output a StudySketch link using this exact format instead of raw SVG or ASCII art:
        [Open StudySketch](<BOARD_URL>/?q=URL_ENCODED_JSON)
        JSON format: {"dir":"LR","nodes":[{"id":"1","label":"Short text","shape":"box","color":"#fef08a"}],"edges":[{"from":"1","to":"2","label":"verb"}]}
        Shapes: box, circle, diamond, pill. Keep labels under 4 words.
        ```
2. **`execution/verify_e2e.py`:**
   * Runs a full automated test suite (executable via `python execution/verify_e2e.py`):
     1. **Schema & Codec Test:** Validates round-trip `#d=` encode/decode and orphan-edge pruning.
     2. **Token Budget Audit:** Inspects `mcp_server.py` tool docstrings and asserts EVERY tool docstring has **strictly fewer than 40 words** and total exposed tool count is **<= 2**.
     3. **HTTP Server & Static UI Test:** Spawns `mcp_server.py --transport http` on an ephemeral test port (`8765`), asserts `GET /health` == 200 and `GET /` serves `StudySketch` HTML.
     4. **Stateless Tool Test:** Invokes `sketch_diagram` with a 4-node graph, extracts `#d=...` from the returned Markdown link, decodes it, and asserts exact match with input.
     5. **Live Room & SSE Streaming Test:** Opens an async `httpx` stream to `/api/rooms/e2e-room/stream`, calls `sketch_diagram(..., room_id="e2e-room")` followed by `update_sketch(room_id="e2e-room", add_nodes=[...], add_edges=[...])`, and asserts the SSE client receives both updates within 2 seconds with all merged nodes present.
     6. **Config Generator Test:** Runs `generate_client_configs.py` and verifies all 4 files exist in `.tmp/configs/`.
   * Writes JSON test report to `.tmp/test_reports/latest.json` and exits `0` only if all tests pass.

**Verification Gate 5:** `python execution/verify_e2e.py` exits `0` with 100% pass rate.

---

### Phase 6: Deployment Config & Documentation
1. Create `render.yaml` for free Render Web Service deployment:
   ```yaml
   services:
     - type: web
       name: studysketch-mcp
       runtime: python
       plan: free
       buildCommand: pip install -r requirements.txt
       startCommand: python execution/mcp_server.py --transport http --host 0.0.0.0 --port $PORT
       envVars:
         - key: ROOM_TTL_SECONDS
           value: "7200"
   ```
2. Create a concise, practical `README.md` covering:
   * Local quickstart (3 commands)
   * Free Render deployment (3 steps)
   * Connecting Claude (Desktop & Web Free), Gemini (CLI & Web), and ChatGPT (Desktop & Web Free)
   * Token comparison (StudySketch ~70 tokens vs raw Excalidraw/SVG ~2,500 tokens)
3. Update all 5 files in `directives/` with any real-world API quirks, SDK version behaviors, or edge cases discovered during Phases 1–5.

---

## 6. Final Acceptance Criteria

Do NOT declare the task complete until ALL of the following are verified true:
- [x] `AGENTS.md`, `CLAUDE.md`, and `GEMINI.md` are identical.
- [x] All 5 SOPs exist in `directives/` and reflect any self-annealed fixes.
- [x] `python execution/schema_validator.py --self-test` exits `0`.
- [x] `python execution/verify_e2e.py` exits `0` and writes `.tmp/test_reports/latest.json`.
- [x] All 4 client config files are generated in `.tmp/configs/`.
- [x] Every MCP tool docstring is strictly under 40 words.
- [x] `web/index.html` renders `#d=`, `?q=`, and `?room=` diagrams with Rough.js + Dagre, supports node dragging + pan/zoom + SVG/PNG export, and has zero console errors.

---

## 7. Phase 7: Canvas UX, Transform Handles, Eraser & Query URL Fixes

### Checklist
- [x] **Step 1 — Remove startup dummy/demo card & clean empty canvas:** Remove `#empty-state` card from appearing on load so `/` opens directly to a blank interactive whiteboard (keep optional sample load inside the `⋮` More Actions menu only).
- [x] **Step 2 — Fix `?q=` URL truncation & Connect AI prompt:** Update the Free Web Prompt in `web/app.js` (`populateConnectDialog`) and `execution/generate_client_configs.py` to use `+` for spaces (`"Short+text"`) and `%23` for hex colors (`"%23fef08a"`) so ChatGPT/Gemini never split Markdown links on spaces; add paste/recovery support (`Ctrl/Cmd+V` or "Paste Link / JSON" in `⋮` menu) that repairs ChatGPT-split URLs (`&utm_source=...` mid-JSON) and renders full diagrams.
- [x] **Step 3 — Selection Marquee, Resize Handles & Rotation Handle (`Select` tool `V`):** Dragging on empty canvas in Select mode draws a rubber-band marquee box selecting intersecting elements; selecting elements displays an outline box with 8 resize handles (`nw, n, ne, e, se, s, sw, w`) and a top rotation handle (supporting `Shift` 15° snapping, connected arrow boundary updates, and undo/redo).
- [x] **Step 4 — Eraser Tool (`E`) Outline & Sweep Fix:** Add transparent wide stroke+fill hit-targets on all shapes/edges/annotations and geometric outline+interior hit-testing on both click (`pointerdown`) and drag-sweep (`pointermove`) so touching any line, outline, arrow, or interior erases cleanly in one undoable stroke.
- [x] **Step 5 — Verify & Update Checklist:** Run `node --check web/app.js`, `schema_validator.py --self-test`, `verify_e2e.py` (including Connect AI prompt & broken ChatGPT URL recovery tests), and update all checklist items in `Plan.md`.