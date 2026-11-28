import type { TextGenRequest, TextGenResponse } from './types';

export class AnthropicProvider {
  public async testConnection(
    baseUrl: string,
    apiKey: string
  ): Promise<{ ok: boolean; message: string; availableModels: string[] }> {
    const key = apiKey.trim();
    if (!key) return { ok: false, message: 'Missing Anthropic API key.', availableModels: [] };

    const cleanBase = (baseUrl || 'https://api.anthropic.com/v1').replace(/\/+$/, '');
    try {
      const res = await fetch(`${cleanBase}/models`, {
        headers: {
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
        },
        signal: AbortSignal.timeout(12000),
      });

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        return {
          ok: false,
          message: `HTTP ${res.status} from Anthropic: ${body.slice(0, 180)}`,
          availableModels: [],
        };
      }

      const json = (await res.json()) as { data?: Array<{ id: string }> };
      const ids = (json.data ?? []).map((m) => m.id).slice(0, 25);
      return {
        ok: true,
        message: `Connected to Anthropic (${ids.length} models listed).`,
        availableModels: ids,
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
        availableModels: [],
      };
    }
  }

  public async generateText(
    baseUrl: string,
    apiKey: string,
    model: string,
    req: TextGenRequest
  ): Promise<TextGenResponse> {
    const key = apiKey.trim();
    if (!key) throw new Error('Missing API key for Anthropic.');

    const cleanBase = (baseUrl || 'https://api.anthropic.com/v1').replace(/\/+$/, '');
    const userPrompt = req.jsonSchema
      ? `${req.prompt}\n\nReturn strictly valid JSON only (no markdown fences) matching this JSON schema:\n${JSON.stringify(req.jsonSchema)}`
      : req.prompt;

    const content: unknown =
      req.images && req.images.length > 0
        ? [
            ...req.images.map((img) => ({
              type: 'image',
              source: {
                type: 'base64',
                media_type: img.mimeType,
                data: img.base64Data,
              },
            })),
            { type: 'text', text: userPrompt },
          ]
        : userPrompt;

    const res = await fetch(`${cleanBase}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: req.maxOutputTokens ?? 4096,
        ...(req.systemInstruction ? { system: req.systemInstruction } : {}),
        messages: [{ role: 'user', content }],
      }),
      signal: AbortSignal.timeout(120000),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status} Anthropic: ${body.slice(0, 300)}`);
    }

    const json = (await res.json()) as {
      content?: Array<{ type?: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };

    const text = (json.content ?? [])
      .filter((c) => c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('');

    if (!text.trim()) {
      throw new Error(`Anthropic model ${model} returned empty text output.`);
    }

    return {
      text,
      model,
      provider: 'anthropic',
      inputTokens: json.usage?.input_tokens ?? 0,
      outputTokens: json.usage?.output_tokens ?? 0,
      sources: [],
    };
  }
}
