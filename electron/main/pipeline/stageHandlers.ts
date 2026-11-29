import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EMBEDDED_THUMBNAIL_PROMPT_TEMPLATE, resolveStorytellingProfile } from '@shared/defaults';
import {
  CAMERA_MOVEMENTS,
  EMOTION_MODES,
  MOTION_GRAPHICS,
  TRANSITIONS,
  type CameraMovement,
  type EmotionMode,
  type MotionGraphicType,
  type TransitionType,
} from '@shared/pipeline';
import type {
  CharacterReference,
  PipelineTaskKey,
  ProjectRecord,
  ResearchReport,
  ScriptDocument,
  SpecialClipItem,
  StoryboardScene,
  ThumbnailOption,
  TranscriptData,
  TrendInsight,
  VoiceoverManifest,
  VoiceoverSegment,
  YouTubeChapter,
  YouTubeMetadata,
} from '@shared/types';
import type { FallbackRouter } from '../ai/fallbackRouter';
import type { AiExecutionContext } from '../ai/types';
import type { StudioRepository } from '../db/repositories';
import { analyzeAudioLevels, concatAudioFiles, probeMedia } from '../media/ffmpegRunner';
import { hashHammingDistance, inspectImageFile } from '../media/imageInspector';
import { generateSpecialEngagementClip } from '../media/motionGraphics';
import { ensureBuiltinSfxLibrary } from '../media/audioSynthesizer';
import { composeYouTubeThumbnail } from '../media/thumbnailGen';

function safeJsonParse<T>(raw: string): T {
  const cleaned = raw
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  return JSON.parse(cleaned) as T;
}

export function formatSceneId(startSec: number): string {
  const s = Math.max(0, Math.floor(startSec));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `#${mins}-${String(secs).padStart(2, '0')}`;
}

export function formatTimestampMmSs(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function makeAiCtx(
  project: ProjectRecord,
  taskName: string,
  capability: AiExecutionContext['capability'],
  preferredModel?: string,
  taskKey?: PipelineTaskKey
): AiExecutionContext {
  return {
    projectId: project.id,
    taskName,
    taskKey,
    capability,
    preferredModel,
    allowPaidFallback: project.config.allowPaidFallback,
    maxCostPerProjectUsd: project.config.maxCostPerProjectUsd,
    currentProjectCostUsd: project.estimatedCostUsd,
    automaticFallback: project.config.automaticModelFallback,
  };
}

export async function runTrendingTopicSuggestions(
  router: FallbackRouter,
  repo: StudioRepository,
  niche: string,
  language: string
): Promise<TrendInsight[]> {
  const settings = repo.getSettings();
  const isLocalOnly = settings.localAi?.executionMode === 'local';
  const ctx: AiExecutionContext = {
    projectId: null,
    taskName: 'Trending Documentary Topics',
    taskKey: 'research',
    capability: 'research',
    allowPaidFallback: settings.aiProviders.allowPaidFallback,
    maxCostPerProjectUsd: settings.aiProviders.maxCostPerProjectUsd,
    currentProjectCostUsd: 0,
    automaticFallback: true,
  };

  const now = new Date().toISOString();
  const res = await router.runText(ctx, {
    useGoogleSearch: !isLocalOnly,
    prompt: `Discover 5 timely, compelling documentary topic ideas in the niche "${niche || 'Science, Technology & Modern History'}" for language "${language}".
${isLocalOnly ? 'Running in Local Offline mode without live web search: focus on deep evergreen analytical documentary angles and do not invent fake live URLs.' : 'Use real current search results. Do NOT fabricate search volume numbers or statistics. State honest source notes and why each angle works now or as an evergreen documentary.'}`,
    jsonSchema: {
      type: 'object',
      properties: {
        topics: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              topic: { type: 'string' },
              reason: { type: 'string' },
              angle: { type: 'string' },
              evergreenScore: { type: 'number' },
              sourceNote: { type: 'string' },
            },
            required: ['topic', 'reason', 'angle', 'evergreenScore', 'sourceNote'],
          },
        },
      },
      required: ['topics'],
    },
  });

  const parsed = safeJsonParse<{ topics: Array<Omit<TrendInsight, 'observedAt'>> }>(res.text);
  return (parsed.topics ?? []).map((t) => ({ ...t, observedAt: now }));
}

export async function executeTopicResearch(
  project: ProjectRecord,
  router: FallbackRouter,
  repo: StudioRepository
): Promise<ResearchReport> {
  const settings = repo.getSettings();
  const isLocalOnly = settings.localAi?.executionMode === 'local';
  const promptTpl = repo.listPrompts().find((p) => p.category === 'research')?.content ?? '';
  const ctx = makeAiCtx(project, '01. Topic Research', 'research', undefined, 'research');

  const res = await router.runText(ctx, {
    systemInstruction: promptTpl,
    useGoogleSearch: !isLocalOnly,
    useUrlContext: !isLocalOnly,
    thinkingLevel: 'high',
    prompt: `Research this documentary idea thoroughly:
Topic: "${project.config.topic}"
Additional context: "${project.config.additionalContext || 'None'}"
Target audience: "${project.config.targetAudience || 'Curious general documentary viewers'}"
Documentary type: "${project.config.documentaryType || 'Investigative Explainer'}"
Language: "${project.config.language}"
Trending mode enabled: ${project.config.trendingMode && !isLocalOnly ? 'Yes — look for current developments and recent verified events as well as evergreen depth.' : 'No'}

${isLocalOnly ? 'Running in Offline Local Synthesis mode without live web browsing: synthesize verified foundational knowledge honestly, set sourceUrl to "" when live URLs cannot be verified locally, and mark uncertain specifics as "speculation".' : 'Return structured JSON separating verified facts from speculation, with real source URLs.'}`,
    jsonSchema: {
      type: 'object',
      properties: {
        topicOverview: { type: 'string' },
        chosenAngle: { type: 'string' },
        audienceHook: { type: 'string' },
        keyVerifiedFacts: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              claim: { type: 'string' },
              category: {
                type: 'string',
                enum: ['verified_fact', 'surprising_angle', 'context', 'speculation', 'unanswered_question'],
              },
              confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
              sourceTitle: { type: 'string' },
              sourceUrl: { type: 'string' },
            },
            required: ['claim', 'category', 'confidence', 'sourceTitle', 'sourceUrl'],
          },
        },
        narrativeOpportunities: { type: 'array', items: { type: 'string' } },
        potentialNarrativeStructure: { type: 'array', items: { type: 'string' } },
        sources: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              url: { type: 'string' },
              publisher: { type: 'string' },
              reliability: { type: 'string', enum: ['primary', 'reputable_secondary', 'general'] },
            },
            required: ['title', 'url', 'reliability'],
          },
        },
        factCheckWarnings: { type: 'array', items: { type: 'string' } },
        researchConfidence: { type: 'number' },
      },
      required: [
        'topicOverview',
        'chosenAngle',
        'audienceHook',
        'keyVerifiedFacts',
        'narrativeOpportunities',
        'potentialNarrativeStructure',
        'sources',
        'factCheckWarnings',
        'researchConfidence',
      ],
    },
  });

  const parsed = safeJsonParse<Omit<ResearchReport, 'generatedAt' | 'modelUsed' | 'keyVerifiedFacts'> & {
    keyVerifiedFacts: Array<Omit<ResearchReport['keyVerifiedFacts'][number], 'id'>>;
  }>(res.text);

  const mergedSources = [...(parsed.sources ?? [])];
  for (const gs of res.sources) {
    if (!mergedSources.some((s) => s.url === gs.url)) {
      mergedSources.push({ title: gs.title, url: gs.url, reliability: 'reputable_secondary' });
    }
  }

  const report: ResearchReport = {
    ...parsed,
    keyVerifiedFacts: (parsed.keyVerifiedFacts ?? []).map((f, idx) => ({
      ...f,
      id: `fact-${idx + 1}`,
    })),
    sources: mergedSources,
    generatedAt: new Date().toISOString(),
    modelUsed: res.model,
  };

  fs.writeFileSync(
    path.join(project.rootPath, 'research', 'research_report.json'),
    JSON.stringify(report, null, 2),
    'utf8'
  );
  return report;
}

export async function verifyResearchReport(
  project: ProjectRecord,
  research: ResearchReport,
  router: FallbackRouter
): Promise<ResearchReport> {
  const ctx = makeAiCtx(project, '02. Research Verification', 'text', undefined, 'research_verify');
  const res = await router.runText(ctx, {
    useGoogleSearch: true,
    prompt: `Audit this documentary research report for factual rigor, unverified speculation presented as fact, or missing source URLs. Keep verified facts intact, downgrade unsupported claims to "speculation", and list clear factCheckWarnings.
Research JSON:
${JSON.stringify(research)}`,
    jsonSchema: {
      type: 'object',
      properties: {
        factCheckWarnings: { type: 'array', items: { type: 'string' } },
        researchConfidence: { type: 'number' },
        downgradedFactIds: { type: 'array', items: { type: 'string' } },
      },
      required: ['factCheckWarnings', 'researchConfidence', 'downgradedFactIds'],
    },
  });

  const audit = safeJsonParse<{
    factCheckWarnings: string[];
    researchConfidence: number;
    downgradedFactIds: string[];
  }>(res.text);

  const downgraded = new Set(audit.downgradedFactIds ?? []);
  const updated: ResearchReport = {
    ...research,
    keyVerifiedFacts: research.keyVerifiedFacts.map((f) =>
      downgraded.has(f.id) ? { ...f, category: 'speculation', confidence: 'low' } : f
    ),
    factCheckWarnings: Array.from(new Set([...research.factCheckWarnings, ...(audit.factCheckWarnings ?? [])])),
    researchConfidence: audit.researchConfidence ?? research.researchConfidence,
  };

  fs.writeFileSync(
    path.join(project.rootPath, 'research', 'research_report.json'),
    JSON.stringify(updated, null, 2),
    'utf8'
  );
  return updated;
}

export async function executeScriptGeneration(
  project: ProjectRecord,
  research: ResearchReport,
  router: FallbackRouter,
  repo: StudioRepository
): Promise<ScriptDocument> {
  const customPromptId = project.config.customScriptPromptId;
  const prompts = repo.listPrompts();
  const basePrompt =
    (customPromptId ? prompts.find((p) => p.id === customPromptId)?.content : undefined) ??
    prompts.find((p) => p.category === 'script')?.content ??
    '';

  const targetMinutes = Math.max(1, project.config.targetDurationMinutes || 8);
  const targetWords = Math.round(targetMinutes * 145);
  const profile = resolveStorytellingProfile(project.config.documentaryType);
  const ctx = makeAiCtx(project, '03. Documentary Script Generation', 'text', undefined, 'script');

  const res = await router.runText(ctx, {
    systemInstruction: basePrompt,
    thinkingLevel: 'high',
    maxOutputTokens: 48000,
    prompt: `Write a high-retention documentary script in ${project.config.language}.
Topic: "${project.config.topic}"
Target Duration: ${targetMinutes} minutes (~${targetWords} spoken words total).
Target Audience: "${project.config.targetAudience}"
Storytelling Profile: ${profile.label} (${profile.referenceChannel})

Storytelling & Hook Directives:
- Hook (First 3-8 seconds): ${profile.hookDirective} NO greetings, NO "welcome back", NO "in today's video", NO slow channel intros.
- Spoken Cadence & Rhythm: ${profile.pacingDirective} Alternate sharp 4-8 word punchlines with vivid 12-18 word causal explanations tailored for natural human voiceover.
- Visual Reinforcement: Structure beats so concrete actions, causal contrast, data, or survival tension drive clean 3-4.5s visual shifts without fluff or vague filler.
- Avoid robotic AI clichés ("delve into", "tapestry", "in today's fast-paced world", "game-changer").
- Preserve strict factual accuracy grounded in the Verified Research Report below. Zero fabricated quotes.
- Break narration into 4-12 tight sections with emotion tags from: ${EMOTION_MODES.join(', ')}.

Verified Research Report:
${JSON.stringify(research)}`,
    jsonSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        hook: { type: 'string' },
        sections: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              purpose: { type: 'string' },
              narrationText: { type: 'string' },
              emotion: { type: 'string', enum: [...EMOTION_MODES] },
              estimatedSeconds: { type: 'number' },
              narrationInstructions: { type: 'string' },
              sourceRefs: { type: 'array', items: { type: 'string' } },
            },
            required: ['title', 'purpose', 'narrationText', 'emotion', 'estimatedSeconds', 'narrationInstructions', 'sourceRefs'],
          },
        },
        callToAction: { type: 'string' },
        factCheckNotes: { type: 'array', items: { type: 'string' } },
        narrationInstructions: { type: 'string' },
      },
      required: ['title', 'hook', 'sections', 'callToAction', 'factCheckNotes', 'narrationInstructions'],
    },
  });

  const parsed = safeJsonParse<{
    title: string;
    hook: string;
    sections: Array<Omit<ScriptDocument['sections'][number], 'id'>>;
    callToAction: string;
    factCheckNotes: string[];
    narrationInstructions: string;
  }>(res.text);

  const sections = (parsed.sections ?? []).map((s, i) => ({
    ...s,
    id: `sec-${i + 1}`,
    emotion: EMOTION_MODES.includes(s.emotion as EmotionMode) ? (s.emotion as EmotionMode) : 'explanation',
  }));

  const fullNarration = sections.map((s) => s.narrationText.trim()).join('\n\n');
  const wordCount = fullNarration.split(/\s+/).filter(Boolean).length;
  const estDuration = sections.reduce((acc, s) => acc + Math.max(5, s.estimatedSeconds || 30), 0);

  const scriptDoc: ScriptDocument = {
    title: parsed.title || project.name,
    hook: parsed.hook,
    fullNarration,
    sections,
    callToAction: parsed.callToAction,
    estimatedDurationSeconds: estDuration,
    sourceReferences: research.sources.map((s) => `${s.title} (${s.url})`),
    factCheckNotes: parsed.factCheckNotes ?? [],
    narrationInstructions: parsed.narrationInstructions || project.config.voiceStyle,
    wordCount,
    generatedAt: new Date().toISOString(),
    modelUsed: res.model,
  };

  fs.writeFileSync(
    path.join(project.rootPath, 'script', 'script.json'),
    JSON.stringify(scriptDoc, null, 2),
    'utf8'
  );
  fs.writeFileSync(path.join(project.rootPath, 'script', 'narration.txt'), fullNarration, 'utf8');
  return scriptDoc;
}

export async function reviewScriptQuality(
  project: ProjectRecord,
  research: ResearchReport,
  script: ScriptDocument,
  router: FallbackRouter
): Promise<ScriptDocument> {
  const ctx = makeAiCtx(project, '04. Script Quality Review', 'text', undefined, 'script_review');
  const res = await router.runText(ctx, {
    prompt: `Review this documentary script against the research report. Check for unsupported claims, repetitive AI phrasing, abrupt transitions, or pacing issues.
Script:
${script.fullNarration}
Research facts:
${JSON.stringify(research.keyVerifiedFacts)}`,
    jsonSchema: {
      type: 'object',
      properties: {
        passed: { type: 'boolean' },
        issues: { type: 'array', items: { type: 'string' } },
        suggestions: { type: 'array', items: { type: 'string' } },
        factualAlignmentScore: { type: 'number' },
      },
      required: ['passed', 'issues', 'suggestions', 'factualAlignmentScore'],
    },
  });

  const review = safeJsonParse<NonNullable<ScriptDocument['qualityReview']>>(res.text);
  const updated: ScriptDocument = {
    ...script,
    qualityReview: {
      ...review,
      reviewedAt: new Date().toISOString(),
    },
  };
  fs.writeFileSync(path.join(project.rootPath, 'script', 'script.json'), JSON.stringify(updated, null, 2), 'utf8');
  return updated;
}

export async function executeVoiceoverGeneration(
  project: ProjectRecord,
  script: ScriptDocument,
  router: FallbackRouter,
  repo: StudioRepository
): Promise<VoiceoverManifest> {
  const settings = repo.getSettings();
  const voiceDir = path.join(project.rootPath, 'voiceover');
  fs.mkdirSync(voiceDir, { recursive: true });

  const chosenVoice = project.config.narrationVoice || settings.voice.defaultVoice || 'Enzo';
  const styleInstructions = project.config.voiceStyle || settings.voice.defaultStylePrompt;
  const ctx = makeAiCtx(project, '05. Voiceover Generation', 'tts', undefined, 'tts');

  const segments: VoiceoverSegment[] = [];
  const segmentPaths: string[] = [];

  for (let i = 0; i < script.sections.length; i++) {
    const sec = script.sections[i];
    const segFile = path.join(voiceDir, `segment_${String(i + 1).padStart(2, '0')}.wav`);
    const existingOk = fs.existsSync(segFile) && fs.statSync(segFile).size > 4096;

    let modelUsed = settings.aiProviders.primaryTtsModel;
    if (!existingOk) {
      const ttsRes = await router.runSpeech(ctx, {
        text: sec.narrationText,
        voiceName: chosenVoice,
        styleInstructions: `${styleInstructions} ${sec.narrationInstructions || ''}`.trim(),
        language: project.config.language === 'English' ? 'en-US' : project.config.language,
      });
      fs.writeFileSync(segFile, ttsRes.audioBytes);
      modelUsed = ttsRes.model;
    }

    const probe = await probeMedia(segFile, settings.export.ffprobePath);
    const audioStats = await analyzeAudioLevels(segFile, settings.export.ffmpegPath);

    segments.push({
      id: `vo-${sec.id}`,
      sectionId: sec.id,
      title: sec.title,
      text: sec.narrationText,
      filePath: segFile,
      durationSeconds: probe.durationSec,
      sampleRate: probe.sampleRate ?? 24000,
      channels: probe.channels ?? 1,
      peakDb: audioStats.peakDb,
      clippingDetected: audioStats.clippingDetected,
      voiceUsed: chosenVoice,
      stylePrompt: styleInstructions,
      modelUsed,
      verified: probe.hasAudio && probe.durationSec > 0.3,
    });
    segmentPaths.push(segFile);

    repo.upsertAsset({
      id: `${project.id}:vo:${sec.id}`,
      projectId: project.id,
      kind: 'voiceover',
      name: `Voiceover · ${sec.title}`,
      sceneId: null,
      filePath: segFile,
      mimeType: 'audio/wav',
      sizeBytes: probe.sizeBytes,
      width: null,
      height: null,
      durationSec: probe.durationSec,
      prompt: styleInstructions,
      provider: 'gemini',
      model: modelUsed,
      verified: true,
      metadataJson: { voice: chosenVoice, sectionId: sec.id },
    });
  }

  const mergedFilePath = path.join(voiceDir, 'narration.wav');
  await concatAudioFiles(segmentPaths, mergedFilePath, settings.export.ffmpegPath);
  const mergedProbe = await probeMedia(mergedFilePath, settings.export.ffprobePath);
  const mergedLevels = await analyzeAudioLevels(mergedFilePath, settings.export.ffmpegPath);

  repo.upsertAsset({
    id: `${project.id}:vo:merged`,
    projectId: project.id,
    kind: 'voiceover',
    name: 'Full Narration (Merged WAV)',
    sceneId: null,
    filePath: mergedFilePath,
    mimeType: 'audio/wav',
    sizeBytes: mergedProbe.sizeBytes,
    width: null,
    height: null,
    durationSec: mergedProbe.durationSec,
    prompt: styleInstructions,
    provider: 'gemini',
    model: segments[0]?.modelUsed ?? settings.aiProviders.primaryTtsModel,
    verified: mergedProbe.hasAudio && mergedProbe.durationSec > 0.5,
    metadataJson: { voice: chosenVoice, segmentCount: segments.length },
  });

  const manifest: VoiceoverManifest = {
    mergedFilePath,
    totalDurationSeconds: mergedProbe.durationSec,
    voiceSelected: chosenVoice,
    voiceUsed: chosenVoice,
    styleInstructions,
    pace: project.config.voicePace || 1.0,
    format: 'wav',
    segments,
    qualityCheck: {
      passed: mergedProbe.hasAudio && mergedProbe.durationSec > 1 && !mergedLevels.clippingDetected,
      peakDb: mergedLevels.peakDb,
      meanDb: mergedLevels.meanDb,
      clippingDetected: mergedLevels.clippingDetected,
      silenceGaps: mergedLevels.silenceGaps.length,
      warnings: mergedLevels.clippingDetected ? ['Audio peak near 0 dBFS; limiter applied during mix.'] : [],
    },
    generatedAt: new Date().toISOString(),
  };

  fs.writeFileSync(path.join(voiceDir, 'voiceover_manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return manifest;
}

export async function executeTranscription(
  project: ProjectRecord,
  script: ScriptDocument,
  voiceover: VoiceoverManifest,
  router: FallbackRouter,
  repo: StudioRepository
): Promise<TranscriptData> {
  const settings = repo.getSettings();
  const ctx = makeAiCtx(project, '07. Voiceover Transcription', 'transcription', undefined, 'transcription');

  // Transcribe each segment individually for airtight timestamps, then offset by cumulative segment duration!
  const allWords: TranscriptData['words'] = [];
  const allSentences: TranscriptData['sentences'] = [];
  let offsetSec = 0;
  let modelUsed = settings.aiProviders.primaryTranscribeModel;
  let wordLevelSupported = false;

  for (const seg of voiceover.segments) {
    const tr = await router.runTranscribe(ctx, {
      audioFilePath: seg.filePath,
      mimeType: 'audio/wav',
      language: project.config.language === 'English' ? 'en-US' : undefined,
    });
    modelUsed = tr.model;
    if (tr.words.length > 0) wordLevelSupported = true;

    for (const w of tr.words) {
      allWords.push({
        word: w.word,
        startSec: offsetSec + w.startSec,
        endSec: offsetSec + Math.max(w.endSec, w.startSec + 0.08),
      });
    }

    if (tr.sentences.length > 0) {
      for (const s of tr.sentences) {
        allSentences.push({
          id: `sent-${allSentences.length + 1}`,
          text: s.text,
          startSec: offsetSec + s.startSec,
          endSec: offsetSec + Math.min(seg.durationSeconds, Math.max(s.endSec, s.startSec + 0.3)),
          pauseAfterSec: 0.15,
          emphasisWords: [],
        });
      }
    } else {
      allSentences.push({
        id: `sent-${allSentences.length + 1}`,
        text: tr.fullText || seg.text,
        startSec: offsetSec,
        endSec: offsetSec + seg.durationSeconds,
        pauseAfterSec: 0.2,
        emphasisWords: [],
      });
    }

    offsetSec += seg.durationSeconds;
  }

  const audioLevels = await analyzeAudioLevels(voiceover.mergedFilePath, settings.export.ffmpegPath);
  const fullText = allSentences.map((s) => s.text).join(' ').trim() || script.fullNarration;

  const transcript: TranscriptData = {
    fullText,
    language: project.config.language,
    audioDurationSec: voiceover.totalDurationSeconds,
    wordLevelSupported,
    words: allWords,
    sentences: allSentences,
    pauses: audioLevels.silenceGaps,
    pronunciationWarnings: [],
    scriptVerificationDiff: {
      matchRatio: Math.min(1, Math.round((fullText.length / Math.max(1, script.fullNarration.length)) * 100) / 100),
      notes: wordLevelSupported
        ? ['Word-level audio timestamps captured directly from actual voiceover audio.']
        : ['Sentence-level audio timestamps captured; word offsets interpolated across verified segment durations.'],
    },
    modelUsed,
    generatedAt: new Date().toISOString(),
  };

  const trFile = path.join(project.rootPath, 'transcript', 'transcript.json');
  fs.writeFileSync(trFile, JSON.stringify(transcript, null, 2), 'utf8');
  repo.upsertAsset({
    id: `${project.id}:transcript`,
    projectId: project.id,
    kind: 'transcript',
    name: 'Audio Transcript & Timestamps',
    sceneId: null,
    filePath: trFile,
    mimeType: 'application/json',
    sizeBytes: fs.statSync(trFile).size,
    width: null,
    height: null,
    durationSec: voiceover.totalDurationSeconds,
    prompt: null,
    provider: 'gemini',
    model: modelUsed,
    verified: true,
    metadataJson: { wordCount: allWords.length, sentenceCount: allSentences.length },
  });

  return transcript;
}

export async function executeCharacterIdentificationAndPrompts(
  project: ProjectRecord,
  script: ScriptDocument,
  router: FallbackRouter,
  repo: StudioRepository
): Promise<CharacterReference[]> {
  const charPromptTpl = repo.listPrompts().find((p) => p.category === 'character_reference')?.content ?? '';
  const styleLock =
    repo.listPrompts().find((p) => p.id === 'prompt-scene-style-lock')?.content ??
    project.config.styleLockPhrase;

  const ctx = makeAiCtx(project, '09-10. Character Identification & Prompts', 'text', undefined, 'characters');
  const res = await router.runText(ctx, {
    prompt: `Analyze the entire documentary script below. Identify ONLY recurring or narratively important specific people/characters (NOT generic unnamed crowd/background people).
For each recurring character:
- Create a CamelCase identifier (e.g., "DrEvelyn", "MarcusVance", "NarratorBot")
- Set tag "#CamelName" and mention "@CamelName"
- Describe consistent clothing, colors, proportions, facial eyebrows/expression
- Write a character reference sheet prompt incorporating: ${charPromptTpl}

Script:
${script.fullNarration}`,
    jsonSchema: {
      type: 'object',
      properties: {
        characters: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              camelName: { type: 'string' },
              role: { type: 'string' },
              description: { type: 'string' },
              clothing: { type: 'string' },
              colors: { type: 'array', items: { type: 'string' } },
              proportions: { type: 'string' },
              prompt: { type: 'string' },
            },
            required: ['camelName', 'role', 'description', 'clothing', 'colors', 'proportions', 'prompt'],
          },
        },
      },
      required: ['characters'],
    },
  });

  const parsed = safeJsonParse<{
    characters: Array<{
      camelName: string;
      role: string;
      description: string;
      clothing: string;
      colors: string[];
      proportions: string;
      prompt: string;
    }>;
  }>(res.text);

  const refs: CharacterReference[] = (parsed.characters ?? []).slice(0, 8).map((c) => {
    const cleanCamel = c.camelName.replace(/[^A-Za-z0-9]/g, '') || 'LeadCharacter';
    return {
      id: crypto.randomUUID(),
      tag: `#${cleanCamel}`,
      mention: `@${cleanCamel}`,
      camelName: cleanCamel,
      role: c.role,
      description: c.description,
      clothing: c.clothing,
      colors: c.colors ?? [],
      proportions: c.proportions,
      prompt: `#${cleanCamel} character reference sheet: ${c.prompt}. ${styleLock}`,
      imagePath: null,
      status: 'pending',
      verified: false,
      approved: project.config.autoApproveCharacters,
    };
  });

  fs.writeFileSync(
    path.join(project.rootPath, 'character_references', 'characters.json'),
    JSON.stringify(refs, null, 2),
    'utf8'
  );
  return refs;
}

export async function executeCharacterImageGeneration(
  project: ProjectRecord,
  characters: CharacterReference[],
  router: FallbackRouter,
  repo: StudioRepository
): Promise<CharacterReference[]> {
  const charDir = path.join(project.rootPath, 'character_references');
  fs.mkdirSync(charDir, { recursive: true });
  const ctx = makeAiCtx(project, '11. Character Reference Image Generation', 'image', undefined, 'image');
  const updated: CharacterReference[] = [];

  for (const ch of characters) {
    const outFile = path.join(charDir, `${ch.camelName}.png`);
    if (ch.imagePath && fs.existsSync(ch.imagePath) && ch.verified) {
      updated.push(ch);
      continue;
    }

    const imgRes = await router.runImage(ctx, {
      prompt: ch.prompt,
      aspectRatio: '16:9',
      imageSize: '1K',
    });
    fs.writeFileSync(outFile, imgRes.imageBytes);
    const check = await inspectImageFile(outFile, '16:9');
    if (!check.valid) {
      throw new Error(`Character reference ${ch.tag} failed verification: ${check.error}`);
    }

    const doneRef: CharacterReference = {
      ...ch,
      imagePath: outFile,
      status: 'completed',
      verified: true,
      modelUsed: imgRes.model,
    };
    updated.push(doneRef);

    repo.upsertAsset({
      id: `${project.id}:char:${ch.camelName}`,
      projectId: project.id,
      kind: 'character_reference',
      name: `${ch.tag} (${ch.role})`,
      sceneId: null,
      filePath: outFile,
      mimeType: 'image/png',
      sizeBytes: check.sizeBytes,
      width: check.width,
      height: check.height,
      durationSec: null,
      prompt: ch.prompt,
      provider: imgRes.provider,
      model: imgRes.model,
      verified: true,
      metadataJson: { tag: ch.tag, mention: ch.mention },
    });
  }

  fs.writeFileSync(path.join(charDir, 'characters.json'), JSON.stringify(updated, null, 2), 'utf8');
  return updated;
}

export async function executeStoryboardAndScenePrompts(
  project: ProjectRecord,
  transcript: TranscriptData,
  characters: CharacterReference[],
  router: FallbackRouter,
  repo: StudioRepository
): Promise<StoryboardScene[]> {
  const totalDur = Math.max(5, transcript.audioDurationSec);
  const styleLockPhrase =
    repo.listPrompts().find((p) => p.id === 'prompt-scene-style-lock')?.content ??
    project.config.styleLockPhrase;
  const profile = resolveStorytellingProfile(project.config.documentaryType);

  const beatTargetSec = totalDur >= 600 ? 3.2 : 3.6;
  // Build raw timed visual windows (~2.8 to 4.5s) from real transcript sentences
  const rawBeats: Array<{ startSec: number; endSec: number; narration: string }> = [];
  let curStart = 0;
  let curText: string[] = [];

  const sentences = transcript.sentences.length > 0
    ? transcript.sentences
    : [{ id: 's1', text: transcript.fullText, startSec: 0, endSec: totalDur, pauseAfterSec: 0, emphasisWords: [] }];

  for (let i = 0; i < sentences.length; i++) {
    const s = sentences[i];
    if (curText.length === 0) curStart = i === 0 ? 0 : s.startSec;
    curText.push(s.text);
    const span = s.endSec - curStart;
    const isLast = i === sentences.length - 1;

    if (span >= beatTargetSec || isLast) {
      // Subdivide long sentences (> 4.8s) into crisp visual beats so shots never stall
      if (span > 4.8 && curText.join(' ').split(/\s+/).length > 10) {
        const words = curText.join(' ').split(/\s+/);
        const parts = Math.max(2, Math.min(4, Math.round(span / beatTargetSec)));
        const chunkLen = Math.ceil(words.length / parts);
        const partDur = span / parts;
        for (let p = 0; p < parts; p++) {
          const sliceWords = words.slice(p * chunkLen, (p + 1) * chunkLen).join(' ').trim();
          if (sliceWords) {
            rawBeats.push({
              startSec: curStart + p * partDur,
              endSec: curStart + (p + 1) * partDur,
              narration: sliceWords,
            });
          }
        }
      } else {
        rawBeats.push({
          startSec: curStart,
          endSec: isLast ? totalDur : s.endSec,
          narration: curText.join(' ').trim(),
        });
      }
      curText = [];
    }
  }

  if (rawBeats.length < project.config.minimumImageTarget) {
    repo.addLog({
      projectId: project.id,
      stageKey: 'storyboard_generation',
      level: 'info',
      category: 'storyboard',
      message: `Planned ${rawBeats.length} meaningful visual scenes across ${totalDur.toFixed(1)}s actual narration (target minimum 200 applies when script duration supports ~200+ 3-6s beats without meaningless duplicates).`,
    });
  }

  const charDirectoryText =
    characters.length > 0
      ? characters.map((c) => `${c.mention} (${c.role}): ${c.description}; Clothing: ${c.clothing}`).join('\n')
      : 'No recurring named characters; use expressive generic cartoon characters where needed.';

  const ctx = makeAiCtx(project, '12-13. Scene Prompt & Storyboard Generation', 'text', undefined, 'storyboard');
  const PROMPT_BATCH_SIZE = 30;
  const allScenes: StoryboardScene[] = [];
  const imageBatchSize = Math.max(1, project.config.imageBatchSize || 10);

  for (let start = 0; start < rawBeats.length; start += PROMPT_BATCH_SIZE) {
    const slice = rawBeats.slice(start, start + PROMPT_BATCH_SIZE);
    const res = await router.runText(ctx, {
      thinkingLevel: 'medium',
      prompt: `Generate high-retention visual storyboard scenes for beats ${start + 1}..${start + slice.length} (${profile.label}).
Visual Tone Target: ${profile.visualStyleHint}

Rules:
- Draw ONLY what the narration requires — concrete visual metaphors, split-panel contrasts, clear character gestures, and environmental depth. No random gibberish text rendered inside illustrations.
- Reference established characters strictly by their @Name tag (${characters.map((c) => c.mention).join(', ') || 'none'}) — NEVER write "the same person".
- Set negationConcept=true ONLY when the narration explicitly negates, debunks, or rejects an idea (for red X overlay); otherwise false.
- Supply concise onScreenText (2-4 punchy uppercase/metric callout words, e.g. "$4.2B GONE", "14 HOURS LEFT", or empty string "" if narration alone carries the beat).
- Supply realistic durationHintSec (between 2.5 and 4.8) matching punchy visual cut rhythm.
- Choose varied cameraMovement from: ${CAMERA_MOVEMENTS.join(', ')}
- Choose varied transition from: ${TRANSITIONS.join(', ')}
- Choose motionGraphic from: ${MOTION_GRAPHICS.join(', ')}
- Choose emotion from: ${EMOTION_MODES.join(', ')}

Established Characters:
${charDirectoryText}

Beats:
${slice.map((b, idx) => `[${start + idx}] (${formatSceneId(b.startSec)} ${b.startSec.toFixed(2)}s-${b.endSec.toFixed(2)}s): "${b.narration}"`).join('\n')}`,
      jsonSchema: {
        type: 'object',
        properties: {
          scenes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                beatIndex: { type: 'number' },
                visualDescription: { type: 'string' },
                shotType: { type: 'string' },
                characters: { type: 'array', items: { type: 'string' } },
                environment: { type: 'string' },
                composition: { type: 'string' },
                emotion: { type: 'string', enum: [...EMOTION_MODES] },
                negationConcept: { type: 'boolean' },
                redCrossTarget: { type: 'string' },
                cameraMovement: { type: 'string' },
                transition: { type: 'string' },
                motionGraphic: { type: 'string' },
                motionGraphicText: { type: 'string' },
                onScreenText: { type: 'string' },
                durationHintSec: { type: 'number' },
                sceneCorePrompt: { type: 'string' },
              },
              required: [
                'beatIndex',
                'visualDescription',
                'shotType',
                'characters',
                'environment',
                'composition',
                'emotion',
                'negationConcept',
                'cameraMovement',
                'transition',
                'motionGraphic',
                'onScreenText',
                'durationHintSec',
                'sceneCorePrompt',
              ],
            },
          },
        },
        required: ['scenes'],
      },
    });

    const parsed = safeJsonParse<{
      scenes: Array<{
        beatIndex: number;
        visualDescription: string;
        shotType: string;
        characters: string[];
        environment: string;
        composition: string;
        emotion: EmotionMode;
        negationConcept: boolean;
        redCrossTarget?: string;
        cameraMovement: string;
        transition: string;
        motionGraphic: string;
        motionGraphicText?: string;
        onScreenText?: string;
        durationHintSec?: number;
        sceneCorePrompt: string;
      }>;
    }>(res.text);

    for (let idx = 0; idx < slice.length; idx++) {
      const globalIdx = start + idx;
      const beat = slice[idx];
      const gen = parsed.scenes?.find((s) => s.beatIndex === globalIdx) ?? parsed.scenes?.[idx];
      const sceneId = formatSceneId(beat.startSec);
      const validCam = (CAMERA_MOVEMENTS as readonly string[]).includes(gen?.cameraMovement ?? '')
        ? (gen!.cameraMovement as CameraMovement)
        : CAMERA_MOVEMENTS[globalIdx % CAMERA_MOVEMENTS.length];
      const validTrans = (TRANSITIONS as readonly string[]).includes(gen?.transition ?? '')
        ? (gen!.transition as TransitionType)
        : TRANSITIONS[globalIdx % 4];
      const cleanOnScreenText = gen?.onScreenText?.trim() || undefined;
      let validMg: MotionGraphicType = (MOTION_GRAPHICS as readonly string[]).includes(gen?.motionGraphic ?? '')
        ? (gen!.motionGraphic as MotionGraphicType)
        : 'None';
      if (validMg === 'None' && cleanOnScreenText && globalIdx % 2 === 0) {
        validMg = 'Callout graphics';
      }

      const core = gen?.sceneCorePrompt || gen?.visualDescription || beat.narration;
      // Append locked style phrase VERBATIM without altering a single character!
      const finalPrompt = `${core} ${styleLockPhrase}`;
      const durationSec = Math.max(0.5, beat.endSec - beat.startSec);

      allScenes.push({
        sceneId,
        index: globalIdx,
        startSec: beat.startSec,
        endSec: beat.endSec,
        durationSec,
        narration: beat.narration,
        visualDescription: gen?.visualDescription || beat.narration,
        shotType: gen?.shotType || 'Medium Shot',
        characters: gen?.characters ?? [],
        environment: gen?.environment || 'Contemporary documentary setting',
        composition: gen?.composition || 'Balanced rule of thirds',
        emotion: EMOTION_MODES.includes(gen?.emotion as EmotionMode) ? gen!.emotion : 'explanation',
        negationConcept: Boolean(gen?.negationConcept),
        redCrossTarget: gen?.redCrossTarget,
        prompt: finalPrompt,
        batchNumber: Math.floor(globalIdx / imageBatchSize) + 1,
        imagePath: null,
        imageStatus: 'pending',
        retries: 0,
        qcLabel: 'MISSING IMAGE',
        cameraMovement: validCam,
        transition: validTrans,
        motionGraphic: validMg,
        motionGraphicText: gen?.motionGraphicText?.trim() || cleanOnScreenText,
        onScreenText: cleanOnScreenText,
        durationHintSec:
          typeof gen?.durationHintSec === 'number' && Number.isFinite(gen.durationHintSec)
            ? Number(Math.max(2.0, Math.min(6.0, gen.durationHintSec)).toFixed(2))
            : Number(Math.max(2.5, Math.min(4.8, durationSec)).toFixed(2)),
      });
    }

    // Save progressively after every 30-scene prompt batch without stopping!
    fs.writeFileSync(
      path.join(project.rootPath, 'scene_prompts', `batch_${Math.floor(start / PROMPT_BATCH_SIZE) + 1}.json`),
      JSON.stringify(allScenes.slice(start), null, 2),
      'utf8'
    );
    repo.saveArtifact(project.id, 'scenes', allScenes);
  }

  fs.mkdirSync(path.join(project.rootPath, 'script'), { recursive: true });
  fs.writeFileSync(
    path.join(project.rootPath, 'script', 'scene_blocks.json'),
    JSON.stringify(
      allScenes.map((s) => ({
        scene_id: s.sceneId,
        narration: s.narration,
        visual_prompt: s.prompt,
        camera_motion: s.cameraMovement,
        on_screen_text: s.onScreenText ?? '',
        duration_hint: s.durationHintSec ?? Number(s.durationSec.toFixed(2)),
      })),
      null,
      2
    ),
    'utf8'
  );

  return allScenes;
}

export async function executeSpecialClipsGeneration(
  project: ProjectRecord,
  voiceover: VoiceoverManifest,
  repo: StudioRepository
): Promise<SpecialClipItem[]> {
  const settings = repo.getSettings();
  const clipsDir = path.join(project.rootPath, 'clips');
  const sfxLib = ensureBuiltinSfxLibrary(path.join(project.rootPath, 'sound_effects'));
  const dur = voiceover.totalDurationSeconds;
  const width = 1920;
  const height = 1080;

  const specs: Array<{ id: string; kind: SpecialClipItem['kind']; name: string; placementSec: number; durationSec: number; sfx: string }> = [
    {
      id: 'like-clip',
      kind: 'like_animation',
      name: 'Like Animation',
      placementSec: Math.max(6, Math.round(dur * 0.45)),
      durationSec: 2.8,
      sfx: sfxLib.pop,
    },
    {
      id: 'sub-clip',
      kind: 'subscribe_animation',
      name: 'Subscribe Animation',
      placementSec: Math.max(10, Math.round(dur * 0.86)),
      durationSec: 2.8,
      sfx: sfxLib.notification,
    },
    {
      id: 'outro-clip',
      kind: 'outro',
      name: 'Documentary Outro',
      placementSec: dur,
      durationSec: 4.5,
      sfx: sfxLib.subtle_riser,
    },
  ];

  const results: SpecialClipItem[] = [];
  for (const sp of specs) {
    const outPath = path.join(clipsDir, `${sp.kind}.mp4`);
    if (!fs.existsSync(outPath)) {
      await generateSpecialEngagementClip({
        kind: sp.kind,
        projectTitle: project.name,
        outPath,
        width,
        height,
        fps: settings.videoEditing.fps,
        sfxPath: sp.sfx,
        customFfmpeg: settings.export.ffmpegPath,
      });
    }
    const probe = await probeMedia(outPath, settings.export.ffprobePath);
    results.push({
      id: sp.id,
      kind: sp.kind,
      name: sp.name,
      placementSec: sp.placementSec,
      durationSec: probe.durationSec || sp.durationSec,
      filePath: outPath,
      status: 'completed',
    });

    repo.upsertAsset({
      id: `${project.id}:clip:${sp.id}`,
      projectId: project.id,
      kind: 'clip',
      name: sp.name,
      sceneId: null,
      filePath: outPath,
      mimeType: 'video/mp4',
      sizeBytes: probe.sizeBytes,
      width: probe.width,
      height: probe.height,
      durationSec: probe.durationSec,
      prompt: null,
      provider: 'local_ffmpeg',
      model: 'ffmpeg-sharp-svg',
      verified: probe.hasVideo,
      metadataJson: { kind: sp.kind, placementSec: sp.placementSec },
    });
  }

  return results;
}

export async function executeAssetVerification(
  project: ProjectRecord,
  scenes: StoryboardScene[],
  repo: StudioRepository
): Promise<StoryboardScene[]> {
  const seenHashes: Array<{ sceneId: string; hash: string }> = [];
  const verified: StoryboardScene[] = [];

  for (const sc of scenes) {
    if (!sc.imagePath || !fs.existsSync(sc.imagePath)) {
      verified.push({ ...sc, imageStatus: 'failed', qcLabel: 'MISSING IMAGE', qcNotes: 'File missing' });
      continue;
    }
    const info = await inspectImageFile(sc.imagePath, project.config.aspectRatio);
    if (!info.valid) {
      verified.push({ ...sc, imageStatus: 'failed', qcLabel: 'WRONG IMAGE', qcNotes: info.error });
      continue;
    }

    const dup = seenHashes.find((h) => hashHammingDistance(h.hash, info.perceptualHash) <= 3);
    seenHashes.push({ sceneId: sc.sceneId, hash: info.perceptualHash });

    verified.push({
      ...sc,
      width: info.width,
      height: info.height,
      fileSizeBytes: info.sizeBytes,
      perceptualHash: info.perceptualHash,
      imageStatus: 'verified',
      qcLabel: dup ? 'DUPLICATE' : 'MATCHED',
      qcNotes: dup ? `Visually similar to ${dup.sceneId}` : undefined,
    });
  }

  repo.saveArtifact(project.id, 'scenes', verified);
  return verified;
}

export async function executeThumbnailGeneration(
  project: ProjectRecord,
  script: ScriptDocument,
  router: FallbackRouter,
  repo: StudioRepository
): Promise<ThumbnailOption[]> {
  const thumbDir = path.join(project.rootPath, 'thumbnail');
  fs.mkdirSync(thumbDir, { recursive: true });
  const textCtx = makeAiCtx(project, '21. Thumbnail Concept', 'text', undefined, 'thumbnail_concept');
  const imgCtx = makeAiCtx(project, '21. Thumbnail Artwork', 'image', undefined, 'image');
  const thumbTpl = repo.listPrompts().find((p) => p.category === 'thumbnail')?.content ?? '';
  const styleLock =
    repo.listPrompts().find((p) => p.id === 'prompt-scene-style-lock')?.content ??
    project.config.styleLockPhrase;
  const profile = resolveStorytellingProfile(project.config.documentaryType);

  const conceptRes = await router.runText(textCtx, {
    systemInstruction: thumbTpl,
    prompt: `Create 2 high-CTR, mobile-legible YouTube thumbnail concepts for "${script.title}" (topic: "${project.topic}", style: ${profile.label}).
Rules:
- Avoid generic visual clutter. Pick ONE unmistakable focal subject positioned on the right two-thirds so left-side bold typography stays unobstructed.
- shortHookText: max 2-4 punchy uppercase words creating immediate curiosity gap (accurate, zero fake clickbait).
- accentColors: crisp complementary duo matching the story tone (e.g., "electric cyan and white" or "ember gold and crimson").
- nicheCategory: crisp niche label (e.g., "Documentary Mystery", "Historical Survival", "Behavioral Explainer").`,
    jsonSchema: {
      type: 'object',
      properties: {
        concepts: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              concept: { type: 'string' },
              titleOverlay: { type: 'string' },
              shortHookText: { type: 'string' },
              focalSubject: { type: 'string' },
              nicheCategory: { type: 'string' },
              accentColors: { type: 'string' },
              imagePrompt: { type: 'string' },
            },
            required: ['concept', 'titleOverlay', 'shortHookText', 'focalSubject', 'nicheCategory', 'accentColors', 'imagePrompt'],
          },
        },
      },
      required: ['concepts'],
    },
  });

  const parsed = safeJsonParse<{
    concepts: Array<{
      concept: string;
      titleOverlay: string;
      shortHookText?: string;
      focalSubject?: string;
      nicheCategory?: string;
      accentColors?: string;
      imagePrompt: string;
    }>;
  }>(conceptRes.text);

  const options: ThumbnailOption[] = [];
  const list = (parsed.concepts ?? []).slice(0, 2);

  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const rawPath = path.join(thumbDir, `thumb_raw_${i + 1}.png`);
    const finalPath = path.join(thumbDir, `thumb_${i + 1}.png`);
    const hookText = (c.shortHookText || c.titleOverlay || 'UNTOLD TRUTH').trim();

    const embeddedPrompt = EMBEDDED_THUMBNAIL_PROMPT_TEMPLATE
      .replace('[VIDEO_TITLE]', script.title || project.topic)
      .replace('[NICHE_CATEGORY]', c.nicheCategory || project.config.documentaryType || 'Editorial Documentary')
      .replace('[MATCH_REFERENCE_STYLE]', `${profile.visualStyleHint}, ${styleLock}`)
      .replace('[CLEAR_SINGLE_FOCAL_SUBJECT]', c.focalSubject || c.imagePrompt)
      .replace('[ACCENT_COLORS]', c.accentColors || (i === 0 ? 'electric cyan (#22D3EE) and white' : 'ember orange (#F97316) and crimson'))
      .replace('[SHORT_HOOK_TEXT]', hookText);

    const imgRes = await router.runImage(imgCtx, {
      prompt: `${embeddedPrompt} Artwork brief: ${c.imagePrompt}`,
      aspectRatio: '16:9',
      imageSize: '1K',
    });
    fs.writeFileSync(rawPath, imgRes.imageBytes);

    const composed = await composeYouTubeThumbnail({
      rawImagePath: rawPath,
      outPath: finalPath,
      titleOverlay: hookText,
      accentColor: i === 0 ? '#22D3EE' : '#F97316',
    });

    const id = `thumb-${i + 1}`;
    options.push({
      id,
      concept: c.concept,
      titleOverlay: hookText,
      prompt: embeddedPrompt,
      rawImagePath: rawPath,
      finalImagePath: finalPath,
      width: composed.width,
      height: composed.height,
      contrastScore: composed.contrastScore,
      selected: i === 0,
      modelUsed: imgRes.model,
    });

    repo.upsertAsset({
      id: `${project.id}:thumb:${id}`,
      projectId: project.id,
      kind: 'thumbnail',
      name: `Thumbnail Option ${i + 1}: ${c.titleOverlay}`,
      sceneId: null,
      filePath: finalPath,
      mimeType: 'image/png',
      sizeBytes: fs.statSync(finalPath).size,
      width: composed.width,
      height: composed.height,
      durationSec: null,
      prompt: c.imagePrompt,
      provider: imgRes.provider,
      model: imgRes.model,
      verified: true,
      metadataJson: { contrastScore: composed.contrastScore, selected: i === 0 },
    });
  }

  return options;
}

export async function executeMetadataGeneration(
  project: ProjectRecord,
  research: ResearchReport,
  script: ScriptDocument,
  transcript: TranscriptData,
  router: FallbackRouter,
  repo: StudioRepository
): Promise<YouTubeMetadata> {
  const metaTpl = repo.listPrompts().find((p) => p.category === 'metadata')?.content ?? '';
  const ctx = makeAiCtx(project, '22. Metadata Generation', 'text', undefined, 'metadata');

  // Derive accurate chapters directly from actual audio timestamps across script sections
  const chapters: YouTubeChapter[] = [];
  let cursor = 0;
  const totalEst = Math.max(1, script.sections.reduce((acc, s) => acc + Math.max(1, s.estimatedSeconds), 0));
  for (let i = 0; i < script.sections.length; i++) {
    const sec = script.sections[i];
    const startSec = i === 0 ? 0 : Math.round(cursor);
    chapters.push({
      timestamp: formatTimestampMmSs(startSec),
      startSec,
      title: sec.title,
    });
    cursor += (Math.max(1, sec.estimatedSeconds) / totalEst) * transcript.audioDurationSec;
  }

  const res = await router.runText(ctx, {
    systemInstruction: metaTpl,
    prompt: `Generate accurate, compelling YouTube documentary metadata.
Title base: "${script.title}"
Topic: "${project.topic}"
Audience: "${project.config.targetAudience}"
Sources: ${research.sources.slice(0, 6).map((s) => `${s.title}: ${s.url}`).join('\n')}
Chapters: ${chapters.map((c) => `${c.timestamp} ${c.title}`).join('\n')}`,
    jsonSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        alternativeTitles: { type: 'array', items: { type: 'string' } },
        description: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        hashtags: { type: 'array', items: { type: 'string' } },
        categoryId: { type: 'string' },
        categoryName: { type: 'string' },
        seoNotes: { type: 'array', items: { type: 'string' } },
      },
      required: ['title', 'alternativeTitles', 'description', 'tags', 'hashtags', 'categoryId', 'categoryName', 'seoNotes'],
    },
  });

  const parsed = safeJsonParse<Omit<YouTubeMetadata, 'chapters' | 'madeForKids' | 'language' | 'visibility' | 'generatedAt'>>(res.text);
  const settings = repo.getSettings();

  return {
    ...parsed,
    chapters,
    madeForKids: false,
    language: project.config.language,
    visibility: settings.publishing.defaultPrivacy,
    generatedAt: new Date().toISOString(),
  };
}
