import { useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Cloud,
  Cpu,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  HardDrive,
  KeyRound,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import { PIPELINE_TASK_SPECS } from '@shared/defaults';
import type {
  LocalModelCatalogItem,
  PipelineTaskKey,
  ProviderExecutionMode,
  RoutingMode,
  SmartTaskCategory,
} from '@shared/types';
import { useStudioStore } from '../store/useStudioStore';
import { AlertBox, Badge, Button, Card, inputCls, statusTone } from '../components/ui';

type RegistryFilter = 'all' | 'local' | 'free' | 'coding' | 'reasoning' | 'vision' | 'research' | 'media';
type CatalogFilter = 'all' | 'text' | 'transcription' | 'tts' | 'image';

const LOCAL_PROVIDER_IDS = new Set(['ollama', 'llamacpp', 'whisper_local', 'piper_local', 'sd_local']);

const TASK_TEST_OPTIONS: Array<{ value: SmartTaskCategory | 'auto'; label: string }> = [
  { value: 'auto', label: 'Auto-Detect Task (Smart)' },
  { value: 'coding', label: 'Coding & Debugging' },
  { value: 'deep_reasoning', label: 'Deep Reasoning & Logic' },
  { value: 'research', label: 'Research & Fact Analysis' },
  { value: 'creative_writing', label: 'Creative Script & Copy' },
  { value: 'fast_summary', label: 'Fast Summarization' },
  { value: 'structured_json', label: 'Structured JSON' },
  { value: 'general_chat', label: 'General Chat' },
];

export function AIModelsPage() {
  const {
    providers,
    models,
    fallbackLogs,
    usageMetrics,
    routerStatus,
    lastRouteDecision,
    localRuntimes,
    localCatalog,
    localResources,
    localDownloadProgress,
    settings,
    refreshModelsAndUsage,
    refreshLocalAi,
    refreshSettings,
    setErrorBanner,
  } = useStudioStore();

  const [keyInputs, setKeyInputs] = useState<Record<string, string>>({});
  const [showKey, setShowKey] = useState<Record<string, boolean>>({});
  const [testingId, setTestingId] = useState<string | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [clearingCooldowns, setClearingCooldowns] = useState(false);
  const [checkingRuntimes, setCheckingRuntimes] = useState(false);
  const [installingRuntime, setInstallingRuntime] = useState<string | null>(null);
  const [confirmDownload, setConfirmDownload] = useState<LocalModelCatalogItem | null>(null);
  const [catalogFilter, setCatalogFilter] = useState<CatalogFilter>('all');
  const [updatingTask, setUpdatingTask] = useState<PipelineTaskKey | null>(null);
  const [testMessages, setTestMessages] = useState<Record<string, { ok: boolean; msg: string }>>({});
  const [filter, setFilter] = useState<RegistryFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Interactive Smart Router Test Bench state
  const [benchPrompt, setBenchPrompt] = useState('Write a clean TypeScript helper that retries async calls with exponential backoff.');
  const [benchTask, setBenchTask] = useState<SmartTaskCategory | 'auto'>('auto');
  const [benchRunning, setBenchRunning] = useState(false);
  const [benchResult, setBenchResult] = useState<{
    text: string;
    reason: string;
    modelDisplayName: string;
    providerName: string;
    taskLabel: string;
    tier: string;
    latencyMs?: number;
    fallbackUsed: boolean;
  } | null>(null);

  const aiProviders = useMemo(() => providers.filter((p) => p.type !== 'youtube'), [providers]);
  const cloudProviders = useMemo(
    () => aiProviders.filter((p) => !LOCAL_PROVIDER_IDS.has(p.id)),
    [aiProviders]
  );

  const filteredLocalCatalog = useMemo(() => {
    if (catalogFilter === 'all') return localCatalog;
    return localCatalog.filter((item) => item.capability === catalogFilter);
  }, [localCatalog, catalogFilter]);

  const cooldownMap = useMemo(() => {
    const map = new Map<string, { remainingSec: number; reason: string }>();
    for (const c of routerStatus?.cooldowns ?? []) {
      map.set(c.modelKey, { remainingSec: c.remainingSec, reason: c.reason });
    }
    return map;
  }, [routerStatus]);

  const pinCandidates = useMemo(
    () =>
      models.filter(
        (m) =>
          (m.capability === 'text' || m.capability === 'research') &&
          m.enabled &&
          (!settings?.smartRouter.freeOnlyStrict || m.tier === 'free')
      ),
    [models, settings?.smartRouter.freeOnlyStrict]
  );

  const filteredModels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return models.filter((m) => {
      if (filter === 'local' && !LOCAL_PROVIDER_IDS.has(m.providerId) && m.runtime !== 'local') return false;
      if (filter === 'free' && m.tier !== 'free') return false;
      if (filter === 'coding' && !m.strengths?.includes('coding')) return false;
      if (filter === 'reasoning' && !m.strengths?.includes('reasoning')) return false;
      if (filter === 'vision' && !m.supportsVision && !m.strengths?.includes('vision') && m.capability !== 'image') {
        return false;
      }
      if (filter === 'research' && m.capability !== 'research' && !m.strengths?.includes('research')) return false;
      if (filter === 'media' && !['image', 'tts', 'transcription', 'music'].includes(m.capability)) return false;
      if (q && !`${m.id} ${m.displayName} ${m.providerId} ${m.notes}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [models, filter, searchQuery]);

  const activeRoute = lastRouteDecision ?? routerStatus?.lastDecision ?? null;

  const handleSaveKey = async (providerId: string) => {
    const val = (keyInputs[providerId] ?? '').trim();
    if (!val) return;
    try {
      await window.autoDoc.models.saveApiKey(providerId, val);
      setKeyInputs((prev) => ({ ...prev, [providerId]: '' }));
      await refreshModelsAndUsage();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTest = async (providerId: string) => {
    setTestingId(providerId);
    try {
      const res = await window.autoDoc.models.testProvider(providerId);
      setTestMessages((prev) => ({ ...prev, [providerId]: { ok: res.ok, msg: res.message } }));
      await refreshModelsAndUsage();
    } catch (err) {
      setTestMessages((prev) => ({
        ...prev,
        [providerId]: { ok: false, msg: err instanceof Error ? err.message : String(err) },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const updateRouterSettings = async (
    patch: Partial<NonNullable<typeof settings>['smartRouter']>,
    aiPatch?: Partial<NonNullable<typeof settings>['aiProviders']>
  ) => {
    if (!settings) return;
    await window.autoDoc.settings.update({
      ...(aiPatch ? { aiProviders: { ...settings.aiProviders, ...aiPatch } } : {}),
      smartRouter: { ...settings.smartRouter, ...patch },
    });
    await refreshSettings();
    await refreshModelsAndUsage();
  };

  const updateLocalSettings = async (patch: Partial<NonNullable<typeof settings>['localAi']>) => {
    if (!settings) return;
    await window.autoDoc.settings.update({
      localAi: { ...settings.localAi, ...patch },
    });
    await refreshSettings();
    await refreshModelsAndUsage();
    await refreshLocalAi();
  };

  const handleTaskOverrideChange = async (taskKey: PipelineTaskKey, value: string) => {
    setUpdatingTask(taskKey);
    try {
      await window.autoDoc.localAi.setTaskOverride(taskKey, value || null);
      await refreshSettings();
      await refreshModelsAndUsage();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setUpdatingTask(null);
    }
  };

  const handleConfirmDownloadModel = async () => {
    if (!confirmDownload) return;
    const item = confirmDownload;
    setConfirmDownload(null);
    try {
      await window.autoDoc.localAi.downloadModel(item.id);
      await refreshLocalAi();
      await refreshModelsAndUsage();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleInstallRuntime = async (runtimeId: 'ollama' | 'llamacpp' | 'whisper' | 'piper' | 'sd') => {
    setInstallingRuntime(runtimeId);
    try {
      const res = await window.autoDoc.localAi.installRuntimeHelper(runtimeId);
      if (!res.ok) {
        setErrorBanner(res.message);
      }
      await refreshLocalAi();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingRuntime(null);
    }
  };

  const handleRunBench = async () => {
    if (!benchPrompt.trim()) return;
    setBenchRunning(true);
    try {
      const res = await window.autoDoc.models.runSmartTask({
        prompt: benchPrompt.trim(),
        ...(benchTask !== 'auto' ? { taskOverride: benchTask } : {}),
      });
      setBenchResult({
        text: res.text,
        reason: res.decision.reason,
        modelDisplayName: res.decision.modelDisplayName,
        providerName: res.decision.providerName,
        taskLabel: res.decision.taskLabel,
        tier: res.decision.tier,
        latencyMs: res.decision.latencyMs,
        fallbackUsed: res.decision.fallbackUsed,
      });
      await refreshModelsAndUsage();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setBenchRunning(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight studio-text-primary flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-cyan-400" />
            Smart Free AI Router &amp; Providers
          </h1>
          <p className="text-xs studio-text-secondary mt-0.5">
            Automatically classifies tasks, selects the best free model across Google Gemini, OpenRouter (:free), NVIDIA NIM, OpenAI &amp; Anthropic, and falls back seamlessly on 429 rate limits.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeRoute && (
            <Badge tone={activeRoute.fallbackUsed ? 'warning' : 'info'} >
              <Zap className="w-3 h-3" />
              {activeRoute.reason}
              {activeRoute.latencyMs ? ` · ${activeRoute.latencyMs}ms` : ''}
            </Badge>
          )}
          <Badge tone={settings?.smartRouter.freeOnlyStrict || !settings?.aiProviders.allowPaidFallback ? 'success' : 'warning'}>
            <ShieldCheck className="w-3.5 h-3.5" />
            {settings?.smartRouter.freeOnlyStrict
              ? 'Free Only Strictly Locked ($0)'
              : settings?.aiProviders.allowPaidFallback
                ? 'Paid Fallback Allowed'
                : 'Free-Tier-First Enforced'}
          </Badge>
        </div>
      </div>

      {/* Execution Mode (Local / Automatic / Cloud) & CPU Hardware Guard */}
      <Card className="p-4 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold studio-text-primary flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-cyan-400" />
              Hybrid Execution Mode &amp; PC Resource Protection
            </h2>
            <p className="text-xs studio-text-secondary">
              Switch seamlessly between 100% Offline Local AI, Hybrid Automatic Mode (recommended), or Cloud-Only APIs. Heavy local models run sequentially and auto-unload after each stage.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <Badge tone="neutral">
              <Cpu className="w-3 h-3" />
              {localResources
                ? `${localResources.logicalThreads} Threads · ${localResources.freeRamGb}/${localResources.totalRamGb} GB RAM Free`
                : 'Probing hardware...'}
            </Badge>
            {localResources?.activeHeavyModel && (
              <Badge tone="info">Active Lock: {localResources.activeHeavyModel}</Badge>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
          {(
            [
              {
                id: 'local' as ProviderExecutionMode,
                title: 'Local Mode (Offline)',
                desc: 'Strictly offline Ollama, llama.cpp, Whisper.cpp, Piper & SVG/SD. Zero API calls.',
                icon: WifiOff,
              },
              {
                id: 'automatic' as ProviderExecutionMode,
                title: 'Automatic Hybrid (Recommended)',
                desc: 'Prefers installed Local models for text/TTS/STT; uses free Cloud Nano Banana for fast batch images when configured.',
                icon: Sparkles,
              },
              {
                id: 'cloud' as ProviderExecutionMode,
                title: 'Cloud Mode (APIs Only)',
                desc: 'Routes strictly through configured cloud API keys with automatic free-tier fallback.',
                icon: Cloud,
              },
            ]
          ).map((modeOpt) => {
            const selected = (settings?.localAi?.executionMode ?? 'automatic') === modeOpt.id;
            const Icon = modeOpt.icon;
            return (
              <button
                key={modeOpt.id}
                type="button"
                onClick={() => void updateLocalSettings({ executionMode: modeOpt.id })}
                className={`text-left p-3 rounded-lg border transition-all cursor-pointer ${
                  selected
                    ? 'border-cyan-400 bg-cyan-500/10'
                    : 'studio-border studio-elevated hover:border-cyan-500/40'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold studio-text-primary flex items-center gap-1.5">
                    <Icon className="w-3.5 h-3.5 text-cyan-400" />
                    {modeOpt.title}
                  </span>
                  {selected && <Badge tone="info">Active</Badge>}
                </div>
                <p className="text-[11px] studio-text-secondary mt-1 leading-relaxed">{modeOpt.desc}</p>
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs pt-1">
          <div className="space-y-1">
            <label className="text-[11px] font-medium studio-text-muted">CPU Thread Limit (Prevent Freeze)</label>
            <select
              value={settings?.localAi?.cpuThreadLimit ?? 3}
              onChange={(e) => void updateLocalSettings({ cpuThreadLimit: Number(e.target.value) || 3 })}
              className={inputCls}
            >
              <option value={1}>1 Thread (Ultra-Low Heat)</option>
              <option value={2}>2 Threads (Quiet Background)</option>
              <option value={3}>3 Threads (Recommended for 4-Thread i5)</option>
              <option value={4}>4 Threads (Maximum Speed)</option>
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-[11px] font-medium studio-text-muted">Local Image Engine Strategy</label>
            <select
              value={settings?.localAi?.localImageFallbackMode ?? 'sd_cpu'}
              onChange={(e) =>
                void updateLocalSettings({
                  localImageFallbackMode: e.target.value as 'sd_cpu' | 'procedural_svg',
                })
              }
              className={inputCls}
            >
              <option value="sd_cpu">LCM Dreamshaper CPU Diffusion (SVG Fallback)</option>
              <option value="procedural_svg">Instant Procedural SVG/Sharp Renderer (&lt;0.2s)</option>
            </select>
          </div>
          <div className="space-y-2 pt-3">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings?.localAi?.sequentialHeavyTasks ?? true}
                onChange={(e) => void updateLocalSettings({ sequentialHeavyTasks: e.target.checked })}
              />
              <span className="studio-text-primary">Run heavy AI models strictly sequentially</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings?.localAi?.unloadAfterStage ?? true}
                onChange={(e) => void updateLocalSettings({ unloadAfterStage: e.target.checked })}
              />
              <span className="studio-text-secondary">Unload Ollama/llama.cpp RAM immediately after stage</span>
            </label>
          </div>
        </div>
      </Card>

      {/* Per-Task Model Assignment Grid */}
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold studio-text-primary">Per-Task Model Selection &amp; Auto-Rotation</h2>
            <p className="text-xs studio-text-secondary">
              Pin a preferred Local or Cloud model per production task (e.g. pick Whisper.cpp or Gemini Flash for Audio Transcription). If a pinned cloud model fails with 404/429, Auto-Fallback rotates until the task succeeds.
            </p>
          </div>
          <Button
            size="sm"
            variant="ghost"
            onClick={async () => {
              if (!settings) return;
              await updateRouterSettings({}, { taskModelOverrides: {} });
            }}
          >
            Reset All to Auto
          </Button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {PIPELINE_TASK_SPECS.map((task) => {
            const eligibleCapabilities =
              task.capability === 'research' ? new Set(['research', 'text']) : new Set([task.capability]);
            const taskModels = models.filter((m) => m.enabled && eligibleCapabilities.has(m.capability));
            const currentVal = settings?.aiProviders?.taskModelOverrides?.[task.key] ?? '';
            const lastRan =
              localResources?.lastExecutionByTask?.[task.key] ??
              routerStatus?.lastExecutionByTask?.[task.key];

            return (
              <div key={task.key} className="p-2.5 rounded-lg studio-elevated border studio-border space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-1">
                  <span className="font-semibold studio-text-primary">{task.label}</span>
                  <span className="text-[10px] uppercase studio-text-muted">{task.capability}</span>
                </div>
                <select
                  disabled={updatingTask === task.key}
                  value={currentVal}
                  onChange={(e) => void handleTaskOverrideChange(task.key, e.target.value)}
                  className={`${inputCls} py-1 text-xs`}
                >
                  <option value="">Auto (Smart Hybrid + Auto-Fallback)</option>
                  {taskModels.map((m) => (
                    <option
                      key={`${task.key}:${m.providerId}:${m.capability}:${m.id}`}
                      value={`${m.providerId}:${m.id}`}
                    >
                      [{LOCAL_PROVIDER_IDS.has(m.providerId) ? 'LOCAL' : m.tier.toUpperCase()}] {m.displayName} ({m.providerId})
                    </option>
                  ))}
                </select>
                <div className="text-[10px] studio-text-muted truncate">
                  {lastRan
                    ? `Last ran (${lastRan.runtime}): ${lastRan.modelId} · ${lastRan.latencyMs}ms`
                    : task.description}
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      {/* Local AI Runtimes & Confirm-Before-Download Model Manager */}
      <Card className="p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold studio-text-primary flex items-center gap-2">
              <Download className="w-4 h-4 text-cyan-400" />
              Local AI Runtimes &amp; CPU-Compatible Model Manager
            </h2>
            <p className="text-xs studio-text-secondary">
              No models are downloaded automatically. Review exact size, RAM requirement, and license before downloading into{' '}
              <span className="font-mono text-[11px]">{localResources?.storageDir || '%APPDATA%\\autodoc-studio\\local-ai'}</span>.
            </p>
          </div>
          <Button
            size="sm"
            variant="secondary"
            loading={checkingRuntimes}
            onClick={async () => {
              setCheckingRuntimes(true);
              try {
                await refreshLocalAi();
              } finally {
                setCheckingRuntimes(false);
              }
            }}
          >
            <RefreshCw className="w-3.5 h-3.5" /> Check Runtimes
          </Button>
        </div>

        {/* Detected Local Runtimes */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {localRuntimes.map((rt) => {
            const rtProgress = localDownloadProgress[`runtime:${rt.id}`];
            const activeDl =
              rtProgress && (rtProgress.status === 'starting' || rtProgress.status === 'downloading' || rtProgress.status === 'extracting');
            return (
              <div key={rt.id} className="p-3 rounded-lg studio-elevated border studio-border space-y-2 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold studio-text-primary">{rt.name}</div>
                    <div className="text-[10px] studio-text-muted mt-0.5">
                      {rt.binaryPath ? rt.binaryPath : rt.installUrl}
                    </div>
                  </div>
                  <Badge tone={rt.installed ? 'success' : 'warning'}>
                    {rt.running ? 'Ready' : rt.installed ? 'Installed' : 'Missing'}
                  </Badge>
                </div>
                <p className="text-[11px] studio-text-secondary leading-snug">{rt.notes}</p>
                {activeDl && (
                  <div className="space-y-1">
                    <div className="h-1.5 rounded bg-slate-800 overflow-hidden">
                      <div className="h-full bg-cyan-400 transition-all" style={{ width: `${rtProgress.percent}%` }} />
                    </div>
                    <div className="text-[10px] text-cyan-300">{rtProgress.message}</div>
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  {rt.version && <span className="text-[10px] studio-text-muted">Version: {rt.version}</span>}
                  {rt.id !== 'ffmpeg' && rt.canAutoInstallHelper && !rt.installed && (
                    <div className="flex items-center gap-1.5 ml-auto">
                      <a
                        href={rt.installUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[11px] studio-text-secondary hover:studio-text-primary inline-flex items-center gap-1 underline"
                      >
                        Guide <ExternalLink className="w-3 h-3" />
                      </a>
                      <Button
                        size="sm"
                        variant="primary"
                        loading={installingRuntime === rt.id}
                        onClick={() => void handleInstallRuntime(rt.id as 'ollama' | 'llamacpp' | 'whisper' | 'piper' | 'sd')}
                      >
                        Install (~{rt.recommendedSizeMb} MB)
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Curated Local Model Catalog */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t studio-border">
          <span className="text-xs font-semibold studio-text-primary">
            Verified CPU Models ({filteredLocalCatalog.length})
          </span>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['all', 'All'],
                ['text', 'Script & LLMs'],
                ['transcription', 'Transcription'],
                ['tts', 'TTS Voices'],
                ['image', 'Images'],
              ] as Array<[CatalogFilter, string]>
            ).map(([k, lbl]) => (
              <Button
                key={k}
                size="sm"
                variant={catalogFilter === k ? 'primary' : 'ghost'}
                onClick={() => setCatalogFilter(k)}
              >
                {lbl}
              </Button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {filteredLocalCatalog.map((item) => {
            const dl = localDownloadProgress[item.id];
            const isDownloading =
              dl && (dl.status === 'starting' || dl.status === 'downloading' || dl.status === 'extracting');
            const sizeLabel =
              item.downloadSizeMb === 0
                ? '0 MB (Built-in)'
                : item.downloadSizeMb >= 1000
                  ? `${(item.downloadSizeMb / 1000).toFixed(1)} GB`
                  : `${item.downloadSizeMb} MB`;

            return (
              <div key={item.id} className="p-3 rounded-lg studio-elevated border studio-border space-y-2 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-semibold studio-text-primary">{item.displayName}</div>
                    <div className="flex flex-wrap items-center gap-1.5 mt-1">
                      <Badge tone="neutral">{item.capability}</Badge>
                      <Badge tone={item.commercialSafe ? 'success' : 'warning'}>{item.license}</Badge>
                      <Badge tone="info">{sizeLabel}</Badge>
                      <Badge tone="neutral">{item.minRamGb} GB RAM</Badge>
                    </div>
                  </div>
                  <Badge tone={item.installed ? 'success' : 'neutral'}>
                    {item.installed ? 'Installed' : 'Not Downloaded'}
                  </Badge>
                </div>

                <p className="text-[11px] studio-text-secondary">
                  {item.notes} · <span className="studio-text-muted">{item.speedNote}</span>
                </p>

                {isDownloading && dl && (
                  <div className="space-y-1">
                    <div className="h-1.5 rounded bg-slate-800 overflow-hidden">
                      <div className="h-full bg-cyan-400 transition-all" style={{ width: `${dl.percent}%` }} />
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-cyan-300">
                      <span>{dl.message}</span>
                      <button
                        type="button"
                        onClick={() => void window.autoDoc.localAi.cancelDownload(item.id)}
                        className="text-rose-400 underline cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 pt-1">
                  <a
                    href={item.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[11px] studio-text-muted hover:studio-text-primary inline-flex items-center gap-1 underline"
                  >
                    Model Card <ExternalLink className="w-3 h-3" />
                  </a>
                  <div className="flex items-center gap-2">
                    {!item.builtin && item.installed && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={async () => {
                          await window.autoDoc.localAi.deleteModel(item.id);
                          await refreshLocalAi();
                          await refreshModelsAndUsage();
                        }}
                      >
                        <Trash2 className="w-3.5 h-3.5 text-rose-400" /> Remove
                      </Button>
                    )}
                    {!item.builtin && !item.installed && !isDownloading && (
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => setConfirmDownload(item)}
                      >
                        <Download className="w-3.5 h-3.5" /> Download ({sizeLabel})
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      {/* Confirm-Before-Download Modal */}
      {confirmDownload && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <Card className="max-w-md w-full p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-sm font-semibold studio-text-primary">Confirm Local Model Download</h3>
              <button
                type="button"
                onClick={() => setConfirmDownload(null)}
                className="studio-text-muted hover:studio-text-primary cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2 text-xs studio-text-secondary">
              <p className="font-medium studio-text-primary">{confirmDownload.displayName}</p>
              <div className="grid grid-cols-2 gap-2 p-2.5 rounded studio-elevated">
                <div>Download Size: <strong>{confirmDownload.downloadSizeMb} MB</strong></div>
                <div>Min RAM Needed: <strong>{confirmDownload.minRamGb} GB</strong></div>
                <div>License: <strong>{confirmDownload.license}</strong></div>
                <div>Commercial Use: <strong>{confirmDownload.commercialSafe ? 'Yes' : 'Non-Commercial'}</strong></div>
              </div>
              <p className="text-[11px] studio-text-muted">
                Destination: <span className="font-mono">{localResources?.storageDir || 'local-ai'}</span>
                {localResources ? ` (${localResources.freeDiskGb} GB disk free)` : ''}
              </p>
              <p className="text-[11px]">
                {confirmDownload.providerId === 'ollama'
                  ? 'Make sure the Ollama runtime above is installed & running before pulling.'
                  : 'Ensure the matching runtime helper above (whisper.cpp / Piper / llama.cpp / sd.cpp) is installed to execute this model.'}
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setConfirmDownload(null)}>
                Cancel
              </Button>
              <Button size="sm" variant="primary" onClick={() => void handleConfirmDownloadModel()}>
                <Download className="w-3.5 h-3.5" /> Start Download ({confirmDownload.downloadSizeMb} MB)
              </Button>
            </div>
          </Card>
        </div>
      )}

      {/* Smart Free AI Router Control Center */}
      <Card className="p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold studio-text-primary">Smart Routing Mode &amp; Free-Only Protection</h2>
            <p className="text-xs studio-text-secondary">
              Choose task-aware automatic routing across free tiers, strict $0-only lock, or pin a specific model manually.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              loading={discovering}
              onClick={async () => {
                setDiscovering(true);
                try {
                  await window.autoDoc.models.discoverFreeModels();
                  await refreshModelsAndUsage();
                } catch (err) {
                  setErrorBanner(err instanceof Error ? err.message : String(err));
                } finally {
                  setDiscovering(false);
                }
              }}
            >
              <RefreshCw className="w-3.5 h-3.5" /> Refresh Free Registry
            </Button>
            <Button
              size="sm"
              variant="ghost"
              loading={clearingCooldowns}
              onClick={async () => {
                setClearingCooldowns(true);
                try {
                  await window.autoDoc.models.clearCooldowns();
                  await refreshModelsAndUsage();
                } finally {
                  setClearingCooldowns(false);
                }
              }}
            >
              Reset Cooldowns ({routerStatus?.cooldowns.length ?? 0})
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="space-y-1">
            <label className="text-[11px] font-medium studio-text-muted">Routing Mode</label>
            <select
              value={settings?.smartRouter.mode ?? 'free_only_auto'}
              onChange={(e) => {
                const mode = e.target.value as RoutingMode;
                void updateRouterSettings(
                  { mode },
                  mode === 'free_only_auto' ? { allowPaidFallback: false } : undefined
                );
              }}
              className={inputCls}
            >
              <option value="free_only_auto">Free Only Auto (Task-Aware $0)</option>
              <option value="auto_smart">Auto Smart Select (Free First)</option>
              <option value="manual_pin">Pin Specific Model Manually</option>
            </select>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-medium studio-text-muted">Pinned Model (Manual Override)</label>
            <select
              disabled={settings?.smartRouter.mode !== 'manual_pin'}
              value={settings?.smartRouter.pinnedModelKey ?? ''}
              onChange={(e) => void updateRouterSettings({ pinnedModelKey: e.target.value || null })}
              className={inputCls}
            >
              <option value="">Select model to pin...</option>
              {pinCandidates.map((m) => (
                <option key={`${m.providerId}:${m.capability}:${m.id}`} value={`${m.providerId}:${m.id}`}>
                  [{m.providerId}] {m.displayName} ({m.tier})
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-2 pt-4">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(settings?.smartRouter.freeOnlyStrict)}
                onChange={(e) =>
                  void updateRouterSettings(
                    { freeOnlyStrict: e.target.checked },
                    e.target.checked ? { allowPaidFallback: false } : undefined
                  )
                }
              />
              <span className="font-medium studio-text-primary">Strict Free-Only Mode (Block All Paid Models)</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(settings?.smartRouter.fallbackWithoutSearchOnQuota)}
                onChange={(e) => void updateRouterSettings({ fallbackWithoutSearchOnQuota: e.target.checked })}
              />
              <span className="studio-text-secondary">Retry ungrounded if Gemini Search hits free-tier limit:0</span>
            </label>
          </div>
        </div>

        {(routerStatus?.cooldowns.length ?? 0) > 0 && (
          <AlertBox tone="warning" title="Active Rate-Limit Cooldowns (Auto-Bypassed)">
            <div className="flex flex-wrap gap-2 mt-1">
              {routerStatus!.cooldowns.map((c) => (
                <span key={c.modelKey} className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-[11px]">
                  {c.modelKey} ({c.reason} · {c.remainingSec}s left)
                </span>
              ))}
            </div>
          </AlertBox>
        )}
      </Card>

      {/* Multi-Provider Cloud Credentials & Health Cards (Optional) */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold studio-text-primary">Cloud Providers (Optional API Keys)</h2>
          <span className="text-xs studio-text-muted">API keys are optional — switch to Local Mode above for 100% offline use</span>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {cloudProviders.map((p) => {
          const testInfo = testMessages[p.id];
          const isOpenRouter = p.type === 'openrouter';
          const isNvidia = p.type === 'nvidia';
          const isGemini = p.type === 'gemini';
          const isCustom = p.type === 'openai_compatible';
          return (
            <Card key={p.id} className="p-4 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-sm font-semibold studio-text-primary">{p.name}</h2>
                    <Badge tone={statusTone(p.status)}>{p.status.replace('_', ' ')}</Badge>
                    {(isOpenRouter || isNvidia || isGemini) && <Badge tone="success">Free Tier</Badge>}
                  </div>
                  <p className="text-[11px] studio-text-muted mt-0.5">{p.quotaNote}</p>
                </div>
                <label className="flex items-center gap-1.5 text-xs cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={p.enabled}
                    onChange={async (e) => {
                      await window.autoDoc.models.updateProvider(p.id, { enabled: e.target.checked });
                      await refreshModelsAndUsage();
                    }}
                  />
                  <span>Enabled</span>
                </label>
              </div>

              {(isCustom || isOpenRouter || isNvidia) && (
                <div className="space-y-1">
                  <label className="text-[11px] studio-text-muted">Endpoint Base URL</label>
                  <input
                    value={p.baseUrl || ''}
                    onChange={async (e) => {
                      await window.autoDoc.models.updateProvider(p.id, { baseUrl: e.target.value });
                      await refreshModelsAndUsage();
                    }}
                    className={inputCls}
                  />
                </div>
              )}

              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <KeyRound className="w-3.5 h-3.5 studio-text-muted absolute left-3 top-2.5" />
                  <input
                    type={showKey[p.id] ? 'text' : 'password'}
                    value={keyInputs[p.id] ?? ''}
                    onChange={(e) => setKeyInputs((prev) => ({ ...prev, [p.id]: e.target.value }))}
                    placeholder={
                      p.hasApiKey
                        ? `Stored key: ${p.maskedKey}`
                        : isOpenRouter
                          ? 'sk-or-v1-... (openrouter.ai/keys)'
                          : isNvidia
                            ? 'nvapi-... (build.nvidia.com)'
                            : 'Paste API key (encrypted via Windows DPAPI)'
                    }
                    className={`${inputCls} pl-8 pr-9`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((prev) => ({ ...prev, [p.id]: !prev[p.id] }))}
                    className="absolute right-2.5 top-2.5 studio-text-muted hover:studio-text-primary cursor-pointer"
                    title={showKey[p.id] ? 'Hide API key' : 'Show API key'}
                  >
                    {showKey[p.id] ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
                <Button size="sm" variant="primary" onClick={() => void handleSaveKey(p.id)}>
                  Save Key
                </Button>
                {p.hasApiKey && (
                  <Button
                    size="sm"
                    variant="ghost"
                    title="Remove stored API key"
                    onClick={async () => {
                      await window.autoDoc.models.clearApiKey(p.id);
                      await refreshModelsAndUsage();
                    }}
                  >
                    <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                  </Button>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <div className="text-[11px] studio-text-secondary truncate">
                  {testInfo ? (
                    <span className={testInfo.ok ? 'text-emerald-400' : 'text-rose-400'}>{testInfo.msg}</span>
                  ) : p.lastError ? (
                    <span className="text-rose-400">{p.lastError}</span>
                  ) : p.lastTestedAt ? (
                    <span>Last tested {new Date(p.lastTestedAt).toLocaleString()}</span>
                  ) : (
                    <span>Not tested yet</span>
                  )}
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  loading={testingId === p.id}
                  onClick={() => void handleTest(p.id)}
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Test &amp; Sync Models
                </Button>
              </div>
            </Card>
          );
        })}
        </div>
      </div>

      {/* Cost Policy Guard (when Strict Free-Only is off) */}
      <Card className="p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-0.5">
          <h3 className="text-sm font-semibold studio-text-primary">Project Cost &amp; Fallback Policy</h3>
          <p className="text-xs studio-text-secondary">
            Free-tier availability is never guaranteed by external APIs. Paid fallback stays disabled unless explicitly enabled and Strict Free-Only Mode is unchecked.
          </p>
        </div>
        <label className="flex items-center gap-2 text-xs studio-elevated px-3 py-2 rounded-lg cursor-pointer">
          <input
            type="checkbox"
            disabled={Boolean(settings?.smartRouter.freeOnlyStrict)}
            checked={Boolean(settings?.aiProviders.allowPaidFallback) && !settings?.smartRouter.freeOnlyStrict}
            onChange={(e) => void updateRouterSettings({}, { allowPaidFallback: e.target.checked })}
          />
          <span>Allow Paid Model Fallback (up to ${settings?.aiProviders.maxCostPerProjectUsd ?? 0}/project)</span>
        </label>
      </Card>

      {/* Live Smart Router Test Bench */}
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold studio-text-primary flex items-center gap-2">
              <Activity className="w-4 h-4 text-cyan-400" />
              Smart Free AI Router Test Bench
            </h2>
            <p className="text-xs studio-text-secondary">
              Send any prompt to watch the router classify the task, pick the top available free model, and verify fallback resilience live.
            </p>
          </div>
          <select
            value={benchTask}
            onChange={(e) => setBenchTask(e.target.value as SmartTaskCategory | 'auto')}
            className={`${inputCls} w-56 text-xs`}
          >
            {TASK_TEST_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <textarea
            rows={2}
            value={benchPrompt}
            onChange={(e) => setBenchPrompt(e.target.value)}
            placeholder="Enter a coding, reasoning, summary, or creative prompt..."
            className={`${inputCls} flex-1 text-xs`}
          />
          <Button
            variant="primary"
            size="md"
            loading={benchRunning}
            onClick={() => void handleRunBench()}
            className="shrink-0"
          >
            <Send className="w-3.5 h-3.5" /> Route &amp; Run
          </Button>
        </div>

        {benchResult && (
          <div className="p-3 rounded-lg studio-elevated space-y-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="success">
                <CheckCircle2 className="w-3 h-3" /> {benchResult.reason}
              </Badge>
              <Badge tone={benchResult.tier === 'free' ? 'success' : 'warning'}>{benchResult.tier}</Badge>
              {benchResult.latencyMs !== undefined && <Badge tone="neutral">{benchResult.latencyMs}ms</Badge>}
              {benchResult.fallbackUsed && <Badge tone="warning">Recovered via Fallback</Badge>}
            </div>
            <pre className="whitespace-pre-wrap font-sans studio-text-primary max-h-60 overflow-y-auto">
              {benchResult.text}
            </pre>
          </div>
        )}
      </Card>

      {/* Models Registry Table */}
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold studio-text-primary flex items-center gap-2">
            <Cpu className="w-4 h-4 text-cyan-400" />
            Free &amp; Configured Model Registry ({filteredModels.length})
          </h2>
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['all', 'All'],
                ['local', 'Local ($0 Offline)'],
                ['free', 'Free ($0)'],
                ['coding', 'Coding'],
                ['reasoning', 'Reasoning'],
                ['vision', 'Vision'],
                ['research', 'Research'],
                ['media', 'Image / TTS'],
              ] as Array<[RegistryFilter, string]>
            ).map(([k, label]) => (
              <Button
                key={k}
                size="sm"
                variant={filter === k ? 'primary' : 'ghost'}
                onClick={() => setFilter(k)}
              >
                {label}
              </Button>
            ))}
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter models..."
              className={`${inputCls} w-44 py-1 px-2 text-xs`}
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="studio-text-muted border-b studio-border">
              <tr>
                <th className="py-2 pr-3">Model / Provider</th>
                <th className="py-2 pr-3">Capability</th>
                <th className="py-2 pr-3">Strengths</th>
                <th className="py-2 pr-3">Context / Speed</th>
                <th className="py-2 pr-3">Tier</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Priority</th>
                <th className="py-2">Enabled</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {filteredModels.map((m) => {
                const cool = cooldownMap.get(`${m.providerId}:${m.id}`);
                return (
                  <tr key={`${m.providerId}:${m.capability}:${m.id}`}>
                    <td className="py-2 pr-3 font-medium studio-text-primary">
                      {m.displayName}
                      <div className="text-[10px] studio-text-muted font-mono">
                        {m.providerId} · {m.id}
                      </div>
                    </td>
                    <td className="py-2 pr-3 uppercase text-[11px]">{m.capability}</td>
                    <td className="py-2 pr-3">
                      <div className="flex flex-wrap gap-1 max-w-[230px]">
                        {(m.strengths ?? []).slice(0, 4).map((st) => (
                          <span key={st} className="px-1.5 py-0.5 rounded bg-cyan-500/10 text-cyan-300 text-[10px]">
                            {st.replace('_', ' ')}
                          </span>
                        ))}
                        {m.supportsGoogleSearch && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 text-[10px]">
                            search
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2 pr-3 studio-text-secondary tabular-nums">
                      {Math.round(m.contextWindow / 1000)}k · {m.speedTier ?? 'balanced'}
                    </td>
                    <td className="py-2 pr-3">
                      <div className="flex items-center gap-1">
                        {LOCAL_PROVIDER_IDS.has(m.providerId) || m.runtime === 'local' ? (
                          <Badge tone="info">LOCAL</Badge>
                        ) : (
                          <Badge tone={m.tier === 'free' ? 'success' : 'warning'}>{m.tier}</Badge>
                        )}
                      </div>
                    </td>
                    <td className="py-2 pr-3">
                      {cool ? (
                        <Badge tone="warning">Cooldown {cool.remainingSec}s</Badge>
                      ) : (
                        <Badge tone="neutral">Ready</Badge>
                      )}
                    </td>
                    <td className="py-2 pr-3 w-20">
                      <input
                        type="number"
                        min={1}
                        max={30}
                        value={m.priority}
                        onChange={async (e) => {
                          await window.autoDoc.models.updateModel(m.id, m.capability, {
                            priority: Math.max(1, Number(e.target.value) || 1),
                          });
                          await refreshModelsAndUsage();
                        }}
                        className={`${inputCls} py-1 px-2 text-xs`}
                      />
                    </td>
                    <td className="py-2">
                      <input
                        type="checkbox"
                        checked={m.enabled}
                        onChange={async (e) => {
                          await window.autoDoc.models.updateModel(m.id, m.capability, { enabled: e.target.checked });
                          await refreshModelsAndUsage();
                        }}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Telemetry, Route Log & Fallback History */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card className="p-4 space-y-2.5">
          <h3 className="text-sm font-semibold studio-text-primary">Usage &amp; Latency Telemetry</h3>
          {usageMetrics.length === 0 ? (
            <p className="text-xs studio-text-muted py-4">No API usage recorded yet.</p>
          ) : (
            <div className="space-y-2 text-xs max-h-72 overflow-y-auto">
              {usageMetrics.slice(0, 14).map((u) => (
                <div key={u.id} className="p-2.5 rounded-lg studio-elevated flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium studio-text-primary truncate">{u.model}</div>
                    <div className="text-[11px] studio-text-muted">
                      {u.provider} · {u.capability} · Req {u.requests} · OK {u.successes} · Fail {u.failures}
                    </div>
                  </div>
                  <div className="text-right tabular-nums shrink-0">
                    <div className="font-semibold text-emerald-400">${u.estimatedCostUsd.toFixed(3)}</div>
                    <div className="text-[10px] studio-text-muted">
                      {u.avgLatencyMs ? `${u.avgLatencyMs}ms avg` : `${u.inputTokens + u.outputTokens} tok`}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="p-4 space-y-2.5">
          <h3 className="text-sm font-semibold studio-text-primary">Recent Smart Route Decisions</h3>
          {(routerStatus?.recentDecisions.length ?? 0) === 0 ? (
            <AlertBox tone="info" title="No Routes Logged Yet">
              Every task routed by AutoDoc Studio records the selected model, fit score, reason, and latency here.
            </AlertBox>
          ) : (
            <div className="space-y-2 text-xs max-h-72 overflow-y-auto">
              {routerStatus!.recentDecisions.slice(0, 12).map((d) => (
                <div key={d.id} className="p-2.5 rounded-lg studio-elevated space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium studio-text-primary truncate">{d.taskLabel}</span>
                    <Badge tone={d.fallbackUsed ? 'warning' : 'info'}>
                      {d.latencyMs ? `${d.latencyMs}ms` : `Score ${d.score}`}
                    </Badge>
                  </div>
                  <div className="text-[11px] studio-text-secondary">{d.reason}</div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="p-4 space-y-2.5">
          <h3 className="text-sm font-semibold studio-text-primary">Automatic Model Fallback Events</h3>
          {fallbackLogs.length === 0 ? (
            <AlertBox tone="info" title="No Fallback Events Yet">
              When a primary model hits rate limits, quota exhaustion, or outages, automatic rotations appear here.
            </AlertBox>
          ) : (
            <div className="space-y-2 text-xs max-h-72 overflow-y-auto">
              {fallbackLogs.map((f) => (
                <div key={f.id} className="p-2.5 rounded-lg studio-elevated space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-medium studio-text-primary">{f.task}</span>
                    <Badge tone={f.outcome === 'switched' ? 'warning' : 'danger'}>{f.outcome}</Badge>
                  </div>
                  <div className="studio-text-secondary break-words">
                    {f.originalProvider}:{f.originalModel} → {f.newModel || 'None'} ({f.failureReason})
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
