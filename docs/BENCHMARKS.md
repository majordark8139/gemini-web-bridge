# Benchmarks

Measured on December 14, 2026. All runs on Dell Inspiron 3542 (i3-4005U, 4GB RAM, Win7 + VxKex).

## Methodology

Two subagents were spawned in parallel on the same model (Hydrogen Low), given the same task, and their transcripts parsed for exact token counts, turn counts, and wall-clock time. Output quality was graded with a hidden test suite neither agent could see.

---

## Round 1: Simple CLI Tool (`kv_store.py`)

**Task:** Build a Python CLI key-value store with `set/get/del/list` subcommands, atomic writes, and a unittest suite.

| Metric | Direct Hydrogen Low | Hydrogen Low + Neon High |
|--------|--------------------:|------------------------:|
| Turns | 4 | 13 |
| Wall time | 27.0s | 158.0s |
| Input tokens (uncached) | 18,315 | 54,193 |
| Cache-read tokens | 34,698 | 140,482 |
| Output tokens | 2,804 | 3,261 |
| Code lines | 98 | 147 |
| Test lines | 80 | 166 |
| Tests passed | 5/5 | 6/6 |

**Analysis:** The bridge added 9 extra turns (status check, prompt file creation, ask_gemini.py call, polling, file reading). Each turn re-sends ~12k tokens of context. For a task this small, the overhead dominates.

---

## Round 2: Spreadsheet Formula Evaluator (`sheet_eval.py`)

**Task:** Implement a full formula parser/evaluator from a detailed spec (operator precedence, right-associative `^`, 2D ranges, short-circuit `IF`, cycle detection, custom exceptions). Graded with a **hidden 12-test suite** covering edge cases neither agent was told about.

| Metric | Direct Hydrogen Low | Hydrogen Low + Neon High |
|--------|--------------------:|------------------------:|
| Turns | 5 | 10 |
| Wall time | 33.0s | 184.0s |
| Input tokens (uncached) | 24,914 | 34,584 |
| Cache-read tokens | 54,287 | 124,873 |
| Output tokens | 6,371 | 2,943 |
| Code lines | 404 | 531 |
| Hidden tests passed | **12/12** | **12/12** |

**Analysis:** Output tokens dropped 54% (Neon High wrote the code, not Hydrogen Low). But the bridge still needed 5 extra turns for plumbing. Both passed all 12 tests — including `-2^2 = -4`, `2^3^2 = 512`, `Z1:AA10` range ordering, short-circuit IF, and diamond DAG vs. cycle detection.

**Grading bug note:** The initial grading script had a 1-line bug (`sys.modules[spec.name] = mod` missing) that caused Neon High's `@dataclass` + `from __future__ import annotations` to crash under `importlib`. After fixing the grader, both passed 12/12. The bug was in the test harness, not the generated code.

---

## Round 3 (informal): Live Gemini Web Test

A single prompt + PNG attachment was sent to a live `gemini.google.com` tab running Neon High:

- **Attachment:** `icon-96.png` (programmatically generated PNG)
- **Result:** Gemini Web correctly described the image ("dark navy blue circle with cyan ring and sky-blue star") and returned a Python hello-world in a fenced code block.
- **Bridge metrics:** `Attached 1 file(s) via drag-drop`, 233 chars reply, 1 code block, 47s total.

---

## Conclusions

| Scenario | Winner |
|----------|--------|
| Small/medium 1-file tasks | **Direct Hydrogen Low** (faster, fewer total tokens) |
| Complex multi-file builds | **Bridge** (Neon High writes more, Hydrogen Low orchestrates) |
| Screenshot/UI debugging | **Bridge** (can't do locally without GUI automation) |
| When Hydrogen Low gets stuck | **Bridge** (frontier fallback without Pro quota) |
| Preserving Hydrogen XHigh quota | **Bridge** (XHigh reserved for tasks that truly need it) |

The bridge is not a replacement for the local model — it's a **pressure valve** for when the local model hits its ceiling.
