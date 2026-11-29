import type {
  CameraMovement,
  CaptionAnimation,
  EmotionMode,
  MotionGraphicType,
  PipelineStageKey,
  ProjectStatus,
  StageStatus,
  TimelineStatusLabel,
  TransitionType,
} from './pipeline';

export type AspectRatio = '16:9' | '9:16' | '1:1' | '4:3';
export type OutputQuality = 'Draft' | 'Standard' | 'High Quality';
export type CostPolicy = 'free-tier-first' | 'allow-paid';

export interface ProjectProductionConfig {
  topic: string;
  additionalContext: string;
  targetDurationMinutes: number;
  language: string;
  targetAudience: string;
  documentaryType: string;
  narrationVoice: string;
  voiceStyle: string;
  voicePace: number;
  visualStyle: string;
  styleLockPhrase: string;
  styleLockVerified: boolean;
  aspectRatio: AspectRatio;
  imageBatchSize: number;
  minimumImageTarget: number;
  automaticModelFallback: boolean;
  allowPaidFallback: boolean;
  maxCostPerProjectUsd: number;
  costPolicy: CostPolicy;
  outputQuality: OutputQuality;
  trendingMode: boolean;
  customScriptPromptId?: string;
  autoApproveCharacters: boolean;
  autoPrepareYoutube: boolean;
}

export interface ProjectRecord {
  id: string;
  name: string;
  slug: string;
  rootPath: string;
  topic: string;
  status: ProjectStatus;
  currentStage: PipelineStageKey;
  overallProgress: number;
  config: ProjectProductionConfig;
  activeModel: string | null;
  activeProvider: string | null;
  estimatedCostUsd: number;
  actualCostUsd: number;
  storageBytes: number;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

export interface StageStateRecord {
  id: string;
  projectId: string;
  stageIndex: number;
  stageKey: PipelineStageKey;
  stageName: string;
  status: StageStatus;
  progress: number;
  attempts: number;
  startedAt: string | null;
  completedAt: string | null;
  errorMessage: string | null;
  errorCategory: string | null;
  recommendedAction: string | null;
  outputSummary: string | null;
  activeModel: string | null;
}

export interface ResearchFact {
  id: string;
  claim: string;
  category: 'verified_fact' | 'surprising_angle' | 'context' | 'speculation' | 'unanswered_question';
  confidence: 'high' | 'medium' | 'low';
  sourceTitle: string;
  sourceUrl: string;
  timestamp?: string;
}

export interface ResearchSource {
  title: string;
  url: string;
  publisher?: string;
  publishedDate?: string;
  reliability: 'primary' | 'reputable_secondary' | 'general';
}

export interface TrendInsight {
  topic: string;
  reason: string;
  angle: string;
  evergreenScore: number;
  sourceNote: string;
  observedAt: string;
}

export interface ResearchReport {
  topicOverview: string;
  chosenAngle: string;
  audienceHook: string;
  keyVerifiedFacts: ResearchFact[];
  narrativeOpportunities: string[];
  potentialNarrativeStructure: string[];
  sources: ResearchSource[];
  factCheckWarnings: string[];
  researchConfidence: number;
  trendingInsights?: TrendInsight[];
  generatedAt: string;
  modelUsed: string;
}

export interface ScriptSection {
  id: string;
  title: string;
  purpose: string;
  narrationText: string;
  emotion: EmotionMode;
  estimatedSeconds: number;
  narrationInstructions: string;
  sourceRefs: string[];
}

export interface ScriptDocument {
  title: string;
  hook: string;
  fullNarration: string;
  sections: ScriptSection[];
  callToAction: string;
  estimatedDurationSeconds: number;
  sourceReferences: string[];
  factCheckNotes: string[];
  narrationInstructions: string;
  wordCount: number;
  qualityReview?: {
    passed: boolean;
    issues: string[];
    suggestions: string[];
    factualAlignmentScore: number;
    reviewedAt: string;
  };
  generatedAt: string;
  modelUsed: string;
}

export interface VoiceoverSegment {
  id: string;
  sectionId: string;
  title: string;
  text: string;
  filePath: string;
  durationSeconds: number;
  sampleRate: number;
  channels: number;
  peakDb: number;
  clippingDetected: boolean;
  voiceUsed: string;
  stylePrompt: string;
  modelUsed: string;
  verified: boolean;
}

export interface VoiceoverManifest {
  mergedFilePath: string;
  totalDurationSeconds: number;
  voiceSelected: string;
  voiceUsed: string;
  styleInstructions: string;
  pace: number;
  format: 'wav' | 'mp3';
  segments: VoiceoverSegment[];
  qualityCheck: {
    passed: boolean;
    peakDb: number;
    meanDb: number;
    clippingDetected: boolean;
    silenceGaps: number;
    warnings: string[];
  };
  generatedAt: string;
}

export interface WordTimestamp {
  word: string;
  startSec: number;
  endSec: number;
  confidence?: number;
}

export interface SentenceTimestamp {
  id: string;
  text: string;
  startSec: number;
  endSec: number;
  pauseAfterSec: number;
  emphasisWords: string[];
  emotion?: EmotionMode;
}

export interface TranscriptData {
  fullText: string;
  language: string;
  audioDurationSec: number;
  wordLevelSupported: boolean;
  words: WordTimestamp[];
  sentences: SentenceTimestamp[];
  pauses: Array<{ startSec: number; endSec: number; durationSec: number }>;
  pronunciationWarnings: string[];
  scriptVerificationDiff: {
    matchRatio: number;
    notes: string[];
  };
  modelUsed: string;
  generatedAt: string;
}

export interface CharacterReference {
  id: string;
  tag: string; // #Name
  mention: string; // @Name
  camelName: string;
  role: string;
  description: string;
  clothing: string;
  colors: string[];
  proportions: string;
  prompt: string;
  imagePath: string | null;
  status: 'pending' | 'generating' | 'completed' | 'failed';
  verified: boolean;
  approved: boolean;
  modelUsed?: string;
  errorMessage?: string;
}

export interface StoryboardScene {
  sceneId: string; // #M-SS
  index: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  narration: string;
  visualDescription: string;
  shotType: string;
  characters: string[]; // @Name tags
  environment: string;
  composition: string;
  emotion: EmotionMode;
  negationConcept: boolean;
  redCrossTarget?: string;
  prompt: string;
  batchNumber: number;
  imagePath: string | null;
  imageStatus: 'pending' | 'generating' | 'completed' | 'failed' | 'verified';
  retries: number;
  width?: number;
  height?: number;
  fileSizeBytes?: number;
  perceptualHash?: string;
  qcLabel: TimelineStatusLabel;
  qcNotes?: string;
  cameraMovement: CameraMovement;
  transition: TransitionType;
  motionGraphic: MotionGraphicType;
  motionGraphicText?: string;
  onScreenText?: string;
  durationHintSec?: number;
  soundEffect?: string;
  modelUsed?: string;
  errorMessage?: string;
}

export interface ImageBatchRecord {
  id: string;
  projectId: string;
  batchNumber: number;
  sceneIds: string[];
  status: 'pending' | 'running' | 'completed' | 'partial' | 'failed';
  totalCount: number;
  successCount: number;
  failedCount: number;
  retryCount: number;
  provider: string;
  model: string;
  durationMs: number;
  errorDetails: string | null;
  updatedAt: string;
}

export interface SpecialClipItem {
  id: string;
  kind: 'like_animation' | 'subscribe_animation' | 'outro';
  name: string;
  placementSec: number;
  durationSec: number;
  filePath: string;
  status: 'pending' | 'completed' | 'failed';
}

export interface TimelineClip {
  id: string;
  trackId: string;
  type: 'image' | 'video' | 'voiceover' | 'music' | 'sfx' | 'caption' | 'special_clip';
  sceneId?: string;
  label: string;
  filePath?: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  trimStartSec: number;
  trimEndSec: number;
  volume: number;
  fadeInSec: number;
  fadeOutSec: number;
  cameraMovement?: CameraMovement;
  transition?: TransitionType;
  motionGraphic?: MotionGraphicType;
  motionGraphicText?: string;
  emotion?: EmotionMode;
  redCross?: boolean;
  captionText?: string;
  highlightWords?: string[];
  statusLabel?: TimelineStatusLabel;
}

export interface TimelineTrack {
  id: string;
  name: string;
  type: 'video' | 'overlay' | 'voiceover' | 'music' | 'sfx' | 'caption';
  muted: boolean;
  locked: boolean;
  volume: number;
  clips: TimelineClip[];
}

export interface CaptionSettings {
  font: string;
  fontSize: number;
  position: 'bottom' | 'lower-third' | 'top';
  color: string;
  outlineColor: string;
  shadowColor: string;
  highlightColor: string;
  animation: CaptionAnimation;
  maxWordsPerCaption: number;
  enabled: boolean;
}

export interface TimelineProject {
  version: number;
  projectId: string;
  fps: number;
  width: number;
  height: number;
  totalDurationSec: number;
  captionSettings: CaptionSettings;
  tracks: TimelineTrack[];
  srtPath?: string;
  assPath?: string;
  updatedAt: string;
}

export interface QualityCheckItem {
  code: string;
  label: string;
  status: 'pass' | 'warning' | 'fail';
  details: string;
  autoFixed?: boolean;
  sceneId?: string;
}

export interface QualityReport {
  overallPassed: boolean;
  score: number;
  checks: QualityCheckItem[];
  flaggedScenes: string[];
  checkedAt: string;
}

export interface RenderResult {
  preset: OutputQuality;
  outputPath: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  fileSizeBytes: number;
  videoCodec: string;
  audioCodec: string;
  hasAudio: boolean;
  verified: boolean;
  renderedAt: string;
  renderDurationMs: number;
  verificationNotes: string[];
}

export interface ThumbnailOption {
  id: string;
  concept: string;
  titleOverlay: string;
  prompt: string;
  rawImagePath: string;
  finalImagePath: string;
  width: number;
  height: number;
  contrastScore: number;
  selected: boolean;
  modelUsed?: string;
}

export interface YouTubeChapter {
  timestamp: string;
  startSec: number;
  title: string;
}

export interface YouTubeMetadata {
  title: string;
  alternativeTitles: string[];
  description: string;
  tags: string[];
  hashtags: string[];
  chapters: YouTubeChapter[];
  categoryId: string;
  categoryName: string;
  madeForKids: boolean;
  language: string;
  seoNotes: string[];
  visibility: 'private' | 'unlisted' | 'public';
  playlistId?: string;
  scheduledPublishAt?: string;
  generatedAt: string;
}

export interface YouTubeUploadRecord {
  status: 'not_started' | 'prepared' | 'awaiting_approval' | 'uploading' | 'uploaded' | 'verified' | 'failed';
  approvedForPublic: boolean;
  approvedAt: string | null;
  videoId: string | null;
  videoUrl: string | null;
  privacyStatus: 'private' | 'unlisted' | 'public';
  thumbnailUploaded: boolean;
  processingStatus: string | null;
  uploadedAt: string | null;
  verifiedAt: string | null;
  errorMessage: string | null;
}

export type AssetKind =
  | 'image'
  | 'character_reference'
  | 'voiceover'
  | 'transcript'
  | 'music'
  | 'sfx'
  | 'clip'
  | 'thumbnail'
  | 'scene_prompt'
  | 'export';

export interface AssetRecord {
  id: string;
  projectId: string;
  kind: AssetKind;
  name: string;
  sceneId: string | null;
  filePath: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  prompt: string | null;
  provider: string | null;
  model: string | null;
  verified: boolean;
  metadataJson: Record<string, unknown>;
  createdAt: string;
}

export type ModelCapability = 'text' | 'research' | 'image' | 'tts' | 'transcription' | 'music' | 'video';

export type SmartTaskCategory =
  | 'coding'
  | 'deep_reasoning'
  | 'multimodal_vision'
  | 'long_context'
  | 'structured_json'
  | 'research'
  | 'creative_writing'
  | 'fast_summary'
  | 'general_chat'
  | 'image_generation'
  | 'tts'
  | 'transcription'
  | 'music';

export type ModelStrengthTag =
  | 'coding'
  | 'reasoning'
  | 'vision'
  | 'long_context'
  | 'creative_writing'
  | 'fast_chat'
  | 'summarization'
  | 'tool_calling'
  | 'json'
  | 'research';

export type RoutingMode = 'free_only_auto' | 'auto_smart' | 'manual_pin';

export type ProviderExecutionMode = 'local' | 'cloud' | 'automatic';

export type PipelineTaskKey =
  | 'research'
  | 'research_verify'
  | 'script'
  | 'script_review'
  | 'tts'
  | 'transcription'
  | 'characters'
  | 'storyboard'
  | 'image'
  | 'thumbnail_concept'
  | 'metadata';

export interface LocalRuntimeStatus {
  id: 'ollama' | 'llamacpp' | 'whisper' | 'piper' | 'sd' | 'ffmpeg';
  name: string;
  installed: boolean;
  running: boolean;
  binaryPath: string | null;
  version: string | null;
  endpointUrl: string | null;
  canAutoInstallHelper: boolean;
  recommendedSizeMb: number;
  notes: string;
  installUrl: string;
}

export interface LocalModelCatalogItem {
  id: string;
  modelKey: string;
  providerId: string;
  modelId: string;
  displayName: string;
  capability: ModelCapability;
  downloadSizeMb: number;
  minRamGb: number;
  recommendedThreads: number;
  license: string;
  commercialSafe: boolean;
  speedNote: string;
  hardwareFit: 'ideal' | 'good' | 'heavy_sequential' | 'builtin';
  sourceUrl: string;
  downloadUrl: string;
  companionUrl?: string;
  localFileName: string;
  companionFileName?: string;
  ollamaTag?: string;
  installed: boolean;
  installedSizeBytes: number;
  localPath: string | null;
  builtin?: boolean;
  notes: string;
}

export interface LocalDownloadProgressEvent {
  catalogId: string;
  displayName: string;
  status: 'starting' | 'downloading' | 'extracting' | 'verifying' | 'completed' | 'cancelled' | 'error';
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  message: string;
}

export interface LocalSystemResources {
  cpuModel: string;
  physicalCoresEst: number;
  logicalThreads: number;
  totalRamGb: number;
  freeRamGb: number;
  storageDir: string;
  freeDiskGb: number;
  activeHeavyModel: string | null;
  lastExecutionByTask: Partial<
    Record<
      PipelineTaskKey,
      {
        providerId: string;
        modelId: string;
        runtime: 'local' | 'cloud';
        latencyMs: number;
        timestamp: string;
      }
    >
  >;
}

export type ProviderType =
  | 'gemini'
  | 'openrouter'
  | 'nvidia'
  | 'openai'
  | 'anthropic'
  | 'openai_compatible'
  | 'ollama'
  | 'llamacpp'
  | 'whisper_local'
  | 'piper_local'
  | 'sd_local';

export interface ModelDefinition {
  id: string;
  providerId: string;
  displayName: string;
  capability: ModelCapability;
  tier: 'free' | 'paid';
  estimatedCostPerCallUsd: number;
  contextWindow: number;
  supportsStructuredOutput: boolean;
  supportsGoogleSearch: boolean;
  supportsReferenceImages: number;
  strengths?: ModelStrengthTag[];
  speedTier?: 'fast' | 'balanced' | 'thorough';
  supportsVision?: boolean;
  supportsToolCalling?: boolean;
  runtime?: 'cloud' | 'local';
  license?: string;
  downloadSizeMb?: number;
  minRamGb?: number;
  sourceUrl?: string;
  installed?: boolean;
  localPath?: string;
  notes: string;
  enabled: boolean;
  priority: number;
}

export interface ProviderConfig {
  id: string;
  name: string;
  type: ProviderType;
  enabled: boolean;
  baseUrl?: string;
  hasApiKey: boolean;
  maskedKey?: string;
  status: 'unknown' | 'connected' | 'error' | 'rate_limited' | 'quota_exhausted';
  lastTestedAt?: string;
  lastError?: string;
  quotaNote?: string;
}

export interface FallbackEventRecord {
  id: string;
  projectId: string | null;
  task: string;
  originalProvider: string;
  originalModel: string;
  failureReason: string;
  newProvider: string | null;
  newModel: string | null;
  outcome: 'switched' | 'exhausted' | 'blocked_paid_policy';
  timestamp: string;
}

export interface UsageMetricRecord {
  id: string;
  projectId: string | null;
  provider: string;
  model: string;
  capability: ModelCapability;
  requests: number;
  successes: number;
  failures: number;
  estimatedCostUsd: number;
  actualCostUsd: number | null;
  inputTokens: number;
  outputTokens: number;
  totalLatencyMs?: number;
  avgLatencyMs?: number;
  updatedAt: string;
}

export interface SmartRouteDecision {
  id: string;
  taskCategory: SmartTaskCategory;
  taskLabel: string;
  reason: string;
  providerId: string;
  providerName: string;
  modelId: string;
  modelDisplayName: string;
  tier: 'free' | 'paid';
  score: number;
  modeUsed: RoutingMode;
  latencyMs?: number;
  fallbackUsed: boolean;
  timestamp: string;
}

export interface RouterCooldownEntry {
  modelKey: string;
  providerId: string;
  modelId: string;
  reason: string;
  remainingSec: number;
}

export interface RouterRuntimeStatus {
  mode: RoutingMode;
  executionMode?: ProviderExecutionMode;
  freeOnlyStrict: boolean;
  pinnedModelKey: string | null;
  lastDecision: SmartRouteDecision | null;
  recentDecisions: SmartRouteDecision[];
  cooldowns: RouterCooldownEntry[];
  lastExecutionByTask?: LocalSystemResources['lastExecutionByTask'];
  totalRequests: number;
  totalFallbacks: number;
  totalSuccesses: number;
}

export interface PromptTemplateRecord {
  id: string;
  category:
    | 'research'
    | 'script'
    | 'character_reference'
    | 'scene_image'
    | 'video_editing'
    | 'thumbnail'
    | 'metadata'
    | 'custom';
  name: string;
  description: string;
  content: string;
  defaultContent: string;
  isLockedVerbatim: boolean;
  version: number;
  updatedAt: string;
}

export interface PromptVersionRecord {
  id: string;
  promptId: string;
  version: number;
  content: string;
  note: string;
  createdAt: string;
}

export interface LogEntryRecord {
  id: string;
  projectId: string | null;
  stageKey: PipelineStageKey | null;
  level: 'info' | 'warn' | 'error' | 'success';
  category: string;
  message: string;
  details?: string;
  createdAt: string;
}

export interface AppSettings {
  general: {
    projectsBaseDir: string;
    autosaveIntervalSec: number;
    confirmDestructiveActions: boolean;
    defaultLanguage: string;
  };
  aiProviders: {
    primaryTextModel: string;
    fallbackTextModels: string[];
    primaryResearchModel: string;
    fallbackResearchModels: string[];
    primaryImageModel: string;
    fallbackImageModels: string[];
    primaryTtsModel: string;
    fallbackTtsModels: string[];
    primaryTranscribeModel: string;
    fallbackTranscribeModels: string[];
    primaryMusicModel: string;
    taskModelOverrides: Partial<Record<PipelineTaskKey, string>>;
    allowPaidFallback: boolean;
    maxCostPerProjectUsd: number;
    requestsPerMinuteLimit: number;
  };
  smartRouter: {
    mode: RoutingMode;
    freeOnlyStrict: boolean;
    pinnedModelKey: string | null;
    cooldownSeconds: number;
    preferOpenRouterFreeRouter: boolean;
    fallbackWithoutSearchOnQuota: boolean;
  };
  localAi: {
    executionMode: ProviderExecutionMode;
    storageDir: string;
    ollamaBaseUrl: string;
    llamaServerBaseUrl: string;
    cpuThreadLimit: number;
    unloadAfterStage: boolean;
    sequentialHeavyTasks: boolean;
    localImageFallbackMode: 'sd_cpu' | 'procedural_svg';
  };
  voice: {
    defaultVoice: string;
    defaultStylePrompt: string;
    defaultPace: number;
    format: 'wav' | 'mp3';
  };
  imageGeneration: {
    batchSize: number;
    minimumTarget: number;
    maxRetriesPerAsset: number;
    aspectRatio: AspectRatio;
    imageSize: '1K' | '2K';
    styleLockPhrase: string;
    styleLockUserVerified: boolean;
  };
  videoEditing: {
    fps: number;
    minSceneSec: number;
    maxSceneSec: number;
    enableMotionGraphics: boolean;
    enableCharacterMotion: boolean;
    enableSpecialClips: boolean;
  };
  captions: CaptionSettings;
  audio: {
    voiceoverVolume: number;
    musicVolume: number;
    sfxVolume: number;
    duckingAmountDb: number;
    enableAiMusic: boolean;
  };
  export: {
    defaultPreset: OutputQuality;
    outputDir: string;
    ffmpegPath: string;
    ffprobePath: string;
  };
  publishing: {
    defaultProvider: PublishingProviderId;
    uplikaEnabled: boolean;
    uplikaWorkspaceId: string;
    defaultYouTubeAccountId: string;
    defaultPrivacy: 'private' | 'unlisted' | 'public';
    requireConfirmBeforePublic: boolean;
    markAiGeneratedDefault: boolean;
    dailyScheduleEnabled: boolean;
    dailyScheduleTime: string;
    dailyScheduleTimezone: string;
    autoQueueCompletedProjects: boolean;
    lastScheduledDate: string | null;
  };
  automation: {
    autoContinueBatches: boolean;
    autoApproveCharacters: boolean;
    autoPrepareYoutube: boolean;
    maxConcurrentJobs: number;
  };
  notifications: {
    onStageComplete: boolean;
    onFailure: boolean;
    onApprovalNeeded: boolean;
  };
  appearance: {
    theme: 'dark' | 'light';
    compactDensity: boolean;
  };
}

export type PublishingProviderId = 'uplika';

export interface DailyScheduleLogEntry {
  dateKey: string;
  projectId: string;
  jobId: string;
  statusCode: number | null;
  outcome: 'scheduled' | 'published' | 'skipped_duplicate' | 'error';
  message: string;
  triggeredAt: string;
}

export interface DailySchedulerStatus {
  enabled: boolean;
  cronExpression: string;
  targetTime: string;
  timeZone: string;
  nextRunIso: string;
  nextSlotDate: string;
  lastDispatchedDate: string | null;
  queuedJobIds: string[];
  recentRuns: DailyScheduleLogEntry[];
}

export type PublishingJobStatus =
  | 'draft'
  | 'ready'
  | 'awaiting_confirmation'
  | 'uploading'
  | 'processing'
  | 'publishing'
  | 'scheduled'
  | 'published'
  | 'failed'
  | 'cancelled';

export interface UplikaWorkspaceInfo {
  id: string;
  name: string;
  slug: string;
}

export interface UplikaConnectedAccount {
  id: string;
  platform: string;
  handle: string | null;
  displayName: string | null;
  status: 'active' | 'expired' | 'revoked' | 'disconnected' | string;
  health: 'ok' | 'expiring' | 'expired' | 'revoked' | string;
  expiresInDays?: number | null;
  publishMissing?: string[];
  avatarUrl?: string | null;
}

export interface UplikaConnectionSummary {
  enabled: boolean;
  hasApiKey: boolean;
  maskedKey: string;
  status: 'disabled' | 'not_configured' | 'connected' | 'auth_error' | 'error' | 'workspace_required';
  workspaceId: string;
  availableWorkspaces: UplikaWorkspaceInfo[];
  youtubeAccounts: UplikaConnectedAccount[];
  allAccountsCount: number;
  lastCheckedAt: string | null;
  lastError: string | null;
  connectDashboardUrl: string;
  quotaNote?: string | null;
}

export interface PublishingJobRecord {
  id: string;
  projectId: string;
  providerId: PublishingProviderId;
  filePath: string;
  thumbnailPath: string | null;
  title: string;
  description: string;
  tags: string[];
  categoryId: string;
  destinationAccountId: string | null;
  destinationChannelName: string | null;
  privacyStatus: 'private' | 'unlisted' | 'public';
  scheduledAt: string | null;
  scheduleMode: 'none' | 'youtube_publish_at' | 'uplika_scheduled_at';
  containsSyntheticMedia: boolean;
  defaultLanguage: string;
  madeForKids: boolean;
  status: PublishingJobStatus;
  stageLabel: string;
  uploadProgress: number | null;
  processingProgress: number | null;
  videoMediaId: string | null;
  videoMediaExpiresAt: string | null;
  thumbnailMediaId: string | null;
  uplikaPostId: string | null;
  idempotencyKey: string | null;
  youtubeVideoId: string | null;
  youtubeUrl: string | null;
  warnings: string[];
  errorCode: string | null;
  errorMessage: string | null;
  retryCount: number;
  retryable: boolean;
  publicApproved: boolean;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
}

export interface DashboardSummary {
  totalProjects: number;
  completedVideos: number;
  activeProductions: number;
  queuedTasks: number;
  failedTasks: number;
  totalStorageBytes: number;
  recentProjects: ProjectRecord[];
  recentActivity: LogEntryRecord[];
}

export interface NotificationItem {
  id: string;
  title: string;
  message: string;
  level: 'info' | 'success' | 'warning' | 'error';
  projectId?: string;
  read: boolean;
  createdAt: string;
}
