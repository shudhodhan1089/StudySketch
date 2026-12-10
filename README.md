# StudySketch

**Turn AI explanations into clean, hand-drawn diagrams in one click.**

StudySketch is a free, open-source, Excalidraw-style whiteboard and lightweight MCP server built for **ChatGPT**, **Claude**, and **Gemini**. Instead of wrestling with broken ASCII art or massive raw SVG/JSON, your AI sends a tiny diagram description and StudySketch automatically lays it out and renders it in a warm, sketch-style interactive canvas.

---

## Demo

<!-- Paste your screenshot or GIF directly below this line, or replace the path with docs/demo.png -->

![StudySketch Demo](docs/demo.png)

---

## What You Can Do

* **AI-Generated Diagrams & Live Updates:** Ask ChatGPT, Claude, or Gemini to visualize a concept, flowchart, or study guide—either as a shareable one-click link (`#d=` / `?q=`) or as a **live board** (`?room=`) that updates in real time as you chat.
* **Edit & Sketch Directly on the Canvas:** Use the floating tools palette on the right to:
  * **Move & Pan:** Select (`V`) and drag nodes (arrows stay attached) or Pan (`H` / `Space` + drag).
  * **Add Shapes & Connectors:** Draw Boxes (`R`), Diamonds (`D`), Ellipses (`O`), Arrows (`A`), and Lines (`L`).
  * **Annotate Freely:** Sketch with the Pen (`P`), drop Text (`T`) or Sticky Notes (`N`), and Erase (`E`).
  * **Inline Text Editing:** Double-click any node, arrow label, text, or sticky note to edit it in place.
  * **More Actions (`⋮`) & Lock (`🔒`):** Pick fill colors, Undo/Redo (`⌘Z` / `⇧⌘Z`), copy a shareable `#d=` link, re-run Auto-Layout, or lock the current drawing tool.
* **Layout & Export:** Switch between Left-to-Right and Top-to-Bottom (`LR ↔ TB`), `Fit View`, and export crisp **SVG** or **2× Retina PNG** images.

---

## Connect to ChatGPT, Claude, or Gemini

Once StudySketch is running (either your hosted Render URL or `http://localhost:8000`), open the whiteboard and click **Connect AI** in the top toolbar to copy ready-to-paste URLs and prompts:

| Platform | Direct MCP (Paid / CLI / Desktop) | Free Web Chat (No MCP Needed) |
| --- | --- | --- |
| **Claude** | Add custom MCP connector using `<YOUR_URL>/mcp` (or `stdio` in Claude Desktop) | Paste the **Free Web Prompt** from **Connect AI** into a Project or chat |
| **ChatGPT** | **Settings → MCP Servers** using `<YOUR_URL>/mcp` | Paste the **Free Web Prompt** from **Connect AI** into **Custom Instructions** |
| **Gemini** | Add `httpUrl: "<YOUR_URL>/mcp"` to `~/.gemini/settings.json` in Gemini CLI | Paste the **Free Web Prompt** from **Connect AI** into a **Custom Gem** or **Saved Info** |

> **Tip:** Both modern **Streamable HTTP** (`/mcp`) and legacy **SSE** (`/sse`) MCP endpoints are supported out of the box.

---

## Why StudySketch Uses ~35× Fewer Tokens

| Approach | Typical Output per Diagram | Total MCP Tool Docstrings |
| --- | --- | --- |
| Raw Excalidraw JSON / SVG | ~2,500 tokens | Hundreds of tokens |
| **StudySketch Micro-Schema** | **~70 tokens** (full) / **~25 tokens** (patch) | **32 words** across 2 tools |

Layout (`Dagre`) and hand-drawn rendering (`Rough.js`) happen in your browser, keeping AI responses fast and cheap.

---

## Deploy Your Own for Free (Render)

1. Push this repository to GitHub (`.tmp/`, `.env`, and `.venv/` are already git-ignored).
2. In [Render](https://dashboard.render.com/), select **New + → Blueprint** and choose your repo (uses [`render.yaml`](render.yaml) on the `free` plan).
3. Wait ~1–2 minutes for the build. Open `https://<your-app>.onrender.com`, click **Load Demo Diagram**, and click **Connect AI** to copy your live links.

*(Optional: If you use a custom domain, set `BOARD_URL` to your custom URL in Render's **Environment** tab.)*

---

## Run Locally (Self-Hosting / Development)

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
cp .env.example .env
.venv/bin/python execution/mcp_server.py --transport http --port 8000
```

Open `http://localhost:8000` in your browser and click **Load Demo Diagram**.

To generate local config snippets into `.tmp/configs/` (including Claude Desktop `stdio` config):

```bash
.venv/bin/python execution/generate_client_configs.py
```

### Verification

```bash
.venv/bin/python execution/schema_validator.py --self-test
.venv/bin/python execution/verify_e2e.py
```
