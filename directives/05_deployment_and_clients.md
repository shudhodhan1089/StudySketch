# Directive 05: Deployment & Client Integrations

## Goal
Enable zero-cost deployment on Render and 1-minute client setup for Claude (Desktop & Web), Gemini (CLI & Web), and ChatGPT (Desktop & Web Free).

## Client Config Generation
- Run `.venv/bin/python execution/generate_client_configs.py` to generate 4 ready-to-paste files in `.tmp/configs/`:
  1. `claude_desktop_config.json` (local `stdio`)
  2. `gemini_cli_settings.json` (local `stdio` + remote `httpUrl` examples)
  3. `chatgpt_desktop_mcp.txt` (Settings -> MCP Servers fields)
  4. `chatgpt_free_web_custom_instruction.txt` (2-line instruction outputting `[Open StudySketch](<BOARD_URL>/?q=URL_ENCODED_JSON)`)
- Note: `.tmp/configs/` is git-ignored so local absolute paths are never committed.

## Free Render Deployment (`render.yaml`)
- Service type: `web`, runtime: `python`, plan: `free`
- Build command: `pip install -r requirements.txt`
- Start command: `python execution/mcp_server.py --transport http --host 0.0.0.0 --port $PORT`
- Environment variables:
  - `ROOM_TTL_SECONDS=7200`
  - `BOARD_URL=https://<your-render-service>.onrender.com` (set in Render dashboard once URL is assigned)

## Edge Cases & Learnings
- Render free-tier web services spin down after inactivity; SSE endpoints send `: keepalive\n\n` every 20s while active, and `web/app.js` handles EventSource reconnects automatically.
