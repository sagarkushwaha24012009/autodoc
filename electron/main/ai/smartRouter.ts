import crypto from 'node:crypto';
import type {
  AppSettings,
  ModelDefinition,
  ModelStrengthTag,
  ProviderConfig,
  ProviderExecutionMode,
  RoutingMode,
  SmartRouteDecision,
  SmartTaskCategory,
} from '@shared/types';
import type { AiExecutionContext, TextGenRequest } from './types';

export const LOCAL_PROVIDER_IDS = new Set([
  'ollama',
  'llamacpp',
  'whisper_local',
  'piper_local',
  'sd_local',
]);

export function isLocalProviderId(providerId: string): boolean {
  return LOCAL_PROVIDER_IDS.has(providerId);
}

export interface TaskClassification {
  category: SmartTaskCategory;
  label: string;
  requiredStrengths: ModelStrengthTag[];
  preferredSpeed: 'fast' | 'balanced' | 'thorough';
  needsJson: boolean;
  needsVision: boolean;
  needsSearch: boolean;
  estimatedInputTokens: number;
}

const CATEGORY_LABELS: Record<SmartTaskCategory, string> = {
  coding: 'Coding & Debugging',
  deep_reasoning: 'Deep Reasoning & Logic',
  multimodal_vision: 'Multimodal Vision',
  long_context: 'Long-Context Analysis',
  structured_json: 'Structured JSON',
  research: 'Fact & Topic Research',
  creative_writing: 'Creative Script & Copy',
  fast_summary: 'Fast Summarization',
  general_chat: 'General Assistance',
  image_generation: 'Image Generation',
  tts: 'Voice Narration (TTS)',
  transcription: 'Speech Transcription',
  music: 'Music Generation',
};

export function classifyAiTask(ctx: AiExecutionContext, req?: Partial<TextGenRequest>): TaskClassification {
  const text = `${ctx.taskName} ${req?.systemInstruction ?? ''} ${req?.prompt ?? ''}`.toLowerCase();
  const estTokens = Math.ceil(((req?.prompt?.length ?? 0) + (req?.systemInstruction?.length ?? 0)) / 3.8);
  const needsJson = Boolean(req?.jsonSchema);
  const needsSearch = Boolean(req?.useGoogleSearch);

  if (ctx.capability === 'image') {
    return {
      category: 'image_generation',
      label: CATEGORY_LABELS.image_generation,
      requiredStrengths: ['vision'],
      preferredSpeed: 'balanced',
      needsJson: false,
      needsVision: true,
      needsSearch: false,
      estimatedInputTokens: estTokens,
    };
  }
  if (ctx.capability === 'tts') {
    return {
      category: 'tts',
      label: CATEGORY_LABELS.tts,
      requiredStrengths: ['fast_chat'],
      preferredSpeed: 'fast',
      needsJson: false,
      needsVision: false,
      needsSearch: false,
      estimatedInputTokens: estTokens,
    };
  }
  if (ctx.capability === 'transcription') {
    return {
      category: 'transcription',
      label: CATEGORY_LABELS.transcription,
      requiredStrengths: ['json'],
      preferredSpeed: 'fast',
      needsJson: true,
      needsVision: false,
      needsSearch: false,
      estimatedInputTokens: estTokens,
    };
  }
  if (ctx.capability === 'music') {
    return {
      category: 'music',
      label: CATEGORY_LABELS.music,
      requiredStrengths: ['creative_writing'],
      preferredSpeed: 'balanced',
      needsJson: false,
      needsVision: false,
      needsSearch: false,
      estimatedInputTokens: estTokens,
    };
  }

  let category: SmartTaskCategory = 'general_chat';
  const requiredStrengths: ModelStrengthTag[] = [];
  let preferredSpeed: 'fast' | 'balanced' | 'thorough' = 'balanced';

  if (ctx.taskOverride) {
    category = ctx.taskOverride;
  } else if (req?.hasImages) {
    category = 'multimodal_vision';
  } else if (
    ctx.capability === 'research' ||
    needsSearch ||
    /\b(research|fact check|verify|sources|citations)\b/i.test(text)
  ) {
    category = 'research';
  } else if (
    /\b(typescript|javascript|python|sql|regex|function|refactor|compile|stack trace|debug|bug|code)\b/i.test(text) ||
    text.includes('```')
  ) {
    category = 'coding';
  } else if (
    req?.thinkingLevel === 'high' ||
    /\b(reason|proof|math|equation|logic|audit|critique|quality review|analyze deeply)\b/i.test(text)
  ) {
    category = 'deep_reasoning';
  } else if (estTokens >= 6500) {
    category = 'long_context';
  } else if (/\b(script|narration|story|hook|storyboard|scene|title|creative|metaphor)\b/i.test(text)) {
    category = 'creative_writing';
  } else if (/\b(summarize|summary|tldr|bullet|extract key)\b/i.test(text)) {
    category = 'fast_summary';
  } else if (needsJson) {
    category = 'structured_json';
  }

  switch (category) {
    case 'coding':
      requiredStrengths.push('coding', 'reasoning');
      preferredSpeed = 'balanced';
      break;
    case 'deep_reasoning':
      requiredStrengths.push('reasoning', 'json');
      preferredSpeed = 'thorough';
      break;
    case 'multimodal_vision':
      requiredStrengths.push('vision');
      break;
    case 'long_context':
      requiredStrengths.push('long_context', 'summarization');
      break;
    case 'research':
      requiredStrengths.push('research', 'reasoning');
      break;
    case 'creative_writing':
      requiredStrengths.push('creative_writing', 'reasoning');
      break;
    case 'fast_summary':
      requiredStrengths.push('summarization', 'fast_chat');
      preferredSpeed = 'fast';
      break;
    case 'structured_json':
      requiredStrengths.push('json', 'tool_calling');
      preferredSpeed = 'fast';
      break;
    default:
      requiredStrengths.push('fast_chat', 'summarization');
      preferredSpeed = 'fast';
      break;
  }

  if (needsJson && !requiredStrengths.includes('json')) {
    requiredStrengths.push('json');
  }

  return {
    category,
    label: CATEGORY_LABELS[category],
    requiredStrengths,
    preferredSpeed,
    needsJson,
    needsVision: category === 'multimodal_vision' || Boolean(req?.hasImages),
    needsSearch,
    estimatedInputTokens: estTokens,
  };
}

export interface ScoredCandidate {
  model: ModelDefinition;
  provider: ProviderConfig;
  score: number;
  reason: string;
}

export function scoreModelForTask(opts: {
  model: ModelDefinition;
  provider: ProviderConfig;
  classification: TaskClassification;
  settings: AppSettings;
  orderedPreferredIds: string[];
  mode: RoutingMode;
  executionMode?: ProviderExecutionMode;
  taskOverrideKey?: string | null;
  successRate?: number;
  avgLatencyMs?: number;
}): number {
  const {
    model,
    provider,
    classification,
    settings,
    orderedPreferredIds,
    mode,
    executionMode = settings.localAi?.executionMode ?? 'automatic',
    taskOverrideKey = null,
    successRate,
    avgLatencyMs,
  } = opts;
  let score = 100;

  // Per-task user model override wins ahead of global pin & automatic heuristics
  const modelKey = `${model.providerId}:${model.id}`;
  if (taskOverrideKey && taskOverrideKey === modelKey) {
    score += 8000;
  }

  // Pinned model gets top global priority when eligible
  if (mode === 'manual_pin' && settings.smartRouter.pinnedModelKey === modelKey) {
    score += 5000;
  }

  // Strictly prioritize $0 free/local models ahead of paid fallback models
  if (model.tier === 'free') {
    score += 400;
  }

  // Hybrid Automatic Mode placement tuned for 4-thread i5 CPU + 16 GB RAM:
  // - Prefer fast free Cloud Nano Banana for multi-scene images when online/keyed, falling back to local SD / procedural SVG
  // - Prefer installed Local Whisper/Piper/Ollama for text, TTS, transcription, and non-search tasks to eliminate cloud quotas
  const isLocal = isLocalProviderId(model.providerId);
  if (executionMode === 'automatic') {
    if (classification.category === 'image_generation') {
      if (!isLocal && model.tier === 'free') {
        score += 120;
      } else if (model.id === 'procedural-cartoon-renderer') {
        score += settings.localAi?.localImageFallbackMode === 'procedural_svg' ? 40 : -35;
      } else if (isLocal) {
        score += settings.localAi?.localImageFallbackMode === 'procedural_svg' ? 10 : 30;
      }
    } else if (classification.needsSearch) {
      if (!isLocal && model.supportsGoogleSearch) {
        score += 110;
      } else if (isLocal) {
        score += 40;
      }
    } else {
      if (isLocal) {
        score += 95;
      }
    }
  } else if (executionMode === 'local') {
    if (classification.category === 'image_generation') {
      if (model.id === 'procedural-cartoon-renderer') {
        score += settings.localAi?.localImageFallbackMode === 'procedural_svg' ? 60 : -20;
      } else {
        score += 50;
      }
    }
  }

  // Exact capability match beats cross-capability fallback (e.g. text fallback for research)
  if (
    (classification.category === 'research' && model.capability === 'research') ||
    (classification.category !== 'research' && model.capability === 'text')
  ) {
    score += 45;
  }

  // Explicit user/project priority order bonus
  const prefIdx = orderedPreferredIds.indexOf(model.id);
  if (prefIdx !== -1) {
    score += Math.max(8, 36 - prefIdx * 8);
  }
  score += Math.max(0, 22 - model.priority * 1.2);

  // Task-strength fit scoring
  const strengths = model.strengths ?? [];
  for (let i = 0; i < classification.requiredStrengths.length; i++) {
    const tag = classification.requiredStrengths[i];
    if (strengths.includes(tag)) {
      score += i === 0 ? 38 : 16;
    }
  }

  // Modality & feature fit
  if (classification.needsVision) {
    score += model.supportsVision || strengths.includes('vision') ? 60 : -150;
  }
  if (classification.needsSearch) {
    score += model.supportsGoogleSearch ? 18 : 0;
  }
  if (classification.needsJson && model.supportsStructuredOutput) {
    score += 14;
  }
  if (classification.estimatedInputTokens > 0) {
    if (model.contextWindow >= classification.estimatedInputTokens * 2.5) {
      score += 15;
    } else if (model.contextWindow < classification.estimatedInputTokens * 1.1) {
      score -= 80;
    }
  }

  if (classification.preferredSpeed === 'fast' && model.speedTier === 'fast') {
    score += 18;
  }
  if (model.id === 'openrouter/free' && settings.smartRouter.preferOpenRouterFreeRouter) {
    score += 14;
  }

  // Provider health & telemetry bonuses
  if (provider.status === 'connected') score += 20;
  else if (provider.status === 'rate_limited') score -= 35;
  else if (provider.status === 'quota_exhausted') score -= 60;

  if (successRate !== undefined) {
    score += Math.round((successRate - 0.5) * 30);
  }
  if (avgLatencyMs !== undefined && avgLatencyMs > 0) {
    score += Math.max(-12, Math.min(12, Math.round((3000 - avgLatencyMs) / 400)));
  }

  return Math.round(score);
}

export function buildRouteDecision(params: {
  model: ModelDefinition;
  provider: ProviderConfig;
  classification: TaskClassification;
  score: number;
  modeUsed: RoutingMode;
  fallbackUsed: boolean;
  latencyMs?: number;
}): SmartRouteDecision {
  const shortProv =
    params.provider.id === 'gemini'
      ? 'Google Gemini'
      : params.provider.id === 'openrouter'
        ? 'OpenRouter'
        : params.provider.id === 'nvidia'
          ? 'NVIDIA NIM'
          : params.provider.id === 'openai'
            ? 'OpenAI'
            : params.provider.id === 'anthropic'
              ? 'Anthropic'
              : params.provider.id === 'ollama'
                ? 'Ollama (Local)'
                : params.provider.id === 'llamacpp'
                  ? 'llama.cpp (Local)'
                  : params.provider.id === 'whisper_local'
                    ? 'Whisper.cpp (Local)'
                    : params.provider.id === 'piper_local'
                      ? 'Piper TTS (Local)'
                      : params.provider.id === 'sd_local'
                        ? 'Local Visual'
                        : params.provider.name;

  const runtimeTag = isLocalProviderId(params.provider.id) ? '[Local]' : '[Cloud]';
  const modePrefix = params.fallbackUsed ? 'Fallback routed' : 'Routed';
  return {
    id: crypto.randomUUID(),
    taskCategory: params.classification.category,
    taskLabel: params.classification.label,
    reason: `${runtimeTag} ${modePrefix} to ${params.model.displayName} (${shortProv}) for ${params.classification.label.toLowerCase()}`,
    providerId: params.provider.id,
    providerName: shortProv,
    modelId: params.model.id,
    modelDisplayName: params.model.displayName,
    tier: params.model.tier,
    score: params.score,
    modeUsed: params.modeUsed,
    latencyMs: params.latencyMs,
    fallbackUsed: params.fallbackUsed,
    timestamp: new Date().toISOString(),
  };
}
