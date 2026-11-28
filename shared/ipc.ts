import type {
  AppSettings,
  AssetRecord,
  CharacterReference,
  DashboardSummary,
  FallbackEventRecord,
  ImageBatchRecord,
  LocalDownloadProgressEvent,
  LocalModelCatalogItem,
  LocalRuntimeStatus,
  LocalSystemResources,
  LogEntryRecord,
  ModelDefinition,
  NotificationItem,
  OutputQuality,
  PipelineTaskKey,
  ProjectProductionConfig,
  ProjectRecord,
  PromptTemplateRecord,
  PromptVersionRecord,
  ProviderConfig,
  PublishingJobRecord,
  QualityReport,
  RenderResult,
  ResearchReport,
  RouterRuntimeStatus,
  ScriptDocument,
  SmartRouteDecision,
  SmartTaskCategory,
  StageStateRecord,
  StoryboardScene,
  ThumbnailOption,
  TimelineProject,
  TranscriptData,
  TrendInsight,
  UplikaConnectionSummary,
  UsageMetricRecord,
  VoiceoverManifest,
  YouTubeMetadata,
  YouTubeUploadRecord,
} from './types';
import type { PipelineStageKey } from './pipeline';

export interface ProjectBundle {
  project: ProjectRecord;
  stages: StageStateRecord[];
  research: ResearchReport | null;
  script: ScriptDocument | null;
  voiceover: VoiceoverManifest | null;
  transcript: TranscriptData | null;
  characters: CharacterReference[];
  scenes: StoryboardScene[];
  batches: ImageBatchRecord[];
  timeline: TimelineProject | null;
  qualityReport: QualityReport | null;
  renderResult: RenderResult | null;
  thumbnails: ThumbnailOption[];
  youtubeMetadata: YouTubeMetadata | null;
  youtubeUpload: YouTubeUploadRecord | null;
  assets: AssetRecord[];
  logs: LogEntryRecord[];
}

export interface PipelineProgressEvent {
  projectId: string;
  stageKey: PipelineStageKey;
  status: string;
  progress: number;
  message: string;
  activeModel?: string | null;
  activeProvider?: string | null;
  batchNumber?: number;
  generatedAssetCount?: number;
}

export interface RenderProgressEvent {
  projectId: string;
  percent: number;
  phase: string;
  etaSeconds: number | null;
  currentFrame?: number;
}

export interface PublishingProgressEvent {
  jobId: string;
  projectId: string;
  status: PublishingJobRecord['status'];
  stageLabel: string;
  uploadProgress: number | null;
  processingProgress: number | null;
  youtubeUrl?: string | null;
  errorMessage?: string | null;
}

export interface AutoDocApi {
  app: {
    getInfo: () => Promise<{ version: string; platform: string; userDataPath: string; ffmpegReady: boolean; ffprobeReady: boolean }>;
    openFolder: (targetPath: string) => Promise<void>;
    selectDirectory: (title?: string) => Promise<string | null>;
    selectFile: (filters: Array<{ name: string; extensions: string[] }>) => Promise<string | null>;
    getDashboard: () => Promise<DashboardSummary>;
    getNotifications: () => Promise<NotificationItem[]>;
    markNotificationRead: (id: string) => Promise<void>;
  };
  projects: {
    list: () => Promise<ProjectRecord[]>;
    getBundle: (projectId: string) => Promise<ProjectBundle>;
    create: (input: { name?: string; config: ProjectProductionConfig; startImmediately?: boolean }) => Promise<ProjectRecord>;
    updateConfig: (projectId: string, config: Partial<ProjectProductionConfig>) => Promise<ProjectRecord>;
    rename: (projectId: string, name: string) => Promise<ProjectRecord>;
    duplicate: (projectId: string) => Promise<ProjectRecord>;
    archive: (projectId: string, archived: boolean) => Promise<ProjectRecord>;
    delete: (projectId: string) => Promise<void>;
    saveScript: (projectId: string, script: ScriptDocument) => Promise<ScriptDocument>;
    saveTimeline: (projectId: string, timeline: TimelineProject) => Promise<TimelineProject>;
    saveYoutubeMetadata: (projectId: string, metadata: YouTubeMetadata) => Promise<YouTubeMetadata>;
    selectThumbnail: (projectId: string, thumbnailId: string) => Promise<ThumbnailOption[]>;
  };
  pipeline: {
    start: (projectId: string, fromStage?: PipelineStageKey) => Promise<void>;
    pause: (projectId: string) => Promise<void>;
    resume: (projectId: string) => Promise<void>;
    cancel: (projectId: string) => Promise<void>;
    retryStage: (projectId: string, stageKey: PipelineStageKey) => Promise<void>;
    skipStage: (projectId: string, stageKey: PipelineStageKey) => Promise<void>;
    approveCharacters: (projectId: string) => Promise<void>;
    regenerateAsset: (projectId: string, assetId: string) => Promise<void>;
    replaceAsset: (projectId: string, assetId: string, sourceFilePath: string) => Promise<AssetRecord>;
    suggestTrendingTopics: (niche: string, language: string) => Promise<TrendInsight[]>;
    renderVideo: (projectId: string, preset: OutputQuality, previewOnly?: boolean) => Promise<RenderResult>;
    cancelRender: (projectId: string) => Promise<void>;
    probeVoices: () => Promise<{ voices: string[]; enzoSupported: boolean; note: string }>;
    previewVoice: (voice: string, stylePrompt: string, sampleText: string) => Promise<{ filePath: string; voiceUsed: string }>;
  };
  youtube: {
    saveOAuthClient: (clientId: string, clientSecret: string) => Promise<void>;
    connect: () => Promise<{ connected: boolean; channelTitle?: string; channelId?: string; error?: string }>;
    disconnect: () => Promise<void>;
    getConnectionStatus: () => Promise<{ connected: boolean; channelTitle?: string; channelId?: string; hasClientConfig: boolean }>;
    approvePublicUpload: (projectId: string, approved: boolean) => Promise<YouTubeUploadRecord>;
    upload: (projectId: string, privacyOverride?: 'private' | 'unlisted' | 'public') => Promise<YouTubeUploadRecord>;
  };
  publishing: {
    getUplikaStatus: () => Promise<UplikaConnectionSummary>;
    saveUplikaKey: (apiKey: string) => Promise<UplikaConnectionSummary>;
    removeUplikaKey: () => Promise<UplikaConnectionSummary>;
    setUplikaEnabled: (enabled: boolean) => Promise<UplikaConnectionSummary>;
    setUplikaWorkspace: (workspaceId: string) => Promise<UplikaConnectionSummary>;
    testUplikaConnection: () => Promise<{ ok: boolean; message: string; summary: UplikaConnectionSummary }>;
    createYouTubeConnectLink: () => Promise<{ url: string; expiresAt: string; via: 'invite' | 'dashboard' }>;
    openUplikaConnectionsDashboard: () => Promise<void>;
    disconnectUplikaAccount: (accountId: string) => Promise<UplikaConnectionSummary>;
    refreshUplikaAccount: (accountId: string) => Promise<UplikaConnectionSummary>;
    getUplikaQuota: () => Promise<{ raw: Record<string, unknown> | null; summary: string }>;
    listJobs: (projectId?: string) => Promise<PublishingJobRecord[]>;
    prepareJob: (projectId: string) => Promise<PublishingJobRecord>;
    validateMetadata: (input: {
      title: string;
      description: string;
      tags: string[];
      privacyStatus: 'private' | 'unlisted' | 'public';
      scheduledAt: string | null;
      scheduleMode: 'none' | 'youtube_publish_at' | 'uplika_scheduled_at';
      filePath: string;
      thumbnailPath: string | null;
      isVerticalOrSquareShort?: boolean;
    }) => Promise<{ valid: boolean; errors: string[]; warnings: string[] }>;
    startUpload: (input: {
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
    }) => Promise<PublishingJobRecord>;
    retryJob: (jobId: string) => Promise<PublishingJobRecord>;
    cancelJob: (jobId: string) => Promise<PublishingJobRecord>;
    refreshJobStatus: (jobId: string) => Promise<PublishingJobRecord>;
  };
  models: {
    listProviders: () => Promise<ProviderConfig[]>;
    listModels: () => Promise<ModelDefinition[]>;
    saveApiKey: (providerId: string, apiKey: string) => Promise<ProviderConfig>;
    clearApiKey: (providerId: string) => Promise<ProviderConfig>;
    updateProvider: (providerId: string, patch: Partial<ProviderConfig>) => Promise<ProviderConfig>;
    updateModel: (modelId: string, capability: string, patch: Partial<ModelDefinition>) => Promise<ModelDefinition[]>;
    testProvider: (providerId: string) => Promise<{ ok: boolean; message: string; availableModels?: string[] }>;
    discoverFreeModels: (providerId?: string) => Promise<{ discoveredCount: number; models: ModelDefinition[] }>;
    getRouterStatus: () => Promise<RouterRuntimeStatus>;
    clearCooldowns: (providerId?: string) => Promise<RouterRuntimeStatus>;
    runSmartTask: (input: {
      prompt: string;
      systemInstruction?: string;
      taskOverride?: SmartTaskCategory;
      jsonSchema?: Record<string, unknown>;
    }) => Promise<{
      text: string;
      decision: SmartRouteDecision;
      inputTokens: number;
      outputTokens: number;
    }>;
    listFallbackLogs: () => Promise<FallbackEventRecord[]>;
    listUsageMetrics: () => Promise<UsageMetricRecord[]>;
  };
  localAi: {
    detectRuntimes: () => Promise<LocalRuntimeStatus[]>;
    getSystemResources: () => Promise<LocalSystemResources>;
    listCatalog: () => Promise<LocalModelCatalogItem[]>;
    installRuntimeHelper: (runtimeId: 'ollama' | 'llamacpp' | 'whisper' | 'piper' | 'sd') => Promise<{
      ok: boolean;
      message: string;
      runtime: LocalRuntimeStatus | null;
    }>;
    downloadModel: (catalogId: string) => Promise<LocalModelCatalogItem>;
    cancelDownload: (catalogId: string) => Promise<{ ok: boolean }>;
    deleteModel: (catalogId: string) => Promise<LocalModelCatalogItem[]>;
    setTaskOverride: (taskKey: PipelineTaskKey, modelKeyOrAuto: string | null) => Promise<AppSettings>;
  };
  prompts: {
    list: () => Promise<PromptTemplateRecord[]>;
    getVersions: (promptId: string) => Promise<PromptVersionRecord[]>;
    update: (promptId: string, content: string, note?: string) => Promise<PromptTemplateRecord>;
    createCustom: (input: { name: string; description: string; content: string }) => Promise<PromptTemplateRecord>;
    resetDefault: (promptId: string) => Promise<PromptTemplateRecord>;
    exportAll: () => Promise<string>;
    importAll: (jsonText: string) => Promise<PromptTemplateRecord[]>;
  };
  settings: {
    get: () => Promise<AppSettings>;
    update: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  };
  events: {
    onPipelineProgress: (cb: (ev: PipelineProgressEvent) => void) => () => void;
    onRenderProgress: (cb: (ev: RenderProgressEvent) => void) => () => void;
    onPublishingProgress: (cb: (ev: PublishingProgressEvent) => void) => () => void;
    onRouteDecision: (cb: (ev: SmartRouteDecision) => void) => () => void;
    onLocalDownloadProgress: (cb: (ev: LocalDownloadProgressEvent) => void) => () => void;
    onNotification: (cb: (item: NotificationItem) => void) => () => void;
    onLog: (cb: (log: LogEntryRecord) => void) => () => void;
  };
}

declare global {
  interface Window {
    autoDoc: AutoDocApi;
  }
}
