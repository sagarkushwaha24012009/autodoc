import type { TextGenRequest, TextGenResponse } from '../ai/types';
import { localResourceManager } from './resourceManager';

export interface OllamaExecutionOptions {
  baseUrl?: string;
  numThread?: number;
  unloadAfterStage?: boolean;
  sequential?: boolean;
  timeoutMs?: number;
}

export class OllamaProvider {
  public cleanBaseUrl(baseUrl?: string): string {
    return (baseUrl?.trim() || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  }

  public async listInstalledTags(baseUrl?: string): Promise<string[]> {
    const clean = this.cleanBaseUrl(baseUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    try {
      const res = await fetch(`${clean}/api/tags`, { signal: controller.signal });
      if (!res.ok) return [];
      const data = (await res.json()) as { models?: Array<{ name?: string; model?: string }> };
      return (data.models ?? [])
        .map((m) => m.name || m.model || '')
        .filter((x): x is string => Boolean(x));
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  public async testConnection(
    baseUrl?: string
  ): Promise<{ ok: boolean; message: string; availableModels: string[] }> {
    const clean = this.cleanBaseUrl(baseUrl);
    const tags = await this.listInstalledTags(clean);
    if (tags.length > 0) {
      return {
        ok: true,
        message: `Connected to Ollama (${clean}). ${tags.length} local model(s) ready.`,
        availableModels: tags,
      };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    try {
      const res = await fetch(`${clean}/api/version`, { signal: controller.signal });
      if (res.ok) {
        return {
          ok: true,
          message: `Ollama daemon is running at ${clean}, but no local models are downloaded yet.`,
          availableModels: [],
        };
      }
      return {
        ok: false,
        message: `Ollama responded with HTTP ${res.status} at ${clean}.`,
        availableModels: [],
      };
    } catch {
      return {
        ok: false,
        message: `Ollama is not running on ${clean}. Install or launch Ollama first.`,
        availableModels: [],
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public async unloadModel(baseUrl: string, modelId: string): Promise<void> {
    const clean = this.cleanBaseUrl(baseUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      await fetch(`${clean}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: modelId, prompt: '', keep_alive: 0 }),
        signal: controller.signal,
      });
    } catch {
      // Unloading is best-effort cleanup.
    } finally {
      clearTimeout(timer);
    }
  }

  public async generateText(
    modelId: string,
    req: TextGenRequest,
    opts: OllamaExecutionOptions = {}
  ): Promise<TextGenResponse> {
    const baseUrl = this.cleanBaseUrl(opts.baseUrl);
    const unloadAfterStage = opts.unloadAfterStage ?? true;
    const sequential = opts.sequential ?? true;
    const numThread = localResourceManager.getSafeThreadLimit(opts.numThread);
    const timeoutMs = opts.timeoutMs ?? 240_000;

    const slot = await localResourceManager.acquireHeavySlot(`ollama:${modelId}`, {
      sequential,
      unloadPrevious: true,
      unloadHook: unloadAfterStage ? () => this.unloadModel(baseUrl, modelId) : undefined,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
      const sysParts: string[] = [];
      if (req.systemInstruction?.trim()) {
        sysParts.push(req.systemInstruction.trim());
      }
      if (req.jsonSchema) {
        sysParts.push(
          'Return ONLY valid JSON matching the requested structure. Do not include markdown fences or commentary.'
        );
      }
      if (sysParts.length > 0) {
        messages.push({ role: 'system', content: sysParts.join('\n\n') });
      }
      messages.push({ role: 'user', content: req.prompt });

      const numCtx = req.prompt.length > 9000 ? 8192 : 4096;
      const bodyPayload: Record<string, unknown> = {
        model: modelId,
        messages,
        stream: false,
        keep_alive: unloadAfterStage ? 0 : '5m',
        options: {
          temperature: 0.35,
          num_thread: numThread,
          num_ctx: numCtx,
        },
      };

      if (req.jsonSchema) {
        bodyPayload.format = 'json';
      }

      const res = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        if (res.status === 404) {
          throw new Error(
            `404 Local Ollama model "${modelId}" is not installed yet. Download it in AI Models -> Local AI Manager.`
          );
        }
        throw new Error(`Ollama API error (${res.status}): ${errBody || res.statusText}`);
      }

      const data = (await res.json()) as {
        message?: { content?: string };
        response?: string;
        prompt_eval_count?: number;
        eval_count?: number;
      };

      const rawText = (data.message?.content ?? data.response ?? '').trim();
      if (!rawText) {
        throw new Error(`Ollama model "${modelId}" returned an empty response.`);
      }

      return {
        text: rawText,
        model: modelId,
        provider: 'ollama',
        inputTokens: Number(data.prompt_eval_count ?? 0),
        outputTokens: Number(data.eval_count ?? 0),
        sources: [],
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error(`Ollama model "${modelId}" timed out after ${Math.round(timeoutMs / 1000)}s.`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      await slot.release();
    }
  }
}
