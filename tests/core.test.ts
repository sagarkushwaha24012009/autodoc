import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PIPELINE_STAGES, PROJECT_FOLDERS } from '@shared/pipeline';
import { createDefaultSettings } from '@shared/defaults';
import { createDatabase, type DbContext } from '../electron/main/db/client';
import { StudioRepository } from '../electron/main/db/repositories';
import { CredentialStore } from '../electron/main/security/credentials';
import { assertInsideDir } from '../electron/main/security/paths';
import { redactSecrets } from '../electron/main/security/redact';
import { classifyAiError } from '../electron/main/ai/types';
import { FallbackRouter } from '../electron/main/ai/fallbackRouter';
import { formatSceneId, formatTimestampMmSs } from '../electron/main/pipeline/stageHandlers';
import { buildCaptionCues, generateAssContent, generateSrtContent } from '../electron/main/media/captionEngine';

describe('AutoDoc Studio Core Storage, Security, Fallback & Pipeline Tests', () => {
  let tmpDir: string;
  let dbCtx: DbContext;
  let creds: CredentialStore;
  let repo: StudioRepository;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autodoc-test-'));
    const projectsDir = path.join(tmpDir, 'Projects');
    const outputDir = path.join(tmpDir, 'Exports');
    dbCtx = createDatabase(path.join(tmpDir, 'test.sqlite'), projectsDir, outputDir);
    creds = new CredentialStore(tmpDir, null);
    repo = new StudioRepository(dbCtx, creds);
  });

  afterEach(() => {
    dbCtx.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('seeds defaults, updates settings, and tracks prompt versions', () => {
    const settings = repo.getSettings();
    expect(settings.voice.defaultVoice).toBe('Enzo');
    expect(settings.aiProviders.allowPaidFallback).toBe(false);
    expect(settings.imageGeneration.batchSize).toBe(10);

    const updated = repo.updateSettings({
      voice: { ...settings.voice, defaultPace: 1.1 },
    });
    expect(updated.voice.defaultPace).toBe(1.1);

    const locked = repo.updatePrompt(
      'prompt-scene-style-lock',
      'EXACT USER VERBATIM STYLE PHRASE V2',
      'User pasted exact style'
    );
    expect(locked.version).toBe(2);
    expect(locked.isLockedVerbatim).toBe(true);
    expect(repo.getPromptVersions('prompt-scene-style-lock').length).toBe(2);

    const reset = repo.resetPromptToDefault('prompt-scene-style-lock');
    expect(reset.version).toBe(3);
  });

  it('creates project with all 16 subfolders, persists artifacts, and recovers interrupted runs', () => {
    const settings = createDefaultSettings(path.join(tmpDir, 'Projects'), path.join(tmpDir, 'Exports'));
    const proj = repo.createProject({
      name: 'Voyager Golden Record',
      config: {
        topic: 'How Voyager Golden Record was designed',
        additionalContext: '',
        targetDurationMinutes: 8,
        language: 'English',
        targetAudience: 'General',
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
        outputQuality: 'Standard',
        trendingMode: true,
        autoApproveCharacters: true,
        autoPrepareYoutube: true,
      },
    });

    for (const folder of PROJECT_FOLDERS) {
      expect(fs.existsSync(path.join(proj.rootPath, folder))).toBe(true);
    }

    const stages = repo.getStages(proj.id);
    expect(stages.length).toBe(PIPELINE_STAGES.length);
    expect(stages.length).toBe(30);

    // Simulate interruption mid-stage
    repo.updateProject(proj.id, { status: 'running', currentStage: 'voiceover_generation' });
    repo.updateStage(proj.id, 'topic_research', { status: 'completed', progress: 100 });
    repo.updateStage(proj.id, 'voiceover_generation', { status: 'running', progress: 40 });

    const recovered = repo.recoverInterruptedProjects();
    expect(recovered).toBe(1);

    const bundle = repo.getProjectBundle(proj.id);
    expect(bundle.project.status).toBe('paused');
    expect(bundle.stages.find((s) => s.stageKey === 'topic_research')?.status).toBe('completed');
    expect(bundle.stages.find((s) => s.stageKey === 'voiceover_generation')?.status).toBe('paused');
  });

  it('enforces credential encryption, secret redaction, and path traversal bounds', () => {
    creds.setSecret('provider:gemini:apiKey', 'AIzaSyTestSecretKey1234567890ABCD');
    expect(creds.getSecret('provider:gemini:apiKey')).toBe('AIzaSyTestSecretKey1234567890ABCD');

    const redacted = redactSecrets('Failed with AIzaSyTestSecretKey1234567890ABCD and Bearer tok_1234567890abcdef');
    expect(redacted).not.toContain('AIzaSyTestSecretKey1234567890ABCD');
    expect(redacted).not.toContain('tok_1234567890abcdef');

    const safe = assertInsideDir(tmpDir, path.join(tmpDir, 'Projects', 'test.mp4'));
    expect(safe).toContain('Projects');
    expect(() => assertInsideDir(tmpDir, path.join(tmpDir, '..', 'outside.txt'))).toThrow();
  });

  it('enforces free-tier-first fallback and blocks paid models unless explicitly permitted', () => {
    creds.setSecret('provider:gemini:apiKey', 'AIzaSyFakeTestKeyForRouting0000000');
    const router = new FallbackRouter(repo, creds);

    const freeOnly = router.resolveCandidateModels({
      projectId: null,
      taskName: 'Test Text',
      capability: 'text',
      allowPaidFallback: false,
      maxCostPerProjectUsd: 0,
      currentProjectCostUsd: 0,
      automaticFallback: true,
    });
    expect(freeOnly.candidates.every((m) => m.tier === 'free')).toBe(true);
    expect(freeOnly.blockedPaidModels).toContain('gemini-4-argon');

    const withPaid = router.resolveCandidateModels({
      projectId: null,
      taskName: 'Test Text',
      capability: 'text',
      allowPaidFallback: true,
      maxCostPerProjectUsd: 1.0,
      currentProjectCostUsd: 0,
      automaticFallback: true,
    });
    expect(withPaid.candidates.some((m) => m.id === 'gemini-4-argon')).toBe(true);
  });

  it('classifies AI errors accurately for retry vs fallback vs auth halt', () => {
    expect(classifyAiError(new Error('401 Invalid API key')).category).toBe('API authentication');
    expect(classifyAiError(new Error('401 Invalid API key')).shouldFallback).toBe(false);
    expect(classifyAiError(new Error('429 RESOURCE_EXHAUSTED quota exceeded')).category).toBe('Quota exhaustion');
    expect(classifyAiError(new Error('429 RESOURCE_EXHAUSTED quota exceeded')).shouldFallback).toBe(true);
    expect(classifyAiError(new Error('503 Service unavailable')).category).toBe('Provider outage');
  });

  it('formats scene IDs and generates synchronized SRT and ASS captions', () => {
    expect(formatSceneId(0)).toBe('#0-00');
    expect(formatSceneId(64)).toBe('#1-04');
    expect(formatTimestampMmSs(125)).toBe('2:05');

    const settings = repo.getSettings();
    const cues = buildCaptionCues(
      {
        fullText: 'Romans engineered volcanic concrete that healed itself underwater.',
        language: 'English',
        audioDurationSec: 5,
        wordLevelSupported: true,
        words: [
          { word: 'Romans', startSec: 0.1, endSec: 0.5 },
          { word: 'engineered', startSec: 0.55, endSec: 1.2 },
          { word: 'volcanic', startSec: 1.25, endSec: 1.8 },
          { word: 'concrete', startSec: 1.85, endSec: 2.5 },
        ],
        sentences: [],
        pauses: [],
        pronunciationWarnings: [],
        scriptVerificationDiff: { matchRatio: 1, notes: [] },
        modelUsed: 'gemini-3.5-transcribe',
        generatedAt: new Date().toISOString(),
      },
      settings.captions
    );

    expect(cues.length).toBeGreaterThan(0);
    const srt = generateSrtContent(cues);
    const ass = generateAssContent(cues, settings.captions, 1280, 720);
    expect(srt).toContain('00:00:00,100 -->');
    expect(ass).toContain('Dialogue: 0,0:00:00.10');
  });
});
