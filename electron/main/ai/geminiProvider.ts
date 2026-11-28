import fs from 'node:fs';
import { GoogleGenAI } from '@google/genai';
import type {
  ImageGenRequest,
  ImageGenResponse,
  MusicGenRequest,
  MusicGenResponse,
  TextGenRequest,
  TextGenResponse,
  TranscribeRequest,
  TranscribeResponse,
  TtsGenRequest,
  TtsGenResponse,
} from './types';

function parseOffsetSeconds(offset: string | undefined): number {
  if (!offset) return 0;
  const cleaned = offset.trim();
  if (cleaned.endsWith('s')) {
    const num = Number(cleaned.slice(0, -1));
    return Number.isFinite(num) ? num : 0;
  }
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : 0;
}

function buildSentencesFromWords(
  fullText: string,
  words: Array<{ word: string; startSec: number; endSec: number }>
): Array<{ text: string; startSec: number; endSec: number }> {
  if (words.length === 0) return [];
  const sentences: Array<{ text: string; startSec: number; endSec: number }> = [];
  let buf: string[] = [];
  let startSec = words[0].startSec;
  let endSec = words[0].endSec;

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (buf.length === 0) startSec = w.startSec;
    buf.push(w.word);
    endSec = w.endSec;

    const endsPunct = /[.!?]$/.test(w.word.trim());
    const nextGap = i + 1 < words.length ? words[i + 1].startSec - w.endSec : 0;
    if (endsPunct || nextGap >= 0.7 || buf.length >= 18 || i === words.length - 1) {
      sentences.push({
        text: buf.join(' ').trim(),
        startSec,
        endSec: Math.max(endSec, startSec + 0.25),
      });
      buf = [];
    }
  }

  if (sentences.length === 0 && fullText.trim()) {
    sentences.push({ text: fullText.trim(), startSec: 0, endSec: 5 });
  }
  return sentences;
}

export class GeminiProvider {
  public async testConnection(apiKey: string): Promise<{ ok: boolean; message: string; availableModels: string[] }> {
    if (!apiKey.trim()) {
      return { ok: false, message: 'Missing Gemini API key.', availableModels: [] };
    }
    try {
      const client = new GoogleGenAI({ apiKey });
      const pager = await client.models.list({ config: { pageSize: 30 } });
      const names: string[] = [];
      for await (const m of pager) {
        if (m.name) names.push(m.name.replace(/^models\//, ''));
        if (names.length >= 25) break;
      }
      return {
        ok: true,
        message: `Connected to Google Gemini API (${names.length} models discovered).`,
        availableModels: names,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, message: msg, availableModels: [] };
    }
  }

  public async probeVoices(apiKey: string): Promise<{ voices: string[]; enzoSupported: boolean; note: string }> {
    if (!apiKey.trim()) {
      return {
        voices: [],
        enzoSupported: false,
        note: 'Configure your Gemini API key to query available voices from the live API.',
      };
    }
    try {
      const client = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
      const resp = await client.voices.list({ page_size: 100 });
      const list = (resp.voices ?? [])
        .map((v) => v.display_name || (v as { voice_id?: string }).voice_id || '')
        .filter(Boolean);
      const enzoSupported = list.some((name) => name.toLowerCase() === 'enzo' || name.toLowerCase().includes('/enzo'));
      return {
        voices: list,
        enzoSupported,
        note: enzoSupported
          ? `Verified ${list.length} voices via Gemini Voices API; "Enzo" is supported.`
          : `Queried ${list.length} voices via Gemini Voices API; "Enzo" was not returned in this catalog. Select one of the verified voices below.`,
      };
    } catch (err) {
      return {
        voices: [],
        enzoSupported: false,
        note: `Could not list voices via API (${err instanceof Error ? err.message : String(err)}). Voice generation will verify support when executed.`,
      };
    }
  }

  public async generateText(apiKey: string, model: string, req: TextGenRequest): Promise<TextGenResponse> {
    if (!apiKey.trim()) throw new Error('Missing API key for Gemini.');
    const client = new GoogleGenAI({ apiKey });

    const tools: Array<{ type: 'google_search' } | { type: 'url_context' }> = [];
    if (req.useGoogleSearch) tools.push({ type: 'google_search' });
    if (req.useUrlContext) tools.push({ type: 'url_context' });

    const supportsThinking = model.startsWith('gemini-4') || model.startsWith('gemini-3.5');
    const inputPayload: unknown =
      req.images && req.images.length > 0
        ? [
            {
              type: 'user_input',
              content: [
                ...req.images.map((img) => ({
                  type: 'image',
                  data: img.base64Data,
                  mime_type: img.mimeType,
                })),
                { type: 'text', text: req.prompt },
              ],
            },
          ]
        : req.prompt;

    const interaction = await client.interactions.create({
      model,
      input: inputPayload as never,
      ...(req.systemInstruction ? { system_instruction: req.systemInstruction } : {}),
      ...(tools.length > 0 ? { tools } : {}),
      ...(req.jsonSchema
        ? {
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: req.jsonSchema,
            },
          }
        : {}),
      generation_config: {
        max_output_tokens: req.maxOutputTokens ?? 32768,
        ...(supportsThinking && req.thinkingLevel ? { thinking_level: req.thinkingLevel } : {}),
      },
      store: false,
    });

    if (interaction.status === 'failed') {
      const detail = interaction.errors?.map((e) => e.message).join('; ') || 'Interaction failed';
      throw new Error(detail);
    }

    const text =
      interaction.output_text ??
      (interaction.steps ?? [])
        .filter((s) => s.type === 'model_output')
        .flatMap((s) => s.content ?? [])
        .filter((c) => c.type === 'text')
        .map((c) => (c as { text?: string }).text ?? '')
        .join('') ??
      '';

    if (!text.trim()) {
      throw new Error(`Model ${model} returned empty text output.`);
    }

    const sources: Array<{ title: string; url: string }> = [];
    const seenUrls = new Set<string>();
    for (const step of interaction.steps ?? []) {
      if (step.type === 'google_search_result' && Array.isArray((step as { result?: unknown }).result)) {
        for (const item of (step as { result: Array<{ title?: string; url?: string }> }).result) {
          if (item.url && !seenUrls.has(item.url)) {
            seenUrls.add(item.url);
            sources.push({ title: item.title || item.url, url: item.url });
          }
        }
      }
      if (step.type === 'url_context_result' && Array.isArray((step as { result?: unknown }).result)) {
        for (const item of (step as { result: Array<{ url?: string }> }).result) {
          if (item.url && !seenUrls.has(item.url)) {
            seenUrls.add(item.url);
            sources.push({ title: item.url, url: item.url });
          }
        }
      }
    }

    return {
      text,
      model,
      provider: 'gemini',
      inputTokens: interaction.usage?.total_input_tokens ?? 0,
      outputTokens: interaction.usage?.total_output_tokens ?? 0,
      sources,
    };
  }

  public async generateImage(apiKey: string, model: string, req: ImageGenRequest): Promise<ImageGenResponse> {
    if (!apiKey.trim()) throw new Error('Missing API key for Gemini.');
    const client = new GoogleGenAI({ apiKey });

    const contentItems: Array<Record<string, unknown>> = [];
    if (req.referenceImages && req.referenceImages.length > 0) {
      for (const ref of req.referenceImages.slice(0, 14)) {
        if (ref.label) {
          contentItems.push({ type: 'text', text: `Character reference (${ref.label}):` });
        }
        contentItems.push({
          type: 'image',
          data: ref.base64Data,
          mime_type: ref.mimeType,
        });
      }
    }
    contentItems.push({ type: 'text', text: req.prompt });

    const interaction = await client.interactions.create({
      model,
      input:
        contentItems.length === 1
          ? req.prompt
          : ([{ type: 'user_input', content: contentItems }] as never),
      response_format: {
        type: 'image',
        mime_type: 'image/png',
        aspect_ratio: req.aspectRatio,
        image_size: req.imageSize,
      },
      store: false,
    });

    if (interaction.status === 'failed') {
      const detail = interaction.errors?.map((e) => e.message).join('; ') || 'Image generation failed';
      throw new Error(detail);
    }

    const imgBlock = interaction.output_image;
    if (!imgBlock?.data) {
      throw new Error(`Model ${model} did not return inline image data.`);
    }

    return {
      imageBytes: Buffer.from(imgBlock.data, 'base64'),
      mimeType: imgBlock.mime_type || 'image/png',
      model,
      provider: 'gemini',
    };
  }

  public async generateSpeech(apiKey: string, model: string, req: TtsGenRequest): Promise<TtsGenResponse> {
    if (!apiKey.trim()) throw new Error('Missing API key for Gemini.');
    const client = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });

    const interaction = await client.interactions.create({
      model,
      input: [
        {
          type: 'user_input',
          content: [
            {
              type: 'text',
              text: req.text,
              annotations: [
                {
                  type: 'speech_metadata',
                  style: req.styleInstructions,
                },
              ],
            },
          ],
        },
      ] as never,
      response_format: {
        type: 'audio',
        mime_type: 'audio/wav',
      },
      generation_config: {
        speech_config: [
          {
            voice: req.voiceName,
            language: req.language,
          },
        ],
      },
      store: false,
    });

    if (interaction.status === 'failed') {
      const detail = interaction.errors?.map((e) => e.message).join('; ') || 'Speech generation failed';
      throw new Error(detail);
    }

    const audio = interaction.output_audio;
    if (!audio?.data) {
      throw new Error(`TTS model ${model} did not return audio data for voice "${req.voiceName}".`);
    }

    return {
      audioBytes: Buffer.from(audio.data, 'base64'),
      mimeType: audio.mime_type || 'audio/wav',
      model,
      provider: 'gemini',
      voiceUsed: req.voiceName,
    };
  }

  public async transcribeAudio(
    apiKey: string,
    model: string,
    req: TranscribeRequest
  ): Promise<TranscribeResponse> {
    if (!apiKey.trim()) throw new Error('Missing API key for Gemini.');
    const isDedicatedTranscribe = model.includes('transcribe');
    const client = new GoogleGenAI(
      isDedicatedTranscribe ? { apiKey, apiVersion: 'v1beta' } : { apiKey }
    );

    const run = async (): Promise<TranscribeResponse> => {
      const stat = fs.statSync(req.audioFilePath);
      let inputContent: Record<string, unknown>;

      if (stat.size > 12 * 1024 * 1024) {
        const uploaded = await client.files.upload({
          file: req.audioFilePath,
          config: { mimeType: req.mimeType },
        });
        inputContent = { type: 'audio', uri: uploaded.uri, mime_type: req.mimeType };
      } else {
        const b64 = fs.readFileSync(req.audioFilePath).toString('base64');
        inputContent = { type: 'audio', data: b64, mime_type: req.mimeType };
      }

      const interaction = await client.interactions.create({
        model,
        input: isDedicatedTranscribe
          ? ([inputContent] as never)
          : ([
              {
                type: 'user_input',
                content: [
                  inputContent,
                  {
                    type: 'text',
                    text: 'Transcribe the spoken audio verbatim and return JSON with fields: fullText (string) and sentences (array of {text, startSec, endSec}).',
                  },
                ],
              },
            ] as never),
        ...(isDedicatedTranscribe
          ? {
              generation_config: {
                transcription_config: {
                  mode: { type: 'verbatim' },
                  timestamp_granularities: ['word'],
                  ...(req.language ? { language_codes: [req.language] } : {}),
                },
              } as never,
            }
          : {
              response_format: {
                type: 'text',
                mime_type: 'application/json',
                schema: {
                  type: 'object',
                  properties: {
                    fullText: { type: 'string' },
                    sentences: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          text: { type: 'string' },
                          startSec: { type: 'number' },
                          endSec: { type: 'number' },
                        },
                        required: ['text', 'startSec', 'endSec'],
                      },
                    },
                  },
                  required: ['fullText', 'sentences'],
                },
              },
            }),
        store: false,
      });

      if (interaction.status === 'failed') {
        const detail = interaction.errors?.map((e) => e.message).join('; ') || 'Transcription failed';
        throw new Error(detail);
      }

      if (!isDedicatedTranscribe) {
        const cleaned = (interaction.output_text || '{}')
          .trim()
          .replace(/^```json\s*/i, '')
          .replace(/^```\s*/i, '')
          .replace(/```$/i, '')
          .trim();
        const parsed = JSON.parse(cleaned || '{}') as {
          fullText?: string;
          sentences?: Array<{ text: string; startSec: number; endSec: number }>;
        };
        const sentences = (parsed.sentences ?? []).filter((s) => s.text && s.text.trim());
        const synthesizedWords: Array<{ word: string; startSec: number; endSec: number }> = [];
        for (const s of sentences) {
          const tokens = s.text.trim().split(/\s+/).filter(Boolean);
          const span = Math.max(0.2, s.endSec - s.startSec);
          const step = span / Math.max(1, tokens.length);
          tokens.forEach((w, idx) => {
            const st = Number((s.startSec + idx * step).toFixed(3));
            const en = Number(Math.min(s.endSec, st + step).toFixed(3));
            synthesizedWords.push({ word: w, startSec: st, endSec: en });
          });
        }
        const textOut = parsed.fullText?.trim() || sentences.map((s) => s.text).join(' ').trim();
        if (!textOut) {
          throw new Error(`Model ${model} returned empty audio transcript.`);
        }
        return {
          fullText: textOut,
          words: synthesizedWords,
          sentences,
          model,
          provider: 'gemini',
        };
      }

      const fullText = interaction.output_text ?? '';
      const words: Array<{ word: string; startSec: number; endSec: number }> = [];

      for (const step of interaction.steps ?? []) {
        if (step.type !== 'model_output') continue;
        for (const block of step.content ?? []) {
          if (block.type === 'text') {
            const textBlock = block as {
              text?: string;
              annotations?: Array<{
                start_index?: number;
                end_index?: number;
                start_offset?: string;
                end_offset?: string;
              }>;
            };
            const segmentText = textBlock.text ?? '';
            const buf = Buffer.from(segmentText, 'utf8');
            for (const ann of textBlock.annotations ?? []) {
              if (ann.start_offset || ann.end_offset) {
                const w =
                  ann.start_index !== undefined && ann.end_index !== undefined
                    ? buf.subarray(ann.start_index, ann.end_index).toString('utf8').trim()
                    : '';
                if (w) {
                  words.push({
                    word: w,
                    startSec: parseOffsetSeconds(ann.start_offset),
                    endSec: parseOffsetSeconds(ann.end_offset),
                  });
                }
              }
            }
          }
        }
      }

      const sentences = buildSentencesFromWords(fullText, words);

      return {
        fullText,
        words,
        sentences,
        model,
        provider: 'gemini',
      };
    };

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        run(),
        new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => {
            reject(new Error(`Gemini transcription timeout after 90s on model ${model}.`));
          }, 90_000);
        }),
      ]);
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
  }

  public async generateMusic(apiKey: string, model: string, req: MusicGenRequest): Promise<MusicGenResponse> {
    if (!apiKey.trim()) throw new Error('Missing API key for Gemini.');
    const client = new GoogleGenAI({ apiKey });
    const interaction = await client.interactions.create({
      model,
      input: req.prompt,
      store: false,
    });
    if (interaction.status === 'failed') {
      throw new Error(interaction.errors?.map((e) => e.message).join('; ') || 'Music generation failed');
    }
    const audio = interaction.output_audio;
    if (!audio?.data) {
      throw new Error(`Music model ${model} did not return audio data.`);
    }
    return {
      audioBytes: Buffer.from(audio.data, 'base64'),
      mimeType: audio.mime_type || 'audio/mpeg',
      model,
      provider: 'gemini',
    };
  }
}
