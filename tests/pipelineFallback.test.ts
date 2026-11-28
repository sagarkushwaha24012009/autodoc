import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDefaultSettings } from '@shared/defaults';
import { createDatabase, type DbContext } from '../electron/main/db/client';
import { StudioRepository } from '../electron/main/db/repositories';
import { CredentialStore } from '../electron/main/security/credentials';
import { FallbackRouter } from '../electron/main/ai/fallbackRouter';
import { probeMedia } from '../electron/main/media/ffmpegRunner';
import { generateSpecialEngagementClip } from '../electron/main/media/motionGraphics';
import { executeSpecialClipsGeneration } from '../electron/main/pipeline/stageHandlers';
import type { VoiceoverManifest } from '@shared/types';

describe('Fallback Rotation & Special Engagement Clips', () => {
  let tmpDir: string;
  let dbCtx: DbContext;
  let creds: CredentialStore;
  let repo: StudioRepository;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autodoc-fb-'));
    dbCtx = createDatabase(
      path.join(tmpDir, 'fb.sqlite'),
      path.join(tmpDir, 'Projects'),
      path.join(tmpDir, 'Exports')
    );
    creds = new CredentialStore(tmpDir, null);
    repo = new StudioRepository(dbCtx, creds);
  });

  afterAll(() => {
    dbCtx.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rotates from quota-exhausted primary model to free fallback model and logs fallback event', async () => {
    creds.setSecret('provider:gemini:apiKey', 'AIzaSyTestRoutingKey00000000000000');
    const router = new FallbackRouter(repo, creds);
    const gemini = router.getGeminiProvider();

    const spy = vi.spyOn(gemini, 'generateText').mockImplementation(async (_key, model) => {
      if (model === 'gemini-4-hydrogen') {
        throw new Error('429 RESOURCE_EXHAUSTED: Quota exceeded for gemini-4-hydrogen');
      }
      return {
        text: 'Recovered on fallback model',
        model,
        provider: 'gemini',
        inputTokens: 120,
        outputTokens: 45,
        sources: [],
      };
    });

    const res = await router.runText(
      {
        projectId: null,
        taskName: '03. Script Generation',
        capability: 'text',
        allowPaidFallback: false,
        maxCostPerProjectUsd: 0,
        currentProjectCostUsd: 0,
        automaticFallback: true,
      },
      { prompt: 'Write documentary intro.' }
    );

    expect(res.model).toBe('gemini-3.5-flash-lite');
    expect(res.text).toBe('Recovered on fallback model');
    expect(spy).toHaveBeenCalledTimes(2);

    const events = repo.listFallbackEvents();
    expect(events.length).toBeGreaterThan(0);
    expect(events[0].originalModel).toBe('gemini-4-hydrogen');
    expect(events[0].newModel).toBe('gemini-3.5-flash-lite');
    expect(events[0].outcome).toBe('switched');

    spy.mockRestore();
  });

  it('generates real Like, Subscribe, and Outro MP4 engagement clips via Sharp + FFmpeg', async () => {
    const settings = createDefaultSettings(path.join(tmpDir, 'Projects'), path.join(tmpDir, 'Exports'));
    const proj = repo.createProject({
      name: 'Engagement Clip Test',
      config: {
        topic: 'Testing engagement overlays',
        additionalContext: '',
        targetDurationMinutes: 2,
        language: 'English',
        targetAudience: 'All',
        documentaryType: 'Explainer',
        narrationVoice: 'Enzo',
        voiceStyle: settings.voice.defaultStylePrompt,
        voicePace: 1,
        visualStyle: 'Modern 2D Cartoon Explainer',
        styleLockPhrase: settings.imageGeneration.styleLockPhrase,
        styleLockVerified: false,
        aspectRatio: '16:9',
        imageBatchSize: 10,
        minimumImageTarget: 200,
        automaticModelFallback: true,
        allowPaidFallback: false,
        maxCostPerProjectUsd: 0,
        costPolicy: 'free-tier-first',
        outputQuality: 'Draft',
        trendingMode: false,
        autoApproveCharacters: true,
        autoPrepareYoutube: false,
      },
    });

    const voStub: VoiceoverManifest = {
      mergedFilePath: '',
      totalDurationSeconds: 60,
      voiceSelected: 'Enzo',
      voiceUsed: 'Enzo',
      styleInstructions: 'Friendly',
      pace: 1,
      format: 'wav',
      segments: [],
      qualityCheck: { passed: true, peakDb: -3, meanDb: -18, clippingDetected: false, silenceGaps: 0, warnings: [] },
      generatedAt: new Date().toISOString(),
    };

    const clips = await executeSpecialClipsGeneration(proj, voStub, repo);
    expect(clips.length).toBe(3);
    for (const c of clips) {
      expect(fs.existsSync(c.filePath)).toBe(true);
      const probe = await probeMedia(c.filePath);
      expect(probe.hasVideo).toBe(true);
      expect(probe.durationSec).toBeGreaterThan(1.5);
    }

    const customOut = path.join(tmpDir, 'direct_like.mp4');
    await generateSpecialEngagementClip({
      kind: 'like_animation',
      projectTitle: 'Direct Test',
      outPath: customOut,
      width: 1280,
      height: 720,
      fps: 24,
    });
    expect(fs.existsSync(customOut)).toBe(true);
  });
});
