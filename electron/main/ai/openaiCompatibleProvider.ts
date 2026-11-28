import type { TextGenRequest, TextGenResponse } from './types';

export class OpenAICompatibleProvider {
  public async testConnection(
    baseUrl: string,
    apiKey: string
  ): Promise<{ ok: boolean; message: string; availableModels: string[] }> {
    if (!baseUrl.trim()) return { ok: false, message: 'Missing base URL.', availableModels: [] };
    if (!apiKey.trim()) return { ok: false, message: 'Missing API key.', availableModels: [] };
    try {
      const url = `${baseUrl.replace(/\/+$/, '')}/models`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) {
        return { ok: false, message: `HTTP ${res.status} from ${url}`, availableModels: [] };
      }
      const data = (await res.json()) as { data?: Array<{ id: string }> };
      const ids = (data.data ?? []).map((m) => m.id).slice(0, 25);
      return {
        ok: true,
        message: `Connected (${ids.length} models listed).`,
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
    req: TextGenRequest,
    providerId = 'openai_compatible'
  ): Promise<TextGenResponse> {
    if (!apiKey.trim()) throw new Error(`Missing API key for ${providerId}.`);
    const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const messages: Array<{ role: string; content: unknown }> = [];
    if (req.systemInstruction) {
      messages.push({ role: 'system', content: req.systemInstruction });
    }

    const promptText = req.jsonSchema
      ? `${req.prompt}\n\nReturn strictly valid JSON only (no markdown fences) matching schema:\n${JSON.stringify(req.jsonSchema)}`
      : req.prompt;

    const userContent: unknown =
      req.images && req.images.length > 0
        ? [
            { type: 'text', text: promptText },
            ...req.images.map((img) => ({
              type: 'image_url',
              image_url: { url: `data:${img.mimeType};base64,${img.base64Data}` },
            })),
          ]
        : promptText;

    messages.push({ role: 'user', content: userContent });

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey.trim()}`,
      ...(providerId === 'openrouter'
        ? {
            'HTTP-Referer': 'https://autodoc-studio.local',
            'X-Title': 'AutoDoc Studio',
          }
        : {}),
    };

    const callOnce = async (useJsonFormat: boolean): Promise<Response> =>
      fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages,
          ...(req.maxOutputTokens ? { max_tokens: Math.min(16384, req.maxOutputTokens) } : {}),
          ...(useJsonFormat ? { response_format: { type: 'json_object' } } : {}),
        }),
        signal: AbortSignal.timeout(120000),
      });

    let res = await callOnce(Boolean(req.jsonSchema));
    if (!res.ok && res.status === 400 && req.jsonSchema) {
      const errBody = await res.text().catch(() => '');
      if (/response_format|json_object|unsupported/i.test(errBody)) {
        res = await callOnce(false);
      } else {
        throw new Error(`HTTP 400 ${providerId}: ${errBody.slice(0, 300)}`);
      }
    }

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status} ${providerId}: ${body.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = data.choices?.[0]?.message?.content ?? '';
    if (!text.trim()) throw new Error(`Model ${model} (${providerId}) returned empty text.`);

    return {
      text,
      model,
      provider: providerId,
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
      sources: [],
    };
  }
}
