"""Deterministic schema validation and zlib/base64url codec for StudySketch."""

from __future__ import annotations

import argparse
import base64
import json
import logging
import re
import zlib
from pathlib import Path
from typing import Any, Literal
from urllib.parse import quote

from pydantic import BaseModel, ConfigDict, Field, field_validator

logger = logging.getLogger(__name__)

HEX_COLOR_RE = re.compile(r"^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")
ROOM_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
MAX_TOKEN_CHARS = 32768
MAX_DECOMPRESSED_BYTES = 65536
ShapeType = Literal["box", "circle", "diamond", "pill"]
DirectionType = Literal["LR", "TB"]


def validate_room_id(value: Any) -> str:
    """Validate and normalize a live room identifier."""
    text = str(value).strip()
    if not ROOM_ID_RE.match(text):
        raise ValueError(
            "room_id must be 1-64 characters of letters, digits, '.', '_', or '-'"
        )
    return text


class Node(BaseModel):
    """A single diagram node in the StudySketch micro-schema."""

    id: str = Field(min_length=1, max_length=64)
    label: str = Field(min_length=1, max_length=60)
    shape: ShapeType = "box"
    color: str = "#eef2ff"

    @field_validator("id", mode="before")
    @classmethod
    def _clean_id(cls, value: Any) -> str:
        text = str(value).strip()
        if not text:
            raise ValueError("Node id must be a non-empty string")
        if len(text) > 64:
            raise ValueError("Node id must be at most 64 characters")
        return text

    @field_validator("label", mode="before")
    @classmethod
    def _clean_label(cls, value: Any) -> str:
        text = str(value).strip()
        if not text:
            raise ValueError("Node label must be a non-empty string")
        if len(text) > 60:
            text = text[:60].rstrip()
        return text

    @field_validator("shape", mode="before")
    @classmethod
    def _default_shape(cls, value: Any) -> str:
        if value is None or value == "":
            return "box"
        return str(value).strip().lower()

    @field_validator("color", mode="before")
    @classmethod
    def _validate_color(cls, value: Any) -> str:
        if value is None or value == "":
            return "#eef2ff"
        text = str(value).strip()
        if not HEX_COLOR_RE.match(text):
            raise ValueError(f"Invalid hex color '{text}'; expected #rgb or #rrggbb")
        return text


class Edge(BaseModel):
    """A directed edge between two node IDs."""

    model_config = ConfigDict(populate_by_name=True)

    from_node: str = Field(alias="from", min_length=1, max_length=64)
    to: str = Field(min_length=1, max_length=64)
    label: str = Field(default="", max_length=30)

    @field_validator("from_node", "to", mode="before")
    @classmethod
    def _clean_endpoint(cls, value: Any) -> str:
        text = str(value).strip()
        if not text:
            raise ValueError("Edge endpoint id must be non-empty")
        if len(text) > 64:
            raise ValueError("Edge endpoint id must be at most 64 characters")
        return text

    @field_validator("label", mode="before")
    @classmethod
    def _clean_edge_label(cls, value: Any) -> str:
        if value is None:
            return ""
        text = str(value).strip()
        if len(text) > 30:
            text = text[:30].rstrip()
        return text


class SketchPayload(BaseModel):
    """Full StudySketch diagram payload."""

    model_config = ConfigDict(populate_by_name=True)

    dir: DirectionType = "LR"
    nodes: list[Node] = Field(min_length=1, max_length=60)
    edges: list[Edge] = Field(default_factory=list, max_length=120)

    @field_validator("dir", mode="before")
    @classmethod
    def _normalize_dir(cls, value: Any) -> str:
        if value is None or value == "":
            return "LR"
        text = str(value).strip().upper()
        if text not in ("LR", "TB"):
            raise ValueError(f"Invalid direction '{value}'; expected 'LR' or 'TB'")
        return text


class SketchPatch(BaseModel):
    """Incremental patch applied to a live StudySketch room."""

    model_config = ConfigDict(populate_by_name=True)

    room_id: str = Field(min_length=1, max_length=64)
    add_nodes: list[Node] = Field(default_factory=list, max_length=60)
    add_edges: list[Edge] = Field(default_factory=list, max_length=120)
    remove_ids: list[str] = Field(default_factory=list, max_length=120)

    @field_validator("room_id", mode="before")
    @classmethod
    def _clean_room_id(cls, value: Any) -> str:
        return validate_room_id(value)

    @field_validator("add_nodes", "add_edges", "remove_ids", mode="before")
    @classmethod
    def _none_to_empty(cls, value: Any) -> list[Any]:
        return [] if value is None else value


def _dedupe_nodes(raw_nodes: list[Any]) -> list[Node]:
    """Validate nodes and deduplicate by ID (last write wins)."""
    ordered_by_id: dict[str, Node] = {}
    for raw in raw_nodes:
        node = raw if isinstance(raw, Node) else Node.model_validate(raw)
        if node.id in ordered_by_id:
            logger.warning("Duplicate node id '%s'; keeping latest definition", node.id)
            del ordered_by_id[node.id]
        ordered_by_id[node.id] = node
    return list(ordered_by_id.values())


def filter_valid_edges(raw_edges: list[Any], valid_node_ids: set[str]) -> list[Edge]:
    """Validate edges and drop any referencing missing node IDs."""
    cleaned: list[Edge] = []
    for raw in raw_edges:
        edge = raw if isinstance(raw, Edge) else Edge.model_validate(raw)
        if edge.from_node not in valid_node_ids or edge.to not in valid_node_ids:
            logger.warning(
                "Dropping orphan edge '%s' -> '%s' (missing node id)",
                edge.from_node,
                edge.to,
            )
            continue
        cleaned.append(edge)
    return cleaned


def validate_and_clean(data: dict[str, Any]) -> SketchPayload:
    """Validate raw diagram dict, deduplicate nodes, and prune orphan edges."""
    if not isinstance(data, dict):
        raise ValueError("Diagram payload must be a JSON object")

    raw_nodes = data.get("nodes")
    if not isinstance(raw_nodes, list) or not raw_nodes:
        raise ValueError("Diagram must contain between 1 and 60 nodes")

    deduped_nodes = _dedupe_nodes(raw_nodes)
    valid_ids = {node.id for node in deduped_nodes}
    raw_edges = data.get("edges") or []
    cleaned_edges = filter_valid_edges(raw_edges, valid_ids)

    return SketchPayload(
        dir=data.get("dir", "LR"),
        nodes=deduped_nodes,
        edges=cleaned_edges,
    )


def payload_to_dict(payload: SketchPayload, *, exclude_defaults: bool = False) -> dict[str, Any]:
    """Serialize SketchPayload using 'from' alias for edges."""
    return payload.model_dump(by_alias=True, exclude_defaults=exclude_defaults)


def encode_payload(payload: SketchPayload) -> str:
    """Compress and URL-safe base64-encode a SketchPayload without '=' padding."""
    raw_json = json.dumps(
        payload_to_dict(payload, exclude_defaults=True),
        separators=(",", ":"),
        ensure_ascii=False,
    )
    compressed = zlib.compress(raw_json.encode("utf-8"), level=9)
    return base64.urlsafe_b64encode(compressed).decode("ascii").rstrip("=")


def decode_payload(token: str) -> SketchPayload:
    """Decode a '#d=' token back into a validated SketchPayload."""
    cleaned_token = token.strip()
    if cleaned_token.startswith("#d="):
        cleaned_token = cleaned_token[3:]
    elif cleaned_token.startswith("d="):
        cleaned_token = cleaned_token[2:]

    if not cleaned_token or len(cleaned_token) > MAX_TOKEN_CHARS:
        raise ValueError("Diagram token is empty or exceeds maximum allowed length")

    padded = cleaned_token + "=" * ((-len(cleaned_token)) % 4)
    compressed = base64.urlsafe_b64decode(padded.encode("ascii"))
    decomp = zlib.decompressobj()
    raw_bytes = decomp.decompress(compressed, MAX_DECOMPRESSED_BYTES + 1)
    if len(raw_bytes) > MAX_DECOMPRESSED_BYTES or decomp.unconsumed_tail or not decomp.eof:
        raise ValueError("Diagram payload exceeds maximum allowed decompressed size")
    raw_json = raw_bytes.decode("utf-8")
    data = json.loads(raw_json)
    return validate_and_clean(data)


def build_board_url(
    board_url: str,
    payload: SketchPayload | None = None,
    room_id: str | None = None,
) -> str:
    """Build a StudySketch URL for either a live room or a stateless '#d=' hash."""
    base = board_url.rstrip("/")
    if room_id:
        return f"{base}/?room={quote(room_id, safe='-_')}"
    if payload is None:
        raise ValueError("Either payload or room_id must be provided")
    return f"{base}/#d={encode_payload(payload)}"


def _run_self_test() -> None:
    """Execute deterministic schema, orphan-edge, and token-budget checks."""
    sample_data = {
        "dir": "LR",
        "nodes": [
            {"id": "1", "label": "Sunlight", "shape": "circle", "color": "#fef08a"},
            {"id": "2", "label": "Chloroplast", "color": "#bbf7d0"},
            {"id": "3", "label": "ATP"},
            {"id": "4", "label": "Calvin"},
            {"id": "5", "label": "Glucose", "shape": "pill", "color": "#bfdbfe"},
        ],
        "edges": [
            {"from": "1", "to": "2", "label": "energy"},
            {"from": "2", "to": "3"},
            {"from": "3", "to": "4"},
            {"from": "4", "to": "5", "label": "makes"},
        ],
    }

    root = Path(__file__).resolve().parent.parent
    sample_path = root / ".tmp" / "sample_payloads" / "photosynthesis.json"
    sample_path.parent.mkdir(parents=True, exist_ok=True)
    sample_path.write_text(json.dumps(sample_data, indent=2) + "\n", encoding="utf-8")

    payload = validate_and_clean(sample_data)
    token = encode_payload(payload)
    decoded = decode_payload(token)

    assert payload_to_dict(decoded) == payload_to_dict(payload), "Round-trip mismatch"
    assert len(token) < 250, f"Token too long ({len(token)} chars >= 250)"

    dirty_data = {
        "dir": "TB",
        "nodes": [
            {"id": "a", "label": "Old A"},
            {"id": "a", "label": "Start"},
            {"id": "b", "label": "End"},
        ],
        "edges": [
            {"from": "a", "to": "b", "label": "valid"},
            {"from": "a", "to": "missing", "label": "orphan"},
        ],
    }
    cleaned = validate_and_clean(dirty_data)
    assert len(cleaned.nodes) == 2 and cleaned.nodes[0].label == "Start"
    assert len(cleaned.edges) == 1 and cleaned.edges[0].to == "b"

    stateless_url = build_board_url("http://localhost:8000", payload=payload)
    room_url = build_board_url("http://localhost:8000", room_id="bio-101")
    assert stateless_url.startswith("http://localhost:8000/#d=")
    assert room_url == "http://localhost:8000/?room=bio-101"

    print(
        f"schema_validator self-test passed: 5-node token length={len(token)} chars (<250), "
        f"saved {sample_path.relative_to(root)}"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="StudySketch schema validator and codec")
    parser.add_argument("--self-test", action="store_true", help="Run deterministic self-test")
    args = parser.parse_args()
    if args.self_test:
        _run_self_test()
    else:
        parser.print_help()


if __name__ == "__main__":
    main()
