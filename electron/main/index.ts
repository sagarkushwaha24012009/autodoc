import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { app, BrowserWindow, protocol, safeStorage } from 'electron';
import { createDatabase } from './db/client';
import { StudioRepository } from './db/repositories';
import { CredentialStore } from './security/credentials';
import { assertInsideDir } from './security/paths';
import { FallbackRouter } from './ai/fallbackRouter';
import { PipelineOrchestrator } from './pipeline/orchestrator';
import { registerIpcHandlers } from './ipc/registerHandlers';
import { UplikaProvider } from './publishing/uplikaProvider';
import { PublishingService } from './publishing/publishingService';
import { UplikaDailyScheduler } from './publishing/dailyScheduler';

const mainDir = __dirname;

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'autodoc-media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: false,
    },
  },
]);

let mainWindow: BrowserWindow | null = null;

function mimeForExt(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.wav':
      return 'audio/wav';
    case '.mp3':
      return 'audio/mpeg';
    case '.mp4':
      return 'video/mp4';
    case '.json':
      return 'application/json';
    case '.srt':
    case '.ass':
    case '.txt':
      return 'text/plain; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}

function registerMediaProtocol(repo: StudioRepository): void {
  protocol.handle('autodoc-media', async (request) => {
    try {
      const url = new URL(request.url);
      const rawPath = url.searchParams.get('path');
      if (!rawPath) {
        return new Response('Missing path parameter', { status: 400 });
      }
      const resolved = path.resolve(rawPath);
      const settings = repo.getSettings();
      const previewDir = path.join(app.getPath('userData'), 'voice_previews');
      const projects = repo.listProjects();
      const allowedRoots = [
        settings.general.projectsBaseDir,
        settings.export.outputDir,
        previewDir,
        ...projects.map((p) => p.rootPath),
      ];

      const isAllowed = allowedRoots.some((root) => {
        try {
          assertInsideDir(root, resolved);
          return true;
        } catch {
          return false;
        }
      });

      if (!isAllowed || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        return new Response('Forbidden or not found', { status: 403 });
      }

      const stat = fs.statSync(resolved);
      const mime = mimeForExt(resolved);
      const rangeHeader = request.headers.get('range');

      if (rangeHeader) {
        const match = rangeHeader.match(/bytes=(\d+)-(\d*)/);
        if (match) {
          const start = Number(match[1]);
          const end = match[2] ? Math.min(stat.size - 1, Number(match[2])) : stat.size - 1;
          const chunkSize = Math.max(0, end - start + 1);
          const stream = fs.createReadStream(resolved, { start, end });
          return new Response(Readable.toWeb(stream) as ReadableStream, {
            status: 206,
            headers: {
              'Content-Range': `bytes ${start}-${end}/${stat.size}`,
              'Accept-Ranges': 'bytes',
              'Content-Length': String(chunkSize),
              'Content-Type': mime,
            },
          });
        }
      }

      const stream = fs.createReadStream(resolved);
      return new Response(Readable.toWeb(stream) as ReadableStream, {
        status: 200,
        headers: {
          'Accept-Ranges': 'bytes',
          'Content-Length': String(stat.size),
          'Content-Type': mime,
        },
      });
    } catch {
      return new Response('Internal media read error', { status: 500 });
    }
  });
}

function createWindow(): void {
  const isSmokeTest = process.env.AUTODOC_SMOKE_TEST === '1';

  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1120,
    minHeight: 720,
    show: !isSmokeTest,
    title: 'AutoDoc Studio',
    backgroundColor: '#0b0d12',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(mainDir, '../preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  if (isSmokeTest) {
    const rendererErrors: string[] = [];
    const watchdog = setTimeout(() => {
      console.error('AUTODOC_SMOKE_TIMEOUT: hung waiting for smoke check');
      app.exit(1);
    }, 20000);
    mainWindow.webContents.on('console-message', (ev) => {
      if (ev.level === 'error') rendererErrors.push(ev.message);
    });
    mainWindow.webContents.on('did-fail-load', (_ev, code, desc) => {
      rendererErrors.push(`did-fail-load ${code}: ${desc}`);
    });
    mainWindow.webContents.once('did-finish-load', async () => {
      console.error('AUTODOC_SMOKE_STEP: did-finish-load');
      try {
        await new Promise((r) => setTimeout(r, 800));
        console.error('AUTODOC_SMOKE_STEP: running executeJavaScript');
        const result = await mainWindow!.webContents.executeJavaScript(`
          (async () => {
            const hasApi = Boolean(window.autoDoc);
            const info = hasApi ? await window.autoDoc.app.getInfo() : null;
            const dash = hasApi ? await window.autoDoc.app.getDashboard() : null;
            const prompts = hasApi ? await window.autoDoc.prompts.list() : [];
            const providers = hasApi ? await window.autoDoc.models.listProviders() : [];
            const models = hasApi ? await window.autoDoc.models.listModels() : [];
            const routerStatus = hasApi ? await window.autoDoc.models.getRouterStatus() : null;
            const s = hasApi ? await window.autoDoc.settings.get() : null;
            const pubStatus = hasApi ? await window.autoDoc.publishing.getUplikaStatus() : null;
            const pubJobs = hasApi ? await window.autoDoc.publishing.listJobs() : null;
            const schedulerStatus = hasApi ? await window.autoDoc.publishing.getSchedulerStatus() : null;
            let outsideBlocked = false;
            if (hasApi) {
              try {
                await window.autoDoc.publishing.startUpload({
                  projectId: 'smoke-test',
                  filePath: 'C:/Windows/System32/notepad.exe',
                  thumbnailPath: null,
                  title: 'Blocked Test',
                  description: 'Blocked',
                  tags: [],
                  categoryId: '27',
                  destinationAccountId: 'acc',
                  privacyStatus: 'private',
                  scheduledAt: null,
                  scheduleMode: 'none',
                  containsSyntheticMedia: true,
                  defaultLanguage: 'en',
                  madeForKids: false,
                  publicApproved: false
                });
              } catch {
                outsideBlocked = true;
              }
            }
            const created = hasApi ? await window.autoDoc.projects.create({
              name: 'Smoke Test Documentary',
              config: {
                topic: 'How deep ocean hydrothermal vents sustain life',
                additionalContext: '',
                targetDurationMinutes: 5,
                language: 'English',
                targetAudience: 'General',
                documentaryType: 'Explainer',
                narrationVoice: 'Enzo',
                voiceStyle: s.voice.defaultStylePrompt,
                voicePace: 1,
                visualStyle: 'Modern 2D Cartoon Explainer',
                styleLockPhrase: s.imageGeneration.styleLockPhrase,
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
                autoPrepareYoutube: true
              },
              startImmediately: false
            }) : null;
            const listed = hasApi ? await window.autoDoc.projects.list() : [];
            if (created) await window.autoDoc.projects.delete(created.id);
            const localRuntimes = hasApi ? await window.autoDoc.localAi.detectRuntimes() : [];
            const localCatalog = hasApi ? await window.autoDoc.localAi.listCatalog() : [];
            const localResources = hasApi ? await window.autoDoc.localAi.getSystemResources() : null;
            const heading = document.querySelector('h1')?.textContent || '';
            return {
              hasApi,
              info,
              dash,
              promptCount: prompts.length,
              providerCount: providers.length,
              modelCount: models.length,
              routerMode: routerStatus?.mode || null,
              localExecutionMode: s?.localAi?.executionMode || null,
              localRuntimeCount: localRuntimes.length,
              localCatalogCount: localCatalog.length,
              localThreads: localResources?.logicalThreads ?? 0,
              pubStatus,
              pubJobsCount: Array.isArray(pubJobs) ? pubJobs.length : -1,
              schedulerStatus,
              outsideBlocked,
              createdSlug: created?.slug || null,
              listedCountAfterCreate: listed.length,
              heading
            };
          })()
        `);
        console.log('AUTODOC_SMOKE_RESULT:', JSON.stringify({ ...result, rendererErrors }));
        const ok =
          result?.hasApi &&
          result?.info?.ffmpegReady &&
          result?.info?.ffprobeReady &&
          result?.promptCount >= 7 &&
          result?.providerCount >= 11 &&
          result?.modelCount >= 50 &&
          result?.localExecutionMode === 'automatic' &&
          result?.localRuntimeCount >= 6 &&
          result?.localCatalogCount >= 12 &&
          result?.localThreads >= 1 &&
          Boolean(result?.pubStatus && typeof result?.pubStatus?.status === 'string') &&
          Boolean(result?.schedulerStatus && result?.schedulerStatus?.targetTime === '10:00') &&
          result?.pubJobsCount >= 0 &&
          result?.outsideBlocked === true &&
          Boolean(result?.createdSlug) &&
          result?.listedCountAfterCreate >= 1 &&
          result?.heading === 'Studio Dashboard' &&
          rendererErrors.length === 0;
        clearTimeout(watchdog);
        app.exit(ok ? 0 : 1);
      } catch (err) {
        clearTimeout(watchdog);
        console.error('AUTODOC_SMOKE_ERROR:', err);
        app.exit(1);
      }
    });
  }

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(mainDir, '../../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

if (process.env.AUTODOC_USER_DATA_DIR) {
  app.setPath('userData', process.env.AUTODOC_USER_DATA_DIR);
}

app.whenReady().then(() => {
  const userDataDir = app.getPath('userData');
  const isCustomUd = Boolean(process.env.AUTODOC_USER_DATA_DIR);
  const defaultProjectsDir = isCustomUd
    ? path.join(userDataDir, 'Projects')
    : path.join(app.getPath('documents'), 'AutoDocStudio', 'Projects');
  const defaultOutputDir = isCustomUd
    ? path.join(userDataDir, 'Exports')
    : path.join(app.getPath('videos'), 'AutoDocStudio');
  fs.mkdirSync(defaultProjectsDir, { recursive: true });
  fs.mkdirSync(defaultOutputDir, { recursive: true });

  const dbCtx = createDatabase(
    path.join(userDataDir, 'autodoc.sqlite'),
    defaultProjectsDir,
    defaultOutputDir
  );
  const creds = new CredentialStore(userDataDir, safeStorage);
  // Strip any deprecated direct YouTube OAuth client secrets/tokens safely
  for (const legacyKey of ['youtube:oauth:clientId', 'youtube:oauth:clientSecret', 'youtube:oauth:tokens']) {
    if (creds.hasSecret(legacyKey)) creds.deleteSecret(legacyKey);
  }
  const repo = new StudioRepository(dbCtx, creds);
  const router = new FallbackRouter(repo, creds);
  const uplika = new UplikaProvider(repo, creds);
  const publishing = new PublishingService(repo, uplika);
  const scheduler = new UplikaDailyScheduler(repo, publishing, uplika);
  const orchestrator = new PipelineOrchestrator(repo, router, publishing, scheduler);

  // Recover any interrupted jobs cleanly on startup
  const recovered = repo.recoverInterruptedProjects();
  const recoveredPub = publishing.recoverInterruptedJobs();
  if (recovered > 0 || recoveredPub > 0) {
    repo.addNotification({
      title: 'Recovered Interrupted Tasks',
      message: `${recovered} production(s) and ${recoveredPub} publishing job(s) recovered cleanly after restart.`,
      level: 'info',
    });
  }

  const sendToRenderer = (channel: string, payload: unknown) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(channel, payload);
    }
  };

  repo.setEventHooks({
    onLog: (log) => sendToRenderer('event:log', log),
    onNotification: (item) => sendToRenderer('event:notification', item),
  });
  orchestrator.setCallbacks({
    onProgress: (ev) => sendToRenderer('event:pipelineProgress', ev),
    onRenderProgress: (ev) => sendToRenderer('event:renderProgress', ev),
  });
  router.setRouteDecisionCallback((decision) => sendToRenderer('event:routeDecision', decision));
  publishing.setProgressCallback((ev) => sendToRenderer('event:publishingProgress', ev));

  registerMediaProtocol(repo);
  registerIpcHandlers({
    repo,
    creds,
    router,
    orchestrator,
    uplika,
    publishing,
    scheduler,
    onDownloadProgress: (ev) => sendToRenderer('event:localDownloadProgress', ev),
  });
  if (process.env.AUTODOC_SMOKE_TEST !== '1') {
    scheduler.start();
  }
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  app.on('before-quit', () => {
    scheduler.stop();
    dbCtx.close();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
