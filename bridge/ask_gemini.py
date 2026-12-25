"""CLI client for sending prompts and file/screenshot attachments to Gemini Web via local bridge."""

import argparse
import base64
import json
import mimetypes
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

DEFAULT_URL = "http://127.0.0.1:8766"
MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024
MAX_ATTACHMENTS = 5
MAX_CONTEXT_FILE_BYTES = 512 * 1024

CODE_FENCE_RE = re.compile(r"```([^\n`]*)\n(.*?)```", re.DOTALL)
PATH_COMMENT_RE = re.compile(
    r"^(?:#|//|<!--|/\*|--)\s*(?:file(?:path)?|path)\s*:\s*([^\r\n*>]+?)(?:\s*(?:-->|\*/))?\s*$",
    re.IGNORECASE,
)


def http_json(url: str, payload: Optional[Dict[str, Any]] = None, timeout: float = 320.0) -> Tuple[int, Dict[str, Any]]:
    """Perform a local HTTP GET or POST JSON request without using external packages."""
    data = None
    headers = {}
    method = "GET"
    if payload is not None:
        method = "POST"
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"

    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return resp.status, json.loads(raw)
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            return exc.code, json.loads(raw)
        except Exception:
            return exc.code, {"ok": False, "errorCode": "HTTP_ERROR", "error": raw or str(exc)}


def encode_attachments(paths: List[str]) -> List[Dict[str, str]]:
    """Read local image/text files and base64-encode them for the browser extension."""
    if len(paths) > MAX_ATTACHMENTS:
        raise ValueError(f"Too many attachments ({len(paths)}); maximum is {MAX_ATTACHMENTS}.")

    items: List[Dict[str, str]] = []
    for raw_path in paths:
        p = Path(raw_path)
        if not p.is_file():
            raise FileNotFoundError(f"Attachment not found: {raw_path}")
        size = p.stat().st_size
        if size > MAX_ATTACHMENT_BYTES:
            raise ValueError(f"Attachment '{p.name}' is {size} bytes (max {MAX_ATTACHMENT_BYTES}).")
        mime_type, _ = mimetypes.guess_type(str(p))
        if not mime_type:
            mime_type = "application/octet-stream"
        data_b64 = base64.b64encode(p.read_bytes()).decode("ascii")
        items.append({"name": p.name, "mimeType": mime_type, "dataBase64": data_b64})
    return items


def build_context_bundle(paths: List[str]) -> str:
    """Read local text files directly from disk so the caller never has to re-type them."""
    blocks: List[str] = []
    for raw_path in paths:
        p = Path(raw_path)
        if not p.is_file():
            raise FileNotFoundError(f"Context file not found: {raw_path}")
        size = p.stat().st_size
        if size > MAX_CONTEXT_FILE_BYTES:
            raise ValueError(f"Context file '{p.name}' is {size} bytes (max {MAX_CONTEXT_FILE_BYTES}).")
        content = p.read_text(encoding="utf-8", errors="replace").rstrip("\n")
        ext = p.suffix.lstrip(".")
        blocks.append(f"=== FILE: {p.name} ({raw_path}) ===\n```{ext}\n{content}\n```")
    return "\n\n".join(blocks)


def ensure_bridge_started(base_url: str, wait_sec: float = 8.0) -> None:
    """Start bridge_server.py detached if unreachable and wait briefly for Firefox."""
    try:
        code, info = http_json(f"{base_url}/status", timeout=2.0)
        if code == 200 and info.get("bridgeRunning"):
            return
    except Exception:
        pass

    server_script = Path(__file__).resolve().with_name("bridge_server.py")
    if not server_script.is_file():
        return

    log_path = Path(os.environ.get("TEMP", ".")) / "gemini_bridge_server.log"
    creationflags = 0x00000008 | 0x00000200 | 0x08000000  # DETACHED | NEW_GROUP | NO_WINDOW
    with open(log_path, "ab") as log_file:
        subprocess.Popen(
            [sys.executable, str(server_script)],
            stdin=subprocess.DEVNULL,
            stdout=log_file,
            stderr=subprocess.STDOUT,
            creationflags=creationflags,
            close_fds=True,
        )

    deadline = time.monotonic() + wait_sec
    while time.monotonic() < deadline:
        time.sleep(0.5)
        try:
            code, info = http_json(f"{base_url}/status", timeout=2.0)
            if code == 200 and info.get("extensionConnected"):
                return
        except Exception:
            pass


def extract_named_code_blocks(markdown: str, extract_dir: Path) -> List[str]:
    """Extract fenced code blocks with safe relative file paths into extract_dir."""
    extract_dir.mkdir(parents=True, exist_ok=True)
    root = extract_dir.resolve()
    written: List[str] = []

    for match in CODE_FENCE_RE.finditer(markdown):
        header = match.group(1).strip()
        body = match.group(2)
        rel_path: Optional[str] = None

        if ":" in header:
            _, candidate = header.split(":", 1)
            candidate = candidate.strip()
            if candidate and not candidate.startswith(("http://", "https://")):
                rel_path = candidate

        if not rel_path:
            lines = body.splitlines()
            if lines:
                m = PATH_COMMENT_RE.match(lines[0].strip())
                if m:
                    rel_path = m.group(1).strip()
                    body = "\n".join(lines[1:]) + ("\n" if body.endswith("\n") else "")

        if not rel_path:
            continue

        rel_clean = rel_path.replace("\\", "/").lstrip("/")
        target = (root / rel_clean).resolve()
        try:
            common = os.path.commonpath([str(root), str(target)])
        except ValueError:
            continue
        if common != str(root) or target == root:
            continue

        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(body, encoding="utf-8")
        written.append(str(target.relative_to(root)))

    return written


def print_status(base_url: str) -> int:
    """Print bridge, agy, and Firefox extension connection status."""
    try:
        code, info = http_json(f"{base_url}/status", timeout=5.0)
    except Exception as exc:
        print(f"STATUS: Bridge server unreachable at {base_url} ({exc})")
        print("HINT: Start bridge_server.py using start_bridge.bat or 'py bridge_server.py'.")
        return 1

    if code != 200:
        print(f"STATUS: Unexpected response HTTP {code}: {info}")
        return 1

    ext_state = info.get("extensionState") or {}
    print(f"Bridge Server:      RUNNING ({base_url})")
    print(f"Antigravity (agy):  {'RUNNING' if info.get('agyRunning') else 'NOT DETECTED'}")
    print(f"Firefox Extension:  {'CONNECTED' if info.get('extensionConnected') else 'OFFLINE'}")
    print(f"Bridge Switch:      {'ON' if ext_state.get('bridgeEnabled') else 'OFF'}")
    print(
        f"Selected Tab:       {ext_state.get('selectedTabTitle') or 'None'} "
        f"(RAM Protected: {'Yes' if ext_state.get('ramProtected') else 'No'})"
    )
    print(f"Expected Model:     {ext_state.get('expectedModel') or 'Not pinned yet'}")
    print(f"Gemini Web Model:   {ext_state.get('selectedModel') or 'Unknown (click Test Selected or run a prompt)'}")
    print(f"Antigravity Tab:    {'OPEN' if ext_state.get('antigravityTabOpen') else 'NOT FOUND'}")
    if ext_state.get("lastError"):
        print(f"Last Error:         {ext_state.get('lastError')}")
    return 0


def exit_code_for_error(error_code: str) -> int:
    if error_code in ("EXTENSION_OFFLINE", "BRIDGE_PAUSED", "NO_TAB_SELECTED", "BUSY"):
        return 2
    if error_code in ("CAPTCHA_DETECTED", "AUTH_REQUIRED", "RATE_LIMITED"):
        return 3
    if error_code in (
        "MODEL_HIGH_DEMAND_FALLBACK",
        "MODEL_SWITCHED_TO_AUTO",
        "MODEL_CHANGED",
        "QUOTA_LIMIT_REACHED",
    ):
        return 5
    return 4


def main() -> int:
    parser = argparse.ArgumentParser(description="Send a prompt to Gemini Web via local bridge.")
    parser.add_argument("--url", default=DEFAULT_URL, help="Bridge server base URL")
    parser.add_argument("--status", action="store_true", help="Check bridge and extension status")
    parser.add_argument("--auto-start", action="store_true", help="Start bridge_server.py if offline")
    parser.add_argument("--prompt", help="Prompt text directly")
    parser.add_argument("--prompt-file", help="Path to a UTF-8 file containing the prompt")
    parser.add_argument(
        "--context-file",
        action="append",
        default=[],
        help="Text/code/spec file to embed automatically in the prompt (repeatable)",
    )
    parser.add_argument(
        "--attach",
        action="append",
        default=[],
        help="Local screenshot or file path to attach (can be repeated)",
    )
    parser.add_argument("--out", help="Path to write the full Gemini reply Markdown")
    parser.add_argument(
        "--extract-dir",
        help="Optional directory to save fenced code blocks that specify a file path",
    )
    parser.add_argument("--timeout", type=int, default=480, help="Max wait seconds (default 480)")
    args = parser.parse_args()

    base_url = args.url.rstrip("/")

    if args.auto_start:
        ensure_bridge_started(base_url)

    if args.status:
        return print_status(base_url)

    prompt_text = args.prompt or ""
    if args.prompt_file:
        pf = Path(args.prompt_file)
        if not pf.is_file():
            print(f"ERROR: Prompt file not found: {args.prompt_file}", file=sys.stderr)
            return 1
        file_text = pf.read_text(encoding="utf-8")
        prompt_text = f"{prompt_text.strip()}\n\n{file_text}".strip() if prompt_text.strip() else file_text

    if args.context_file:
        try:
            bundle = build_context_bundle(args.context_file)
            prompt_text = f"{prompt_text.strip()}\n\n{bundle}".strip() if prompt_text.strip() else bundle
        except Exception as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            return 1

    if not prompt_text.strip() and not args.attach:
        print("ERROR: Provide --prompt, --prompt-file, --attach, or --status.", file=sys.stderr)
        return 1

    try:
        attachments = encode_attachments(args.attach)
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    payload = {
        "prompt": prompt_text,
        "attachments": attachments,
        "timeoutSec": args.timeout,
    }

    try:
        _, resp = http_json(f"{base_url}/ask", payload=payload, timeout=float(args.timeout) + 30.0)
    except Exception as exc:
        print(f"ERROR: Bridge server unreachable at {base_url} ({exc})", file=sys.stderr)
        return 1

    if not resp.get("ok"):
        err_code = resp.get("errorCode") or "UNKNOWN_ERROR"
        err_msg = resp.get("error") or "Unknown error"
        if resp.get("expectedModel") or resp.get("actualModel"):
            print(
                f"MODEL CHECK: expected={resp.get('expectedModel') or 'unknown'} | "
                f"actual={resp.get('actualModel') or resp.get('model') or 'unknown'}",
                file=sys.stderr,
            )
        if resp.get("detectedNotice"):
            print(f"DETECTED NOTICE: {resp['detectedNotice']}", file=sys.stderr)
        partial = resp.get("partialMarkdown")
        if partial and args.out and exit_code_for_error(err_code) == 4:
            out_path = Path(args.out)
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(partial, encoding="utf-8")
            print(f"Saved partial output before cut-off to: {args.out}", file=sys.stderr)
        print(f"{err_code}: {err_msg}", file=sys.stderr)
        return exit_code_for_error(err_code)

    markdown = resp.get("markdown") or ""
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(markdown, encoding="utf-8")

    extracted: List[str] = []
    if args.extract_dir and markdown:
        extracted = extract_named_code_blocks(markdown, Path(args.extract_dir))

    # Print compact summary to stdout so caller context stays tiny
    non_empty = [line for line in markdown.splitlines() if line.strip()]
    preview = non_empty[:12]
    fences = CODE_FENCE_RE.findall(markdown)
    langs = [h.strip() or "text" for h, _ in fences]
    model_str = resp.get("model") or "unknown"

    print(f"OK | model={model_str} | chars={len(markdown)} | code_blocks={len(fences)} ({', '.join(langs[:8]) or 'none'})")
    if resp.get("attachmentStatus"):
        print(f"Attachments: {resp['attachmentStatus']}")
    if args.out:
        print(f"Saved reply: {args.out}")
    if extracted:
        print(f"Extracted files ({len(extracted)}): {', '.join(extracted)}")
    print("--- Preview (first lines) ---")
    for line in preview:
        print(line[:200])
    if len(non_empty) > len(preview):
        print(f"... ({len(non_empty) - len(preview)} more non-empty lines in saved file)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
