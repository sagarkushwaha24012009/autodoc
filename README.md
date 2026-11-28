# AutoDoc Studio

Automated AI Documentary Production Studio for Windows 10 and Windows 11.

## Features
- **30-Stage Automated & Resumable Pipeline**: Converts a single documentary idea into topic research, verification, script, voiceover narration, audio transcription, character references (`#Name` -> `@Name`), timestamped storyboard (`#M-SS`), batch image generation, special engagement clips, asset verification, multi-track timeline, emotion-aware video editing, synchronized ASS/SRT captions, audio design & mixing, 1280x720 thumbnail generation, YouTube metadata, quality control, FFmpeg H.264/AAC rendering, FFprobe verification, and YouTube upload/scheduling via Uplika or direct YouTube Data API v3.
- **Hybrid Local + Cloud AI System**: Supports **Local Mode** (100% offline), **Automatic Hybrid Mode**, and **Cloud Mode** across local runtimes (`Ollama`, `llama.cpp`, `whisper.cpp`, `Piper TTS`, `stable-diffusion.cpp`, Procedural SVG/Sharp) and cloud free tiers (`Google Gemini`, `OpenRouter :free`, `NVIDIA NIM`, `OpenAI`, `Anthropic`), with sequential CPU/RAM protection (`keep_alive: 0` unload and thread caps) plus confirm-before-download model management.
- **Smart Free AI Router & Per-Task Selection**: Classifies tasks automatically, supports per-task model overrides (including audio transcription rotation across `v1beta`, multimodal Gemini, and local Whisper), blocks paid models unless explicitly allowed, and logs all usage and fallback rotations.
- **Desktop Security**: Context-isolated Electron renderer (`sandbox: true`, `nodeIntegration: false`), Zod-validated IPC, Windows DPAPI credential encryption (`safeStorage`), path traversal guards, secret redaction in logs, and `shell: false` binary spawning.
- **Persistent Recovery**: SQLite (WAL mode via Node `node:sqlite` + Drizzle ORM) and project manifest backups preserve all completed stages and assets across restarts, pauses, or errors.

## Scripts
- `npm run dev` — Run Vite renderer dev server
- `npm run build` — Build renderer (`dist/`) and Electron main/preload (`dist-electron/`)
- `npm start` — Build and launch AutoDoc Studio desktop app
- `npm test` — Run Vitest unit & FFmpeg/Sharp/SQLite integration suite
- `npm run typecheck` — Typecheck renderer, main, preload, and tests
- `npm run package:win` — Build Windows NSIS installer and portable `.exe` into `release/`
