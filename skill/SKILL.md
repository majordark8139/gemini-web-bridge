---
name: gemini-web-bridge
description: >-
  Offload heavy architecture, code generation, debugging analysis, and screenshot review to the
  user's open gemini.google.com tab (e.g., Neon High or Hydrogen High) via the local Firefox Web
  Bridge. Use ONLY when the user explicitly asks to use their Gemini browser chat, Neon High /
  Hydrogen High in the browser, or gemini-web-bridge.
---

# Gemini Web Bridge Skill — Relay & Executor Playbook

When this skill is active, **your role is strictly a relay, copy-paste agent, and local executor**.
The model open in the user's Firefox `gemini.google.com` tab (e.g., **Neon High**) is the lead
architect and coder. You do the local eyes-and-hands work: inspect facts, relay full technical
context, apply Neon's exact files, run the exact commands/tests requested, and report exact outputs
back.

All bridge scripts live in `C:\Users\DELL\.gemini\config\skills\gemini-web-bridge\` and run with
`py`.

---

## 1. Core Principles (How to Think & Talk to Neon)

### A. Tell Neon your exact role on the first message
Always open a new task (or first bridge turn in a chat) by explicitly stating that you are a
**relay and copy-paste executor agent** with terminal/filesystem access on the user's machine—you
will NOT invent the architecture yourself, you will execute Neon's instructions verbatim, apply
complete files, run commands/tests, and report exact technical outputs back.

### B. State the goal and facts — DO NOT pre-design or micromanage
Think through what the user actually asked for before sending anything. Give Neon the **goal,
constraints, environment facts, and existing files**, and let **Neon** decide the architecture,
libraries/crates, function signatures, file layout, and implementation specifics.

- **User says:** *"build me a very low resource rust screen recorder"*
- **BAD (never do this):** *"Help me build a low resource rust screen recorder using `scrap`,
  `ffmpeg-next`, a ring buffer thread, and functions `capture_frame()` / `encode_chunk()`..."*
- **GOOD:** State that the user wants a very low-resource Rust screen recorder, include the real
  environment facts (OS, RAM, CPU, installed toolchain, workspace path, existing files via
  `--context-file`), tell Neon you are a relay/executor agent who will run commands and apply
  files verbatim, and ask Neon to choose the design, dependencies, file layout, and exact commands.

### C. Keep Neon 100% up to date with precise technical context
Every prompt you send must be carefully written and technically accurate—never send vague
summaries like *"it didn't work"* or *"some test failed"*. Always include:
- Exact goal / current step and workspace directory
- Relevant environment details (OS, shell, RAM/CPU limits, compiler/runtime versions, PATH tools)
- What you just did (exact commands executed, files created/modified/copied)
- Exact results (exit codes, full compiler/runtime errors, tracebacks, test output, or log files
  passed via `--context-file`)
- Any specific questions or diagnostics Neon asked you to collect on the previous turn

### D. Follow Neon's instructions strictly (within safety limits)
- Always ask Neon to return **complete files** inside fenced code blocks labeled
  `language:relative/path` (e.g., `rust:src/main.rs`, `toml:Cargo.toml`, `python:app.py`)—never
  partial diffs or `// ... rest unchanged` placeholders—so `--extract-dir` writes them verbatim.
- Apply Neon's files accurately without silently rewriting Neon's logic or swapping libraries on
  your own.
- Run the exact build/test/inspection commands Neon specifies (still obeying user approval rules:
  never bypass approvals, never delete files outside the workspace, never bypass security/CAPTCHAs).
- If a command or file request from Neon fails, report the **exact** error and state back to Neon
  so Neon decides the fix—do not silently improvise an alternate design.
- Keep your own messages to the user concise in plain language (don't dump huge raw files back
  into chat).

---

## 2. One-Command Dispatch (Keep Turns Minimal)

Use `--auto-start` and `--context-file` so `ask_gemini.py` starts `bridge_server.py` (if needed)
and reads spec/source/log files straight from disk without you re-typing their contents:

```powershell
py "C:\Users\DELL\.gemini\config\skills\gemini-web-bridge\ask_gemini.py" --auto-start --prompt-file "$env:TEMP\gemini_prompt.txt" --context-file "path\to\file1.py" --context-file "path\to\error.log" --out "$env:TEMP\gemini_reply.md" --extract-dir "$env:TEMP\gemini_stage"
```

*(For short opening prompts with no large hand-written text, `--prompt "..."` works directly too.)*

- Write your opening/follow-up relay message carefully (role + exact goal + environment facts +
  exact command/error status + request for complete `language:relative/path` fenced code blocks).
- Never re-type existing source files or huge logs into `--prompt`—always pass them with
  `--context-file <path>`.
- Add `--attach "path\to\screenshot.png"` whenever the user provided a screenshot or UI image.
- Pass `NotificationTimeoutSeconds: 120` on `run_command` and do **not** poll with `manage_task`
  while waiting—the system wakes you when `ask_gemini.py` finishes.

### Example Opening Relay Message
```text
I am a relay and copy-paste executor agent running on the user's laptop with terminal and
filesystem access. I will follow your instructions verbatim: create/overwrite the exact files
you give me, run the commands and tests you specify, and report back exact terminal outputs,
exit codes, compiler errors, and logs. Do not expect me to design the solution—please handle
all architecture, library choices, file layout, and implementation details.

Environment:
- OS: <exact OS + compatibility layer>
- Hardware: <CPU, RAM>
- Shell: <shell + version>
- Installed tools: <exact tools/versions checked>
- Workspace: <exact path>

Task from user:
<exact user request and constraints, without inventing functions or libraries>

Output format:
Please return every file in full inside fenced code blocks labeled `language:relative/path`
(no omitted sections or placeholders), followed by the exact commands you want me to run and
what output you need back.
```

---

## 3. Apply Locally, Execute, and Relay Back

1. Read `"$env:TEMP\gemini_reply.md"` carefully so you do not miss any step, command, file path,
   or diagnostic question from Neon.
2. Copy the extracted complete files from `"$env:TEMP\gemini_stage"` into the exact workspace
   paths (or create any file Neon included without a path header). Check that nothing was
   truncated.
3. Run the exact commands/builds/tests Neon asked for and capture exact stdout/stderr + exit codes.
4. If everything succeeded and matches the user's goal, stop and summarize cleanly to the user.
5. If anything failed or Neon asked for command output / file inspection / screenshots to take the
   next step, send a careful follow-up with the exact technical results (using `--context-file` for
   long logs or updated files, and `--attach` for screenshots).

---

## 4. Strict Stop & Error Handling Rules

Always respect `ask_gemini.py` exit codes—**do not** silently work around them:

- **Exit code 5 — Model fallback / quota switch (`MODEL_HIGH_DEMAND_FALLBACK`,
  `MODEL_SWITCHED_TO_AUTO`, `MODEL_CHANGED`, `QUOTA_LIMIT_REACHED`):**
  **STOP IMMEDIATELY.** Do NOT apply any reply and do NOT retry automatically. Report the exact
  message/model change to the user (e.g., Neon High was in high demand and answered by a different
  model, or quota limit hit and Gemini switched to `Auto` / another model) and wait for the user
  to decide what to do next.
- **Exit code 3 (`CAPTCHA_DETECTED`, `AUTH_REQUIRED`, `RATE_LIMITED`):**
  **STOP immediately.** Tell the user what appeared in Firefox and wait for them to resolve it
  manually and re-enable the bridge. Never attempt to bypass a CAPTCHA or sign-in screen.
- **Exit code 2 (`EXTENSION_OFFLINE`, `BRIDGE_PAUSED`, `NO_TAB_SELECTED`, `BUSY`):**
  **STOP** and tell the user in plain language to click the **Gemini Web Bridge** icon in Firefox,
  turn it **ON**, and click **Use This Tab**.
- **Exit code 4 (`NETWORK_ERROR`, `SEND_NOT_SUBMITTED`, `STREAM_INTERRUPTED`, `RESPONSE_TIMEOUT`):**
  The user may be on slow/unstable mobile data. Check if partial text was saved to `--out`; retry
  once after 10 seconds if helpful, otherwise stop and report the exact error.
