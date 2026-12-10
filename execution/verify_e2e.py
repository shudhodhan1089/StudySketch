"""Automated end-to-end and token-budget verification suite for StudySketch."""

from __future__ import annotations

import asyncio
import base64
import json
import re
import subprocess
import sys
import time
import zlib
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from execution.generate_client_configs import generate_configs
from execution.mcp_server import mcp
from execution.schema_validator import (
    decode_payload,
    encode_payload,
    payload_to_dict,
    validate_and_clean,
)

TEST_PORT = 8765
BASE_URL = f"http://127.0.0.1:{TEST_PORT}"
TOKEN_RE = re.compile(r"#d=([A-Za-z0-9_-]+)")


def _parse_mcp_response(resp: httpx.Response) -> dict[str, Any]:
    """Parse either plain JSON or SSE-framed JSON-RPC response from Streamable HTTP."""
    ctype = resp.headers.get("content-type", "")
    if "text/event-stream" in ctype:
        for line in resp.text.splitlines():
            if line.startswith("data:"):
                payload = line[5:].strip()
                if payload:
                    return json.loads(payload)
        raise AssertionError(f"Empty SSE response from /mcp: {resp.text!r}")
    return resp.json()


async def _mcp_initialize(client: httpx.AsyncClient) -> str:
    resp = await client.post(
        f"{BASE_URL}/mcp",
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": {"name": "studysketch-e2e", "version": "1.0"},
            },
        },
        headers={"Accept": "application/json, text/event-stream"},
    )
    assert resp.status_code == 200, f"MCP initialize failed: {resp.status_code} {resp.text}"
    session_id = resp.headers.get("mcp-session-id")
    assert session_id, "Missing mcp-session-id header"

    notif = await client.post(
        f"{BASE_URL}/mcp",
        json={"jsonrpc": "2.0", "method": "notifications/initialized"},
        headers={
            "Accept": "application/json, text/event-stream",
            "mcp-session-id": session_id,
        },
    )
    assert notif.status_code in (200, 202, 204), f"initialized notification failed: {notif.status_code}"
    return session_id


async def _mcp_call_tool(
    client: httpx.AsyncClient,
    session_id: str,
    req_id: int,
    name: str,
    arguments: dict[str, Any],
) -> str:
    resp = await client.post(
        f"{BASE_URL}/mcp",
        json={
            "jsonrpc": "2.0",
            "id": req_id,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        },
        headers={
            "Accept": "application/json, text/event-stream",
            "mcp-session-id": session_id,
        },
    )
    assert resp.status_code == 200, f"MCP tool {name} failed: {resp.status_code} {resp.text}"
    rpc = _parse_mcp_response(resp)
    assert "error" not in rpc, f"MCP JSON-RPC error: {rpc}"
    content = rpc["result"]["content"]
    assert content and content[0]["type"] == "text"
    return content[0]["text"]


async def _test_schema_and_codec() -> dict[str, Any]:
    raw = {
        "dir": "LR",
        "nodes": [
            {"id": "1", "label": "Input", "shape": "circle", "color": "#fef08a"},
            {"id": "2", "label": "Process", "shape": "box", "color": "#bbf7d0"},
            {"id": "3", "label": "Output", "shape": "pill", "color": "#bfdbfe"},
        ],
        "edges": [
            {"from": "1", "to": "2", "label": "feeds"},
            {"from": "2", "to": "3", "label": "yields"},
            {"from": "2", "to": "ghost", "label": "orphan"},
        ],
    }
    cleaned = validate_and_clean(raw)
    assert len(cleaned.edges) == 2, "Orphan edge was not pruned"
    token = encode_payload(cleaned)
    decoded = decode_payload(token)
    assert payload_to_dict(decoded) == payload_to_dict(cleaned)

    # Verify zlib decompression bomb rejection (> 64KB inflated)
    bomb_bytes = zlib.compress(b"A" * 100_000, level=9)
    bomb_token = base64.urlsafe_b64encode(bomb_bytes).decode("ascii").rstrip("=")
    try:
        decode_payload(bomb_token)
        raise AssertionError("Decompression bomb was not rejected")
    except ValueError:
        pass

    return {"token_length": len(token), "pruned_edges": 1, "bomb_rejected": True}


async def _test_token_budget_audit() -> dict[str, Any]:
    tools = await mcp.list_tools()
    assert len(tools) <= 2, f"Expected <= 2 MCP tools, found {len(tools)}"
    word_counts: dict[str, int] = {}
    for tool in tools:
        desc = (tool.description or "").strip()
        words = len(desc.split())
        word_counts[tool.name] = words
        assert 0 < words < 40, f"Tool '{tool.name}' docstring has {words} words (must be < 40)"
    return {"tool_count": len(tools), "docstring_words": word_counts}


async def _test_http_stateless_and_sse() -> dict[str, Any]:
    proc = subprocess.Popen(
        [
            sys.executable,
            str(REPO_ROOT / "execution" / "mcp_server.py"),
            "--transport",
            "http",
            "--host",
            "127.0.0.1",
            "--port",
            str(TEST_PORT),
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        async with httpx.AsyncClient(trust_env=False, timeout=10.0) as client:
            last_exc: Exception | None = None
            for _ in range(40):
                if proc.poll() is not None:
                    break
                try:
                    health = await client.get(f"{BASE_URL}/health")
                    if health.status_code == 200:
                        break
                except Exception as exc:
                    last_exc = exc
                    await asyncio.sleep(0.15)
            else:
                health = None

            if proc.poll() is not None or not ("health" in locals() and health is not None and health.status_code == 200):
                proc.terminate()
                try:
                    _, stderr_bytes = proc.communicate(timeout=2)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    _, stderr_bytes = proc.communicate(timeout=2)
                stderr = (stderr_bytes or b"").decode("utf-8", errors="replace")
                raise RuntimeError(f"HTTP server failed health check ({last_exc!r}): {stderr}")

            assert health.json()["status"] == "ok"
            root = await client.get(f"{BASE_URL}/")
            assert root.status_code == 200 and "StudySketch" in root.text
            assert 'id="draw-toolbar"' in root.text, "Missing right-side tools palette in index.html"
            assert 'id="connect-dialog"' in root.text, "Missing Connect AI dialog in index.html"
            assert root.text.count('integrity="sha384-') == 3, "Missing SRI integrity hashes on CDN scripts"
            assert root.headers.get("x-content-type-options") == "nosniff"
            assert root.headers.get("referrer-policy") == "no-referrer"
            assert "content-security-policy" in root.headers

            favicon = await client.get(f"{BASE_URL}/favicon.ico")
            assert favicon.status_code == 200, f"/favicon.ico returned {favicon.status_code}"

            # Security checks: invalid room_id, cross-origin MCP/API, CORS preflight, oversized body
            bad_room = await client.get(f"{BASE_URL}/api/rooms/{'x' * 80}")
            assert bad_room.status_code == 400, f"Expected 400 for invalid room_id, got {bad_room.status_code}"

            cross_origin = await client.post(
                f"{BASE_URL}/mcp",
                json={"jsonrpc": "2.0", "id": 99, "method": "initialize"},
                headers={"Origin": "https://evil.example", "Accept": "application/json"},
            )
            assert cross_origin.status_code == 403, f"Expected 403 for cross-origin /mcp, got {cross_origin.status_code}"

            cross_api = await client.get(
                f"{BASE_URL}/api/rooms/test",
                headers={"Origin": "https://claude.ai"},
            )
            assert cross_api.status_code == 403, f"Expected 403 for cross-origin /api, got {cross_api.status_code}"

            ai_preflight = await client.options(
                f"{BASE_URL}/mcp",
                headers={"Origin": "https://claude.ai"},
            )
            assert ai_preflight.status_code == 204
            assert ai_preflight.headers.get("access-control-allow-origin") == "https://claude.ai"
            assert "mcp-session-id" in ai_preflight.headers.get("access-control-expose-headers", "")

            oversized = await client.post(
                f"{BASE_URL}/mcp",
                content=b"{" + b" " * 300_000 + b"}",
                headers={"Content-Type": "application/json", "Accept": "application/json"},
            )
            assert oversized.status_code == 413, f"Expected 413 for oversized body, got {oversized.status_code}"

            # Verify legacy SSE MCP endpoint emits endpoint event
            async with client.stream("GET", f"{BASE_URL}/sse") as mcp_sse:
                assert mcp_sse.status_code == 200
                sse_lines: list[str] = []
                async for line in mcp_sse.aiter_lines():
                    if line:
                        sse_lines.append(line)
                    if any("/messages/" in item for item in sse_lines):
                        break
                assert any("/messages/" in item for item in sse_lines), f"Unexpected /sse output: {sse_lines}"

            session_id = await _mcp_initialize(client)

            # 4. Stateless Tool Test (4-node graph)
            four_nodes = [
                {"id": "n1", "label": "Start", "shape": "circle", "color": "#fef08a"},
                {"id": "n2", "label": "Parse", "shape": "box", "color": "#bbf7d0"},
                {"id": "n3", "label": "Check", "shape": "diamond", "color": "#fecaca"},
                {"id": "n4", "label": "Done", "shape": "pill", "color": "#bfdbfe"},
            ]
            four_edges = [
                {"from": "n1", "to": "n2", "label": "read"},
                {"from": "n2", "to": "n3", "label": "validate"},
                {"from": "n3", "to": "n4", "label": "ok"},
            ]
            stateless_text = await _mcp_call_tool(
                client,
                session_id,
                2,
                "sketch_diagram",
                {"nodes": four_nodes, "edges": four_edges, "dir": "LR"},
            )
            match = TOKEN_RE.search(stateless_text)
            assert match, f"Missing #d= link in response: {stateless_text}"
            decoded = decode_payload(match.group(1))
            expected = validate_and_clean({"nodes": four_nodes, "edges": four_edges, "dir": "LR"})
            assert payload_to_dict(decoded) == payload_to_dict(expected)

            # 5. Live Room & SSE Streaming Test
            received: list[dict[str, Any]] = []

            async def _listen_sse() -> None:
                async with client.stream("GET", f"{BASE_URL}/api/rooms/e2e-room/stream") as stream:
                    assert stream.status_code == 200
                    async for line in stream.aiter_lines():
                        if line.startswith("data:"):
                            received.append(json.loads(line[5:].strip()))
                            if len(received) >= 2:
                                return

            sse_task = asyncio.create_task(_listen_sse())
            await asyncio.sleep(0.2)

            await _mcp_call_tool(
                client,
                session_id,
                3,
                "sketch_diagram",
                {
                    "room_id": "e2e-room",
                    "dir": "LR",
                    "nodes": [
                        {"id": "1", "label": "DNA", "shape": "box", "color": "#fef08a"},
                        {"id": "2", "label": "mRNA", "shape": "box", "color": "#bbf7d0"},
                    ],
                    "edges": [{"from": "1", "to": "2", "label": "transcription"}],
                },
            )
            await _mcp_call_tool(
                client,
                session_id,
                4,
                "update_sketch",
                {
                    "room_id": "e2e-room",
                    "add_nodes": [{"id": "3", "label": "Protein", "shape": "pill", "color": "#bfdbfe"}],
                    "add_edges": [{"from": "2", "to": "3", "label": "translation"}],
                },
            )

            await asyncio.wait_for(sse_task, timeout=2.0)
            assert len(received) >= 2
            final_node_ids = {n["id"] for n in received[-1]["nodes"]}
            assert final_node_ids == {"1", "2", "3"}, f"Unexpected SSE nodes: {final_node_ids}"
            assert len(received[-1]["edges"]) == 2

            return {
                "health": health.json(),
                "stateless_token_len": len(match.group(1)),
                "sse_events_received": len(received),
                "final_room_nodes": sorted(final_node_ids),
            }
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


async def _test_config_generator() -> dict[str, Any]:
    paths = generate_configs()
    expected_names = {
        "claude_desktop_config.json",
        "gemini_cli_settings.json",
        "chatgpt_desktop_mcp.txt",
        "chatgpt_free_web_custom_instruction.txt",
    }
    actual_names = {p.name for p in paths if p.exists()}
    assert actual_names == expected_names, f"Missing config files: {expected_names - actual_names}"
    return {"generated_files": sorted(actual_names)}


async def run_suite() -> int:
    started = time.monotonic()
    tests = [
        ("schema_and_codec", _test_schema_and_codec),
        ("token_budget_audit", _test_token_budget_audit),
        ("http_stateless_and_sse", _test_http_stateless_and_sse),
        ("config_generator", _test_config_generator),
    ]

    results: list[dict[str, Any]] = []
    all_passed = True

    for name, fn in tests:
        t0 = time.monotonic()
        try:
            details = await fn()
            results.append(
                {
                    "name": name,
                    "status": "passed",
                    "duration_ms": round((time.monotonic() - t0) * 1000, 1),
                    "details": details,
                }
            )
            print(f"[PASS] {name}: {details}")
        except Exception as exc:
            all_passed = False
            results.append(
                {
                    "name": name,
                    "status": "failed",
                    "duration_ms": round((time.monotonic() - t0) * 1000, 1),
                    "error": f"{type(exc).__name__}: {exc}",
                }
            )
            print(f"[FAIL] {name}: {type(exc).__name__}: {exc}")

    report = {
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "passed": all_passed,
        "total_duration_ms": round((time.monotonic() - started) * 1000, 1),
        "results": results,
    }
    report_path = REPO_ROOT / ".tmp" / "test_reports" / "latest.json"
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote report to {report_path.relative_to(REPO_ROOT)}")
    return 0 if all_passed else 1


def main() -> None:
    raise SystemExit(asyncio.run(run_suite()))


if __name__ == "__main__":
    main()
