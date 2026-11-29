import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDatabase, type DbContext } from '../electron/main/db/client';
import { StudioRepository } from '../electron/main/db/repositories';
import { CredentialStore } from '../electron/main/security/credentials';
import { FallbackRouter } from '../electron/main/ai/fallbackRouter';
import { isLocalProviderId } from '../electron/main/ai/smartRouter';
import { LocalResourceManager } from '../electron/main/localAi/resourceManager';
import { OllamaProvider } from '../electron/main/localAi/ollamaProvider';
import { WhisperLocalProvider } from '../electron/main/localAi/whisperLocalProvider';
import { LocalImageProvider, enhanceImageLocal } from '../electron/main/localAi/localImageProvider';
import { isAllowedDownloadUrl } from '../electron/main/localAi/modelManager';
import { enhanceVoiceoverAudio, probeMedia } from '../electron/main/media/ffmpegRunner';
import { inspectImageFile } from '../electron/main/media/imageInspector';

function writeTestMonoWav(filePath: string, durationSec = 1, sampleRate = 22050): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const numSamples = Math.floor(sampleRate * durationSec);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.sin((2 * Math.PI * 220 * i) / sampleRate) * 0.25;
    buf.writeInt16LE(Math.round(sample * 32767), 44 + i * 2);
  }
  fs.writeFileSync(filePath, buf);
}

describe('Hybrid Local + Cloud AI System, Per-Task Overrides & Hardware Safety', () => {
  let tmpDir: string;
  let dbCtx: DbContext;
  let creds: CredentialStore;
  let repo: StudioRepository;
  let router: FallbackRouter;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autodoc-local-ai-'));
    dbCtx = createDatabase(
      path.join(tmpDir, 'localai.sqlite'),
      path.join(tmpDir, 'Projects'),
      path.join(tmpDir, 'Exports')
    );
    creds = new CredentialStore(tmpDir, null);
    repo = new StudioRepository(dbCtx, creds);
    repo.updateSettings({
      localAi: {
        ...repo.getSettings().localAi,
        storageDir: path.join(tmpDir, 'local-ai'),
      },
    });
    router = new FallbackRouter(repo, creds);
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
    dbCtx.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('strictly enforces LOCAL mode (zero cloud outbound calls) vs CLOUD mode vs AUTOMATIC hybrid routing', async () => {
    creds.setSecret('provider:gemini:apiKey', 'AIzaSyTestCloudKey000000000000000');
    router.setLocalAvailabilityForTests({ ollamaTags: ['qwen2.5:1.5b', 'phi4-mini:3.8b'] });

    // 1) LOCAL mode: filter out ALL cloud models even when cloud API keys are stored
    repo.updateSettings({
      localAi: {
        ...repo.getSettings().localAi,
        executionMode: 'local',
      },
    });
    const localPlan = router.resolveCandidateModels({
      projectId: null,
      taskName: '03. Script Generation',
      taskKey: 'script',
      capability: 'text',
      allowPaidFallback: true,
      maxCostPerProjectUsd: 10,
      currentProjectCostUsd: 0,
      automaticFallback: true,
    });
    expect(localPlan.candidates.length).toBeGreaterThan(0);
    expect(localPlan.candidates.every((m) => isLocalProviderId(m.providerId))).toBe(true);

    // 2) CLOUD mode: filter out ALL local models
    repo.updateSettings({
      localAi: {
        ...repo.getSettings().localAi,
        executionMode: 'cloud',
      },
    });
    const cloudPlan = router.resolveCandidateModels({
      projectId: null,
      taskName: '03. Script Generation',
      taskKey: 'script',
      capability: 'text',
      allowPaidFallback: false,
      maxCostPerProjectUsd: 0,
      currentProjectCostUsd: 0,
      automaticFallback: true,
    });
    expect(cloudPlan.candidates.length).toBeGreaterThan(0);
    expect(cloudPlan.candidates.every((m) => !isLocalProviderId(m.providerId))).toBe(true);

    // 3) AUTOMATIC Tiered mode (Cloud-Free First -> Local Fallback):
    // - Prioritizes active Cloud-Free endpoints (Gemini/OpenRouter/NVIDIA) when healthy & keyed
    // - Keeps Local Ollama/Whisper/Piper/SD models immediately behind as Tier 2 offline/429 fallbacks
    repo.updateSettings({
      localAi: {
        ...repo.getSettings().localAi,
        executionMode: 'automatic',
      },
    });
    const hybridText = router.resolveCandidateModels({
      projectId: null,
      taskName: '03. Script Generation',
      taskKey: 'script',
      capability: 'text',
      allowPaidFallback: false,
      maxCostPerProjectUsd: 0,
      currentProjectCostUsd: 0,
      automaticFallback: true,
    });
    expect(isLocalProviderId(hybridText.candidates[0].providerId)).toBe(false);
    expect(hybridText.candidates[0].tier).toBe('free');
    expect(hybridText.candidates.some((m) => isLocalProviderId(m.providerId))).toBe(true);

    const hybridImage = router.resolveCandidateModels({
      projectId: null,
      taskName: '14. Scene Images',
      taskKey: 'image',
      capability: 'image',
      allowPaidFallback: false,
      maxCostPerProjectUsd: 0,
      currentProjectCostUsd: 0,
      automaticFallback: true,
    });
    expect(hybridImage.candidates[0].providerId).toBe('gemini');
    expect(hybridImage.candidates.some((m) => isLocalProviderId(m.providerId))).toBe(true);
  });

  it('caches intermediate AI responses and automatically falls back from failing Cloud-Free to Local Ollama in automatic mode', async () => {
    creds.setSecret('provider:gemini:apiKey', 'AIzaSyTestCloudQuota0000000000000');
    router.setLocalAvailabilityForTests({ ollamaTags: ['qwen2.5:1.5b'] });
    repo.updateSettings({
      localAi: {
        ...repo.getSettings().localAi,
        executionMode: 'automatic',
      },
    });

    const gemini = router.getGeminiProvider();
    let cloudCalls = 0;
    vi.spyOn(gemini, 'generateText').mockImplementation(async () => {
      cloudCalls += 1;
      throw new Error('429 RESOURCE_EXHAUSTED quota exceeded');
    });

    let ollamaCalls = 0;
    const origFetchImpl = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/tags')) {
        return new Response(JSON.stringify({ models: [{ name: 'qwen2.5:1.5b' }] }), { status: 200 });
      }
      if (url.includes('/api/chat')) {
        ollamaCalls += 1;
        return new Response(
          JSON.stringify({
            message: { role: 'assistant', content: 'Hook: Every civilization depends on one hidden trade route.' },
            prompt_eval_count: 18,
            eval_count: 14,
          }),
          { status: 200 }
        );
      }
      return origFetchImpl(input, init);
    }) as typeof fetch;

    const first = await router.runTextWithMeta(
      {
        projectId: null,
        taskName: '03. Documentary Script',
        taskKey: 'script',
        capability: 'text',
        allowPaidFallback: false,
        maxCostPerProjectUsd: 0,
        currentProjectCostUsd: 0,
        automaticFallback: true,
      },
      { prompt: 'Explain bronze age tin trade routes in 2 sentences.' }
    );

    expect(cloudCalls).toBeGreaterThan(0);
    expect(ollamaCalls).toBe(1);
    expect(first.provider).toBe('ollama');
    expect(first.text).toContain('Hook:');

    // Re-run identical request -> served directly from ai_cache (0 extra model calls)
    const second = await router.runTextWithMeta(
      {
        projectId: null,
        taskName: '03. Documentary Script',
        taskKey: 'script',
        capability: 'text',
        allowPaidFallback: false,
        maxCostPerProjectUsd: 0,
        currentProjectCostUsd: 0,
        automaticFallback: true,
      },
      { prompt: 'Explain bronze age tin trade routes in 2 sentences.' }
    );
    expect(ollamaCalls).toBe(1);
    expect(second.text).toBe(first.text);
    expect(second.decision.reason.toLowerCase()).toContain('cache hit');
  });

  it('respects Per-Task Model Overrides and recovers from 404 stuck transcription across fallback models', async () => {
    creds.setSecret('provider:gemini:apiKey', 'AIzaSyTestTranscribeKey0000000000');
    const wavPath = path.join(tmpDir, 'voice_seg.wav');
    writeTestMonoWav(wavPath, 0.8);

    // Pin transcription task explicitly to gemini-3.5-transcribe
    repo.updateSettings({
      localAi: {
        ...repo.getSettings().localAi,
        executionMode: 'automatic',
      },
      aiProviders: {
        ...repo.getSettings().aiProviders,
        taskModelOverrides: {
          transcription: 'gemini:gemini-3.5-transcribe',
        },
      },
    });

    const attemptedModels: string[] = [];
    const gemini = router.getGeminiProvider();
    vi.spyOn(gemini, 'transcribeAudio').mockImplementation(async (_k, model) => {
      attemptedModels.push(model);
      if (model === 'gemini-3.5-transcribe') {
        throw new Error("404 Model 'gemini-3.5-transcribe' not found or set API version 'v1beta'.");
      }
      if (model === 'gemini-4-hydrogen') {
        throw new Error('429 rate limit exhausted');
      }
      return {
        fullText: 'Hydrothermal vents sustain life in complete darkness.',
        words: [
          { word: 'Hydrothermal', startSec: 0, endSec: 0.4 },
          { word: 'vents', startSec: 0.4, endSec: 0.8 },
        ],
        sentences: [
          { text: 'Hydrothermal vents sustain life in complete darkness.', startSec: 0, endSec: 0.8 },
        ],
        model,
        provider: 'gemini',
      };
    });

    const out = await router.runTranscribe(
      {
        projectId: null,
        taskName: '07. Voiceover Transcription',
        taskKey: 'transcription',
        capability: 'transcription',
        allowPaidFallback: false,
        maxCostPerProjectUsd: 0,
        currentProjectCostUsd: 0,
        automaticFallback: true,
      },
      { audioFilePath: wavPath, mimeType: 'audio/wav', language: 'en-US' }
    );

    expect(out.fullText).toContain('Hydrothermal vents');
    expect(attemptedModels[0]).toBe('gemini-3.5-transcribe');
    expect(attemptedModels.length).toBeGreaterThanOrEqual(3);

    // Verify 404 puts gemini-3.5-transcribe into cooldown so the next call does NOT get stuck retrying it!
    const status = router.getRouterStatus();
    expect(status.cooldowns.some((c) => c.modelKey === 'gemini:gemini-3.5-transcribe')).toBe(true);
    expect(status.lastExecutionByTask?.transcription?.modelId).toBe(out.model);
  });

  it('enforces sequential heavy-model mutex, weight unload hooks, and CPU thread cap <= 3 on 4-thread i5', async () => {
    const rm = new LocalResourceManager();
    expect(rm.getSafeThreadLimit(undefined)).toBeLessThanOrEqual(3);
    expect(rm.getSafeThreadLimit(1)).toBe(1);

    const events: string[] = [];
    const runTask = async (name: string, delayMs: number) => {
      const slot = await rm.acquireHeavySlot(name, {
        sequential: true,
        unloadPrevious: true,
        unloadHook: async () => {
          events.push(`unload:${name}`);
        },
      });
      events.push(`enter:${name}`);
      await new Promise((r) => setTimeout(r, delayMs));
      events.push(`exit:${name}`);
      await slot.release();
    };

    await Promise.all([runTask('ollama:phi4', 25), runTask('whisper:base', 10)]);
    expect(events).toEqual([
      'enter:ollama:phi4',
      'exit:ollama:phi4',
      'unload:ollama:phi4',
      'enter:whisper:base',
      'exit:whisper:base',
      'unload:whisper:base',
    ]);
  });

  it('executes Ollama CPU inference with bounded num_thread and keep_alive=0 unload + validates Whisper JSON parser', async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      requests.push({ url, body });
      if (url.endsWith('/api/chat')) {
        return new Response(
          JSON.stringify({
            message: { content: '{"title":"Deep Sea"}' },
            prompt_eval_count: 42,
            eval_count: 18,
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/api/generate')) {
        return new Response(JSON.stringify({ done: true }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const ollama = new OllamaProvider();
    const res = await ollama.generateText(
      'qwen2.5:1.5b',
      {
        prompt: 'Return JSON title.',
        jsonSchema: { type: 'object', properties: { title: { type: 'string' } } },
      },
      { baseUrl: 'http://127.0.0.1:11434', numThread: 3, unloadAfterStage: true, sequential: true }
    );

    expect(res.provider).toBe('ollama');
    expect(res.text).toContain('Deep Sea');
    const chatCall = requests.find((r) => r.url.endsWith('/api/chat'));
    expect(chatCall?.body.keep_alive).toBe(0);
    expect((chatCall?.body.options as { num_thread?: number })?.num_thread).toBeLessThanOrEqual(3);
    expect(chatCall?.body.format).toBe('json');
    expect(requests.some((r) => r.url.endsWith('/api/generate') && r.body.keep_alive === 0)).toBe(true);

    // Whisper.cpp -ojf JSON parser test
    const whisper = new WhisperLocalProvider();
    const tr = whisper.parseWhisperCliJson({
      transcription: [
        {
          offsets: { from: 0, to: 1600 },
          text: ' [_BEG_] Hello documentary world.',
          tokens: [
            { text: '[_BEG_]', offsets: { from: 0, to: 10 } },
            { text: ' Hello', offsets: { from: 100, to: 500 } },
            { text: ' documentary', offsets: { from: 500, to: 1100 } },
            { text: ' world.', offsets: { from: 1100, to: 1600 } },
          ],
        },
      ],
    });
    expect(tr.fullText).toBe('Hello documentary world.');
    expect(tr.words.length).toBe(3);
    expect(tr.words[0]).toEqual({ word: 'Hello', startSec: 0.1, endSec: 0.5 });
    expect(tr.sentences[0].endSec).toBe(1.6);
  });

  it('generates real offline Procedural PNG scenes, Sharp upscales, and enhances WAV voiceover via bundled FFmpeg', async () => {
    const localImg = new LocalImageProvider();
    const gen = await localImg.renderProceduralScene({
      prompt: 'Deep ocean hydrothermal vent glowing in dark abyssal sea',
      aspectRatio: '16:9',
      imageSize: '1K',
    });

    const rawScene = path.join(tmpDir, 'scene_procedural.png');
    fs.writeFileSync(rawScene, gen.imageBytes);
    const inspected = await inspectImageFile(rawScene, '16:9');
    expect(inspected.valid).toBe(true);
    expect(inspected.width).toBe(1280);
    expect(inspected.height).toBe(720);

    const upscaled = path.join(tmpDir, 'scene_1080p.png');
    await enhanceImageLocal(rawScene, upscaled, { targetWidth: 1920, targetHeight: 1080, mode: 'sharp_lanczos' });
    const meta = await sharp(upscaled).metadata();
    expect(meta.width).toBe(1920);
    expect(meta.height).toBe(1080);

    // Real bundled FFmpeg audio denoising + normalization pass
    const rawWav = path.join(tmpDir, 'raw_piper.wav');
    const cleanWav = path.join(tmpDir, 'clean_piper.wav');
    writeTestMonoWav(rawWav, 1.0, 22050);
    await enhanceVoiceoverAudio(rawWav, cleanWav);
    expect(fs.existsSync(cleanWav)).toBe(true);
    const probed = await probeMedia(cleanWav);
    expect(probed.hasAudio).toBe(true);
    expect(probed.sampleRate).toBe(44100);
    expect(probed.durationSec).toBeGreaterThan(0.5);
  });

  it('enforces download host allowlist security and migrates legacy SQLite databases preserving projects & settings', () => {
    expect(isAllowedDownloadUrl('https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin')).toBe(true);
    expect(isAllowedDownloadUrl('https://github.com/ggml-org/whisper.cpp/releases')).toBe(true);
    expect(isAllowedDownloadUrl('https://objects.githubusercontent.com/github-production-release-asset/123')).toBe(true);
    expect(isAllowedDownloadUrl('http://127.0.0.1:11434/api/tags')).toBe(true);
    expect(isAllowedDownloadUrl('http://evil-host.example/malware.exe')).toBe(false);
    expect(isAllowedDownloadUrl('https://evil-github.com/payload.zip')).toBe(false);
    expect(isAllowedDownloadUrl('file:///C:/Windows/System32/calc.exe')).toBe(false);

    // Create a minimal legacy DB lacking runtime column and localAi settings JSON
    const legacyDbPath = path.join(tmpDir, 'legacy.sqlite');
    const rawDb = new DatabaseSync(legacyDbPath);
    rawDb.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, slug TEXT, root_path TEXT, topic TEXT, status TEXT, current_stage TEXT, overall_progress REAL, config_json TEXT, active_model TEXT, active_provider TEXT, estimated_cost_usd REAL, actual_cost_usd REAL, storage_bytes INTEGER, created_at TEXT, updated_at TEXT, archived_at TEXT);
      CREATE TABLE providers (id TEXT PRIMARY KEY, name TEXT, type TEXT, enabled INTEGER, base_url TEXT, status TEXT, last_tested_at TEXT, last_error TEXT, quota_note TEXT);
      CREATE TABLE models (key TEXT PRIMARY KEY, id TEXT, provider_id TEXT, display_name TEXT, capability TEXT, tier TEXT, estimated_cost_per_call_usd REAL, context_window INTEGER, supports_structured_output INTEGER, supports_google_search INTEGER, supports_reference_images INTEGER, notes TEXT, enabled INTEGER, priority INTEGER);
      CREATE TABLE app_settings (key TEXT PRIMARY KEY, value_json TEXT, updated_at TEXT);
      INSERT INTO projects (id, name, slug, root_path, topic, status, current_stage, overall_progress, config_json, estimated_cost_usd, actual_cost_usd, storage_bytes, created_at, updated_at)
      VALUES ('proj-legacy', 'Old Doc', 'old-doc', 'X:/Projects/old-doc', 'Roman Concrete', 'paused', 'voiceover_transcription', 45, '{}', 0, 0, 0, '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z');
      INSERT INTO app_settings (key, value_json, updated_at)
      VALUES ('settings', '{"general":{"defaultLanguage":"English"},"aiProviders":{"primaryTranscribeModel":"gemini-3.5-transcribe"}}', '2025-01-01T00:00:00Z');
    `);
    rawDb.close();

    const migratedCtx = createDatabase(legacyDbPath, path.join(tmpDir, 'Projects'), path.join(tmpDir, 'Exports'));
    const migratedRepo = new StudioRepository(migratedCtx, creds);

    expect(migratedRepo.listProjects().some((p) => p.id === 'proj-legacy')).toBe(true);
    const ms = migratedRepo.getSettings();
    expect(ms.localAi.executionMode).toBe('automatic');
    expect(ms.aiProviders.taskModelOverrides).toEqual({});
    expect(migratedRepo.listProviders().some((p) => p.id === 'ollama')).toBe(true);
    expect(migratedRepo.listModels().some((m) => m.id === 'whisper-base.en')).toBe(true);
    expect(migratedRepo.listModels().some((m) => m.id === 'gemini-3.5-flash-lite' && m.capability === 'transcription')).toBe(true);

    migratedCtx.close();
  });
});
