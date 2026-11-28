import { create } from 'zustand';
import type {
  AppSettings,
  DashboardSummary,
  FallbackEventRecord,
  LocalDownloadProgressEvent,
  LocalModelCatalogItem,
  LocalRuntimeStatus,
  LocalSystemResources,
  ModelDefinition,
  NotificationItem,
  ProjectRecord,
  PromptTemplateRecord,
  ProviderConfig,
  PublishingJobRecord,
  RouterRuntimeStatus,
  SmartRouteDecision,
  UplikaConnectionSummary,
  UsageMetricRecord,
} from '@shared/types';
import type { PipelineProgressEvent, ProjectBundle, PublishingProgressEvent, RenderProgressEvent } from '@shared/ipc';

export type NavTab =
  | 'dashboard'
  | 'new_production'
  | 'projects'
  | 'production_queue'
  | 'asset_library'
  | 'video_editor'
  | 'publishing'
  | 'ai_models'
  | 'prompt_library'
  | 'settings';

export function mediaUrl(filePath: string | null | undefined): string {
  if (!filePath) return '';
  return `autodoc-media://local?path=${encodeURIComponent(filePath)}`;
}

interface StudioState {
  activeNav: NavTab;
  setActiveNav: (tab: NavTab) => void;
  appInfo: {
    version: string;
    platform: string;
    userDataPath: string;
    ffmpegReady: boolean;
    ffprobeReady: boolean;
  } | null;
  dashboard: DashboardSummary | null;
  projects: ProjectRecord[];
  currentProjectId: string | null;
  currentBundle: ProjectBundle | null;
  providers: ProviderConfig[];
  models: ModelDefinition[];
  fallbackLogs: FallbackEventRecord[];
  usageMetrics: UsageMetricRecord[];
  routerStatus: RouterRuntimeStatus | null;
  lastRouteDecision: SmartRouteDecision | null;
  localRuntimes: LocalRuntimeStatus[];
  localCatalog: LocalModelCatalogItem[];
  localResources: LocalSystemResources | null;
  localDownloadProgress: Record<string, LocalDownloadProgressEvent>;
  prompts: PromptTemplateRecord[];
  settings: AppSettings | null;
  notifications: NotificationItem[];
  youtubeStatus: {
    connected: boolean;
    channelTitle?: string;
    channelId?: string;
    hasClientConfig: boolean;
  } | null;
  uplikaStatus: UplikaConnectionSummary | null;
  publishingJobs: PublishingJobRecord[];
  liveProgress: Record<string, PipelineProgressEvent>;
  renderProgress: Record<string, RenderProgressEvent>;
  loading: boolean;
  errorBanner: string | null;
  setErrorBanner: (msg: string | null) => void;
  init: () => Promise<() => void>;
  refreshAll: () => Promise<void>;
  selectProject: (projectId: string | null) => Promise<void>;
  refreshCurrentBundle: () => Promise<void>;
  refreshModelsAndUsage: () => Promise<void>;
  refreshLocalAi: () => Promise<void>;
  refreshPrompts: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  refreshYouTubeStatus: () => Promise<void>;
  refreshPublishing: () => Promise<void>;
}

export const useStudioStore = create<StudioState>((set, get) => ({
  activeNav: 'dashboard',
  setActiveNav: (tab) => set({ activeNav: tab }),
  appInfo: null,
  dashboard: null,
  projects: [],
  currentProjectId: null,
  currentBundle: null,
  providers: [],
  models: [],
  fallbackLogs: [],
  usageMetrics: [],
  routerStatus: null,
  lastRouteDecision: null,
  localRuntimes: [],
  localCatalog: [],
  localResources: null,
  localDownloadProgress: {},
  prompts: [],
  settings: null,
  notifications: [],
  youtubeStatus: null,
  uplikaStatus: null,
  publishingJobs: [],
  liveProgress: {},
  renderProgress: {},
  loading: true,
  errorBanner: null,
  setErrorBanner: (msg) => set({ errorBanner: msg }),

  init: async () => {
    await get().refreshAll();
    set({ loading: false });

    const unsubProgress = window.autoDoc.events.onPipelineProgress((ev) => {
      set((s) => ({
        liveProgress: { ...s.liveProgress, [ev.projectId]: ev },
      }));
      if (
        ev.status === 'completed' ||
        ev.status === 'failed' ||
        ev.status === 'waiting_approval' ||
        ev.status === 'paused' ||
        ev.status === 'cancelled'
      ) {
        void get().refreshAll();
        if (get().currentProjectId === ev.projectId) {
          void get().refreshCurrentBundle();
        }
      }
    });

    const unsubRender = window.autoDoc.events.onRenderProgress((ev) => {
      set((s) => ({
        renderProgress: { ...s.renderProgress, [ev.projectId]: ev },
      }));
      if (ev.percent >= 100 && get().currentProjectId === ev.projectId) {
        void get().refreshCurrentBundle();
      }
    });

    const unsubRoute = window.autoDoc.events.onRouteDecision((decision) => {
      set((s) => ({
        lastRouteDecision: decision,
        routerStatus: s.routerStatus
          ? {
              ...s.routerStatus,
              lastDecision: decision,
              recentDecisions: [decision, ...s.routerStatus.recentDecisions].slice(0, 20),
            }
          : null,
      }));
    });

    const unsubLocalDl = window.autoDoc.events.onLocalDownloadProgress((ev) => {
      set((s) => ({
        localDownloadProgress: { ...s.localDownloadProgress, [ev.catalogId]: ev },
      }));
      if (ev.status === 'completed') {
        void get().refreshLocalAi();
        void get().refreshModelsAndUsage();
      }
    });

    const unsubNotif = window.autoDoc.events.onNotification((item) => {
      set((s) => ({ notifications: [item, ...s.notifications].slice(0, 50) }));
    });

    const unsubLog = window.autoDoc.events.onLog((entry) => {
      const cur = get().currentBundle;
      if (cur && entry.projectId === cur.project.id) {
        set({
          currentBundle: {
            ...cur,
            logs: [entry, ...cur.logs].slice(0, 250),
          },
        });
      }
    });

    const unsubPub = window.autoDoc.events.onPublishingProgress((ev: PublishingProgressEvent) => {
      set((s) => ({
        publishingJobs: s.publishingJobs.map((j) =>
          j.id === ev.jobId
            ? {
                ...j,
                status: ev.status,
                stageLabel: ev.stageLabel,
                uploadProgress: ev.uploadProgress,
                processingProgress: ev.processingProgress,
                youtubeUrl: ev.youtubeUrl ?? j.youtubeUrl,
                errorMessage: ev.errorMessage ?? j.errorMessage,
              }
            : j
        ),
      }));
      if (
        ev.status === 'published' ||
        ev.status === 'scheduled' ||
        ev.status === 'failed' ||
        ev.status === 'cancelled'
      ) {
        void get().refreshPublishing();
        if (get().currentProjectId === ev.projectId) {
          void get().refreshCurrentBundle();
        }
      }
    });

    return () => {
      unsubProgress();
      unsubRender();
      unsubRoute();
      unsubLocalDl();
      unsubNotif();
      unsubLog();
      unsubPub();
    };
  },

  refreshAll: async () => {
    const [appInfo, dashboard, projects, providers, models, fallbackLogs, usageMetrics, routerStatus, prompts, settings, notifications, youtubeStatus, uplikaStatus, publishingJobs] =
      await Promise.all([
        window.autoDoc.app.getInfo(),
        window.autoDoc.app.getDashboard(),
        window.autoDoc.projects.list(),
        window.autoDoc.models.listProviders(),
        window.autoDoc.models.listModels(),
        window.autoDoc.models.listFallbackLogs(),
        window.autoDoc.models.listUsageMetrics(),
        window.autoDoc.models.getRouterStatus(),
        window.autoDoc.prompts.list(),
        window.autoDoc.settings.get(),
        window.autoDoc.app.getNotifications(),
        window.autoDoc.youtube.getConnectionStatus(),
        window.autoDoc.publishing.getUplikaStatus(),
        window.autoDoc.publishing.listJobs(),
      ]);

    const root = document.documentElement;
    if (settings.appearance.theme === 'light') {
      root.classList.add('light');
      root.classList.remove('dark');
    } else {
      root.classList.add('dark');
      root.classList.remove('light');
    }

    let currentProjectId = get().currentProjectId;
    if (!currentProjectId || !projects.some((p) => p.id === currentProjectId)) {
      currentProjectId = projects[0]?.id ?? null;
    }

    set({
      appInfo,
      dashboard,
      projects,
      providers,
      models,
      fallbackLogs,
      usageMetrics,
      routerStatus,
      lastRouteDecision: routerStatus?.lastDecision ?? get().lastRouteDecision,
      prompts,
      settings,
      notifications,
      youtubeStatus,
      uplikaStatus,
      publishingJobs,
      currentProjectId,
    });
    void get().refreshLocalAi().catch(() => undefined);

    if (currentProjectId) {
      const bundle = await window.autoDoc.projects.getBundle(currentProjectId);
      set({ currentBundle: bundle });
    } else {
      set({ currentBundle: null });
    }
  },

  selectProject: async (projectId) => {
    set({ currentProjectId: projectId });
    if (projectId) {
      const bundle = await window.autoDoc.projects.getBundle(projectId);
      set({ currentBundle: bundle });
    } else {
      set({ currentBundle: null });
    }
  },

  refreshCurrentBundle: async () => {
    const pid = get().currentProjectId;
    if (!pid) return;
    const bundle = await window.autoDoc.projects.getBundle(pid);
    set({ currentBundle: bundle });
  },

  refreshModelsAndUsage: async () => {
    const [providers, models, fallbackLogs, usageMetrics, routerStatus] = await Promise.all([
      window.autoDoc.models.listProviders(),
      window.autoDoc.models.listModels(),
      window.autoDoc.models.listFallbackLogs(),
      window.autoDoc.models.listUsageMetrics(),
      window.autoDoc.models.getRouterStatus(),
    ]);
    set((s) => ({
      providers,
      models,
      fallbackLogs,
      usageMetrics,
      routerStatus,
      lastRouteDecision: routerStatus?.lastDecision ?? s.lastRouteDecision,
    }));
  },

  refreshLocalAi: async () => {
    const [localRuntimes, localCatalog, localResources] = await Promise.all([
      window.autoDoc.localAi.detectRuntimes(),
      window.autoDoc.localAi.listCatalog(),
      window.autoDoc.localAi.getSystemResources(),
    ]);
    set({ localRuntimes, localCatalog, localResources });
  },

  refreshPrompts: async () => {
    const prompts = await window.autoDoc.prompts.list();
    set({ prompts });
  },

  refreshSettings: async () => {
    const settings = await window.autoDoc.settings.get();
    const root = document.documentElement;
    if (settings.appearance.theme === 'light') {
      root.classList.add('light');
      root.classList.remove('dark');
    } else {
      root.classList.add('dark');
      root.classList.remove('light');
    }
    set({ settings });
  },

  refreshYouTubeStatus: async () => {
    const youtubeStatus = await window.autoDoc.youtube.getConnectionStatus();
    set({ youtubeStatus });
  },

  refreshPublishing: async () => {
    const [uplikaStatus, publishingJobs] = await Promise.all([
      window.autoDoc.publishing.getUplikaStatus(),
      window.autoDoc.publishing.listJobs(),
    ]);
    set({ uplikaStatus, publishingJobs });
  },
}));
