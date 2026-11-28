import fs from 'node:fs';
import http from 'node:http';
import { URL } from 'node:url';
import { shell } from 'electron';
import { google } from 'googleapis';
import type { CredentialStore } from '../security/credentials';
import type { StudioRepository } from '../db/repositories';
import type {
  ProjectRecord,
  RenderResult,
  ThumbnailOption,
  YouTubeMetadata,
  YouTubeUploadRecord,
} from '@shared/types';

interface StoredTokens {
  access_token?: string | null;
  refresh_token?: string | null;
  expiry_date?: number | null;
  token_type?: string | null;
  scope?: string | null;
}

export class YouTubeService {
  private readonly creds: CredentialStore;
  private readonly repo: StudioRepository;

  constructor(repo: StudioRepository, creds: CredentialStore) {
    this.repo = repo;
    this.creds = creds;
  }

  public saveOAuthClient(clientId: string, clientSecret: string): void {
    this.creds.setSecret('youtube:clientId', clientId.trim());
    this.creds.setSecret('youtube:clientSecret', clientSecret.trim());
    const settings = this.repo.getSettings();
    this.repo.updateSettings({
      youtube: {
        ...settings.youtube,
        oauthClientIdConfigured: Boolean(clientId.trim() && clientSecret.trim()),
      },
    });
  }

  public hasClientConfig(): boolean {
    return (
      this.creds.hasSecret('youtube:clientId') &&
      this.creds.hasSecret('youtube:clientSecret')
    );
  }

  public getConnectionStatus(): {
    connected: boolean;
    channelTitle?: string;
    channelId?: string;
    hasClientConfig: boolean;
  } {
    const hasClientConfig = this.hasClientConfig();
    const tokensRaw = this.creds.getSecret('youtube:tokens');
    const channelRaw = this.creds.getSecret('youtube:channel');
    if (!tokensRaw) {
      return { connected: false, hasClientConfig };
    }
    try {
      const ch = channelRaw ? (JSON.parse(channelRaw) as { title?: string; id?: string }) : {};
      return {
        connected: true,
        channelTitle: ch.title,
        channelId: ch.id,
        hasClientConfig,
      };
    } catch {
      return { connected: true, hasClientConfig };
    }
  }

  public disconnect(): void {
    this.creds.deleteSecret('youtube:tokens');
    this.creds.deleteSecret('youtube:channel');
    this.repo.updateProvider('youtube', { status: 'unknown', lastError: undefined });
  }

  private createOAuthClient(redirectUri?: string) {
    const clientId = this.creds.getSecret('youtube:clientId');
    const clientSecret = this.creds.getSecret('youtube:clientSecret');
    if (!clientId || !clientSecret) {
      throw new Error(
        'YouTube Desktop OAuth Client ID and Client Secret are not configured. Enter them in Settings > YouTube.'
      );
    }
    return new google.auth.OAuth2(clientId, clientSecret, redirectUri);
  }

  public async connectViaLoopback(): Promise<{
    connected: boolean;
    channelTitle?: string;
    channelId?: string;
    error?: string;
  }> {
    if (!this.hasClientConfig()) {
      return {
        connected: false,
        error: 'Configure your Google Cloud Desktop OAuth Client ID and Client Secret in Settings > YouTube first.',
      };
    }

    return new Promise((resolve) => {
      let settled = false;
      const server = http.createServer(async (req, res) => {
        try {
          const address = server.address();
          const port = typeof address === 'object' && address ? address.port : 0;
          const parsedUrl = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
          const code = parsedUrl.searchParams.get('code');
          const errParam = parsedUrl.searchParams.get('error');

          if (errParam) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<h2>Authorization declined. You may close this browser tab.</h2>');
            if (!settled) {
              settled = true;
              server.close();
              resolve({ connected: false, error: `OAuth error: ${errParam}` });
            }
            return;
          }

          if (!code) {
            res.writeHead(404);
            res.end('Missing authorization code');
            return;
          }

          const redirectUri = `http://127.0.0.1:${port}/oauth2callback`;
          const oauth2Client = this.createOAuthClient(redirectUri);
          const { tokens } = await oauth2Client.getToken(code);
          oauth2Client.setCredentials(tokens);
          this.creds.setSecret('youtube:tokens', JSON.stringify(tokens));

          const yt = google.youtube({ version: 'v3', auth: oauth2Client });
          const chRes = await yt.channels.list({ part: ['snippet'], mine: true });
          const first = chRes.data.items?.[0];
          const chInfo = {
            id: first?.id ?? '',
            title: first?.snippet?.title ?? 'Connected YouTube Channel',
          };
          this.creds.setSecret('youtube:channel', JSON.stringify(chInfo));
          this.repo.updateProvider('youtube', {
            status: 'connected',
            lastTestedAt: new Date().toISOString(),
            lastError: undefined,
          });

          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(
            '<html><body style="font-family:Segoe UI,sans-serif;background:#0b0d12;color:#f8fafc;padding:40px;"><h2>AutoDoc Studio Connected</h2><p>YouTube authorization succeeded. You can close this window and return to AutoDoc Studio.</p></body></html>'
          );

          if (!settled) {
            settled = true;
            server.close();
            resolve({ connected: true, channelTitle: chInfo.title, channelId: chInfo.id });
          }
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<h2>Authorization exchange failed. Return to AutoDoc Studio for details.</h2>');
          if (!settled) {
            settled = true;
            server.close();
            resolve({
              connected: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      });

      server.listen(0, '127.0.0.1', async () => {
        const address = server.address();
        const port = typeof address === 'object' && address ? address.port : 0;
        const redirectUri = `http://127.0.0.1:${port}/oauth2callback`;
        try {
          const oauth2Client = this.createOAuthClient(redirectUri);
          const authUrl = oauth2Client.generateAuthUrl({
            access_type: 'offline',
            prompt: 'consent',
            scope: [
              'https://www.googleapis.com/auth/youtube.upload',
              'https://www.googleapis.com/auth/youtube.force-ssl',
              'https://www.googleapis.com/auth/youtube.readonly',
            ],
          });
          await shell.openExternal(authUrl);
        } catch (err) {
          if (!settled) {
            settled = true;
            server.close();
            resolve({
              connected: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      });

      setTimeout(() => {
        if (!settled) {
          settled = true;
          server.close();
          resolve({ connected: false, error: 'YouTube OAuth sign-in timed out after 3 minutes.' });
        }
      }, 180_000);
    });
  }

  private getAuthorizedClient() {
    const rawTokens = this.creds.getSecret('youtube:tokens');
    if (!rawTokens) {
      throw new Error('YouTube account is not connected. Connect your channel via OAuth in Settings > YouTube.');
    }
    const tokens = JSON.parse(rawTokens) as StoredTokens;
    const oauth2Client = this.createOAuthClient('http://127.0.0.1');
    oauth2Client.setCredentials({
      access_token: tokens.access_token ?? undefined,
      refresh_token: tokens.refresh_token ?? undefined,
      expiry_date: tokens.expiry_date ?? undefined,
      token_type: tokens.token_type ?? undefined,
      scope: tokens.scope ?? undefined,
    });
    oauth2Client.on('tokens', (newTokens) => {
      const merged = { ...tokens, ...newTokens };
      this.creds.setSecret('youtube:tokens', JSON.stringify(merged));
    });
    return oauth2Client;
  }

  public async uploadVideo(input: {
    project: ProjectRecord;
    metadata: YouTubeMetadata;
    renderResult: RenderResult;
    thumbnail: ThumbnailOption | null;
    uploadState: YouTubeUploadRecord;
    privacyOverride?: 'private' | 'unlisted' | 'public';
  }): Promise<YouTubeUploadRecord> {
    const { project, metadata, renderResult, thumbnail, uploadState, privacyOverride } = input;
    const targetPrivacy = privacyOverride ?? metadata.visibility ?? 'private';

    if (targetPrivacy === 'public' && !uploadState.approvedForPublic) {
      throw new Error(
        'Public publishing requires explicit user approval first. Approve public publishing or upload as Private.'
      );
    }

    if (!fs.existsSync(renderResult.outputPath)) {
      throw new Error(`Rendered MP4 not found at ${renderResult.outputPath}`);
    }

    const auth = this.getAuthorizedClient();
    const youtube = google.youtube({ version: 'v3', auth });

    this.repo.addLog({
      projectId: project.id,
      stageKey: 'youtube_upload',
      level: 'info',
      category: 'youtube',
      message: `Starting official YouTube Data API v3 upload (privacy=${targetPrivacy})...`,
    });

    const chapterBlock =
      metadata.chapters.length > 0
        ? `\n\nChapters:\n${metadata.chapters.map((c) => `${c.timestamp} ${c.title}`).join('\n')}`
        : '';

    const fullDescription = `${metadata.description}${chapterBlock}`.slice(0, 4950);

    const insertRes = await youtube.videos.insert({
      part: ['snippet', 'status'],
      requestBody: {
        snippet: {
          title: metadata.title.slice(0, 100),
          description: fullDescription,
          tags: metadata.tags.slice(0, 25),
          categoryId: metadata.categoryId || '27',
          defaultLanguage: 'en',
        },
        status: {
          privacyStatus: targetPrivacy,
          selfDeclaredMadeForKids: metadata.madeForKids,
          ...(metadata.scheduledPublishAt && targetPrivacy === 'private'
            ? { publishAt: metadata.scheduledPublishAt }
            : {}),
        },
      },
      media: {
        mimeType: 'video/mp4',
        body: fs.createReadStream(renderResult.outputPath),
      },
    });

    const videoId = insertRes.data.id;
    if (!videoId) {
      throw new Error('YouTube API did not return a video ID.');
    }

    let thumbnailUploaded = false;
    if (thumbnail?.finalImagePath && fs.existsSync(thumbnail.finalImagePath)) {
      try {
        await youtube.thumbnails.set({
          videoId,
          media: {
            mimeType: 'image/png',
            body: fs.createReadStream(thumbnail.finalImagePath),
          },
        });
        thumbnailUploaded = true;
      } catch (thumbErr) {
        this.repo.addLog({
          projectId: project.id,
          stageKey: 'youtube_upload',
          level: 'warn',
          category: 'youtube',
          message: `Video uploaded (${videoId}), but custom thumbnail upload failed: ${
            thumbErr instanceof Error ? thumbErr.message : String(thumbErr)
          }`,
        });
      }
    }

    const verifyRes = await youtube.videos.list({
      part: ['status', 'processingDetails'],
      id: [videoId],
    });
    const verifiedItem = verifyRes.data.items?.[0];
    if (!verifiedItem) {
      throw new Error(`Upload verification failed: video ${videoId} could not be confirmed by YouTube API.`);
    }

    const videoUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const result: YouTubeUploadRecord = {
      status: 'verified',
      approvedForPublic: uploadState.approvedForPublic,
      approvedAt: uploadState.approvedAt,
      videoId,
      videoUrl,
      privacyStatus: (verifiedItem.status?.privacyStatus as YouTubeUploadRecord['privacyStatus']) ?? targetPrivacy,
      thumbnailUploaded,
      processingStatus: verifiedItem.processingDetails?.processingStatus ?? verifiedItem.status?.uploadStatus ?? 'uploaded',
      uploadedAt: new Date().toISOString(),
      verifiedAt: new Date().toISOString(),
      errorMessage: null,
    };

    this.repo.addLog({
      projectId: project.id,
      stageKey: 'upload_verification',
      level: 'success',
      category: 'youtube',
      message: `Verified YouTube upload ${videoId} (${videoUrl})`,
    });

    return result;
  }
}
