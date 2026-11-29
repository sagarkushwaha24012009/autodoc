# AutoDoc Studio

<p align="left">
  <strong>Automated AI Documentary Production Studio for Windows 10 &amp; Windows 11</strong><br />
  Turn a single documentary idea into a researched, scripted, narrated, illustrated, edited, captioned, and YouTube-ready video—powered by Hybrid Local + Cloud AI.
</p>

---

## Overview

**AutoDoc Studio** is a full-stack Electron + React + TypeScript desktop application built to automate end-to-end documentary video production with minimal manual intervention. Enter one topic, pick optional production settings, and let the 30-stage resumable pipeline handle research, fact verification, scriptwriting, voiceover synthesis, word-level transcription, character reference consistency, storyboarding, scene generation, motion timeline assembly, audio mixing, H.264/AAC FFmpeg rendering, thumbnail design, SEO metadata, and YouTube publishing.

---

## Key Features

### 1. Tiered Cloud-Free First → Local Fallback AI Engine
Run reliably across free cloud tiers, offline local hardware, or automatic tiered routing without mandatory paid API lock-in:
- **Execution Modes**:
  - **Automatic Mode (Cloud-Free First → Local Fallback)**: Prioritizes **Tier 1 free cloud routes** (Google AI Studio / Gemini free tier, OpenRouter `:free` / `openrouter/free`, NVIDIA NIM) whenever configured and healthy, and automatically falls back to **Tier 2 local open-source runtimes** (Ollama, `llama.cpp`, `whisper.cpp` / `faster-whisper`, Piper TTS, `stable-diffusion.cpp` / Procedural SVG) on `429` rate limits, quota exhaustion, `404` deprecations, or offline runs.
  - **Local Mode (Offline)**: Routes strictly to local open-source CPU/RAM runtimes with zero outbound API calls.
  - **Cloud Mode**: Routes exclusively across configured cloud API endpoints with cross-provider rotation.
- **Persistent Response Caching (`ai_cache`)**: Caches deterministic text/research/script/storyboard intermediate responses in SQLite so retries or resumed runs reuse cached steps (`latencyMs: 0`) without burning extra free quota.
- **Supported Local Open-Source Runtimes & Built-in Engines**:
  - **Ollama** (`phi4-mini:3.8b`, `llama3.2:3b`, `qwen2.5:1.5b`, `qwen2.5:3b`) & **Portable `llama.cpp` (`llama-server.exe`)**
  - **Whisper.cpp (`whisper-cli.exe`)** / Python **`faster-whisper`** for local speech-to-text with word & sentence timestamps (`ggml-base.en`, `ggml-small.en-q5_1`, `ggml-tiny.en`)
  - **Piper TTS** (`en_US-lessac-medium`, `en_US-amy-medium`, `en_US-ryan-medium` ONNX voices)
  - **`stable-diffusion.cpp`** (`LCM_Dreamshaper_v7` CPU AVX2) + **Built-in Procedural SVG/Sharp Scene Renderer**
  - **Bundled FFmpeg & Sharp Processing**: Voiceover noise reduction/normalization (`highpass`, `afftdn`, `acompressor`, `loudnorm`) and Lanczos3/CAS image enhancement
- **Low-End PC & CPU/RAM Protection**:
  - Sequential heavy-model execution mutex (`acquireHeavySlot`) so models never compete for system memory
  - Weight auto-unload (`keep_alive: 0` on Ollama, process cleanup on `llama-server`) between stages
  - Bounded CPU thread cap (`cpuThreadLimit: 3` default) and `PRIORITY_BELOW_NORMAL` subprocess scheduling to keep Windows responsive
- **Confirm-Before-Download Model Manager**:
  - Displays exact download size, minimum RAM, hardware fit, and commercial license before downloading from allowlisted Hugging Face / GitHub Releases / Ollama endpoints with live progress and cancellation support.

### 2. Smart Free AI Router & Per-Task Selection
- **Task-Aware Classification**: Scores eligible models by coding, reasoning, vision, long context, research, structured JSON, creative writing, speed, and live cooldown health.
- **Per-Task Model Overrides**: Pin any Local or Cloud model independently across all 11 AI task categories (`Topic Research`, `Fact Verification`, `Script Writing`, `Quality Review`, `Voiceover TTS`, `Audio Transcription`, `Character Design`, `Storyboard Planning`, `Scene Image Generation`, `Thumbnail Concepting`, `YouTube Metadata`).
- **Automatic Rotation & Free-Only Guard**:
  - Automatically puts rate-limited (`429`), quota-exhausted, and unsupported/retired (`404`) endpoints into cooldown and rotates through compatible cloud and local candidates until the task completes.
  - Strictly blocks paid models unless explicitly unlocked within a per-project spending cap.
- **Supported Cloud Providers (Optional)**: Google AI Studio / Gemini, OpenRouter (`:free` & `openrouter/free`), NVIDIA NIM, OpenAI, Anthropic Claude, and custom OpenAI-compatible endpoints.

### 3. 30-Stage Automated & Resumable Production Pipeline

| Stages | Pipeline Flow |
| :--- | :--- |
| **01 – 04** | Topic Research (Web-grounded or Offline synthesis) -> Research Verification -> High-Retention Storytelling Script (`@CEOzoned`, `@goldenhistory-n9h`, `@Inkexplainer96`, `@StickyInk96`, `@quark5050` profiles) -> Script Quality Review |
| **05 – 08** | Voiceover Generation (Gemini TTS / Piper Local) -> Voiceover Quality Check -> Word & Sentence Transcription -> Timestamp & Scene Analysis |
| **09 – 16** | Character Identification & Reference Sheets (`#Name` -> `@Name`) -> Storyboard & Structured Scene Blocks (`scene_id`, `visual_prompt`, `camera_motion`, `on_screen_text`, `duration_hint`) -> Batch Image Generation -> Special Animated Clips (optional) -> Asset Verification |
| **17 – 22** | Multi-Track Timeline Construction (`2.8s–4.5s` rhythmic cuts) -> Emotion-Aware Automated Video Editing -> Mobile-Safe ASS/SRT Caption Sync (`Keyword Emphasis`) -> Music & Sound Design (`-10 dB` ducking) -> 1280x720 Thumbnail Composition (Embedded CTR Prompt) -> YouTube Metadata & Chapters |
| **23 – 26** | Final Quality Control -> FFmpeg H.264/AAC Video Rendering -> FFprobe Final Verification -> Project Packaging |
| **27 – 30** | Uplika Queue Preparation (Daily `10:00 AM` slot) -> Explicit User Publishing Approval -> Uplika 3-Step Upload & Scheduling -> Upload Verification |

### 4. Uplika-Only Publishing & Idempotent Daily 10:00 AM Scheduler
- **Zero Legacy YouTube OAuth**: Direct YouTube OAuth client secrets, token refresh flows, and desktop loopback listeners have been completely removed. **Uplika** is the sole publishing integration.
- **Daily `10:00 AM` Automation (`0 10 * * *`)**: Automatically schedules queued/approved renders for the next daily window in the configured timezone (`Asia/Kolkata` default) with idempotency keys, per-date dispatch tracking to prevent duplicate uploads across retries/restarts, HTTP status logging, and explicit public approval gating.

### 5. Desktop Security & Persistence
- Context-isolated Electron renderer (`sandbox: true`, `nodeIntegration: false`) with Zod-validated IPC handlers.
- Windows DPAPI credential encryption (`safeStorage`) with automatic log secret redaction.
- SQLite persistence via Node built-in `node:sqlite` + Drizzle ORM with crash/restart job recovery.

---

## Architecture & Project Structure

```text
AutoDocStudio/
├── electron/
│   ├── preload.ts                  # ContextBridge IPC exposure (window.autoDoc)
│   └── main/
│       ├── index.ts                # Electron bootstrap, window management & smoke test
│       ├── ai/                     # SmartRouter, FallbackRouter, Gemini/OpenAI/Anthropic adapters
│       ├── localAi/                # ResourceManager, RuntimeDetector, ModelManager, Ollama/llama.cpp/Whisper/Piper/SD
│       ├── db/                     # SQLite schema, Drizzle client & repository layer
│       ├── ipc/                    # Zod-validated IPC route registrations
│       ├── media/                  # FFmpeg/FFprobe runner, captions, timeline, audio/thumbnail/render engines
│       ├── pipeline/               # 30-stage orchestrator and atomic stage handlers
│       ├── publishing/             # Uplika provider, publishing queue service & idempotent Daily 10 AM scheduler
│       └── security/               # DPAPI credentials, path traversal guards, secret redactor
├── shared/                         # Isomorphic TypeScript contracts, defaults, catalog & IPC types
├── src/
│   ├── components/                 # App shell and reusable UI primitives
│   ├── pages/                      # Dashboard, Queue, Projects, Assets, Video Editor, Publishing, AI Models, Prompts, Settings
│   └── store/                      # Zustand desktop studio state store
├── scripts/                        # Electron launcher helper
└── tests/                          # Vitest integration & unit test suite
```

---

## Tech Stack

- **Desktop & Runtime**: Electron `45`, Node.js, TypeScript `5.8`, tsup
- **Frontend UI**: React `19`, Vite, Tailwind CSS `4`, Zustand `5`, Lucide Icons
- **Validation & Storage**: Zod `4`, SQLite (`node:sqlite`), Drizzle ORM
- **Media & Image Processing**: `ffmpeg-static`, `ffprobe-static`, `sharp`
- **Testing & Packaging**: Vitest `5`, `electron-builder` (Windows x64 NSIS & Portable)

---

## Getting Started

### Prerequisites
- Windows 10 or Windows 11 (64-bit)
- Node.js 22+ and npm

### Installation & Development
```powershell
# Clone repository
git clone https://github.com/sagarkushwaha24012009/autodoc.git
cd autodoc

# Install dependencies
npm install

# Run typechecking and test suite
npm run typecheck
npm test

# Start the desktop application in development/production build mode
npm start
```

### Available Scripts
| Script | Description |
| :--- | :--- |
| `npm run dev` | Run Vite renderer dev server |
| `npm run build` | Build renderer (`dist/`) and Electron main/preload (`dist-electron/`) |
| `npm start` | Build and launch AutoDoc Studio desktop app |
| `npm run typecheck` | Typecheck renderer, Electron main, preload, and tests |
| `npm test` | Run Vitest unit & FFmpeg/Sharp/SQLite integration suite |
| `npm run package:win` | Build Windows NSIS installer and portable `.exe` into `release/` |

---

## About the Author

**Sagar Kushwaha** ([`@sagarkushwaha24012009`](https://github.com/sagarkushwaha24012009)) — Software Developer & Creator of **AutoDoc Studio**.

Focused on building practical AI-powered desktop automation and media workflows that run efficiently on everyday consumer Windows hardware without mandatory paid cloud API lock-in.

## Connect & Social Media

- **GitHub Profile**: [github.com/sagarkushwaha24012009](https://github.com/sagarkushwaha24012009)
- **Project Repository**: [github.com/sagarkushwaha24012009/autodoc](https://github.com/sagarkushwaha24012009/autodoc)
- **Issues & Feedback**: [Open an Issue](https://github.com/sagarkushwaha24012009/autodoc/issues)

---

## License

MIT License — see [`package.json`](./package.json) for project metadata.
