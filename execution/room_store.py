"""In-memory TTL room state and async SSE broadcaster for StudySketch."""

from __future__ import annotations

import asyncio
import json
import sys
import threading
import time
from collections.abc import AsyncGenerator
from dataclasses import dataclass, field
from pathlib import Path

_REPO_ROOT = str(Path(__file__).resolve().parent.parent)
if _REPO_ROOT not in sys.path:
    sys.path.insert(0, _REPO_ROOT)

from execution.schema_validator import (
    Node,
    SketchPatch,
    SketchPayload,
    filter_valid_edges,
    payload_to_dict,
    validate_room_id,
)

Subscriber = tuple[asyncio.AbstractEventLoop, asyncio.Queue[str]]


class RoomCapacityError(RuntimeError):
    """Raised when room or subscriber limits are reached."""


@dataclass
class RoomState:
    """Live diagram state and connected SSE subscriber queues for a room."""

    payload: SketchPayload | None = None
    updated_at: float = field(default_factory=time.monotonic)
    subscribers: set[Subscriber] = field(default_factory=set)


class RoomStore:
    """Thread/async-safe in-memory store for live StudySketch rooms."""

    def __init__(
        self,
        ttl_seconds: int = 7200,
        max_rooms: int = 500,
        max_subscribers_per_room: int = 50,
        queue_maxsize: int = 64,
    ) -> None:
        self.ttl_seconds = max(1, int(ttl_seconds))
        self.max_rooms = max(1, int(max_rooms))
        self.max_subscribers_per_room = max(1, int(max_subscribers_per_room))
        self.queue_maxsize = max(1, int(queue_maxsize))
        self._rooms: dict[str, RoomState] = {}
        self._lock = threading.RLock()

    def _evict_if_full(self, room_id: str) -> None:
        if room_id in self._rooms or len(self._rooms) < self.max_rooms:
            return
        self.cleanup_expired()
        if len(self._rooms) < self.max_rooms:
            return
        idle_rooms = [
            (rid, st.updated_at)
            for rid, st in self._rooms.items()
            if not st.subscribers
        ]
        if idle_rooms:
            oldest_rid = min(idle_rooms, key=lambda item: item[1])[0]
            del self._rooms[oldest_rid]
            return
        raise RoomCapacityError("Server room capacity reached; try again later")

    def _get_or_create_state(self, room_id: str) -> RoomState:
        self._evict_if_full(room_id)
        state = self._rooms.get(room_id)
        if state is None:
            state = RoomState()
            self._rooms[room_id] = state
        return state

    @staticmethod
    def _enqueue_message(queue: asyncio.Queue[str], message: str) -> None:
        if queue.full():
            try:
                queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            queue.put_nowait(message)
        except asyncio.QueueFull:
            pass

    def _broadcast(self, state: RoomState, payload: SketchPayload) -> None:
        message = f"data: {json.dumps(payload_to_dict(payload), separators=(',', ':'))}\n\n"
        try:
            running_loop = asyncio.get_running_loop()
        except RuntimeError:
            running_loop = None

        for loop, queue in list(state.subscribers):
            if loop.is_closed():
                continue
            if running_loop is loop:
                self._enqueue_message(queue, message)
            else:
                loop.call_soon_threadsafe(self._enqueue_message, queue, message)

    def set_room(self, room_id: str, payload: SketchPayload) -> SketchPayload:
        """Replace a room's diagram payload and broadcast to all SSE subscribers."""
        clean_id = validate_room_id(room_id)
        with self._lock:
            self.cleanup_expired()
            state = self._get_or_create_state(clean_id)
            state.payload = payload
            state.updated_at = time.monotonic()
            self._broadcast(state, payload)
            return payload

    def apply_patch(self, room_id: str, patch: SketchPatch) -> SketchPayload:
        """Apply incremental node/edge changes to a room and broadcast update."""
        clean_id = validate_room_id(room_id)
        with self._lock:
            self.cleanup_expired()
            state = self._get_or_create_state(clean_id)
            current = state.payload
            remove_set = set(patch.remove_ids)

            nodes_by_id: dict[str, Node] = {}
            if current is not None:
                for node in current.nodes:
                    if node.id not in remove_set:
                        nodes_by_id[node.id] = node

            for node in patch.add_nodes:
                if node.id not in remove_set:
                    nodes_by_id[node.id] = node

            if not nodes_by_id:
                raise ValueError(f"Room '{clean_id}' has no remaining nodes after patch")

            valid_ids = set(nodes_by_id.keys())
            merged_edges = []
            seen_edges: set[tuple[str, str, str]] = set()

            existing_edges = current.edges if current is not None else []
            for edge in [*existing_edges, *patch.add_edges]:
                edge_key_id = f"{edge.from_node}->{edge.to}"
                if (
                    edge.from_node in remove_set
                    or edge.to in remove_set
                    or edge_key_id in remove_set
                ):
                    continue
                sig = (edge.from_node, edge.to, edge.label)
                if sig in seen_edges:
                    continue
                seen_edges.add(sig)
                merged_edges.append(edge)

            cleaned_edges = filter_valid_edges(merged_edges, valid_ids)
            updated = SketchPayload(
                dir=current.dir if current is not None else "LR",
                nodes=list(nodes_by_id.values()),
                edges=cleaned_edges,
            )
            state.payload = updated
            state.updated_at = time.monotonic()
            self._broadcast(state, updated)
            return updated

    def get_room(self, room_id: str) -> SketchPayload | None:
        """Return the current payload for a room, or None if missing/expired."""
        clean_id = validate_room_id(room_id)
        with self._lock:
            self.cleanup_expired()
            state = self._rooms.get(clean_id)
            if state is None:
                return None
            return state.payload

    def room_count(self) -> int:
        """Return the number of active rooms containing a diagram."""
        with self._lock:
            self.cleanup_expired()
            return sum(1 for state in self._rooms.values() if state.payload is not None)

    def cleanup_expired(self) -> int:
        """Remove rooms idle longer than ttl_seconds without active subscribers."""
        now = time.monotonic()
        with self._lock:
            expired = [
                rid
                for rid, state in self._rooms.items()
                if (now - state.updated_at) > self.ttl_seconds and not state.subscribers
            ]
            for rid in expired:
                del self._rooms[rid]
            return len(expired)

    async def subscribe(self, room_id: str) -> AsyncGenerator[str, None]:
        """Yield SSE events for a room with 20s keepalive comments."""
        clean_id = validate_room_id(room_id)
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[str] = asyncio.Queue(maxsize=self.queue_maxsize)
        sub: Subscriber = (loop, queue)

        with self._lock:
            state = self._get_or_create_state(clean_id)
            if len(state.subscribers) >= self.max_subscribers_per_room:
                raise RoomCapacityError("Room subscriber limit reached")
            state.subscribers.add(sub)
            initial_payload = state.payload

        try:
            yield ": connected\n\n"
            if initial_payload is not None:
                initial = json.dumps(payload_to_dict(initial_payload), separators=(",", ":"))
                yield f"data: {initial}\n\n"
            while True:
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=20.0)
                    yield event
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            with self._lock:
                state = self._rooms.get(clean_id)
                if state is not None:
                    state.subscribers.discard(sub)
                    if state.payload is None and not state.subscribers:
                        self._rooms.pop(clean_id, None)
