import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';
import type { UplikaConnectedAccount, UplikaWorkspaceInfo } from '@shared/types';
import { UplikaApiError } from './types';

export const UPLIKA_API_BASE = 'https://api.uplika.com/v1';
export const UPLIKA_CONNECTIONS_URL = 'https://uplika.com/en/dashboard/connections';

export interface UplikaPresignResponse {
  id: string;
  uploadUrl: string;
  contentType: string;
  expiresIn: number;
  mediaExpiresAt: string;
}

export interface UplikaPostTarget {
  accountId?: string;
  connectionId?: string | null;
  platform?: string;
  accountHandle?: string;
  status?: string;
  externalId?: string | null;
  url?: string | null;
  warning?: string | null;
  error?: string | null;
  errorCode?: string | null;
  retryable?: boolean;
}

export interface UplikaPostResponse {
  id: string;
  status: 'publishing' | 'published' | 'partial' | 'failed' | 'scheduled' | 'draft' | 'cancelled' | string;
  permalink?: string | null;
  targets?: UplikaPostTarget[];
  warnings?: string[];
  error?: { code?: string; message?: string };
}

export class UplikaClient {
  private readonly apiKey: string;
  private readonly workspaceId?: string;

  constructor(apiKey: string, workspaceId?: string) {
    this.apiKey = apiKey.trim();
    this.workspaceId = workspaceId?.trim() || undefined;
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    endpointPath: string,
    options: {
      body?: unknown;
      headers?: Record<string, string>;
      timeoutMs?: number;
    } = {}
  ): Promise<T> {
    if (!this.apiKey) {
      throw new UplikaApiError({
        status: 401,
        code: 'invalid_api_key',
        message: 'Uplika API key is not configured.',
      });
    }

    const url = `${UPLIKA_API_BASE}${endpointPath}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: 'application/json',
      ...(this.workspaceId ? { 'x-uplika-workspace': this.workspaceId } : {}),
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers ?? {}),
    };

    const res = await fetch(url, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(options.timeoutMs ?? 90_000),
    });

    const text = await res.text();
    let json: Record<string, unknown> = {};
    if (text) {
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        json = { message: text.slice(0, 400) };
      }
    }

    if (!res.ok) {
      const errObj = (typeof json.error === 'object' && json.error !== null ? json.error : json) as {
        code?: string;
        message?: string;
        workspaces?: UplikaWorkspaceInfo[];
        errors?: Array<{ code?: string; message?: string }>;
        retryAfter?: number;
        retryAfterSeconds?: number;
      };
      const retryHeader = res.headers.get('retry-after');
      const retryAfterSeconds =
        errObj.retryAfterSeconds ??
        errObj.retryAfter ??
        (retryHeader && Number.isFinite(Number(retryHeader)) ? Number(retryHeader) : undefined);

      throw new UplikaApiError({
        status: res.status,
        code: errObj.code || (res.status === 401 ? 'invalid_api_key' : res.status === 403 ? 'forbidden_scope' : `http_${res.status}`),
        message: errObj.message || `Uplika API request failed with HTTP ${res.status}`,
        retryAfterSeconds,
        workspaces: errObj.workspaces ?? (json.workspaces as UplikaWorkspaceInfo[] | undefined),
        next: json.next as { action?: string; url?: string; message?: string } | undefined,
        rawErrors: errObj.errors,
      });
    }

    return json as T;
  }

  public async getAccounts(): Promise<{
    accounts: UplikaConnectedAccount[];
    next?: { action?: string; url?: string; message?: string };
  }> {
    const raw = await this.request<{
      data?: UplikaConnectedAccount[];
      accounts?: UplikaConnectedAccount[];
      next?: { action?: string; url?: string; message?: string };
    } | UplikaConnectedAccount[]>('GET', '/accounts');

    if (Array.isArray(raw)) {
      return { accounts: raw };
    }
    return {
      accounts: raw.data ?? raw.accounts ?? [],
      next: raw.next,
    };
  }

  public async getPlatforms(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('GET', '/platforms');
  }

  public async getQuota(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('GET', '/channels/quota');
  }

  public async createConnectInvite(platforms: string[], senderName: string, note?: string): Promise<{
    id: string;
    url: string;
    expiresAt: string;
    platforms: string[];
  }> {
    return this.request('POST', '/connect-invites', {
      body: {
        platforms,
        senderName: senderName.slice(0, 80),
        ...(note ? { note: note.slice(0, 500) } : {}),
        locale: 'en',
      },
    });
  }

  public async disconnectAccount(accountId: string): Promise<void> {
    await this.request('DELETE', `/accounts/${encodeURIComponent(accountId)}`);
  }

  public async refreshAccount(accountId: string): Promise<unknown> {
    return this.request('POST', `/accounts/${encodeURIComponent(accountId)}/refresh`);
  }

  public async presignMedia(params: {
    fileName: string;
    contentType: string;
    bytes: number;
    width?: number;
    height?: number;
    durationMs?: number;
    altText?: string;
    aiGenerated?: boolean;
  }): Promise<UplikaPresignResponse> {
    return this.request<UplikaPresignResponse>('POST', '/media/presign', {
      body: params,
    });
  }

  public async streamPutToPresignedUrl(options: {
    uploadUrl: string;
    filePath: string;
    contentType: string;
    onProgress?: (percent: number, uploadedBytes: number, totalBytes: number) => void;
    signal?: AbortSignal;
  }): Promise<void> {
    const { uploadUrl, filePath, contentType, onProgress, signal } = options;
    const totalBytes = fs.statSync(filePath).size;
    const parsedUrl = new URL(uploadUrl);
    const transport = parsedUrl.protocol === 'http:' ? http : https;

    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('Upload aborted by user.'));
        return;
      }

      const req = transport.request(
        parsedUrl,
        {
          method: 'PUT',
          headers: {
            'Content-Type': contentType,
            'Content-Length': String(totalBytes),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            signal?.removeEventListener('abort', onAbort);
            const status = res.statusCode ?? 0;
            if (status >= 200 && status < 300) {
              onProgress?.(100, totalBytes, totalBytes);
              resolve();
            } else {
              const body = Buffer.concat(chunks).toString('utf8').slice(0, 300);
              reject(
                new UplikaApiError({
                  status,
                  code: status === 403 ? 'upload_url_expired' : 'media_upload_failed',
                  message: `Direct storage PUT failed with HTTP ${status}: ${body}`,
                })
              );
            }
          });
        }
      );

      req.on('error', (err) => {
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      });

      const fileStream = fs.createReadStream(filePath, { highWaterMark: 256 * 1024 });
      let uploaded = 0;

      const onAbort = () => {
        fileStream.destroy();
        req.destroy(new Error('Upload cancelled by user.'));
        reject(new Error('Upload cancelled by user.'));
      };

      signal?.addEventListener('abort', onAbort, { once: true });

      fileStream.on('data', (chunk: string | Buffer) => {
        uploaded += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
        const pct = totalBytes > 0 ? Math.min(99, Math.round((uploaded / totalBytes) * 100)) : 0;
        onProgress?.(pct, uploaded, totalBytes);
      });

      fileStream.on('error', (err) => {
        signal?.removeEventListener('abort', onAbort);
        req.destroy(err);
        reject(err);
      });

      fileStream.pipe(req);
    });
  }

  public async completeMedia(mediaId: string): Promise<{ id: string; status?: string }> {
    return this.request('POST', `/media/${encodeURIComponent(mediaId)}/complete`);
  }

  public async createPost(
    payload: {
      content: string;
      accountIds: string[];
      mediaIds: string[];
      scheduledAt?: string;
      wait?: boolean;
      options: {
        youtube: {
          title: string;
          content?: string;
          categoryId?: string;
          privacyStatus: 'private' | 'unlisted' | 'public';
          publishAt?: string;
          tags?: string[];
          thumbnailMediaId?: string;
          defaultLanguage?: string;
          madeForKids?: boolean;
          containsSyntheticMedia?: boolean;
        };
      };
    },
    idempotencyKey: string
  ): Promise<UplikaPostResponse> {
    return this.request<UplikaPostResponse>('POST', '/posts', {
      body: payload,
      headers: {
        'Idempotency-Key': idempotencyKey,
      },
      timeoutMs: 120_000,
    });
  }

  public async getPost(postId: string): Promise<UplikaPostResponse> {
    return this.request<UplikaPostResponse>('GET', `/posts/${encodeURIComponent(postId)}`);
  }

  public async retryPost(postId: string, force = false): Promise<UplikaPostResponse> {
    return this.request<UplikaPostResponse>('POST', `/posts/${encodeURIComponent(postId)}/retry`, {
      body: force ? { force: true } : {},
    });
  }

  public async deletePost(postId: string): Promise<void> {
    await this.request('DELETE', `/posts/${encodeURIComponent(postId)}`);
  }
}
