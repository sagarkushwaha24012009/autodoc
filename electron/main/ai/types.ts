import type { ModelCapability, PipelineTaskKey, SmartTaskCategory } from '@shared/types';

export type AiErrorCategory =
  | 'API authentication'
  | 'Quota exhaustion'
  | 'Rate limit'
  | 'Provider outage'
  | 'Network error'
  | 'Invalid response'
  | 'Unsupported feature'
  | 'Spending limit blocked';

export interface ClassifiedError {
  category: AiErrorCategory;
  message: string;
  recommendedAction: string;
  retryable: boolean;
  shouldFallback: boolean;
  statusCode?: number;
}

export function classifyAiError(error: unknown): ClassifiedError {
  const raw = error instanceof Error ? error.message : String(error ?? 'Unknown error');
  const lower = raw.toLowerCase();

  if (lower.includes('spending limit') || lower.includes('paid fallback is disabled')) {
    return {
      category: 'Spending limit blocked',
      message: raw,
      recommendedAction: 'Paid fallback is disabled by policy. Enable paid models or increase max cost per project in AI Models / Settings only if you approve charges.',
      retryable: false,
      shouldFallback: false,
    };
  }

  if (
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('api key') ||
    lower.includes('unauthorized') ||
    lower.includes('permission_denied') ||
    lower.includes('invalid_api_key') ||
    lower.includes('missing api key')
  ) {
    return {
      category: 'API authentication',
      message: raw,
      recommendedAction: 'Check your API key in AI Models or Settings and click Test Connection.',
      retryable: false,
      shouldFallback: false,
      statusCode: 401,
    };
  }

  if (
    lower.includes('quota') ||
    lower.includes('resource_exhausted') ||
    lower.includes('exceeded your current quota') ||
    lower.includes('daily limit')
  ) {
    return {
      category: 'Quota exhaustion',
      message: raw,
      recommendedAction: 'Current model quota is exhausted. Automatic fallback will rotate to another free compatible model if available.',
      retryable: false,
      shouldFallback: true,
      statusCode: 429,
    };
  }

  if (lower.includes('429') || lower.includes('rate limit') || lower.includes('too many requests')) {
    return {
      category: 'Rate limit',
      message: raw,
      recommendedAction: 'Provider rate limit reached. Wait briefly, reduce batch pace, or rotate to a fallback model.',
      retryable: true,
      shouldFallback: true,
      statusCode: 429,
    };
  }

  if (
    lower.includes('500') ||
    lower.includes('502') ||
    lower.includes('503') ||
    lower.includes('504') ||
    lower.includes('overloaded') ||
    lower.includes('unavailable')
  ) {
    return {
      category: 'Provider outage',
      message: raw,
      recommendedAction: 'Upstream AI service is temporarily unavailable. Retry or let fallback switch models.',
      retryable: true,
      shouldFallback: true,
      statusCode: 503,
    };
  }

  if (
    lower.includes('timeout') ||
    lower.includes('econnreset') ||
    lower.includes('enotfound') ||
    lower.includes('fetch failed') ||
    lower.includes('network')
  ) {
    return {
      category: 'Network error',
      message: raw,
      recommendedAction: 'Check internet connectivity and retry.',
      retryable: true,
      shouldFallback: true,
    };
  }

  if (
    lower.includes('not found') ||
    lower.includes('unsupported') ||
    lower.includes('does not support') ||
    lower.includes('invalid argument') ||
    lower.includes('voice')
  ) {
    return {
      category: 'Unsupported feature',
      message: raw,
      recommendedAction: 'The selected model or tier does not support this feature or voice. Inspect the error and pick a supported option.',
      retryable: false,
      shouldFallback: true,
      statusCode: 400,
    };
  }

  return {
    category: 'Invalid response',
    message: raw,
    recommendedAction: 'Review the stage logs and retry the failed step.',
    retryable: true,
    shouldFallback: true,
  };
}

export interface TextGenRequest {
  systemInstruction?: string;
  prompt: string;
  jsonSchema?: Record<string, unknown>;
  useGoogleSearch?: boolean;
  useUrlContext?: boolean;
  thinkingLevel?: 'low' | 'medium' | 'high';
  maxOutputTokens?: number;
  hasImages?: boolean;
  images?: Array<{ mimeType: string; base64Data: string }>;
}

export interface TextGenResponse {
  text: string;
  model: string;
  provider: string;
  inputTokens: number;
  outputTokens: number;
  sources: Array<{ title: string; url: string }>;
}

export interface ImageGenRequest {
  prompt: string;
  aspectRatio: '16:9' | '9:16' | '1:1' | '4:3';
  imageSize: '1K' | '2K';
  referenceImages?: Array<{ mimeType: string; base64Data: string; label?: string }>;
}

export interface ImageGenResponse {
  imageBytes: Buffer;
  mimeType: string;
  model: string;
  provider: string;
}

export interface TtsGenRequest {
  text: string;
  voiceName: string;
  styleInstructions: string;
  language: string;
}

export interface TtsGenResponse {
  audioBytes: Buffer;
  mimeType: string;
  model: string;
  provider: string;
  voiceUsed: string;
}

export interface TranscribeRequest {
  audioFilePath: string;
  mimeType: string;
  language?: string;
}

export interface TranscribeResponse {
  fullText: string;
  words: Array<{ word: string; startSec: number; endSec: number }>;
  sentences: Array<{ text: string; startSec: number; endSec: number }>;
  model: string;
  provider: string;
}

export interface MusicGenRequest {
  prompt: string;
}

export interface MusicGenResponse {
  audioBytes: Buffer;
  mimeType: string;
  model: string;
  provider: string;
}

export interface AiExecutionContext {
  projectId: string | null;
  taskName: string;
  taskKey?: PipelineTaskKey;
  capability: ModelCapability;
  preferredModel?: string;
  taskOverride?: SmartTaskCategory;
  allowPaidFallback: boolean;
  maxCostPerProjectUsd: number;
  currentProjectCostUsd: number;
  automaticFallback: boolean;
}
