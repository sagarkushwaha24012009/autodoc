import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDatabase, type DbContext } from '../electron/main/db/client';
import { StudioRepository } from '../electron/main/db/repositories';
import { CredentialStore } from '../electron/main/security/credentials';
import { redactSecrets } from '../electron/main/security/redact';
import { classifyAiTask } from '../electron/main/ai/smartRouter';
import { FallbackRouter } from '../electron/main/ai/fallbackRouter';

describe('Smart Free AI Router, Multi-Provider Registry & Resilience Tests', () => {
  let tmpDir: string;
  let dbCtx: DbContext;
  let creds: CredentialStore;
  let repo: StudioRepository;
  let router: FallbackRouter;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autodoc-smart-router-'));
    dbCtx = createDatabase(
      path.join(tmpDir, 'router.sqlite'),
      path.join(tmpDir, 'Projects'),
      path.join(tmpDir, 'Exports')
    );
    creds = new CredentialStore(tmpDir, null);
    repo = new StudioRepository(dbCtx, creds);
    router = new FallbackRouter(repo, creds);
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
    dbCtx.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('classifies incoming tasks accurately across coding, reasoning, vision, research, creative, and summary', () => {
    const baseCtx = {
      projectId: null,
      taskName: 'Interactive Prompt',
      capability: 'text' as const,
      allowPaidFallback: false,
      maxCostPerProjectUsd: 0,
      currentProjectCostUsd: 0,
      automaticFallback: true,
    };

    expect(
      classifyAiTask(baseCtx, { prompt: 'Debug this TypeScript async retry function and fix the bug.' }).category
    ).toBe('coding');

    expect(
      classifyAiTask(baseCtx, {
        prompt: 'Analyze the logical flaw in this proof carefully.',
        thinkingLevel: 'high',
      }).category
    ).toBe('deep_reasoning');

    expect(
      classifyAiTask(baseCtx, {
        prompt: 'Describe the objects in this screenshot.',
        hasImages: true,
      }).category
    ).toBe('multimodal_vision');

    expect(
      classifyAiTask(
        { ...baseCtx, capability: 'research', taskName: '01. Topic Research' },
        { prompt: 'Find primary sources on deep ocean hydrothermal vents.', useGoogleSearch: true }
      ).category
    ).toBe('research');

    expect(
      classifyAiTask(baseCtx, { prompt: 'x'.repeat(28_000) }).category
    ).toBe('long_context');

    expect(
      classifyAiTask(baseCtx, { prompt: 'Summarize these notes in 3 bullet points.' }).category
    ).toBe('fast_summary');
  });

  it('routes specialized tasks to best-fit free models and strictly enforces Free-Only mode', () => {
    creds.setSecret('provider:openrouter:apiKey', 'sk-or-v1-test000000000000000000');
    creds.setSecret('provider:nvidia:apiKey', 'nvapi-test00000000000000000000');
    creds.setSecret('provider:openai:apiKey', 'sk-openai-test0000000000000000');
    creds.setSecret('provider:anthropic:apiKey', 'sk-ant-api03-test000000000000');
    repo.updateProvider('openai', { enabled: true });
    repo.updateProvider('anthropic', { enabled: true });

    // Strict free-only blocks paid providers even when allowPaidFallback=true is passed in ctx
    repo.updateSettings({
      smartRouter: {
        ...repo.getSettings().smartRouter,
        mode: 'free_only_auto',
        freeOnlyStrict: true,
      },
    });

    const codingPlan = router.resolveCandidateModels(
      {
        projectId: null,
        taskName: 'Code Helper',
        capability: 'text',
        allowPaidFallback: true,
        maxCostPerProjectUsd: 10,
        currentProjectCostUsd: 0,
        automaticFallback: true,
      },
      { prompt: 'Write a TypeScript debounce function with unit tests.' }
    );

    expect(codingPlan.candidates.length).toBeGreaterThan(0);
    expect(codingPlan.candidates.every((m) => m.tier === 'free')).toBe(true);
    expect(codingPlan.candidates[0].strengths).toContain('coding');
    expect(codingPlan.blockedPaidModels).toContain('gpt-4.1-mini');
    expect(codingPlan.blockedPaidModels).toContain('claude-sonnet-4-20250514');

    // Manual pin override puts chosen model first
    repo.updateSettings({
      smartRouter: {
        ...repo.getSettings().smartRouter,
        mode: 'manual_pin',
        pinnedModelKey: 'nvidia:meta/llama-3.3-70b-instruct',
      },
    });
    const pinnedPlan = router.resolveCandidateModels(
      {
        projectId: null,
        taskName: 'Manual Override',
        capability: 'text',
        allowPaidFallback: false,
        maxCostPerProjectUsd: 0,
        currentProjectCostUsd: 0,
        automaticFallback: true,
      },
      { prompt: 'Write a short intro.' }
    );
    expect(pinnedPlan.candidates[0].providerId).toBe('nvidia');
    expect(pinnedPlan.candidates[0].id).toBe('meta/llama-3.3-70b-instruct');
  });

  it('recovers from Gemini 429 search-grounding quota errors via ungrounded fallback and cross-provider rotation', async () => {
    creds.setSecret('provider:gemini:apiKey', 'AIzaSyTestFreeKey000000000000000');
    creds.setSecret('provider:openrouter:apiKey', 'sk-or-v1-test111111111111111111');

    const gemini = router.getGeminiProvider();
    vi.spyOn(gemini, 'generateText').mockImplementation(async (_k, model, req) => {
      if (model === 'gemini-4-hydrogen' && req.useGoogleSearch) {
        throw new Error('429 RESOURCE_EXHAUSTED: You exceeded your current quota');
      }
      if (model === 'gemini-4-hydrogen' && !req.useGoogleSearch) {
        return {
          text: 'Recovered ungrounded research answer',
          model,
          provider: 'gemini',
          inputTokens: 100,
          outputTokens: 50,
          sources: [],
        };
      }
      throw new Error('429 quota exhausted on other gemini models');
    });

    const ungrounded = await router.runTextWithMeta(
      {
        projectId: null,
        taskName: '01. Topic Research',
        capability: 'research',
        allowPaidFallback: false,
        maxCostPerProjectUsd: 0,
        currentProjectCostUsd: 0,
        automaticFallback: true,
      },
      { prompt: 'Research hydrothermal vents.', useGoogleSearch: true, useUrlContext: true }
    );
    expect(ungrounded.text).toBe('Recovered ungrounded research answer');
    expect(ungrounded.decision.providerId).toBe('gemini');

    // Now simulate full Gemini 429 outage -> seamlessly falls back to OpenRouter :free model
    vi.spyOn(gemini, 'generateText').mockRejectedValue(new Error('429 quota exceeded everywhere on Gemini'));
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('openrouter.ai')) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'Completed seamlessly via OpenRouter :free!' } }],
            usage: { prompt_tokens: 80, completion_tokens: 30 },
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const routedCrossProvider = await router.runTextWithMeta(
      {
        projectId: null,
        taskName: '01. Topic Research',
        capability: 'research',
        allowPaidFallback: false,
        maxCostPerProjectUsd: 0,
        currentProjectCostUsd: 0,
        automaticFallback: true,
      },
      { prompt: 'Research ancient Roman aqueducts.', useGoogleSearch: true }
    );

    expect(routedCrossProvider.text).toBe('Completed seamlessly via OpenRouter :free!');
    expect(routedCrossProvider.decision.providerId).toBe('openrouter');
    expect(routedCrossProvider.decision.fallbackUsed).toBe(true);
    expect(routedCrossProvider.decision.reason).toContain('OpenRouter');

    // Verify Gemini cooldown was recorded and can be cleared cleanly
    expect(router.getRouterStatus().cooldowns.some((c) => c.providerId === 'gemini')).toBe(true);
    const cleared = router.clearCooldowns();
    expect(cleared.cooldowns.length).toBe(0);

    // Telemetry persisted to SQLite
    expect(repo.listRoutingDecisions().length).toBeGreaterThanOrEqual(2);
    expect(repo.listUsageMetrics().some((u) => u.provider === 'openrouter' && u.successes === 1)).toBe(true);
  });

  it('discovers live OpenRouter :free models, calls Anthropic Messages headers, and scrubs nvapi- keys', async () => {
    const scrubbed = redactSecrets('Failed calling NVIDIA with nvapi-TestSecretKey1234567890ABCD');
    expect(scrubbed).not.toContain('nvapi-TestSecretKey1234567890ABCD');
    expect(scrubbed).toContain('[REDACTED]');

    creds.setSecret('provider:openrouter:apiKey', 'sk-or-v1-testdiscover000000000000');
    creds.setSecret('provider:anthropic:apiKey', 'sk-ant-api03-testanthropic00000');

    let capturedAnthropicHeaders: Record<string, string> = {};
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://openrouter.ai/api/v1/models') {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'qwen/qwen3-next-80b:free',
                name: 'Qwen3 Next 80B',
                context_length: 262144,
                pricing: { prompt: '0', completion: '0' },
                supported_parameters: ['tools'],
              },
              {
                id: 'openai/gpt-5-paid',
                name: 'Paid Only',
                pricing: { prompt: '0.00001', completion: '0.00003' },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url === 'https://openrouter.ai/api/v1/key') {
        return new Response(JSON.stringify({ data: { label: 'free-key' } }), { status: 200 });
      }
      if (url.endsWith('/v1/messages')) {
        capturedAnthropicHeaders = (init?.headers ?? {}) as Record<string, string>;
        return new Response(
          JSON.stringify({
            content: [{ type: 'text', text: 'Anthropic reply OK' }],
            usage: { input_tokens: 15, output_tokens: 12 },
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const testOr = await router.testProvider('openrouter');
    expect(testOr.ok).toBe(true);
    expect(testOr.availableModels).toContain('qwen/qwen3-next-80b:free');
    expect(testOr.availableModels).not.toContain('openai/gpt-5-paid');
    expect(repo.listModels().some((m) => m.id === 'qwen/qwen3-next-80b:free' && m.tier === 'free')).toBe(true);

    // Direct Anthropic adapter test when Paid Fallback is permitted
    repo.updateProvider('anthropic', { enabled: true });
    repo.updateSettings({
      smartRouter: {
        ...repo.getSettings().smartRouter,
        mode: 'manual_pin',
        pinnedModelKey: 'anthropic:claude-3-5-haiku-latest',
        freeOnlyStrict: false,
      },
    });
    const antRes = await router.runTextWithMeta(
      {
        projectId: null,
        taskName: 'Anthropic Test',
        capability: 'text',
        allowPaidFallback: true,
        maxCostPerProjectUsd: 1,
        currentProjectCostUsd: 0,
        automaticFallback: false,
      },
      { prompt: 'Hello Claude' }
    );
    expect(antRes.text).toBe('Anthropic reply OK');
    expect(capturedAnthropicHeaders['x-api-key']).toBe('sk-ant-api03-testanthropic00000');
    expect(capturedAnthropicHeaders['anthropic-version']).toBe('2023-06-01');
  });
});
