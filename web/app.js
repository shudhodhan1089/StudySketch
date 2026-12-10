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
  const roomStatus = document.getElementById("room-status");
  const errorBanner = document.getElementById("error-banner");
  const uiStatus = document.getElementById("ui-status");
  const inlineEditor = document.getElementById("inline-editor");

  const connectDialog = document.getElementById("connect-dialog");
  const cfgMcpUrl = document.getElementById("cfg-mcp-url");
  const cfgSseUrl = document.getElementById("cfg-sse-url");
  const cfgGeminiJson = document.getElementById("cfg-gemini-json");
  const cfgWebPrompt = document.getElementById("cfg-web-prompt");
  const copyBtns = Array.from(document.querySelectorAll(".copy-btn"));

  const importDialog = document.getElementById("import-dialog");
  const importInput = document.getElementById("import-input");
  const btnImportApply = document.getElementById("btn-import-apply");

  const drawToolbar = document.getElementById("draw-toolbar");
  const toolLockBtn = document.getElementById("tool-lock");
  const toolBtns = Array.from(document.querySelectorAll("[data-tool]"));
  const moreToolsBtn = document.getElementById("btn-more-tools");
  const moreToolsMenu = document.getElementById("more-tools-menu");
  const swatchBtns = Array.from(document.querySelectorAll(".swatch-btn"));
  const menuUndo = document.getElementById("menu-undo");
  const menuRedo = document.getElementById("menu-redo");
  const menuCopyLink = document.getElementById("menu-copy-link");
  const menuPasteLink = document.getElementById("menu-paste-link");
  const menuRelayout = document.getElementById("menu-relayout");
  const menuLoadDemo = document.getElementById("menu-load-demo");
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
    rotations: new Map(),
    annotations: [],
    selection: [],
    activeTool: "select",
    toolLocked: false,
    activeColor: "#eef2ff",
    history: [],
    redoStack: [],
    viewBox: { x: 0, y: 0, w: 1200, h: 800 },
    dragSelection: false,
    dragStartPt: null,
    dragInitialItems: [],
    dragMoved: false,
    transform: null,
    marquee: null,
    erasingActive: false,
    erasePushed: false,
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

  const MAX_URL_PAYLOAD_CHARS = 32768;
  const MAX_INFLATED_CHARS = 65536;
  const MAX_NODES = 100;
  const MAX_EDGES = 250;
  const MAX_LABEL_CHARS = 120;
  const ROOM_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
  const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype", "toString", "valueOf"]);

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

  function isSelected(kind, id) {
    return state.selection.some((s) => s.kind === kind && s.id === id);
  }

  function setSingleSelection(kind, id) {
    state.selection = [{ kind, id }];
  }

  function toggleSelection(kind, id) {
    if (isSelected(kind, id)) {
      state.selection = state.selection.filter((s) => !(s.kind === kind && s.id === id));
    } else {
      state.selection = [...state.selection, { kind, id }];
    }
  }

  function clearSelection() {
    state.selection = [];
  }

  function rotateVec(dx, dy, deg) {
    if (!deg) return { x: dx, y: dy };
    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    return {
      x: dx * cos - dy * sin,
      y: dx * sin + dy * cos,
    };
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
      rotations: Array.from(state.rotations.entries()),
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
    state.rotations = new Map(snap.rotations || []);
    state.annotations = snap.annotations.map((a) => ({
      ...a,
      points: Array.isArray(a.points) ? a.points.map((p) => ({ ...p })) : undefined,
    }));
    clearSelection();
    if (state.diagram && state.diagram.nodes.length > 0) {
      computeLayout(state.diagram, true);
    } else {
      state.nodesById = new Map();
      state.edges = [];
    }
    drawBoard();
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
      w = Math.max(48, custom.w);
      h = Math.max(36, custom.h);
    }
    return { w: Math.round(w), h: Math.round(h), lines };
  }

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
      const decoded = decodeURIComponent(String(rawQ).replace(/\+/g, " "));
      if (decoded !== rawQ) attempts.push(decoded);
    } catch {
      // Ignore malformed URI sequence and fall through to recovery
    }
    try {
      const decodedStrict = decodeURIComponent(rawQ);
      if (!attempts.includes(decodedStrict)) attempts.push(decodedStrict);
    } catch {
      // Ignore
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

  function repairAndParseInput(rawText) {
    let text = String(rawText || "").trim();
    if (!text) {
      throw new Error("Paste a StudySketch URL, #d= token, or JSON payload.");
    }

    // Repair ChatGPT-split markdown links like:
    // [Open StudySketch]([https://.../?q=...API](https://.../?q=...API&utm_source=chatgpt.com)Gateway%22...%7D)
    const qIndex = text.lastIndexOf("?q=");
    if (qIndex !== -1) {
      let queryPart = text.slice(qIndex + 3);
      queryPart = queryPart.replace(/&utm_source=[^)\s"&]+\)?/gi, " ");
      queryPart = queryPart.replace(/\)\s*$/, "");
      queryPart = queryPart.replace(/\s+/g, "+");
      return parseQueryPayload(queryPart);
    }

    const dMatch = /#d=([A-Za-z0-9_-]+)/.exec(text);
    if (dMatch) {
      return { payload: decodeHashPayload(`#d=${dMatch[1]}`), truncated: false };
    }

    return parseQueryPayload(text);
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
      const rotation = preserveManual ? state.rotations.get(node.id) || 0 : 0;
      nextNodes.set(node.id, {
        ...node,
        width: box.w,
        height: box.h,
        lines: box.lines,
        x: manual ? manual.x : laid.x,
        y: manual ? manual.y : laid.y,
        moved: Boolean(manual),
        rotation,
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
    const rot = node.rotation || 0;
    const localTarget = rotateVec(targetPoint.x - node.x, targetPoint.y - node.y, -rot);
    const dx = localTarget.x;
    const dy = localTarget.y;
    if (dx === 0 && dy === 0) {
      return { x: node.x, y: node.y };
    }
    const hw = node.width / 2;
    const hh = node.height / 2;
    const shape = node.shape;

    let scale;
    if (shape === "circle") {
      scale = 1 / Math.hypot(dx / hw, dy / hh);
    } else if (shape === "diamond") {
      scale = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh);
    } else {
      const scaleX = dx !== 0 ? hw / Math.abs(dx) : Infinity;
      const scaleY = dy !== 0 ? hh / Math.abs(dy) : Infinity;
      scale = Math.min(scaleX, scaleY);
    }
    const worldOffset = rotateVec(dx * scale, dy * scale, rot);
    return { x: node.x + worldOffset.x, y: node.y + worldOffset.y };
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
      return {
        x: minX - 8,
        y: minY - 8,
        w: Math.max(24, maxX - minX + 16),
        h: Math.max(24, maxY - minY + 16),
      };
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
      if (!Number.isFinite(minX)) return { x: 0, y: 0, w: 24, h: 24 };
      return {
        x: minX - 6,
        y: minY - 6,
        w: Math.max(24, maxX - minX + 12),
        h: Math.max(24, maxY - minY + 12),
      };
    }
    if (item.type === "text") {
      const fontSize = item.fontSize || 16;
      const lines = wrapLabel(item.text || "Text", 28);
      const maxLen = Math.max(...lines.map((l) => l.length), 4);
      const w = Math.max(64, maxLen * (fontSize * 0.6) + 20);
      const h = Math.max(30, lines.length * (fontSize * 1.32) + 12);
      return { x: item.x - w / 2, y: item.y - h / 2, w, h };
    }
    if (item.type === "note") {
      const w = item.w || 168;
      const h = item.h || 124;
      return { x: item.x - w / 2, y: item.y - h / 2, w, h };
    }
    return { x: 0, y: 0, w: 40, h: 40 };
  }

  function getElementBox(ref) {
    if (ref.kind === "node") {
      const node = state.nodesById.get(ref.id);
      if (!node) return null;
      return {
        cx: node.x,
        cy: node.y,
        w: node.width,
        h: node.height,
        rotation: node.rotation || 0,
      };
    }
    if (ref.kind === "annotation") {
      const item = state.annotations.find((a) => a.id === ref.id);
      if (!item) return null;
      const b = getAnnotationBounds(item);
      return {
        cx: b.x + b.w / 2,
        cy: b.y + b.h / 2,
        w: b.w,
        h: b.h,
        rotation: item.rotation || 0,
      };
    }
    return null;
  }

  function getAxisAlignedBoundsForBox(box) {
    const hw = box.w / 2;
    const hh = box.h / 2;
    if (!box.rotation) {
      return { minX: box.cx - hw, minY: box.cy - hh, maxX: box.cx + hw, maxY: box.cy + hh };
    }
    const corners = [
      rotateVec(-hw, -hh, box.rotation),
      rotateVec(hw, -hh, box.rotation),
      rotateVec(hw, hh, box.rotation),
      rotateVec(-hw, hh, box.rotation),
    ];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const c of corners) {
      minX = Math.min(minX, box.cx + c.x);
      minY = Math.min(minY, box.cy + c.y);
      maxX = Math.max(maxX, box.cx + c.x);
      maxY = Math.max(maxY, box.cy + c.y);
    }
    return { minX, minY, maxX, maxY };
  }

  function getSelectionOverlayBox() {
    const transformable = state.selection.filter((s) => s.kind === "node" || s.kind === "annotation");
    if (transformable.length === 0) return null;
    if (transformable.length === 1) {
      return getElementBox(transformable[0]);
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const ref of transformable) {
      const box = getElementBox(ref);
      if (!box) continue;
      const aabb = getAxisAlignedBoundsForBox(box);
      minX = Math.min(minX, aabb.minX);
      minY = Math.min(minY, aabb.minY);
      maxX = Math.max(maxX, aabb.maxX);
      maxY = Math.max(maxY, aabb.maxY);
    }
    if (!Number.isFinite(minX)) return null;
    return {
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
      w: Math.max(24, maxX - minX),
      h: Math.max(24, maxY - minY),
      rotation: 0,
    };
  }

  function renderTextLines(parent, cx, cy, lines, lineHeight, className, fontSize = null) {
    const startY = cy - ((lines.length - 1) * lineHeight) / 2 + 5;
    const attrs = {
      x: cx,
      y: startY,
      "text-anchor": "middle",
      class: className,
    };
    if (fontSize) {
      attrs["font-size"] = fontSize;
    }
    const textEl = createSvgEl("text", attrs);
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

  function getEdgePoints(edge) {
    const src = state.nodesById.get(edge.from);
    const dst = state.nodesById.get(edge.to);
    if (!src || !dst) return null;
    if (src.moved || dst.moved || src.rotation || dst.rotation || edge.points.length < 2) {
      return [intersectBoundary(src, dst), intersectBoundary(dst, src)];
    }
    const pts = edge.points.map((p) => ({ x: p.x, y: p.y }));
    pts[0] = intersectBoundary(src, pts[1]);
    pts[pts.length - 1] = intersectBoundary(dst, pts[pts.length - 2]);
    return pts;
  }

  function distPointToSegment(pt, a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(pt.x - a.x, pt.y - a.y);
    const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq));
    return Math.hypot(pt.x - (a.x + t * dx), pt.y - (a.y + t * dy));
  }

  function isPointInBox(pt, box, pad = 10) {
    const local = rotateVec(pt.x - box.cx, pt.y - box.cy, -(box.rotation || 0));
    return (
      Math.abs(local.x) <= box.w / 2 + pad &&
      Math.abs(local.y) <= box.h / 2 + pad
    );
  }

  function deleteNodeById(nodeId, push = true) {
    if (!state.diagram) return;
    if (push) pushHistory();
    state.diagram.nodes = state.diagram.nodes.filter((n) => n.id !== nodeId);
    state.diagram.edges = state.diagram.edges.filter((e) => e.from !== nodeId && e.to !== nodeId);
    state.manualPositions.delete(nodeId);
    state.customSizes.delete(nodeId);
    state.rotations.delete(nodeId);
    state.selection = state.selection.filter((s) => !(s.kind === "node" && s.id === nodeId));
    if (state.diagram.nodes.length > 0) {
      computeLayout(state.diagram, true);
    } else {
      state.diagram = null;
      state.nodesById = new Map();
      state.edges = [];
    }
  }

  function deleteEdgeByIndex(index, push = true) {
    if (!state.diagram) return;
    if (push) pushHistory();
    state.diagram.edges.splice(index, 1);
    state.selection = state.selection.filter((s) => !(s.kind === "edge" && s.id === index));
    computeLayout(state.diagram, true);
  }

  function deleteAnnotationById(id, push = true) {
    if (push) pushHistory();
    state.annotations = state.annotations.filter((a) => a.id !== id);
    state.selection = state.selection.filter((s) => !(s.kind === "annotation" && s.id === id));
  }

  function eraseAtPoint(pt) {
    const tol = Math.max(10, state.viewBox.w / 95);
    let erased = false;

    const ensureHistory = () => {
      if (!state.erasePushed) {
        pushHistory();
        state.erasePushed = true;
      }
    };

    // 1. Check annotations top-to-bottom
    for (let i = state.annotations.length - 1; i >= 0; i -= 1) {
      const item = state.annotations[i];
      let hit = false;
      if (item.type === "line" || item.type === "arrow") {
        const b = getAnnotationBounds(item);
        const cx = b.x + b.w / 2;
        const cy = b.y + b.h / 2;
        const localPt = rotateVec(pt.x - cx, pt.y - cy, -(item.rotation || 0));
        const p1 = { x: item.x1 - cx, y: item.y1 - cy };
        const p2 = { x: item.x2 - cx, y: item.y2 - cy };
        hit = distPointToSegment(localPt, p1, p2) <= tol;
      } else if (item.type === "pen" && item.points.length >= 2) {
        const b = getAnnotationBounds(item);
        const cx = b.x + b.w / 2;
        const cy = b.y + b.h / 2;
        const localPt = rotateVec(pt.x - cx, pt.y - cy, -(item.rotation || 0));
        for (let k = 1; k < item.points.length; k += 1) {
          const p1 = { x: item.points[k - 1].x - cx, y: item.points[k - 1].y - cy };
          const p2 = { x: item.points[k].x - cx, y: item.points[k].y - cy };
          if (distPointToSegment(localPt, p1, p2) <= tol) {
            hit = true;
            break;
          }
        }
      } else {
        const box = getElementBox({ kind: "annotation", id: item.id });
        if (box && isPointInBox(pt, box, tol)) hit = true;
      }
      if (hit) {
        ensureHistory();
        deleteAnnotationById(item.id, false);
        erased = true;
        break;
      }
    }

    // 2. Check nodes (both outline and interior)
    if (!erased) {
      const nodes = Array.from(state.nodesById.values()).reverse();
      for (const node of nodes) {
        const box = { cx: node.x, cy: node.y, w: node.width, h: node.height, rotation: node.rotation || 0 };
        if (isPointInBox(pt, box, tol)) {
          ensureHistory();
          deleteNodeById(node.id, false);
          erased = true;
          break;
        }
      }
    }

    // 3. Check diagram edges
    if (!erased) {
      for (let i = state.edges.length - 1; i >= 0; i -= 1) {
        const pts = getEdgePoints(state.edges[i]);
        if (!pts || pts.length < 2) continue;
        let hit = false;
        for (let k = 1; k < pts.length; k += 1) {
          if (distPointToSegment(pt, pts[k - 1], pts[k]) <= tol) {
            hit = true;
            break;
          }
        }
        if (hit) {
          ensureHistory();
          deleteEdgeByIndex(state.edges[i].index, false);
          erased = true;
          break;
        }
      }
    }

    if (erased) {
      drawBoard();
    }
  }

  function deleteSelected() {
    if (state.selection.length === 0) return;
    pushHistory();
    const toDelete = [...state.selection];
    clearSelection();

    const edgeIndices = toDelete
      .filter((s) => s.kind === "edge")
      .map((s) => s.id)
      .sort((a, b) => b - a);
    for (const idx of edgeIndices) {
      deleteEdgeByIndex(idx, false);
    }
    for (const item of toDelete) {
      if (item.kind === "node") deleteNodeById(item.id, false);
      else if (item.kind === "annotation") deleteAnnotationById(item.id, false);
    }
    drawBoard();
  }

  function captureInitialDragItems() {
    return state.selection
      .filter((s) => s.kind === "node" || s.kind === "annotation")
      .map((ref) => {
        if (ref.kind === "node") {
          const n = state.nodesById.get(ref.id);
          if (!n) return null;
          return {
            kind: "node",
            id: n.id,
            cx: n.x,
            cy: n.y,
            w: n.width,
            h: n.height,
            rotation: n.rotation || 0,
          };
        }
        const a = state.annotations.find((item) => item.id === ref.id);
        if (!a) return null;
        const b = getAnnotationBounds(a);
        return {
          kind: "annotation",
          id: a.id,
          type: a.type,
          cx: b.x + b.w / 2,
          cy: b.y + b.h / 2,
          w: b.w,
          h: b.h,
          rotation: a.rotation || 0,
          fontSize: a.fontSize || 16,
          x1: a.x1,
          y1: a.y1,
          x2: a.x2,
          y2: a.y2,
          points: Array.isArray(a.points) ? a.points.map((p) => ({ ...p })) : null,
        };
      })
      .filter(Boolean);
  }

  function startSelectionDrag(ev, pt) {
    state.dragSelection = true;
    state.dragMoved = false;
    state.dragStartPt = pt;
    state.dragInitialItems = captureInitialDragItems();
    board.setPointerCapture(ev.pointerId);
  }

  function drawAnnotationsLayer(rc, annotationsLayer) {
    for (const item of state.annotations) {
      const seed = seedFor(item.id);
      const b = getAnnotationBounds(item);
      const cx = b.x + b.w / 2;
      const cy = b.y + b.h / 2;
      const rot = item.rotation || 0;
      const gAttrs = {
        class: "annotation-item",
        "data-annotation-id": item.id,
      };
      if (rot) {
        gAttrs.transform = `rotate(${rot} ${cx} ${cy})`;
      }
      const g = createSvgEl("g", gAttrs);

      if (item.type === "line" || item.type === "arrow") {
        g.appendChild(
          createSvgEl("line", {
            x1: item.x1,
            y1: item.y1,
            x2: item.x2,
            y2: item.y2,
            stroke: "transparent",
            "stroke-width": 18,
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
              "stroke-width": 18,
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
        const fontSize = item.fontSize || 16;
        g.appendChild(
          createSvgEl("rect", {
            x: b.x,
            y: b.y,
            width: b.w,
            height: b.h,
            fill: "transparent",
            stroke: "transparent",
            "stroke-width": 14,
          })
        );
        const lines = wrapLabel(item.text || "Text", 28);
        renderTextLines(g, item.x, item.y, lines, Math.round(fontSize * 1.32), "annotation-label", fontSize);
      } else if (item.type === "note") {
        const w = item.w || 168;
        const h = item.h || 124;
        const x = item.x - w / 2;
        const y = item.y - h / 2;
        const fold = 18;
        g.appendChild(
          createSvgEl("rect", {
            x,
            y,
            width: w,
            height: h,
            fill: "transparent",
            stroke: "transparent",
            "stroke-width": 16,
          })
        );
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

      g.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0 || state.spacePressed || state.activeTool === "hand") return;
        if (state.activeTool === "eraser") return;
        if (state.activeTool !== "select") return;
        ev.stopPropagation();
        if (ev.shiftKey) {
          toggleSelection("annotation", item.id);
        } else if (!isSelected("annotation", item.id)) {
          setSingleSelection("annotation", item.id);
        }
        const pt = clientToSvg(ev.clientX, ev.clientY);
        startSelectionDrag(ev, pt);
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

  function drawSelectionOverlay(overlayLayer) {
    if (state.marquee) {
      const x = Math.min(state.marquee.start.x, state.marquee.curr.x);
      const y = Math.min(state.marquee.start.y, state.marquee.curr.y);
      const w = Math.abs(state.marquee.curr.x - state.marquee.start.x);
      const h = Math.abs(state.marquee.curr.y - state.marquee.start.y);
      overlayLayer.appendChild(
        createSvgEl("rect", { x, y, width: w, height: h, rx: 3, class: "marquee-rect" })
      );
    }

    const box = getSelectionOverlayBox();
    if (!box) return;

    const pad = 7;
    const x = box.cx - box.w / 2 - pad;
    const y = box.cy - box.h / 2 - pad;
    const w = box.w + pad * 2;
    const h = box.h + pad * 2;
    const rot = box.rotation || 0;
    const handleSize = Math.max(7, Math.min(14, state.viewBox.w / 120));
    const halfH = handleSize / 2;
    const stemLen = Math.max(20, Math.min(34, state.viewBox.w / 42));

    const gAttrs = { class: "selection-overlay" };
    if (rot) {
      gAttrs.transform = `rotate(${rot} ${box.cx} ${box.cy})`;
    }
    const g = createSvgEl("g", gAttrs);

    g.appendChild(
      createSvgEl("rect", {
        x,
        y,
        width: w,
        height: h,
        rx: 4,
        class: "selection-box",
      })
    );

    // Rotation stem & knob above top-center
    g.appendChild(
      createSvgEl("line", {
        x1: box.cx,
        y1: y,
        x2: box.cx,
        y2: y - stemLen,
        class: "selection-rotate-stem",
      })
    );
    const rotateKnob = createSvgEl("circle", {
      cx: box.cx,
      cy: y - stemLen,
      r: halfH + 1,
      class: "selection-rotate-handle",
      "data-handle": "rotate",
    });
    rotateKnob.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      ev.stopPropagation();
      const pt = clientToSvg(ev.clientX, ev.clientY);
      const startAngle = Math.atan2(pt.y - box.cy, pt.x - box.cx);
      state.transform = {
        mode: "rotate",
        box: { ...box },
        startAngle,
        pushed: false,
        items: captureInitialDragItems(),
      };
      board.setPointerCapture(ev.pointerId);
    });
    g.appendChild(rotateKnob);

    const handles = [
      { id: "nw", hx: x, hy: y },
      { id: "n", hx: box.cx, hy: y },
      { id: "ne", hx: x + w, hy: y },
      { id: "e", hx: x + w, hy: box.cy },
      { id: "se", hx: x + w, hy: y + h },
      { id: "s", hx: box.cx, hy: y + h },
      { id: "sw", hx: x, hy: y + h },
      { id: "w", hx: x, hy: box.cy },
    ];

    for (const hd of handles) {
      const rect = createSvgEl("rect", {
        x: hd.hx - halfH,
        y: hd.hy - halfH,
        width: handleSize,
        height: handleSize,
        rx: 2,
        class: "selection-handle",
        "data-handle": hd.id,
      });
      rect.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0) return;
        ev.stopPropagation();
        const pt = clientToSvg(ev.clientX, ev.clientY);
        state.transform = {
          mode: "resize",
          handle: hd.id,
          box: { ...box },
          startPt: pt,
          pushed: false,
          items: captureInitialDragItems(),
        };
        board.setPointerCapture(ev.pointerId);
      });
      g.appendChild(rect);
    }

    overlayLayer.appendChild(g);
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
    if (!hasAnyContent() && !state.draft && !state.marquee) return;

    const rc = window.rough.svg(board);
    const edgesLayer = createSvgEl("g", { class: "edges-layer" });
    const nodesLayer = createSvgEl("g", { class: "nodes-layer" });
    const annotationsLayer = createSvgEl("g", { class: "annotations-layer" });
    const previewLayer = createSvgEl("g", { class: "preview-layer" });
    const overlayLayer = createSvgEl("g", { class: "selection-layer" });

    for (const edge of state.edges) {
      const pts = getEdgePoints(edge);
      if (!pts) continue;

      const seed = seedFor(edge.key);
      const linePairs = pts.map((p) => [p.x, p.y]);
      const selected = isSelected("edge", edge.index);
      const strokeColor = selected ? "#2563eb" : "#334155";
      const edgeGroup = createSvgEl("g", { class: "edge-group", "data-edge-index": edge.index });

      edgeGroup.appendChild(
        createSvgEl("polyline", {
          points: linePairs.map((p) => p.join(",")).join(" "),
          fill: "none",
          stroke: "transparent",
          "stroke-width": 18,
        })
      );
      edgeGroup.appendChild(
        rc.linearPath(linePairs, {
          stroke: strokeColor,
          strokeWidth: selected ? 2.6 : 1.9,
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
            stroke: selected ? "#3b82f6" : "#e2e8f0",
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
        if (state.activeTool === "eraser") return;
        if (state.activeTool !== "select") return;
        ev.stopPropagation();
        if (ev.shiftKey) {
          toggleSelection("edge", edge.index);
        } else {
          setSingleSelection("edge", edge.index);
        }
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
      const rot = node.rotation || 0;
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

      const gAttrs = {
        class: "node-group",
        "data-node-id": node.id,
      };
      if (rot) {
        gAttrs.transform = `rotate(${rot} ${node.x} ${node.y})`;
      }
      const g = createSvgEl("g", gAttrs);

      // Transparent filled & wide-stroked hit-target so outline AND interior are easy to click/erase
      let hitEl;
      if (node.shape === "circle") {
        hitEl = createSvgEl("ellipse", {
          cx: node.x,
          cy: node.y,
          rx: w / 2,
          ry: h / 2,
          fill: "transparent",
          stroke: "transparent",
          "stroke-width": 16,
        });
      } else if (node.shape === "diamond") {
        hitEl = createSvgEl("polygon", {
          points: `${node.x},${y} ${x + w},${node.y} ${node.x},${y + h} ${x},${node.y}`,
          fill: "transparent",
          stroke: "transparent",
          "stroke-width": 16,
        });
      } else if (node.shape === "pill") {
        hitEl = createSvgEl("path", {
          d: pillPath(x, y, w, h),
          fill: "transparent",
          stroke: "transparent",
          "stroke-width": 16,
        });
      } else {
        hitEl = createSvgEl("rect", {
          x,
          y,
          width: w,
          height: h,
          fill: "transparent",
          stroke: "transparent",
          "stroke-width": 16,
        });
      }
      g.appendChild(hitEl);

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

      g.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0 || state.spacePressed || state.activeTool === "hand") return;
        if (state.activeTool === "eraser" || state.activeTool === "arrow") return;
        if (state.activeTool !== "select") return;
        ev.stopPropagation();
        if (ev.shiftKey) {
          toggleSelection("node", node.id);
        } else if (!isSelected("node", node.id)) {
          setSingleSelection("node", node.id);
        }
        const pt = clientToSvg(ev.clientX, ev.clientY);
        startSelectionDrag(ev, pt);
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
    drawSelectionOverlay(overlayLayer);

    board.appendChild(edgesLayer);
    board.appendChild(nodesLayer);
    board.appendChild(annotationsLayer);
    board.appendChild(previewLayer);
    board.appendChild(overlayLayer);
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
      const aabb = getAxisAlignedBoundsForBox({
        cx: node.x,
        cy: node.y,
        w: node.width,
        h: node.height,
        rotation: node.rotation || 0,
      });
      minX = Math.min(minX, aabb.minX);
      minY = Math.min(minY, aabb.minY);
      maxX = Math.max(maxX, aabb.maxX);
      maxY = Math.max(maxY, aabb.maxY);
    }
    for (const item of state.annotations) {
      const box = getElementBox({ kind: "annotation", id: item.id });
      if (!box) continue;
      const aabb = getAxisAlignedBoundsForBox(box);
      minX = Math.min(minX, aabb.minX);
      minY = Math.min(minY, aabb.minY);
      maxX = Math.max(maxX, aabb.maxX);
      maxY = Math.max(maxY, aabb.maxY);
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
      const box = { cx: n.x, cy: n.y, w: n.width, h: n.height, rotation: n.rotation || 0 };
      if (isPointInBox(pt, box, 4)) {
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
    const normalized = normalizePayload(rawPayload);
    computeLayout(normalized, preserveManual);
    drawBoard();
    if (autoFit) {
      fitView();
    }
  }

  function buildExportSvgString() {
    if (!hasAnyContent()) return null;
    const bounds = getDiagramBounds();
    const clone = board.cloneNode(true);
    clone.querySelectorAll(".selection-layer, .selection-box, .preview-layer").forEach((el) => el.remove());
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

  function applyTransformMove(pt, ev) {
    const tr = state.transform;
    if (!tr) return;
    if (!tr.pushed) {
      pushHistory();
      tr.pushed = true;
    }

    if (tr.mode === "rotate") {
      const currAngle = Math.atan2(pt.y - tr.box.cy, pt.x - tr.box.cx);
      let deltaDeg = ((currAngle - tr.startAngle) * 180) / Math.PI;
      if (ev.shiftKey && tr.items.length === 1) {
        const targetRot = Math.round((tr.items[0].rotation + deltaDeg) / 15) * 15;
        deltaDeg = targetRot - tr.items[0].rotation;
      }

      for (const init of tr.items) {
        const rel = rotateVec(init.cx - tr.box.cx, init.cy - tr.box.cy, deltaDeg);
        const newCx = tr.box.cx + rel.x;
        const newCy = tr.box.cy + rel.y;
        const nextRot = ((init.rotation + deltaDeg) % 360 + 360) % 360;

        if (init.kind === "node") {
          const node = state.nodesById.get(init.id);
          if (node) {
            node.x = newCx;
            node.y = newCy;
            node.moved = true;
            node.rotation = nextRot;
            state.manualPositions.set(init.id, { x: newCx, y: newCy });
            state.rotations.set(init.id, nextRot);
          }
        } else {
          const item = state.annotations.find((a) => a.id === init.id);
          if (item) {
            item.rotation = nextRot;
            const shiftX = newCx - init.cx;
            const shiftY = newCy - init.cy;
            if (item.type === "line" || item.type === "arrow") {
              item.x1 = init.x1 + shiftX;
              item.y1 = init.y1 + shiftY;
              item.x2 = init.x2 + shiftX;
              item.y2 = init.y2 + shiftY;
            } else if (item.type === "pen" && init.points) {
              item.points = init.points.map((p) => ({ x: p.x + shiftX, y: p.y + shiftY }));
            } else {
              item.x = newCx;
              item.y = newCy;
            }
          }
        }
      }
      drawBoard();
      return;
    }

    if (tr.mode === "resize") {
      const b = tr.box;
      const localDelta = rotateVec(pt.x - tr.startPt.x, pt.y - tr.startPt.y, -(b.rotation || 0));
      let left = -b.w / 2;
      let right = b.w / 2;
      let top = -b.h / 2;
      let bottom = b.h / 2;
      const h = tr.handle;

      if (h.includes("w")) left += localDelta.x;
      if (h.includes("e")) right += localDelta.x;
      if (h.includes("n")) top += localDelta.y;
      if (h.includes("s")) bottom += localDelta.y;

      const minW = 36;
      const minH = 28;
      if (right - left < minW) {
        if (h.includes("w")) left = right - minW;
        else right = left + minW;
      }
      if (bottom - top < minH) {
        if (h.includes("n")) top = bottom - minH;
        else bottom = top + minH;
      }

      const newW = right - left;
      const newH = bottom - top;
      const scaleX = newW / Math.max(1, b.w);
      const scaleY = newH / Math.max(1, b.h);
      const localCenterShift = rotateVec((left + right) / 2, (top + bottom) / 2, b.rotation || 0);
      const newBoxCx = b.cx + localCenterShift.x;
      const newBoxCy = b.cy + localCenterShift.y;

      for (const init of tr.items) {
        const rel = rotateVec(init.cx - b.cx, init.cy - b.cy, -(b.rotation || 0));
        const scaledRel = rotateVec(rel.x * scaleX, rel.y * scaleY, b.rotation || 0);
        const itemCx = newBoxCx + scaledRel.x;
        const itemCy = newBoxCy + scaledRel.y;

        if (init.kind === "node") {
          const node = state.nodesById.get(init.id);
          if (node) {
            const w = Math.max(48, Math.round(init.w * scaleX));
            const hPx = Math.max(36, Math.round(init.h * scaleY));
            node.x = itemCx;
            node.y = itemCy;
            node.width = w;
            node.height = hPx;
            node.moved = true;
            state.manualPositions.set(init.id, { x: itemCx, y: itemCy });
            state.customSizes.set(init.id, { w, h: hPx });
          }
        } else {
          const item = state.annotations.find((a) => a.id === init.id);
          if (!item) continue;
          if (item.type === "note") {
            item.x = itemCx;
            item.y = itemCy;
            item.w = Math.max(80, Math.round(init.w * scaleX));
            item.h = Math.max(60, Math.round(init.h * scaleY));
          } else if (item.type === "text") {
            item.x = itemCx;
            item.y = itemCy;
            item.fontSize = Math.max(10, Math.min(72, Math.round(init.fontSize * Math.max(scaleX, scaleY))));
          } else if (item.type === "line" || item.type === "arrow") {
            const p1 = rotateVec(init.x1 - b.cx, init.y1 - b.cy, -(b.rotation || 0));
            const p2 = rotateVec(init.x2 - b.cx, init.y2 - b.cy, -(b.rotation || 0));
            const w1 = rotateVec(p1.x * scaleX, p1.y * scaleY, b.rotation || 0);
            const w2 = rotateVec(p2.x * scaleX, p2.y * scaleY, b.rotation || 0);
            item.x1 = newBoxCx + w1.x;
            item.y1 = newBoxCy + w1.y;
            item.x2 = newBoxCx + w2.x;
            item.y2 = newBoxCy + w2.y;
          } else if (item.type === "pen" && init.points) {
            item.points = init.points.map((p) => {
              const lp = rotateVec(p.x - b.cx, p.y - b.cy, -(b.rotation || 0));
              const wp = rotateVec(lp.x * scaleX, lp.y * scaleY, b.rotation || 0);
              return { x: newBoxCx + wp.x, y: newBoxCy + wp.y };
            });
          }
        }
      }
      drawBoard();
    }
  }

  board.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0 && ev.button !== 1) return;
    if (state.editingTarget) commitInlineEditor(false);
    const pt = clientToSvg(ev.clientX, ev.clientY);

    if (ev.button === 1 || state.spacePressed || state.activeTool === "hand") {
      state.isPanning = true;
      state.panStartClient = { x: ev.clientX, y: ev.clientY };
      state.panStartViewBox = { x: state.viewBox.x, y: state.viewBox.y };
      board.classList.add("is-panning");
      board.setPointerCapture(ev.pointerId);
      return;
    }

    if (state.activeTool === "eraser") {
      state.erasingActive = true;
      state.erasePushed = false;
      eraseAtPoint(pt);
      board.setPointerCapture(ev.pointerId);
      return;
    }

    if (state.activeTool === "select") {
      if (!ev.shiftKey) {
        clearSelection();
      }
      state.marquee = { start: pt, curr: pt };
      board.setPointerCapture(ev.pointerId);
      drawBoard();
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
    const pt = clientToSvg(ev.clientX, ev.clientY);

    if (state.erasingActive) {
      eraseAtPoint(pt);
      return;
    }

    if (state.transform) {
      applyTransformMove(pt, ev);
      return;
    }

    if (state.dragSelection) {
      if (!state.dragMoved) {
        if (Math.hypot(pt.x - state.dragStartPt.x, pt.y - state.dragStartPt.y) < 1.5) return;
        pushHistory();
        state.dragMoved = true;
      }
      const dx = pt.x - state.dragStartPt.x;
      const dy = pt.y - state.dragStartPt.y;
      for (const init of state.dragInitialItems) {
        if (init.kind === "node") {
          const node = state.nodesById.get(init.id);
          if (!node) continue;
          node.x = init.cx + dx;
          node.y = init.cy + dy;
          node.moved = true;
          state.manualPositions.set(init.id, { x: node.x, y: node.y });
        } else {
          const item = state.annotations.find((a) => a.id === init.id);
          if (!item) continue;
          if (item.type === "line" || item.type === "arrow") {
            item.x1 = init.x1 + dx;
            item.y1 = init.y1 + dy;
            item.x2 = init.x2 + dx;
            item.y2 = init.y2 + dy;
          } else if (item.type === "pen" && init.points) {
            item.points = init.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
          } else {
            item.x = init.cx + dx;
            item.y = init.cy + dy;
          }
        }
      }
      drawBoard();
      return;
    }

    if (state.marquee) {
      state.marquee.curr = pt;
      drawBoard();
      return;
    }

    if (state.draft) {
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

  function finalizeMarquee() {
    const m = state.marquee;
    state.marquee = null;
    if (!m) return;
    const minX = Math.min(m.start.x, m.curr.x);
    const minY = Math.min(m.start.y, m.curr.y);
    const maxX = Math.max(m.start.x, m.curr.x);
    const maxY = Math.max(m.start.y, m.curr.y);
    if (maxX - minX < 4 && maxY - minY < 4) {
      drawBoard();
      return;
    }

    const hits = [];
    for (const node of state.nodesById.values()) {
      const aabb = getAxisAlignedBoundsForBox({
        cx: node.x,
        cy: node.y,
        w: node.width,
        h: node.height,
        rotation: node.rotation || 0,
      });
      if (aabb.maxX >= minX && aabb.minX <= maxX && aabb.maxY >= minY && aabb.minY <= maxY) {
        hits.push({ kind: "node", id: node.id });
      }
    }
    for (const item of state.annotations) {
      const box = getElementBox({ kind: "annotation", id: item.id });
      if (!box) continue;
      const aabb = getAxisAlignedBoundsForBox(box);
      if (aabb.maxX >= minX && aabb.minX <= maxX && aabb.maxY >= minY && aabb.minY <= maxY) {
        hits.push({ kind: "annotation", id: item.id });
      }
    }
    state.selection = hits;
    drawBoard();
  }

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
      setSingleSelection("node", id);
      drawBoard();
      openInlineEditor({ kind: "node", id });
    } else if (d.tool === "arrow") {
      const endNode = findNodeAt(d.curr);
      if (d.startNodeId && endNode && d.startNodeId !== endNode.id && state.diagram) {
        pushHistory();
        state.diagram.edges.push({ from: d.startNodeId, to: endNode.id, label: "" });
        computeLayout(state.diagram, true);
        setSingleSelection("edge", state.diagram.edges.length - 1);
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
          rotation: 0,
        });
        setSingleSelection("annotation", id);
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
          rotation: 0,
        });
        setSingleSelection("annotation", id);
      }
      drawBoard();
    } else if (d.tool === "pen") {
      if (d.points.length >= 2) {
        pushHistory();
        const id = nextId("p");
        state.annotations.push({ id, type: "pen", points: d.points, rotation: 0 });
      }
      drawBoard();
    } else if (d.tool === "text") {
      pushHistory();
      const id = nextId("t");
      state.annotations.push({
        id,
        type: "text",
        x: d.start.x,
        y: d.start.y,
        text: "Text",
        fontSize: 16,
        rotation: 0,
      });
      setSingleSelection("annotation", id);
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
        rotation: 0,
      });
      setSingleSelection("annotation", id);
      drawBoard();
      openInlineEditor({ kind: "annotation", id });
    }

    if (!state.toolLocked && SINGLE_USE_TOOLS.has(d.tool)) {
      setActiveTool("select");
    }
  }

  function stopPointerInteraction() {
    state.dragSelection = false;
    state.dragStartPt = null;
    state.dragInitialItems = [];
    state.dragMoved = false;
    state.transform = null;
    state.erasingActive = false;
    state.erasePushed = false;
    state.isPanning = false;
    board.classList.remove("is-panning");
    if (state.marquee) {
      finalizeMarquee();
    }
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
      if (state.selection.length > 0) {
        let changed = false;
        for (const sel of state.selection) {
          if (sel.kind === "node" && state.diagram) {
            const rawNode = state.diagram.nodes.find((n) => n.id === sel.id);
            if (rawNode) {
              if (!changed) {
                pushHistory();
                changed = true;
              }
              rawNode.color = color;
            }
          } else if (sel.kind === "annotation") {
            const item = state.annotations.find((a) => a.id === sel.id);
            if (item && item.type === "note") {
              if (!changed) {
                pushHistory();
                changed = true;
              }
              item.color = color;
            }
          }
        }
        if (changed) {
          if (state.diagram) computeLayout(state.diagram, true);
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

  if (menuPasteLink && importDialog) {
    menuPasteLink.addEventListener("click", () => {
      closeMoreMenu();
      if (importInput) importInput.value = "";
      if (typeof importDialog.showModal === "function") {
        importDialog.showModal();
      } else {
        importDialog.setAttribute("open", "");
      }
    });
  }

  if (btnImportApply && importInput) {
    btnImportApply.addEventListener("click", () => {
      try {
        const { payload, truncated } = repairAndParseInput(importInput.value);
        pushHistory();
        state.manualPositions.clear();
        state.customSizes.clear();
        state.rotations.clear();
        loadDiagram(payload, { preserveManual: false, autoFit: true, keepError: truncated });
        if (truncated) {
          showError("Imported partial diagram (input was truncated).", true);
        }
        if (typeof importDialog.close === "function") importDialog.close();
      } catch (err) {
        showError(`Could not import diagram: ${err.message}`);
      }
    });
  }

  menuRelayout.addEventListener("click", () => {
    closeMoreMenu();
    if (!state.diagram || state.diagram.nodes.length === 0) return;
    pushHistory();
    state.manualPositions.clear();
    state.customSizes.clear();
    state.rotations.clear();
    computeLayout(state.diagram, false);
    drawBoard();
    fitView();
    announce("Diagram auto-layout applied");
  });

  if (menuLoadDemo) {
    menuLoadDemo.addEventListener("click", () => {
      closeMoreMenu();
      pushHistory();
      state.manualPositions.clear();
      state.customSizes.clear();
      state.rotations.clear();
      loadDiagram(DEMO_DIAGRAM, { preserveManual: false, autoFit: true });
    });
  }

  menuClear.addEventListener("click", () => {
    closeMoreMenu();
    if (!hasAnyContent()) return;
    pushHistory();
    state.diagram = null;
    state.nodesById = new Map();
    state.edges = [];
    state.manualPositions.clear();
    state.customSizes.clear();
    state.rotations.clear();
    state.annotations = [];
    clearSelection();
    drawBoard();
    announce("Canvas cleared");
  });

  document.addEventListener("paste", (ev) => {
    if (state.editingTarget) return;
    const tag = document.activeElement ? document.activeElement.tagName : "";
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    const text = ev.clipboardData ? ev.clipboardData.getData("text/plain") : "";
    if (!text || (!text.includes("?q=") && !text.includes("#d=") && !text.includes('"nodes"'))) return;
    ev.preventDefault();
    try {
      const { payload, truncated } = repairAndParseInput(text);
      pushHistory();
      state.manualPositions.clear();
      state.customSizes.clear();
      state.rotations.clear();
      loadDiagram(payload, { preserveManual: false, autoFit: true, keepError: truncated });
      if (truncated) {
        showError("Pasted link was truncated—loaded partial diagram.", true);
      } else {
        announce("Imported diagram from clipboard");
      }
    } catch (err) {
      showError(`Clipboard paste failed: ${err.message}`);
    }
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
      clearSelection();
      setActiveTool("select");
      drawBoard();
      return;
    }

    if (ev.key === "Delete" || ev.key === "Backspace") {
      if (state.selection.length > 0) {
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
        'JSON format: {"dir":"LR","nodes":[{"id":"1","label":"Short+text","shape":"box","color":"%23fef08a"}],"edges":[{"from":"1","to":"2","label":"verb"}]}',
        "Shapes: box, circle, diamond, pill. Keep labels under 4 words. CRITICAL: Never put raw spaces or # anywhere in the URL—replace spaces with + (e.g. API+Gateway) and # with %23.",
      ].join("\n");
    }
  }

  function installClosedByFallback(dialog) {
    if (!dialog || "closedBy" in HTMLDialogElement.prototype) return;
    const outside = (ev) => {
      const r = dialog.getBoundingClientRect();
      return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;
    };
    let pressedOutside = false;
    dialog.addEventListener("pointerdown", (ev) => {
      pressedOutside = outside(ev);
    });
    dialog.addEventListener("pointerup", (ev) => {
      if (pressedOutside && outside(ev)) dialog.close();
    });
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
    installClosedByFallback(connectDialog);
  }
  installClosedByFallback(importDialog);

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
            "Link was cut off at an unencoded space. Copy the full link/message from AI and press ⌘V (or use ⋮ → Import Link / JSON) to load all nodes.",
            true
          );
        }
      }
    } catch (err) {
      showError(`Failed to load diagram: ${err.message}`);
    }
  }

  window.addEventListener("hashchange", () => {
    const hash = window.location.hash || "";
    if (hash.startsWith("#d=")) {
      try {
        state.manualPositions.clear();
        state.customSizes.clear();
        state.rotations.clear();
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
