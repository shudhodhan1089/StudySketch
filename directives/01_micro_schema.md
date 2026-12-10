# Directive 01: Micro-Schema & URL Codec

## Goal
Keep AI diagram generation ultra-low-token (~60–100 tokens for a full diagram, ~25 tokens for incremental updates) by enforcing a compact node/edge JSON micro-schema as the single source of truth across Pydantic, MCP tools, SSE events, and `web/app.js`.

## Inputs & Data Contract

### `SketchPayload` (Full Diagram)
```json
{
  "dir": "LR",
  "nodes": [
    {"id": "1", "label": "Sunlight", "shape": "circle", "color": "#fef08a"}
  ],
  "edges": [
    {"from": "1", "to": "2", "label": "energy"}
  ]
}
```

### `SketchPatch` (Incremental Update)
```json
{
  "room_id": "bio-101",
  "add_nodes": [{"id": "4", "label": "ATP", "shape": "diamond", "color": "#fecaca"}],
  "add_edges": [{"from": "2", "to": "4", "label": "stores"}],
  "remove_ids": []
}
```

## Validation Rules
- `dir`: `"LR"` (default) or `"TB"`.
- `nodes`: 1 to 60 items.
  - `id`: non-empty string, unique within diagram. If duplicate IDs appear in input, `validate_and_clean` deduplicates (last write wins) and logs a warning.
  - `label`: string, trimmed, 1 to 60 chars.
  - `shape`: `"box"` (default) | `"circle"` | `"diamond"` | `"pill"`.
  - `color`: hex color `#rgb` or `#rrggbb` (default `"#eef2ff"`).
- `edges`: 0 to 120 items.
  - Must serialize with `"from"` and `"to"` keys (`Field(alias="from")` with `populate_by_name=True` in Pydantic v2).
  - `label`: optional string, trimmed, max 30 chars, default `""`.
- **Orphan Edge Handling:** Any edge whose `from` or `to` ID is missing from the diagram's node set MUST be dropped gracefully with a logged warning rather than raising an error.

## Stateless Hash Codec (`#d=`)
- Serialize `SketchPayload` with `model_dump(by_alias=True)` and `json.dumps(..., separators=(",", ":"))`.
- Encode as UTF-8 bytes -> `zlib.compress(data, level=9)` -> `base64.urlsafe_b64encode` -> strip trailing `=`.
- Decode by re-adding base64 padding (`(-len(token)) % 4` `"="`), `base64.urlsafe_b64decode`, `zlib.decompress`, `json.loads`, and Pydantic validation.
- Target token budget: a typical 5-node diagram MUST compress to under 250 characters.

## Tooling
- `execution/schema_validator.py`
- Run self-test: `.venv/bin/python execution/schema_validator.py --self-test`

## Edge Cases & Learnings
- Ensure `by_alias=True` is always passed when dumping `SketchPayload` / `Edge` so `"from"` (not `"from_node"`) is emitted for `web/app.js` and `#d=` links.
- Pass `exclude_defaults=True` during `encode_payload` so default `dir`, `shape`, `color`, and empty edge `label` fields are omitted before zlib compression, keeping 5-node `#d=` tokens under 250 characters while `decode_payload` and `web/app.js` restore defaults cleanly.
