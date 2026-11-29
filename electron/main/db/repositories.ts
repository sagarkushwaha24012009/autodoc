import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type { DbContext } from './client';
import * as schema from './schema';
import { PIPELINE_STAGES, type PipelineStageKey } from '@shared/pipeline';
import { createDefaultSettings } from '@shared/defaults';
import type {
  AppSettings,
  AssetRecord,
  CharacterReference,
  DailyScheduleLogEntry,
  DashboardSummary,
  FallbackEventRecord,
  ImageBatchRecord,
  LogEntryRecord,
  ModelCapability,
  ModelDefinition,
  ModelStrengthTag,
  NotificationItem,
  ProjectProductionConfig,
  ProjectRecord,
  PromptTemplateRecord,
  PromptVersionRecord,
  ProviderConfig,
  PublishingJobRecord,
  QualityReport,
  RenderResult,
  ResearchReport,
  RoutingMode,
  ScriptDocument,
  SmartRouteDecision,
  SmartTaskCategory,
  StageStateRecord,
  StoryboardScene,
  ThumbnailOption,
  TimelineProject,
  TranscriptData,
  UsageMetricRecord,
  VoiceoverManifest,
  YouTubeMetadata,
  YouTubeUploadRecord,
} from '@shared/types';
import type { ProjectBundle } from '@shared/ipc';
import {
  assertInsideDir,
  computeDirectoryBytes,
  ensureProjectFolders,
  safeSlug,
} from '../security/paths';
import { redactSecrets } from '../security/redact';
import type { CredentialStore } from '../security/credentials';
import { maskSecret } from '../security/redact';

export class StudioRepository {
  private readonly ctx: DbContext;
  private readonly creds: CredentialStore;
  private onLogPush?: (entry: LogEntryRecord) => void;
  private onNotificationPush?: (item: NotificationItem) => void;

  constructor(ctx: DbContext, creds: CredentialStore) {
    this.ctx = ctx;
    this.creds = creds;
  }

  public setEventHooks(hooks: {
    onLog?: (entry: LogEntryRecord) => void;
    onNotification?: (item: NotificationItem) => void;
  }): void {
    this.onLogPush = hooks.onLog;
    this.onNotificationPush = hooks.onNotification;
  }

  public getSettings(): AppSettings {
    const row = this.ctx.db
      .select()
      .from(schema.appSettingsTable)
      .where(eq(schema.appSettingsTable.key, 'settings'))
      .get();
    if (!row) {
      throw new Error('App settings missing from database.');
    }
    const parsed = JSON.parse(row.valueJson) as Partial<AppSettings> & {
      youtube?: { defaultPrivacy?: 'private' | 'unlisted' | 'public' };
    };
    const defaults = createDefaultSettings(
      parsed.general?.projectsBaseDir ?? '',
      parsed.export?.outputDir ?? ''
    );
    const mergedPrivacy = parsed.publishing?.defaultPrivacy ?? parsed.youtube?.defaultPrivacy ?? defaults.publishing.defaultPrivacy;
    return {
      ...defaults,
      ...parsed,
      general: { ...defaults.general, ...(parsed.general ?? {}) },
      aiProviders: {
        ...defaults.aiProviders,
        ...(parsed.aiProviders ?? {}),
        taskModelOverrides: {
          ...(defaults.aiProviders.taskModelOverrides ?? {}),
          ...(parsed.aiProviders?.taskModelOverrides ?? {}),
        },
      },
      smartRouter: { ...defaults.smartRouter, ...(parsed.smartRouter ?? {}) },
      localAi: {
        ...defaults.localAi,
        ...(parsed.localAi ?? {}),
      },
      voice: { ...defaults.voice, ...(parsed.voice ?? {}) },
      imageGeneration: { ...defaults.imageGeneration, ...(parsed.imageGeneration ?? {}) },
      videoEditing: { ...defaults.videoEditing, ...(parsed.videoEditing ?? {}) },
      captions: { ...defaults.captions, ...(parsed.captions ?? {}) },
      audio: { ...defaults.audio, ...(parsed.audio ?? {}) },
      export: { ...defaults.export, ...(parsed.export ?? {}) },
      publishing: {
        ...defaults.publishing,
        ...(parsed.publishing ?? {}),
        defaultProvider: 'uplika',
        defaultPrivacy: mergedPrivacy,
      },
      automation: { ...defaults.automation, ...(parsed.automation ?? {}) },
      notifications: { ...defaults.notifications, ...(parsed.notifications ?? {}) },
      appearance: { ...defaults.appearance, ...(parsed.appearance ?? {}) },
    };
  }

  public updateSettings(patch: Partial<AppSettings>): AppSettings {
    const current = this.getSettings();
    const merged: AppSettings = {
      ...current,
      ...patch,
      general: { ...current.general, ...(patch.general ?? {}) },
      aiProviders: {
        ...current.aiProviders,
        ...(patch.aiProviders ?? {}),
        taskModelOverrides:
          patch.aiProviders?.taskModelOverrides !== undefined
            ? { ...patch.aiProviders.taskModelOverrides }
            : { ...current.aiProviders.taskModelOverrides },
      },
      smartRouter: { ...current.smartRouter, ...(patch.smartRouter ?? {}) },
      localAi: { ...current.localAi, ...(patch.localAi ?? {}) },
      voice: { ...current.voice, ...(patch.voice ?? {}) },
      imageGeneration: { ...current.imageGeneration, ...(patch.imageGeneration ?? {}) },
      videoEditing: { ...current.videoEditing, ...(patch.videoEditing ?? {}) },
      captions: { ...current.captions, ...(patch.captions ?? {}) },
      audio: { ...current.audio, ...(patch.audio ?? {}) },
      export: { ...current.export, ...(patch.export ?? {}) },
      publishing: {
        ...current.publishing,
        ...(patch.publishing ?? {}),
        defaultProvider: 'uplika',
      },
      automation: { ...current.automation, ...(patch.automation ?? {}) },
      notifications: { ...current.notifications, ...(patch.notifications ?? {}) },
      appearance: { ...current.appearance, ...(patch.appearance ?? {}) },
    };
    this.ctx.db
      .update(schema.appSettingsTable)
      .set({ valueJson: JSON.stringify(merged), updatedAt: new Date().toISOString() })
      .where(eq(schema.appSettingsTable.key, 'settings'))
      .run();
    return merged;
  }

  public listProjects(): ProjectRecord[] {
    const rows = this.ctx.db
      .select()
      .from(schema.projects)
      .orderBy(desc(schema.projects.updatedAt))
      .all();
    return rows.map((r) => this.mapProject(r));
  }

  public getProject(projectId: string): ProjectRecord {
    const row = this.ctx.db
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.id, projectId))
      .get();
    if (!row) {
      throw new Error(`Project not found: ${projectId}`);
    }
    return this.mapProject(row);
  }

  public createProject(input: {
    name?: string;
    config: ProjectProductionConfig;
    status?: ProjectRecord['status'];
  }): ProjectRecord {
    const settings = this.getSettings();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const displayName =
      (input.name ?? '').trim() ||
      input.config.topic.trim().slice(0, 64) ||
      `Documentary ${now.slice(0, 10)}`;
    const slugBase = safeSlug(displayName);
    const slug = `${slugBase}-${id.slice(0, 6)}`;
    const rootPath = path.join(settings.general.projectsBaseDir, slug);
    assertInsideDir(settings.general.projectsBaseDir, rootPath);
    ensureProjectFolders(rootPath);

    const record: ProjectRecord = {
      id,
      name: displayName,
      slug,
      rootPath,
      topic: input.config.topic.trim(),
      status: input.status ?? 'draft',
      currentStage: 'topic_research',
      overallProgress: 0,
      config: input.config,
      activeModel: null,
      activeProvider: null,
      estimatedCostUsd: 0,
      actualCostUsd: 0,
      storageBytes: 0,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
    };

    this.ctx.db
      .insert(schema.projects)
      .values({
        id: record.id,
        name: record.name,
        slug: record.slug,
        rootPath: record.rootPath,
        topic: record.topic,
        status: record.status,
        currentStage: record.currentStage,
        overallProgress: record.overallProgress,
        configJson: JSON.stringify(record.config),
        activeModel: null,
        activeProvider: null,
        estimatedCostUsd: 0,
        actualCostUsd: 0,
        storageBytes: 0,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      })
      .run();

    this.ctx.db
      .insert(schema.projectStages)
      .values(
        PIPELINE_STAGES.map((st) => ({
          id: `${id}:${st.key}`,
          projectId: id,
          stageIndex: st.index,
          stageKey: st.key,
          stageName: st.name,
          status: 'pending',
          progress: 0,
          attempts: 0,
        }))
      )
      .run();

    this.writeProjectBackupManifest(record);
    this.addLog({
      projectId: id,
      level: 'info',
      category: 'project',
      message: `Created documentary project "${displayName}"`,
    });

    return record;
  }

  public updateProject(
    projectId: string,
    patch: Partial<{
      name: string;
      status: ProjectRecord['status'];
      currentStage: PipelineStageKey;
      overallProgress: number;
      config: ProjectProductionConfig;
      activeModel: string | null;
      activeProvider: string | null;
      estimatedCostUsd: number;
      actualCostUsd: number;
      storageBytes: number;
      archivedAt: string | null;
    }>
  ): ProjectRecord {
    const existing = this.getProject(projectId);
    const now = new Date().toISOString();
    const updated: ProjectRecord = {
      ...existing,
      ...patch,
      topic: patch.config ? patch.config.topic : existing.topic,
      updatedAt: now,
    };

    this.ctx.db
      .update(schema.projects)
      .set({
        name: updated.name,
        topic: updated.topic,
        status: updated.status,
        currentStage: updated.currentStage,
        overallProgress: updated.overallProgress,
        configJson: JSON.stringify(updated.config),
        activeModel: updated.activeModel,
        activeProvider: updated.activeProvider,
        estimatedCostUsd: updated.estimatedCostUsd,
        actualCostUsd: updated.actualCostUsd,
        storageBytes: updated.storageBytes,
        updatedAt: now,
        archivedAt: updated.archivedAt,
      })
      .where(eq(schema.projects.id, projectId))
      .run();

    this.writeProjectBackupManifest(updated);
    return updated;
  }

  public duplicateProject(projectId: string): ProjectRecord {
    const src = this.getProject(projectId);
    const copy = this.createProject({
      name: `${src.name} (Copy)`,
      config: { ...src.config },
      status: 'draft',
    });
    return copy;
  }

  public deleteProject(projectId: string): void {
    const proj = this.getProject(projectId);
    const settings = this.getSettings();
    this.ctx.db.delete(schema.projects).where(eq(schema.projects.id, projectId)).run();
    if (fs.existsSync(proj.rootPath)) {
      try {
        assertInsideDir(settings.general.projectsBaseDir, proj.rootPath);
        fs.rmSync(proj.rootPath, { recursive: true, force: true });
      } catch {
        // If project was created outside current base dir, keep deletion safe
      }
    }
    this.addLog({
      projectId: null,
      level: 'warn',
      category: 'project',
      message: `Deleted project "${proj.name}"`,
    });
  }

  public getStages(projectId: string): StageStateRecord[] {
    const rows = this.ctx.db
      .select()
      .from(schema.projectStages)
      .where(eq(schema.projectStages.projectId, projectId))
      .all()
      .sort((a, b) => a.stageIndex - b.stageIndex);

    return rows.map((r) => ({
      id: r.id,
      projectId: r.projectId,
      stageIndex: r.stageIndex,
      stageKey: r.stageKey as PipelineStageKey,
      stageName: r.stageName,
      status: r.status as StageStateRecord['status'],
      progress: r.progress,
      attempts: r.attempts,
      startedAt: r.startedAt,
      completedAt: r.completedAt,
      errorMessage: r.errorMessage,
      errorCategory: r.errorCategory,
      recommendedAction: r.recommendedAction,
      outputSummary: r.outputSummary,
      activeModel: r.activeModel,
    }));
  }

  public updateStage(
    projectId: string,
    stageKey: PipelineStageKey,
    patch: Partial<Omit<StageStateRecord, 'id' | 'projectId' | 'stageIndex' | 'stageKey' | 'stageName'>>
  ): void {
    const row = this.ctx.db
      .select()
      .from(schema.projectStages)
      .where(and(eq(schema.projectStages.projectId, projectId), eq(schema.projectStages.stageKey, stageKey)))
      .get();
    if (!row) return;

    this.ctx.db
      .update(schema.projectStages)
      .set({
        status: patch.status ?? row.status,
        progress: patch.progress ?? row.progress,
        attempts: patch.attempts ?? row.attempts,
        startedAt: patch.startedAt !== undefined ? patch.startedAt : row.startedAt,
        completedAt: patch.completedAt !== undefined ? patch.completedAt : row.completedAt,
        errorMessage: patch.errorMessage !== undefined ? redactSecrets(patch.errorMessage ?? '') || null : row.errorMessage,
        errorCategory: patch.errorCategory !== undefined ? patch.errorCategory : row.errorCategory,
        recommendedAction: patch.recommendedAction !== undefined ? patch.recommendedAction : row.recommendedAction,
        outputSummary: patch.outputSummary !== undefined ? patch.outputSummary : row.outputSummary,
        activeModel: patch.activeModel !== undefined ? patch.activeModel : row.activeModel,
      })
      .where(eq(schema.projectStages.id, row.id))
      .run();

    const stages = this.getStages(projectId);
    const done = stages.filter((s) => s.status === 'completed' || s.status === 'skipped').length;
    const running = stages.find((s) => s.status === 'running');
    const fraction = running ? running.progress / 100 : 0;
    const overallProgress = Math.min(100, Math.round(((done + fraction) / stages.length) * 100));
    this.updateProject(projectId, {
      overallProgress,
      storageBytes: computeDirectoryBytes(this.getProject(projectId).rootPath),
    });
  }

  public saveArtifact<T>(projectId: string, artifactType: string, data: T): void {
    const now = new Date().toISOString();
    const jsonText = JSON.stringify(data, null, 2);
    const id = `${projectId}:${artifactType}`;
    const existing = this.ctx.db
      .select()
      .from(schema.projectArtifacts)
      .where(eq(schema.projectArtifacts.id, id))
      .get();

    if (existing) {
      this.ctx.db
        .update(schema.projectArtifacts)
        .set({ jsonText, updatedAt: now })
        .where(eq(schema.projectArtifacts.id, id))
        .run();
    } else {
      this.ctx.db
        .insert(schema.projectArtifacts)
        .values({ id, projectId, artifactType, jsonText, updatedAt: now })
        .run();
    }

    const proj = this.getProject(projectId);
    ensureProjectFolders(proj.rootPath);
    const backupFile = path.join(proj.rootPath, 'project_data', `${artifactType}.json`);
    const tmp = `${backupFile}.tmp`;
    fs.writeFileSync(tmp, jsonText, 'utf8');
    fs.renameSync(tmp, backupFile);
    this.writeProjectBackupManifest(proj);
  }

  public getArtifact<T>(projectId: string, artifactType: string): T | null {
    const row = this.ctx.db
      .select()
      .from(schema.projectArtifacts)
      .where(eq(schema.projectArtifacts.id, `${projectId}:${artifactType}`))
      .get();
    if (!row) return null;
    try {
      return JSON.parse(row.jsonText) as T;
    } catch {
      return null;
    }
  }

  public upsertImageBatch(batch: ImageBatchRecord): void {
    const existing = this.ctx.db
      .select()
      .from(schema.imageBatches)
      .where(eq(schema.imageBatches.id, batch.id))
      .get();

    if (existing) {
      this.ctx.db
        .update(schema.imageBatches)
        .set({
          sceneIdsJson: JSON.stringify(batch.sceneIds),
          status: batch.status,
          totalCount: batch.totalCount,
          successCount: batch.successCount,
          failedCount: batch.failedCount,
          retryCount: batch.retryCount,
          provider: batch.provider,
          model: batch.model,
          durationMs: batch.durationMs,
          errorDetails: batch.errorDetails ? redactSecrets(batch.errorDetails) : null,
          updatedAt: batch.updatedAt,
        })
        .where(eq(schema.imageBatches.id, batch.id))
        .run();
    } else {
      this.ctx.db
        .insert(schema.imageBatches)
        .values({
          id: batch.id,
          projectId: batch.projectId,
          batchNumber: batch.batchNumber,
          sceneIdsJson: JSON.stringify(batch.sceneIds),
          status: batch.status,
          totalCount: batch.totalCount,
          successCount: batch.successCount,
          failedCount: batch.failedCount,
          retryCount: batch.retryCount,
          provider: batch.provider,
          model: batch.model,
          durationMs: batch.durationMs,
          errorDetails: batch.errorDetails ? redactSecrets(batch.errorDetails) : null,
          updatedAt: batch.updatedAt,
        })
        .run();
    }
  }

  public listImageBatches(projectId: string): ImageBatchRecord[] {
    return this.ctx.db
      .select()
      .from(schema.imageBatches)
      .where(eq(schema.imageBatches.projectId, projectId))
      .all()
      .sort((a, b) => a.batchNumber - b.batchNumber)
      .map((r) => ({
        id: r.id,
        projectId: r.projectId,
        batchNumber: r.batchNumber,
        sceneIds: JSON.parse(r.sceneIdsJson) as string[],
        status: r.status as ImageBatchRecord['status'],
        totalCount: r.totalCount,
        successCount: r.successCount,
        failedCount: r.failedCount,
        retryCount: r.retryCount,
        provider: r.provider,
        model: r.model,
        durationMs: r.durationMs,
        errorDetails: r.errorDetails,
        updatedAt: r.updatedAt,
      }));
  }

  public upsertAsset(asset: Omit<AssetRecord, 'createdAt'> & { createdAt?: string }): AssetRecord {
    const createdAt = asset.createdAt ?? new Date().toISOString();
    const existing = this.ctx.db
      .select()
      .from(schema.assets)
      .where(eq(schema.assets.id, asset.id))
      .get();

    if (existing) {
      this.ctx.db
        .update(schema.assets)
        .set({
          name: asset.name,
          sceneId: asset.sceneId,
          filePath: asset.filePath,
          mimeType: asset.mimeType,
          sizeBytes: asset.sizeBytes,
          width: asset.width,
          height: asset.height,
          durationSec: asset.durationSec,
          prompt: asset.prompt,
          provider: asset.provider,
          model: asset.model,
          verified: asset.verified,
          metadataJson: JSON.stringify(asset.metadataJson ?? {}),
        })
        .where(eq(schema.assets.id, asset.id))
        .run();
    } else {
      this.ctx.db
        .insert(schema.assets)
        .values({
          id: asset.id,
          projectId: asset.projectId,
          kind: asset.kind,
          name: asset.name,
          sceneId: asset.sceneId,
          filePath: asset.filePath,
          mimeType: asset.mimeType,
          sizeBytes: asset.sizeBytes,
          width: asset.width,
          height: asset.height,
          durationSec: asset.durationSec,
          prompt: asset.prompt,
          provider: asset.provider,
          model: asset.model,
          verified: asset.verified,
          metadataJson: JSON.stringify(asset.metadataJson ?? {}),
          createdAt,
        })
        .run();
    }

    return { ...asset, createdAt };
  }

  public listAssets(projectId: string): AssetRecord[] {
    return this.ctx.db
      .select()
      .from(schema.assets)
      .where(eq(schema.assets.projectId, projectId))
      .all()
      .map((r) => ({
        id: r.id,
        projectId: r.projectId,
        kind: r.kind as AssetRecord['kind'],
        name: r.name,
        sceneId: r.sceneId,
        filePath: r.filePath,
        mimeType: r.mimeType,
        sizeBytes: r.sizeBytes,
        width: r.width,
        height: r.height,
        durationSec: r.durationSec,
        prompt: r.prompt,
        provider: r.provider,
        model: r.model,
        verified: r.verified,
        metadataJson: JSON.parse(r.metadataJson || '{}') as Record<string, unknown>,
        createdAt: r.createdAt,
      }));
  }

  public getAssetById(assetId: string): AssetRecord | null {
    const r = this.ctx.db.select().from(schema.assets).where(eq(schema.assets.id, assetId)).get();
    if (!r) return null;
    return {
      id: r.id,
      projectId: r.projectId,
      kind: r.kind as AssetRecord['kind'],
      name: r.name,
      sceneId: r.sceneId,
      filePath: r.filePath,
      mimeType: r.mimeType,
      sizeBytes: r.sizeBytes,
      width: r.width,
      height: r.height,
      durationSec: r.durationSec,
      prompt: r.prompt,
      provider: r.provider,
      model: r.model,
      verified: r.verified,
      metadataJson: JSON.parse(r.metadataJson || '{}') as Record<string, unknown>,
      createdAt: r.createdAt,
    };
  }

  public getProjectBundle(projectId: string): ProjectBundle {
    const project = this.getProject(projectId);
    const stages = this.getStages(projectId);
    const research = this.getArtifact<ResearchReport>(projectId, 'research');
    const script = this.getArtifact<ScriptDocument>(projectId, 'script');
    const voiceover = this.getArtifact<VoiceoverManifest>(projectId, 'voiceover');
    const transcript = this.getArtifact<TranscriptData>(projectId, 'transcript');
    const characters = this.getArtifact<CharacterReference[]>(projectId, 'characters') ?? [];
    const scenes = this.getArtifact<StoryboardScene[]>(projectId, 'scenes') ?? [];
    const timeline = this.getArtifact<TimelineProject>(projectId, 'timeline');
    const qualityReport = this.getArtifact<QualityReport>(projectId, 'quality_report');
    const renderResult = this.getArtifact<RenderResult>(projectId, 'render_result');
    const thumbnails = this.getArtifact<ThumbnailOption[]>(projectId, 'thumbnails') ?? [];
    const youtubeMetadata = this.getArtifact<YouTubeMetadata>(projectId, 'youtube_metadata');
    const youtubeUpload = this.getArtifact<YouTubeUploadRecord>(projectId, 'youtube_upload');
    const batches = this.listImageBatches(projectId);
    const assets = this.listAssets(projectId);
    const logs = this.listLogs(projectId, 250);

    return {
      project,
      stages,
      research,
      script,
      voiceover,
      transcript,
      characters,
      scenes,
      batches,
      timeline,
      qualityReport,
      renderResult,
      thumbnails,
      youtubeMetadata,
      youtubeUpload,
      assets,
      logs,
    };
  }

  public recoverInterruptedProjects(): number {
    const projects = this.listProjects();
    let recovered = 0;
    for (const proj of projects) {
      if (proj.status === 'running' || proj.status === 'queued') {
        const stages = this.getStages(proj.id);
        for (const st of stages) {
          if (st.status === 'running') {
            this.updateStage(proj.id, st.stageKey, {
              status: 'paused',
              errorMessage: null,
              recommendedAction: 'Click Resume Production to continue from this checkpoint.',
            });
          }
        }
        this.updateProject(proj.id, { status: 'paused' });
        this.addLog({
          projectId: proj.id,
          stageKey: proj.currentStage,
          level: 'warn',
          category: 'recovery',
          message: 'Recovered interrupted production after application restart. Completed assets and stages were preserved.',
        });
        recovered += 1;
      }
    }
    return recovered;
  }

  public listProviders(): ProviderConfig[] {
    return this.ctx.db
      .select()
      .from(schema.providers)
      .all()
      .map((r) => {
        const key = this.creds.getSecret(`provider:${r.id}:apiKey`);
        return {
          id: r.id,
          name: r.name,
          type: r.type as ProviderConfig['type'],
          enabled: r.enabled,
          baseUrl: r.baseUrl ?? undefined,
          hasApiKey: Boolean(key),
          maskedKey: maskSecret(key),
          status: r.status as ProviderConfig['status'],
          lastTestedAt: r.lastTestedAt ?? undefined,
          lastError: r.lastError ?? undefined,
          quotaNote: r.quotaNote ?? undefined,
        };
      });
  }

  public updateProvider(id: string, patch: Partial<ProviderConfig>): ProviderConfig {
    const existing = this.ctx.db.select().from(schema.providers).where(eq(schema.providers.id, id)).get();
    if (!existing) throw new Error(`Provider not found: ${id}`);

    this.ctx.db
      .update(schema.providers)
      .set({
        enabled: patch.enabled !== undefined ? patch.enabled : existing.enabled,
        baseUrl: patch.baseUrl !== undefined ? patch.baseUrl : existing.baseUrl,
        status: patch.status !== undefined ? patch.status : existing.status,
        lastTestedAt: patch.lastTestedAt !== undefined ? patch.lastTestedAt : existing.lastTestedAt,
        lastError: patch.lastError !== undefined ? (patch.lastError ? redactSecrets(patch.lastError) : null) : existing.lastError,
        quotaNote: patch.quotaNote !== undefined ? patch.quotaNote : existing.quotaNote,
      })
      .where(eq(schema.providers.id, id))
      .run();

    return this.listProviders().find((p) => p.id === id)!;
  }

  public listModels(): ModelDefinition[] {
    return this.ctx.db
      .select()
      .from(schema.models)
      .all()
      .sort((a, b) => a.priority - b.priority)
      .map((r) => {
        let strengths: ModelStrengthTag[] = [];
        try {
          const parsed = JSON.parse(r.strengthsJson || '[]');
          if (Array.isArray(parsed)) strengths = parsed as ModelStrengthTag[];
        } catch {
          strengths = [];
        }
        return {
          id: r.id,
          providerId: r.providerId,
          displayName: r.displayName,
          capability: r.capability as ModelCapability,
          tier: r.tier as 'free' | 'paid',
          estimatedCostPerCallUsd: r.estimatedCostPerCallUsd,
          contextWindow: r.contextWindow,
          supportsStructuredOutput: r.supportsStructuredOutput,
          supportsGoogleSearch: r.supportsGoogleSearch,
          supportsReferenceImages: r.supportsReferenceImages,
          strengths,
          speedTier: (r.speedTier as ModelDefinition['speedTier']) || 'balanced',
          supportsVision: r.supportsVision,
          supportsToolCalling: r.supportsToolCalling,
          runtime: (r.runtime === 'local' ? 'local' : 'cloud') as ModelDefinition['runtime'],
          license: r.license ?? undefined,
          downloadSizeMb: r.downloadSizeMb ?? undefined,
          minRamGb: r.minRamGb ?? undefined,
          sourceUrl: r.sourceUrl ?? undefined,
          notes: r.notes,
          enabled: r.enabled,
          priority: r.priority,
        };
      });
  }

  public upsertDiscoveredModels(models: ModelDefinition[]): void {
    for (const m of models) {
      const key = `${m.providerId}:${m.capability}:${m.id}`;
      const existing = this.ctx.db.select().from(schema.models).where(eq(schema.models.key, key)).get();
      if (existing) {
        this.ctx.db
          .update(schema.models)
          .set({
            displayName: m.displayName,
            tier: m.tier,
            contextWindow: m.contextWindow,
            supportsStructuredOutput: m.supportsStructuredOutput,
            supportsGoogleSearch: m.supportsGoogleSearch,
            strengthsJson: JSON.stringify(m.strengths ?? []),
            speedTier: m.speedTier ?? 'balanced',
            supportsVision: Boolean(m.supportsVision),
            supportsToolCalling: Boolean(m.supportsToolCalling),
          })
          .where(eq(schema.models.key, key))
          .run();
      } else {
        this.ctx.db
          .insert(schema.models)
          .values({
            key,
            id: m.id,
            providerId: m.providerId,
            displayName: m.displayName,
            capability: m.capability,
            tier: m.tier,
            estimatedCostPerCallUsd: m.estimatedCostPerCallUsd,
            contextWindow: m.contextWindow,
            supportsStructuredOutput: m.supportsStructuredOutput,
            supportsGoogleSearch: m.supportsGoogleSearch,
            supportsReferenceImages: m.supportsReferenceImages,
            strengthsJson: JSON.stringify(m.strengths ?? []),
            speedTier: m.speedTier ?? 'balanced',
            supportsVision: Boolean(m.supportsVision),
            supportsToolCalling: Boolean(m.supportsToolCalling),
            runtime: m.runtime ?? 'cloud',
            license: m.license ?? null,
            downloadSizeMb: m.downloadSizeMb ?? null,
            minRamGb: m.minRamGb ?? null,
            sourceUrl: m.sourceUrl ?? null,
            notes: m.notes,
            enabled: m.enabled,
            priority: m.priority,
          })
          .run();
      }
    }
  }

  public updateModel(modelId: string, capability: string, patch: Partial<ModelDefinition>): ModelDefinition[] {
    const row = this.ctx.db
      .select()
      .from(schema.models)
      .where(and(eq(schema.models.id, modelId), eq(schema.models.capability, capability)))
      .get();
    if (row) {
      this.ctx.db
        .update(schema.models)
        .set({
          enabled: patch.enabled !== undefined ? patch.enabled : row.enabled,
          priority: patch.priority !== undefined ? patch.priority : row.priority,
          tier: patch.tier !== undefined ? patch.tier : row.tier,
        })
        .where(eq(schema.models.key, row.key))
        .run();
    }
    return this.listModels();
  }

  public recordRoutingDecision(decision: SmartRouteDecision): void {
    this.ctx.db
      .insert(schema.routingDecisions)
      .values({
        id: decision.id,
        taskCategory: decision.taskCategory,
        taskLabel: decision.taskLabel,
        reason: decision.reason,
        providerId: decision.providerId,
        providerName: decision.providerName,
        modelId: decision.modelId,
        modelDisplayName: decision.modelDisplayName,
        tier: decision.tier,
        score: decision.score,
        modeUsed: decision.modeUsed,
        latencyMs: decision.latencyMs ?? null,
        fallbackUsed: decision.fallbackUsed,
        timestamp: decision.timestamp,
      })
      .run();
  }

  public listRoutingDecisions(limit = 30): SmartRouteDecision[] {
    return this.ctx.db
      .select()
      .from(schema.routingDecisions)
      .orderBy(desc(schema.routingDecisions.timestamp))
      .limit(limit)
      .all()
      .map((r) => ({
        id: r.id,
        taskCategory: r.taskCategory as SmartTaskCategory,
        taskLabel: r.taskLabel,
        reason: r.reason,
        providerId: r.providerId,
        providerName: r.providerName,
        modelId: r.modelId,
        modelDisplayName: r.modelDisplayName,
        tier: r.tier as 'free' | 'paid',
        score: r.score,
        modeUsed: r.modeUsed as RoutingMode,
        latencyMs: r.latencyMs ?? undefined,
        fallbackUsed: r.fallbackUsed,
        timestamp: r.timestamp,
      }));
  }

  public recordFallbackEvent(ev: Omit<FallbackEventRecord, 'id' | 'timestamp'>): FallbackEventRecord {
    const record: FallbackEventRecord = {
      ...ev,
      id: crypto.randomUUID(),
      failureReason: redactSecrets(ev.failureReason),
      timestamp: new Date().toISOString(),
    };
    this.ctx.db.insert(schema.fallbackEvents).values(record).run();
    return record;
  }

  public listFallbackEvents(limit = 100): FallbackEventRecord[] {
    return this.ctx.db
      .select()
      .from(schema.fallbackEvents)
      .orderBy(desc(schema.fallbackEvents.timestamp))
      .limit(limit)
      .all()
      .map((r) => ({
        ...r,
        outcome: r.outcome as FallbackEventRecord['outcome'],
      }));
  }

  public recordUsageMetric(input: {
    projectId: string | null;
    provider: string;
    model: string;
    capability: ModelCapability;
    success: boolean;
    estimatedCostUsd: number;
    actualCostUsd?: number | null;
    inputTokens?: number;
    outputTokens?: number;
    latencyMs?: number;
  }): void {
    const now = new Date().toISOString();
    const id = `${input.projectId ?? 'global'}:${input.provider}:${input.model}:${input.capability}`;
    const existing = this.ctx.db
      .select()
      .from(schema.usageMetrics)
      .where(eq(schema.usageMetrics.id, id))
      .get();

    if (existing) {
      this.ctx.db
        .update(schema.usageMetrics)
        .set({
          requests: existing.requests + 1,
          successes: existing.successes + (input.success ? 1 : 0),
          failures: existing.failures + (input.success ? 0 : 1),
          estimatedCostUsd: existing.estimatedCostUsd + input.estimatedCostUsd,
          actualCostUsd:
            input.actualCostUsd !== undefined && input.actualCostUsd !== null
              ? (existing.actualCostUsd ?? 0) + input.actualCostUsd
              : existing.actualCostUsd,
          inputTokens: existing.inputTokens + (input.inputTokens ?? 0),
          outputTokens: existing.outputTokens + (input.outputTokens ?? 0),
          totalLatencyMs: (existing.totalLatencyMs ?? 0) + (input.latencyMs ?? 0),
          updatedAt: now,
        })
        .where(eq(schema.usageMetrics.id, id))
        .run();
    } else {
      this.ctx.db
        .insert(schema.usageMetrics)
        .values({
          id,
          projectId: input.projectId,
          provider: input.provider,
          model: input.model,
          capability: input.capability,
          requests: 1,
          successes: input.success ? 1 : 0,
          failures: input.success ? 0 : 1,
          estimatedCostUsd: input.estimatedCostUsd,
          actualCostUsd: input.actualCostUsd ?? null,
          inputTokens: input.inputTokens ?? 0,
          outputTokens: input.outputTokens ?? 0,
          totalLatencyMs: input.latencyMs ?? 0,
          updatedAt: now,
        })
        .run();
    }

    if (input.projectId) {
      const proj = this.getProject(input.projectId);
      this.updateProject(input.projectId, {
        estimatedCostUsd: proj.estimatedCostUsd + input.estimatedCostUsd,
        actualCostUsd:
          input.actualCostUsd !== undefined && input.actualCostUsd !== null
            ? proj.actualCostUsd + input.actualCostUsd
            : proj.actualCostUsd,
      });
    }
  }

  public listUsageMetrics(): UsageMetricRecord[] {
    return this.ctx.db
      .select()
      .from(schema.usageMetrics)
      .orderBy(desc(schema.usageMetrics.updatedAt))
      .all()
      .map((r) => ({
        ...r,
        capability: r.capability as ModelCapability,
        totalLatencyMs: r.totalLatencyMs ?? 0,
        avgLatencyMs: r.requests > 0 ? Math.round((r.totalLatencyMs ?? 0) / r.requests) : 0,
      }));
  }

  public listPrompts(): PromptTemplateRecord[] {
    return this.ctx.db
      .select()
      .from(schema.promptTemplates)
      .all()
      .map((r) => ({
        ...r,
        category: r.category as PromptTemplateRecord['category'],
      }));
  }

  public getPromptVersions(promptId: string): PromptVersionRecord[] {
    return this.ctx.db
      .select()
      .from(schema.promptVersions)
      .where(eq(schema.promptVersions.promptId, promptId))
      .orderBy(desc(schema.promptVersions.version))
      .all();
  }

  public updatePrompt(promptId: string, content: string, note = 'Updated by user'): PromptTemplateRecord {
    const existing = this.ctx.db
      .select()
      .from(schema.promptTemplates)
      .where(eq(schema.promptTemplates.id, promptId))
      .get();
    if (!existing) throw new Error(`Prompt template not found: ${promptId}`);

    const now = new Date().toISOString();
    const nextVersion = existing.version + 1;
    const isStyleLock = promptId === 'prompt-scene-style-lock';

    this.ctx.db
      .update(schema.promptTemplates)
      .set({
        content,
        version: nextVersion,
        isLockedVerbatim: isStyleLock ? true : existing.isLockedVerbatim,
        updatedAt: now,
      })
      .where(eq(schema.promptTemplates.id, promptId))
      .run();

    this.ctx.db
      .insert(schema.promptVersions)
      .values({
        id: `${promptId}:v${nextVersion}`,
        promptId,
        version: nextVersion,
        content,
        note,
        createdAt: now,
      })
      .run();

    if (isStyleLock) {
      const s = this.getSettings();
      this.updateSettings({
        imageGeneration: {
          ...s.imageGeneration,
          styleLockPhrase: content,
          styleLockUserVerified: true,
        },
      });
    }

    return this.listPrompts().find((p) => p.id === promptId)!;
  }

  public createCustomPrompt(input: { name: string; description: string; content: string }): PromptTemplateRecord {
    const now = new Date().toISOString();
    const id = `prompt-custom-${crypto.randomUUID().slice(0, 8)}`;
    this.ctx.db
      .insert(schema.promptTemplates)
      .values({
        id,
        category: 'custom',
        name: input.name,
        description: input.description,
        content: input.content,
        defaultContent: input.content,
        isLockedVerbatim: false,
        version: 1,
        updatedAt: now,
      })
      .run();
    this.ctx.db
      .insert(schema.promptVersions)
      .values({
        id: `${id}:v1`,
        promptId: id,
        version: 1,
        content: input.content,
        note: 'Created custom prompt',
        createdAt: now,
      })
      .run();
    return this.listPrompts().find((p) => p.id === id)!;
  }

  public resetPromptToDefault(promptId: string): PromptTemplateRecord {
    const existing = this.ctx.db
      .select()
      .from(schema.promptTemplates)
      .where(eq(schema.promptTemplates.id, promptId))
      .get();
    if (!existing) throw new Error(`Prompt template not found: ${promptId}`);
    return this.updatePrompt(promptId, existing.defaultContent, 'Reset to default');
  }

  public addLog(input: {
    projectId: string | null;
    stageKey?: PipelineStageKey | null;
    level: LogEntryRecord['level'];
    category: string;
    message: string;
    details?: string;
  }): LogEntryRecord {
    const entry: LogEntryRecord = {
      id: crypto.randomUUID(),
      projectId: input.projectId,
      stageKey: input.stageKey ?? null,
      level: input.level,
      category: input.category,
      message: redactSecrets(input.message),
      details: input.details ? redactSecrets(input.details) : undefined,
      createdAt: new Date().toISOString(),
    };

    this.ctx.db
      .insert(schema.logs)
      .values({
        id: entry.id,
        projectId: entry.projectId,
        stageKey: entry.stageKey,
        level: entry.level,
        category: entry.category,
        message: entry.message,
        details: entry.details ?? null,
        createdAt: entry.createdAt,
      })
      .run();

    if (entry.projectId) {
      try {
        const proj = this.getProject(entry.projectId);
        const logFile = path.join(proj.rootPath, 'logs', 'production.log');
        fs.mkdirSync(path.dirname(logFile), { recursive: true });
        fs.appendFileSync(
          logFile,
          `[${entry.createdAt}] [${entry.level.toUpperCase()}] [${entry.category}${entry.stageKey ? `:${entry.stageKey}` : ''}] ${entry.message}${entry.details ? ` | ${entry.details}` : ''}\n`,
          'utf8'
        );
      } catch {
        // do not throw on disk log append
      }
    }

    this.onLogPush?.(entry);
    return entry;
  }

  public listLogs(projectId?: string | null, limit = 150): LogEntryRecord[] {
    const rows = projectId
      ? this.ctx.db
          .select()
          .from(schema.logs)
          .where(eq(schema.logs.projectId, projectId))
          .orderBy(desc(schema.logs.createdAt))
          .limit(limit)
          .all()
      : this.ctx.db
          .select()
          .from(schema.logs)
          .orderBy(desc(schema.logs.createdAt))
          .limit(limit)
          .all();

    return rows.map((r) => ({
      id: r.id,
      projectId: r.projectId,
      stageKey: (r.stageKey as PipelineStageKey | null) ?? null,
      level: r.level as LogEntryRecord['level'],
      category: r.category,
      message: r.message,
      details: r.details ?? undefined,
      createdAt: r.createdAt,
    }));
  }

  public addNotification(input: {
    title: string;
    message: string;
    level: NotificationItem['level'];
    projectId?: string;
  }): NotificationItem {
    const item: NotificationItem = {
      id: crypto.randomUUID(),
      title: input.title,
      message: redactSecrets(input.message),
      level: input.level,
      projectId: input.projectId,
      read: false,
      createdAt: new Date().toISOString(),
    };
    this.ctx.db
      .insert(schema.notifications)
      .values({
        id: item.id,
        title: item.title,
        message: item.message,
        level: item.level,
        projectId: item.projectId ?? null,
        read: false,
        createdAt: item.createdAt,
      })
      .run();
    this.onNotificationPush?.(item);
    return item;
  }

  public listNotifications(limit = 50): NotificationItem[] {
    return this.ctx.db
      .select()
      .from(schema.notifications)
      .orderBy(desc(schema.notifications.createdAt))
      .limit(limit)
      .all()
      .map((r) => ({
        id: r.id,
        title: r.title,
        message: r.message,
        level: r.level as NotificationItem['level'],
        projectId: r.projectId ?? undefined,
        read: r.read,
        createdAt: r.createdAt,
      }));
  }

  public markNotificationRead(id: string): void {
    this.ctx.db.update(schema.notifications).set({ read: true }).where(eq(schema.notifications.id, id)).run();
  }

  public getDashboardSummary(): DashboardSummary {
    const projects = this.listProjects().filter((p) => p.status !== 'archived');
    const allStages = this.ctx.db.select().from(schema.projectStages).all();
    const recentActivity = this.listLogs(null, 25);

    return {
      totalProjects: projects.length,
      completedVideos: projects.filter((p) => p.status === 'completed').length,
      activeProductions: projects.filter((p) => p.status === 'running' || p.status === 'waiting_approval').length,
      queuedTasks: projects.filter((p) => p.status === 'queued').length,
      failedTasks: allStages.filter((s) => s.status === 'failed').length,
      totalStorageBytes: projects.reduce((sum, p) => sum + p.storageBytes, 0),
      recentProjects: projects.slice(0, 8),
      recentActivity,
    };
  }

  private writeProjectBackupManifest(proj: ProjectRecord): void {
    try {
      ensureProjectFolders(proj.rootPath);
      const manifestPath = path.join(proj.rootPath, 'project_data', 'project.json');
      const tmp = `${manifestPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(proj, null, 2), 'utf8');
      fs.renameSync(tmp, manifestPath);
    } catch {
      // avoid throwing when folder is unavailable
    }
  }

  public upsertPublishingJob(job: PublishingJobRecord): PublishingJobRecord {
    const existing = this.ctx.db
      .select()
      .from(schema.publishingJobs)
      .where(eq(schema.publishingJobs.id, job.id))
      .get();

    const rowPayload = {
      id: job.id,
      projectId: job.projectId,
      providerId: job.providerId,
      filePath: job.filePath,
      thumbnailPath: job.thumbnailPath,
      title: job.title,
      description: job.description,
      tagsJson: JSON.stringify(job.tags ?? []),
      categoryId: job.categoryId,
      destinationAccountId: job.destinationAccountId,
      destinationChannelName: job.destinationChannelName,
      privacyStatus: job.privacyStatus,
      scheduledAt: job.scheduledAt,
      scheduleMode: job.scheduleMode,
      containsSyntheticMedia: job.containsSyntheticMedia,
      defaultLanguage: job.defaultLanguage,
      madeForKids: job.madeForKids,
      status: job.status,
      stageLabel: job.stageLabel,
      uploadProgress: job.uploadProgress,
      processingProgress: job.processingProgress,
      videoMediaId: job.videoMediaId,
      videoMediaExpiresAt: job.videoMediaExpiresAt,
      thumbnailMediaId: job.thumbnailMediaId,
      uplikaPostId: job.uplikaPostId,
      idempotencyKey: job.idempotencyKey,
      youtubeVideoId: job.youtubeVideoId,
      youtubeUrl: job.youtubeUrl,
      warningsJson: JSON.stringify(job.warnings ?? []),
      errorCode: job.errorCode,
      errorMessage: job.errorMessage ? redactSecrets(job.errorMessage) : null,
      retryCount: job.retryCount,
      retryable: job.retryable,
      publicApproved: job.publicApproved,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      publishedAt: job.publishedAt,
    };

    if (existing) {
      this.ctx.db
        .update(schema.publishingJobs)
        .set(rowPayload)
        .where(eq(schema.publishingJobs.id, job.id))
        .run();
    } else {
      this.ctx.db.insert(schema.publishingJobs).values(rowPayload).run();
    }
    return this.getPublishingJob(job.id)!;
  }

  public getPublishingJob(jobId: string): PublishingJobRecord | null {
    const r = this.ctx.db
      .select()
      .from(schema.publishingJobs)
      .where(eq(schema.publishingJobs.id, jobId))
      .get();
    return r ? this.mapPublishingJob(r) : null;
  }

  public listPublishingJobs(projectId?: string): PublishingJobRecord[] {
    const rows = projectId
      ? this.ctx.db
          .select()
          .from(schema.publishingJobs)
          .where(eq(schema.publishingJobs.projectId, projectId))
          .orderBy(desc(schema.publishingJobs.updatedAt))
          .all()
      : this.ctx.db
          .select()
          .from(schema.publishingJobs)
          .orderBy(desc(schema.publishingJobs.updatedAt))
          .all();
    return rows.map((r) => this.mapPublishingJob(r));
  }

  public getSchedulerState(): {
    dispatchedDates: string[];
    recentRuns: DailyScheduleLogEntry[];
  } {
    const row = this.ctx.db
      .select()
      .from(schema.appSettingsTable)
      .where(eq(schema.appSettingsTable.key, 'daily_scheduler_state'))
      .get();
    if (!row) {
      return { dispatchedDates: [], recentRuns: [] };
    }
    try {
      const parsed = JSON.parse(row.valueJson) as {
        dispatchedDates?: string[];
        recentRuns?: DailyScheduleLogEntry[];
      };
      return {
        dispatchedDates: Array.isArray(parsed.dispatchedDates) ? parsed.dispatchedDates : [],
        recentRuns: Array.isArray(parsed.recentRuns) ? parsed.recentRuns : [],
      };
    } catch {
      return { dispatchedDates: [], recentRuns: [] };
    }
  }

  public saveSchedulerState(state: {
    dispatchedDates: string[];
    recentRuns: DailyScheduleLogEntry[];
  }): void {
    const now = new Date().toISOString();
    const existing = this.ctx.db
      .select()
      .from(schema.appSettingsTable)
      .where(eq(schema.appSettingsTable.key, 'daily_scheduler_state'))
      .get();
    if (existing) {
      this.ctx.db
        .update(schema.appSettingsTable)
        .set({ valueJson: JSON.stringify(state), updatedAt: now })
        .where(eq(schema.appSettingsTable.key, 'daily_scheduler_state'))
        .run();
    } else {
      this.ctx.db
        .insert(schema.appSettingsTable)
        .values({ key: 'daily_scheduler_state', valueJson: JSON.stringify(state), updatedAt: now })
        .run();
    }
  }

  public getCachedAiResponse(cacheKey: string): {
    provider: string;
    model: string;
    payloadJson: string;
  } | null {
    const row = this.ctx.db
      .select()
      .from(schema.aiCache)
      .where(eq(schema.aiCache.cacheKey, cacheKey))
      .get();
    if (!row) return null;
    return { provider: row.provider, model: row.model, payloadJson: row.payloadJson };
  }

  public setCachedAiResponse(input: {
    cacheKey: string;
    provider: string;
    model: string;
    capability: string;
    payloadJson: string;
  }): void {
    const now = new Date().toISOString();
    const existing = this.ctx.db
      .select()
      .from(schema.aiCache)
      .where(eq(schema.aiCache.cacheKey, input.cacheKey))
      .get();
    if (existing) {
      this.ctx.db
        .update(schema.aiCache)
        .set({
          provider: input.provider,
          model: input.model,
          payloadJson: input.payloadJson,
          createdAt: now,
        })
        .where(eq(schema.aiCache.cacheKey, input.cacheKey))
        .run();
    } else {
      this.ctx.db
        .insert(schema.aiCache)
        .values({
          cacheKey: input.cacheKey,
          provider: input.provider,
          model: input.model,
          capability: input.capability,
          payloadJson: input.payloadJson,
          createdAt: now,
        })
        .run();
    }
  }

  private mapPublishingJob(r: typeof schema.publishingJobs.$inferSelect): PublishingJobRecord {
    return {
      id: r.id,
      projectId: r.projectId,
      providerId: r.providerId as PublishingJobRecord['providerId'],
      filePath: r.filePath,
      thumbnailPath: r.thumbnailPath,
      title: r.title,
      description: r.description,
      tags: JSON.parse(r.tagsJson || '[]') as string[],
      categoryId: r.categoryId,
      destinationAccountId: r.destinationAccountId,
      destinationChannelName: r.destinationChannelName,
      privacyStatus: r.privacyStatus as PublishingJobRecord['privacyStatus'],
      scheduledAt: r.scheduledAt,
      scheduleMode: r.scheduleMode as PublishingJobRecord['scheduleMode'],
      containsSyntheticMedia: r.containsSyntheticMedia,
      defaultLanguage: r.defaultLanguage,
      madeForKids: r.madeForKids,
      status: r.status as PublishingJobRecord['status'],
      stageLabel: r.stageLabel,
      uploadProgress: r.uploadProgress,
      processingProgress: r.processingProgress,
      videoMediaId: r.videoMediaId,
      videoMediaExpiresAt: r.videoMediaExpiresAt,
      thumbnailMediaId: r.thumbnailMediaId,
      uplikaPostId: r.uplikaPostId,
      idempotencyKey: r.idempotencyKey,
      youtubeVideoId: r.youtubeVideoId,
      youtubeUrl: r.youtubeUrl,
      warnings: JSON.parse(r.warningsJson || '[]') as string[],
      errorCode: r.errorCode,
      errorMessage: r.errorMessage,
      retryCount: r.retryCount,
      retryable: r.retryable,
      publicApproved: r.publicApproved,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      publishedAt: r.publishedAt,
    };
  }

  private mapProject(r: typeof schema.projects.$inferSelect): ProjectRecord {
    return {
      id: r.id,
      name: r.name,
      slug: r.slug,
      rootPath: r.rootPath,
      topic: r.topic,
      status: r.status as ProjectRecord['status'],
      currentStage: r.currentStage as PipelineStageKey,
      overallProgress: r.overallProgress,
      config: JSON.parse(r.configJson) as ProjectProductionConfig,
      activeModel: r.activeModel,
      activeProvider: r.activeProvider,
      estimatedCostUsd: r.estimatedCostUsd,
      actualCostUsd: r.actualCostUsd,
      storageBytes: r.storageBytes,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      archivedAt: r.archivedAt,
    };
  }
}
