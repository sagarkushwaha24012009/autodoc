import fs from 'node:fs';
import path from 'node:path';
import type {
  PublishingJobRecord,
  UplikaConnectedAccount,
  UplikaConnectionSummary,
  UplikaWorkspaceInfo,
} from '@shared/types';
import { redactSecrets } from '../security/redact';

export class UplikaApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly retryAfterSeconds?: number;
  public readonly workspaces?: UplikaWorkspaceInfo[];
  public readonly next?: { action?: string; url?: string; message?: string };
  public readonly rawErrors?: Array<{ code?: string; message?: string }>;

  constructor(opts: {
    status: number;
    code: string;
    message: string;
    retryAfterSeconds?: number;
    workspaces?: UplikaWorkspaceInfo[];
    next?: { action?: string; url?: string; message?: string };
    rawErrors?: Array<{ code?: string; message?: string }>;
  }) {
    super(redactSecrets(opts.message));
    this.name = 'UplikaApiError';
    this.status = opts.status;
    this.code = opts.code;
    this.retryAfterSeconds = opts.retryAfterSeconds;
    this.workspaces = opts.workspaces;
    this.next = opts.next;
    this.rawErrors = opts.rawErrors;
  }
}

export interface TranslatedUplikaError {
  code: string;
  userMessage: string;
  retryable: boolean;
}

export function translateUplikaError(err: unknown): TranslatedUplikaError {
  if (err instanceof UplikaApiError) {
    const code = err.code || 'uplika_error';
    switch (code) {
      case 'invalid_api_key':
        return {
          code,
          userMessage: 'Your Uplika API key is invalid or revoked. Check the key in Settings → Publishing.',
          retryable: false,
        };
      case 'forbidden_scope':
        return {
          code,
          userMessage: 'This Uplika API key lacks publishing permissions (requires accounts:read, posts:read, and posts:write).',
          retryable: false,
        };
      case 'verification_required':
        return {
          code,
          userMessage: 'Your Uplika account email is not verified yet. Verify your email on uplika.com and try again.',
          retryable: false,
        };
      case 'workspace_required':
        return {
          code,
          userMessage: 'Your Uplika account has multiple workspaces. Select the target workspace in Settings → Publishing.',
          retryable: false,
        };
      case 'account_not_connected':
      case 'no_accounts':
        return {
          code,
          userMessage: 'No active YouTube channel is connected in Uplika. Connect your YouTube account in Settings → Publishing.',
          retryable: false,
        };
      case 'account_expired':
      case 'reconsent_required':
        return {
          code,
          userMessage: 'Your YouTube authorization in Uplika has expired or lacks upload permissions. Reconnect your channel via Uplika Connections.',
          retryable: false,
        };
      case 'youtube_channel_required':
        return {
          code,
          userMessage: 'The connected Google account does not have an active YouTube channel enabled for uploads.',
          retryable: false,
        };
      case 'rate_limited':
        return {
          code,
          userMessage: `Uplika rate limit reached${err.retryAfterSeconds ? ` (wait ~${err.retryAfterSeconds}s)` : ''}. Try again shortly.`,
          retryable: true,
        };
      case 'youtube_daily_cap':
      case 'youtube_quota_exhausted':
        return {
          code,
          userMessage: 'Daily YouTube upload quota has been reached. Quota resets at midnight Pacific time; you can safely retry afterwards.',
          retryable: true,
        };
      case 'youtube_title_required':
      case 'youtube_title_too_long':
      case 'youtube_angle_brackets':
        return {
          code,
          userMessage: err.message || 'Invalid YouTube video title (must be 1–100 characters and cannot contain < or >).',
          retryable: false,
        };
      case 'youtube_tags_too_long':
        return {
          code,
          userMessage: 'Combined YouTube tags exceed the 500-character limit. Remove a few tags and try again.',
          retryable: false,
        };
      case 'youtube_schedule_needs_private':
      case 'youtube_schedule_invalid':
      case 'scheduled_at_invalid':
      case 'scheduled_at_range':
        return {
          code,
          userMessage: err.message || 'Scheduled time is invalid. YouTube publishAt requires Private visibility and a valid future ISO timestamp.',
          retryable: false,
        };
      case 'youtube_thumbnail_type':
      case 'youtube_thumbnail_too_large':
      case 'youtube_short_no_thumbnail':
        return {
          code,
          userMessage: err.message || 'Invalid thumbnail for this video (PNG/JPEG under 2 MB required; Shorts do not accept custom thumbnails).',
          retryable: false,
        };
      case 'media_not_uploaded':
      case 'media_expired':
        return {
          code,
          userMessage: 'Uploaded media session expired or incomplete. Retry to upload the file cleanly.',
          retryable: true,
        };
      case 'duplicate_post':
        return {
          code,
          userMessage: 'An identical video post was already submitted to this channel recently. Check Upload Manager before retrying.',
          retryable: false,
        };
      case 'publish_outcome_unknown':
        return {
          code,
          userMessage: 'YouTube did not confirm the upload result in time. Check your YouTube Studio channel before retrying to avoid duplicates.',
          retryable: false,
        };
      case 'server_restarting':
        return {
          code,
          userMessage: 'Uplika server is temporarily restarting. Safe to retry in a few seconds.',
          retryable: true,
        };
      case 'account_has_pending_posts':
        return {
          code,
          userMessage: 'This channel has scheduled or draft posts in Uplika. Cancel or finish them before disconnecting.',
          retryable: false,
        };
      default:
        return {
          code,
          userMessage: redactSecrets(err.message || `Uplika API error (${code})`),
          retryable: err.status >= 500 || err.status === 429,
        };
    }
  }

  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  const lower = raw.toLowerCase();
  if (lower.includes('aborted') || lower.includes('cancelled')) {
    return { code: 'cancelled', userMessage: 'Upload was cancelled.', retryable: false };
  }
  if (lower.includes('enotfound') || lower.includes('econnreset') || lower.includes('etimedout') || lower.includes('fetch failed') || lower.includes('network')) {
    return {
      code: 'network_error',
      userMessage: 'Upload paused because your internet connection was interrupted. You can retry when the connection is restored.',
      retryable: true,
    };
  }
  return {
    code: 'unknown_error',
    userMessage: redactSecrets(raw),
    retryable: false,
  };
}

export const SUPPORTED_VIDEO_MIME: Record<string, 'video/mp4' | 'video/quicktime' | 'video/webm'> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
};

export const SUPPORTED_THUMB_MIME: Record<string, 'image/jpeg' | 'image/png'> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
};

const MAX_VIDEO_BYTES = 8192 * 1024 * 1024; // 8192 MB per Uplika Media docs
const MAX_THUMB_BYTES = 2 * 1024 * 1024; // 2 MB per Uplika YouTube docs
const MAX_DESC_BYTES = 5000;

export function countYouTubeTagsLength(tags: string[]): number {
  let total = 0;
  tags.forEach((raw, idx) => {
    const t = raw.trim();
    if (!t) return;
    if (idx > 0) total += 1; // comma
    total += t.includes(' ') ? t.length + 2 : t.length; // quotes around multi-word tags
  });
  return total;
}

export function validateYouTubePublishInput(input: {
  title: string;
  description: string;
  tags: string[];
  privacyStatus: 'private' | 'unlisted' | 'public';
  scheduledAt: string | null;
  scheduleMode: 'none' | 'youtube_publish_at' | 'uplika_scheduled_at';
  filePath: string;
  thumbnailPath: string | null;
  isVerticalOrSquareShort?: boolean;
}): { valid: boolean; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];

  const title = input.title.trim();
  if (!title) {
    errors.push('YouTube video title is required.');
  } else {
    if (title.length > 100) errors.push(`Title exceeds 100 characters (${title.length}/100).`);
    if (title.includes('<') || title.includes('>')) errors.push('Title cannot contain < or > characters.');
  }

  const desc = input.description ?? '';
  const descBytes = Buffer.byteLength(desc, 'utf8');
  if (descBytes > MAX_DESC_BYTES) {
    errors.push(`Description exceeds YouTube limit of 5,000 UTF-8 bytes (${descBytes} bytes).`);
  }
  if (desc.includes('<') || desc.includes('>')) {
    errors.push('Description cannot contain < or > characters.');
  }

  const tagsLen = countYouTubeTagsLength(input.tags ?? []);
  if (tagsLen > 500) {
    errors.push(`Tags exceed YouTube 500-character combined limit (${tagsLen}/500).`);
  }

  if (!input.filePath || !fs.existsSync(input.filePath)) {
    errors.push('Rendered video file does not exist on disk.');
  } else {
    const ext = path.extname(input.filePath).toLowerCase();
    if (!SUPPORTED_VIDEO_MIME[ext]) {
      errors.push(`Unsupported video format "${ext}". Uplika YouTube accepts MP4, MOV, or WebM.`);
    }
    const stat = fs.statSync(input.filePath);
    if (stat.size === 0) errors.push('Rendered video file is empty (0 bytes).');
    if (stat.size > MAX_VIDEO_BYTES) {
      errors.push('Video file exceeds Uplika maximum size of 8,192 MB.');
    }
  }

  if (input.thumbnailPath) {
    if (!fs.existsSync(input.thumbnailPath)) {
      warnings.push('Selected thumbnail file was not found on disk and will be skipped.');
    } else {
      const tExt = path.extname(input.thumbnailPath).toLowerCase();
      if (!SUPPORTED_THUMB_MIME[tExt]) {
        errors.push(`Thumbnail must be PNG or JPEG (got "${tExt}").`);
      }
      const tStat = fs.statSync(input.thumbnailPath);
      if (tStat.size > MAX_THUMB_BYTES) {
        errors.push(`Thumbnail exceeds YouTube's 2 MB limit (${(tStat.size / (1024 * 1024)).toFixed(2)} MB).`);
      }
      if (input.isVerticalOrSquareShort) {
        warnings.push('Vertical/square videos under 3 minutes publish as YouTube Shorts; custom thumbnail will be omitted automatically.');
      }
    }
  }

  if (input.scheduleMode !== 'none' && !input.scheduledAt) {
    errors.push('Scheduled publish date/time is required when scheduling is enabled.');
  } else if (input.scheduleMode !== 'none' && input.scheduledAt) {
    const parsed = new Date(input.scheduledAt);
    if (Number.isNaN(parsed.getTime())) {
      errors.push('Scheduled publish date/time is not a valid date.');
    } else {
      const diffMs = parsed.getTime() - Date.now();
      if (input.scheduleMode === 'youtube_publish_at') {
        if (input.privacyStatus !== 'private') {
          errors.push('YouTube native scheduled publishing (publishAt) requires Privacy to be set to Private.');
        }
        if (diffMs < 60_000) {
          errors.push('Scheduled publish time must be in the future.');
        }
      } else if (input.scheduleMode === 'uplika_scheduled_at') {
        if (diffMs < 10 * 60_000 || diffMs > 365 * 24 * 3600_000) {
          errors.push('Uplika scheduledAt must be between 10 minutes and 365 days in the future.');
        }
      }
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}

export interface PublishingProvider {
  readonly id: 'uplika' | 'youtube_direct';
  readonly name: string;
  getStatus(): Promise<UplikaConnectionSummary>;
  testConnection(): Promise<{ ok: boolean; message: string; summary: UplikaConnectionSummary }>;
  listAccounts(): Promise<UplikaConnectedAccount[]>;
  uploadAndPublish(job: PublishingJobRecord, opts: {
    onProgress: (patch: Partial<PublishingJobRecord>) => void;
    signal: AbortSignal;
  }): Promise<Partial<PublishingJobRecord>>;
}
