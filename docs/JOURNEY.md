# The Journey: Building Gemini Web Bridge

> A chronological account of how a Windows 7 machine, a Firefox extension, and a stubborn idea became a working zero-quota-burn AI coding pipeline.

---

## Chapter 1: The Spark

The user was mid-conversation with **Neon High** (a frontier-tier model on gemini.google.com) when they pivoted to Antigravity CLI. The initial idea from that Neon High chat was a `win7-computer-use` skill — full GUI automation with a physical-only double-Esc kill switch. But the conversation quickly pivoted when the real goal emerged:

> *"I want to offload heavy code generation to my browser's Gemini chat, use Hydrogen Low locally as a cheap orchestrator, and never burn my Antigravity Pro trial."*

That single sentence became the entire project.

---

## Chapter 2: Architecture Review

Before writing a line of code, the plan was reviewed against the actual machine constraints:

| Constraint | Impact |
|-----------|--------|
| Windows 7 SP1 + VxKex | No native Win10/11 APIs; modern binaries need compatibility shims |
| 4GB RAM, dual-core i3 | No Node.js, no heavy runtimes; Python 3.8 stdlib only |
| `py` on PATH, no `python`/`pip` | Every script invocation uses `py`; zero `pip install` allowed |
| Firefox 162 via VxKex | Modern Firefox, but `about:config` file-dialog crashes under VxKex |
| Mobile data (unstable) | Network timeouts, dropped streams, CAPTCHA triggers |

The zero-screenshot DOM bridge won over the GUI automation approach: no screenshots, no pixel matching, no focus stealing. Just structured DOM queries and long-polling.

---

## Chapter 3: Building the Bridge Server

`bridge_server.py` — 100% Python 3.8 stdlib, zero dependencies:

- **ThreadingHTTPServer** on `127.0.0.1:8766`
- **Long-polling** (`/poll` holds the connection for 20s waiting for a job)
- **Win32 Toolhelp32 snapshot** for `agy.exe` process detection (replaced a slow `tasklist` subprocess that took 10+ seconds on Win7)
- **Origin guard**: rejects any request whose `Origin` header isn't `moz-extension://`
- **10-second cooldown** between dispatches (Google rate-limit protection)
- **Thread-safe job queue** with per-job `threading.Event` for blocking the CLI call

The `agy.exe` detection was a fun bug: `tasklist /FI` took **10.5 seconds** on this machine. Replacing it with a direct `CreateToolhelp32Snapshot` + `Process32FirstW/NextW` ctypes call brought it to **under 1ms**.

---

## Chapter 4: The Firefox Extension

### Why AMO Unlisted signing?

Firefox Release builds **hardcode** extension signature enforcement. The `xpinstall.signatures.required = false` toggle is ignored. The only ways to get a permanent install:

1. **AMO Unlisted signing** (free, automated, ~2 minutes) ← chosen
2. Firefox Developer Edition (separate install, VxKex setup)
3. Temporary add-on (dies on every Firefox restart)

The user initially resisted the Mozilla developer account + 2FA setup ("do I like really really have to do this bs?"), but after the temporary add-on approach crashed Firefox twice (VxKex file-dialog bug), the AMO path became the clear winner.

### The VxKex file-dialog saga

Two crashes during setup:
1. `about:debugging` → "Load Temporary Add-on..." → **"The Windows file-dialog has crashed"** (StackHash in `ntdll.dll`)
2. Setting `widget.windows.utility_process_file_picker = -1` → **entire Firefox crashed**

Root cause: modern Firefox spawns a separate utility process for file dialogs; VxKex can't translate the COM interfaces that process uses. The fix was to **skip the file dialog entirely** and use drag-and-drop from Windows Explorer to the AMO upload page.

### Extension components

- **`manifest.json`** (MV2): `strict_min_version: 140.0`, `data_collection_permissions: { required: ["none"] }`
- **`background.js`**: poll loop, tab state tracking, `autoDiscardable: false` for RAM protection, model name detection
- **`content.js`**: the heart of the extension — DOM injection, HTML→Markdown conversion, streaming stability detection (4.5s), CAPTCHA/auth/rate-limit/network error detection, file attachment via `DataTransfer` + drag-drop fallback
- **`popup.html/css/js`**: dark-mode toolbar popup with live status pills, tab picker, model badge, Test Selected button

---

## Chapter 5: The Skill

`SKILL.md` is what makes Antigravity *aware* of the bridge. It's installed at `~/.gemini/config/skills/gemini-web-bridge/SKILL.md` and uses progressive disclosure — only the name/description are injected into context until the agent decides to activate it.

The skill evolved through three versions:
1. **v1**: "Tell the user to double-click start_bridge.bat" (manual, annoying)
2. **v2**: "Auto-start the server yourself with Start-Process" (better, but still multiple turns)
3. **v3 (current)**: "Use `--auto-start` and `--context-file` in a single command" (one turn, zero re-typing)

---

## Chapter 6: Benchmarks

Two benchmark rounds were run with subagents on Hydrogen Low:

### Round 1: Simple CLI tool (`kv_store.py` + tests)

| Metric | Direct | Bridge (Neon High) |
|--------|--------|-------------------|
| Time | 27s | 158s |
| Input tokens | 18,315 | 54,193 |
| Output tokens | 2,804 | 3,261 |
| Tests | 5/5 pass | 6/6 pass |

### Round 2: Spreadsheet formula evaluator (hidden 12-test suite)

| Metric | Direct | Bridge (Neon High) |
|--------|--------|-------------------|
| Time | 33s | 184s |
| Input tokens | 24,914 | 34,584 |
| Output tokens | 6,371 | 2,943 |
| Hidden tests | **12/12** | **12/12** |

### The honest conclusion

For small tasks, the bridge adds overhead (more turns = more context re-sends). Its real value is:
- Complex multi-file builds where Hydrogen Low would struggle
- Screenshot/UI debugging (forward images to Neon High)
- Preserving Hydrogen XHigh quota for tasks that genuinely need it

The user's summary: *"So basically I'll have to be smart with using it."* — correct.

---

## Chapter 7: The Zero-Quota Ecosystem

After the bridge was working, the workflow expanded:

1. **Antigravity CLI patched with free API keys** — AI Studio Gemini Flash, OpenRouter GLM Free models. The agent runs on these instead of Pro models.
2. **Kaggle Qwen4 35B-A3B** — a 35B-parameter MoE model (3B active) served via vLLM on a free Kaggle T4 GPU, exposed to the laptop via ngrok.
3. **Gemini Web (Neon High)** — frontier reasoning through the bridge.

The result: a complete AI coding pipeline running on a 4GB-RAM Dell Inspiron with **zero subscription costs**.

---

## Chapter 8: Lessons Learned

1. **Win7 + VxKex is a minefield.** File dialogs, `tasklist`, COM interfaces — everything needs a workaround. Plan for 2-3 hours of debugging per "simple" feature.
2. **AMO signing is actually fine.** The 2FA setup took 5 minutes. The upload took 2. The approval was automatic. The only pain was the file-dialog crash that forced the drag-and-drop approach.
3. **Long-polling beats WebSockets on constrained machines.** No extra library, no connection state to manage, works through any proxy.
4. **The "summary" problem is a non-issue.** The bridge saves full replies to disk; only the terminal receipt is short. Hydrogen Low reads the full file when it needs to apply code.
5. **Benchmarks on small tasks are misleading.** The bridge's value shows up on complex tasks where the local model would fail or burn expensive quota. One benchmark doesn't tell the whole story.
6. **"Zero quota burn" is a spectrum, not a binary.** Google Antigravity uses a shared token pool with dynamic drawdown — Hydrogen Low draws at a lower multiplier than Carbon/Neon, but it's still your quota. The bridge shifts heavy generation to Gemini Web (separate free quota), reducing Antigravity pool draw. True zero Google quota burn requires [`free-antigravity-cli`](https://github.com/vahapogut/free-antigravity-cli) pointing `agy` at a local/free model (Ollama, Strata, vLLM via Kaggle, etc.) — then the orchestrator draws from *your* hardware, not Google's pool. A model that can't orchestrate properly will fail and waste tokens anyway.

---

## Credits

- **Built by:** majordark8139 (with assistance from Gemini 4 Hydrogen High)
- **Machine:** Dell Inspiron 3542, i3-4005U, 4GB RAM, Windows 7 Ultimate + VxKex
- **Browser:** Firefox 162.0 (release channel, VxKex)
- **Python:** 3.8.10 (64-bit, `C:\Python 3810\`)
- **CLI patch:** [`free-antigravity-cli`](https://github.com/vahapogut/free-antigravity-cli) by vahapogut (Apache 2.0)
- **Date:** December 2026
