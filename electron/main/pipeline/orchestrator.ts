import fs from 'node:fs';
import path from 'node:path';
import { PIPELINE_STAGES, type PipelineStageKey } from '@shared/pipeline';
import type {
  AssetRecord,
  CharacterReference,
  ImageBatchRecord,
  OutputQuality,
  ProjectRecord,
  RenderResult,
  ResearchReport,
  ScriptDocument,
  SpecialClipItem,
  StoryboardScene,
  ThumbnailOption,
  TimelineProject,
  TranscriptData,
  VoiceoverManifest,
  YouTubeMetadata,
  YouTubeUploadRecord,
} from '@shared/types';
import type { PipelineProgressEvent, RenderProgressEvent } from '@shared/ipc';
import type { StudioRepository } from '../db/repositories';
import type { FallbackRouter } from '../ai/fallbackRouter';
import { classifyAiError } from '../ai/types';
import { probeMedia } from '../media/ffmpegRunner';
import { inspectImageFile } from '../media/imageInspector';
import { buildDocumentaryTimeline, evaluateQualityControl } from '../media/timelineBuilder';
import { renderDocumentaryVideo } from '../media/videoRenderer';
import { composeYouTubeThumbnail } from '../media/thumbnailGen';
import type { YouTubeService } from '../youtube/youtubeService';
import {
  executeAssetVerification,
  executeCharacterIdentificationAndPrompts,
  executeCharacterImageGeneration,
  executeMetadataGeneration,
  executeScriptGeneration,
  executeSpecialClipsGeneration,
  executeStoryboardAndScenePrompts,
  executeThumbnailGeneration,
  executeTopicResearch,
  executeTranscription,
  executeVoiceoverGeneration,
  makeAiCtx,
  reviewScriptQuality,
  verifyResearchReport,
} from './stageHandlers';

interface ActiveJobControl {
  pauseRequested: boolean;
  cancelRequested: boolean;
  abortController: AbortController;
}

export class PipelineOrchestrator {
  private readonly repo: StudioRepository;
  private readonly router: FallbackRouter;
  private readonly youtube: YouTubeService;
  private readonly activeJobs = new Map<string, ActiveJobControl>();
  private readonly activeRenders = new Map<string, AbortController>();
  private readonly queue: string[] = [];
  private onProgress?: (ev: PipelineProgressEvent) => void;
  private onRenderProgress?: (ev: RenderProgressEvent) => void;

  constructor(repo: StudioRepository, router: FallbackRouter, youtube: YouTubeService) {
    this.repo = repo;
    this.router = router;
    this.youtube = youtube;
  }

  public setCallbacks(cbs: {
    onProgress?: (ev: PipelineProgressEvent) => void;
    onRenderProgress?: (ev: RenderProgressEvent) => void;
  }): void {
    this.onProgress = cbs.onProgress;
    this.onRenderProgress = cbs.onRenderProgress;
  }

  public isRunning(projectId: string): boolean {
    return this.activeJobs.has(projectId);
  }

  private emitProgress(
    projectId: string,
    stageKey: PipelineStageKey,
    status: string,
    progress: number,
    message: string,
    extra?: { batchNumber?: number; generatedAssetCount?: number }
  ): void {
    const proj = this.repo.getProject(projectId);
    this.onProgress?.({
      projectId,
      stageKey,
      status,
      progress,
      message,
      activeModel: proj.activeModel,
      activeProvider: proj.activeProvider,
      batchNumber: extra?.batchNumber,
      generatedAssetCount: extra?.generatedAssetCount,
    });
  }

  public async start(projectId: string, fromStage?: PipelineStageKey): Promise<void> {
    if (this.activeJobs.has(projectId)) return;

    const settings = this.repo.getSettings();
    const maxConcurrent = Math.max(1, settings.automation.maxConcurrentJobs || 2);

    if (fromStage) {
      const targetIdx = PIPELINE_STAGES.find((s) => s.key === fromStage)?.index ?? 1;
      for (const st of PIPELINE_STAGES) {
        if (st.index >= targetIdx) {
          this.repo.updateStage(projectId, st.key, {
            status: 'pending',
            progress: 0,
            errorMessage: null,
            errorCategory: null,
            recommendedAction: null,
          });
        }
      }
    }

    if (this.activeJobs.size >= maxConcurrent) {
      if (!this.queue.includes(projectId)) this.queue.push(projectId);
      this.repo.updateProject(projectId, { status: 'queued' });
      this.repo.addLog({
        projectId,
        level: 'info',
        category: 'queue',
        message: 'Production queued waiting for concurrency slot.',
      });
      return;
    }

    const ctrl: ActiveJobControl = {
      pauseRequested: false,
      cancelRequested: false,
      abortController: new AbortController(),
    };
    this.activeJobs.set(projectId, ctrl);
    this.repo.updateProject(projectId, { status: 'running' });

    void this.runLoop(projectId, ctrl).finally(() => {
      this.activeJobs.delete(projectId);
      this.drainQueue();
    });
  }

  private drainQueue(): void {
    const settings = this.repo.getSettings();
    const isLocalSequential =
      settings.localAi?.executionMode === 'local' || Boolean(settings.localAi?.sequentialHeavyTasks);
    const maxConcurrent = isLocalSequential
      ? 1
      : Math.max(1, settings.automation.maxConcurrentJobs || 2);
    while (this.activeJobs.size < maxConcurrent && this.queue.length > 0) {
      const nextId = this.queue.shift()!;
      void this.start(nextId);
    }
  }

  public pause(projectId: string): void {
    const qIdx = this.queue.indexOf(projectId);
    if (qIdx !== -1) this.queue.splice(qIdx, 1);

    const ctrl = this.activeJobs.get(projectId);
    if (ctrl) {
      ctrl.pauseRequested = true;
      this.repo.addLog({
        projectId,
        level: 'warn',
        category: 'pipeline',
        message: 'Pause requested. Finishing current atomic checkpoint before pausing...',
      });
    } else {
      this.repo.updateProject(projectId, { status: 'paused' });
    }
  }

  public async resume(projectId: string): Promise<void> {
    const proj = this.repo.getProject(projectId);
    const stages = this.repo.getStages(projectId);
    for (const st of stages) {
      if (st.status === 'paused' || st.status === 'failed') {
        this.repo.updateStage(projectId, st.stageKey, { status: 'pending', errorMessage: null });
      }
    }
    this.repo.addLog({
      projectId,
      stageKey: proj.currentStage,
      level: 'info',
      category: 'pipeline',
      message: 'Resuming documentary production from last completed checkpoint...',
    });
    await this.start(projectId);
  }

  public cancel(projectId: string): void {
    const qIdx = this.queue.indexOf(projectId);
    if (qIdx !== -1) this.queue.splice(qIdx, 1);

    const ctrl = this.activeJobs.get(projectId);
    if (ctrl) {
      ctrl.cancelRequested = true;
      ctrl.abortController.abort();
    } else {
      this.repo.updateProject(projectId, { status: 'cancelled' });
    }
    const rCtrl = this.activeRenders.get(projectId);
    if (rCtrl) rCtrl.abort();
  }

  public async retryStage(projectId: string, stageKey: PipelineStageKey): Promise<void> {
    this.repo.updateStage(projectId, stageKey, {
      status: 'pending',
      progress: 0,
      errorMessage: null,
      errorCategory: null,
      recommendedAction: null,
    });
    await this.start(projectId);
  }

  public async skipStage(projectId: string, stageKey: PipelineStageKey): Promise<void> {
    const meta = PIPELINE_STAGES.find((s) => s.key === stageKey);
    if (!meta?.optional) {
      throw new Error(`Stage "${meta?.name ?? stageKey}" is mandatory and cannot be skipped.`);
    }
    this.repo.updateStage(projectId, stageKey, {
      status: 'skipped',
      progress: 100,
      completedAt: new Date().toISOString(),
      outputSummary: 'Skipped by user confirmation.',
    });
    this.repo.addLog({
      projectId,
      stageKey,
      level: 'warn',
      category: 'pipeline',
      message: `Optional stage "${meta.name}" skipped by user.`,
    });
  }

  public async approveCharacters(projectId: string): Promise<void> {
    const chars = this.repo.getArtifact<CharacterReference[]>(projectId, 'characters') ?? [];
    const approved = chars.map((c) => ({ ...c, approved: true }));
    this.repo.saveArtifact(projectId, 'characters', approved);
    this.repo.updateStage(projectId, 'character_image_generation', {
      status: 'completed',
      progress: 100,
      completedAt: new Date().toISOString(),
      outputSummary: `${approved.length} character references approved.`,
    });
    await this.resume(projectId);
  }

  private async runLoop(projectId: string, ctrl: ActiveJobControl): Promise<void> {
    const settings = this.repo.getSettings();

    for (const stageMeta of PIPELINE_STAGES) {
      if (ctrl.cancelRequested) {
        this.repo.updateProject(projectId, { status: 'cancelled' });
        this.repo.addLog({ projectId, stageKey: stageMeta.key, level: 'warn', category: 'pipeline', message: 'Production cancelled. Completed assets were preserved.' });
        return;
      }
      if (ctrl.pauseRequested) {
        this.repo.updateProject(projectId, { status: 'paused', currentStage: stageMeta.key });
        this.repo.addLog({ projectId, stageKey: stageMeta.key, level: 'warn', category: 'pipeline', message: `Production paused safely before ${stageMeta.name}.` });
        return;
      }

      const stages = this.repo.getStages(projectId);
      const currentState = stages.find((s) => s.stageKey === stageMeta.key);
      if (currentState?.status === 'completed' || currentState?.status === 'skipped') {
        continue;
      }

      const project = this.repo.getProject(projectId);
      this.repo.updateProject(projectId, { currentStage: stageMeta.key, status: 'running' });
      this.repo.updateStage(projectId, stageMeta.key, {
        status: 'running',
        progress: 5,
        attempts: (currentState?.attempts ?? 0) + 1,
        startedAt: new Date().toISOString(),
        errorMessage: null,
        errorCategory: null,
        recommendedAction: null,
      });
      this.emitProgress(projectId, stageMeta.key, 'running', 5, `Starting ${stageMeta.name}...`);

      try {
        const outcome = await this.executeSingleStage(project, stageMeta.key, ctrl);

        if (outcome === 'paused') {
          this.repo.updateStage(projectId, stageMeta.key, { status: 'paused' });
          this.repo.updateProject(projectId, { status: 'paused' });
          return;
        }
        if (outcome === 'waiting_approval') {
          this.repo.updateStage(projectId, stageMeta.key, { status: 'waiting_approval', progress: 100 });
          this.repo.updateProject(projectId, { status: 'waiting_approval' });
          if (settings.notifications.onApprovalNeeded) {
            this.repo.addNotification({
              title: 'Approval Required',
              message: `${project.name} is waiting at ${stageMeta.name}.`,
              level: 'info',
              projectId,
            });
          }
          return;
        }
        if (outcome === 'stop_ready') {
          this.repo.updateStage(projectId, stageMeta.key, {
            status: 'completed',
            progress: 100,
            completedAt: new Date().toISOString(),
          });
          // Mark remaining YouTube upload stages as skipped/pending cleanly and finish production
          this.repo.updateProject(projectId, { status: 'completed', overallProgress: 100 });
          if (settings.notifications.onStageComplete) {
            this.repo.addNotification({
              title: 'Documentary Production Complete',
              message: `"${project.name}" finished rendering and verification!`,
              level: 'success',
              projectId,
            });
          }
          return;
        }

        const refreshed = this.repo.getProject(projectId);
        this.repo.updateStage(projectId, stageMeta.key, {
          status: 'completed',
          progress: 100,
          completedAt: new Date().toISOString(),
          activeModel: refreshed.activeModel,
        });
        this.emitProgress(projectId, stageMeta.key, 'completed', 100, `Completed ${stageMeta.name}`);
      } catch (err) {
        if (ctrl.cancelRequested) {
          this.repo.updateStage(projectId, stageMeta.key, { status: 'cancelled' });
          this.repo.updateProject(projectId, { status: 'cancelled' });
          return;
        }
        const classified = classifyAiError(err);
        this.repo.updateStage(projectId, stageMeta.key, {
          status: 'failed',
          errorMessage: classified.message,
          errorCategory: classified.category,
          recommendedAction: classified.recommendedAction,
        });
        this.repo.updateProject(projectId, { status: 'failed' });
        this.repo.addLog({
          projectId,
          stageKey: stageMeta.key,
          level: 'error',
          category: classified.category,
          message: `Stage ${stageMeta.name} failed: ${classified.message}`,
          details: classified.recommendedAction,
        });
        this.emitProgress(projectId, stageMeta.key, 'failed', 0, classified.message);
        if (settings.notifications.onFailure) {
          this.repo.addNotification({
            title: `Stage Failed: ${stageMeta.name}`,
            message: classified.message,
            level: 'error',
            projectId,
          });
        }
        return;
      }
    }

    this.repo.updateProject(projectId, { status: 'completed', overallProgress: 100 });
    this.repo.addNotification({
      title: 'Documentary Production Complete',
      message: `All stages completed for "${this.repo.getProject(projectId).name}".`,
      level: 'success',
      projectId,
    });
  }

  private async executeSingleStage(
    project: ProjectRecord,
    stageKey: PipelineStageKey,
    ctrl: ActiveJobControl
  ): Promise<'completed' | 'paused' | 'waiting_approval' | 'stop_ready'> {
    const settings = this.repo.getSettings();

    switch (stageKey) {
      case 'topic_research': {
        const report = await executeTopicResearch(project, this.router, this.repo);
        this.repo.saveArtifact(project.id, 'research', report);
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `${report.keyVerifiedFacts.length} verified facts, ${report.sources.length} sources.`,
        });
        return 'completed';
      }

      case 'research_verification': {
        const research = this.repo.getArtifact<ResearchReport>(project.id, 'research');
        if (!research) throw new Error('Missing research report from Stage 01.');
        const verified = await verifyResearchReport(project, research, this.router);
        this.repo.saveArtifact(project.id, 'research', verified);
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `Confidence ${verified.researchConfidence}%, ${verified.factCheckWarnings.length} warnings.`,
        });
        return 'completed';
      }

      case 'script_generation': {
        const research = this.repo.getArtifact<ResearchReport>(project.id, 'research');
        if (!research) throw new Error('Missing verified research report.');
        const script = await executeScriptGeneration(project, research, this.router, this.repo);
        this.repo.saveArtifact(project.id, 'script', script);
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `${script.sections.length} sections, ${script.wordCount} words (~${Math.round(script.estimatedDurationSeconds / 60)}m).`,
        });
        return 'completed';
      }

      case 'script_quality_review': {
        const research = this.repo.getArtifact<ResearchReport>(project.id, 'research');
        const script = this.repo.getArtifact<ScriptDocument>(project.id, 'script');
        if (!research || !script) throw new Error('Missing research or script.');
        const reviewed = await reviewScriptQuality(project, research, script, this.router);
        this.repo.saveArtifact(project.id, 'script', reviewed);
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `Factual alignment ${reviewed.qualityReview?.factualAlignmentScore ?? 0}%.`,
        });
        return 'completed';
      }

      case 'voiceover_generation': {
        const script = this.repo.getArtifact<ScriptDocument>(project.id, 'script');
        if (!script) throw new Error('Missing script document.');
        const vo = await executeVoiceoverGeneration(project, script, this.router, this.repo);
        this.repo.saveArtifact(project.id, 'voiceover', vo);
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `Voice "${vo.voiceUsed}" generated ${vo.totalDurationSeconds.toFixed(1)}s (${vo.segments.length} segments).`,
        });
        return 'completed';
      }

      case 'voiceover_quality_check': {
        const vo = this.repo.getArtifact<VoiceoverManifest>(project.id, 'voiceover');
        if (!vo || !fs.existsSync(vo.mergedFilePath)) {
          throw new Error('Voiceover file missing on disk.');
        }
        const probe = await probeMedia(vo.mergedFilePath, settings.export.ffprobePath);
        if (!probe.hasAudio || probe.durationSec < 1) {
          throw new Error('Voiceover audio integrity check failed: empty or invalid audio.');
        }
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `Verified ${probe.durationSec.toFixed(1)}s, Peak ${vo.qualityCheck.peakDb.toFixed(1)} dB, Clipping=${vo.qualityCheck.clippingDetected}.`,
        });
        return 'completed';
      }

      case 'voiceover_transcription': {
        const script = this.repo.getArtifact<ScriptDocument>(project.id, 'script');
        const vo = this.repo.getArtifact<VoiceoverManifest>(project.id, 'voiceover');
        if (!script || !vo) throw new Error('Missing script or voiceover.');
        const tr = await executeTranscription(project, script, vo, this.router, this.repo);
        this.repo.saveArtifact(project.id, 'transcript', tr);
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `Transcribed ${tr.sentences.length} sentences (${tr.words.length} word timestamps).`,
        });
        return 'completed';
      }

      case 'timestamp_scene_analysis': {
        const tr = this.repo.getArtifact<TranscriptData>(project.id, 'transcript');
        if (!tr) throw new Error('Missing transcript.');
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `Audio source-of-truth duration ${tr.audioDurationSec.toFixed(1)}s with ${tr.pauses.length} natural pauses.`,
        });
        return 'completed';
      }

      case 'character_identification': {
        const script = this.repo.getArtifact<ScriptDocument>(project.id, 'script');
        if (!script) throw new Error('Missing script.');
        const existing = this.repo.getArtifact<CharacterReference[]>(project.id, 'characters');
        if (existing && existing.length > 0) {
          this.repo.updateStage(project.id, stageKey, {
            outputSummary: `${existing.length} recurring characters ready.`,
          });
          return 'completed';
        }
        const chars = await executeCharacterIdentificationAndPrompts(project, script, this.router, this.repo);
        this.repo.saveArtifact(project.id, 'characters', chars);
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `Identified ${chars.length} recurring characters (${chars.map((c) => c.tag).join(', ') || 'none'}).`,
        });
        return 'completed';
      }

      case 'character_prompt_generation': {
        const chars = this.repo.getArtifact<CharacterReference[]>(project.id, 'characters') ?? [];
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `${chars.length} character reference prompts prepared.`,
        });
        return 'completed';
      }

      case 'character_image_generation': {
        const chars = this.repo.getArtifact<CharacterReference[]>(project.id, 'characters') ?? [];
        if (chars.length === 0) {
          this.repo.updateStage(project.id, stageKey, {
            outputSummary: 'No recurring named characters required.',
          });
          return 'completed';
        }
        const generated = await executeCharacterImageGeneration(project, chars, this.router, this.repo);
        this.repo.saveArtifact(project.id, 'characters', generated);
        if (!project.config.autoApproveCharacters && generated.some((c) => !c.approved)) {
          return 'waiting_approval';
        }
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `Generated & verified ${generated.length} character reference sheets.`,
        });
        return 'completed';
      }

      case 'scene_prompt_generation': {
        const tr = this.repo.getArtifact<TranscriptData>(project.id, 'transcript');
        if (!tr) throw new Error('Missing transcript.');
        const existing = this.repo.getArtifact<StoryboardScene[]>(project.id, 'scenes') ?? [];
        if (existing.length > 0) {
          this.repo.updateStage(project.id, stageKey, {
            outputSummary: `Resuming with ${existing.length} saved scene prompts.`,
          });
          return 'completed';
        }
        const chars = this.repo.getArtifact<CharacterReference[]>(project.id, 'characters') ?? [];
        const scenes = await executeStoryboardAndScenePrompts(project, tr, chars, this.router, this.repo);
        this.repo.saveArtifact(project.id, 'scenes', scenes);
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `Generated ${scenes.length} timestamped scene prompts.`,
        });
        return 'completed';
      }

      case 'storyboard_generation': {
        const scenes = this.repo.getArtifact<StoryboardScene[]>(project.id, 'scenes') ?? [];
        if (scenes.length === 0) throw new Error('No storyboard scenes generated.');
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `${scenes.length} storyboard visual beats locked to audio timestamps.`,
        });
        return 'completed';
      }

      case 'image_generation': {
        const scenes = this.repo.getArtifact<StoryboardScene[]>(project.id, 'scenes') ?? [];
        const chars = this.repo.getArtifact<CharacterReference[]>(project.id, 'characters') ?? [];
        if (scenes.length === 0) throw new Error('Storyboard is empty.');

        const imagesDir = path.join(project.rootPath, 'images');
        fs.mkdirSync(imagesDir, { recursive: true });
        const batchSize = Math.max(1, project.config.imageBatchSize || 10);
        const maxRetries = Math.max(1, settings.imageGeneration.maxRetriesPerAsset || 3);
        const totalBatches = Math.ceil(scenes.length / batchSize);
        let generatedTotal = scenes.filter((s) => s.imagePath && fs.existsSync(s.imagePath)).length;

        for (let b = 0; b < totalBatches; b++) {
          if (ctrl.cancelRequested) throw new Error('Cancelled by user.');
          if (ctrl.pauseRequested) return 'paused';

          const startIdx = b * batchSize;
          const batchSlice = scenes.slice(startIdx, startIdx + batchSize);
          const batchNum = b + 1;
          const batchStartMs = Date.now();
          let successCount = 0;
          let failedCount = 0;
          let retryCount = 0;
          let activeModel = settings.aiProviders.primaryImageModel;
          let activeProvider = 'gemini';
          let lastBatchError: string | null = null;

          const batchRecord: ImageBatchRecord = {
            id: `${project.id}:batch:${batchNum}`,
            projectId: project.id,
            batchNumber: batchNum,
            sceneIds: batchSlice.map((s) => s.sceneId),
            status: 'running',
            totalCount: batchSlice.length,
            successCount: 0,
            failedCount: 0,
            retryCount: 0,
            provider: activeProvider,
            model: activeModel,
            durationMs: 0,
            errorDetails: null,
            updatedAt: new Date().toISOString(),
          };
          this.repo.upsertImageBatch(batchRecord);

          for (let j = 0; j < batchSlice.length; j++) {
            if (ctrl.cancelRequested) throw new Error('Cancelled by user.');
            if (ctrl.pauseRequested) return 'paused';

            const globalIdx = startIdx + j;
            const sc = scenes[globalIdx];
            const safeFileId = sc.sceneId.replace('#', 'scene_');
            const outPath = path.join(imagesDir, `${String(globalIdx + 1).padStart(4, '0')}_${safeFileId}.png`);

            // Skip already verified scene image on resume!
            if (sc.imagePath && fs.existsSync(sc.imagePath) && (sc.imageStatus === 'completed' || sc.imageStatus === 'verified')) {
              const check = await inspectImageFile(sc.imagePath, project.config.aspectRatio);
              if (check.valid) {
                successCount += 1;
                continue;
              }
            }

            // Prepare character reference images if scene references @Name
            const refPayload: Array<{ mimeType: string; base64Data: string; label?: string }> = [];
            for (const ch of chars) {
              if (
                ch.imagePath &&
                fs.existsSync(ch.imagePath) &&
                (sc.characters.includes(ch.mention) || sc.prompt.includes(ch.mention))
              ) {
                refPayload.push({
                  mimeType: 'image/png',
                  base64Data: fs.readFileSync(ch.imagePath).toString('base64'),
                  label: ch.mention,
                });
              }
            }

            let done = false;
            for (let attempt = 1; attempt <= maxRetries; attempt++) {
              try {
                const ctx = makeAiCtx(
                  project,
                  `14. Image Batch ${batchNum} (${sc.sceneId})`,
                  'image',
                  undefined,
                  'image'
                );
                const imgRes = await this.router.runImage(ctx, {
                  prompt: sc.prompt,
                  aspectRatio: project.config.aspectRatio,
                  imageSize: settings.imageGeneration.imageSize,
                  referenceImages: refPayload,
                });
                fs.writeFileSync(outPath, imgRes.imageBytes);
                const check = await inspectImageFile(outPath, project.config.aspectRatio);
                if (!check.valid) {
                  throw new Error(check.error || 'Generated image failed integrity check.');
                }

                activeModel = imgRes.model;
                activeProvider = imgRes.provider;
                scenes[globalIdx] = {
                  ...sc,
                  imagePath: outPath,
                  imageStatus: 'completed',
                  retries: attempt - 1,
                  width: check.width,
                  height: check.height,
                  fileSizeBytes: check.sizeBytes,
                  perceptualHash: check.perceptualHash,
                  qcLabel: 'MATCHED',
                  modelUsed: imgRes.model,
                  errorMessage: undefined,
                };
                this.repo.upsertAsset({
                  id: `${project.id}:img:${globalIdx + 1}`,
                  projectId: project.id,
                  kind: 'image',
                  name: `${sc.sceneId} · ${sc.shotType}`,
                  sceneId: sc.sceneId,
                  filePath: outPath,
                  mimeType: 'image/png',
                  sizeBytes: check.sizeBytes,
                  width: check.width,
                  height: check.height,
                  durationSec: sc.durationSec,
                  prompt: sc.prompt,
                  provider: imgRes.provider,
                  model: imgRes.model,
                  verified: true,
                  metadataJson: { batchNumber: batchNum, startSec: sc.startSec, endSec: sc.endSec },
                });

                done = true;
                successCount += 1;
                generatedTotal += 1;
                break;
              } catch (err) {
                retryCount += attempt < maxRetries ? 1 : 0;
                lastBatchError = err instanceof Error ? err.message : String(err);
                scenes[globalIdx] = {
                  ...sc,
                  imageStatus: 'failed',
                  retries: attempt,
                  qcLabel: 'MISSING IMAGE',
                  errorMessage: lastBatchError,
                };
                if (attempt < maxRetries) {
                  await new Promise((r) => setTimeout(r, 1000 * attempt));
                }
              }
            }

            if (!done) {
              failedCount += 1;
            }

            // Persist after each asset so nothing is ever lost!
            this.repo.saveArtifact(project.id, 'scenes', scenes);
            const stagePct = Math.round(((startIdx + j + 1) / scenes.length) * 100);
            this.repo.updateStage(project.id, stageKey, { progress: stagePct });
            this.emitProgress(
              project.id,
              stageKey,
              'running',
              stagePct,
              `Batch ${batchNum}/${totalBatches}: scene ${j + 1}/${batchSlice.length} (${sc.sceneId})`,
              { batchNumber: batchNum, generatedAssetCount: generatedTotal }
            );
          }

          this.repo.upsertImageBatch({
            ...batchRecord,
            status: failedCount === 0 ? 'completed' : successCount > 0 ? 'partial' : 'failed',
            successCount,
            failedCount,
            retryCount,
            provider: activeProvider,
            model: activeModel,
            durationMs: Date.now() - batchStartMs,
            errorDetails: lastBatchError,
            updatedAt: new Date().toISOString(),
          });

          if (failedCount === batchSlice.length) {
            throw new Error(`Image batch ${batchNum} failed completely: ${lastBatchError}`);
          }
        }

        const missingAfterAll = scenes.filter((s) => !s.imagePath || !fs.existsSync(s.imagePath));
        if (missingAfterAll.length > 0) {
          throw new Error(
            `${missingAfterAll.length} scene image(s) failed generation after retries (${missingAfterAll.map((m) => m.sceneId).slice(0, 5).join(', ')}). Click Retry Stage to regenerate missing frames without losing completed images.`
          );
        }

        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `Generated ${scenes.length} scene images across ${totalBatches} automatic batches of ${batchSize}.`,
        });
        return 'completed';
      }

      case 'special_clips_generation': {
        if (!settings.videoEditing.enableSpecialClips) {
          this.repo.updateStage(project.id, stageKey, { outputSummary: 'Special clips disabled in settings.' });
          return 'completed';
        }
        const vo = this.repo.getArtifact<VoiceoverManifest>(project.id, 'voiceover');
        if (!vo) throw new Error('Missing voiceover manifest.');
        const clips = await executeSpecialClipsGeneration(project, vo, this.repo);
        this.repo.saveArtifact(project.id, 'special_clips', clips);
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `Generated ${clips.length} reusable engagement clips.`,
        });
        return 'completed';
      }

      case 'asset_verification': {
        const scenes = this.repo.getArtifact<StoryboardScene[]>(project.id, 'scenes') ?? [];
        const verified = await executeAssetVerification(project, scenes, this.repo);
        const broken = verified.filter((s) => s.imageStatus === 'failed');
        if (broken.length > 0) {
          throw new Error(`Asset verification flagged ${broken.length} missing/corrupt scene images.`);
        }
        const dups = verified.filter((s) => s.qcLabel === 'DUPLICATE').length;
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `Verified ${verified.length} assets (${dups} similarity warnings).`,
        });
        return 'completed';
      }

      case 'timeline_construction':
      case 'automated_video_editing':
      case 'captions_generation':
      case 'music_sound_design': {
        // Construct & refine full multi-track timeline + captions + music/SFX deterministically
        const script = this.repo.getArtifact<ScriptDocument>(project.id, 'script');
        const vo = this.repo.getArtifact<VoiceoverManifest>(project.id, 'voiceover');
        const tr = this.repo.getArtifact<TranscriptData>(project.id, 'transcript');
        const scenes = this.repo.getArtifact<StoryboardScene[]>(project.id, 'scenes') ?? [];
        const specialClips = this.repo.getArtifact<SpecialClipItem[]>(project.id, 'special_clips') ?? [];
        if (!script || !vo || !tr) throw new Error('Missing script, voiceover, or transcript for timeline.');

        const { timeline, updatedScenes } = buildDocumentaryTimeline({
          project,
          script,
          voiceover: vo,
          transcript: tr,
          scenes,
          specialClips,
          settings,
        });

        this.repo.saveArtifact(project.id, 'scenes', updatedScenes);
        this.repo.saveArtifact(project.id, 'timeline', timeline);
        fs.writeFileSync(
          path.join(project.rootPath, 'timeline', 'timeline.json'),
          JSON.stringify(timeline, null, 2),
          'utf8'
        );

        const capCount = timeline.tracks.find((t) => t.type === 'caption')?.clips.length ?? 0;
        const sfxCount = timeline.tracks.find((t) => t.type === 'sfx')?.clips.length ?? 0;
        const musicCount = timeline.tracks.find((t) => t.type === 'music')?.clips.length ?? 0;
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `Timeline synced (${timeline.totalDurationSec.toFixed(1)}s, ${capCount} captions, ${musicCount} music beds, ${sfxCount} SFX).`,
        });
        return 'completed';
      }

      case 'thumbnail_generation': {
        const script = this.repo.getArtifact<ScriptDocument>(project.id, 'script');
        if (!script) throw new Error('Missing script.');
        const existing = this.repo.getArtifact<ThumbnailOption[]>(project.id, 'thumbnails') ?? [];
        if (existing.length > 0 && existing.every((t) => fs.existsSync(t.finalImagePath))) {
          this.repo.updateStage(project.id, stageKey, { outputSummary: `${existing.length} thumbnails ready.` });
          return 'completed';
        }
        const options = await executeThumbnailGeneration(project, script, this.router, this.repo);
        this.repo.saveArtifact(project.id, 'thumbnails', options);
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `Generated ${options.length} 1280x720 YouTube thumbnails.`,
        });
        return 'completed';
      }

      case 'metadata_generation': {
        const research = this.repo.getArtifact<ResearchReport>(project.id, 'research');
        const script = this.repo.getArtifact<ScriptDocument>(project.id, 'script');
        const tr = this.repo.getArtifact<TranscriptData>(project.id, 'transcript');
        if (!research || !script || !tr) throw new Error('Missing research, script, or transcript.');
        const meta = await executeMetadataGeneration(project, research, script, tr, this.router, this.repo);
        this.repo.saveArtifact(project.id, 'youtube_metadata', meta);
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `Title "${meta.title}", ${meta.chapters.length} chapters, ${meta.tags.length} tags.`,
        });
        return 'completed';
      }

      case 'final_quality_control': {
        const vo = this.repo.getArtifact<VoiceoverManifest>(project.id, 'voiceover');
        const tr = this.repo.getArtifact<TranscriptData>(project.id, 'transcript');
        const scenes = this.repo.getArtifact<StoryboardScene[]>(project.id, 'scenes') ?? [];
        const timeline = this.repo.getArtifact<TimelineProject>(project.id, 'timeline');
        if (!vo || !tr || !timeline) throw new Error('Missing production timeline artifacts for QC.');
        const qc = evaluateQualityControl({ voiceover: vo, transcript: tr, scenes, timeline });
        this.repo.saveArtifact(project.id, 'quality_report', qc);
        if (!qc.overallPassed) {
          throw new Error(`Quality control failed: ${qc.checks.filter((c) => c.status === 'fail').map((c) => c.details).join('; ')}`);
        }
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `QC Score ${qc.score}/100 (${qc.checks.length} checks).`,
        });
        return 'completed';
      }

      case 'video_rendering': {
        const timeline = this.repo.getArtifact<TimelineProject>(project.id, 'timeline');
        if (!timeline) throw new Error('Missing timeline for rendering.');
        const result = await this.renderVideo(project.id, project.config.outputQuality, false);
        this.repo.saveArtifact(project.id, 'render_result', result);
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `Rendered ${path.basename(result.outputPath)} (${(result.fileSizeBytes / (1024 * 1024)).toFixed(1)} MB).`,
        });
        return 'completed';
      }

      case 'final_video_verification': {
        const rr = this.repo.getArtifact<RenderResult>(project.id, 'render_result');
        if (!rr || !fs.existsSync(rr.outputPath)) {
          throw new Error('Rendered MP4 file does not exist.');
        }
        const probe = await probeMedia(rr.outputPath, settings.export.ffprobePath);
        if (!probe.hasVideo || !probe.hasAudio || probe.durationSec < 1) {
          throw new Error('Final FFprobe verification failed: invalid video/audio streams.');
        }
        this.repo.upsertAsset({
          id: `${project.id}:export:final`,
          projectId: project.id,
          kind: 'export',
          name: `Final Export (${rr.preset})`,
          sceneId: null,
          filePath: rr.outputPath,
          mimeType: 'video/mp4',
          sizeBytes: probe.sizeBytes,
          width: probe.width,
          height: probe.height,
          durationSec: probe.durationSec,
          prompt: null,
          provider: 'local_ffmpeg',
          model: `${probe.videoCodec}+${probe.audioCodec}`,
          verified: true,
          metadataJson: { preset: rr.preset },
        });
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `Verified ${probe.width}x${probe.height} ${probe.videoCodec}/${probe.audioCodec} (${probe.durationSec.toFixed(1)}s).`,
        });
        return 'completed';
      }

      case 'project_packaging': {
        const bundle = this.repo.getProjectBundle(project.id);
        const summaryPath = path.join(project.rootPath, 'project_data', 'export_summary.json');
        fs.writeFileSync(summaryPath, JSON.stringify({
          projectId: project.id,
          name: project.name,
          exportedAt: new Date().toISOString(),
          render: bundle.renderResult,
          thumbnail: bundle.thumbnails.find((t) => t.selected) ?? bundle.thumbnails[0] ?? null,
          metadata: bundle.youtubeMetadata,
        }, null, 2), 'utf8');
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: 'Project package and manifest verified.',
        });
        if (!project.config.autoPrepareYoutube) {
          return 'stop_ready';
        }
        return 'completed';
      }

      case 'youtube_upload_preparation': {
        const rr = this.repo.getArtifact<RenderResult>(project.id, 'render_result');
        const meta = this.repo.getArtifact<YouTubeMetadata>(project.id, 'youtube_metadata');
        if (!rr || !meta) throw new Error('Missing rendered video or YouTube metadata.');
        const existing = this.repo.getArtifact<YouTubeUploadRecord>(project.id, 'youtube_upload');
        const prepared: YouTubeUploadRecord = existing ?? {
          status: 'prepared',
          approvedForPublic: false,
          approvedAt: null,
          videoId: null,
          videoUrl: null,
          privacyStatus: settings.youtube.defaultPrivacy || 'private',
          thumbnailUploaded: false,
          processingStatus: null,
          uploadedAt: null,
          verifiedAt: null,
          errorMessage: null,
        };
        this.repo.saveArtifact(project.id, 'youtube_upload', prepared);
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `Prepared upload package (default visibility: ${prepared.privacyStatus}).`,
        });
        return 'completed';
      }

      case 'user_publishing_approval': {
        const up = this.repo.getArtifact<YouTubeUploadRecord>(project.id, 'youtube_upload');
        const ytStatus = this.youtube.getConnectionStatus();
        if (!ytStatus.connected || !up?.approvedForPublic) {
          this.repo.saveArtifact(project.id, 'youtube_upload', {
            ...(up ?? {
              approvedForPublic: false,
              approvedAt: null,
              videoId: null,
              videoUrl: null,
              privacyStatus: 'private',
              thumbnailUploaded: false,
              processingStatus: null,
              uploadedAt: null,
              verifiedAt: null,
              errorMessage: null,
            }),
            status: 'awaiting_approval',
          });
          this.repo.updateStage(project.id, stageKey, {
            outputSummary: ytStatus.connected
              ? 'Waiting for explicit user approval to upload to YouTube.'
              : 'Ready to publish — connect YouTube account in Settings and approve upload.',
          });
          return 'waiting_approval';
        }
        return 'completed';
      }

      case 'youtube_upload': {
        const res = await this.performYouTubeUpload(project.id);
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `Uploaded video ID ${res.videoId}.`,
        });
        return 'completed';
      }

      case 'upload_verification': {
        const up = this.repo.getArtifact<YouTubeUploadRecord>(project.id, 'youtube_upload');
        if (!up?.videoId || up.status !== 'verified') {
          throw new Error('YouTube upload not confirmed by platform.');
        }
        this.repo.updateStage(project.id, stageKey, {
          outputSummary: `Confirmed live on YouTube (${up.videoUrl}).`,
        });
        return 'completed';
      }
    }
  }

  public async renderVideo(projectId: string, preset: OutputQuality, previewOnly = false): Promise<RenderResult> {
    const project = this.repo.getProject(projectId);
    const timeline = this.repo.getArtifact<TimelineProject>(projectId, 'timeline');
    if (!timeline) throw new Error('Cannot render: timeline not yet generated.');
    const settings = this.repo.getSettings();

    const abortCtrl = new AbortController();
    this.activeRenders.set(projectId, abortCtrl);

    try {
      const result = await renderDocumentaryVideo({
        project,
        timeline,
        preset,
        previewOnly,
        customFfmpeg: settings.export.ffmpegPath,
        customFfprobe: settings.export.ffprobePath,
        signal: abortCtrl.signal,
        onProgress: (percent, phase, etaSeconds) => {
          this.onRenderProgress?.({ projectId, percent, phase, etaSeconds });
        },
      });
      if (!previewOnly) {
        this.repo.saveArtifact(projectId, 'render_result', result);
      }
      return result;
    } finally {
      this.activeRenders.delete(projectId);
    }
  }

  public cancelRender(projectId: string): void {
    this.activeRenders.get(projectId)?.abort();
  }

  public async performYouTubeUpload(
    projectId: string,
    privacyOverride?: 'private' | 'unlisted' | 'public'
  ): Promise<YouTubeUploadRecord> {
    const project = this.repo.getProject(projectId);
    const meta = this.repo.getArtifact<YouTubeMetadata>(projectId, 'youtube_metadata');
    const rr = this.repo.getArtifact<RenderResult>(projectId, 'render_result');
    const thumbs = this.repo.getArtifact<ThumbnailOption[]>(projectId, 'thumbnails') ?? [];
    const selectedThumb = thumbs.find((t) => t.selected) ?? thumbs[0] ?? null;
    const uploadState =
      this.repo.getArtifact<YouTubeUploadRecord>(projectId, 'youtube_upload') ?? {
        status: 'prepared',
        approvedForPublic: false,
        approvedAt: null,
        videoId: null,
        videoUrl: null,
        privacyStatus: 'private',
        thumbnailUploaded: false,
        processingStatus: null,
        uploadedAt: null,
        verifiedAt: null,
        errorMessage: null,
      };

    if (!meta || !rr) throw new Error('Render video and metadata before uploading.');

    const res = await this.youtube.uploadVideo({
      project,
      metadata: meta,
      renderResult: rr,
      thumbnail: selectedThumb,
      uploadState,
      privacyOverride,
    });
    this.repo.saveArtifact(projectId, 'youtube_upload', res);
    return res;
  }

  public async regenerateAsset(projectId: string, assetId: string): Promise<void> {
    const project = this.repo.getProject(projectId);
    const asset = this.repo.getAssetById(assetId);
    if (!asset || asset.projectId !== projectId) throw new Error('Asset not found.');

    if (asset.kind === 'image' && asset.sceneId) {
      const scenes = this.repo.getArtifact<StoryboardScene[]>(projectId, 'scenes') ?? [];
      const idx = scenes.findIndex((s) => s.sceneId === asset.sceneId);
      if (idx === -1) throw new Error(`Scene ${asset.sceneId} not found.`);
      const ctx = makeAiCtx(project, `Regenerate ${asset.sceneId}`, 'image', undefined, 'image');
      const imgRes = await this.router.runImage(ctx, {
        prompt: scenes[idx].prompt,
        aspectRatio: project.config.aspectRatio,
        imageSize: this.repo.getSettings().imageGeneration.imageSize,
      });
      fs.writeFileSync(asset.filePath, imgRes.imageBytes);
      const check = await inspectImageFile(asset.filePath, project.config.aspectRatio);
      if (!check.valid) throw new Error(check.error || 'Regenerated image invalid.');
      scenes[idx] = {
        ...scenes[idx],
        width: check.width,
        height: check.height,
        fileSizeBytes: check.sizeBytes,
        perceptualHash: check.perceptualHash,
        imageStatus: 'verified',
        qcLabel: 'MATCHED',
        modelUsed: imgRes.model,
      };
      this.repo.saveArtifact(projectId, 'scenes', scenes);
      this.repo.upsertAsset({
        ...asset,
        sizeBytes: check.sizeBytes,
        width: check.width,
        height: check.height,
        model: imgRes.model,
        verified: true,
      });
      return;
    }

    if (asset.kind === 'character_reference') {
      const chars = this.repo.getArtifact<CharacterReference[]>(projectId, 'characters') ?? [];
      const idx = chars.findIndex((c) => asset.id.endsWith(`:${c.camelName}`));
      if (idx === -1) throw new Error('Character reference not found.');
      const ctx = makeAiCtx(project, `Regenerate ${chars[idx].tag}`, 'image', undefined, 'image');
      const imgRes = await this.router.runImage(ctx, {
        prompt: chars[idx].prompt,
        aspectRatio: '16:9',
        imageSize: '1K',
      });
      fs.writeFileSync(asset.filePath, imgRes.imageBytes);
      const check = await inspectImageFile(asset.filePath, '16:9');
      chars[idx] = { ...chars[idx], modelUsed: imgRes.model, verified: check.valid };
      this.repo.saveArtifact(projectId, 'characters', chars);
      this.repo.upsertAsset({ ...asset, sizeBytes: check.sizeBytes, verified: check.valid });
      return;
    }

    throw new Error(`Regeneration for asset type "${asset.kind}" must be triggered from its stage.`);
  }

  public async replaceAsset(projectId: string, assetId: string, sourceFilePath: string): Promise<AssetRecord> {
    if (!fs.existsSync(sourceFilePath)) {
      throw new Error('Selected replacement file does not exist.');
    }
    const project = this.repo.getProject(projectId);
    const asset = this.repo.getAssetById(assetId);
    if (!asset || asset.projectId !== projectId) throw new Error('Asset not found.');

    fs.copyFileSync(sourceFilePath, asset.filePath);

    if (asset.kind === 'image' || asset.kind === 'character_reference' || asset.kind === 'thumbnail') {
      const check = await inspectImageFile(asset.filePath, project.config.aspectRatio);
      if (!check.valid) throw new Error(check.error || 'Replacement image is invalid.');
      if (asset.kind === 'image' && asset.sceneId) {
        const scenes = this.repo.getArtifact<StoryboardScene[]>(projectId, 'scenes') ?? [];
        const idx = scenes.findIndex((s) => s.sceneId === asset.sceneId);
        if (idx !== -1) {
          scenes[idx] = {
            ...scenes[idx],
            width: check.width,
            height: check.height,
            fileSizeBytes: check.sizeBytes,
            perceptualHash: check.perceptualHash,
            imageStatus: 'verified',
            qcLabel: 'MATCHED',
          };
          this.repo.saveArtifact(projectId, 'scenes', scenes);
        }
      }
      if (asset.kind === 'thumbnail') {
        const thumbs = this.repo.getArtifact<ThumbnailOption[]>(projectId, 'thumbnails') ?? [];
        const idx = thumbs.findIndex((t) => asset.id.endsWith(`:${t.id}`));
        if (idx !== -1) {
          await composeYouTubeThumbnail({
            rawImagePath: sourceFilePath,
            outPath: thumbs[idx].finalImagePath,
            titleOverlay: thumbs[idx].titleOverlay,
          });
        }
      }
      return this.repo.upsertAsset({
        ...asset,
        sizeBytes: check.sizeBytes,
        width: check.width,
        height: check.height,
        verified: true,
      });
    }

    const probe = await probeMedia(asset.filePath, this.repo.getSettings().export.ffprobePath);
    return this.repo.upsertAsset({
      ...asset,
      sizeBytes: probe.sizeBytes,
      durationSec: probe.durationSec,
      verified: probe.hasAudio || probe.hasVideo,
    });
  }
}
