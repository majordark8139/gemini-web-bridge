---
name: gemini-web-bridge
description: >-
  Offload heavy code generation, debugging analysis, and screenshot review to the user's open
  gemini.google.com tab (e.g., Neon High or Hydrogen High) via the local Firefox Web Bridge.
  Use ONLY when the user explicitly asks to use their Gemini browser chat, Neon High/Hydrogen High
  in the browser, or gemini-web-bridge.
---

# Gemini Web Bridge Skill

Use this workflow when the user asks you to collaborate with the model selected in their open
Firefox `gemini.google.com` tab. Keep Antigravity turns to a minimum—let Python bundle files and
start the bridge in a single command.

## 1. One-Command Dispatch (Never Re-Type Existing Files!)

Use `--auto-start` and `--context-file` so `ask_gemini.py` starts `bridge_server.py` (if needed)
and reads spec/source files straight from disk with **zero** wasted output tokens:

```powershell
py "C:\Users\DELL\.gemini\config\skills\gemini-web-bridge\ask_gemini.py" --auto-start --prompt "Implement/fix X. Return complete files inside fenced blocks labeled language:relative/path (e.g., python:src/app.py)." --context-file "path\to\file1.py" --context-file "path\to\spec.md" --out "$env:TEMP\gemini_reply.md" --extract-dir "$env:TEMP\gemini_stage"
```

- Add `--attach "path\to\screenshot.png"` whenever the user provided a screenshot or UI image.
- Pass `NotificationTimeoutSeconds: 120` on `run_command` and do **not** poll with `manage_task`
  while waiting—the system wakes you when `ask_gemini.py` finishes.

## 2. Apply Locally and Verify

1. Inspect `"$env:TEMP\gemini_stage"` (or read `"$env:TEMP\gemini_reply.md"` if no files extracted).
2. Copy/apply the files into the workspace and run local tests or build commands yourself.
3. Only query Gemini Web again if verification fails—pass the error log or `--attach` screenshot.

## 3. Safety & Error Handling Rules

- **Exit code 3 (`CAPTCHA_DETECTED`, `AUTH_REQUIRED`, `RATE_LIMITED`):** Stop immediately. Tell
  the user what appeared in Firefox and wait for them to resolve it manually and re-enable the
  bridge. Never attempt to bypass a CAPTCHA or sign-in screen.
- **Exit code 2 (`EXTENSION_OFFLINE`, `BRIDGE_PAUSED`, `NO_TAB_SELECTED`, `BUSY`):** Stop and
  tell the user in plain language to click the **Gemini Web Bridge** icon in Firefox, turn it
  **ON**, and click **Use This Tab**.
- **Exit code 4 (`NETWORK_ERROR`, `SEND_NOT_SUBMITTED`, `STREAM_INTERRUPTED`, `RESPONSE_TIMEOUT`):**
  The user may be on slow/unstable mobile data. Check if partial text was saved to `--out`; retry
  once after 10 seconds if helpful, otherwise report the error.
