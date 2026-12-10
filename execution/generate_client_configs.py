"""Generate ready-to-paste client configs for Claude, Gemini, and ChatGPT into .tmp/configs/."""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

from dotenv import load_dotenv

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))


def generate_configs(output_dir: Path | None = None) -> list[Path]:
    """Write all 4 client config files and return their paths."""
    load_dotenv(REPO_ROOT / ".env")
    board_url = os.getenv("BOARD_URL", "http://localhost:8000").rstrip("/")
    python_bin = sys.executable
    server_script = str((REPO_ROOT / "execution" / "mcp_server.py").resolve())

    configs_dir = output_dir or (REPO_ROOT / ".tmp" / "configs")
    configs_dir.mkdir(parents=True, exist_ok=True)

    claude_cfg = {
        "mcpServers": {
            "studysketch": {
                "command": python_bin,
                "args": [server_script, "--transport", "stdio"],
                "env": {"BOARD_URL": board_url},
            }
        }
    }
    claude_path = configs_dir / "claude_desktop_config.json"
    claude_path.write_text(json.dumps(claude_cfg, indent=2) + "\n", encoding="utf-8")

    gemini_cfg = {
        "mcpServers": {
            "studysketch_local": {
                "command": python_bin,
                "args": [server_script, "--transport", "stdio"],
                "env": {"BOARD_URL": board_url},
            },
            "studysketch_remote": {
                "httpUrl": f"{board_url}/mcp",
            },
        }
    }
    gemini_path = configs_dir / "gemini_cli_settings.json"
    gemini_path.write_text(json.dumps(gemini_cfg, indent=2) + "\n", encoding="utf-8")

    chatgpt_desktop = (
        "ChatGPT Desktop -> Settings -> MCP Servers -> Add Server\n"
        "=========================================================\n"
        "Name: studysketch\n"
        f"Remote HTTP URL (if running --transport http): {board_url}/mcp\n"
        f"Local Command (stdio): {python_bin}\n"
        f"Args: {server_script} --transport stdio\n"
        f"Env: BOARD_URL={board_url}\n"
    )
    chatgpt_desktop_path = configs_dir / "chatgpt_desktop_mcp.txt"
    chatgpt_desktop_path.write_text(chatgpt_desktop, encoding="utf-8")

    chatgpt_free = (
        "When explaining concepts, processes, or study guides visually, output a "
        "StudySketch link using this exact format instead of raw SVG or ASCII art:\n"
        f"[Open StudySketch]({board_url}/?q=URL_ENCODED_JSON)\n"
        'JSON format: {"dir":"LR","nodes":[{"id":"1","label":"Short text",'
        '"shape":"box","color":"#fef08a"}],"edges":[{"from":"1","to":"2","label":"verb"}]}\n'
        "Shapes: box, circle, diamond, pill. Keep labels under 4 words. "
        "IMPORTANT: Percent-encode the entire JSON (spaces as %20, quotes as %22, # as %23) "
        "so there are zero raw spaces in the URL.\n"
    )
    chatgpt_free_path = configs_dir / "chatgpt_free_web_custom_instruction.txt"
    chatgpt_free_path.write_text(chatgpt_free, encoding="utf-8")

    return [claude_path, gemini_path, chatgpt_desktop_path, chatgpt_free_path]


def main() -> None:
    created = generate_configs()
    for path in created:
        print(f"Generated {path.relative_to(REPO_ROOT)}")


if __name__ == "__main__":
    main()
