# Directive 04: Verification & Self-Annealing

## Goal
Verify every component deterministically via `execution/schema_validator.py --self-test` and `execution/verify_e2e.py`, producing a machine-readable report at `.tmp/test_reports/latest.json`.

## Verification Gates
1. **Schema Self-Test:**
   - `.venv/bin/python execution/schema_validator.py --self-test`
   - Must write `.tmp/sample_payloads/photosynthesis.json`, verify `#d=` round-trip equality, verify orphan-edge pruning, and assert encoded token length < 250 chars for a 5-node graph.
2. **Full E2E Suite:**
   - `.venv/bin/python execution/verify_e2e.py`
   - Checks:
     1. Schema & `#d=` codec round-trip + orphan-edge pruning.
     2. Token budget audit: `<= 2` exposed MCP tools and every tool docstring `< 40` words.
     3. HTTP server startup on ephemeral port (`8765`), `GET /health` == 200, `GET /` serves `StudySketch` HTML.
     4. Stateless `sketch_diagram` returns valid `#d=` Markdown link that decodes back to the input payload.
     5. Live room SSE stream at `/api/rooms/e2e-room/stream` receives initial `sketch_diagram` and incremental `update_sketch` within 2 seconds with merged nodes/edges.
     6. Client config generator writes all 4 expected files into `.tmp/configs/`.
   - Writes `.tmp/test_reports/latest.json` and exits `0` only if all checks pass.

## Self-Annealing Protocol
When any check or dependency fails:
1. Read the full error message and stack trace.
2. Fix the deterministic script in `execution/` or frontend file in `web/`.
3. Re-run the verification gate until it exits `0`.
4. Document the root cause, SDK/API quirk, or constraint in the relevant `directives/*.md` file.

## Edge Cases & Learnings
- Pass `trust_env=False` to `httpx.AsyncClient` / `httpx.Client` in `verify_e2e.py` so local `127.0.0.1` calls bypass any shell `HTTP_PROXY`/`HTTPS_PROXY` variables.
- Test live room SSE streaming by invoking `sketch_diagram` and `update_sketch` via real Streamable HTTP JSON-RPC (`POST /mcp` with `Accept: application/json, text/event-stream` and `mcp-session-id`) against the spawned HTTP server subprocess so `RoomStore` broadcasts on the same process serving `/api/rooms/<id>/stream`.
