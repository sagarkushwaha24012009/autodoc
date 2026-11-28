import type { ModelDefinition, ProviderType } from '@shared/types';

export interface DiscoveredProviderResult {
  ok: boolean;
  message: string;
  availableModels: string[];
  discoveredModels: ModelDefinition[];
}

const CODING_RX = /(coder|codestral|devstral|deepseek-r1|deepseek-v3|qwen|sonnet|gpt-4\.1|o4-mini|llama-3\.3)/i;
const REASONING_RX = /(r1|reason|thinking|nemotron|argon|neon|carbon|hydrogen|o3|o4|sonnet|opus|qwen3)/i;
const VISION_RX = /(vl|vision|gemma-4|gemini|gpt-4|claude|pixtral|llama-3\.2.*vision|llama-4)/i;
const FAST_RX = /(flash-lite|mini|haiku|lightning|8b|9b|12b|26b|openrouter\/free)/i;

export function inferModelMetadata(
  providerId: string,
  modelId: string,
  opts?: {
    displayName?: string;
    isFree?: boolean;
    contextWindow?: number;
    supportsTools?: boolean;
    supportsVision?: boolean;
    priority?: number;
    notes?: string;
  }
): ModelDefinition {
  const strengths: NonNullable<ModelDefinition['strengths']> = [];
  if (CODING_RX.test(modelId)) strengths.push('coding');
  if (REASONING_RX.test(modelId)) strengths.push('reasoning');
  if (VISION_RX.test(modelId) || opts?.supportsVision) strengths.push('vision');
  if (FAST_RX.test(modelId)) {
    strengths.push('fast_chat', 'summarization');
  } else {
    strengths.push('creative_writing', 'research');
  }
  const ctxWin = opts?.contextWindow ?? 131072;
  if (ctxWin >= 128000) strengths.push('long_context');
  if (opts?.supportsTools || /gpt|claude|qwen|nemotron|gemini|openrouter\/free/i.test(modelId)) {
    strengths.push('tool_calling', 'json');
  }

  const isFree =
    opts?.isFree ??
    (providerId === 'openrouter'
      ? modelId === 'openrouter/free' || modelId.endsWith(':free')
      : providerId === 'nvidia' || providerId === 'openai_compatible'
        ? true
        : /flash|gemma|free/i.test(modelId));

  return {
    id: modelId,
    providerId,
    displayName: opts?.displayName || modelId,
    capability: 'text',
    tier: isFree ? 'free' : 'paid',
    estimatedCostPerCallUsd: isFree ? 0 : 0.01,
    contextWindow: ctxWin,
    supportsStructuredOutput: true,
    supportsGoogleSearch: providerId === 'gemini',
    supportsReferenceImages: providerId === 'gemini' ? 4 : 0,
    strengths: Array.from(new Set(strengths)),
    speedTier: FAST_RX.test(modelId) ? 'fast' : REASONING_RX.test(modelId) ? 'balanced' : 'balanced',
    supportsVision: Boolean(opts?.supportsVision || VISION_RX.test(modelId)),
    supportsToolCalling: Boolean(opts?.supportsTools || strengths.includes('tool_calling')),
    notes: opts?.notes || `Live discovered from ${providerId}.`,
    enabled: true,
    priority: opts?.priority ?? 15,
  };
}

export async function discoverOpenRouterFreeModels(apiKey: string): Promise<DiscoveredProviderResult> {
  try {
    const res = await fetch('https://openrouter.ai/api/v1/models', {
      headers: apiKey.trim()
        ? {
            Authorization: `Bearer ${apiKey.trim()}`,
            'HTTP-Referer': 'https://autodoc-studio.local',
            'X-Title': 'AutoDoc Studio',
          }
        : undefined,
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return {
        ok: false,
        message: `HTTP ${res.status} from OpenRouter /models: ${txt.slice(0, 180)}`,
        availableModels: [],
        discoveredModels: [],
      };
    }

    const json = (await res.json()) as {
      data?: Array<{
        id: string;
        name?: string;
        context_length?: number;
        pricing?: { prompt?: string; completion?: string };
        architecture?: { modality?: string; input_modalities?: string[] };
        supported_parameters?: string[];
      }>;
    };

    const all = json.data ?? [];
    const freeList = all.filter((m) => {
      if (!m.id) return false;
      if (m.id === 'openrouter/free' || m.id.endsWith(':free')) return true;
      const p = Number(m.pricing?.prompt ?? '1');
      const c = Number(m.pricing?.completion ?? '1');
      return p === 0 && c === 0;
    });

    // Ensure openrouter/free is tested with auth when key provided
    let authOk = true;
    let authErr = '';
    if (apiKey.trim()) {
      try {
        const keyRes = await fetch('https://openrouter.ai/api/v1/key', {
          headers: { Authorization: `Bearer ${apiKey.trim()}` },
          signal: AbortSignal.timeout(10000),
        });
        if (!keyRes.ok) {
          authOk = false;
          authErr = `HTTP ${keyRes.status} verifying OpenRouter API key.`;
        }
      } catch (e) {
        authOk = false;
        authErr = e instanceof Error ? e.message : String(e);
      }
    } else {
      authOk = false;
      authErr = 'Missing OpenRouter API key.';
    }

    const discovered: ModelDefinition[] = freeList.slice(0, 20).map((m, idx) => {
      const hasVision =
        m.architecture?.input_modalities?.includes('image') ||
        (m.architecture?.modality ?? '').includes('image');
      const hasTools = m.supported_parameters?.includes('tools') ?? false;
      return inferModelMetadata('openrouter', m.id, {
        displayName: m.name ? `${m.name} (Free)` : m.id,
        isFree: true,
        contextWindow: m.context_length ?? 131072,
        supportsVision: hasVision,
        supportsTools: hasTools,
        priority: m.id === 'openrouter/free' ? 4 : 6 + idx,
        notes: 'Live $0 free model discovered from OpenRouter.',
      });
    });

    return {
      ok: authOk,
      message: authOk
        ? `Connected to OpenRouter (${freeList.length} free models available).`
        : authErr,
      availableModels: freeList.slice(0, 25).map((m) => m.id),
      discoveredModels: discovered,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
      availableModels: [],
      discoveredModels: [],
    };
  }
}

export async function discoverOpenAICompatibleModels(
  providerId: string,
  providerType: ProviderType,
  baseUrl: string,
  apiKey: string
): Promise<DiscoveredProviderResult> {
  if (!baseUrl.trim()) {
    return { ok: false, message: 'Missing base URL.', availableModels: [], discoveredModels: [] };
  }
  if (!apiKey.trim()) {
    return { ok: false, message: `Missing API key for ${providerId}.`, availableModels: [], discoveredModels: [] };
  }
  if (providerType === 'openrouter') {
    return discoverOpenRouterFreeModels(apiKey);
  }

  try {
    const url = `${baseUrl.replace(/\/+$/, '')}/models`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${apiKey.trim()}` },
      signal: AbortSignal.timeout(12000),
    });

    if (!res.ok) {
      return {
        ok: false,
        message: `HTTP ${res.status} from ${url}`,
        availableModels: [],
        discoveredModels: [],
      };
    }

    const data = (await res.json()) as { data?: Array<{ id: string }> };
    const ids = (data.data ?? []).map((m) => m.id).filter(Boolean);
    const preferred =
      providerType === 'nvidia'
        ? ids.filter((id) =>
            /(llama-3\.[13]|deepseek|qwen|nemotron|gemma|mistral|phi)/i.test(id)
          )
        : ids;
    const sample = (preferred.length > 0 ? preferred : ids).slice(0, 15);
    const isFreeProvider = providerType === 'nvidia' || providerType === 'openai_compatible';

    const discovered = sample.map((id, idx) =>
      inferModelMetadata(providerId, id, {
        displayName: `${id}${isFreeProvider ? ' (Free)' : ''}`,
        isFree: isFreeProvider,
        priority: (providerType === 'nvidia' ? 9 : 16) + idx,
        notes: `Discovered live from ${providerId}.`,
      })
    );

    return {
      ok: true,
      message: `Connected (${ids.length} models listed).`,
      availableModels: ids.slice(0, 30),
      discoveredModels: discovered,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
      availableModels: [],
      discoveredModels: [],
    };
  }
}
