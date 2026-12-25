"""Local HTTP long-polling bridge between Antigravity CLI and Firefox Gemini Web Bridge."""

import argparse
import ctypes
from ctypes import wintypes
import json
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, Optional

TH32CS_SNAPPROCESS = 0x00000002
INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value


class _PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", wintypes.DWORD),
        ("cntUsage", wintypes.DWORD),
        ("th32ProcessID", wintypes.DWORD),
        ("th32DefaultHeapID", ctypes.c_size_t),
        ("th32ModuleID", wintypes.DWORD),
        ("cntThreads", wintypes.DWORD),
        ("th32ParentProcessID", wintypes.DWORD),
        ("pcPriClassBase", wintypes.LONG),
        ("dwFlags", wintypes.DWORD),
        ("szExeFile", wintypes.WCHAR * 260),
    ]


def _any_process_exists(exe_names) -> bool:
    """Check running Windows processes via Win32 Toolhelp snapshot in milliseconds."""
    kernel32 = ctypes.windll.kernel32
    kernel32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    kernel32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    kernel32.Process32FirstW.restype = wintypes.BOOL
    kernel32.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(_PROCESSENTRY32W)]
    kernel32.Process32NextW.restype = wintypes.BOOL
    kernel32.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(_PROCESSENTRY32W)]
    kernel32.CloseHandle.restype = wintypes.BOOL
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]

    snap = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if snap == INVALID_HANDLE_VALUE or not snap:
        return False
    try:
        entry = _PROCESSENTRY32W()
        entry.dwSize = ctypes.sizeof(_PROCESSENTRY32W)
        if not kernel32.Process32FirstW(snap, ctypes.byref(entry)):
            return False
        targets = {name.lower() for name in exe_names}
        while True:
            if entry.szExeFile.lower() in targets:
                return True
            if not kernel32.Process32NextW(snap, ctypes.byref(entry)):
                break
        return False
    finally:
        kernel32.CloseHandle(snap)

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8766
MIN_COOLDOWN_SEC = 10.0
POLL_WAIT_SEC = 20.0
EXTENSION_STALE_SEC = 35.0
AGY_CHECK_TTL_SEC = 5.0
MAX_BODY_BYTES = 25 * 1024 * 1024


class BridgeState:
    """Thread-safe coordinator for extension state, cooldowns, and active prompt jobs."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._poll_cond = threading.Condition(self._lock)
        self._ask_lock = threading.Lock()

        self.extension_state: Dict[str, Any] = {
            "bridgeEnabled": False,
            "selectedTabId": None,
            "selectedTabTitle": None,
            "selectedModel": None,
            "expectedModel": None,
            "ramProtected": False,
            "antigravityTabOpen": False,
            "geminiTabsCount": 0,
            "lastError": None,
        }
        self.last_extension_seen: float = 0.0
        self.pending_job: Optional[Dict[str, Any]] = None
        self.active_job_id: Optional[str] = None
        self.job_events: Dict[str, threading.Event] = {}
        self.job_results: Dict[str, Dict[str, Any]] = {}
        self.last_dispatch_time: float = 0.0

        self._agy_last_check: float = 0.0
        self._agy_running: bool = False

    def is_agy_running(self) -> bool:
        """Check whether agy.exe or agy_patched.exe is currently running."""
        now = time.monotonic()
        with self._lock:
            if now - self._agy_last_check < AGY_CHECK_TTL_SEC:
                return self._agy_running

        running = False
        try:
            running = _any_process_exists(("agy.exe", "agy_patched.exe"))
        except Exception:
            running = False

        with self._lock:
            self._agy_last_check = time.monotonic()
            self._agy_running = running
            return running

    def update_extension_state(self, state: Dict[str, Any]) -> None:
        """Update cached browser extension status from poll or push updates."""
        with self._lock:
            if isinstance(state, dict):
                self.extension_state.update(state)
            self.last_extension_seen = time.monotonic()

    def get_status(self) -> Dict[str, Any]:
        """Return a snapshot of local server, agy, and Firefox extension status."""
        agy_running = self.is_agy_running()
        now = time.monotonic()
        with self._lock:
            connected = (
                self.last_extension_seen > 0
                and (now - self.last_extension_seen) <= EXTENSION_STALE_SEC
            )
            cooldown_rem = max(0.0, MIN_COOLDOWN_SEC - (now - self.last_dispatch_time))
            return {
                "bridgeRunning": True,
                "agyRunning": agy_running,
                "extensionConnected": connected,
                "extensionState": dict(self.extension_state),
                "busy": self.active_job_id is not None,
                "cooldownRemainingSec": round(cooldown_rem, 1),
            }

    def wait_for_job(self, client_state: Dict[str, Any]) -> Dict[str, Any]:
        """Long-poll endpoint for Firefox background.js to receive the next prompt job."""
        agy_running = self.is_agy_running()
        with self._poll_cond:
            if isinstance(client_state, dict):
                self.extension_state.update(client_state)
            self.last_extension_seen = time.monotonic()

            if self.pending_job is None:
                self._poll_cond.wait(timeout=POLL_WAIT_SEC)
                self.last_extension_seen = time.monotonic()

            job = self.pending_job
            self.pending_job = None
            return {
                "job": job,
                "agyRunning": agy_running,
            }

    def submit_result(self, payload: Dict[str, Any]) -> bool:
        """Deliver completed job output from the extension back to the waiting CLI call."""
        job_id = payload.get("jobId")
        if not job_id:
            return False
        with self._lock:
            self.last_extension_seen = time.monotonic()
            ev = self.job_events.get(job_id)
            if ev is None:
                return False
            self.job_results[job_id] = payload
            if self.active_job_id == job_id:
                self.active_job_id = None
            ev.set()
            return True

    def dispatch_ask(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        """Queue one prompt + optional attachments, enforce cooldown, and wait for result."""
        prompt = (payload.get("prompt") or "").strip()
        attachments = payload.get("attachments") or []
        timeout_sec = float(payload.get("timeoutSec") or 480.0)
        timeout_sec = max(30.0, min(timeout_sec, 900.0))

        if not prompt and not attachments:
            return {
                "ok": False,
                "httpStatus": 400,
                "errorCode": "EMPTY_PROMPT",
                "error": "Prompt and attachments are both empty.",
            }

        with self._ask_lock:
            now = time.monotonic()
            with self._lock:
                connected = (
                    self.last_extension_seen > 0
                    and (now - self.last_extension_seen) <= EXTENSION_STALE_SEC
                )
                if not connected:
                    return {
                        "ok": False,
                        "httpStatus": 503,
                        "errorCode": "EXTENSION_OFFLINE",
                        "error": (
                            "Firefox Gemini Web Bridge extension is not connected. "
                            "Open Firefox and check the extension toolbar icon."
                        ),
                    }
                if not self.extension_state.get("bridgeEnabled"):
                    return {
                        "ok": False,
                        "httpStatus": 409,
                        "errorCode": "BRIDGE_PAUSED",
                        "error": (
                            "The extension Bridge switch is turned OFF in Firefox. "
                            "Turn it ON in the extension popup to allow prompts."
                        ),
                    }
                if not self.extension_state.get("selectedTabId"):
                    return {
                        "ok": False,
                        "httpStatus": 409,
                        "errorCode": "NO_TAB_SELECTED",
                        "error": (
                            "No target Gemini tab is selected. Open the extension popup "
                            "in Firefox and pick a Gemini tab."
                        ),
                    }
                if self.active_job_id is not None:
                    return {
                        "ok": False,
                        "httpStatus": 409,
                        "errorCode": "BUSY",
                        "error": "Another Gemini Web request is already in progress.",
                    }

                wait_cooldown = max(
                    0.0, MIN_COOLDOWN_SEC - (now - self.last_dispatch_time)
                )

            if wait_cooldown > 0:
                time.sleep(wait_cooldown)

            job_id = str(uuid.uuid4())
            ev = threading.Event()
            job = {
                "id": job_id,
                "prompt": prompt,
                "attachments": attachments,
                "timeoutSec": timeout_sec,
            }

            with self._poll_cond:
                # Re-check state after cooldown sleep
                if not self.extension_state.get("bridgeEnabled"):
                    return {
                        "ok": False,
                        "httpStatus": 409,
                        "errorCode": "BRIDGE_PAUSED",
                        "error": "Extension Bridge switch was turned OFF during cooldown.",
                    }
                if not self.extension_state.get("selectedTabId"):
                    return {
                        "ok": False,
                        "httpStatus": 409,
                        "errorCode": "NO_TAB_SELECTED",
                        "error": "Target Gemini tab was deselected during cooldown.",
                    }
                self.active_job_id = job_id
                self.job_events[job_id] = ev
                self.pending_job = job
                self.last_dispatch_time = time.monotonic()
                self._poll_cond.notify_all()

            finished = ev.wait(timeout=timeout_sec + 15.0)
            with self._lock:
                self.job_events.pop(job_id, None)
                result = self.job_results.pop(job_id, None)
                if self.active_job_id == job_id:
                    self.active_job_id = None
                if self.pending_job and self.pending_job.get("id") == job_id:
                    self.pending_job = None

            if not finished or result is None:
                return {
                    "ok": False,
                    "httpStatus": 504,
                    "errorCode": "TIMEOUT",
                    "error": f"Timed out after {int(timeout_sec)}s waiting for Gemini Web response.",
                }

            if result.get("ok"):
                result["httpStatus"] = 200
                return result

            code = result.get("errorCode") or "EXTENSION_ERROR"
            if code in ("CAPTCHA_DETECTED", "AUTH_REQUIRED", "RATE_LIMITED"):
                result["httpStatus"] = 403
            elif code in (
                "BRIDGE_PAUSED",
                "NO_TAB_SELECTED",
                "MODEL_HIGH_DEMAND_FALLBACK",
                "MODEL_SWITCHED_TO_AUTO",
                "MODEL_CHANGED",
                "QUOTA_LIMIT_REACHED",
            ):
                result["httpStatus"] = 409
            else:
                result["httpStatus"] = 502
            return result


STATE = BridgeState()


class BridgeRequestHandler(BaseHTTPRequestHandler):
    """HTTP handler for local CLI and Firefox extension endpoints."""

    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        timestamp = time.strftime("%H:%M:%S")
        print(f"[{timestamp}] {format % args}", flush=True)

    def _is_allowed_origin(self) -> bool:
        origin = self.headers.get("Origin")
        if not origin:
            return True
        return origin.startswith("moz-extension://")

    def _send_json(self, status_code: int, body: Dict[str, Any]) -> None:
        raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        origin = self.headers.get("Origin")
        if origin and origin.startswith("moz-extension://"):
            self.send_header("Access-Control-Allow-Origin", origin)
        self.end_headers()
        self.wfile.write(raw)

    def _read_json_body(self) -> Optional[Dict[str, Any]]:
        length_hdr = self.headers.get("Content-Length")
        if not length_hdr:
            return {}
        try:
            length = int(length_hdr)
        except ValueError:
            return None
        if length < 0 or length > MAX_BODY_BYTES:
            return None
        if length == 0:
            return {}
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except Exception:
            return None
        return data if isinstance(data, dict) else None

    def do_OPTIONS(self) -> None:
        if not self._is_allowed_origin():
            self._send_json(403, {"ok": False, "error": "Origin not allowed"})
            return
        self.send_response(204)
        origin = self.headers.get("Origin")
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:
        if not self._is_allowed_origin():
            self._send_json(403, {"ok": False, "error": "Origin not allowed"})
            return
        path = self.path.split("?", 1)[0]
        if path == "/status":
            self._send_json(200, STATE.get_status())
            return
        self._send_json(404, {"ok": False, "error": f"Unknown endpoint: {path}"})

    def do_POST(self) -> None:
        if not self._is_allowed_origin():
            self._send_json(403, {"ok": False, "error": "Origin not allowed"})
            return
        path = self.path.split("?", 1)[0]
        body = self._read_json_body()
        if body is None:
            self._send_json(400, {"ok": False, "error": "Invalid or oversized JSON body."})
            return

        if path == "/poll":
            resp = STATE.wait_for_job(body)
            self._send_json(200, resp)
            return

        if path == "/state":
            STATE.update_extension_state(body)
            self._send_json(200, {"ok": True, "agyRunning": STATE.is_agy_running()})
            return

        if path == "/result":
            accepted = STATE.submit_result(body)
            self._send_json(200 if accepted else 404, {"ok": accepted})
            return

        if path == "/ask":
            resp = STATE.dispatch_ask(body)
            status = int(resp.pop("httpStatus", 200))
            self._send_json(status, resp)
            return

        self._send_json(404, {"ok": False, "error": f"Unknown endpoint: {path}"})


def main() -> None:
    parser = argparse.ArgumentParser(description="Local Gemini Web Bridge server")
    parser.add_argument("--host", default=DEFAULT_HOST, help="Bind host (default 127.0.0.1)")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="Bind port (default 8766)")
    args = parser.parse_args()

    server = ThreadingHTTPServer((args.host, args.port), BridgeRequestHandler)
    print(f"Gemini Web Bridge server running at http://{args.host}:{args.port}", flush=True)
    print("Waiting for Firefox extension and ask_gemini.py calls... (Ctrl+C to stop)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down bridge server.", flush=True)
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
