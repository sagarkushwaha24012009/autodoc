import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { Readable } from 'node:stream';
import type {
  AppSettings,
  LocalDownloadProgressEvent,
  LocalModelCatalogItem,
  LocalRuntimeStatus,
} from '@shared/types';
import { LOCAL_MODEL_CATALOG } from '@shared/defaults';
import {
  detectAllLocalRuntimes,
  getLocalAiStorageDir,
  listOllamaInstalledTags,
} from './runtimeDetector';

const ALLOWED_HTTPS_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'huggingface.co',
  'cdn-lfs.huggingface.co',
  'cdn-lfs-us-1.huggingface.co',
  'cdn-lfs-eu-1.huggingface.co',
  'ollama.com',
]);

export function isAllowedDownloadUrl(rawUrl: string): boolean {
  if (rawUrl.startsWith('builtin://') || rawUrl.startsWith('ollama://')) {
    return true;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol === 'http:') {
    return host === '127.0.0.1' || host === 'localhost';
  }
  if (parsed.protocol !== 'https:') {
    return false;
  }
  if (ALLOWED_HTTPS_HOSTS.has(host)) return true;
  return (
    host.endsWith('.githubusercontent.com') ||
    host.endsWith('.huggingface.co') ||
    host.endsWith('.hf.co') ||
    host.endsWith('.ollama.com')
  );
}

async function fetchAllowlisted(
  urlStr: string,
  signal: AbortSignal,
  headers: Record<string, string> = {}
): Promise<Response> {
  let current = urlStr;
  for (let hop = 0; hop < 8; hop += 1) {
    if (!isAllowedDownloadUrl(current)) {
      throw new Error(`Blocked unverified download host: ${current}`);
    }
    const res = await fetch(current, {
      method: 'GET',
      redirect: 'manual',
      signal,
      headers: {
        'User-Agent': 'AutoDoc-Studio/1.0',
        ...headers,
      },
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new Error(`HTTP redirect missing Location header from ${current}`);
      current = new URL(loc, current).toString();
      continue;
    }
    return res;
  }
  throw new Error(`Too many redirects fetching ${urlStr}`);
}

const RUNTIME_GITHUB_REPOS: Record<
  'llamacpp' | 'whisper' | 'piper' | 'sd',
  {
    repo: string;
    preferPatterns: RegExp[];
    rejectPattern: RegExp;
  }
> = {
  llamacpp: {
    repo: 'ggml-org/llama.cpp',
    preferPatterns: [/bin-win-cpu-x64\.zip$/i, /win-avx2-x64\.zip$/i, /bin-win-.*x64\.zip$/i],
    rejectPattern: /(cuda|vulkan|sycl|hip|rocm|arm64|macos|linux)/i,
  },
  whisper: {
    repo: 'ggml-org/whisper.cpp',
    preferPatterns: [/whisper-bin-x64\.zip$/i, /win-x64.*\.zip$/i],
    rejectPattern: /(blas|cublas|cuda|clblast|arm64|macos|linux|xcframework)/i,
  },
  piper: {
    repo: 'rhasspy/piper',
    preferPatterns: [/piper_windows_amd64\.zip$/i, /windows.*amd64\.zip$/i],
    rejectPattern: /(linux|macos|arm|tar\.gz)/i,
  },
  sd: {
    repo: 'leejet/stable-diffusion.cpp',
    preferPatterns: [/bin-win-avx2-x64\.zip$/i, /bin-win-.*avx.*x64\.zip$/i, /win-x64\.zip$/i],
    rejectPattern: /(cuda|vulkan|rocm|hip|sycl|noavx|arm64|linux|macos)/i,
  },
};

function extractZip(zipPath: string, destDir: string): Promise<void> {
  fs.mkdirSync(destDir, { recursive: true });
  return new Promise((resolve, reject) => {
    const tarBin = process.platform === 'win32' ? 'tar.exe' : 'unzip';
    const args = process.platform === 'win32' ? ['-xf', zipPath, '-C', destDir] : ['-o', zipPath, '-d', destDir];
    execFile(tarBin, args, { windowsHide: true, timeout: 120_000 }, (err, _o, stderr) => {
      if (!err) {
        resolve();
        return;
      }
      if (process.platform !== 'win32') {
        reject(new Error(`Archive extraction failed: ${stderr || err.message}`));
        return;
      }
      // Fallback to Windows PowerShell Expand-Archive via literal environment variables (zero injection risk).
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          'Expand-Archive -LiteralPath $env:AUTODOC_ZIP -DestinationPath $env:AUTODOC_DEST -Force',
        ],
        {
          windowsHide: true,
          timeout: 120_000,
          env: { ...process.env, AUTODOC_ZIP: zipPath, AUTODOC_DEST: destDir },
        },
        (psErr, _o2, psErrText) => {
          if (psErr) {
            reject(new Error(`Zip extraction failed: ${psErrText || psErr.message}`));
            return;
          }
          resolve();
        }
      );
    });
  });
}

export class LocalModelManager {
  private activeDownloads = new Map<string, AbortController>();

  private resolveItemPath(storageDir: string, relOrName: string): string | null {
    if (!relOrName || relOrName === 'builtin' || relOrName.startsWith('ollama:')) {
      return null;
    }
    const resolved = path.resolve(storageDir, relOrName);
    if (!resolved.startsWith(storageDir)) {
      throw new Error('Invalid local model storage path outside Local AI directory.');
    }
    return resolved;
  }

  public async listCatalogWithStatus(settings?: AppSettings): Promise<LocalModelCatalogItem[]> {
    const storageDir = getLocalAiStorageDir(settings);
    const ollamaUrl = (settings?.localAi?.ollamaBaseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    const ollamaTags = await listOllamaInstalledTags(ollamaUrl);

    return LOCAL_MODEL_CATALOG.map((entry) => {
      if (entry.builtin) {
        return {
          ...entry,
          installed: true,
          installedSizeBytes: 0,
          localPath: 'built-in',
        };
      }
      if (entry.providerId === 'ollama' && entry.ollamaTag) {
        const normalizedTag = entry.ollamaTag.toLowerCase();
        const found = ollamaTags.some(
          (t) => t.toLowerCase() === normalizedTag || t.toLowerCase().startsWith(`${normalizedTag}-`)
        );
        return {
          ...entry,
          installed: found,
          installedSizeBytes: found ? entry.downloadSizeMb * 1024 * 1024 : 0,
          localPath: found ? `ollama://${entry.ollamaTag}` : null,
        };
      }

      const fullPath = this.resolveItemPath(storageDir, entry.localFileName);
      const companionFull = entry.companionFileName
        ? this.resolveItemPath(storageDir, entry.companionFileName)
        : null;
      const primaryExists = Boolean(fullPath && fs.existsSync(fullPath) && fs.statSync(fullPath).size > 1024);
      const companionOk = companionFull ? fs.existsSync(companionFull) : true;
      const installed = primaryExists && companionOk;
      let size = 0;
      if (installed && fullPath) {
        size = fs.statSync(fullPath).size;
      }

      return {
        ...entry,
        installed,
        installedSizeBytes: size,
        localPath: installed ? fullPath : null,
      };
    });
  }

  public cancelDownload(catalogId: string): { ok: boolean } {
    const ctrl = this.activeDownloads.get(catalogId);
    if (!ctrl) return { ok: false };
    ctrl.abort();
    this.activeDownloads.delete(catalogId);
    return { ok: true };
  }

  private async streamFileWithProgress(
    urlStr: string,
    destPath: string,
    catalogId: string,
    displayName: string,
    signal: AbortSignal,
    onProgress: (ev: LocalDownloadProgressEvent) => void
  ): Promise<void> {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const partPath = `${destPath}.part`;

    onProgress({
      catalogId,
      displayName,
      status: 'starting',
      downloadedBytes: 0,
      totalBytes: 0,
      percent: 0,
      message: `Connecting to ${new URL(urlStr).hostname}...`,
    });

    const res = await fetchAllowlisted(urlStr, signal);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} downloading ${path.basename(destPath)} from ${urlStr}`);
    }

    const totalBytes = Number(res.headers.get('content-length') ?? 0);
    if (!res.body) {
      throw new Error('Download stream returned empty response body.');
    }

    const out = fs.createWriteStream(partPath);
    let downloadedBytes = 0;
    let lastEmitAt = 0;

    try {
      const nodeStream = Readable.fromWeb(res.body as never);
      await new Promise<void>((resolve, reject) => {
        const abortHandler = () => {
          nodeStream.destroy(new Error('Download cancelled by user.'));
        };
        signal.addEventListener('abort', abortHandler, { once: true });

        nodeStream.on('data', (chunk: Buffer) => {
          downloadedBytes += chunk.length;
          const now = Date.now();
          if (now - lastEmitAt >= 200) {
            lastEmitAt = now;
            const percent = totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : 0;
            onProgress({
              catalogId,
              displayName,
              status: 'downloading',
              downloadedBytes,
              totalBytes,
              percent,
              message: `Downloading ${Math.round(downloadedBytes / 1024 / 1024)} MB${
                totalBytes > 0 ? ` / ${Math.round(totalBytes / 1024 / 1024)} MB` : ''
              }...`,
            });
          }
        });

        nodeStream.on('error', reject);
        out.on('error', reject);
        out.on('finish', () => {
          signal.removeEventListener('abort', abortHandler);
          resolve();
        });
        nodeStream.pipe(out);
      });

      const stat = fs.statSync(partPath);
      if (stat.size < 256) {
        throw new Error('Downloaded file was unexpectedly empty or corrupt.');
      }
      if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      fs.renameSync(partPath, destPath);
    } catch (err) {
      try {
        out.close();
      } catch {
        // Ignore stream close race.
      }
      if (fs.existsSync(partPath)) {
        try {
          fs.unlinkSync(partPath);
        } catch {
          // Ignore temp cleanup failure.
        }
      }
      throw err;
    }
  }

  private async resolveHfGgufFallbackUrl(repoApiUrl: string, signal: AbortSignal): Promise<string | null> {
    const res = await fetchAllowlisted(repoApiUrl, signal);
    if (!res.ok) return null;
    const json = (await res.json()) as { siblings?: Array<{ rfilename?: string }> };
    const ggufs = (json.siblings ?? [])
      .map((s) => s.rfilename || '')
      .filter((name) => name.toLowerCase().endsWith('.gguf'));
    if (ggufs.length === 0) return null;
    const preferred =
      ggufs.find((n) => /q4_0|q4_k|q4/i.test(n)) ||
      ggufs.find((n) => /q5|q8/i.test(n)) ||
      ggufs[0];
    const repoPath = repoApiUrl.replace('https://huggingface.co/api/models/', '');
    return `https://huggingface.co/${repoPath}/resolve/main/${preferred}`;
  }

  public async downloadModel(
    catalogId: string,
    settings: AppSettings,
    onProgress: (ev: LocalDownloadProgressEvent) => void
  ): Promise<LocalModelCatalogItem> {
    const entry = LOCAL_MODEL_CATALOG.find((c) => c.id === catalogId);
    if (!entry) {
      throw new Error(`Unknown local catalog model "${catalogId}".`);
    }
    if (entry.builtin) {
      const list = await this.listCatalogWithStatus(settings);
      return list.find((c) => c.id === catalogId)!;
    }

    const storageDir = getLocalAiStorageDir(settings);
    const controller = new AbortController();
    this.activeDownloads.set(catalogId, controller);

    try {
      if (entry.providerId === 'ollama' && entry.ollamaTag) {
        const ollamaUrl = (settings.localAi?.ollamaBaseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
        onProgress({
          catalogId,
          displayName: entry.displayName,
          status: 'starting',
          downloadedBytes: 0,
          totalBytes: entry.downloadSizeMb * 1024 * 1024,
          percent: 0,
          message: `Pulling ${entry.ollamaTag} via Ollama...`,
        });

        const res = await fetch(`${ollamaUrl}/api/pull`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: entry.ollamaTag, stream: true }),
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          const text = await res.text().catch(() => '');
          throw new Error(
            `Ollama pull failed (${res.status}). Ensure Ollama is installed and running on ${ollamaUrl}. ${text}`
          );
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
              const ev = JSON.parse(trimmed) as {
                status?: string;
                completed?: number;
                total?: number;
                error?: string;
              };
              if (ev.error) throw new Error(ev.error);
              const total = Number(ev.total ?? entry.downloadSizeMb * 1024 * 1024);
              const completed = Number(ev.completed ?? 0);
              const percent = total > 0 ? Math.min(99, Math.round((completed / total) * 100)) : 0;
              onProgress({
                catalogId,
                displayName: entry.displayName,
                status: 'downloading',
                downloadedBytes: completed,
                totalBytes: total,
                percent,
                message: ev.status || 'Downloading via Ollama...',
              });
            } catch (parseErr) {
              if (parseErr instanceof Error && !parseErr.message.includes('JSON')) {
                throw parseErr;
              }
            }
          }
        }
      } else {
        const destPath = this.resolveItemPath(storageDir, entry.localFileName);
        if (!destPath) throw new Error('Invalid download destination.');

        try {
          await this.streamFileWithProgress(
            entry.downloadUrl,
            destPath,
            catalogId,
            entry.displayName,
            controller.signal,
            onProgress
          );
        } catch (err) {
          // Handle repositories whose quantized GGUF filenames vary on HuggingFace
          if (
            entry.id === 'sd-lcm-dreamshaper-v7' &&
            err instanceof Error &&
            err.message.includes('HTTP 404')
          ) {
            const resolvedUrl = await this.resolveHfGgufFallbackUrl(
              'https://huggingface.co/api/models/Steward/lcm-dreamshaper-v7-gguf',
              controller.signal
            );
            if (!resolvedUrl) throw err;
            await this.streamFileWithProgress(
              resolvedUrl,
              destPath,
              catalogId,
              entry.displayName,
              controller.signal,
              onProgress
            );
          } else {
            throw err;
          }
        }

        if (entry.companionUrl && entry.companionFileName) {
          const companionPath = this.resolveItemPath(storageDir, entry.companionFileName);
          if (companionPath) {
            await this.streamFileWithProgress(
              entry.companionUrl,
              companionPath,
              catalogId,
              `${entry.displayName} (config)`,
              controller.signal,
              onProgress
            );
          }
        }
      }

      onProgress({
        catalogId,
        displayName: entry.displayName,
        status: 'completed',
        downloadedBytes: entry.downloadSizeMb * 1024 * 1024,
        totalBytes: entry.downloadSizeMb * 1024 * 1024,
        percent: 100,
        message: `${entry.displayName} installed and ready.`,
      });

      const updated = await this.listCatalogWithStatus(settings);
      return updated.find((c) => c.id === catalogId)!;
    } catch (err) {
      const cancelled = controller.signal.aborted;
      onProgress({
        catalogId,
        displayName: entry.displayName,
        status: cancelled ? 'cancelled' : 'error',
        downloadedBytes: 0,
        totalBytes: 0,
        percent: 0,
        message: cancelled
          ? 'Download cancelled.'
          : err instanceof Error
            ? err.message
            : String(err),
      });
      throw err;
    } finally {
      this.activeDownloads.delete(catalogId);
    }
  }

  public async installRuntimeHelper(
    runtimeId: 'ollama' | 'llamacpp' | 'whisper' | 'piper' | 'sd',
    settings: AppSettings,
    onProgress: (ev: LocalDownloadProgressEvent) => void
  ): Promise<{ ok: boolean; message: string; runtime: LocalRuntimeStatus | null }> {
    const storageDir = getLocalAiStorageDir(settings);
    const catalogId = `runtime:${runtimeId}`;
    const controller = new AbortController();
    this.activeDownloads.set(catalogId, controller);

    try {
      if (runtimeId === 'ollama') {
        const installerPath = path.join(storageDir, 'downloads', 'OllamaSetup.exe');
        await this.streamFileWithProgress(
          'https://ollama.com/download/OllamaSetup.exe',
          installerPath,
          catalogId,
          'Ollama Windows Installer',
          controller.signal,
          onProgress
        );

        let opened = false;
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          const electron = require('electron') as { shell?: { openPath: (p: string) => Promise<string> } };
          if (electron?.shell?.openPath) {
            const errMsg = await electron.shell.openPath(installerPath);
            opened = !errMsg;
          }
        } catch {
          opened = false;
        }

        onProgress({
          catalogId,
          displayName: 'Ollama Windows Installer',
          status: 'completed',
          downloadedBytes: 1,
          totalBytes: 1,
          percent: 100,
          message: opened
            ? 'Ollama installer launched. Complete setup, then click Check Runtimes.'
            : `Downloaded OllamaSetup.exe to ${installerPath}. Run it and click Check Runtimes.`,
        });

        const statuses = await detectAllLocalRuntimes(settings);
        return {
          ok: true,
          message: opened
            ? 'Ollama installer downloaded and launched. Complete installation, then click Check Runtimes.'
            : `Downloaded Ollama installer to ${installerPath}. Run it to complete setup.`,
          runtime: statuses.find((s) => s.id === 'ollama') ?? null,
        };
      }

      const spec = RUNTIME_GITHUB_REPOS[runtimeId];
      onProgress({
        catalogId,
        displayName: runtimeId,
        status: 'starting',
        downloadedBytes: 0,
        totalBytes: 0,
        percent: 0,
        message: `Querying latest Windows x64 release for ${spec.repo}...`,
      });

      const relRes = await fetchAllowlisted(
        `https://api.github.com/repos/${spec.repo}/releases/latest`,
        controller.signal,
        { Accept: 'application/vnd.github+json' }
      );
      if (!relRes.ok) {
        throw new Error(`GitHub release lookup failed (${relRes.status}) for ${spec.repo}.`);
      }

      const relJson = (await relRes.json()) as {
        assets?: Array<{ name?: string; browser_download_url?: string }>;
      };
      const assets = (relJson.assets ?? []).filter(
        (a) =>
          a.name &&
          a.browser_download_url &&
          a.name.toLowerCase().endsWith('.zip') &&
          !spec.rejectPattern.test(a.name)
      );

      let chosen = null as { name?: string; browser_download_url?: string } | null;
      for (const pat of spec.preferPatterns) {
        chosen = assets.find((a) => pat.test(a.name || '')) ?? null;
        if (chosen) break;
      }
      if (!chosen) {
        chosen = assets.find((a) => /win|windows/i.test(a.name || '')) ?? null;
      }
      if (!chosen?.browser_download_url) {
        throw new Error(
          `No compatible Windows CPU x64 zip found in latest ${spec.repo} release. Download manually from GitHub Releases.`
        );
      }

      const zipPath = path.join(storageDir, 'downloads', chosen.name || `${runtimeId}.zip`);
      const extractDir = path.join(storageDir, 'bin', runtimeId);

      await this.streamFileWithProgress(
        chosen.browser_download_url,
        zipPath,
        catalogId,
        `${runtimeId} runtime`,
        controller.signal,
        onProgress
      );

      onProgress({
        catalogId,
        displayName: `${runtimeId} runtime`,
        status: 'extracting',
        downloadedBytes: 1,
        totalBytes: 1,
        percent: 96,
        message: `Extracting ${chosen.name} to Local AI folder...`,
      });

      await extractZip(zipPath, extractDir);
      try {
        if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
      } catch {
        // Non-fatal archive cleanup.
      }

      onProgress({
        catalogId,
        displayName: `${runtimeId} runtime`,
        status: 'completed',
        downloadedBytes: 1,
        totalBytes: 1,
        percent: 100,
        message: `${runtimeId} installed cleanly.`,
      });

      const statuses = await detectAllLocalRuntimes(settings);
      const matched = statuses.find((s) => s.id === runtimeId) ?? null;
      return {
        ok: Boolean(matched?.installed),
        message: matched?.installed
          ? `${matched.name} installed at ${matched.binaryPath}.`
          : `Archive extracted to ${extractDir}. Click Check Runtimes if binary is in a subfolder.`,
        runtime: matched,
      };
    } catch (err) {
      onProgress({
        catalogId,
        displayName: runtimeId,
        status: controller.signal.aborted ? 'cancelled' : 'error',
        downloadedBytes: 0,
        totalBytes: 0,
        percent: 0,
        message: err instanceof Error ? err.message : String(err),
      });
      throw err;
    } finally {
      this.activeDownloads.delete(catalogId);
    }
  }

  public async deleteModel(catalogId: string, settings: AppSettings): Promise<LocalModelCatalogItem[]> {
    const entry = LOCAL_MODEL_CATALOG.find((c) => c.id === catalogId);
    if (!entry) {
      throw new Error(`Unknown model catalog entry "${catalogId}".`);
    }
    if (entry.builtin) {
      throw new Error('Built-in procedural renderer cannot be removed.');
    }

    if (entry.providerId === 'ollama' && entry.ollamaTag) {
      const ollamaUrl = (settings.localAi?.ollamaBaseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
      const res = await fetch(`${ollamaUrl}/api/delete`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: entry.ollamaTag }),
      });
      if (!res.ok && res.status !== 404) {
        const msg = await res.text().catch(() => '');
        throw new Error(`Failed to remove Ollama model ${entry.ollamaTag}: ${msg || res.statusText}`);
      }
    } else {
      const storageDir = getLocalAiStorageDir(settings);
      const target = this.resolveItemPath(storageDir, entry.localFileName);
      if (target && fs.existsSync(target)) {
        fs.unlinkSync(target);
      }
      if (entry.companionFileName) {
        const comp = this.resolveItemPath(storageDir, entry.companionFileName);
        if (comp && fs.existsSync(comp)) {
          fs.unlinkSync(comp);
        }
      }
    }

    return this.listCatalogWithStatus(settings);
  }
}

export const localModelManager = new LocalModelManager();
