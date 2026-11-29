import crypto from 'node:crypto';
import type { PublishingJobRecord, YouTubeUploadRecord } from '@shared/types';
import type { PublishingProgressEvent } from '@shared/ipc';
import type { StudioRepository } from '../db/repositories';
import { translateUplikaError, validateYouTubePublishInput } from './types';
import type { UplikaProvider } from './uplikaProvider';

const MAX_AUTO_BACKOFF_ATTEMPTS = 2;

export class PublishingService {
  private readonly repo: StudioRepository;
  private readonly uplika: UplikaProvider;
  private readonly activeAbort = new Map<string, AbortController>();
  private onProgress?: (ev: PublishingProgressEvent) => void;

  constructor(repo: StudioRepository, uplika: UplikaProvider) {
    this.repo = repo;
    this.uplika = uplika;
  }

  public setProgressCallback(cb: (ev: PublishingProgressEvent) => void): void {
    this.onProgress = cb;
  }

  private emit(job: PublishingJobRecord): void {
    this.onProgress?.({
      jobId: job.id,
      projectId: job.projectId,
      status: job.status,
      stageLabel: job.stageLabel,
      uploadProgress: job.uploadProgress,
      processingProgress: job.processingProgress,
      youtubeUrl: job.youtubeUrl,
      errorMessage: job.errorMessage,
    });
  }

  public listJobs(projectId?: string): PublishingJobRecord[] {
    return this.repo.listPublishingJobs(projectId);
  }

  public async prepareJob(projectId: string): Promise<PublishingJobRecord> {
    const bundle = this.repo.getProjectBundle(projectId);
    const settings = this.repo.getSettings();
    const existing = this.repo
      .listPublishingJobs(projectId)
      .find((j) => j.status !== 'cancelled' && j.status !== 'failed');
    if (existing) return existing;

    const thumb = bundle.thumbnails.find((t) => t.selected) ?? bundle.thumbnails[0] ?? null;
    const meta = bundle.youtubeMetadata;
    const chapterBlock =
      meta && meta.chapters.length > 0
        ? `\n\nChapters:\n${meta.chapters.map((c) => `${c.timestamp} ${c.title}`).join('\n')}`
        : '';

    const fullDescription = meta
      ? `${meta.description}${chapterBlock}`.slice(0, 4950)
      : bundle.script?.hook || bundle.project.topic;

    let destinationAccountId = settings.publishing.defaultYouTubeAccountId || null;
    let destinationChannelName: string | null = null;
    try {
      const summary = await this.uplika.getStatus();
      const activeYt = summary.youtubeAccounts.find((a) => a.id === destinationAccountId && a.status === 'active') ??
        summary.youtubeAccounts.find((a) => a.status === 'active') ??
        summary.youtubeAccounts[0];
      if (activeYt) {
        destinationAccountId = activeYt.id;
        destinationChannelName = activeYt.displayName || activeYt.handle || 'YouTube Channel';
      }
    } catch {
      // Allow preparing draft review even offline
    }

    const now = new Date().toISOString();
    const job: PublishingJobRecord = {
      id: crypto.randomUUID(),
      projectId,
      providerId: 'uplika',
      filePath: bundle.renderResult?.outputPath ?? '',
      thumbnailPath: thumb?.finalImagePath ?? null,
      title: (meta?.title || bundle.project.name).slice(0, 100),
      description: fullDescription,
      tags: meta?.tags ?? [],
      categoryId: meta?.categoryId || '27',
      destinationAccountId,
      destinationChannelName,
      privacyStatus: settings.publishing.defaultPrivacy || 'private',
      scheduledAt: null,
      scheduleMode: 'none',
      containsSyntheticMedia: settings.publishing.markAiGeneratedDefault,
      defaultLanguage: 'en',
      madeForKids: meta?.madeForKids ?? false,
      status: bundle.renderResult?.verified ? 'ready' : 'draft',
      stageLabel: bundle.renderResult?.verified ? 'Ready for review' : 'Waiting for rendered MP4',
      uploadProgress: null,
      processingProgress: null,
      videoMediaId: null,
      videoMediaExpiresAt: null,
      thumbnailMediaId: null,
      uplikaPostId: null,
      idempotencyKey: null,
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
    };

    return this.repo.upsertPublishingJob(job);
  }

  public async startUpload(input: {
    projectId: string;
    filePath: string;
    thumbnailPath: string | null;
    title: string;
    description: string;
    tags: string[];
    categoryId: string;
    destinationAccountId: string;
    privacyStatus: 'private' | 'unlisted' | 'public';
    scheduledAt: string | null;
    scheduleMode: 'none' | 'youtube_publish_at' | 'uplika_scheduled_at';
    containsSyntheticMedia: boolean;
    defaultLanguage: string;
    madeForKids: boolean;
    publicApproved: boolean;
  }): Promise<PublishingJobRecord> {
    const settings = this.repo.getSettings();
    if (!settings.publishing.uplikaEnabled) {
      throw new Error('Uplika publishing is currently disabled. Enable it in Settings → Publishing.');
    }

    if (input.privacyStatus === 'public' && !input.publicApproved) {
      throw new Error(
        'Public YouTube publishing requires explicit confirmation. Review the title, channel, and visibility and confirm before uploading.'
      );
    }

    const validation = validateYouTubePublishInput({
      title: input.title,
      description: input.description,
      tags: input.tags,
      privacyStatus: input.privacyStatus,
      scheduledAt: input.scheduledAt,
      scheduleMode: input.scheduleMode,
      filePath: input.filePath,
      thumbnailPath: input.thumbnailPath,
    });
    if (!validation.valid) {
      throw new Error(validation.errors.join(' '));
    }

    const summary = await this.uplika.getStatus();
    if (summary.status !== 'connected') {
      throw new Error(summary.lastError || 'Connect and test your Uplika API key in Settings → Publishing first.');
    }
    const targetAcc = summary.youtubeAccounts.find((a) => a.id === input.destinationAccountId);
    if (!targetAcc) {
      throw new Error('Selected YouTube channel is not connected in Uplika. Connect your channel first.');
    }
    if (targetAcc.status !== 'active') {
      throw new Error(`YouTube channel "${targetAcc.displayName || targetAcc.handle}" status is ${targetAcc.status}. Reconnect it in Uplika Connections.`);
    }

    const now = new Date().toISOString();
    const job: PublishingJobRecord = this.repo.upsertPublishingJob({
      id: crypto.randomUUID(),
      projectId: input.projectId,
      providerId: 'uplika',
      filePath: input.filePath,
      thumbnailPath: input.thumbnailPath,
      title: input.title.trim(),
      description: input.description,
      tags: input.tags,
      categoryId: input.categoryId || '27',
      destinationAccountId: targetAcc.id,
      destinationChannelName: targetAcc.displayName || targetAcc.handle || 'YouTube Channel',
      privacyStatus: input.privacyStatus,
      scheduledAt: input.scheduledAt,
      scheduleMode: input.scheduleMode,
      containsSyntheticMedia: input.containsSyntheticMedia,
      defaultLanguage: input.defaultLanguage || 'en',
      madeForKids: input.madeForKids,
      status: 'uploading',
      stageLabel: 'Preparing upload to Uplika...',
      uploadProgress: 0,
      processingProgress: null,
      videoMediaId: null,
      videoMediaExpiresAt: null,
      thumbnailMediaId: null,
      uplikaPostId: null,
      idempotencyKey: null,
      youtubeVideoId: null,
      youtubeUrl: null,
      warnings: validation.warnings,
      errorCode: null,
      errorMessage: null,
      retryCount: 0,
      retryable: true,
      publicApproved: input.publicApproved,
      createdAt: now,
      updatedAt: now,
      publishedAt: null,
    });

    this.emit(job);
    void this.executeJob(job.id);
    return job;
  }

  public approveJob(jobId: string, approved: boolean): PublishingJobRecord {
    const job = this.repo.getPublishingJob(jobId);
    if (!job) throw new Error('Publishing job not found.');
    const updated = this.repo.upsertPublishingJob({
      ...job,
      publicApproved: approved,
      status:
        job.status === 'awaiting_confirmation' || job.status === 'ready'
          ? approved
            ? 'ready'
            : 'awaiting_confirmation'
          : job.status,
      stageLabel: approved
        ? job.scheduledAt
          ? `Approved · Queued for Uplika schedule (${job.scheduledAt})`
          : 'Approved for Uplika publish'
        : 'Waiting for explicit publishing approval',
      updatedAt: new Date().toISOString(),
    });
    this.emit(updated);
    return updated;
  }

  public async dispatchExistingJob(jobId: string): Promise<PublishingJobRecord> {
    const job = this.repo.getPublishingJob(jobId);
    if (!job) throw new Error('Publishing job not found.');
    if (job.status === 'published' && job.youtubeVideoId) return job;

    const validation = validateYouTubePublishInput({
      title: job.title,
      description: job.description,
      tags: job.tags,
      privacyStatus: job.privacyStatus,
      scheduledAt: job.scheduledAt,
      scheduleMode: job.scheduleMode,
      filePath: job.filePath,
      thumbnailPath: job.thumbnailPath,
    });
    if (!validation.valid) {
      throw new Error(validation.errors.join(' '));
    }
    if (job.privacyStatus === 'public' && !job.publicApproved) {
      throw new Error('Public YouTube publishing requires explicit approval.');
    }

    const uploading = this.repo.upsertPublishingJob({
      ...job,
      status: 'uploading',
      stageLabel: 'Uploading via Uplika...',
      uploadProgress: 0,
      updatedAt: new Date().toISOString(),
    });
    this.emit(uploading);
    await this.executeJob(uploading.id);
    return this.repo.getPublishingJob(uploading.id) ?? uploading;
  }

  private async executeJob(jobId: string): Promise<void> {
    if (this.activeAbort.has(jobId)) return;
    const ctrl = new AbortController();
    this.activeAbort.set(jobId, ctrl);

    try {
      let current = this.repo.getPublishingJob(jobId);
      if (!current) return;

      for (let attempt = 0; attempt <= MAX_AUTO_BACKOFF_ATTEMPTS; attempt++) {
        if (ctrl.signal.aborted) return;
        try {
          const patch = await this.uplika.uploadAndPublish(current, {
            signal: ctrl.signal,
            onProgress: (p) => {
              const latest = this.repo.getPublishingJob(jobId);
              if (!latest) return;
              const next = this.repo.upsertPublishingJob({
                ...latest,
                ...p,
                updatedAt: new Date().toISOString(),
              });
              current = next;
              this.emit(next);
            },
          });

          const latest = this.repo.getPublishingJob(jobId);
          if (!latest) return;
          const finalJob = this.repo.upsertPublishingJob({
            ...latest,
            ...patch,
            updatedAt: new Date().toISOString(),
          });
          this.emit(finalJob);

          if (finalJob.status === 'published' || finalJob.status === 'scheduled') {
            this.syncProjectUploadArtifact(finalJob);
            this.repo.addLog({
              projectId: finalJob.projectId,
              stageKey: 'youtube_upload',
              level: 'success',
              category: 'publishing',
              message: `Uplika YouTube ${finalJob.status}: "${finalJob.title}" (${finalJob.youtubeUrl || finalJob.uplikaPostId})`,
            });
            this.repo.addNotification({
              title: finalJob.status === 'scheduled' ? 'YouTube Video Scheduled' : 'YouTube Video Published',
              message: `"${finalJob.title}" is ${finalJob.status} via Uplika.`,
              level: 'success',
              projectId: finalJob.projectId,
            });
          } else if (finalJob.status === 'failed') {
            this.repo.addLog({
              projectId: finalJob.projectId,
              stageKey: 'youtube_upload',
              level: 'error',
              category: 'publishing',
              message: `Uplika publishing failed (${finalJob.errorCode}): ${finalJob.errorMessage}`,
            });
          }
          return;
        } catch (err) {
          const translated = translateUplikaError(err);
          const isTransient =
            translated.retryable &&
            (translated.code === 'server_restarting' || translated.code === 'rate_limited') &&
            attempt < MAX_AUTO_BACKOFF_ATTEMPTS &&
            !ctrl.signal.aborted;

          if (isTransient) {
            const backoffMs = 2000 * Math.pow(2, attempt);
            const latest = this.repo.getPublishingJob(jobId);
            if (latest) {
              const waitJob = this.repo.upsertPublishingJob({
                ...latest,
                stageLabel: `Temporary Uplika limit/restart — retrying in ${Math.round(backoffMs / 1000)}s...`,
                updatedAt: new Date().toISOString(),
              });
              this.emit(waitJob);
            }
            await new Promise((r) => setTimeout(r, backoffMs));
            current = this.repo.getPublishingJob(jobId) ?? current;
            continue;
          }

          const latest = this.repo.getPublishingJob(jobId);
          if (latest) {
            const failedJob = this.repo.upsertPublishingJob({
              ...latest,
              status: ctrl.signal.aborted ? 'cancelled' : 'failed',
              stageLabel: ctrl.signal.aborted ? 'Cancelled by user' : 'Upload failed',
              errorCode: translated.code,
              errorMessage: translated.userMessage,
              retryable: translated.retryable,
              updatedAt: new Date().toISOString(),
            });
            this.emit(failedJob);
            this.repo.addLog({
              projectId: failedJob.projectId,
              stageKey: 'youtube_upload',
              level: ctrl.signal.aborted ? 'warn' : 'error',
              category: 'publishing',
              message: `Uplika upload stopped (${translated.code}): ${translated.userMessage}`,
            });
          }
          return;
        }
      }
    } finally {
      this.activeAbort.delete(jobId);
    }
  }

  public async retryJob(jobId: string): Promise<PublishingJobRecord> {
    const job = this.repo.getPublishingJob(jobId);
    if (!job) throw new Error('Publishing job not found.');

    if (job.status === 'published' && job.youtubeVideoId) {
      throw new Error('This documentary is already published on YouTube. Retry blocked to prevent duplicate uploads.');
    }

    if (job.retryCount >= 5) {
      throw new Error('Maximum retry attempts reached for this upload job. Create a new publishing review if needed.');
    }

    // Duplicate prevention: inspect Uplika post status before retrying!
    if (job.uplikaPostId) {
      const remote = await this.uplika.getClient().getPost(job.uplikaPostId);
      const mapped = this.uplika.mapPostResponseToPatch(remote, job.warnings);
      if (mapped.status === 'published' || mapped.status === 'scheduled' || mapped.status === 'processing') {
        const synced = this.repo.upsertPublishingJob({
          ...job,
          ...mapped,
          updatedAt: new Date().toISOString(),
        });
        this.emit(synced);
        if (synced.status === 'published' || synced.status === 'scheduled') {
          this.syncProjectUploadArtifact(synced);
        }
        return synced;
      }
    }

    const updated = this.repo.upsertPublishingJob({
      ...job,
      status: 'uploading',
      stageLabel: 'Retrying upload safely...',
      retryCount: job.retryCount + 1,
      errorCode: null,
      errorMessage: null,
      updatedAt: new Date().toISOString(),
    });
    this.emit(updated);
    void this.executeJob(updated.id);
    return updated;
  }

  public async cancelJob(jobId: string): Promise<PublishingJobRecord> {
    const ctrl = this.activeAbort.get(jobId);
    if (ctrl) ctrl.abort();

    const job = this.repo.getPublishingJob(jobId);
    if (!job) throw new Error('Publishing job not found.');

    if (job.uplikaPostId && (job.status === 'scheduled' || job.status === 'draft')) {
      await this.uplika.getClient().deletePost(job.uplikaPostId);
    }

    const cancelled = this.repo.upsertPublishingJob({
      ...job,
      status: 'cancelled',
      stageLabel: 'Cancelled',
      updatedAt: new Date().toISOString(),
    });
    this.emit(cancelled);
    return cancelled;
  }

  public async refreshJobStatus(jobId: string): Promise<PublishingJobRecord> {
    const job = this.repo.getPublishingJob(jobId);
    if (!job) throw new Error('Publishing job not found.');
    if (!job.uplikaPostId) return job;

    const remote = await this.uplika.getClient().getPost(job.uplikaPostId);
    const mapped = this.uplika.mapPostResponseToPatch(remote, job.warnings);
    const synced = this.repo.upsertPublishingJob({
      ...job,
      ...mapped,
      updatedAt: new Date().toISOString(),
    });
    this.emit(synced);
    if (synced.status === 'published' || synced.status === 'scheduled') {
      this.syncProjectUploadArtifact(synced);
    }
    return synced;
  }

  public recoverInterruptedJobs(): number {
    const jobs = this.repo.listPublishingJobs();
    let count = 0;
    for (const j of jobs) {
      if (j.status === 'uploading' || j.status === 'processing' || j.status === 'publishing') {
        this.repo.upsertPublishingJob({
          ...j,
          status: j.uplikaPostId ? 'processing' : 'failed',
          stageLabel: j.uplikaPostId
            ? 'App restarted — click Refresh Status to check YouTube outcome.'
            : 'Upload interrupted by app restart. Click Retry to resume cleanly without duplicates.',
          errorCode: j.uplikaPostId ? null : 'interrupted',
          errorMessage: j.uplikaPostId
            ? null
            : 'Upload was interrupted when AutoDoc Studio closed. Your video file and completed metadata were preserved.',
          retryable: true,
          updatedAt: new Date().toISOString(),
        });
        count += 1;
      }
    }
    return count;
  }

  private syncProjectUploadArtifact(job: PublishingJobRecord): void {
    try {
      const rec: YouTubeUploadRecord = {
        status: job.status === 'published' ? 'verified' : 'prepared',
        approvedForPublic: job.publicApproved,
        approvedAt: job.publicApproved ? job.updatedAt : null,
        videoId: job.youtubeVideoId,
        videoUrl: job.youtubeUrl,
        privacyStatus: job.privacyStatus,
        thumbnailUploaded: Boolean(job.thumbnailMediaId),
        processingStatus: job.status,
        uploadedAt: job.publishedAt ?? job.updatedAt,
        verifiedAt: job.publishedAt,
        errorMessage: job.errorMessage,
      };
      this.repo.saveArtifact(job.projectId, 'youtube_upload', rec);
    } catch {
      // ignore if project deleted
    }
  }
}
