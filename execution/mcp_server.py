"""Unified MCP + FastAPI server for StudySketch (stdio and Streamable HTTP)."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from mcp.server.mcpserver import MCPServer
from mcp.server.transport_security import TransportSecuritySettings
import uvicorn

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from execution.room_store import RoomCapacityError, RoomStore
from execution.schema_validator import (
    SketchPatch,
    build_board_url,
    payload_to_dict,
    validate_and_clean,
    validate_room_id,
)

load_dotenv(REPO_ROOT / ".env")

WEB_DIR = REPO_ROOT / "web"
BOARD_URL = (
    os.getenv("BOARD_URL")
    or os.getenv("RENDER_EXTERNAL_URL")
    or "http://localhost:8000"
).rstrip("/")
DEFAULT_HOST = os.getenv("HOST", "127.0.0.1")
DEFAULT_PORT = int(os.getenv("PORT", "8000"))
ROOM_TTL_SECONDS = int(os.getenv("ROOM_TTL_SECONDS", "7200"))
MAX_BODY_BYTES = int(os.getenv("MAX_BODY_BYTES", "262144"))
CSP_HEADER = (
    "default-src 'self'; "
    "script-src 'self' https://unpkg.com; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; "
    "connect-src 'self'; "
    "object-src 'none'; "
    "base-uri 'self'; "
    "frame-ancestors 'self'"
)

room_store = RoomStore(ttl_seconds=ROOM_TTL_SECONDS)
mcp = MCPServer("studysketch")


class _PayloadTooLargeError(Exception):
    """Raised when a streaming HTTP request body exceeds MAX_BODY_BYTES."""


MCP_PATH_PREFIXES = ("/mcp", "/sse", "/messages")
AI_WEB_ORIGINS = frozenset(
    {
        "https://claude.ai",
        "https://chatgpt.com",
        "https://chat.openai.com",
        "https://gemini.google.com",
        "https://aistudio.google.com",
    }
)


def _is_mcp_path(path: str) -> bool:
    return any(path == p or path.startswith(f"{p}/") for p in MCP_PATH_PREFIXES)


def _parse_allowed_origins() -> set[str]:
    origins: set[str] = set()
    for candidate in (BOARD_URL, os.getenv("RENDER_EXTERNAL_URL", "")):
        if candidate:
            parsed = urlparse(candidate)
            if parsed.scheme and parsed.netloc:
                origins.add(f"{parsed.scheme.lower()}://{parsed.netloc.lower()}")
    raw_extra = os.getenv("ALLOWED_ORIGINS", "")
    for item in raw_extra.split(","):
        item = item.strip().rstrip("/").lower()
        if item:
            origins.add(item)
    return origins


class SecurityMiddleware:
    """Pure ASGI middleware for body limits, Origin checks, and security headers."""

    def __init__(self, app: Any) -> None:
        self.app = app
        self.allowed_origins = _parse_allowed_origins()

    @staticmethod
    async def _send_json(send: Any, status: int, detail: str) -> None:
        body = json.dumps({"detail": detail}).encode("utf-8")
        await send(
            {
                "type": "http.response.start",
                "status": status,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"content-length", str(len(body)).encode("ascii")),
                    (b"x-content-type-options", b"nosniff"),
                    (b"cache-control", b"no-store"),
                ],
            }
        )
        await send({"type": "http.response.body", "body": body})

    def _is_origin_allowed(
        self, origin: str, host: str, *, allow_ai_origins: bool = False
    ) -> bool:
        parsed = urlparse(origin)
        if not parsed.scheme or not parsed.netloc:
            return False
        origin_norm = f"{parsed.scheme.lower()}://{parsed.netloc.lower()}"
        if origin_norm in self.allowed_origins:
            return True
        if allow_ai_origins and origin_norm in AI_WEB_ORIGINS:
            return True
        if host and parsed.netloc.lower() == host.lower():
            return True
        return False

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path: str = scope.get("path", "")
        method: str = scope.get("method", "GET").upper()
        is_mcp = _is_mcp_path(path)
        is_api = path.startswith("/api/")
        raw_headers = dict(scope.get("headers", []))
        host = raw_headers.get(b"host", b"").decode("latin-1")
        origin = raw_headers.get(b"origin", b"").decode("latin-1")
        content_length_raw = raw_headers.get(b"content-length")

        if content_length_raw is not None:
            try:
                if int(content_length_raw) > MAX_BODY_BYTES:
                    await self._send_json(send, 413, "Request body too large")
                    return
            except ValueError:
                await self._send_json(send, 400, "Invalid Content-Length header")
                return

        if origin and (is_mcp or is_api):
            if not self._is_origin_allowed(origin, host, allow_ai_origins=is_mcp):
                await self._send_json(send, 403, "Cross-origin request forbidden")
                return

        if method == "OPTIONS" and is_mcp:
            cors_headers = [
                (b"access-control-allow-methods", b"GET, POST, DELETE, OPTIONS"),
                (
                    b"access-control-allow-headers",
                    b"Content-Type, Accept, mcp-session-id, Last-Event-ID, Authorization",
                ),
                (b"access-control-expose-headers", b"mcp-session-id"),
                (b"access-control-max-age", b"600"),
                (b"vary", b"Origin"),
                (b"x-content-type-options", b"nosniff"),
            ]
            if origin:
                cors_headers.append((b"access-control-allow-origin", origin.encode("latin-1")))
            await send({"type": "http.response.start", "status": 204, "headers": cors_headers})
            await send({"type": "http.response.body", "body": b""})
            return

        bytes_seen = 0

        async def limited_receive() -> dict[str, Any]:
            nonlocal bytes_seen
            message = await receive()
            if message["type"] == "http.request":
                bytes_seen += len(message.get("body", b""))
                if bytes_seen > MAX_BODY_BYTES:
                    raise _PayloadTooLargeError()
            return message

        async def send_with_security_headers(message: dict[str, Any]) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                existing = {k.lower() for k, _ in headers}
                defaults = [
                    (b"x-content-type-options", b"nosniff"),
                    (b"x-frame-options", b"SAMEORIGIN"),
                    (b"referrer-policy", b"no-referrer"),
                    (b"permissions-policy", b"camera=(), microphone=(), geolocation=()"),
                    (b"content-security-policy", CSP_HEADER.encode("ascii")),
                ]
                for key, val in defaults:
                    if key not in existing:
                        headers.append((key, val))
                if (is_api or is_mcp) and b"cache-control" not in existing:
                    headers.append((b"cache-control", b"no-store"))
                if is_mcp and origin:
                    if b"access-control-allow-origin" not in existing:
                        headers.append((b"access-control-allow-origin", origin.encode("latin-1")))
                    if b"access-control-expose-headers" not in existing:
                        headers.append((b"access-control-expose-headers", b"mcp-session-id"))
                    if b"vary" not in existing:
                        headers.append((b"vary", b"Origin"))
                message = {**message, "headers": headers}
            await send(message)

        try:
            await self.app(scope, limited_receive, send_with_security_headers)
        except _PayloadTooLargeError:
            await self._send_json(send, 413, "Request body too large")


@mcp.tool()
async def sketch_diagram(
    nodes: list[dict[str, Any]],
    edges: list[dict[str, Any]] | None = None,
    dir: str = "LR",
    room_id: str | None = None,
) -> str:
    """Draw a hand-drawn diagram. Auto-layout handles coordinates.
    nodes: [{id, label, shape(box|circle|diamond|pill), color}]
    edges: [{from, to, label}]. Pass room_id for a live board."""
    payload = validate_and_clean({"dir": dir, "nodes": nodes, "edges": edges or []})
    if room_id:
        clean_id = validate_room_id(room_id)
        room_store.set_room(clean_id, payload)
        url = build_board_url(BOARD_URL, room_id=clean_id)
        return f"[Open Live StudySketch]({url})"
    url = build_board_url(BOARD_URL, payload=payload)
    return f"[Open StudySketch]({url})"


@mcp.tool()
async def update_sketch(
    room_id: str,
    add_nodes: list[dict[str, Any]] | None = None,
    add_edges: list[dict[str, Any]] | None = None,
    remove_ids: list[str] | None = None,
) -> str:
    """Incrementally add or remove nodes/edges on a live StudySketch room."""
    patch = SketchPatch(
        room_id=room_id,
        add_nodes=add_nodes or [],
        add_edges=add_edges or [],
        remove_ids=remove_ids or [],
    )
    updated = room_store.apply_patch(patch.room_id, patch)
    url = build_board_url(BOARD_URL, room_id=patch.room_id)
    return (
        f"Updated room {patch.room_id} ({len(updated.nodes)} nodes, "
        f"{len(updated.edges)} edges): [View]({url})"
    )


@mcp.resource("ui://studysketch/board", mime_type="text/html")
def studysketch_board() -> str:
    """Return a self-contained HTML whiteboard shell for MCP Apps clients."""
    html = (WEB_DIR / "index.html").read_text(encoding="utf-8")
    css = (WEB_DIR / "styles.css").read_text(encoding="utf-8")
    js = (WEB_DIR / "app.js").read_text(encoding="utf-8")
    html = html.replace(
        '<link rel="stylesheet" href="/styles.css">',
        f"<style>\n{css}\n</style>",
    )
    html = html.replace(
        '<script src="/app.js" defer></script>',
        f"<script>\nwindow.addEventListener('DOMContentLoaded', () => {{\n{js}\n}});\n</script>",
    )
    return html


def create_app(host: str = DEFAULT_HOST) -> FastAPI:
    """Create the FastAPI application serving REST, SSE, MCP, and static web UI."""
    mcp_http_app = mcp.streamable_http_app(
        streamable_http_path="/mcp",
        host=host,
        transport_security=TransportSecuritySettings(
            enable_dns_rebinding_protection=False,
        ),
    )
    mcp_sse_app = mcp.sse_app(
        sse_path="/sse",
        message_path="/messages/",
        host=host,
        transport_security=TransportSecuritySettings(
            enable_dns_rebinding_protection=False,
        ),
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        async def _cleanup_loop() -> None:
            while True:
                await asyncio.sleep(300)
                room_store.cleanup_expired()

        cleanup_task = asyncio.create_task(_cleanup_loop())
        try:
            async with mcp.session_manager.run():
                yield
        finally:
            cleanup_task.cancel()
            try:
                await cleanup_task
            except asyncio.CancelledError:
                pass

    app = FastAPI(title="StudySketch", lifespan=lifespan)
    app.add_middleware(SecurityMiddleware)

    @app.get("/health")
    def health() -> dict[str, Any]:
        return {"status": "ok", "rooms": room_store.room_count()}

    @app.get("/favicon.ico", include_in_schema=False)
    def favicon() -> Response:
        svg = (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">'
            '<rect x="3" y="3" width="26" height="26" rx="7" fill="#fef08a" '
            'stroke="#1e293b" stroke-width="2.5"/>'
            '<path d="M9 19l5-7 4 4 5-6" fill="none" stroke="#1e293b" '
            'stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>'
            "</svg>"
        )
        return Response(
            content=svg,
            media_type="image/svg+xml",
            headers={"Cache-Control": "public, max-age=86400"},
        )

    @app.get("/api/rooms/{room_id}")
    def get_room(room_id: str) -> dict[str, Any]:
        try:
            clean_id = validate_room_id(room_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        payload = room_store.get_room(clean_id)
        if payload is None:
            raise HTTPException(status_code=404, detail="Room not found")
        return payload_to_dict(payload)

    @app.get("/api/rooms/{room_id}/stream")
    async def stream_room(room_id: str) -> StreamingResponse:
        try:
            clean_id = validate_room_id(room_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        stream = room_store.subscribe(clean_id)
        try:
            first_chunk = await anext(stream)
        except RoomCapacityError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except StopAsyncIteration:
            first_chunk = None

        async def event_stream():
            if first_chunk is not None:
                yield first_chunk
            async for chunk in stream:
                yield chunk

        return StreamingResponse(
            event_stream(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    app.router.routes.extend(mcp_http_app.routes)
    app.router.routes.extend(mcp_sse_app.routes)
    app.mount("/", StaticFiles(directory=str(WEB_DIR), html=True), name="web")
    return app


def main() -> None:
    parser = argparse.ArgumentParser(description="StudySketch unified MCP + web server")
    parser.add_argument(
        "--transport",
        choices=["stdio", "http"],
        default="stdio",
        help="Transport mode (default: stdio)",
    )
    parser.add_argument(
        "--host",
        default=DEFAULT_HOST,
        help=f"HTTP bind host (default: {DEFAULT_HOST})",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=DEFAULT_PORT,
        help=f"HTTP bind port (default: {DEFAULT_PORT})",
    )
    args = parser.parse_args()

    if args.transport == "stdio":
        mcp.run(transport="stdio")
    else:
        app = create_app(host=args.host)
        uvicorn.run(app, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()
