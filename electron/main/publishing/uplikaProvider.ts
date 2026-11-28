import fs from 'node:fs';
import path from 'node:path';
import type {
  PublishingJobRecord,
  UplikaConnectedAccount,
  UplikaConnectionSummary,
} from '@shared/types';
import type { CredentialStore } from '../security/credentials';
import type { StudioRepository } from '../db/repositories';
import { maskSecret, redactSecrets } from '../security/redact';
import { probeMedia } from '../media/ffmpegRunner';
import {
  SUPPORTED_THUMB_MIME,
  SUPPORTED_VIDEO_MIME,
  UplikaApiError,
  translateUplikaError,
  type PublishingProvider,
} from './types';
import { UPLIKA_CONNECTIONS_URL, UplikaClient, type UplikaPostResponse } from './uplikaClient';

const UPLIKA_KEY_SLOT = 'publishing:uplika:apiKey';

export class UplikaProvider implements PublishingProvider {
  public readonly id = 'uplika' as const;
  public readonly name = 'Uplika → YouTube Publishing';

  private readonly repo: StudioRepository;
  private readonly creds: CredentialStore;
  private lastCheckedAt: string | null = null;

  constructor(repo: StudioRepository, creds: CredentialStore) {
    this.repo = repo;
    this.creds = creds;
  }

  public getApiKey(): string | null {
    return this.creds.getSecret(UPLIKA_KEY_SLOT);
  }

  public saveApiKey(apiKey: string): void {
    const trimmed = apiKey.trim();
    if (!trimmed) throw new Error('API key cannot be empty.');
    this.creds.setSecret(UPLIKA_KEY_SLOT, trimmed);
  }

  public removeApiKey(): void {
    this.creds.deleteSecret(UPLIKA_KEY_SLOT);
    this.lastCheckedAt = null;
  }

  public getClient(workspaceOverride?: string): UplikaClient {
    const key = this.getApiKey() ?? '';
    const settings = this.repo.getSettings();
    const ws = workspaceOverride ?? settings.publishing.uplikaWorkspaceId;
    return new UplikaClient(key, ws);
  }

  public async getStatus(): Promise<UplikaConnectionSummary> {
    const settings = this.repo.getSettings();
    const key = this.getApiKey();
    const enabled = settings.publishing.uplikaEnabled;
    const workspaceId = settings.publishing.uplikaWorkspaceId || '';

    if (!enabled) {
      return {
        enabled: false,
        hasApiKey: Boolean(key),
        maskedKey: maskSecret(key),
        status: 'disabled',
        workspaceId,
        availableWorkspaces: [],
        youtubeAccounts: [],
        allAccountsCount: 0,
        lastCheckedAt: this.lastCheckedAt,
        lastError: null,
        connectDashboardUrl: UPLIKA_CONNECTIONS_URL,
      };
    }

    if (!key) {
      return {
        enabled: true,
        hasApiKey: false,
        maskedKey: '',
        status: 'not_configured',
        workspaceId,
        availableWorkspaces: [],
        youtubeAccounts: [],
        allAccountsCount: 0,
        lastCheckedAt: this.lastCheckedAt,
        lastError: null,
        connectDashboardUrl: UPLIKA_CONNECTIONS_URL,
      };
    }

    try {
      const client = this.getClient();
      const { accounts } = await client.getAccounts();
      const youtubeAccounts = accounts.filter((a) => a.platform.toLowerCase() === 'youtube');
      this.lastCheckedAt = new Date().toISOString();

      return {
        enabled: true,
        hasApiKey: true,
        maskedKey: maskSecret(key),
        status: 'connected',
        workspaceId,
        availableWorkspaces: [],
        youtubeAccounts,
        allAccountsCount: accounts.length,
        lastCheckedAt: this.lastCheckedAt,
        lastError: null,
        connectDashboardUrl: UPLIKA_CONNECTIONS_URL,
      };
    } catch (err) {
      this.lastCheckedAt = new Date().toISOString();
      if (err instanceof UplikaApiError && err.code === 'workspace_required') {
        const msg = 'Select one of your Uplika workspaces below.';
        return {
          enabled: true,
          hasApiKey: true,
          maskedKey: maskSecret(key),
          status: 'workspace_required',
          workspaceId,
          availableWorkspaces: err.workspaces ?? [],
          youtubeAccounts: [],
          allAccountsCount: 0,
          lastCheckedAt: this.lastCheckedAt,
          lastError: msg,
          connectDashboardUrl: UPLIKA_CONNECTIONS_URL,
        };
      }

      const translated = translateUplikaError(err);
      const isAuth = translated.code === 'invalid_api_key' || translated.code === 'forbidden_scope' || translated.code === 'verification_required';

      return {
        enabled: true,
        hasApiKey: true,
        maskedKey: maskSecret(key),
        status: isAuth ? 'auth_error' : 'error',
        workspaceId,
        availableWorkspaces: [],
        youtubeAccounts: [],
        allAccountsCount: 0,
        lastCheckedAt: this.lastCheckedAt,
        lastError: translated.userMessage,
        connectDashboardUrl: UPLIKA_CONNECTIONS_URL,
      };
    }
  }

  public async testConnection(): Promise<{ ok: boolean; message: string; summary: UplikaConnectionSummary }> {
    const summary = await this.getStatus();
    if (summary.status === 'connected') {
      const ytCount = summary.youtubeAccounts.length;
      const activeYt = summary.youtubeAccounts.filter((a) => a.status === 'active').length;
      return {
        ok: true,
        message:
          ytCount > 0
            ? `Connected to Uplika (${activeYt}/${ytCount} active YouTube channel(s) found).`
            : 'Connected to Uplika API! Next step: connect your YouTube channel on Uplika Connections.',
        summary,
      };
    }
    return {
      ok: false,
      message: summary.lastError || 'Uplika connection failed.',
      summary,
    };
  }

  public async listAccounts(): Promise<UplikaConnectedAccount[]> {
    const client = this.getClient();
    const { accounts } = await client.getAccounts();
    return accounts.filter((a) => a.platform.toLowerCase() === 'youtube');
  }

  public async createYouTubeConnectLink(): Promise<{ url: string; expiresAt: string; via: 'invite' | 'dashboard' }> {
    try {
      const client = this.getClient();
      const res = await client.createConnectInvite(['youtube'], 'AutoDoc Studio', 'Connect your YouTube channel for documentary publishing.');
      return { url: res.url, expiresAt: res.expiresAt, via: 'invite' };
    } catch {
      return {
        url: UPLIKA_CONNECTIONS_URL,
        expiresAt: '',
        via: 'dashboard',
      };
    }
  }

  public async disconnectAccount(accountId: string): Promise<void> {
    const client = this.getClient();
    await client.disconnectAccount(accountId);
  }

  public async refreshAccount(accountId: string): Promise<void> {
    const client = this.getClient();
    await client.refreshAccount(accountId);
  }

  public async getQuotaInfo(): Promise<{ raw: Record<string, unknown> | null; summary: string }> {
    const client = this.getClient();
    const raw = await client.getQuota();
    return {
      raw,
      summary: redactSecrets(JSON.stringify(raw)),
    };
  }

  public async uploadSingleFile(options: {
    filePath: string;
    contentType: string;
    width?: number;
    height?: number;
    durationMs?: number;
    aiGenerated?: boolean;
    altText?: string;
    onProgress?: (pct: number) => void;
    signal?: AbortSignal;
  }): Promise<{ mediaId: string; mediaExpiresAt: string }> {
    const client = this.getClient();
    const bytes = fs.statSync(options.filePath).size;
    const fileName = path.basename(options.filePath);

    const presign = await client.presignMedia({
      fileName,
      contentType: options.contentType,
      bytes,
      width: options.width,
      height: options.height,
      durationMs: options.durationMs,
      aiGenerated: options.aiGenerated,
      altText: options.altText,
    });

    await client.streamPutToPresignedUrl({
      uploadUrl: presign.uploadUrl,
      filePath: options.filePath,
      contentType: presign.contentType || options.contentType,
      onProgress: (pct) => options.onProgress?.(pct),
      signal: options.signal,
    });

    await client.completeMedia(presign.id);
    return { mediaId: presign.id, mediaExpiresAt: presign.mediaExpiresAt };
  }

  public async uploadAndPublish(
    job: PublishingJobRecord,
    opts: {
      onProgress: (patch: Partial<PublishingJobRecord>) => void;
      signal: AbortSignal;
    }
  ): Promise<Partial<PublishingJobRecord>> {
    const client = this.getClient();
    const settings = this.repo.getSettings();
    const probe = await probeMedia(job.filePath, settings.export.ffprobePath);
    const vExt = path.extname(job.filePath).toLowerCase();
    const vMime = SUPPORTED_VIDEO_MIME[vExt] ?? 'video/mp4';

    const isShort =
      probe.width && probe.height
        ? probe.width <= probe.height && probe.durationSec <= 180
        : false;

    // 1. Video upload (skip if already confirmed and not expired!)
    let videoMediaId = job.videoMediaId;
    let videoMediaExpiresAt = job.videoMediaExpiresAt;
    const mediaStillValid =
      Boolean(videoMediaId) &&
      (!videoMediaExpiresAt || new Date(videoMediaExpiresAt).getTime() - Date.now() > 120_000);

    if (!mediaStillValid) {
      opts.onProgress({
        status: 'uploading',
        stageLabel: 'Requesting Uplika upload slot and streaming video...',
        uploadProgress: 0,
      });
      const up = await this.uploadSingleFile({
        filePath: job.filePath,
        contentType: vMime,
        width: probe.width ?? undefined,
        height: probe.height ?? undefined,
        durationMs: Math.round(probe.durationSec * 1000),
        aiGenerated: job.containsSyntheticMedia,
        onProgress: (pct) =>
          opts.onProgress({
            status: 'uploading',
            stageLabel: `Uploading documentary video (${pct}%)...`,
            uploadProgress: pct,
          }),
        signal: opts.signal,
      });
      videoMediaId = up.mediaId;
      videoMediaExpiresAt = up.mediaExpiresAt;
      opts.onProgress({
        videoMediaId,
        videoMediaExpiresAt,
        uploadProgress: 100,
      });
    }

    // 2. Thumbnail upload (if provided and not predicted YouTube Short)
    let thumbnailMediaId = job.thumbnailMediaId;
    const warnings = [...job.warnings];

    if (job.thumbnailPath && fs.existsSync(job.thumbnailPath) && !thumbnailMediaId) {
      if (isShort) {
        warnings.push('Thumbnail omitted because video is vertical/square under 3 minutes (YouTube Shorts reject custom thumbnails).');
      } else {
        const tExt = path.extname(job.thumbnailPath).toLowerCase();
        const tMime = SUPPORTED_THUMB_MIME[tExt];
        if (tMime) {
          opts.onProgress({
            status: 'uploading',
            stageLabel: 'Uploading custom thumbnail...',
          });
          const thUp = await this.uploadSingleFile({
            filePath: job.thumbnailPath,
            contentType: tMime,
            aiGenerated: job.containsSyntheticMedia,
            altText: job.title,
            signal: opts.signal,
          });
          thumbnailMediaId = thUp.mediaId;
          opts.onProgress({ thumbnailMediaId });
        }
      }
    }

    // 3. Submit post / publish (or reuse existing uplikaPostId!)
    let postRes: UplikaPostResponse;
    if (job.uplikaPostId) {
      opts.onProgress({
        status: 'publishing',
        stageLabel: 'Checking existing Uplika publishing request...',
      });
      const existing = await client.getPost(job.uplikaPostId);
      if (existing.status === 'failed' || existing.status === 'partial') {
        postRes = await client.retryPost(job.uplikaPostId);
      } else {
        postRes = existing;
      }
    } else {
      opts.onProgress({
        status: 'publishing',
        stageLabel: 'Submitting documentary to YouTube via Uplika...',
      });
      if (!job.destinationAccountId) {
        throw new UplikaApiError({
          status: 422,
          code: 'no_accounts',
          message: 'No destination YouTube channel selected.',
        });
      }

      const idempotencyKey = job.idempotencyKey || `autodoc-${job.id}-r${job.retryCount}`;
      opts.onProgress({ idempotencyKey });

      postRes = await client.createPost(
        {
          content: job.description,
          accountIds: [job.destinationAccountId],
          mediaIds: [videoMediaId!],
          ...(job.scheduleMode === 'uplika_scheduled_at' && job.scheduledAt
            ? { scheduledAt: job.scheduledAt }
            : {}),
          wait: true,
          options: {
            youtube: {
              title: job.title.slice(0, 100),
              categoryId: job.categoryId || '27',
              privacyStatus: job.privacyStatus,
              ...(job.scheduleMode === 'youtube_publish_at' && job.scheduledAt
                ? { publishAt: job.scheduledAt }
                : {}),
              ...(job.tags.length > 0 ? { tags: job.tags } : {}),
              ...(thumbnailMediaId && !isShort ? { thumbnailMediaId } : {}),
              ...(job.defaultLanguage ? { defaultLanguage: job.defaultLanguage } : {}),
              madeForKids: job.madeForKids,
              containsSyntheticMedia: job.containsSyntheticMedia,
            },
          },
        },
        idempotencyKey
      );
      opts.onProgress({ uplikaPostId: postRes.id });
    }

    // 4. Poll GET /v1/posts/{id} while status === 'publishing'
    let current = postRes;
    const pollStart = Date.now();
    while (current.status === 'publishing') {
      if (opts.signal.aborted) throw new Error('Polling cancelled by user.');
      if (Date.now() - pollStart > 10 * 60_000) {
        return {
          status: 'processing',
          stageLabel: 'YouTube is still processing the video. Click Refresh Status shortly.',
          uplikaPostId: current.id,
          warnings,
        };
      }
      opts.onProgress({
        status: 'processing',
        stageLabel: 'Waiting for YouTube video processing confirmation...',
      });
      await new Promise((r) => setTimeout(r, 4000));
      current = await client.getPost(current.id);
    }

    return this.mapPostResponseToPatch(current, warnings);
  }

  public mapPostResponseToPatch(
    post: UplikaPostResponse,
    existingWarnings: string[] = []
  ): Partial<PublishingJobRecord> {
    const ytTarget = post.targets?.find((t) => t.platform === 'youtube') ?? post.targets?.[0];
    const warnings = [...existingWarnings, ...(post.warnings ?? [])];
    if (ytTarget?.warning) warnings.push(ytTarget.warning);

    if (post.status === 'scheduled') {
      return {
        status: 'scheduled',
        stageLabel: 'Scheduled for publication via Uplika.',
        uplikaPostId: post.id,
        youtubeVideoId: ytTarget?.externalId ?? null,
        youtubeUrl: ytTarget?.url ?? post.permalink ?? null,
        warnings,
        errorCode: null,
        errorMessage: null,
      };
    }

    if (post.status === 'published' || ytTarget?.status === 'published') {
      return {
        status: 'published',
        stageLabel: 'Published and verified on YouTube.',
        uplikaPostId: post.id,
        uploadProgress: 100,
        processingProgress: 100,
        youtubeVideoId: ytTarget?.externalId ?? null,
        youtubeUrl: ytTarget?.url ?? post.permalink ?? null,
        warnings,
        errorCode: null,
        errorMessage: null,
        publishedAt: new Date().toISOString(),
      };
    }

    if (post.status === 'cancelled') {
      return {
        status: 'cancelled',
        stageLabel: 'Publishing job cancelled.',
        uplikaPostId: post.id,
        warnings,
      };
    }

    const code = ytTarget?.errorCode || post.error?.code || 'publish_failed';
    const rawMsg = ytTarget?.error || post.error?.message || 'Publishing to YouTube failed.';
    const translated = translateUplikaError(
      new UplikaApiError({ status: 422, code, message: rawMsg })
    );

    return {
      status: 'failed',
      stageLabel: 'Publishing failed — see details below.',
      uplikaPostId: post.id,
      warnings,
      errorCode: translated.code,
      errorMessage: translated.userMessage,
      retryable: ytTarget?.retryable ?? translated.retryable,
    };
  }
}
