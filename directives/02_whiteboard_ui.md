# Directive 02: Whiteboard UI (`web/`)

## Goal
Provide a zero-build-step, Excalidraw-style hand-drawn diagramming canvas powered by Rough.js, Dagre, and Pako.

## Pinned Dependencies (CDN)
- `https://unpkg.com/roughjs@4.6.6/bundled/rough.js`
- `https://unpkg.com/dagre@0.8.5/dist/dagre.min.js`
- `https://unpkg.com/pako@2.1.0/dist/pako.min.js`

## Input Modes (Priority Order)
1. **`?room=<id>` (Live Incremental Room):**
   - Fetches initial state via `GET /api/rooms/<id>`.
   - Opens `EventSource('/api/rooms/<id>/stream')` for real-time updates.
   - Displays live status pill (`● Live: <room_id>` / `○ Reconnecting...`) and auto-reconnects if dropped.
2. **`#d=<token>` (Stateless Hash):**
   - Re-pads URL-safe base64 (`-` -> `+`, `_` -> `/`), decodes to `Uint8Array`, runs `pako.inflate(bytes, { to: 'string' })`, and parses JSON.
3. **`?q=<json>` (Plain Query Fallback):**
   - Parses `JSON.parse(decodeURIComponent(q))` (used by ChatGPT Free Web custom instructions).
4. **Empty State (no input parameter):**
   - Shows a minimal helper card with a "Load Demo Diagram" button.

## Rendering & Layout Pipeline
- Run `dagre.layout(g)` with `rankdir: data.dir || "LR"`, `nodesep: 55`, `ranksep: 85`, `marginx: 60`, `marginy: 60`.
- Wrap node labels at ~18 characters per line and compute node width/height dynamically so text never overflows.
- Render shapes using Rough.js (`roughness: 1.5`, `fillStyle: "hachure"`, `strokeWidth: 2`) with deterministic per-ID seeds so shapes do not jitter across re-renders or drags:
  - `box`: `rc.rectangle(x, y, w, h, opts)`
  - `circle`: `rc.ellipse(cx, cy, w, h, opts)`
  - `diamond`: `rc.polygon([[cx, y], [x + w, cy], [cx, y + h], [x, cy]], opts)`
  - `pill`: `rc.path(...)` rounded capsule path
- Render edges using `rc.linearPath`, a hand-drawn arrowhead anchored at the target node's border intersection, and a white-backed pill behind any edge label.

## Interactivity & Exports
- **Drag nodes:** Pointer events on a node `<g>` update that node's `(x, y)` coordinates in memory, preserve manual positions across live room updates (until layout direction or node reset), and re-render connected edges smoothly.
- **Pan & Zoom:** Mouse wheel zooms around cursor; dragging empty canvas pans `viewBox`. `Fit View` computes diagram bounding box and centers it with padding.
- **Direction Toggle:** `LR ↔ TB` switches `dir`, clears manual position overrides, and re-runs Dagre layout.
- **Export SVG / PNG:** Serializes a clean standalone `<svg>` (white background + embedded font styles) for `.svg`, and draws the serialized SVG onto an offscreen 2x retina `<canvas>` for `.png`.

## Edge Cases & Learnings
- Use pointer capture (`board.setPointerCapture`) so fast node drags or canvas pans never stick when the pointer leaves the SVG.
- Always compute edge endpoints at the node boundary (not node center) so arrowheads remain visible outside filled shapes.
- In `?room=<id>` mode, the initial `GET /api/rooms/<id>` may return `404` before the AI's first `sketch_diagram` call; ignore `404` silently and wait on `EventSource('/api/rooms/<id>/stream')` to render the first pushed event.
- In `?q=` mode, parse `q` directly with `JSON.parse` first and fall back to `JSON.parse(decodeURIComponent(q))` in case a client double-encodes the query string.
