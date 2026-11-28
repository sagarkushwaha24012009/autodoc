import fs from 'node:fs';
import path from 'node:path';
import { app, dialog, ipcMain, shell } from 'electron';
import { z } from 'zod';
import { PIPELINE_STAGES, type PipelineStageKey } from '@shared/pipeline';
import type {
  AppSettings,
  LocalDownloadProgressEvent,
  OutputQuality,
  PipelineTaskKey,
  ProjectProductionConfig,
  PromptTemplateRecord,
  ScriptDocument,
  TimelineProject,
  YouTubeMetadata,
} from '@shared/types';
import { PIPELINE_TASK_SPECS } from '@shared/defaults';
import type { StudioRepository } from '../db/repositories';
import type { CredentialStore } from '../security/credentials';
import type { FallbackRouter } from '../ai/fallbackRouter';
import type { PipelineOrchestrator } from '../pipeline/orchestrator';
import type { YouTubeService } from '../youtube/youtubeService';
import { verifyBinaries } from '../media/ffmpegRunner';
import { runTrendingTopicSuggestions } from '../pipeline/stageHandlers';
import { assertInsideDir } from '../security/paths';
import type { UplikaProvider } from '../publishing/uplikaProvider';
import type { PublishingService } from '../publishing/publishingService';
import { validateYouTubePublishInput } from '../publishing/types';
import { UPLIKA_CONNECTIONS_URL } from '../publishing/uplikaClient';
import { detectAllLocalRuntimes, getLocalAiStorageDir } from '../localAi/runtimeDetector';
import { localResourceManager } from '../localAi/resourceManager';
import { localModelManager } from '../localAi/modelManager';

const nonEmptyStr = z.string().trim().min(1);
const stageKeyEnum = z.enum(PIPELINE_STAGES.map((s) => s.key) as [PipelineStageKey, ...PipelineStageKey[]]);
const taskKeyEnum = z.enum(
  PIPELINE_TASK_SPECS.map((t) => t.key) as [PipelineTaskKey, ...PipelineTaskKey[]]
);

const projectConfigSchema = z.object({
  topic: z.string().trim().min(2),
  additionalContext: z.string().default(''),
  targetDurationMinutes: z.number().min(1).max(120),
  language: z.string().min(1),
  targetAudience: z.string().default('Curious general viewers'),
  documentaryType: z.string().default('Modern Documentary Explainer'),
  narrationVoice: z.string().default('Enzo'),
  voiceStyle: z.string().min(1),
  voicePace: z.number().min(0.6).max(1.5).default(1.0),
  visualStyle: z.string().min(1),
  styleLockPhrase: z.string().min(1),
  styleLockVerified: z.boolean().default(false),
  aspectRatio: z.enum(['16:9', '9:16', '1:1', '4:3']),
  imageBatchSize: z.number().int().min(1).max(30).default(10),
  minimumImageTarget: z.number().int().min(1).max(1000).default(200),
  automaticModelFallback: z.boolean().default(true),
  allowPaidFallback: z.boolean().default(false),
  maxCostPerProjectUsd: z.number().min(0).default(0),
  costPolicy: z.enum(['free-tier-first', 'allow-paid']).default('free-tier-first'),
  outputQuality: z.enum(['Draft', 'Standard', 'High Quality']).default('Standard'),
  trendingMode: z.boolean().default(true),
  customScriptPromptId: z.string().optional(),
  autoApproveCharacters: z.boolean().default(true),
  autoPrepareYoutube: z.boolean().default(true),
});

export function registerIpcHandlers(deps: {
  repo: StudioRepository;
  creds: CredentialStore;
  router: FallbackRouter;
  orchestrator: PipelineOrchestrator;
  youtube: YouTubeService;
  uplika: UplikaProvider;
  publishing: PublishingService;
  onDownloadProgress?: (ev: LocalDownloadProgressEvent) => void;
}): void {
  const { repo, creds, router, orchestrator, youtube, uplika, publishing, onDownloadProgress } = deps;

  const assertPathAllowed = (targetPath: string): string => {
    const settings = repo.getSettings();
    const projects = repo.listProjects();
    const allowedRoots = [
      settings.general.projectsBaseDir,
      settings.export.outputDir,
      ...projects.map((p) => p.rootPath),
    ].filter(Boolean);
    const resolved = path.resolve(targetPath);
    const ok = allowedRoots.some((root) => {
      try {
        assertInsideDir(root, resolved);
        return true;
      } catch {
        return false;
      }
    });
    if (!ok) throw new Error('Blocked access outside AutoDoc Studio workspace boundaries.');
    return resolved;
  };

  ipcMain.handle('app:getInfo', async () => {
    const s = repo.getSettings();
    const bins = await verifyBinaries(s.export.ffmpegPath, s.export.ffprobePath);
    return {
      version: app.getVersion(),
      platform: process.platform,
      userDataPath: app.getPath('userData'),
      ffmpegReady: bins.ffmpegReady,
      ffprobeReady: bins.ffprobeReady,
    };
  });

  ipcMain.handle('app:openFolder', async (_e, rawPath: unknown) => {
    const targetPath = nonEmptyStr.parse(rawPath);
    const settings = repo.getSettings();
    const projects = repo.listProjects();
    const allowedRoots = [
      settings.general.projectsBaseDir,
      settings.export.outputDir,
      ...projects.map((p) => p.rootPath),
    ];
    const resolved = path.resolve(targetPath);
    const isAllowed = allowedRoots.some((root) => {
      try {
        assertInsideDir(root, resolved);
        return true;
      } catch {
        return false;
      }
    });
    if (!isAllowed) {
      throw new Error('Blocked opening folder outside AutoDoc Studio workspace boundaries.');
    }
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      shell.showItemInFolder(resolved);
    } else {
      await shell.openPath(resolved);
    }
  });

  ipcMain.handle('app:selectDirectory', async (_e, title: unknown) => {
    const res = await dialog.showOpenDialog({
      title: typeof title === 'string' ? title : 'Select Directory',
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled ? null : res.filePaths[0] ?? null;
  });

  ipcMain.handle('app:selectFile', async (_e, filters: unknown) => {
    const parsed = z.array(z.object({ name: z.string(), extensions: z.array(z.string()) })).parse(filters);
    const res = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: parsed,
    });
    return res.canceled ? null : res.filePaths[0] ?? null;
  });

  ipcMain.handle('app:getDashboard', () => repo.getDashboardSummary());
  ipcMain.handle('app:getNotifications', () => repo.listNotifications());
  ipcMain.handle('app:markNotificationRead', (_e, id: unknown) => repo.markNotificationRead(nonEmptyStr.parse(id)));

  // Projects
  ipcMain.handle('projects:list', () => repo.listProjects());
  ipcMain.handle('projects:getBundle', (_e, projectId: unknown) => repo.getProjectBundle(nonEmptyStr.parse(projectId)));
  ipcMain.handle('projects:create', async (_e, raw: unknown) => {
    const input = z
      .object({
        name: z.string().optional(),
        config: projectConfigSchema,
        startImmediately: z.boolean().optional(),
      })
      .parse(raw);

    const created = repo.createProject({
      name: input.name,
      config: input.config as ProjectProductionConfig,
      status: input.startImmediately ? 'queued' : 'draft',
    });

    if (input.startImmediately) {
      await orchestrator.start(created.id);
    }
    return repo.getProject(created.id);
  });

  ipcMain.handle('projects:updateConfig', (_e, projectId: unknown, patch: unknown) => {
    const pid = nonEmptyStr.parse(projectId);
    const existing = repo.getProject(pid);
    const partial = projectConfigSchema.partial().parse(patch);
    return repo.updateProject(pid, { config: { ...existing.config, ...partial } });
  });

  ipcMain.handle('projects:rename', (_e, projectId: unknown, name: unknown) =>
    repo.updateProject(nonEmptyStr.parse(projectId), { name: nonEmptyStr.parse(name) })
  );
  ipcMain.handle('projects:duplicate', (_e, projectId: unknown) =>
    repo.duplicateProject(nonEmptyStr.parse(projectId))
  );
  ipcMain.handle('projects:archive', (_e, projectId: unknown, archived: unknown) => {
    const pid = nonEmptyStr.parse(projectId);
    const isArch = z.boolean().parse(archived);
    return repo.updateProject(pid, {
      status: isArch ? 'archived' : 'draft',
      archivedAt: isArch ? new Date().toISOString() : null,
    });
  });
  ipcMain.handle('projects:delete', (_e, projectId: unknown) => repo.deleteProject(nonEmptyStr.parse(projectId)));

  ipcMain.handle('projects:saveScript', (_e, projectId: unknown, script: unknown) => {
    const pid = nonEmptyStr.parse(projectId);
    const doc = script as ScriptDocument;
    repo.saveArtifact(pid, 'script', doc);
    const proj = repo.getProject(pid);
    fs.writeFileSync(path.join(proj.rootPath, 'script', 'script.json'), JSON.stringify(doc, null, 2), 'utf8');
    fs.writeFileSync(path.join(proj.rootPath, 'script', 'narration.txt'), doc.fullNarration, 'utf8');
    return doc;
  });

  ipcMain.handle('projects:saveTimeline', (_e, projectId: unknown, timeline: unknown) => {
    const pid = nonEmptyStr.parse(projectId);
    const tl = timeline as TimelineProject;
    tl.updatedAt = new Date().toISOString();
    repo.saveArtifact(pid, 'timeline', tl);
    const proj = repo.getProject(pid);
    fs.writeFileSync(path.join(proj.rootPath, 'timeline', 'timeline.json'), JSON.stringify(tl, null, 2), 'utf8');
    return tl;
  });

  ipcMain.handle('projects:saveYoutubeMetadata', (_e, projectId: unknown, metadata: unknown) => {
    const pid = nonEmptyStr.parse(projectId);
    const meta = metadata as YouTubeMetadata;
    repo.saveArtifact(pid, 'youtube_metadata', meta);
    return meta;
  });

  ipcMain.handle('projects:selectThumbnail', (_e, projectId: unknown, thumbId: unknown) => {
    const pid = nonEmptyStr.parse(projectId);
    const tid = nonEmptyStr.parse(thumbId);
    const thumbs = repo.getArtifact<Array<{ id: string; selected: boolean }>>(pid, 'thumbnails') ?? [];
    const updated = thumbs.map((t) => ({ ...t, selected: t.id === tid }));
    repo.saveArtifact(pid, 'thumbnails', updated);
    return updated;
  });

  // Pipeline controls
  ipcMain.handle('pipeline:start', (_e, projectId: unknown, fromStage?: unknown) =>
    orchestrator.start(nonEmptyStr.parse(projectId), fromStage ? stageKeyEnum.parse(fromStage) : undefined)
  );
  ipcMain.handle('pipeline:pause', (_e, projectId: unknown) => orchestrator.pause(nonEmptyStr.parse(projectId)));
  ipcMain.handle('pipeline:resume', (_e, projectId: unknown) => orchestrator.resume(nonEmptyStr.parse(projectId)));
  ipcMain.handle('pipeline:cancel', (_e, projectId: unknown) => orchestrator.cancel(nonEmptyStr.parse(projectId)));
  ipcMain.handle('pipeline:retryStage', (_e, projectId: unknown, stageKey: unknown) =>
    orchestrator.retryStage(nonEmptyStr.parse(projectId), stageKeyEnum.parse(stageKey))
  );
  ipcMain.handle('pipeline:skipStage', (_e, projectId: unknown, stageKey: unknown) =>
    orchestrator.skipStage(nonEmptyStr.parse(projectId), stageKeyEnum.parse(stageKey))
  );
  ipcMain.handle('pipeline:approveCharacters', (_e, projectId: unknown) =>
    orchestrator.approveCharacters(nonEmptyStr.parse(projectId))
  );
  ipcMain.handle('pipeline:regenerateAsset', (_e, projectId: unknown, assetId: unknown) =>
    orchestrator.regenerateAsset(nonEmptyStr.parse(projectId), nonEmptyStr.parse(assetId))
  );
  ipcMain.handle('pipeline:replaceAsset', (_e, projectId: unknown, assetId: unknown, sourcePath: unknown) =>
    orchestrator.replaceAsset(nonEmptyStr.parse(projectId), nonEmptyStr.parse(assetId), nonEmptyStr.parse(sourcePath))
  );
  ipcMain.handle('pipeline:suggestTrendingTopics', (_e, niche: unknown, language: unknown) =>
    runTrendingTopicSuggestions(router, repo, z.string().parse(niche), z.string().default('English').parse(language))
  );
  ipcMain.handle('pipeline:renderVideo', (_e, projectId: unknown, preset: unknown, previewOnly?: unknown) =>
    orchestrator.renderVideo(
      nonEmptyStr.parse(projectId),
      z.enum(['Draft', 'Standard', 'High Quality']).parse(preset) as OutputQuality,
      Boolean(previewOnly)
    )
  );
  ipcMain.handle('pipeline:cancelRender', (_e, projectId: unknown) =>
    orchestrator.cancelRender(nonEmptyStr.parse(projectId))
  );

  ipcMain.handle('pipeline:probeVoices', async () => {
    const key = creds.getSecret('provider:gemini:apiKey') ?? '';
    return router.getGeminiProvider().probeVoices(key);
  });

  ipcMain.handle('pipeline:previewVoice', async (_e, voice: unknown, stylePrompt: unknown, sampleText: unknown) => {
    const key = creds.getSecret('provider:gemini:apiKey') ?? '';
    if (!key) throw new Error('Configure your Gemini API key in AI Models to preview voice narration.');
    const settings = repo.getSettings();
    const res = await router.getGeminiProvider().generateSpeech(key, settings.aiProviders.primaryTtsModel, {
      voiceName: nonEmptyStr.parse(voice),
      styleInstructions: nonEmptyStr.parse(stylePrompt),
      text: nonEmptyStr.parse(sampleText),
      language: 'en-US',
    });
    const previewDir = path.join(app.getPath('userData'), 'voice_previews');
    fs.mkdirSync(previewDir, { recursive: true });
    const outPath = path.join(previewDir, `preview_${Date.now()}.wav`);
    fs.writeFileSync(outPath, res.audioBytes);
    return { filePath: outPath, voiceUsed: res.voiceUsed };
  });

  // YouTube
  ipcMain.handle('youtube:saveOAuthClient', (_e, clientId: unknown, clientSecret: unknown) =>
    youtube.saveOAuthClient(nonEmptyStr.parse(clientId), nonEmptyStr.parse(clientSecret))
  );
  ipcMain.handle('youtube:connect', () => youtube.connectViaLoopback());
  ipcMain.handle('youtube:disconnect', () => youtube.disconnect());
  ipcMain.handle('youtube:getConnectionStatus', () => youtube.getConnectionStatus());
  ipcMain.handle('youtube:approvePublicUpload', (_e, projectId: unknown, approved: unknown) => {
    const pid = nonEmptyStr.parse(projectId);
    const isApp = z.boolean().parse(approved);
    const cur = repo.getArtifact(pid, 'youtube_upload') as Record<string, unknown> | null;
    const updated = {
      status: 'prepared',
      videoId: null,
      videoUrl: null,
      privacyStatus: 'private',
      thumbnailUploaded: false,
      processingStatus: null,
      uploadedAt: null,
      verifiedAt: null,
      errorMessage: null,
      ...(cur ?? {}),
      approvedForPublic: isApp,
      approvedAt: isApp ? new Date().toISOString() : null,
    };
    repo.saveArtifact(pid, 'youtube_upload', updated);
    return updated;
  });
  ipcMain.handle('youtube:upload', (_e, projectId: unknown, privacyOverride?: unknown) =>
    orchestrator.performYouTubeUpload(
      nonEmptyStr.parse(projectId),
      privacyOverride ? z.enum(['private', 'unlisted', 'public']).parse(privacyOverride) : undefined
    )
  );

  // Uplika Publishing
  ipcMain.handle('publishing:getUplikaStatus', () => uplika.getStatus());
  ipcMain.handle('publishing:saveUplikaKey', async (_e, apiKey: unknown) => {
    uplika.saveApiKey(nonEmptyStr.parse(apiKey));
    return uplika.getStatus();
  });
  ipcMain.handle('publishing:removeUplikaKey', async () => {
    uplika.removeApiKey();
    return uplika.getStatus();
  });
  ipcMain.handle('publishing:setUplikaEnabled', async (_e, enabled: unknown) => {
    const s = repo.getSettings();
    repo.updateSettings({ publishing: { ...s.publishing, uplikaEnabled: z.boolean().parse(enabled) } });
    return uplika.getStatus();
  });
  ipcMain.handle('publishing:setUplikaWorkspace', async (_e, workspaceId: unknown) => {
    const s = repo.getSettings();
    repo.updateSettings({
      publishing: { ...s.publishing, uplikaWorkspaceId: z.string().trim().parse(workspaceId) },
    });
    return uplika.getStatus();
  });
  ipcMain.handle('publishing:testUplikaConnection', () => uplika.testConnection());
  ipcMain.handle('publishing:createYouTubeConnectLink', async () => {
    const res = await uplika.createYouTubeConnectLink();
    if (res.url.startsWith('https://uplika.com/')) {
      await shell.openExternal(res.url);
    }
    return res;
  });
  ipcMain.handle('publishing:openUplikaConnectionsDashboard', async () => {
    await shell.openExternal(UPLIKA_CONNECTIONS_URL);
  });
  ipcMain.handle('publishing:disconnectUplikaAccount', async (_e, accountId: unknown) => {
    await uplika.disconnectAccount(nonEmptyStr.parse(accountId));
    return uplika.getStatus();
  });
  ipcMain.handle('publishing:refreshUplikaAccount', async (_e, accountId: unknown) => {
    await uplika.refreshAccount(nonEmptyStr.parse(accountId));
    return uplika.getStatus();
  });
  ipcMain.handle('publishing:getUplikaQuota', () => uplika.getQuotaInfo());
  ipcMain.handle('publishing:listJobs', (_e, projectId?: unknown) =>
    publishing.listJobs(typeof projectId === 'string' && projectId ? projectId : undefined)
  );
  ipcMain.handle('publishing:prepareJob', (_e, projectId: unknown) =>
    publishing.prepareJob(nonEmptyStr.parse(projectId))
  );
  ipcMain.handle('publishing:validateMetadata', (_e, raw: unknown) => {
    const parsed = z
      .object({
        title: z.string(),
        description: z.string(),
        tags: z.array(z.string()),
        privacyStatus: z.enum(['private', 'unlisted', 'public']),
        scheduledAt: z.string().nullable(),
        scheduleMode: z.enum(['none', 'youtube_publish_at', 'uplika_scheduled_at']),
        filePath: z.string(),
        thumbnailPath: z.string().nullable(),
        isVerticalOrSquareShort: z.boolean().optional(),
      })
      .parse(raw);
    return validateYouTubePublishInput(parsed);
  });
  ipcMain.handle('publishing:startUpload', (_e, raw: unknown) => {
    const parsed = z
      .object({
        projectId: nonEmptyStr,
        filePath: nonEmptyStr,
        thumbnailPath: z.string().nullable(),
        title: nonEmptyStr,
        description: z.string(),
        tags: z.array(z.string()),
        categoryId: z.string().default('27'),
        destinationAccountId: nonEmptyStr,
        privacyStatus: z.enum(['private', 'unlisted', 'public']),
        scheduledAt: z.string().nullable(),
        scheduleMode: z.enum(['none', 'youtube_publish_at', 'uplika_scheduled_at']),
        containsSyntheticMedia: z.boolean().default(true),
        defaultLanguage: z.string().default('en'),
        madeForKids: z.boolean().default(false),
        publicApproved: z.boolean().default(false),
      })
      .parse(raw);

    const safeFile = assertPathAllowed(parsed.filePath);
    const safeThumb = parsed.thumbnailPath ? assertPathAllowed(parsed.thumbnailPath) : null;
    return publishing.startUpload({
      ...parsed,
      filePath: safeFile,
      thumbnailPath: safeThumb,
    });
  });
  ipcMain.handle('publishing:retryJob', (_e, jobId: unknown) => publishing.retryJob(nonEmptyStr.parse(jobId)));
  ipcMain.handle('publishing:cancelJob', (_e, jobId: unknown) => publishing.cancelJob(nonEmptyStr.parse(jobId)));
  ipcMain.handle('publishing:refreshJobStatus', (_e, jobId: unknown) =>
    publishing.refreshJobStatus(nonEmptyStr.parse(jobId))
  );

  // Models & Providers (Smart Free AI Router)
  ipcMain.handle('models:listProviders', () => repo.listProviders());
  ipcMain.handle('models:listModels', () => repo.listModels());
  ipcMain.handle('models:saveApiKey', (_e, providerId: unknown, apiKey: unknown) => {
    const pid = nonEmptyStr.parse(providerId);
    const key = nonEmptyStr.parse(apiKey);
    creds.setSecret(`provider:${pid}:apiKey`, key);
    router.clearCooldowns(pid);
    return repo.updateProvider(pid, { status: 'unknown', lastError: undefined });
  });
  ipcMain.handle('models:clearApiKey', (_e, providerId: unknown) => {
    const pid = nonEmptyStr.parse(providerId);
    creds.deleteSecret(`provider:${pid}:apiKey`);
    router.clearCooldowns(pid);
    return repo.updateProvider(pid, { status: 'unknown', lastError: undefined });
  });
  ipcMain.handle('models:updateProvider', (_e, providerId: unknown, patch: unknown) => {
    const pid = nonEmptyStr.parse(providerId);
    router.clearCooldowns(pid);
    return repo.updateProvider(pid, patch as Record<string, unknown>);
  });
  ipcMain.handle('models:updateModel', (_e, modelId: unknown, capability: unknown, patch: unknown) =>
    repo.updateModel(nonEmptyStr.parse(modelId), nonEmptyStr.parse(capability), patch as Record<string, unknown>)
  );
  ipcMain.handle('models:testProvider', async (_e, providerId: unknown) => {
    const pid = nonEmptyStr.parse(providerId);
    const prov = repo.listProviders().find((p) => p.id === pid);
    if (!prov) throw new Error(`Provider not found: ${pid}`);
    if (pid === 'youtube') {
      const ok = youtube.getConnectionStatus().connected;
      const res = {
        ok,
        message: ok ? 'YouTube connected.' : 'Not authorized yet.',
        availableModels: [] as string[],
      };
      repo.updateProvider(pid, {
        status: res.ok ? 'connected' : 'error',
        lastTestedAt: new Date().toISOString(),
        lastError: res.ok ? undefined : res.message,
      });
      return res;
    }
    return router.testProvider(pid);
  });
  ipcMain.handle('models:discoverFreeModels', (_e, providerId?: unknown) =>
    router.discoverFreeModels(typeof providerId === 'string' && providerId ? providerId : undefined)
  );
  ipcMain.handle('models:getRouterStatus', () => router.getRouterStatus());
  ipcMain.handle('models:clearCooldowns', (_e, providerId?: unknown) =>
    router.clearCooldowns(typeof providerId === 'string' && providerId ? providerId : undefined)
  );
  ipcMain.handle('models:runSmartTask', async (_e, raw: unknown) => {
    const parsed = z
      .object({
        prompt: nonEmptyStr,
        systemInstruction: z.string().optional(),
        taskOverride: z
          .enum([
            'coding',
            'deep_reasoning',
            'multimodal_vision',
            'long_context',
            'structured_json',
            'research',
            'creative_writing',
            'fast_summary',
            'general_chat',
          ])
          .optional(),
        jsonSchema: z.record(z.string(), z.unknown()).optional(),
      })
      .parse(raw);

    const settings = repo.getSettings();
    const out = await router.runTextWithMeta(
      {
        projectId: null,
        taskName: `Smart Router Bench (${parsed.taskOverride ?? 'auto'})`,
        capability: parsed.taskOverride === 'research' ? 'research' : 'text',
        taskOverride: parsed.taskOverride,
        allowPaidFallback: settings.aiProviders.allowPaidFallback && !settings.smartRouter.freeOnlyStrict,
        maxCostPerProjectUsd: settings.aiProviders.maxCostPerProjectUsd,
        currentProjectCostUsd: 0,
        automaticFallback: true,
      },
      {
        prompt: parsed.prompt,
        systemInstruction: parsed.systemInstruction,
        jsonSchema: parsed.jsonSchema,
      }
    );

    return {
      text: out.text,
      decision: out.decision,
      inputTokens: out.inputTokens,
      outputTokens: out.outputTokens,
    };
  });
  ipcMain.handle('models:listFallbackLogs', () => repo.listFallbackEvents());
  ipcMain.handle('models:listUsageMetrics', () => repo.listUsageMetrics());

  // Local Open-Source AI Runtimes, Catalog & Per-Task Overrides
  ipcMain.handle('localAi:detectRuntimes', () => detectAllLocalRuntimes(repo.getSettings()));
  ipcMain.handle('localAi:getSystemResources', () =>
    localResourceManager.getSystemResources(getLocalAiStorageDir(repo.getSettings()))
  );
  ipcMain.handle('localAi:listCatalog', () => localModelManager.listCatalogWithStatus(repo.getSettings()));
  ipcMain.handle('localAi:installRuntimeHelper', async (_e, rawRuntimeId: unknown) => {
    const runtimeId = z.enum(['ollama', 'llamacpp', 'whisper', 'piper', 'sd']).parse(rawRuntimeId);
    const out = await localModelManager.installRuntimeHelper(runtimeId, repo.getSettings(), (ev) =>
      onDownloadProgress?.(ev)
    );
    return out;
  });
  ipcMain.handle('localAi:downloadModel', async (_e, rawCatalogId: unknown) => {
    const catalogId = nonEmptyStr.parse(rawCatalogId);
    const item = await localModelManager.downloadModel(catalogId, repo.getSettings(), (ev) =>
      onDownloadProgress?.(ev)
    );
    if (item.providerId === 'ollama') {
      await router.testProvider('ollama').catch(() => undefined);
    }
    return item;
  });
  ipcMain.handle('localAi:cancelDownload', (_e, rawCatalogId: unknown) =>
    localModelManager.cancelDownload(nonEmptyStr.parse(rawCatalogId))
  );
  ipcMain.handle('localAi:deleteModel', async (_e, rawCatalogId: unknown) =>
    localModelManager.deleteModel(nonEmptyStr.parse(rawCatalogId), repo.getSettings())
  );
  ipcMain.handle('localAi:setTaskOverride', (_e, rawTaskKey: unknown, rawModelKey: unknown) => {
    const taskKey = taskKeyEnum.parse(rawTaskKey);
    const modelKey =
      rawModelKey === null || rawModelKey === undefined || rawModelKey === ''
        ? null
        : z.string().trim().parse(rawModelKey);
    const current = repo.getSettings();
    const nextOverrides = { ...(current.aiProviders.taskModelOverrides ?? {}) };
    if (!modelKey) {
      delete nextOverrides[taskKey];
    } else {
      nextOverrides[taskKey] = modelKey;
    }
    return repo.updateSettings({
      aiProviders: {
        ...current.aiProviders,
        taskModelOverrides: nextOverrides,
      },
    });
  });

  // Prompt Library
  ipcMain.handle('prompts:list', () => repo.listPrompts());
  ipcMain.handle('prompts:getVersions', (_e, id: unknown) => repo.getPromptVersions(nonEmptyStr.parse(id)));
  ipcMain.handle('prompts:update', (_e, id: unknown, content: unknown, note?: unknown) =>
    repo.updatePrompt(nonEmptyStr.parse(id), z.string().min(1).parse(content), typeof note === 'string' ? note : undefined)
  );
  ipcMain.handle('prompts:createCustom', (_e, input: unknown) => {
    const parsed = z.object({ name: nonEmptyStr, description: z.string(), content: nonEmptyStr }).parse(input);
    return repo.createCustomPrompt(parsed);
  });
  ipcMain.handle('prompts:resetDefault', (_e, id: unknown) => repo.resetPromptToDefault(nonEmptyStr.parse(id)));
  ipcMain.handle('prompts:exportAll', () => JSON.stringify(repo.listPrompts(), null, 2));
  ipcMain.handle('prompts:importAll', (_e, jsonText: unknown) => {
    const arr = JSON.parse(nonEmptyStr.parse(jsonText)) as PromptTemplateRecord[];
    if (!Array.isArray(arr)) throw new Error('Invalid prompts JSON format.');
    for (const item of arr) {
      if (!item.name || !item.content) continue;
      const existing = repo.listPrompts().find((p) => p.id === item.id);
      if (existing) repo.updatePrompt(existing.id, item.content, 'Imported from JSON');
      else repo.createCustomPrompt({ name: item.name, description: item.description || '', content: item.content });
    }
    return repo.listPrompts();
  });

  // Settings
  ipcMain.handle('settings:get', () => repo.getSettings());
  ipcMain.handle('settings:update', (_e, patch: unknown) => repo.updateSettings(patch as Partial<AppSettings>));
}
