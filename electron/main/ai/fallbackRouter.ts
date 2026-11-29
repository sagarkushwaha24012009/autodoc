import crypto from 'node:crypto';
import type {
  AppSettings,
  ModelDefinition,
  ProviderConfig,
  RouterCooldownEntry,
  RouterRuntimeStatus,
  SmartRouteDecision,
} from '@shared/types';
import type { StudioRepository } from '../db/repositories';
import type { CredentialStore } from '../security/credentials';
import { GeminiProvider } from './geminiProvider';
import { OpenAICompatibleProvider } from './openaiCompatibleProvider';
import { AnthropicProvider } from './anthropicProvider';
import { discoverOpenAICompatibleModels } from './modelRegistry';
import {
  buildRouteDecision,
  classifyAiTask,
  isLocalProviderId,
  scoreModelForTask,
  type ScoredCandidate,
} from './smartRouter';
import {
  classifyAiError,
  type AiExecutionContext,
  type ImageGenRequest,
  type ImageGenResponse,
  type MusicGenRequest,
  type MusicGenResponse,
  type TextGenRequest,
  type TextGenResponse,
  type TranscribeRequest,
  type TranscribeResponse,
  type TtsGenRequest,
  type TtsGenResponse,
} from './types';
import { OllamaProvider } from '../localAi/ollamaProvider';
import { LlamaCppProvider } from '../localAi/llamaCppProvider';
import { WhisperLocalProvider } from '../localAi/whisperLocalProvider';
import { PiperLocalProvider } from '../localAi/piperLocalProvider';
import { LocalImageProvider } from '../localAi/localImageProvider';
import { getLocalAiStorageDir, detectAllLocalRuntimes } from '../localAi/runtimeDetector';
import { localResourceManager } from '../localAi/resourceManager';

interface CooldownRecord {
  until: number;
  providerId: string;
  modelId: string;
  reason: string;
}

export class FallbackRouter {
  private readonly repo: StudioRepository;
  private readonly creds: CredentialStore;
  private readonly gemini = new GeminiProvider();
  private readonly openaiCompatible = new OpenAICompatibleProvider();
  private readonly anthropic = new AnthropicProvider();
  private readonly ollama = new OllamaProvider();
  private readonly llamacpp = new LlamaCppProvider();
  private readonly whisperLocal = new WhisperLocalProvider();
  private readonly piperLocal = new PiperLocalProvider();
  private readonly localImage = new LocalImageProvider();

  private readonly cooldownUntil = new Map<string, CooldownRecord>();
  private readonly recentDecisions: SmartRouteDecision[] = [];
  private lastDecision: SmartRouteDecision | null = null;
  private onRouteDecision?: (decision: SmartRouteDecision) => void;
  private lastRequestAt = 0;

  private cachedOllamaTags = new Set<string>();
  private cachedPythonWhisperReady = false;
  private cachedPythonPiperReady = false;
  private lastLocalProbeAt = 0;

  constructor(repo: StudioRepository, creds: CredentialStore) {
    this.repo = repo;
    this.creds = creds;
  }

  public setRouteDecisionCallback(cb: (decision: SmartRouteDecision) => void): void {
    this.onRouteDecision = cb;
  }

  public getGeminiProvider(): GeminiProvider {
    return this.gemini;
  }

  public getOpenAIProvider(): OpenAICompatibleProvider {
    return this.openaiCompatible;
  }

  public getAnthropicProvider(): AnthropicProvider {
    return this.anthropic;
  }

  public getOllamaProvider(): OllamaProvider {
    return this.ollama;
  }

  public clearCooldowns(providerId?: string): RouterRuntimeStatus {
    if (!providerId) {
      this.cooldownUntil.clear();
    } else {
      for (const [k, rec] of this.cooldownUntil.entries()) {
        if (rec.providerId === providerId) this.cooldownUntil.delete(k);
      }
      this.repo.updateProvider(providerId, { status: 'unknown', lastError: undefined });
    }
    return this.getRouterStatus();
  }

  public getRouterStatus(): RouterRuntimeStatus {
    const settings = this.repo.getSettings();
    const now = Date.now();
    const cooldowns: RouterCooldownEntry[] = [];
    for (const [modelKey, rec] of this.cooldownUntil.entries()) {
      if (rec.until <= now) {
        this.cooldownUntil.delete(modelKey);
        continue;
      }
      cooldowns.push({
        modelKey,
        providerId: rec.providerId,
        modelId: rec.modelId,
        reason: rec.reason,
        remainingSec: Math.ceil((rec.until - now) / 1000),
      });
    }

    const metrics = this.repo.listUsageMetrics();
    const fallbacks = this.repo.listFallbackEvents(200);
    const persistedDecisions =
      this.recentDecisions.length > 0 ? this.recentDecisions : this.repo.listRoutingDecisions(25);
    const resources = localResourceManager.getSystemResources(getLocalAiStorageDir(settings));

    return {
      mode: settings.smartRouter.mode,
      executionMode: settings.localAi?.executionMode ?? 'automatic',
      freeOnlyStrict: settings.smartRouter.freeOnlyStrict,
      pinnedModelKey: settings.smartRouter.pinnedModelKey ?? null,
      lastDecision: this.lastDecision ?? persistedDecisions[0] ?? null,
      recentDecisions: persistedDecisions.slice(0, 20),
      cooldowns,
      lastExecutionByTask: resources.lastExecutionByTask,
      totalRequests: metrics.reduce((a, m) => a + m.requests, 0),
      totalFallbacks: fallbacks.filter((f) => f.outcome === 'switched').length,
      totalSuccesses: metrics.reduce((a, m) => a + m.successes, 0),
    };
  }

  private async refreshLocalProbe(settings: AppSettings, force = false): Promise<void> {
    const mode = settings.localAi?.executionMode ?? 'automatic';
    if (mode === 'cloud') return;
    if (!force && Date.now() - this.lastLocalProbeAt < 5000) return;

    this.lastLocalProbeAt = Date.now();
    try {
      const tags = await this.ollama.listInstalledTags(settings.localAi?.ollamaBaseUrl);
      this.cachedOllamaTags = new Set(tags.map((t) => t.toLowerCase()));
    } catch {
      this.cachedOllamaTags = new Set();
    }

    try {
      const runtimes = await detectAllLocalRuntimes(settings);
      const whisper = runtimes.find((r) => r.id === 'whisper');
      const piper = runtimes.find((r) => r.id === 'piper');
      this.cachedPythonWhisperReady = Boolean(whisper?.version?.includes('faster-whisper'));
      this.cachedPythonPiperReady = Boolean(piper?.version?.includes('piper-tts'));
    } catch {
      // Keep previous detection flags on transient error.
    }
  }

  public setLocalAvailabilityForTests(opts: {
    ollamaTags?: string[];
    pythonWhisperReady?: boolean;
    pythonPiperReady?: boolean;
  }): void {
    this.cachedOllamaTags = new Set((opts.ollamaTags ?? []).map((t) => t.toLowerCase()));
    this.cachedPythonWhisperReady = Boolean(opts.pythonWhisperReady);
    this.cachedPythonPiperReady = Boolean(opts.pythonPiperReady);
    this.lastLocalProbeAt = Date.now();
  }

  private isLocalModelReadySync(model: ModelDefinition, settings: AppSettings): boolean {
    const storageDir = getLocalAiStorageDir(settings);
    switch (model.providerId) {
      case 'ollama': {
        if (this.cachedOllamaTags.size === 0) return false;
        const lower = model.id.toLowerCase();
        for (const tag of this.cachedOllamaTags) {
          if (tag === lower || tag.startsWith(`${lower}-`)) return true;
        }
        return false;
      }
      case 'llamacpp':
        return Boolean(
          this.llamacpp.findServerBinary(storageDir) && this.llamacpp.findModelGgufPath(storageDir, model.id)
        );
      case 'whisper_local': {
        if (this.whisperLocal.findWhisperBinary(storageDir) && this.whisperLocal.findModelFile(storageDir, model.id)) {
          return true;
        }
        return this.cachedPythonWhisperReady;
      }
      case 'piper_local':
        return Boolean(
          (this.piperLocal.findPiperBinary(storageDir) || this.cachedPythonPiperReady) &&
            this.piperLocal.findOnnxModel(storageDir, model.id)
        );
      case 'sd_local':
        if (model.id === 'procedural-cartoon-renderer') return true;
        return Boolean(this.localImage.findSdBinary(storageDir) && this.localImage.findSdModel(storageDir));
      default:
        return false;
    }
  }

  public async testProvider(providerId: string): Promise<{
    ok: boolean;
    message: string;
    availableModels: string[];
  }> {
    const prov = this.repo.listProviders().find((p) => p.id === providerId);
    if (!prov) throw new Error(`Provider not found: ${providerId}`);

    this.clearCooldowns(providerId);
    const settings = this.repo.getSettings();

    if (prov.type === 'ollama' || providerId === 'ollama') {
      const res = await this.ollama.testConnection(settings.localAi?.ollamaBaseUrl || prov.baseUrl);
      if (res.ok && res.availableModels.length > 0) {
        const discovered: ModelDefinition[] = [];
        for (const tag of res.availableModels) {
          for (const cap of ['text', 'research'] as const) {
            discovered.push({
              id: tag,
              providerId: 'ollama',
              displayName: `${tag} (${cap === 'research' ? 'Local Research' : 'Ollama Local'})`,
              capability: cap,
              tier: 'free',
              estimatedCostPerCallUsd: 0,
              contextWindow: 16384,
              supportsStructuredOutput: true,
              supportsGoogleSearch: false,
              supportsReferenceImages: 0,
              strengths: ['reasoning', 'summarization', 'json', 'creative_writing'],
              speedTier: 'balanced',
              runtime: 'local',
              notes: 'Detected installed locally inside Ollama.',
              enabled: true,
              priority: 19,
            });
          }
        }
        this.repo.upsertDiscoveredModels(discovered);
      }
      this.repo.updateProvider(providerId, {
        status: res.ok ? 'connected' : 'error',
        lastTestedAt: new Date().toISOString(),
        lastError: res.ok ? undefined : res.message,
      });
      await this.refreshLocalProbe(settings, true);
      return res;
    }

    if (isLocalProviderId(providerId)) {
      const statuses = await detectAllLocalRuntimes(settings);
      const storageDir = getLocalAiStorageDir(settings);
      const readyModels = this.repo
        .listModels()
        .filter((m) => m.providerId === providerId && this.isLocalModelReadySync(m, settings))
        .map((m) => m.id);
      const mapRuntime: Record<string, string> = {
        llamacpp: 'llamacpp',
        whisper_local: 'whisper',
        piper_local: 'piper',
        sd_local: 'sd',
      };
      const rt = statuses.find((s) => s.id === mapRuntime[providerId]);
      const ok =
        providerId === 'sd_local'
          ? readyModels.length > 0
          : Boolean(rt?.installed && readyModels.length > 0);
      const message = ok
        ? `${prov.name}: ${readyModels.length} local model(s) ready in ${storageDir}.`
        : rt?.installed
          ? `${rt.name} runtime found, but no downloaded weights yet. Download a model in Local AI Manager.`
          : `${rt?.name ?? prov.name} binary/model not installed yet. Open AI Models -> Local AI Manager.`;

      this.repo.updateProvider(providerId, {
        status: ok ? 'connected' : 'unknown',
        lastTestedAt: new Date().toISOString(),
        lastError: ok ? undefined : message,
      });
      return { ok, message, availableModels: readyModels };
    }

    const key = this.creds.getSecret(`provider:${providerId}:apiKey`) ?? '';

    if (providerId === 'gemini' || prov.type === 'gemini') {
      const res = await this.gemini.testConnection(key);
      this.repo.updateProvider(providerId, {
        status: res.ok ? 'connected' : 'error',
        lastTestedAt: new Date().toISOString(),
        lastError: res.ok ? undefined : res.message,
      });
      return res;
    }

    if (prov.type === 'anthropic') {
      const res = await this.anthropic.testConnection(prov.baseUrl || 'https://api.anthropic.com/v1', key);
      this.repo.updateProvider(providerId, {
        status: res.ok ? 'connected' : 'error',
        lastTestedAt: new Date().toISOString(),
        lastError: res.ok ? undefined : res.message,
      });
      return res;
    }

    const res = await discoverOpenAICompatibleModels(
      prov.id,
      prov.type,
      prov.baseUrl || 'https://api.openai.com/v1',
      key
    );
    if (res.ok && res.discoveredModels.length > 0) {
      this.repo.upsertDiscoveredModels(res.discoveredModels);
    }

    this.repo.updateProvider(providerId, {
      status: res.ok ? 'connected' : 'error',
      lastTestedAt: new Date().toISOString(),
      lastError: res.ok ? undefined : res.message,
    });
    return { ok: res.ok, message: res.message, availableModels: res.availableModels };
  }

  public async discoverFreeModels(providerId?: string): Promise<{
    discoveredCount: number;
    models: ModelDefinition[];
  }> {
    const targets = this.repo
      .listProviders()
      .filter((p) => (providerId ? p.id === providerId : p.enabled));
    let discoveredCount = 0;

    for (const p of targets) {
      if (p.type === 'ollama' || p.id === 'ollama') {
        const preCount = this.repo.listModels().length;
        await this.testProvider(p.id);
        discoveredCount += Math.max(0, this.repo.listModels().length - preCount);
        continue;
      }
      if (isLocalProviderId(p.id) || p.type === 'gemini' || p.type === 'anthropic') continue;
      const key = this.creds.getSecret(`provider:${p.id}:apiKey`) ?? '';
      if (!key && p.type !== 'openrouter') continue;
      const res = await discoverOpenAICompatibleModels(p.id, p.type, p.baseUrl || '', key);
      if (res.discoveredModels.length > 0) {
        this.repo.upsertDiscoveredModels(res.discoveredModels);
        discoveredCount += res.discoveredModels.length;
      }
    }

    return {
      discoveredCount,
      models: this.repo.listModels(),
    };
  }

  private async paceRateLimit(): Promise<void> {
    const settings = this.repo.getSettings();
    const rpm = Math.max(1, settings.aiProviders.requestsPerMinuteLimit || 15);
    const minIntervalMs = Math.floor(60_000 / rpm);
    const now = Date.now();
    const elapsed = now - this.lastRequestAt;
    if (elapsed < minIntervalMs) {
      await new Promise((r) => setTimeout(r, minIntervalMs - elapsed));
    }
    this.lastRequestAt = Date.now();
  }

  public resolveCandidateModels(
    ctx: AiExecutionContext,
    req?: Partial<TextGenRequest>
  ): {
    candidates: ModelDefinition[];
    blockedPaidModels: string[];
    coolingDownModels: Array<{ modelKey: string; remainingSec: number }>;
    scored: ScoredCandidate[];
  } {
    const settings = this.repo.getSettings();
    const executionMode = settings.localAi?.executionMode ?? 'automatic';
    const providers = this.repo.listProviders();
    const providerMap = new Map<string, ProviderConfig>(providers.map((p) => [p.id, p]));
    const enabledProviderIds = new Set(providers.filter((p) => p.enabled).map((p) => p.id));

    const taskOverrideKey = ctx.taskKey
      ? settings.aiProviders.taskModelOverrides?.[ctx.taskKey] ?? null
      : null;

    const eligibleCapabilities =
      ctx.capability === 'research' ? new Set(['research', 'text']) : new Set([ctx.capability]);
    const allModels = this.repo.listModels().filter((m) => eligibleCapabilities.has(m.capability));

    let orderedIds: string[] = [];
    if (ctx.preferredModel) orderedIds.push(ctx.preferredModel);
    if (ctx.capability === 'text') {
      orderedIds.push(settings.aiProviders.primaryTextModel, ...settings.aiProviders.fallbackTextModels);
    } else if (ctx.capability === 'research') {
      orderedIds.push(settings.aiProviders.primaryResearchModel, ...settings.aiProviders.fallbackResearchModels);
    } else if (ctx.capability === 'image') {
      orderedIds.push(settings.aiProviders.primaryImageModel, ...settings.aiProviders.fallbackImageModels);
    } else if (ctx.capability === 'tts') {
      orderedIds.push(settings.aiProviders.primaryTtsModel, ...settings.aiProviders.fallbackTtsModels);
    } else if (ctx.capability === 'transcription') {
      orderedIds.push(settings.aiProviders.primaryTranscribeModel, ...settings.aiProviders.fallbackTranscribeModels);
    } else if (ctx.capability === 'music') {
      orderedIds.push(settings.aiProviders.primaryMusicModel);
    }

    const strictFreeOnly = settings.smartRouter.freeOnlyStrict || !ctx.allowPaidFallback;
    const dedup = new Map<string, ModelDefinition>();
    const blockedPaidModels: string[] = [];
    const coolingDownModels: Array<{ modelKey: string; remainingSec: number }> = [];
    const now = Date.now();

    for (const m of allModels) {
      if (!m.enabled || !enabledProviderIds.has(m.providerId)) continue;

      const isLocal = isLocalProviderId(m.providerId);
      if (executionMode === 'local' && !isLocal) continue;
      if (executionMode === 'cloud' && isLocal) continue;

      const modelKey = `${m.providerId}:${m.id}`;
      const isExplicitlyPinned =
        (taskOverrideKey && taskOverrideKey === modelKey) ||
        (settings.smartRouter.mode === 'manual_pin' && settings.smartRouter.pinnedModelKey === modelKey);

      if (isLocal) {
        if (!isExplicitlyPinned && !this.isLocalModelReadySync(m, settings)) {
          continue;
        }
      } else {
        if (!this.creds.hasSecret(`provider:${m.providerId}:apiKey`)) continue;
      }

      if (m.tier === 'paid') {
        if (strictFreeOnly || ctx.currentProjectCostUsd + m.estimatedCostPerCallUsd > ctx.maxCostPerProjectUsd) {
          if (!blockedPaidModels.includes(m.id)) blockedPaidModels.push(m.id);
          continue;
        }
      }

      const cool = this.cooldownUntil.get(modelKey);
      if (cool && now < cool.until) {
        coolingDownModels.push({ modelKey, remainingSec: Math.ceil((cool.until - now) / 1000) });
        continue;
      }
      if (cool && now >= cool.until) {
        this.cooldownUntil.delete(modelKey);
      }

      const existing = dedup.get(modelKey);
      if (!existing || (existing.capability !== ctx.capability && m.capability === ctx.capability)) {
        dedup.set(modelKey, m);
      }
    }

    const usageMap = new Map<string, { successRate: number; avgLatencyMs: number }>();
    for (const u of this.repo.listUsageMetrics()) {
      const k = `${u.provider}:${u.model}`;
      if (u.requests > 0) {
        usageMap.set(k, {
          successRate: u.successes / u.requests,
          avgLatencyMs: u.avgLatencyMs ?? 0,
        });
      }
    }

    const classification = classifyAiTask(ctx, req);
    const scored: ScoredCandidate[] = [];

    for (const m of dedup.values()) {
      const prov = providerMap.get(m.providerId)!;
      const stats = usageMap.get(`${m.providerId}:${m.id}`);
      const sc = scoreModelForTask({
        model: m,
        provider: prov,
        classification,
        settings,
        orderedPreferredIds: orderedIds,
        mode: settings.smartRouter.mode,
        executionMode,
        taskOverrideKey,
        successRate: stats?.successRate,
        avgLatencyMs: stats?.avgLatencyMs,
      });
      const decision = buildRouteDecision({
        model: m,
        provider: prov,
        classification,
        score: sc,
        modeUsed: settings.smartRouter.mode,
        fallbackUsed: false,
      });
      scored.push({ model: m, provider: prov, score: sc, reason: decision.reason });
    }

    scored.sort((a, b) => b.score - a.score);

    const isManualOnly =
      !ctx.automaticFallback &&
      (Boolean(taskOverrideKey) || settings.smartRouter.mode === 'manual_pin');
    const candidates = isManualOnly
      ? scored.slice(0, 1).map((s) => s.model)
      : scored.map((s) => s.model);

    return { candidates, blockedPaidModels, coolingDownModels, scored };
  }

  private recordDecision(decision: SmartRouteDecision): void {
    this.lastDecision = decision;
    this.recentDecisions.unshift(decision);
    if (this.recentDecisions.length > 30) this.recentDecisions.length = 30;
    try {
      this.repo.recordRoutingDecision(decision);
    } catch {
      // keep telemetry non-fatal
    }
    this.onRouteDecision?.(decision);
  }

  private async executeWithFallback<TResult>(
    ctx: AiExecutionContext,
    reqMeta: Partial<TextGenRequest> | undefined,
    invoker: (model: ModelDefinition, apiKey: string, baseUrl?: string) => Promise<TResult>,
    extractUsage?: (res: TResult) => { inputTokens?: number; outputTokens?: number }
  ): Promise<{ result: TResult; decision: SmartRouteDecision }> {
    const settings = this.repo.getSettings();
    await this.refreshLocalProbe(settings);
    const executionMode = settings.localAi?.executionMode ?? 'automatic';

    const { candidates, blockedPaidModels, coolingDownModels, scored } = this.resolveCandidateModels(ctx, reqMeta);
    const providers = this.repo.listProviders();
    const classification = classifyAiTask(ctx, reqMeta);

    if (candidates.length === 0) {
      if (coolingDownModels.length > 0) {
        const minSec = Math.min(...coolingDownModels.map((c) => c.remainingSec));
        throw new Error(
          `All compatible ${ctx.capability} models are in cooldown (${coolingDownModels.length} model(s), next reset in ${minSec}s). Click "Reset Cooldowns" in AI Models or install a local fallback.`
        );
      }
      if (blockedPaidModels.length > 0) {
        throw new Error(
          `No free compatible ${ctx.capability} model available (paid models [${blockedPaidModels.join(', ')}] blocked by Free-Only protection).`
        );
      }
      if (executionMode === 'local') {
        throw new Error(
          `Local AI Mode is active for "${ctx.taskName}", but no local ${ctx.capability} runtime/model is installed yet. Open AI Models -> Local AI Manager to download one, or switch Execution Mode to Automatic.`
        );
      }
      throw new Error(
        `No enabled ${ctx.capability} provider/model is available. Install a Local AI model or add an API key in AI Models.`
      );
    }

    let lastError: Error | null = null;
    let firstModelTried: ModelDefinition | null = null;
    const scoreMap = new Map<string, number>(scored.map((s) => [`${s.model.providerId}:${s.model.id}`, s.score]));

    for (let i = 0; i < candidates.length; i++) {
      const model = candidates[i];
      if (!firstModelTried) firstModelTried = model;
      const provider = providers.find((p) => p.id === model.providerId)!;
      const isLocal = isLocalProviderId(model.providerId);
      const apiKey = isLocal ? '' : (this.creds.getSecret(`provider:${model.providerId}:apiKey`) ?? '');

      if (ctx.projectId) {
        this.repo.updateProject(ctx.projectId, {
          activeModel: model.id,
          activeProvider: model.providerId,
        });
      }

      const startMs = Date.now();
      try {
        if (!isLocal) {
          await this.paceRateLimit();
        }
        const result = await invoker(model, apiKey, provider.baseUrl);
        const latencyMs = Date.now() - startMs;
        const usage = extractUsage?.(result);

        this.repo.recordUsageMetric({
          projectId: ctx.projectId,
          provider: model.providerId,
          model: model.id,
          capability: ctx.capability,
          success: true,
          estimatedCostUsd: model.tier === 'free' ? 0 : model.estimatedCostPerCallUsd,
          inputTokens: usage?.inputTokens,
          outputTokens: usage?.outputTokens,
          latencyMs,
        });

        this.repo.updateProvider(model.providerId, {
          status: 'connected',
          lastError: undefined,
        });

        localResourceManager.recordTaskExecution(ctx.taskKey, {
          providerId: model.providerId,
          modelId: model.id,
          runtime: isLocal ? 'local' : 'cloud',
          latencyMs,
        });

        const decision = buildRouteDecision({
          model,
          provider,
          classification,
          score: scoreMap.get(`${model.providerId}:${model.id}`) ?? 100,
          modeUsed: settings.smartRouter.mode,
          fallbackUsed: i > 0,
          latencyMs,
        });
        this.recordDecision(decision);

        if (i > 0 && firstModelTried) {
          this.repo.recordFallbackEvent({
            projectId: ctx.projectId,
            task: ctx.taskName,
            originalProvider: firstModelTried.providerId,
            originalModel: firstModelTried.id,
            failureReason: lastError?.message || 'Previous model failed',
            newProvider: model.providerId,
            newModel: model.id,
            outcome: 'switched',
          });
          this.repo.addLog({
            projectId: ctx.projectId,
            level: 'warn',
            category: 'fallback',
            message: `${decision.reason} (after ${firstModelTried.id} failed)`,
          });
        } else {
          const tierLabel = isLocal ? 'Tier 2 Local' : 'Tier 1 Cloud-Free';
          this.repo.addLog({
            projectId: ctx.projectId,
            level: 'info',
            category: 'router',
            message: `[${ctx.taskName}] Fulfilled by ${tierLabel}: ${model.providerId}/${model.id} (${latencyMs}ms)`,
          });
        }

        return { result, decision };
      } catch (err) {
        const latencyMs = Date.now() - startMs;
        const classified = classifyAiError(err);
        lastError = new Error(classified.message);

        this.repo.recordUsageMetric({
          projectId: ctx.projectId,
          provider: model.providerId,
          model: model.id,
          capability: ctx.capability,
          success: false,
          estimatedCostUsd: 0,
          latencyMs,
        });

        const cooldownMs = Math.max(15, settings.smartRouter.cooldownSeconds || 90) * 1000;
        if (
          classified.category === 'Quota exhaustion' ||
          classified.category === 'Rate limit' ||
          classified.category === 'Unsupported feature'
        ) {
          const ttlMs =
            classified.category === 'Unsupported feature'
              ? Math.max(cooldownMs, 300_000)
              : classified.category === 'Quota exhaustion'
                ? Math.max(cooldownMs, 120_000)
                : 45_000;
          this.cooldownUntil.set(`${model.providerId}:${model.id}`, {
            until: Date.now() + ttlMs,
            providerId: model.providerId,
            modelId: model.id,
            reason: classified.category,
          });
          this.repo.updateProvider(model.providerId, {
            status:
              classified.category === 'Quota exhaustion'
                ? 'quota_exhausted'
                : classified.category === 'Rate limit'
                  ? 'rate_limited'
                  : 'error',
            lastError: classified.message,
          });
        } else {
          this.repo.updateProvider(model.providerId, {
            status: 'error',
            lastError: classified.message,
          });
        }

        if (!classified.shouldFallback || !ctx.automaticFallback) {
          this.repo.recordFallbackEvent({
            projectId: ctx.projectId,
            task: ctx.taskName,
            originalProvider: model.providerId,
            originalModel: model.id,
            failureReason: classified.message,
            newProvider: null,
            newModel: null,
            outcome: 'exhausted',
          });
          throw lastError;
        }

        this.repo.addLog({
          projectId: ctx.projectId,
          level: 'warn',
          category: 'fallback',
          message: `Model ${model.id} (${model.providerId}) failed (${classified.category}): ${classified.message}. Trying next compatible model...`,
        });
      }
    }

    if (firstModelTried) {
      const outcome = blockedPaidModels.length > 0 ? 'blocked_paid_policy' : 'exhausted';
      this.repo.recordFallbackEvent({
        projectId: ctx.projectId,
        task: ctx.taskName,
        originalProvider: firstModelTried.providerId,
        originalModel: firstModelTried.id,
        failureReason: lastError?.message ?? 'All compatible models failed',
        newProvider: null,
        newModel: null,
        outcome,
      });
    }

    const suffix =
      blockedPaidModels.length > 0
        ? ` Paid fallback models (${blockedPaidModels.join(', ')}) were not used because Free-Only protection is enabled.`
        : '';

    throw new Error(`${lastError?.message ?? 'All compatible models failed.'}${suffix}`);
  }

  public async runTextWithMeta(
    ctx: AiExecutionContext,
    req: TextGenRequest
  ): Promise<TextGenResponse & { decision: SmartRouteDecision }> {
    const canCache =
      !req.hasImages &&
      (!req.images || req.images.length === 0) &&
      typeof this.repo.getCachedAiResponse === 'function';
    const cacheKey = canCache
      ? crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              taskKey: ctx.taskKey ?? ctx.taskName,
              systemInstruction: req.systemInstruction ?? '',
              prompt: req.prompt,
              jsonSchema: req.jsonSchema ?? null,
              useGoogleSearch: Boolean(req.useGoogleSearch),
              useUrlContext: Boolean(req.useUrlContext),
            })
          )
          .digest('hex')
      : '';

    if (canCache && cacheKey) {
      const cached = this.repo.getCachedAiResponse(cacheKey);
      if (cached) {
        try {
          const parsed = JSON.parse(cached.payloadJson) as TextGenResponse;
          if (parsed && typeof parsed.text === 'string' && parsed.text.trim().length > 0) {
            const classification = classifyAiTask(ctx, req);
            const decision: SmartRouteDecision = {
              id: crypto.randomUUID(),
              taskCategory: classification.category,
              taskLabel: classification.label,
              reason: `Cache hit for ${ctx.taskName} (saved quota; originally generated by ${cached.provider}/${cached.model})`,
              providerId: cached.provider as SmartRouteDecision['providerId'],
              providerName: `${cached.provider} (Cached)`,
              modelId: cached.model,
              modelDisplayName: cached.model,
              tier: 'free',
              score: 999,
              modeUsed: this.repo.getSettings().smartRouter.mode,
              latencyMs: 0,
              fallbackUsed: false,
              timestamp: new Date().toISOString(),
            };
            this.recordDecision(decision);
            this.repo.addLog({
              projectId: ctx.projectId,
              level: 'info',
              category: 'router',
              message: `[${ctx.taskName}] Served from intermediate AI cache (${cached.provider}/${cached.model}) — zero quota consumed.`,
            });
            return { ...parsed, decision };
          }
        } catch {
          // Ignore malformed cache payload and recompute
        }
      }
    }

    const settings = this.repo.getSettings();
    const storageDir = getLocalAiStorageDir(settings);
    const { result, decision } = await this.executeWithFallback(
      ctx,
      req,
      async (model, apiKey, baseUrl) => {
        if (model.providerId === 'ollama') {
          return this.ollama.generateText(model.id, req, {
            baseUrl: settings.localAi?.ollamaBaseUrl || baseUrl,
            numThread: settings.localAi?.cpuThreadLimit,
            unloadAfterStage: settings.localAi?.unloadAfterStage,
            sequential: settings.localAi?.sequentialHeavyTasks,
          });
        }
        if (model.providerId === 'llamacpp') {
          return this.llamacpp.generateText(model.id, req, {
            baseUrl: settings.localAi?.llamaServerBaseUrl || baseUrl,
            storageDir,
            numThread: settings.localAi?.cpuThreadLimit,
            unloadAfterStage: settings.localAi?.unloadAfterStage,
            sequential: settings.localAi?.sequentialHeavyTasks,
          });
        }
        if (model.providerId === 'anthropic') {
          return this.anthropic.generateText(baseUrl || 'https://api.anthropic.com/v1', apiKey, model.id, req);
        }
        if (model.providerId === 'gemini') {
          try {
            return await this.gemini.generateText(apiKey, model.id, req);
          } catch (err) {
            const classified = classifyAiError(err);
            if (
              req.useGoogleSearch &&
              settings.smartRouter.fallbackWithoutSearchOnQuota &&
              (classified.category === 'Quota exhaustion' ||
                classified.category === 'Rate limit' ||
                classified.category === 'Unsupported feature')
            ) {
              this.repo.addLog({
                projectId: ctx.projectId,
                level: 'warn',
                category: 'fallback',
                message: `Google Search grounding quota restricted on ${model.id}; retrying standard ungrounded research cleanly...`,
              });
              return await this.gemini.generateText(apiKey, model.id, {
                ...req,
                useGoogleSearch: false,
                useUrlContext: false,
              });
            }
            throw err;
          }
        }
        return this.openaiCompatible.generateText(
          baseUrl || 'https://openrouter.ai/api/v1',
          apiKey,
          model.id,
          req,
          model.providerId
        );
      },
      (res) => ({ inputTokens: res.inputTokens, outputTokens: res.outputTokens })
    );

    if (canCache && cacheKey && typeof this.repo.setCachedAiResponse === 'function' && result.text.trim()) {
      this.repo.setCachedAiResponse({
        cacheKey,
        provider: decision.providerId,
        model: decision.modelId,
        capability: ctx.capability,
        payloadJson: JSON.stringify(result),
      });
    }

    return { ...result, decision };
  }

  public async runText(ctx: AiExecutionContext, req: TextGenRequest): Promise<TextGenResponse> {
    const out = await this.runTextWithMeta(ctx, req);
    return out;
  }

  public async runImage(ctx: AiExecutionContext, req: ImageGenRequest): Promise<ImageGenResponse> {
    const settings = this.repo.getSettings();
    const storageDir = getLocalAiStorageDir(settings);
    const { result } = await this.executeWithFallback(ctx, undefined, async (model, apiKey) => {
      if (model.providerId === 'sd_local') {
        return this.localImage.generateImage(model.id, req, {
          storageDir,
          ffmpegPath: settings.export?.ffmpegPath,
          numThread: settings.localAi?.cpuThreadLimit,
          sequential: settings.localAi?.sequentialHeavyTasks,
          localImageFallbackMode: settings.localAi?.localImageFallbackMode,
        });
      }
      return this.gemini.generateImage(apiKey, model.id, req);
    });
    return result;
  }

  public async runSpeech(ctx: AiExecutionContext, req: TtsGenRequest): Promise<TtsGenResponse> {
    const settings = this.repo.getSettings();
    const storageDir = getLocalAiStorageDir(settings);
    const { result } = await this.executeWithFallback(ctx, undefined, async (model, apiKey) => {
      if (model.providerId === 'piper_local') {
        return this.piperLocal.generateSpeech(model.id, req, {
          storageDir,
          ffmpegPath: settings.export?.ffmpegPath,
          polishAudio: true,
        });
      }
      return this.gemini.generateSpeech(apiKey, model.id, req);
    });
    return result;
  }

  public async runTranscribe(ctx: AiExecutionContext, req: TranscribeRequest): Promise<TranscribeResponse> {
    const settings = this.repo.getSettings();
    const storageDir = getLocalAiStorageDir(settings);
    const { result } = await this.executeWithFallback(ctx, undefined, async (model, apiKey) => {
      if (model.providerId === 'whisper_local') {
        return this.whisperLocal.transcribeAudio(model.id, req, {
          storageDir,
          ffmpegPath: settings.export?.ffmpegPath,
          numThread: settings.localAi?.cpuThreadLimit,
          sequential: settings.localAi?.sequentialHeavyTasks,
        });
      }
      return this.gemini.transcribeAudio(apiKey, model.id, req);
    });
    return result;
  }

  public async runMusic(ctx: AiExecutionContext, req: MusicGenRequest): Promise<MusicGenResponse> {
    const { result } = await this.executeWithFallback(ctx, undefined, async (model, apiKey) => {
      return this.gemini.generateMusic(apiKey, model.id, req);
    });
    return result;
  }
}
