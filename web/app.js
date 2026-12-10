(() => {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const DEMO_DIAGRAM = {
    dir: "LR",
    nodes: [
      { id: "1", label: "Sunlight", shape: "circle", color: "#fef08a" },
      { id: "2", label: "Chloroplast", shape: "box", color: "#bbf7d0" },
      { id: "3", label: "ATP + NADPH", shape: "box", color: "#ddd6fe" },
      { id: "4", label: "Calvin Cycle", shape: "diamond", color: "#fecaca" },
      { id: "5", label: "Glucose + O2", shape: "pill", color: "#bfdbfe" },
    ],
    edges: [
      { from: "1", to: "2", label: "energy" },
      { from: "2", to: "3", label: "absorbs" },
      { from: "3", to: "4", label: "powers" },
      { from: "4", to: "5", label: "produces" },
    ],
  };

  const board = document.getElementById("board");
  const btnDir = document.getElementById("btn-dir");
  const btnFit = document.getElementById("btn-fit");
  const btnSvg = document.getElementById("btn-svg");
  const btnPng = document.getElementById("btn-png");
  const btnConnect = document.getElementById("btn-connect");
  const btnDemo = document.getElementById("btn-demo");
  const connectDialog = document.getElementById("connect-dialog");
  const cfgMcpUrl = document.getElementById("cfg-mcp-url");
  const cfgSseUrl = document.getElementById("cfg-sse-url");
  const cfgGeminiJson = document.getElementById("cfg-gemini-json");
  const cfgWebPrompt = document.getElementById("cfg-web-prompt");
  const copyBtns = Array.from(document.querySelectorAll(".copy-btn"));
  const emptyState = document.getElementById("empty-state");
  const roomStatus = document.getElementById("room-status");
  const errorBanner = document.getElementById("error-banner");
  const uiStatus = document.getElementById("ui-status");
  const inlineEditor = document.getElementById("inline-editor");

  const drawToolbar = document.getElementById("draw-toolbar");
  const toolLockBtn = document.getElementById("tool-lock");
  const toolBtns = Array.from(document.querySelectorAll("[data-tool]"));
  const moreToolsBtn = document.getElementById("btn-more-tools");
  const moreToolsMenu = document.getElementById("more-tools-menu");
  const swatchBtns = Array.from(document.querySelectorAll(".swatch-btn"));
  const menuUndo = document.getElementById("menu-undo");
  const menuRedo = document.getElementById("menu-redo");
  const menuCopyLink = document.getElementById("menu-copy-link");
  const menuRelayout = document.getElementById("menu-relayout");
  const menuClear = document.getElementById("menu-clear");

  const SINGLE_USE_TOOLS = new Set(["box", "diamond", "circle", "arrow", "line", "text", "note"]);
  const KEY_TO_TOOL = {
    h: "hand",
    v: "select",
    r: "box",
    d: "diamond",
    o: "circle",
    a: "arrow",
    l: "line",
    p: "pen",
    t: "text",
    n: "note",
    e: "eraser",
  };

  const state = {
    diagram: null,
    nodesById: new Map(),
    edges: [],
    manualPositions: new Map(),
    customSizes: new Map(),
    annotations: [],
    selected: null,
    activeTool: "select",
    toolLocked: false,
    activeColor: "#eef2ff",
    history: [],
    redoStack: [],
    viewBox: { x: 0, y: 0, w: 1200, h: 800 },
    dragNodeId: null,
    dragAnnotationId: null,
    dragOffset: { x: 0, y: 0 },
    dragMoved: false,
    isPanning: false,
    spacePressed: false,
    panStartClient: { x: 0, y: 0 },
    panStartViewBox: { x: 0, y: 0 },
    draft: null,
    editingTarget: null,
    nextIdCounter: 1,
    eventSource: null,
    reconnectTimer: null,
    roomId: null,
  };

  function seedFor(text) {
    let hash = 2166136261;
    const str = String(text);
    for (let i = 0; i < str.length; i += 1) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0) % 2147483647 || 1;
  }

  function announce(message) {
    if (!uiStatus) return;
    uiStatus.textContent = "";
    requestAnimationFrame(() => {
      uiStatus.textContent = message;
    });
  }

  function showError(message, isWarning = false) {
    errorBanner.textContent = message;
    errorBanner.classList.toggle("is-warning", Boolean(isWarning));
    errorBanner.hidden = false;
  }

  function clearError() {
    errorBanner.hidden = true;
    errorBanner.textContent = "";
    errorBanner.classList.remove("is-warning");
  }

  function setStatus(roomId, connected) {
    roomStatus.hidden = false;
    if (connected) {
      roomStatus.textContent = `● Live: ${roomId}`;
      roomStatus.classList.remove("is-reconnecting");
    } else {
      roomStatus.textContent = `○ Reconnecting...`;
      roomStatus.classList.add("is-reconnecting");
    }
  }

  function hasAnyContent() {
    return (state.diagram && state.diagram.nodes.length > 0) || state.annotations.length > 0;
  }

  function syncEmptyState() {
    emptyState.hidden = hasAnyContent() || Boolean(state.roomId);
  }

  function cloneSnapshot() {
    return {
      diagram: state.diagram
        ? {
            dir: state.diagram.dir,
            nodes: state.diagram.nodes.map((n) => ({ ...n })),
            edges: state.diagram.edges.map((e) => ({ ...e })),
          }
        : null,
      manualPositions: Array.from(state.manualPositions.entries()).map(([k, v]) => [k, { ...v }]),
      customSizes: Array.from(state.customSizes.entries()).map(([k, v]) => [k, { ...v }]),
      annotations: state.annotations.map((a) => ({
        ...a,
        points: Array.isArray(a.points) ? a.points.map((p) => ({ ...p })) : undefined,
      })),
    };
  }

  function restoreSnapshot(snap) {
    state.diagram = snap.diagram
      ? {
          dir: snap.diagram.dir,
          nodes: snap.diagram.nodes.map((n) => ({ ...n })),
          edges: snap.diagram.edges.map((e) => ({ ...e })),
        }
      : null;
    state.manualPositions = new Map(snap.manualPositions.map(([k, v]) => [k, { ...v }]));
    state.customSizes = new Map(snap.customSizes.map(([k, v]) => [k, { ...v }]));
    state.annotations = snap.annotations.map((a) => ({
      ...a,
      points: Array.isArray(a.points) ? a.points.map((p) => ({ ...p })) : undefined,
    }));
    state.selected = null;
    if (state.diagram && state.diagram.nodes.length > 0) {
      computeLayout(state.diagram, true);
    } else {
      state.nodesById = new Map();
      state.edges = [];
    }
    drawBoard();
    syncEmptyState();
    updateHistoryButtons();
  }

  function pushHistory() {
    state.history.push(cloneSnapshot());
    if (state.history.length > 50) {
      state.history.shift();
    }
    state.redoStack = [];
    updateHistoryButtons();
  }

  function updateHistoryButtons() {
    if (menuUndo) menuUndo.setAttribute("aria-disabled", state.history.length ? "false" : "true");
    if (menuRedo) menuRedo.setAttribute("aria-disabled", state.redoStack.length ? "false" : "true");
  }

  function undo() {
    if (!state.history.length) return;
    state.redoStack.push(cloneSnapshot());
    const prev = state.history.pop();
    restoreSnapshot(prev);
    announce("Undone");
  }

  function redo() {
    if (!state.redoStack.length) return;
    state.history.push(cloneSnapshot());
    const next = state.redoStack.pop();
    restoreSnapshot(next);
    announce("Redone");
  }

  function setActiveTool(tool) {
    state.activeTool = tool;
    board.dataset.tool = tool;
    for (const btn of toolBtns) {
      btn.setAttribute("aria-pressed", btn.dataset.tool === tool ? "true" : "false");
    }
  }

  function nextId(prefix) {
    let candidate = `${prefix}${state.nextIdCounter++}`;
    while (
      state.nodesById.has(candidate) ||
      state.annotations.some((a) => a.id === candidate)
    ) {
      candidate = `${prefix}${state.nextIdCounter++}`;
    }
    return candidate;
  }

  function wrapLabel(text, maxChars = 18) {
    const clean = String(text || "").trim();
    if (!clean) return [""];
    const paragraphs = clean.split(/\r?\n/);
    const lines = [];
    for (const para of paragraphs) {
      const words = para.trim().split(/\s+/).filter(Boolean);
      if (words.length === 0) {
        lines.push("");
        continue;
      }
      let current = "";
      for (const word of words) {
        if (word.length > maxChars) {
          if (current) {
            lines.push(current);
            current = "";
          }
          for (let i = 0; i < word.length; i += maxChars) {
            lines.push(word.slice(i, i + maxChars));
          }
          continue;
        }
        const next = current ? `${current} ${word}` : word;
        if (next.length <= maxChars) {
          current = next;
        } else {
          lines.push(current);
          current = word;
        }
      }
      if (current) lines.push(current);
    }
    return lines.length ? lines : [""];
  }

  function measureNodeBox(node) {
    const lines = wrapLabel(node.label, 18);
    const maxLen = Math.max(...lines.map((l) => l.length), 4);
    const shape = (node.shape || "box").toLowerCase();
    let w = Math.max(112, maxLen * 9.5 + 34);
    let h = Math.max(54, lines.length * 21 + 26);
    if (shape === "diamond") {
      w = Math.max(142, w * 1.28);
      h = Math.max(88, h * 1.42);
    } else if (shape === "circle") {
      w = Math.max(118, w * 1.12);
      h = Math.max(72, h * 1.16);
    } else if (shape === "pill") {
      w = Math.max(124, w + 18);
    }
    const custom = state.customSizes.get(node.id);
    if (custom) {
      w = Math.max(w, custom.w);
      h = Math.max(h, custom.h);
    }
    return { w: Math.round(w), h: Math.round(h), lines };
  }

  const MAX_URL_PAYLOAD_CHARS = 32768;
  const MAX_INFLATED_CHARS = 65536;
  const MAX_NODES = 100;
  const MAX_EDGES = 250;
  const MAX_LABEL_CHARS = 120;
  const ROOM_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
  const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype", "toString", "valueOf"]);

  function normalizePayload(raw) {
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.nodes) || raw.nodes.length === 0) {
      throw new Error("Diagram payload must include a non-empty nodes array.");
    }
    const dir = String(raw.dir || "LR").toUpperCase() === "TB" ? "TB" : "LR";
    const nodeMap = new Map();
    for (const item of raw.nodes.slice(0, MAX_NODES)) {
      if (!item || !item.id) continue;
      const id = String(item.id).trim().slice(0, 64);
      if (!id || FORBIDDEN_KEYS.has(id)) continue;
      nodeMap.set(id, {
        id,
        label: String(item.label || id).trim().slice(0, MAX_LABEL_CHARS) || id,
        shape: ["box", "circle", "diamond", "pill"].includes(String(item.shape || "").toLowerCase())
          ? String(item.shape).toLowerCase()
          : "box",
        color: /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(String(item.color || ""))
          ? String(item.color)
          : "#eef2ff",
      });
    }
    const nodes = Array.from(nodeMap.values());
    if (nodes.length === 0) {
      throw new Error("Diagram payload has no valid nodes.");
    }
    const edges = [];
    for (const e of (Array.isArray(raw.edges) ? raw.edges : []).slice(0, MAX_EDGES)) {
      if (!e) continue;
      const from = String(e.from ?? e.from_node ?? "").trim().slice(0, 64);
      const to = String(e.to ?? "").trim().slice(0, 64);
      if (nodeMap.has(from) && nodeMap.has(to)) {
        edges.push({ from, to, label: String(e.label || "").trim().slice(0, 60) });
      }
    }
    return { dir, nodes, edges };
  }

  function extractJsonObjectsAfterKey(text, key) {
    const pattern = new RegExp(`"${key}"\\s*:\\s*\\[`);
    const match = pattern.exec(text);
    if (!match) return [];
    let i = match.index + match[0].length;
    const objects = [];
    let inString = false;
    let escaped = false;
    let depth = 0;
    let objStart = -1;

    for (; i < text.length; i += 1) {
      const ch = text[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
        continue;
      }
      if (ch === "{") {
        if (depth === 0) objStart = i;
        depth += 1;
      } else if (ch === "}") {
        if (depth > 0) {
          depth -= 1;
          if (depth === 0 && objStart !== -1) {
            try {
              objects.push(JSON.parse(text.slice(objStart, i + 1)));
            } catch {
              // Ignore malformed partial object
            }
            objStart = -1;
          }
        }
      } else if (ch === "]" && depth === 0) {
        break;
      }
    }
    return objects;
  }

  function parseQueryPayload(rawQ) {
    if (String(rawQ).length > MAX_URL_PAYLOAD_CHARS) {
      throw new Error("?q= diagram query exceeds maximum allowed length.");
    }
    const attempts = [rawQ];
    try {
      const decoded = decodeURIComponent(rawQ);
      if (decoded !== rawQ) attempts.push(decoded);
    } catch {
      // Ignore malformed URI sequence and fall through to recovery
    }

    for (const candidate of attempts) {
      try {
        return { payload: JSON.parse(candidate), truncated: false };
      } catch {
        // Continue
      }
    }

    for (const candidate of attempts) {
      const nodes = extractJsonObjectsAfterKey(candidate, "nodes");
      if (nodes.length > 0) {
        const dirMatch = /"dir"\s*:\s*"(TB|LR)"/i.exec(candidate);
        const edges = extractJsonObjectsAfterKey(candidate, "edges");
        return {
          payload: {
            dir: dirMatch ? dirMatch[1].toUpperCase() : "LR",
            nodes,
            edges,
          },
          truncated: true,
        };
      }
    }

    throw new Error("Invalid or truncated ?q= diagram JSON.");
  }

  function decodeHashPayload(hash) {
    const raw = hash.startsWith("#d=") ? hash.slice(3) : hash.slice(2);
    if (!raw || raw.length > MAX_URL_PAYLOAD_CHARS) {
      throw new Error("Diagram hash is empty or exceeds maximum allowed length.");
    }
    let b64 = raw.replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4 !== 0) {
      b64 += "=";
    }
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const jsonStr = window.pako.inflate(bytes, { to: "string" });
    if (typeof jsonStr !== "string" || jsonStr.length > MAX_INFLATED_CHARS) {
      throw new Error("Decompressed diagram exceeds maximum allowed size.");
    }
    return JSON.parse(jsonStr);
  }

  function encodeHashPayload(diagram) {
    const clean = {
      dir: diagram.dir || "LR",
      nodes: diagram.nodes.map((n) => ({
        id: n.id,
        label: n.label,
        shape: n.shape || "box",
        color: n.color || "#eef2ff",
      })),
      edges: diagram.edges.map((e) => ({
        from: e.from,
        to: e.to,
        ...(e.label ? { label: e.label } : {}),
      })),
    };
    const compressed = window.pako.deflate(JSON.stringify(clean));
    let binary = "";
    for (let i = 0; i < compressed.length; i += 1) {
      binary += String.fromCharCode(compressed[i]);
    }
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function computeLayout(diagram, preserveManual = true) {
    const g = new window.dagre.graphlib.Graph({ multigraph: true });
    g.setGraph({
      rankdir: diagram.dir || "LR",
      nodesep: 55,
      ranksep: 85,
      marginx: 60,
      marginy: 60,
    });
    g.setDefaultEdgeLabel(() => ({}));

    const measured = new Map();
    for (const node of diagram.nodes) {
      const box = measureNodeBox(node);
      measured.set(node.id, box);
      g.setNode(node.id, { width: box.w, height: box.h, label: node.label });
    }

    diagram.edges.forEach((edge, idx) => {
      g.setEdge(edge.from, edge.to, { label: edge.label || "" }, `e${idx}`);
    });

    window.dagre.layout(g);

    const nextNodes = new Map();
    for (const node of diagram.nodes) {
      const laid = g.node(node.id);
      const box = measured.get(node.id);
      const manual = preserveManual ? state.manualPositions.get(node.id) : null;
      nextNodes.set(node.id, {
        ...node,
        width: box.w,
        height: box.h,
        lines: box.lines,
        x: manual ? manual.x : laid.x,
        y: manual ? manual.y : laid.y,
        moved: Boolean(manual),
      });
    }

    const nextEdges = diagram.edges.map((edge, idx) => {
      const laidEdge = g.edge({ v: edge.from, w: edge.to, name: `e${idx}` });
      return {
        ...edge,
        index: idx,
        key: `${edge.from}->${edge.to}#${idx}`,
        points: laidEdge && Array.isArray(laidEdge.points) ? laidEdge.points : [],
      };
    });

    state.diagram = diagram;
    state.nodesById = nextNodes;
    state.edges = nextEdges;
  }

  function intersectBoundary(node, targetPoint) {
    const dx = targetPoint.x - node.x;
    const dy = targetPoint.y - node.y;
    if (dx === 0 && dy === 0) {
      return { x: node.x, y: node.y };
    }
    const hw = node.width / 2;
    const hh = node.height / 2;
    const shape = node.shape;

    if (shape === "circle") {
      const scale = 1 / Math.hypot(dx / hw, dy / hh);
      return { x: node.x + dx * scale, y: node.y + dy * scale };
    }
    if (shape === "diamond") {
      const scale = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh);
      return { x: node.x + dx * scale, y: node.y + dy * scale };
    }
    const scaleX = dx !== 0 ? hw / Math.abs(dx) : Infinity;
    const scaleY = dy !== 0 ? hh / Math.abs(dy) : Infinity;
    const scale = Math.min(scaleX, scaleY);
    return { x: node.x + dx * scale, y: node.y + dy * scale };
  }

  function pillPath(x, y, w, h) {
    const r = Math.min(h / 2, w / 2, 28);
    return [
      `M ${x + r} ${y}`,
      `L ${x + w - r} ${y}`,
      `A ${r} ${r} 0 0 1 ${x + w - r} ${y + h}`,
      `L ${x + r} ${y + h}`,
      `A ${r} ${r} 0 0 1 ${x + r} ${y}`,
      "Z",
    ].join(" ");
  }

  function createSvgEl(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v));
    }
    return el;
  }

  function drawArrowHead(rc, container, pPrev, pTip, seed, stroke = "#334155") {
    const angle = Math.atan2(pTip.y - pPrev.y, pTip.x - pPrev.x);
    const headLen = 11;
    const spread = Math.PI / 6.5;
    const leftWing = [
      pTip.x - headLen * Math.cos(angle - spread),
      pTip.y - headLen * Math.sin(angle - spread),
    ];
    const rightWing = [
      pTip.x - headLen * Math.cos(angle + spread),
      pTip.y - headLen * Math.sin(angle + spread),
    ];
    container.appendChild(
      rc.linearPath([leftWing, [pTip.x, pTip.y], rightWing], {
        stroke,
        strokeWidth: 2,
        roughness: 1.0,
        seed,
      })
    );
  }

  function getAnnotationBounds(item) {
    if (item.type === "line" || item.type === "arrow") {
      const minX = Math.min(item.x1, item.x2);
      const minY = Math.min(item.y1, item.y2);
      const maxX = Math.max(item.x1, item.x2);
      const maxY = Math.max(item.y1, item.y2);
      return { x: minX - 8, y: minY - 8, w: Math.max(16, maxX - minX + 16), h: Math.max(16, maxY - minY + 16) };
    }
    if (item.type === "pen") {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of item.points) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
      if (!Number.isFinite(minX)) return { x: 0, y: 0, w: 20, h: 20 };
      return { x: minX - 6, y: minY - 6, w: Math.max(16, maxX - minX + 12), h: Math.max(16, maxY - minY + 12) };
    }
    if (item.type === "text") {
      const lines = wrapLabel(item.text || "Text", 28);
      const maxLen = Math.max(...lines.map((l) => l.length), 4);
      const w = Math.max(60, maxLen * 9.5 + 18);
      const h = Math.max(28, lines.length * 22 + 12);
      return { x: item.x - w / 2, y: item.y - h / 2, w, h };
    }
    if (item.type === "note") {
      const w = item.w || 168;
      const h = item.h || 124;
      return { x: item.x - w / 2, y: item.y - h / 2, w, h };
    }
    return { x: 0, y: 0, w: 40, h: 40 };
  }

  function renderTextLines(parent, cx, cy, lines, lineHeight, className) {
    const startY = cy - ((lines.length - 1) * lineHeight) / 2 + 5;
    const textEl = createSvgEl("text", {
      x: cx,
      y: startY,
      "text-anchor": "middle",
      class: className,
    });
    lines.forEach((line, idx) => {
      const tspan = createSvgEl("tspan", {
        x: cx,
        dy: idx === 0 ? 0 : lineHeight,
      });
      tspan.textContent = line;
      textEl.appendChild(tspan);
    });
    parent.appendChild(textEl);
  }

  function deleteNodeById(nodeId) {
    if (!state.diagram) return;
    pushHistory();
    state.diagram.nodes = state.diagram.nodes.filter((n) => n.id !== nodeId);
    state.diagram.edges = state.diagram.edges.filter((e) => e.from !== nodeId && e.to !== nodeId);
    state.manualPositions.delete(nodeId);
    state.customSizes.delete(nodeId);
    if (state.selected && state.selected.kind === "node" && state.selected.id === nodeId) {
      state.selected = null;
    }
    if (state.diagram.nodes.length > 0) {
      computeLayout(state.diagram, true);
    } else {
      state.diagram = null;
      state.nodesById = new Map();
      state.edges = [];
    }
    drawBoard();
    syncEmptyState();
  }

  function deleteEdgeByIndex(index) {
    if (!state.diagram) return;
    pushHistory();
    state.diagram.edges.splice(index, 1);
    if (state.selected && state.selected.kind === "edge" && state.selected.id === index) {
      state.selected = null;
    }
    computeLayout(state.diagram, true);
    drawBoard();
  }

  function deleteAnnotationById(id) {
    pushHistory();
    state.annotations = state.annotations.filter((a) => a.id !== id);
    if (state.selected && state.selected.kind === "annotation" && state.selected.id === id) {
      state.selected = null;
    }
    drawBoard();
    syncEmptyState();
  }

  function deleteSelected() {
    if (!state.selected) return;
    const { kind, id } = state.selected;
    if (kind === "node") deleteNodeById(id);
    else if (kind === "edge") deleteEdgeByIndex(id);
    else if (kind === "annotation") deleteAnnotationById(id);
  }

  function drawAnnotationsLayer(rc, annotationsLayer) {
    for (const item of state.annotations) {
      const seed = seedFor(item.id);
      const g = createSvgEl("g", {
        class: "annotation-item",
        "data-annotation-id": item.id,
      });

      if (item.type === "line" || item.type === "arrow") {
        // Wide invisible hit target for easy selection/erasing
        g.appendChild(
          createSvgEl("line", {
            x1: item.x1,
            y1: item.y1,
            x2: item.x2,
            y2: item.y2,
            stroke: "transparent",
            "stroke-width": 14,
          })
        );
        g.appendChild(
          rc.line(item.x1, item.y1, item.x2, item.y2, {
            stroke: "#334155",
            strokeWidth: 2.1,
            roughness: 1.2,
            seed,
          })
        );
        if (item.type === "arrow") {
          drawArrowHead(rc, g, { x: item.x1, y: item.y1 }, { x: item.x2, y: item.y2 }, seed + 7);
        }
      } else if (item.type === "pen") {
        const pts = item.points.map((p) => [p.x, p.y]);
        if (pts.length >= 2) {
          g.appendChild(
            createSvgEl("polyline", {
              points: pts.map((p) => p.join(",")).join(" "),
              fill: "none",
              stroke: "transparent",
              "stroke-width": 14,
            })
          );
          g.appendChild(
            rc.curve(pts, {
              stroke: "#1e293b",
              strokeWidth: 2.4,
              roughness: 0.7,
              seed,
            })
          );
        }
      } else if (item.type === "text") {
        const b = getAnnotationBounds(item);
        g.appendChild(
          createSvgEl("rect", {
            x: b.x,
            y: b.y,
            width: b.w,
            height: b.h,
            fill: "transparent",
          })
        );
        const lines = wrapLabel(item.text || "Text", 28);
        renderTextLines(g, item.x, item.y, lines, 21, "annotation-label");
      } else if (item.type === "note") {
        const w = item.w || 168;
        const h = item.h || 124;
        const x = item.x - w / 2;
        const y = item.y - h / 2;
        const fold = 18;
        g.appendChild(
          rc.rectangle(x, y, w, h, {
            fill: item.color || "#fef08a",
            fillStyle: "solid",
            stroke: "#92400e",
            strokeWidth: 1.8,
            roughness: 1.1,
            seed,
          })
        );
        g.appendChild(
          rc.linearPath(
            [
              [x + w - fold, y],
              [x + w - fold, y + fold],
              [x + w, y + fold],
            ],
            { stroke: "#b45309", strokeWidth: 1.3, roughness: 0.9, seed: seed + 3 }
          )
        );
        const lines = wrapLabel(item.text || "Note", 18);
        renderTextLines(g, item.x, item.y, lines, 19, "node-label");
      }

      if (state.selected && state.selected.kind === "annotation" && state.selected.id === item.id) {
        const b = getAnnotationBounds(item);
        g.appendChild(
          createSvgEl("rect", {
            x: b.x - 5,
            y: b.y - 5,
            width: b.w + 10,
            height: b.h + 10,
            rx: 6,
            class: "selection-box",
          })
        );
      }

      g.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0 || state.spacePressed || state.activeTool === "hand") return;
        if (state.activeTool === "eraser") {
          ev.stopPropagation();
          deleteAnnotationById(item.id);
          return;
        }
        if (state.activeTool !== "select") return;
        ev.stopPropagation();
        state.selected = { kind: "annotation", id: item.id };
        const pt = clientToSvg(ev.clientX, ev.clientY);
        const anchor = item.type === "line" || item.type === "arrow"
          ? { x: item.x1, y: item.y1 }
          : item.type === "pen"
            ? item.points[0] || pt
            : { x: item.x, y: item.y };
        state.dragAnnotationId = item.id;
        state.dragMoved = false;
        state.dragOffset = { x: anchor.x - pt.x, y: anchor.y - pt.y };
        board.setPointerCapture(ev.pointerId);
        drawBoard();
      });

      g.addEventListener("dblclick", (ev) => {
        if (item.type !== "text" && item.type !== "note") return;
        ev.stopPropagation();
        openInlineEditor({ kind: "annotation", id: item.id });
      });

      annotationsLayer.appendChild(g);
    }
  }

  function drawDraftPreview(rc, previewLayer) {
    if (!state.draft) return;
    const d = state.draft;
    if (d.tool === "box" || d.tool === "diamond" || d.tool === "circle" || d.tool === "note") {
      const x = Math.min(d.start.x, d.curr.x);
      const y = Math.min(d.start.y, d.curr.y);
      const w = Math.max(4, Math.abs(d.curr.x - d.start.x));
      const h = Math.max(4, Math.abs(d.curr.y - d.start.y));
      previewLayer.appendChild(
        createSvgEl("rect", {
          x,
          y,
          width: w,
          height: h,
          rx: d.tool === "circle" ? w / 2 : 6,
          class: "selection-box",
        })
      );
    } else if (d.tool === "line" || d.tool === "arrow") {
      previewLayer.appendChild(
        rc.line(d.start.x, d.start.y, d.curr.x, d.curr.y, {
          stroke: "#3b82f6",
          strokeWidth: 2,
          roughness: 1.0,
          seed: 99,
        })
      );
      if (d.tool === "arrow") {
        drawArrowHead(rc, previewLayer, d.start, d.curr, 106, "#3b82f6");
      }
    } else if (d.tool === "pen" && d.points.length >= 2) {
      previewLayer.appendChild(
        rc.curve(
          d.points.map((p) => [p.x, p.y]),
          { stroke: "#1e293b", strokeWidth: 2.4, roughness: 0.7, seed: 77 }
        )
      );
    }
  }

  function drawBoard() {
    while (board.firstChild) {
      board.removeChild(board.firstChild);
    }
    if (!hasAnyContent() && !state.draft) return;

    const rc = window.rough.svg(board);
    const edgesLayer = createSvgEl("g", { class: "edges-layer" });
    const nodesLayer = createSvgEl("g", { class: "nodes-layer" });
    const annotationsLayer = createSvgEl("g", { class: "annotations-layer" });
    const previewLayer = createSvgEl("g", { class: "preview-layer" });

    for (const edge of state.edges) {
      const src = state.nodesById.get(edge.from);
      const dst = state.nodesById.get(edge.to);
      if (!src || !dst) continue;

      let pts;
      if (src.moved || dst.moved || edge.points.length < 2) {
        const start = intersectBoundary(src, dst);
        const end = intersectBoundary(dst, src);
        pts = [start, end];
      } else {
        pts = edge.points.map((p) => ({ x: p.x, y: p.y }));
        pts[0] = intersectBoundary(src, pts[1]);
        pts[pts.length - 1] = intersectBoundary(dst, pts[pts.length - 2]);
      }

      const seed = seedFor(edge.key);
      const linePairs = pts.map((p) => [p.x, p.y]);
      const isSelected = state.selected && state.selected.kind === "edge" && state.selected.id === edge.index;
      const strokeColor = isSelected ? "#2563eb" : "#334155";
      const edgeGroup = createSvgEl("g", { class: "edge-group", "data-edge-index": edge.index });

      edgeGroup.appendChild(
        createSvgEl("polyline", {
          points: linePairs.map((p) => p.join(",")).join(" "),
          fill: "none",
          stroke: "transparent",
          "stroke-width": 14,
        })
      );
      edgeGroup.appendChild(
        rc.linearPath(linePairs, {
          stroke: strokeColor,
          strokeWidth: isSelected ? 2.6 : 1.9,
          roughness: 1.2,
          seed,
        })
      );

      drawArrowHead(rc, edgeGroup, pts[pts.length - 2], pts[pts.length - 1], seed + 7, strokeColor);

      if (edge.label) {
        const midIdx = Math.floor(pts.length / 2);
        const mid =
          pts.length % 2 === 1
            ? pts[midIdx]
            : {
                x: (pts[midIdx - 1].x + pts[midIdx].x) / 2,
                y: (pts[midIdx - 1].y + pts[midIdx].y) / 2,
              };
        const pillW = Math.max(36, edge.label.length * 7.6 + 16);
        const pillH = 22;
        edgeGroup.appendChild(
          createSvgEl("rect", {
            x: mid.x - pillW / 2,
            y: mid.y - pillH / 2,
            width: pillW,
            height: pillH,
            rx: 8,
            ry: 8,
            fill: "#fdfdfb",
            stroke: isSelected ? "#3b82f6" : "#e2e8f0",
            "stroke-width": 1,
          })
        );
        const txt = createSvgEl("text", {
          x: mid.x,
          y: mid.y + 4,
          "text-anchor": "middle",
          class: "edge-label",
        });
        txt.textContent = edge.label;
        edgeGroup.appendChild(txt);
      }

      edgeGroup.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0 || state.spacePressed || state.activeTool === "hand") return;
        if (state.activeTool === "eraser") {
          ev.stopPropagation();
          deleteEdgeByIndex(edge.index);
          return;
        }
        if (state.activeTool !== "select") return;
        ev.stopPropagation();
        state.selected = { kind: "edge", id: edge.index };
        drawBoard();
      });

      edgeGroup.addEventListener("dblclick", (ev) => {
        ev.stopPropagation();
        openInlineEditor({ kind: "edge", id: edge.index });
      });

      edgesLayer.appendChild(edgeGroup);
    }

    for (const node of state.nodesById.values()) {
      const x = node.x - node.width / 2;
      const y = node.y - node.height / 2;
      const w = node.width;
      const h = node.height;
      const opts = {
        fill: node.color || "#eef2ff",
        fillStyle: "hachure",
        fillWeight: 1.25,
        hachureGap: 6.5,
        stroke: "#1e293b",
        strokeWidth: 2,
        roughness: 1.5,
        seed: seedFor(node.id),
      };

      const g = createSvgEl("g", {
        class: "node-group",
        "data-node-id": node.id,
      });

      let shapeEl;
      if (node.shape === "circle") {
        shapeEl = rc.ellipse(node.x, node.y, w, h, opts);
      } else if (node.shape === "diamond") {
        shapeEl = rc.polygon(
          [
            [node.x, y],
            [x + w, node.y],
            [node.x, y + h],
            [x, node.y],
          ],
          opts
        );
      } else if (node.shape === "pill") {
        shapeEl = rc.path(pillPath(x, y, w, h), opts);
      } else {
        shapeEl = rc.rectangle(x, y, w, h, opts);
      }
      g.appendChild(shapeEl);

      renderTextLines(g, node.x, node.y, node.lines, 19, "node-label");

      if (state.selected && state.selected.kind === "node" && state.selected.id === node.id) {
        g.appendChild(
          createSvgEl("rect", {
            x: x - 6,
            y: y - 6,
            width: w + 12,
            height: h + 12,
            rx: 8,
            class: "selection-box",
          })
        );
      }

      g.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0 || state.spacePressed || state.activeTool === "hand") return;
        if (state.activeTool === "eraser") {
          ev.stopPropagation();
          deleteNodeById(node.id);
          return;
        }
        if (state.activeTool === "arrow") {
          // Let board pointerdown start an arrow starting from this node
          return;
        }
        if (state.activeTool !== "select") return;
        ev.stopPropagation();
        const pt = clientToSvg(ev.clientX, ev.clientY);
        state.selected = { kind: "node", id: node.id };
        state.dragNodeId = node.id;
        state.dragMoved = false;
        state.dragOffset = { x: node.x - pt.x, y: node.y - pt.y };
        board.setPointerCapture(ev.pointerId);
        drawBoard();
      });

      g.addEventListener("dblclick", (ev) => {
        ev.stopPropagation();
        openInlineEditor({ kind: "node", id: node.id });
      });

      nodesLayer.appendChild(g);
    }

    drawAnnotationsLayer(rc, annotationsLayer);
    drawDraftPreview(rc, previewLayer);

    board.appendChild(edgesLayer);
    board.appendChild(nodesLayer);
    board.appendChild(annotationsLayer);
    board.appendChild(previewLayer);
  }

  function applyViewBox() {
    const { x, y, w, h } = state.viewBox;
    board.setAttribute("viewBox", `${x} ${y} ${w} ${h}`);
  }

  function getDiagramBounds() {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const node of state.nodesById.values()) {
      minX = Math.min(minX, node.x - node.width / 2);
      minY = Math.min(minY, node.y - node.height / 2);
      maxX = Math.max(maxX, node.x + node.width / 2);
      maxY = Math.max(maxY, node.y + node.height / 2);
    }
    for (const item of state.annotations) {
      const b = getAnnotationBounds(item);
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.w);
      maxY = Math.max(maxY, b.y + b.h);
    }
    if (!Number.isFinite(minX)) {
      return { x: 0, y: 0, w: 800, h: 600 };
    }
    const pad = 70;
    return {
      x: minX - pad,
      y: minY - pad,
      w: Math.max(120, maxX - minX + pad * 2),
      h: Math.max(120, maxY - minY + pad * 2),
    };
  }

  function fitView() {
    if (!hasAnyContent()) return;
    const bounds = getDiagramBounds();
    const rect = board.getBoundingClientRect();
    const aspect = rect.width && rect.height ? rect.width / rect.height : 16 / 10;
    let vbW = bounds.w;
    let vbH = bounds.h;
    if (vbW / vbH < aspect) {
      vbW = vbH * aspect;
    } else {
      vbH = vbW / aspect;
    }
    state.viewBox = {
      x: bounds.x - (vbW - bounds.w) / 2,
      y: bounds.y - (vbH - bounds.h) / 2,
      w: vbW,
      h: vbH,
    };
    applyViewBox();
  }

  function clientToSvg(clientX, clientY) {
    const rect = board.getBoundingClientRect();
    const rx = rect.width ? (clientX - rect.left) / rect.width : 0;
    const ry = rect.height ? (clientY - rect.top) / rect.height : 0;
    return {
      x: state.viewBox.x + rx * state.viewBox.w,
      y: state.viewBox.y + ry * state.viewBox.h,
    };
  }

  function svgToClient(svgX, svgY) {
    const rect = board.getBoundingClientRect();
    const rx = state.viewBox.w ? (svgX - state.viewBox.x) / state.viewBox.w : 0.5;
    const ry = state.viewBox.h ? (svgY - state.viewBox.y) / state.viewBox.h : 0.5;
    return {
      x: rect.left + rx * rect.width,
      y: rect.top + ry * rect.height,
    };
  }

  function findNodeAt(pt) {
    const nodes = Array.from(state.nodesById.values()).reverse();
    for (const n of nodes) {
      if (
        pt.x >= n.x - n.width / 2 &&
        pt.x <= n.x + n.width / 2 &&
        pt.y >= n.y - n.height / 2 &&
        pt.y <= n.y + n.height / 2
      ) {
        return n;
      }
    }
    return null;
  }

  function openInlineEditor(target) {
    let svgPos = { x: state.viewBox.x + state.viewBox.w / 2, y: state.viewBox.y + state.viewBox.h / 2 };
    let initialText = "";

    if (target.kind === "node") {
      const node = state.nodesById.get(target.id);
      if (!node) return;
      svgPos = { x: node.x, y: node.y };
      initialText = node.label;
    } else if (target.kind === "edge") {
      const edge = state.edges[target.id];
      if (!edge) return;
      const src = state.nodesById.get(edge.from);
      const dst = state.nodesById.get(edge.to);
      if (!src || !dst) return;
      svgPos = { x: (src.x + dst.x) / 2, y: (src.y + dst.y) / 2 };
      initialText = edge.label || "";
    } else if (target.kind === "annotation") {
      const item = state.annotations.find((a) => a.id === target.id);
      if (!item) return;
      svgPos = { x: item.x, y: item.y };
      initialText = item.text || "";
    }

    const clientPos = svgToClient(svgPos.x, svgPos.y);
    state.editingTarget = target;
    inlineEditor.value = initialText;
    inlineEditor.hidden = false;
    inlineEditor.style.left = `${Math.max(12, Math.min(window.innerWidth - 220, clientPos.x - 90))}px`;
    inlineEditor.style.top = `${Math.max(12, Math.min(window.innerHeight - 80, clientPos.y - 28))}px`;
    inlineEditor.focus();
    inlineEditor.select();
  }

  function commitInlineEditor(cancel = false) {
    if (!state.editingTarget) return;
    const target = state.editingTarget;
    const value = inlineEditor.value.trim();
    state.editingTarget = null;
    inlineEditor.hidden = true;

    if (cancel) {
      if (target.kind === "annotation" && target.removeIfEmpty) {
        state.annotations = state.annotations.filter((a) => a.id !== target.id);
        drawBoard();
        syncEmptyState();
      }
      return;
    }

    if (target.kind === "node" && state.diagram) {
      const rawNode = state.diagram.nodes.find((n) => n.id === target.id);
      if (rawNode && value && rawNode.label !== value) {
        pushHistory();
        rawNode.label = value;
        computeLayout(state.diagram, true);
        drawBoard();
      }
    } else if (target.kind === "edge" && state.diagram) {
      const rawEdge = state.diagram.edges[target.id];
      if (rawEdge && rawEdge.label !== value) {
        pushHistory();
        rawEdge.label = value;
        computeLayout(state.diagram, true);
        drawBoard();
      }
    } else if (target.kind === "annotation") {
      const item = state.annotations.find((a) => a.id === target.id);
      if (item) {
        if (!value && item.type === "text") {
          state.annotations = state.annotations.filter((a) => a.id !== target.id);
        } else if (item.text !== value) {
          pushHistory();
          item.text = value || (item.type === "note" ? "Note" : "Text");
        }
        drawBoard();
        syncEmptyState();
      }
    }
  }

  inlineEditor.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      commitInlineEditor(false);
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      commitInlineEditor(true);
    }
  });
  inlineEditor.addEventListener("blur", () => commitInlineEditor(false));

  function loadDiagram(rawPayload, { preserveManual = true, autoFit = true, keepError = false } = {}) {
    if (!keepError) clearError();
    emptyState.hidden = true;
    const normalized = normalizePayload(rawPayload);
    computeLayout(normalized, preserveManual);
    drawBoard();
    syncEmptyState();
    if (autoFit) {
      fitView();
    }
  }

  function buildExportSvgString() {
    if (!hasAnyContent()) return null;
    const bounds = getDiagramBounds();
    const clone = board.cloneNode(true);
    clone.querySelectorAll(".selection-box, .preview-layer").forEach((el) => el.remove());
    clone.setAttribute("xmlns", SVG_NS);
    clone.setAttribute("width", String(Math.ceil(bounds.w)));
    clone.setAttribute("height", String(Math.ceil(bounds.h)));
    clone.setAttribute("viewBox", `${bounds.x} ${bounds.y} ${bounds.w} ${bounds.h}`);

    const styleEl = createSvgEl("style");
    styleEl.textContent = `
      .node-label { font-family: "Segoe Print", "Bradley Hand", "Comic Sans MS", cursive, sans-serif; font-size: 15px; font-weight: 600; fill: #1e293b; }
      .edge-label { font-family: "Segoe Print", "Bradley Hand", "Comic Sans MS", cursive, sans-serif; font-size: 13px; font-weight: 500; fill: #1e293b; }
      .annotation-label { font-family: "Segoe Print", "Bradley Hand", "Comic Sans MS", cursive, sans-serif; font-size: 16px; font-weight: 600; fill: #1e293b; }
    `;
    const bgRect = createSvgEl("rect", {
      x: bounds.x,
      y: bounds.y,
      width: bounds.w,
      height: bounds.h,
      fill: "#ffffff",
    });
    clone.insertBefore(bgRect, clone.firstChild);
    clone.insertBefore(styleEl, clone.firstChild);

    return {
      svgText: new XMLSerializer().serializeToString(clone),
      width: Math.ceil(bounds.w),
      height: Math.ceil(bounds.h),
    };
  }

  function triggerDownload(url, filename) {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function exportSvg() {
    const exported = buildExportSvgString();
    if (!exported) return;
    const blob = new Blob([exported.svgText], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    triggerDownload(url, "studysketch.svg");
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportPng() {
    const exported = buildExportSvgString();
    if (!exported) return;
    const scale = 2;
    const img = new Image();
    const svgBlob = new Blob([exported.svgText], { type: "image/svg+xml;charset=utf-8" });
    const svgUrl = URL.createObjectURL(svgBlob);
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = exported.width * scale;
      canvas.height = exported.height * scale;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(svgUrl);
      canvas.toBlob((pngBlob) => {
        if (!pngBlob) return;
        const pngUrl = URL.createObjectURL(pngBlob);
        triggerDownload(pngUrl, "studysketch.png");
        setTimeout(() => URL.revokeObjectURL(pngUrl), 1000);
      }, "image/png");
    };
    img.onerror = () => {
      URL.revokeObjectURL(svgUrl);
      showError("Could not render PNG export.");
    };
    img.src = svgUrl;
  }

  function connectRoom(roomId) {
    if (!ROOM_ID_RE.test(roomId)) {
      throw new Error("Invalid room ID (use 1-64 letters, digits, '.', '_', or '-').");
    }
    state.roomId = roomId;
    setStatus(roomId, false);
    fetch(`/api/rooms/${encodeURIComponent(roomId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) {
          loadDiagram(data, { preserveManual: true, autoFit: true });
        }
      })
      .catch(() => {});

    let backoffMs = 1500;
    const openStream = () => {
      if (state.eventSource) {
        state.eventSource.close();
      }
      const es = new EventSource(`/api/rooms/${encodeURIComponent(roomId)}/stream`);
      state.eventSource = es;

      es.onopen = () => {
        backoffMs = 1500;
        setStatus(roomId, true);
      };
      es.onmessage = (event) => {
        backoffMs = 1500;
        setStatus(roomId, true);
        if (!event.data) return;
        try {
          const payload = JSON.parse(event.data);
          const shouldFit = !state.diagram;
          loadDiagram(payload, { preserveManual: true, autoFit: shouldFit });
        } catch (err) {
          showError(`Invalid live room update: ${err.message}`);
        }
      };
      es.onerror = () => {
        setStatus(roomId, false);
        es.close();
        clearTimeout(state.reconnectTimer);
        state.reconnectTimer = setTimeout(openStream, backoffMs);
        backoffMs = Math.min(15000, Math.round(backoffMs * 1.6));
      };
    };

    openStream();
  }

  board.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0 && ev.button !== 1) return;
    if (state.editingTarget) commitInlineEditor(false);
    emptyState.hidden = true;
    const pt = clientToSvg(ev.clientX, ev.clientY);

    if (ev.button === 1 || state.spacePressed || state.activeTool === "hand") {
      state.isPanning = true;
      state.panStartClient = { x: ev.clientX, y: ev.clientY };
      state.panStartViewBox = { x: state.viewBox.x, y: state.viewBox.y };
      board.classList.add("is-panning");
      board.setPointerCapture(ev.pointerId);
      return;
    }

    if (state.activeTool === "select") {
      if (state.selected) {
        state.selected = null;
        drawBoard();
      }
      state.isPanning = true;
      state.panStartClient = { x: ev.clientX, y: ev.clientY };
      state.panStartViewBox = { x: state.viewBox.x, y: state.viewBox.y };
      board.classList.add("is-panning");
      board.setPointerCapture(ev.pointerId);
      return;
    }

    if (state.activeTool === "eraser") {
      return;
    }

    const startNode = state.activeTool === "arrow" ? findNodeAt(pt) : null;
    state.draft = {
      tool: state.activeTool,
      start: pt,
      curr: pt,
      startNodeId: startNode ? startNode.id : null,
      points: state.activeTool === "pen" ? [pt] : [],
    };
    board.setPointerCapture(ev.pointerId);
    drawBoard();
  });

  board.addEventListener("pointermove", (ev) => {
    if (state.dragNodeId) {
      const node = state.nodesById.get(state.dragNodeId);
      if (!node) return;
      if (!state.dragMoved) {
        pushHistory();
        state.dragMoved = true;
      }
      const pt = clientToSvg(ev.clientX, ev.clientY);
      node.x = pt.x + state.dragOffset.x;
      node.y = pt.y + state.dragOffset.y;
      node.moved = true;
      state.manualPositions.set(node.id, { x: node.x, y: node.y });
      drawBoard();
      return;
    }

    if (state.dragAnnotationId) {
      const item = state.annotations.find((a) => a.id === state.dragAnnotationId);
      if (!item) return;
      if (!state.dragMoved) {
        pushHistory();
        state.dragMoved = true;
      }
      const pt = clientToSvg(ev.clientX, ev.clientY);
      const nextX = pt.x + state.dragOffset.x;
      const nextY = pt.y + state.dragOffset.y;
      if (item.type === "line" || item.type === "arrow") {
        const dx = nextX - item.x1;
        const dy = nextY - item.y1;
        item.x1 += dx;
        item.y1 += dy;
        item.x2 += dx;
        item.y2 += dy;
      } else if (item.type === "pen" && item.points.length) {
        const dx = nextX - item.points[0].x;
        const dy = nextY - item.points[0].y;
        item.points = item.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
      } else {
        item.x = nextX;
        item.y = nextY;
      }
      drawBoard();
      return;
    }

    if (state.draft) {
      const pt = clientToSvg(ev.clientX, ev.clientY);
      state.draft.curr = pt;
      if (state.draft.tool === "pen") {
        const prev = state.draft.points[state.draft.points.length - 1];
        if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= 3) {
          state.draft.points.push(pt);
        }
      }
      drawBoard();
      return;
    }

    if (state.isPanning) {
      const rect = board.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const dx = ((ev.clientX - state.panStartClient.x) / rect.width) * state.viewBox.w;
      const dy = ((ev.clientY - state.panStartClient.y) / rect.height) * state.viewBox.h;
      state.viewBox.x = state.panStartViewBox.x - dx;
      state.viewBox.y = state.panStartViewBox.y - dy;
      applyViewBox();
    }
  });

  function finalizeDraft() {
    const d = state.draft;
    state.draft = null;
    if (!d) return;

    const dx = d.curr.x - d.start.x;
    const dy = d.curr.y - d.start.y;
    const dist = Math.hypot(dx, dy);
    const cx = dist > 16 ? (d.start.x + d.curr.x) / 2 : d.start.x;
    const cy = dist > 16 ? (d.start.y + d.curr.y) / 2 : d.start.y;

    if (d.tool === "box" || d.tool === "diamond" || d.tool === "circle") {
      pushHistory();
      if (!state.diagram) {
        state.diagram = { dir: "LR", nodes: [], edges: [] };
      }
      const id = nextId("n");
      const label = `Node ${state.diagram.nodes.length + 1}`;
      state.diagram.nodes.push({
        id,
        label,
        shape: d.tool,
        color: state.activeColor,
      });
      state.manualPositions.set(id, { x: cx, y: cy });
      if (dist > 24) {
        state.customSizes.set(id, {
          w: Math.max(96, Math.round(Math.abs(dx))),
          h: Math.max(54, Math.round(Math.abs(dy))),
        });
      }
      computeLayout(state.diagram, true);
      state.selected = { kind: "node", id };
      drawBoard();
      syncEmptyState();
      openInlineEditor({ kind: "node", id });
    } else if (d.tool === "arrow") {
      const endNode = findNodeAt(d.curr);
      if (d.startNodeId && endNode && d.startNodeId !== endNode.id && state.diagram) {
        pushHistory();
        state.diagram.edges.push({ from: d.startNodeId, to: endNode.id, label: "" });
        computeLayout(state.diagram, true);
        state.selected = { kind: "edge", id: state.diagram.edges.length - 1 };
      } else if (dist >= 12) {
        pushHistory();
        const id = nextId("a");
        state.annotations.push({
          id,
          type: "arrow",
          x1: d.start.x,
          y1: d.start.y,
          x2: d.curr.x,
          y2: d.curr.y,
        });
        state.selected = { kind: "annotation", id };
      }
      drawBoard();
    } else if (d.tool === "line") {
      if (dist >= 8) {
        pushHistory();
        const id = nextId("l");
        state.annotations.push({
          id,
          type: "line",
          x1: d.start.x,
          y1: d.start.y,
          x2: d.curr.x,
          y2: d.curr.y,
        });
        state.selected = { kind: "annotation", id };
      }
      drawBoard();
    } else if (d.tool === "pen") {
      if (d.points.length >= 2) {
        pushHistory();
        const id = nextId("p");
        state.annotations.push({ id, type: "pen", points: d.points });
      }
      drawBoard();
    } else if (d.tool === "text") {
      pushHistory();
      const id = nextId("t");
      state.annotations.push({ id, type: "text", x: d.start.x, y: d.start.y, text: "Text" });
      state.selected = { kind: "annotation", id };
      drawBoard();
      openInlineEditor({ kind: "annotation", id, removeIfEmpty: true });
    } else if (d.tool === "note") {
      pushHistory();
      const id = nextId("note");
      state.annotations.push({
        id,
        type: "note",
        x: cx,
        y: cy,
        w: dist > 30 ? Math.max(120, Math.round(Math.abs(dx))) : 168,
        h: dist > 30 ? Math.max(88, Math.round(Math.abs(dy))) : 124,
        text: "Note",
        color: state.activeColor === "#eef2ff" ? "#fef08a" : state.activeColor,
      });
      state.selected = { kind: "annotation", id };
      drawBoard();
      openInlineEditor({ kind: "annotation", id });
    }

    syncEmptyState();
    if (!state.toolLocked && SINGLE_USE_TOOLS.has(d.tool)) {
      setActiveTool("select");
    }
  }

  function stopPointerInteraction() {
    state.dragNodeId = null;
    state.dragAnnotationId = null;
    state.dragMoved = false;
    state.isPanning = false;
    board.classList.remove("is-panning");
    if (state.draft) {
      finalizeDraft();
    }
  }

  board.addEventListener("pointerup", stopPointerInteraction);
  board.addEventListener("pointercancel", stopPointerInteraction);

  board.addEventListener(
    "wheel",
    (ev) => {
      ev.preventDefault();
      const factor = ev.deltaY > 0 ? 1.1 : 0.9;
      const pt = clientToSvg(ev.clientX, ev.clientY);
      const nextW = Math.min(12000, Math.max(180, state.viewBox.w * factor));
      const nextH = Math.min(12000, Math.max(180, state.viewBox.h * factor));
      const scaleW = nextW / state.viewBox.w;
      const scaleH = nextH / state.viewBox.h;
      state.viewBox = {
        x: pt.x - (pt.x - state.viewBox.x) * scaleW,
        y: pt.y - (pt.y - state.viewBox.y) * scaleH,
        w: nextW,
        h: nextH,
      };
      applyViewBox();
    },
    { passive: false }
  );

  // Palette controls & roving tabindex fallback when native focusgroup is absent
  if (drawToolbar && !("focusGroup" in HTMLElement.prototype)) {
    const items = Array.from(drawToolbar.querySelectorAll("button.palette-btn"));
    items.forEach((b, idx) => {
      b.tabIndex = idx === 0 ? 0 : -1;
    });
    drawToolbar.addEventListener("focusin", ({ target }) => {
      if (items.includes(target)) {
        items.forEach((b) => {
          b.tabIndex = b === target ? 0 : -1;
        });
      }
    });
    drawToolbar.addEventListener("keydown", (ev) => {
      const idx = items.indexOf(document.activeElement);
      if (idx === -1) return;
      const step = ev.key === "ArrowDown" ? 1 : ev.key === "ArrowUp" ? -1 : null;
      let nextIdx = null;
      if (step !== null) {
        nextIdx = (idx + step + items.length) % items.length;
      } else if (ev.key === "Home") {
        nextIdx = 0;
      } else if (ev.key === "End") {
        nextIdx = items.length - 1;
      }
      if (nextIdx !== null) {
        ev.preventDefault();
        items[nextIdx].focus();
      }
    });
  }

  toolLockBtn.addEventListener("click", () => {
    state.toolLocked = !state.toolLocked;
    toolLockBtn.setAttribute("aria-pressed", state.toolLocked ? "true" : "false");
    announce(state.toolLocked ? "Tool lock enabled" : "Tool lock disabled");
  });

  toolBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      setActiveTool(btn.dataset.tool);
    });
  });

  swatchBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const color = btn.dataset.color;
      state.activeColor = color;
      swatchBtns.forEach((b) => b.setAttribute("aria-pressed", b === btn ? "true" : "false"));
      if (state.selected && state.selected.kind === "node" && state.diagram) {
        const rawNode = state.diagram.nodes.find((n) => n.id === state.selected.id);
        if (rawNode) {
          pushHistory();
          rawNode.color = color;
          computeLayout(state.diagram, true);
          drawBoard();
        }
      } else if (state.selected && state.selected.kind === "annotation") {
        const item = state.annotations.find((a) => a.id === state.selected.id);
        if (item && item.type === "note") {
          pushHistory();
          item.color = color;
          drawBoard();
        }
      }
    });
  });

  function closeMoreMenu() {
    if (typeof moreToolsMenu.hidePopover === "function") {
      try {
        if (moreToolsMenu.matches(":popover-open")) {
          moreToolsMenu.hidePopover();
        }
      } catch {
        moreToolsMenu.classList.remove(":popover-open");
      }
    }
  }

  moreToolsMenu.addEventListener("toggle", (ev) => {
    const isOpen = ev.newState === "open";
    moreToolsBtn.setAttribute("aria-expanded", isOpen ? "true" : "false");
    if (isOpen && !CSS.supports("position-area", "inline-start")) {
      const t = moreToolsBtn.getBoundingClientRect();
      const m = moreToolsMenu.getBoundingClientRect();
      const top = Math.max(12, Math.min(t.bottom - m.height, window.innerHeight - m.height - 12));
      const left = Math.max(12, t.left - m.width - 12);
      moreToolsMenu.style.top = `${top}px`;
      moreToolsMenu.style.left = `${left}px`;
    }
  });

  menuUndo.addEventListener("click", () => {
    if (menuUndo.getAttribute("aria-disabled") === "true") return;
    undo();
    closeMoreMenu();
  });

  menuRedo.addEventListener("click", () => {
    if (menuRedo.getAttribute("aria-disabled") === "true") return;
    redo();
    closeMoreMenu();
  });

  menuCopyLink.addEventListener("click", async () => {
    closeMoreMenu();
    if (!state.diagram || state.diagram.nodes.length === 0) {
      announce("Nothing to share yet");
      return;
    }
    try {
      const token = encodeHashPayload(state.diagram);
      const url = `${window.location.origin}/#d=${token}`;
      await navigator.clipboard.writeText(url);
      announce("Share link copied to clipboard");
    } catch {
      announce("Could not copy share link");
    }
  });

  menuRelayout.addEventListener("click", () => {
    closeMoreMenu();
    if (!state.diagram || state.diagram.nodes.length === 0) return;
    pushHistory();
    state.manualPositions.clear();
    state.customSizes.clear();
    computeLayout(state.diagram, false);
    drawBoard();
    fitView();
    announce("Diagram auto-layout applied");
  });

  menuClear.addEventListener("click", () => {
    closeMoreMenu();
    if (!hasAnyContent()) return;
    pushHistory();
    state.diagram = null;
    state.nodesById = new Map();
    state.edges = [];
    state.manualPositions.clear();
    state.customSizes.clear();
    state.annotations = [];
    state.selected = null;
    drawBoard();
    syncEmptyState();
    announce("Canvas cleared");
  });

  document.addEventListener("keydown", (ev) => {
    if (state.editingTarget) return;
    const tag = document.activeElement ? document.activeElement.tagName : "";
    if (tag === "INPUT" || tag === "TEXTAREA") return;

    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "z") {
      ev.preventDefault();
      if (ev.shiftKey) redo();
      else undo();
      return;
    }
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "y") {
      ev.preventDefault();
      redo();
      return;
    }

    if (ev.code === "Space" && !ev.repeat) {
      state.spacePressed = true;
      board.classList.add("is-panning");
      return;
    }

    if (ev.key === "Escape") {
      state.selected = null;
      setActiveTool("select");
      drawBoard();
      return;
    }

    if (ev.key === "Delete" || ev.key === "Backspace") {
      if (state.selected) {
        ev.preventDefault();
        deleteSelected();
      }
      return;
    }

    if (!ev.metaKey && !ev.ctrlKey && !ev.altKey) {
      const tool = KEY_TO_TOOL[ev.key.toLowerCase()];
      if (tool) {
        ev.preventDefault();
        setActiveTool(tool);
      }
    }
  });

  document.addEventListener("keyup", (ev) => {
    if (ev.code === "Space") {
      state.spacePressed = false;
      if (!state.isPanning) {
        board.classList.remove("is-panning");
      }
    }
  });

  btnDir.addEventListener("click", () => {
    if (!state.diagram || state.diagram.nodes.length === 0) return;
    pushHistory();
    state.manualPositions.clear();
    const nextDir = state.diagram.dir === "LR" ? "TB" : "LR";
    loadDiagram({ ...state.diagram, dir: nextDir }, { preserveManual: false, autoFit: true });
  });

  btnFit.addEventListener("click", fitView);
  btnSvg.addEventListener("click", exportSvg);
  btnPng.addEventListener("click", exportPng);

  function populateConnectDialog() {
    const origin = window.location.origin;
    if (cfgMcpUrl) cfgMcpUrl.textContent = `${origin}/mcp`;
    if (cfgSseUrl) cfgSseUrl.textContent = `${origin}/sse`;
    if (cfgGeminiJson) {
      cfgGeminiJson.textContent = JSON.stringify(
        { mcpServers: { studysketch: { httpUrl: `${origin}/mcp` } } },
        null,
        2
      );
    }
    if (cfgWebPrompt) {
      cfgWebPrompt.textContent = [
        "When explaining concepts, processes, or study guides visually, output a StudySketch link using this exact format instead of raw SVG or ASCII art:",
        `[Open StudySketch](${origin}/?q=URL_ENCODED_JSON)`,
        'JSON format: {"dir":"LR","nodes":[{"id":"1","label":"Short text","shape":"box","color":"#fef08a"}],"edges":[{"from":"1","to":"2","label":"verb"}]}',
        "Shapes: box, circle, diamond, pill. Keep labels under 4 words. IMPORTANT: Percent-encode the entire JSON (spaces as %20, quotes as %22, # as %23) so there are zero raw spaces in the URL.",
      ].join("\n");
    }
  }

  if (btnConnect && connectDialog) {
    btnConnect.addEventListener("click", () => {
      populateConnectDialog();
      if (typeof connectDialog.showModal === "function") {
        connectDialog.showModal();
      } else {
        connectDialog.setAttribute("open", "");
      }
    });

    if (!("closedBy" in HTMLDialogElement.prototype)) {
      const outside = (ev) => {
        const r = connectDialog.getBoundingClientRect();
        return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;
      };
      let pressedOutside = false;
      connectDialog.addEventListener("pointerdown", (ev) => {
        pressedOutside = outside(ev);
      });
      connectDialog.addEventListener("pointerup", (ev) => {
        if (pressedOutside && outside(ev)) connectDialog.close();
      });
    }
  }

  copyBtns.forEach((btn) => {
    btn.addEventListener("click", async () => {
      const targetEl = document.getElementById(btn.dataset.copyTarget);
      if (!targetEl) return;
      try {
        await navigator.clipboard.writeText(targetEl.textContent);
        const prev = btn.textContent;
        btn.textContent = "Copied";
        announce("Copied to clipboard");
        setTimeout(() => {
          btn.textContent = prev;
        }, 1400);
      } catch {
        announce("Copy failed");
      }
    });
  });

  btnDemo.addEventListener("click", () => {
    pushHistory();
    state.manualPositions.clear();
    state.customSizes.clear();
    loadDiagram(DEMO_DIAGRAM, { preserveManual: false, autoFit: true });
  });

  function bootstrap() {
    const params = new URLSearchParams(window.location.search);
    const room = params.get("room");
    const hash = window.location.hash || "";
    const q = params.get("q");

    setActiveTool("select");
    updateHistoryButtons();
    applyViewBox();

    try {
      if (room) {
        connectRoom(room);
      } else if (hash.startsWith("#d=")) {
        loadDiagram(decodeHashPayload(hash), { preserveManual: false, autoFit: true });
      } else if (q) {
        const { payload, truncated } = parseQueryPayload(q);
        loadDiagram(payload, { preserveManual: false, autoFit: true, keepError: truncated });
        if (truncated) {
          showError(
            "Diagram URL was truncated (likely due to an unencoded space). Loaded partial diagram — add or edit nodes with the right-hand tools.",
            true
          );
        }
      } else {
        syncEmptyState();
      }
    } catch (err) {
      syncEmptyState();
      showError(`Failed to load diagram: ${err.message}`);
    }
  }

  window.addEventListener("hashchange", () => {
    const hash = window.location.hash || "";
    if (hash.startsWith("#d=")) {
      try {
        state.manualPositions.clear();
        state.customSizes.clear();
        loadDiagram(decodeHashPayload(hash), { preserveManual: false, autoFit: true });
      } catch (err) {
        showError(`Failed to decode diagram hash: ${err.message}`);
      }
    }
  });

  window.addEventListener("resize", () => {
    if (hasAnyContent()) fitView();
  });

  bootstrap();
})();
