import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import ffmpegStatic from 'ffmpeg-static';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultSettings } from '@shared/defaults';
import { createDatabase, type DbContext } from '../electron/main/db/client';
import { StudioRepository } from '../electron/main/db/repositories';
import { CredentialStore } from '../electron/main/security/credentials';
import { maskSecret, redactSecrets } from '../electron/main/security/redact';
import {
  UplikaApiError,
  countYouTubeTagsLength,
  translateUplikaError,
  validateYouTubePublishInput,
} from '../electron/main/publishing/types';
import { UplikaProvider } from '../electron/main/publishing/uplikaProvider';
import { PublishingService } from '../electron/main/publishing/publishingService';
import { UplikaDailyScheduler } from '../electron/main/publishing/dailyScheduler';
import { UplikaClient } from '../electron/main/publishing/uplikaClient';

function createTinyTestMp4(outPath: string, width = 640, height = 360): void {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const ffmpeg = ffmpegStatic;
  if (!ffmpeg) throw new Error('ffmpeg-static binary missing');
  execFileSync(
    ffmpeg,
    [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=black:s=${width}x${height}:d=1`,
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=44100:cl=stereo',
      '-t',
      '1',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      outPath,
    ],
    { stdio: 'pipe' }
  );
}

async function createTinyTestPng(outPath: string): Promise<void> {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  await sharp({
    create: {
      width: 320,
      height: 180,
      channels: 3,
      background: { r: 20, g: 30, b: 60 },
    },
  })
    .png()
    .toFile(outPath);
}

describe('Uplika → YouTube Publishing Integration Tests', () => {
  let tmpDir: string;
  let projectsDir: string;
  let outputDir: string;
  let dbCtx: DbContext;
  let creds: CredentialStore;
  let repo: StudioRepository;
  let uplika: UplikaProvider;
  let service: PublishingService;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autodoc-pub-test-'));
    projectsDir = path.join(tmpDir, 'Projects');
    outputDir = path.join(tmpDir, 'Exports');
    dbCtx = createDatabase(path.join(tmpDir, 'pub.sqlite'), projectsDir, outputDir);
    creds = new CredentialStore(tmpDir, null);
    repo = new StudioRepository(dbCtx, creds);
    uplika = new UplikaProvider(repo, creds);
    service = new PublishingService(repo, uplika);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    dbCtx.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('stores, masks, removes Uplika API keys and redacts sk_ tokens from logs', () => {
    const fakeKey = 'sk_live_test_1234567890ABCDEFGH';
    uplika.saveApiKey(fakeKey);
    expect(uplika.getApiKey()).toBe(fakeKey);
    expect(maskSecret(fakeKey)).not.toContain('1234567890ABCDEFGH');

    const cleaned = redactSecrets(`Request failed with header Authorization: Bearer ${fakeKey}`);
    expect(cleaned).not.toContain(fakeKey);
    expect(cleaned).toContain('[REDACTED]');

    uplika.removeApiKey();
    expect(uplika.getApiKey()).toBeNull();
  });

  it('enforces YouTube metadata validation rules, UTF-8 byte limits, tag length, and Short thumbnail checks', async () => {
    const videoPath = path.join(tmpDir, 'sample.mp4');
    const thumbPath = path.join(tmpDir, 'thumb.png');
    fs.writeFileSync(videoPath, Buffer.alloc(1024, 1));
    await createTinyTestPng(thumbPath);

    const okRes = validateYouTubePublishInput({
      title: 'How Deep Sea Vents Power Alien Ecosystems',
      description: 'An illustrated deep-dive documentary.\n\nChapters:\n00:00 Intro',
      tags: ['deep sea', 'documentary', 'science'],
      privacyStatus: 'private',
      scheduledAt: null,
      scheduleMode: 'none',
      filePath: videoPath,
      thumbnailPath: thumbPath,
    });
    expect(okRes.valid).toBe(true);
    expect(okRes.errors).toEqual([]);

    // HTML angle brackets & >100 char title
    const badTitle = validateYouTubePublishInput({
      title: '<script>' + 'a'.repeat(105),
      description: 'Valid description',
      tags: [],
      privacyStatus: 'private',
      scheduledAt: null,
      scheduleMode: 'none',
      filePath: videoPath,
      thumbnailPath: null,
    });
    expect(badTitle.valid).toBe(false);
    expect(badTitle.errors.some((e) => e.includes('100 characters'))).toBe(true);
    expect(badTitle.errors.some((e) => e.includes('< or >'))).toBe(true);

    // Multi-byte UTF-8 > 5000 bytes (2000 4-byte emoji = 8000 bytes even though length < 5000)
    const heavyUtf8 = '🌊'.repeat(1500);
    const badDesc = validateYouTubePublishInput({
      title: 'Valid Title',
      description: heavyUtf8,
      tags: [],
      privacyStatus: 'private',
      scheduledAt: null,
      scheduleMode: 'none',
      filePath: videoPath,
      thumbnailPath: null,
    });
    expect(badDesc.valid).toBe(false);
    expect(badDesc.errors.some((e) => e.includes('5,000 UTF-8 bytes'))).toBe(true);

    // Combined tag limit (>500 chars including quotes on multi-word tags)
    const longTags = Array.from({ length: 40 }, (_, i) => `multi word tag ${i}`);
    expect(countYouTubeTagsLength(longTags)).toBeGreaterThan(500);
    const badTags = validateYouTubePublishInput({
      title: 'Valid Title',
      description: 'Valid description',
      tags: longTags,
      privacyStatus: 'private',
      scheduledAt: null,
      scheduleMode: 'none',
      filePath: videoPath,
      thumbnailPath: null,
    });
    expect(badTags.valid).toBe(false);
    expect(badTags.errors.some((e) => e.includes('500-character'))).toBe(true);

    // Unsupported format + oversized thumbnail (>2 MB)
    const badFile = path.join(tmpDir, 'bad.avi');
    const bigThumb = path.join(tmpDir, 'huge.png');
    fs.writeFileSync(badFile, Buffer.alloc(16));
    fs.writeFileSync(bigThumb, Buffer.alloc(2 * 1024 * 1024 + 10));
    const badAssets = validateYouTubePublishInput({
      title: 'Valid Title',
      description: 'Valid description',
      tags: [],
      privacyStatus: 'private',
      scheduledAt: null,
      scheduleMode: 'none',
      filePath: badFile,
      thumbnailPath: bigThumb,
    });
    expect(badAssets.valid).toBe(false);
    expect(badAssets.errors.some((e) => e.includes('Unsupported video format'))).toBe(true);
    expect(badAssets.errors.some((e) => e.includes('2 MB'))).toBe(true);

    // YouTube native publishAt requires privacyStatus: 'private'
    const futureIso = new Date(Date.now() + 2 * 3600_000).toISOString();
    const badSchedule = validateYouTubePublishInput({
      title: 'Valid Title',
      description: 'Valid',
      tags: [],
      privacyStatus: 'public',
      scheduledAt: futureIso,
      scheduleMode: 'youtube_publish_at',
      filePath: videoPath,
      thumbnailPath: null,
    });
    expect(badSchedule.valid).toBe(false);
    expect(badSchedule.errors.some((e) => e.includes('Private'))).toBe(true);

    // Vertical Short warning when thumbnail provided
    const shortWarn = validateYouTubePublishInput({
      title: 'Short Documentary Clip',
      description: 'Clip',
      tags: [],
      privacyStatus: 'private',
      scheduledAt: null,
      scheduleMode: 'none',
      filePath: videoPath,
      thumbnailPath: thumbPath,
      isVerticalOrSquareShort: true,
    });
    expect(shortWarn.valid).toBe(true);
    expect(shortWarn.warnings.some((w) => w.includes('YouTube Shorts'))).toBe(true);

    // Missing scheduledAt when scheduleMode is enabled
    const missingSchedule = validateYouTubePublishInput({
      title: 'Scheduled Documentary',
      description: 'Desc',
      tags: [],
      privacyStatus: 'private',
      scheduledAt: null,
      scheduleMode: 'youtube_publish_at',
      filePath: videoPath,
      thumbnailPath: null,
    });
    expect(missingSchedule.valid).toBe(false);
    expect(missingSchedule.errors.some((e) => e.includes('date/time is required'))).toBe(true);
  });

  it('streams 3-step media upload without Authorization on S3 PUT and publishes via POST /v1/posts', async () => {
    const settings = createDefaultSettings(projectsDir, outputDir);
    const project = repo.createProject({
      name: 'Hydrothermal Vents',
      config: {
        topic: 'Hydrothermal Vents',
        additionalContext: '',
        targetDurationMinutes: 5,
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
        trendingMode: false,
        autoApproveCharacters: true,
        autoPrepareYoutube: true,
      },
    });

    const videoPath = path.join(project.rootPath, '13_final_export', 'final.mp4');
    const thumbPath = path.join(project.rootPath, '11_thumbnails', 'thumb.png');
    createTinyTestMp4(videoPath, 640, 360);
    await createTinyTestPng(thumbPath);
    const expectedVideoSize = fs.statSync(videoPath).size;

    const uploadedBuffers: Record<string, Buffer> = {};
    let putHadAuthHeader = false;

    vi.spyOn(http, 'request').mockImplementation((...args: unknown[]) => {
      const targetUrl = args[0] as URL;
      const reqOpts = (args[1] ?? {}) as http.RequestOptions;
      const responseCb = (typeof args[1] === 'function' ? args[1] : args[2]) as
        | ((res: http.IncomingMessage) => void)
        | undefined;
      const headers = (reqOpts.headers ?? {}) as Record<string, string | string[] | number | undefined>;
      if (headers.authorization || headers.Authorization) {
        putHadAuthHeader = true;
      }

      const chunks: Buffer[] = [];
      const reqStream = new Writable({
        write(chunk: Buffer | string, _enc, cb) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          cb();
        },
        final(cb) {
          uploadedBuffers[targetUrl.pathname] = Buffer.concat(chunks);
          cb();
          const resStream = new EventEmitter() as http.IncomingMessage;
          resStream.statusCode = 200;
          responseCb?.(resStream);
          process.nextTick(() => {
            resStream.emit('data', Buffer.from('OK'));
            resStream.emit('end');
          });
        },
      });
      return reqStream as unknown as http.ClientRequest;
    });

    const apiKey = 'sk_live_test_mock_9876543210ABCDEF';
    uplika.saveApiKey(apiKey);
    repo.updateSettings({
      publishing: {
        ...repo.getSettings().publishing,
        uplikaWorkspaceId: 'ws_docs_1',
      },
    });

    const recordedRequests: Array<{ url: string; method: string; headers: unknown; body: unknown }> = [];
    let mediaSeq = 0;

    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      const parsedBody = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      recordedRequests.push({ url, method, headers: init?.headers, body: parsedBody });

      if (url.endsWith('/accounts')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'acc_yt_1',
                platform: 'youtube',
                displayName: 'AutoDoc Science',
                handle: '@autodocscience',
                status: 'active',
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.endsWith('/media/presign')) {
        mediaSeq += 1;
        const id = `med_${mediaSeq}`;
        return new Response(
          JSON.stringify({
            id,
            uploadUrl: `http://presigned.uplika.local/upload/${id}`,
            contentType: parsedBody?.contentType || 'video/mp4',
            expiresIn: 900,
            mediaExpiresAt: new Date(Date.now() + 24 * 3600_000).toISOString(),
          }),
          { status: 200 }
        );
      }

      if (url.includes('/media/') && url.endsWith('/complete')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }

      if (url.endsWith('/posts') && method === 'POST') {
        return new Response(
          JSON.stringify({
            id: 'post_yt_99',
            status: 'published',
            permalink: 'https://www.youtube.com/watch?v=ytVid123',
            targets: [
              {
                accountId: 'acc_yt_1',
                platform: 'youtube',
                status: 'published',
                externalId: 'ytVid123',
                url: 'https://www.youtube.com/watch?v=ytVid123',
              },
            ],
          }),
          { status: 202 }
        );
      }

      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const startedJob = await service.startUpload({
      projectId: project.id,
      filePath: videoPath,
      thumbnailPath: thumbPath,
      title: 'Hydrothermal Vents Explained',
      description: 'Deep ocean ecosystems.',
      tags: ['science', 'ocean vents'],
      categoryId: '27',
      destinationAccountId: 'acc_yt_1',
      privacyStatus: 'private',
      scheduledAt: null,
      scheduleMode: 'none',
      containsSyntheticMedia: true,
      defaultLanguage: 'en',
      madeForKids: false,
      publicApproved: false,
    });

    // Wait for async executeJob completion
    let finished = repo.getPublishingJob(startedJob.id)!;
    for (let i = 0; i < 60 && ['uploading', 'publishing', 'processing'].includes(finished.status); i++) {
      await new Promise((r) => setTimeout(r, 40));
      finished = repo.getPublishingJob(startedJob.id)!;
    }

    expect({
      status: finished.status,
      errorCode: finished.errorCode,
      errorMessage: finished.errorMessage,
    }).toEqual({
      status: 'published',
      errorCode: null,
      errorMessage: null,
    });
    expect(finished.youtubeVideoId).toBe('ytVid123');
    expect(finished.youtubeUrl).toBe('https://www.youtube.com/watch?v=ytVid123');
    expect(finished.videoMediaId).toBe('med_1');
    expect(finished.thumbnailMediaId).toBe('med_2');
    expect(putHadAuthHeader).toBe(false);
    expect(uploadedBuffers['/upload/med_1']?.length).toBe(expectedVideoSize);

    const postReq = recordedRequests.find((r) => r.url.endsWith('/posts') && r.method === 'POST');
    expect(postReq).toBeDefined();
    const postHeaders = postReq?.headers as Record<string, string>;
    expect(postHeaders['Authorization']).toBe(`Bearer ${apiKey}`);
    expect(postHeaders['x-uplika-workspace']).toBe('ws_docs_1');
    expect(postHeaders['Idempotency-Key']).toContain('autodoc-');

    const postPayload = postReq?.body as {
      accountIds: string[];
      mediaIds: string[];
      options: { youtube: { title: string; privacyStatus: string; thumbnailMediaId: string; containsSyntheticMedia: boolean } };
    };
    expect(postPayload.accountIds).toEqual(['acc_yt_1']);
    expect(postPayload.mediaIds).toEqual(['med_1']);
    expect(postPayload.options.youtube.title).toBe('Hydrothermal Vents Explained');
    expect(postPayload.options.youtube.privacyStatus).toBe('private');
    expect(postPayload.options.youtube.thumbnailMediaId).toBe('med_2');
    expect(postPayload.options.youtube.containsSyntheticMedia).toBe(true);

    // Duplicate upload guard on already-published job
    await expect(service.retryJob(finished.id)).rejects.toThrow(/already published/i);

    // Synced into project artifact
    const bundle = repo.getProjectBundle(project.id);
    expect(bundle.youtubeUpload?.status).toBe('verified');
    expect(bundle.youtubeUpload?.videoId).toBe('ytVid123');
  });

  it('handles multi-workspace selection, blocks unconfirmed Public upload, prevents duplicate post retries, and recovers after restart', async () => {
    const videoPath = path.join(tmpDir, 'ready.mp4');
    fs.writeFileSync(videoPath, Buffer.alloc(512, 2));

    // Public approval required gate
    await expect(
      service.startUpload({
        projectId: 'proj-1',
        filePath: videoPath,
        thumbnailPath: null,
        title: 'Public Release',
        description: 'Desc',
        tags: [],
        categoryId: '27',
        destinationAccountId: 'acc_1',
        privacyStatus: 'public',
        scheduledAt: null,
        scheduleMode: 'none',
        containsSyntheticMedia: true,
        defaultLanguage: 'en',
        madeForKids: false,
        publicApproved: false,
      })
    ).rejects.toThrow(/explicit confirmation/i);

    // Multi-workspace error surface
    uplika.saveApiKey('sk_test_multiworkspace_1234567890');
    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          error: {
            code: 'workspace_required',
            message: 'Specify x-uplika-workspace',
            workspaces: [
              { id: 'ws_a', name: 'Channel A', slug: 'channel-a' },
              { id: 'ws_b', name: 'Channel B', slug: 'channel-b' },
            ],
          },
        }),
        { status: 400 }
      );
    }) as typeof fetch;

    const wsStatus = await uplika.getStatus();
    expect(wsStatus.status).toBe('workspace_required');
    expect(wsStatus.availableWorkspaces.map((w) => w.id)).toEqual(['ws_a', 'ws_b']);

    // Retry duplicate prevention when uplikaPostId already exists and actually succeeded on server
    const settings = createDefaultSettings(projectsDir, outputDir);
    const proj = repo.createProject({
      name: 'Retry Safe Test',
      config: {
        topic: 'Retry safety',
        additionalContext: '',
        targetDurationMinutes: 3,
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
        imageBatchSize: 5,
        minimumImageTarget: 50,
        automaticModelFallback: true,
        allowPaidFallback: false,
        maxCostPerProjectUsd: 0,
        costPolicy: 'free-tier-first',
        outputQuality: 'Standard',
        trendingMode: false,
        autoApproveCharacters: true,
        autoPrepareYoutube: true,
      },
    });

    const now = new Date().toISOString();
    const interruptedJob = repo.upsertPublishingJob({
      id: 'job-in-flight',
      projectId: proj.id,
      providerId: 'uplika',
      filePath: videoPath,
      thumbnailPath: null,
      title: 'Interrupted Upload',
      description: 'Preserved metadata',
      tags: ['test'],
      categoryId: '27',
      destinationAccountId: 'acc_1',
      destinationChannelName: 'Channel',
      privacyStatus: 'private',
      scheduledAt: null,
      scheduleMode: 'none',
      containsSyntheticMedia: true,
      defaultLanguage: 'en',
      madeForKids: false,
      status: 'uploading',
      stageLabel: 'Uploading...',
      uploadProgress: 65,
      processingProgress: null,
      videoMediaId: 'med_existing',
      videoMediaExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
      thumbnailMediaId: null,
      uplikaPostId: 'post_existing',
      idempotencyKey: 'autodoc-job-in-flight-r0',
      youtubeVideoId: null,
      youtubeUrl: null,
      warnings: [],
      errorCode: null,
      errorMessage: null,
      retryCount: 0,
      retryable: true,
      publicApproved: false,
      createdAt: now,
      updatedAt: now,
      publishedAt: null,
    });

    const recoveredCount = service.recoverInterruptedJobs();
    expect(recoveredCount).toBe(1);
    const afterRestart = repo.getPublishingJob(interruptedJob.id)!;
    expect(afterRestart.status).toBe('processing');
    expect(afterRestart.stageLabel).toContain('Refresh Status');

    let createPostCalls = 0;
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/posts') && init?.method === 'POST') createPostCalls += 1;
      if (url.endsWith('/posts/post_existing')) {
        return new Response(
          JSON.stringify({
            id: 'post_existing',
            status: 'published',
            targets: [{ platform: 'youtube', status: 'published', externalId: 'yt999', url: 'https://youtu.be/yt999' }],
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const synced = await service.retryJob(interruptedJob.id);
    expect(createPostCalls).toBe(0);
    expect(synced.status).toBe('published');
    expect(synced.youtubeVideoId).toBe('yt999');
  });

  it('translates Uplika error codes cleanly and preserves legacy SQLite DBs on upgrade', () => {
    expect(
      translateUplikaError(new UplikaApiError({ status: 401, code: 'invalid_api_key', message: 'Bad key' })).retryable
    ).toBe(false);
    expect(
      translateUplikaError(new UplikaApiError({ status: 429, code: 'rate_limited', message: 'Slow down', retryAfterSeconds: 30 })).userMessage
    ).toContain('30s');
    expect(
      translateUplikaError(new UplikaApiError({ status: 503, code: 'server_restarting', message: 'Restarting' })).retryable
    ).toBe(true);
    expect(translateUplikaError(new Error('network ECONNRESET')).code).toBe('network_error');

    // Legacy DB upgrade check: simulate existing AutoDoc Studio DB before publishing_jobs & settings.publishing existed
    const legacyDbPath = path.join(tmpDir, 'legacy.sqlite');
    const seedCtx = createDatabase(legacyDbPath, projectsDir, outputDir);
    const seedRepo = new StudioRepository(seedCtx, creds);
    const baseSettings = seedRepo.getSettings();
    const legacyProj = seedRepo.createProject({
      name: 'Existing Doc',
      config: {
        topic: 'Ancient Aqueducts',
        additionalContext: '',
        targetDurationMinutes: 5,
        language: 'English',
        targetAudience: 'General',
        documentaryType: 'Explainer',
        narrationVoice: 'Enzo',
        voiceStyle: baseSettings.voice.defaultStylePrompt,
        voicePace: 1,
        visualStyle: 'Modern 2D Cartoon Explainer',
        styleLockPhrase: baseSettings.imageGeneration.styleLockPhrase,
        styleLockVerified: false,
        aspectRatio: '16:9',
        imageBatchSize: 10,
        minimumImageTarget: 200,
        automaticModelFallback: true,
        allowPaidFallback: false,
        maxCostPerProjectUsd: 0,
        costPolicy: 'free-tier-first',
        outputQuality: 'Standard',
        trendingMode: false,
        autoApproveCharacters: true,
        autoPrepareYoutube: true,
      },
    });
    seedCtx.close();

    const raw = new DatabaseSync(legacyDbPath);
    try {
      raw.exec('DROP TABLE IF EXISTS publishing_jobs;');
      const strippedSettings = { ...baseSettings } as Record<string, unknown>;
      delete strippedSettings.publishing;
      raw
        .prepare("UPDATE app_settings SET value_json = ? WHERE key = 'settings'")
        .run(JSON.stringify(strippedSettings));
    } finally {
      raw.close();
    }

    const upgradedCtx = createDatabase(legacyDbPath, projectsDir, outputDir);
    try {
      const upgradedRepo = new StudioRepository(upgradedCtx, creds);
      const settings = upgradedRepo.getSettings();
      expect(settings.publishing.defaultPrivacy).toBe('private');
      expect(settings.publishing.requireConfirmBeforePublic).toBe(true);
      expect(upgradedRepo.listProjects().some((p) => p.id === legacyProj.id)).toBe(true);
      expect(upgradedRepo.listPublishingJobs()).toEqual([]);
      // Direct UplikaClient check for instantiation without throwing
      expect(new UplikaClient('sk_test_12345678901234567890')).toBeTruthy();
    } finally {
      upgradedCtx.close();
    }
  });

  it('removes legacy YouTube OAuth provider and enforces idempotent Daily 10:00 AM Asia/Kolkata scheduling via Uplika', async () => {
    // 1) Legacy YouTube OAuth provider must not exist in seeded providers or settings
    expect(repo.listProviders().some((p) => (p.id as string) === 'youtube')).toBe(false);
    expect('youtube' in (repo.getSettings() as unknown as Record<string, unknown>)).toBe(false);

    uplika.saveApiKey('sk_live_daily_scheduler_1234567890');
    const videoPath = path.join(tmpDir, 'daily_doc.mp4');
    createTinyTestMp4(videoPath);

    const baseSettings = repo.getSettings();
    const project = repo.createProject({
      name: 'Daily Scheduled Doc',
      config: {
        topic: 'How Roman Concrete Heals Itself',
        additionalContext: '',
        targetDurationMinutes: 6,
        language: 'English',
        targetAudience: 'General',
        documentaryType: 'ceo_zoned',
        narrationVoice: 'Enzo',
        voiceStyle: baseSettings.voice.defaultStylePrompt,
        voicePace: 1,
        visualStyle: 'Modern 2D Cartoon Explainer',
        styleLockPhrase: baseSettings.imageGeneration.styleLockPhrase,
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
    repo.saveArtifact(project.id, 'render_result', {
      projectId: project.id,
      outputPath: videoPath,
      fileName: 'daily_doc.mp4',
      sizeBytes: fs.statSync(videoPath).size,
      durationSec: 1,
      width: 640,
      height: 360,
      fps: 24,
      videoCodec: 'h264',
      audioCodec: 'aac',
      preset: 'Standard',
      verified: true,
      renderedAt: new Date().toISOString(),
    });
    repo.saveArtifact(project.id, 'youtube_metadata', {
      title: 'How Roman Concrete Heals Itself',
      alternateTitles: [],
      description: 'An editorial documentary on Roman volcanic mortar.',
      tags: ['roman concrete', 'engineering', 'history'],
      chapters: [],
      categoryId: '27',
      defaultLanguage: 'en',
      madeForKids: false,
      containsSyntheticMedia: true,
      generatedAt: new Date().toISOString(),
    });

    const scheduler = new UplikaDailyScheduler(repo, service, uplika);
    const queued = await scheduler.queueForDailySlot(project.id, {
      preferredDate: '2026-12-01',
    });

    expect(queued.providerId).toBe('uplika');
    expect(queued.scheduledAt).toBe('2026-12-01T04:30:00.000Z'); // 10:00 AM Asia/Kolkata (UTC+05:30)
    expect(queued.idempotencyKey).toBe(`uplika-daily:2026-12-01:${project.id}`);

    // Pending / ready approval flow
    const pendingApproval = service.approveJob(queued.id, false);
    expect(pendingApproval.status).toBe('awaiting_confirmation');
    expect(pendingApproval.publicApproved).toBe(false);
    const readyApproved = service.approveJob(queued.id, true);
    expect(readyApproved.status).toBe('ready');
    expect(readyApproved.publicApproved).toBe(true);

    // Mock http.request signed-URL stream + Uplika API endpoints
    vi.spyOn(http, 'request').mockImplementation((...args: unknown[]) => {
      const responseCb = (typeof args[1] === 'function' ? args[1] : args[2]) as
        | ((res: http.IncomingMessage) => void)
        | undefined;
      const reqStream = new Writable({
        write(_chunk, _enc, cb) {
          cb();
        },
        final(cb) {
          cb();
          const resStream = new EventEmitter() as http.IncomingMessage;
          resStream.statusCode = 200;
          responseCb?.(resStream);
          process.nextTick(() => {
            resStream.emit('data', Buffer.from('OK'));
            resStream.emit('end');
          });
        },
      });
      return reqStream as unknown as http.ClientRequest;
    });

    let postCreateCalls = 0;
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/accounts')) {
        return new Response(
          JSON.stringify({
            data: [
              { id: 'acc_yt_1', platform: 'youtube', handle: 'autodoc', displayName: 'AutoDoc YT', status: 'active', health: 'ok' },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/media/presign')) {
        return new Response(
          JSON.stringify({
            id: 'med_vid_1',
            uploadUrl: 'http://presigned.uplika.local/upload/med_vid_1',
            contentType: 'video/mp4',
            expiresIn: 900,
            mediaExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/media/med_vid_1/complete')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.endsWith('/posts') && init?.method === 'POST') {
        postCreateCalls += 1;
        return new Response(
          JSON.stringify({
            id: 'post_daily_1',
            status: 'published',
            permalink: 'https://youtu.be/ytDaily1',
            targets: [
              {
                accountId: 'acc_yt_1',
                platform: 'youtube',
                status: 'published',
                externalId: 'ytDaily1',
                url: 'https://youtu.be/ytDaily1',
              },
            ],
          }),
          { status: 202 }
        );
      }
      if (url.endsWith('/posts/post_daily_1')) {
        return new Response(
          JSON.stringify({
            id: 'post_daily_1',
            status: 'published',
            targets: [
              {
                accountId: 'acc_yt_1',
                platform: 'youtube',
                status: 'published',
                externalId: 'ytDaily1',
                url: 'https://youtu.be/ytDaily1',
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    repo.updateSettings({
      publishing: {
        ...repo.getSettings().publishing,
        uplikaWorkspaceId: 'ws_daily_1',
      },
    });
    await uplika.testConnection();

    // 2) Before 10:00 AM IST (09:50 IST = 04:20 UTC) -> must NOT dispatch
    const earlyTick = await scheduler.tick(new Date('2026-12-01T04:20:00.000Z'));
    expect(earlyTick.triggeredCount).toBe(0);
    expect(postCreateCalls).toBe(0);

    // 3) At/after 10:00 AM IST (10:02 IST = 04:32 UTC) -> dispatches ONCE via Uplika
    const dueTick = await scheduler.tick(new Date('2026-12-01T04:32:00.000Z'));
    expect(dueTick.triggeredCount).toBe(1);
    expect(postCreateCalls).toBe(1);
    expect(dueTick.status.lastDispatchedDate).toBe('2026-12-01');
    expect(dueTick.status.recentRuns[0]?.statusCode).toBe(200);

    // 4) Subsequent retry tick same day (10:15 IST = 04:45 UTC) -> strictly idempotent (zero duplicate upload)
    const retryTick = await scheduler.tick(new Date('2026-12-01T04:45:00.000Z'));
    expect(retryTick.triggeredCount).toBe(0);
    expect(postCreateCalls).toBe(1);
  });
});
