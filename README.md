# Gemini Web Bridge

> **Offload heavy coding turns from [Antigravity CLI](https://antigravity.google.com) to your browser's Gemini Web chat — for free.**
>
> Built on **Windows 7 Ultimate + VxKex**, documented as a case study in zero-Pro-quota-burn AI workflows.

---

## The Story

This project started from a simple question: *"Can I use frontier-tier AI models (Neon High on gemini.google.com) to do the heavy code generation, while a local model orchestrates the file I/O and testing — without burning any Antigravity Pro trial quota?"*

The answer became this repo: a **Firefox extension + local Python bridge** that lets any AI agent delegate the "thinking" to a Gemini Web tab you control manually.

### What it looks like in practice

1. You run **Antigravity CLI patched with [`free-antigravity-cli`](https://github.com/vahapogut/free-antigravity-cli)** (a community wrapper that lets you plug in your own API keys — Ollama, Strata, OpenRouter, AI Studio, etc.) so the agent runs on a **local or free model** instead of Pro models.
2. You open a chat, switch to that model, and tell it: *"Build X using gemini-web-bridge with my browser chat."*
3. The local model bundles your context, sends it through a local HTTP bridge to your open `gemini.google.com` tab (running **Neon High**), receives the full response, saves it to disk, and applies the code locally.
4. Your Antigravity Pro trial quota: **untouched.** Your Gemini Web quota: **churned.** Frontier performance: **delivered.**

> **Important:** The "0 Pro quota burn" claim only holds if the *orchestrating* model is capable enough to follow Neon High's instructions properly (apply files, run tests, handle errors). A weak model that can't orchestrate will fail and waste tokens anyway. On a decent machine, run a local model (Ollama/Strata/vLLM) or use a capable free API key. On low-end hardware (like this 4GB Dell), you'd still use Hydrogen Low — which burns tokens from your Antigravity quota pool, just at a lower rate multiplier than Pro/Carbon models (Google uses a shared token pool with dynamic drawdown based on model cost-weighting).

### How Antigravity Quota Actually Works

Google Antigravity uses a **shared token pool** with **dynamic drawdown** based on model cost-weighting:

| Tier | Cost | Multiplier | Refresh |
|------|------|-----------|---------|
| Free | $0/mo | Baseline (lowest) | Weekly reset pool |
| Google AI Pro | ~$19.99/mo | 1X (reference) | Every 5 hours + weekly cap |
| Ultra 5x | ~$99.99/mo | 5X Pro | Every 5 hours + weekly cap |
| Ultra 20x | ~$199.99/mo | 20X Pro | Every 5 hours + weekly cap |

All Gemini models (Hydrogen, Carbon, Neon, Flash, etc.) draw from the **same pool** — but a Hydrogen token costs less of your pool than a Carbon/Neon token (proportional to their underlying API pricing ratios). So:

- Using **Hydrogen Low** as orchestrator: burns your quota, but at a **low multiplier** (many more tokens before you hit the cap).
- Using **Hydrogen XHigh / Neon / Carbon**: burns your quota at a **high multiplier** (fewer tokens before cap).
- Using **`free-antigravity-cli`** with a local/free model: burns **zero** Google quota (the proxy routes to your own endpoint).

The bridge doesn't eliminate quota burn — it **shifts the heavy generation work** to Gemini Web (free, separate quota) so your Antigravity pool only sees the lightweight orchestration turns. Combined with `free-antigravity-cli` pointing at a local model, you get true zero Google quota burn.

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│  Antigravity CLI (agy.exe)  —  Hydrogen Low / free-key model       │
│  reads SKILL.md → calls ask_gemini.py                              │
└───────────────────────────┬─────────────────────────────────────────┘
                            │ HTTP 127.0.0.1:8766
                            ▼
┌─────────────────────────────────────────────────────────────────────┐
│  bridge_server.py  (Python 3.8, stdlib only, zero pip installs)    │
│  • long-polling job queue                                          │
│  • 10s cooldown between dispatches                                  │
│  • agy.exe / agy_patched.exe process detection (Win32 Toolhelp32)  │
│  • Origin guard: rejects non-moz-extension:// callers              │
└───────────────────────────┬─────────────────────────────────────────┘
                            │ HTTP long-poll / result push
                            ▼
┌─────────────────────────────────────────────────────────────────────┐
│  Firefox Extension (Manifest V2, signed via AMO Unlisted, v1.2.0)  │
│  background.js  — poll loop, tab picker, RAM-lock, pinned model    │
│  content.js     — injects prompt, attaches files, waits for stream │
│                   stability, converts HTML → Markdown, detects      │
│                   CAPTCHA / auth / rate-limit / high-demand        │
│                   fallback / Auto-downgrade / network errors       │
│  popup.html/js  — live status (bridge, agy, model badge, Pin btn)  │
└───────────────────────────┬─────────────────────────────────────────┘
                            │ DOM automation
                            ▼
┌─────────────────────────────────────────────────────────────────────┐
│  gemini.google.com  (Neon High / Hydrogen High — your choice)      │
│  rich-textarea <ql-editor> → Send → <model-response> stream        │
└─────────────────────────────────────────────────────────────────────┘
```

---

## Repository Layout

```
gemini-web-bridge/
├── README.md                  ← you are here
├── docs/
│   ├── JOURNEY.md             ← the full story of building this (conversation log)
│   └── BENCHMARKS.md          ← measured token/time/quality benchmarks
├── bridge/
│   ├── bridge_server.py       ← local HTTP server (stdlib only)
│   ├── ask_gemini.py          ← CLI client (auto-start, --context-file, --attach)
│   ├── start_bridge.bat       ← double-click launcher
│   └── build_package.py       ← generates icons + zips the extension
├── firefox-ext/
│   ├── manifest.json          ← MV2, gecko id, data_collection_permissions
│   ├── background.js          ← poll loop, tab state, RAM protection
│   ├── content.js             ← DOM injection, HTML→Markdown, safety checks
│   ├── popup.html / .css / .js← interactive toolbar popup
│   └── icons/                 ← programmatically generated PNG icons
└── skill/
    └── SKILL.md               ← Antigravity skill definition (installed globally)
```

---

## Key Design Decisions

| Decision | Why |
|----------|-----|
| **Python 3.8 stdlib only** | No `pip install` on a locked-down Win7 machine; `websockets` would need a package. Long-polling over plain HTTP is simpler and reliable. |
| **Long-polling, not WebSockets** | Firefox MV2 content scripts can't open WS to localhost easily; the extension's background page does a single `fetch()` long-poll that the server holds open for 20s. |
| **AMO Unlisted signing** | Firefox Release builds (channel=`release`) ignore `xpinstall.signatures.required`. Unlisted signing is the only way to get a permanent install without Developer Edition. |
| **`autoDiscardable: false`** | Prevents Firefox from unloading the Gemini tab to free RAM during long builds (supported since Firefox 116). |
| **10s cooldown + CAPTCHA abort** | Google rate-limits aggressively; the bridge enforces a cooldown between dispatches and immediately halts on any CAPTCHA/auth/rate-limit signal rather than retrying. |
| **`--context-file` bundling** | Hydrogen Low passes file paths directly to Python instead of re-typing file contents into a prompt — cuts output tokens by ~50%. |
| **`--auto-start`** | Hydrogen Low can launch `bridge_server.py` detached from a single command; no manual `start_bridge.bat` needed. |

---

## Installation

### Prerequisites
- Windows 7 SP1+ (or any OS) with **Python 3.8+** on PATH as `py`
- **Firefox** (tested on 162.0 via VxKex; any Firefox 140+ works)
- An Antigravity CLI installation (`agy`) with the skill folder accessible
- *(Optional but recommended for zero Google quota burn)* [`free-antigravity-cli`](https://github.com/vahapogut/free-antigravity-cli) + a local/free model (Ollama, Strata, vLLM, OpenRouter)

### 1. Install the skill

Copy the entire `bridge/`, `firefox-ext/`, and `skill/` contents into:
```
%USERPROFILE%\.gemini\config\skills\gemini-web-bridge\
```

The `SKILL.md` must be at `...\skills\gemini-web-bridge\SKILL.md` for Antigravity to discover it.

### 2. Install the Firefox extension

1. Go to `https://addons.mozilla.org/developers/` → sign in → **Submit a New Add-on** → **On your own** (Unlisted).
2. Drag-and-drop `dist/gemini-web-bridge-1.2.0.zip` (or rebuild with `py build_package.py`).
3. Once approved, download the signed `.xpi` and install it in Firefox (or upload it as a new version on your existing AMO submission).
4. Pin the **Gemini Web Bridge** icon to your toolbar.

### 3. (Optional) Set up `free-antigravity-cli` for zero Google quota

```bash
npm install -g free-antigravity-cli
antigravity custom-models add   # add your Ollama/Strata/OpenRouter/vLLM endpoint
antigravity                     # launches the proxy + native agy TUI
```

This routes all orchestrator inference to your own model — zero Google quota draw.

### 4. Start using it

In any Antigravity conversation:
- Switch to your orchestrator model (Hydrogen Low, or your `free-antigravity-cli` model)
- Say: *"Use gemini-web-bridge to build X"*
- The agent will auto-start the bridge server, send your prompt to the selected Gemini tab, and apply the response locally.

---

## Safety Model & Relay Playbook (v1.2.0)

| Signal | Exit Code | Action |
|--------|----------:|--------|
| High-demand fallback (*"in high demand, answered by a different model / didn't count"*) | `5` | **Immediate abort + auto-pause.** Does not write `--out` or extract files. |
| Quota limit reached / switched to `Auto` | `5` | **Immediate abort + auto-pause.** Refuses to enable/send while tab is on `Auto`. |
| Unexpected model change (mismatch vs. pinned `expectedModel`) | `5` | **Immediate abort + auto-pause.** User can re-pin intentionally via **Pin \<model\>** in popup. |
| CAPTCHA / "verify you are human" | `3` | **Immediate abort + auto-pause.** Agent tells user to solve it manually. |
| Google sign-in required | `3` | **Immediate abort + auto-pause.** Agent tells user to sign in. |
| Rate limit / "too many requests" | `3` | **Immediate abort + auto-pause.** User must re-enable. |
| Extension offline / paused / no tab selected / busy | `2` | **Stop.** Agent tells user to check the popup toggle and target tab. |
| Network offline / stream cut / timeout | `4` | **Retry once** (10s), then report. Partial output saved to `--out`. |
| Untrusted website origin | HTTP `403` | Bridge only accepts `moz-extension://` origins. |

### Relay & Executor Playbook (`skill/SKILL.md`)

- The local/free model tells Gemini Web explicitly that it is a **relay and copy-paste executor agent**—it does **not** pre-design solutions or invent functions/libraries on its own.
- It gives Neon the user's real goal, constraints, environment facts, files (`--context-file`), and screenshots (`--attach`), letting Neon choose the architecture, dependencies, and commands.
- On follow-ups, it sends back exact commands executed, exit codes, compiler/test outputs, and diagnostics so Neon always has full technical context.

---

## Benchmarks (measured, not estimated)

See [docs/BENCHMARKS.md](docs/BENCHMARKS.md) for full numbers. Summary:

| Task | Direct Hydrogen Low | Hydrogen Low + Neon High |
|------|--------------------:|------------------------:|
| Simple CLI tool (5 tests) | 27s, 18k input tokens | 158s, 54k input tokens |
| Spreadsheet formula evaluator (12 hidden tests) | 33s, 25k input, **12/12 pass** | 184s, 35k input, **12/12 pass** |

**Verdict:** For small tasks, direct is faster. For complex/multi-file/stuck scenarios, the bridge delivers frontier quality without Pro quota.

---

## The Zero-Quota-Burn Ecosystem (post-project extension)

The bridge alone doesn't give you zero burn — it shifts heavy generation to Gemini Web, but the orchestrating model still draws from your Antigravity token pool (at a lower multiplier if you're on Hydrogen vs. Carbon/Neon).

The **true** zero-Google-quota workflow requires all four pieces:

1. **Decent hardware** (or a free cloud GPU like Kaggle T4) to run a capable model locally or via API.
2. **An API key** from Ollama, Strata, OpenRouter, AI Studio, or a self-hosted vLLM endpoint.
3. **[`free-antigravity-cli`](https://github.com/vahapogut/free-antigravity-cli)** — a community wrapper (Apache 2.0) that spins up a local HTTP proxy, intercepts `fetchAvailableModels`, injects your custom model definitions into `agy`, and routes all inference to your own endpoint. Install with `npm install -g free-antigravity-cli`, add models with `antigravity custom-models add`, then launch with `antigravity`.
4. **This bridge** — so the capable local model can offload heavy generation to Neon High without burning Google quota.

On low-end hardware (like this 4GB Dell Inspiron), you can still use the bridge with Hydrogen Low as the orchestrator — you just won't have *zero* Google quota burn, only *reduced* burn (Hydrogen draws from the shared pool at a lower multiplier than Pro/Carbon models). The benchmarks show Hydrogen Low uses 18k–54k input tokens per task even with the bridge; that's real quota usage, just cheaper per-token than the heavy models.

---

## License

MIT — use it, fork it, learn from it.
