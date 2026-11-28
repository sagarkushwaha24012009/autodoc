import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDefaultSettings } from '@shared/defaults';
import { createDatabase, type DbContext } from '../electron/main/db/client';
import { StudioRepository } from '../electron/main/db/repositories';
import { CredentialStore } from '../electron/main/security/credentials';
import { verifyBinaries, probeMedia, analyzeAudioLevels } from '../electron/main/media/ffmpegRunner';
import { inspectImageFile, hashHammingDistance } from '../electron/main/media/imageInspector';
import { ensureBuiltinSfxLibrary, generateAmbientMusicBed } from '../electron/main/media/audioSynthesizer';
import { buildDocumentaryTimeline, evaluateQualityControl } from '../electron/main/media/timelineBuilder';
import { renderDocumentaryVideo } from '../electron/main/media/videoRenderer';
import { composeYouTubeThumbnail } from '../electron/main/media/thumbnailGen';
import type { ScriptDocument, StoryboardScene, TranscriptData, VoiceoverManifest } from '@shared/types';

async function createSyntheticTestScenePng(outPath: string, bgColor: string, accent: string, label: string): Promise<void> {
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720">
      <rect width="1280" height="720" fill="${bgColor}"/>
      <circle cx="640" cy="300" r="140" fill="#FFFFFF" stroke="#0F172A" stroke-width="12"/>
      <circle cx="595" cy="285" r="12" fill="#0F172A"/>
      <circle cx="685" cy="285" r="12" fill="#0F172A"/>
      <rect x="440" y="470" width="400" height="120" rx="24" fill="${accent}" stroke="#0F172A" stroke-width="8"/>
      <text x="640" y="545" font-family="Arial" font-size="38" font-weight="bold" fill="#0F172A" text-anchor="middle">${label}</text>
    </svg>
  `;
  await sharp(Buffer.from(svg)).png().toFile(outPath);
}

describe('Real FFmpeg, FFprobe, Sharp & Audio Integration Pipeline', () => {
  let tmpDir: string;
  let dbCtx: DbContext;
  let repo: StudioRepository;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autodoc-media-'));
    dbCtx = createDatabase(
      path.join(tmpDir, 'media.sqlite'),
      path.join(tmpDir, 'Projects'),
      path.join(tmpDir, 'Exports')
    );
    repo = new StudioRepository(dbCtx, new CredentialStore(tmpDir, null));
  });

  afterAll(() => {
    dbCtx.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('verifies bundled ffmpeg and ffprobe binaries, inspects images, constructs timeline, renders verified H.264/AAC MP4, and composes thumbnail', async () => {
    const bins = await verifyBinaries();
    expect(bins.ffmpegReady).toBe(true);
    expect(bins.ffprobeReady).toBe(true);

    const settings = createDefaultSettings(path.join(tmpDir, 'Projects'), path.join(tmpDir, 'Exports'));
    const proj = repo.createProject({
      name: 'FFmpeg Integration Doc',
      config: {
        topic: 'Testing real documentary rendering',
        additionalContext: '',
        targetDurationMinutes: 1,
        language: 'English',
        targetAudience: 'Engineers',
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

    // Generate real WAV voiceover stand-in (6 seconds stereo audio) + SFX + music
    const voFile = generateAmbientMusicBed(path.join(proj.rootPath, 'voiceover'), 'curiosity', 6);
    const voProbe = await probeMedia(voFile);
    expect(voProbe.hasAudio).toBe(true);
    expect(voProbe.durationSec).toBeGreaterThan(5);

    const levels = await analyzeAudioLevels(voFile);
    expect(levels.clippingDetected).toBe(false);

    const sfxLib = ensureBuiltinSfxLibrary(path.join(proj.rootPath, 'sound_effects'));
    expect(fs.existsSync(sfxLib.soft_whoosh)).toBe(true);

    // Create 2 real distinct PNG scene images
    const img1 = path.join(proj.rootPath, 'images', 'scene_1.png');
    const img2 = path.join(proj.rootPath, 'images', 'scene_2.png');
    await createSyntheticTestScenePng(img1, '#1E293B', '#22D3EE', 'SCENE ONE');
    await createSyntheticTestScenePng(img2, '#334155', '#F97316', 'SCENE TWO');

    const check1 = await inspectImageFile(img1, '16:9');
    const check2 = await inspectImageFile(img2, '16:9');
    expect(check1.valid).toBe(true);
    expect(check2.valid).toBe(true);
    expect(check1.width).toBe(1280);
    expect(check1.height).toBe(720);
    expect(hashHammingDistance(check1.perceptualHash, check2.perceptualHash)).toBeGreaterThan(0);

    // Build real timeline & captions
    const script: ScriptDocument = {
      title: 'FFmpeg Integration Doc',
      hook: 'Watch real frames turn into video.',
      fullNarration: 'First we examine how frames move smoothly. Then we verify the final MP4 output.',
      sections: [
        {
          id: 'sec-1',
          title: 'Intro',
          purpose: 'Hook',
          narrationText: 'First we examine how frames move smoothly.',
          emotion: 'curiosity',
          estimatedSeconds: 3,
          narrationInstructions: 'Friendly',
          sourceRefs: [],
        },
        {
          id: 'sec-2',
          title: 'Verification',
          purpose: 'Resolve',
          narrationText: 'Then we verify the final MP4 output.',
          emotion: 'explanation',
          estimatedSeconds: 3,
          narrationInstructions: 'Clear',
          sourceRefs: [],
        },
      ],
      callToAction: 'Subscribe for more.',
      estimatedDurationSeconds: 6,
      sourceReferences: [],
      factCheckNotes: [],
      narrationInstructions: 'Friendly',
      wordCount: 15,
      generatedAt: new Date().toISOString(),
      modelUsed: 'test',
    };

    const voiceover: VoiceoverManifest = {
      mergedFilePath: voFile,
      totalDurationSeconds: voProbe.durationSec,
      voiceSelected: 'Enzo',
      voiceUsed: 'Enzo',
      styleInstructions: 'Friendly',
      pace: 1,
      format: 'wav',
      segments: [
        {
          id: 'vo-1',
          sectionId: 'sec-1',
          title: 'Full',
          text: script.fullNarration,
          filePath: voFile,
          durationSeconds: voProbe.durationSec,
          sampleRate: 44100,
          channels: 2,
          peakDb: levels.peakDb,
          clippingDetected: false,
          voiceUsed: 'Enzo',
          stylePrompt: 'Friendly',
          modelUsed: 'test',
          verified: true,
        },
      ],
      qualityCheck: {
        passed: true,
        peakDb: levels.peakDb,
        meanDb: levels.meanDb,
        clippingDetected: false,
        silenceGaps: 0,
        warnings: [],
      },
      generatedAt: new Date().toISOString(),
    };

    const transcript: TranscriptData = {
      fullText: script.fullNarration,
      language: 'English',
      audioDurationSec: voProbe.durationSec,
      wordLevelSupported: false,
      words: [],
      sentences: [
        { id: 's1', text: 'First we examine how frames move smoothly.', startSec: 0, endSec: 3, pauseAfterSec: 0.1, emphasisWords: [] },
        { id: 's2', text: 'Then we verify the final MP4 output.', startSec: 3, endSec: voProbe.durationSec, pauseAfterSec: 0, emphasisWords: [] },
      ],
      pauses: [],
      pronunciationWarnings: [],
      scriptVerificationDiff: { matchRatio: 1, notes: [] },
      modelUsed: 'test',
      generatedAt: new Date().toISOString(),
    };

    const scenes: StoryboardScene[] = [
      {
        sceneId: '#0-00',
        index: 0,
        startSec: 0,
        endSec: 3,
        durationSec: 3,
        narration: 'First we examine how frames move smoothly.',
        visualDescription: 'Scene one character',
        shotType: 'Medium Shot',
        characters: [],
        environment: 'Studio',
        composition: 'Centered',
        emotion: 'curiosity',
        negationConcept: false,
        prompt: 'Scene 1',
        batchNumber: 1,
        imagePath: img1,
        imageStatus: 'verified',
        retries: 0,
        qcLabel: 'MATCHED',
        cameraMovement: 'Slow Zoom In',
        transition: 'Cross-Dissolve',
        motionGraphic: 'Notification cards',
        motionGraphicText: 'STEP 01',
      },
      {
        sceneId: '#0-03',
        index: 1,
        startSec: 3,
        endSec: voProbe.durationSec,
        durationSec: voProbe.durationSec - 3,
        narration: 'Then we verify the final MP4 output.',
        visualDescription: 'Scene two diagram',
        shotType: 'Wide Shot',
        characters: [],
        environment: 'Lab',
        composition: 'Rule of thirds',
        emotion: 'explanation',
        negationConcept: true,
        prompt: 'Scene 2',
        batchNumber: 1,
        imagePath: img2,
        imageStatus: 'verified',
        retries: 0,
        qcLabel: 'MATCHED',
        cameraMovement: 'Pan Right',
        transition: 'Slide Left',
        motionGraphic: 'None',
      },
    ];

    const { timeline } = buildDocumentaryTimeline({
      project: proj,
      script,
      voiceover,
      transcript,
      scenes,
      specialClips: [],
      settings,
    });

    const qc = evaluateQualityControl({ voiceover, transcript, scenes, timeline });
    expect(qc.overallPassed).toBe(true);
    expect(fs.existsSync(timeline.srtPath!)).toBe(true);
    expect(fs.existsSync(timeline.assPath!)).toBe(true);

    // Real FFmpeg render!
    const renderRes = await renderDocumentaryVideo({
      project: proj,
      timeline,
      preset: 'Draft',
      previewOnly: false,
    });

    expect(renderRes.verified).toBe(true);
    expect(fs.existsSync(renderRes.outputPath)).toBe(true);
    expect(renderRes.videoCodec).toBe('h264');
    expect(renderRes.audioCodec).toBe('aac');
    expect(renderRes.hasAudio).toBe(true);
    expect(renderRes.durationSec).toBeGreaterThan(4.5);
    expect(renderRes.fileSizeBytes).toBeGreaterThan(20000);

    // Real Sharp thumbnail composition
    const thumbOut = path.join(proj.rootPath, 'thumbnail', 'thumb_test.png');
    const thumb = await composeYouTubeThumbnail({
      rawImagePath: img1,
      outPath: thumbOut,
      titleOverlay: 'REAL RENDER VERIFIED',
    });
    expect(thumb.width).toBe(1280);
    expect(thumb.height).toBe(720);
    expect(fs.existsSync(thumb.finalPath)).toBe(true);
  });
});
