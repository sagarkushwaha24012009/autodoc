import { useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Play,
  Save,
  Sparkles,
  Volume2,
} from 'lucide-react';
import { GEMINI_TTS_VOICES, STORYTELLING_STYLE_PROFILES } from '@shared/defaults';
import type { AspectRatio, OutputQuality, ProjectProductionConfig, TrendInsight } from '@shared/types';
import { mediaUrl, useStudioStore } from '../store/useStudioStore';
import { AlertBox, Badge, Button, Card, Field, inputCls } from '../components/ui';

export function NewProductionPage() {
  const { settings, prompts, providers, setActiveNav, selectProject, refreshAll, setErrorBanner } =
    useStudioStore();

  const [topic, setTopic] = useState('');
  const [projectName, setProjectName] = useState('');
  const [additionalContext, setAdditionalContext] = useState('');
  const [targetDurationMinutes, setTargetDurationMinutes] = useState(8);
  const [language, setLanguage] = useState(settings?.general.defaultLanguage ?? 'English');
  const [targetAudience, setTargetAudience] = useState('Curious general documentary audience');
  const [documentaryType, setDocumentaryType] = useState('auto_reference');
  const [narrationVoice, setNarrationVoice] = useState(settings?.voice.defaultVoice ?? 'Enzo');
  const [voiceStyle, setVoiceStyle] = useState(settings?.voice.defaultStylePrompt ?? '');
  const [voicePace, setVoicePace] = useState(settings?.voice.defaultPace ?? 1.0);
  const [visualStyle, setVisualStyle] = useState('Modern 2D Cartoon Explainer');
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>(
    settings?.imageGeneration.aspectRatio ?? '16:9'
  );
  const [imageBatchSize, setImageBatchSize] = useState(settings?.imageGeneration.batchSize ?? 10);
  const [minimumImageTarget, setMinimumImageTarget] = useState(
    settings?.imageGeneration.minimumTarget ?? 200
  );
  const [outputQuality, setOutputQuality] = useState<OutputQuality>(
    settings?.export.defaultPreset ?? 'Standard'
  );
  const [trendingMode, setTrendingMode] = useState(true);
  const [automaticModelFallback, setAutomaticModelFallback] = useState(true);
  const [allowPaidFallback, setAllowPaidFallback] = useState(
    settings?.aiProviders.allowPaidFallback ?? false
  );
  const [maxCostPerProjectUsd, setMaxCostPerProjectUsd] = useState(
    settings?.aiProviders.maxCostPerProjectUsd ?? 0
  );
  const [customScriptPromptId, setCustomScriptPromptId] = useState<string>('');
  const [autoApproveCharacters, setAutoApproveCharacters] = useState(
    settings?.automation.autoApproveCharacters ?? true
  );
  const [autoPrepareYoutube, setAutoPrepareYoutube] = useState(
    settings?.automation.autoPrepareYoutube ?? true
  );
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [trendingNiche, setTrendingNiche] = useState('');
  const [trendIdeas, setTrendIdeas] = useState<TrendInsight[]>([]);
  const [loadingTrends, setLoadingTrends] = useState(false);
  const [voicePreviewPath, setVoicePreviewPath] = useState<string | null>(null);
  const [previewingVoice, setPreviewingVoice] = useState(false);

  const aiConfigured = providers.some(
    (p) =>
      p.enabled &&
      (p.hasApiKey ||
        p.id === 'ollama' ||
        p.id === 'llamacpp' ||
        p.id === 'whisper_local' ||
        p.id === 'piper_local' ||
        p.id === 'sd_local')
  );
  const styleLockPrompt = prompts.find((p) => p.id === 'prompt-scene-style-lock');
  const styleLockPhrase = styleLockPrompt?.content ?? settings?.imageGeneration.styleLockPhrase ?? '';

  const buildConfig = (): ProjectProductionConfig => ({
    topic: topic.trim(),
    additionalContext: additionalContext.trim(),
    targetDurationMinutes,
    language,
    targetAudience,
    documentaryType,
    narrationVoice,
    voiceStyle,
    voicePace,
    visualStyle,
    styleLockPhrase,
    styleLockVerified: Boolean(styleLockPrompt?.isLockedVerbatim || settings?.imageGeneration.styleLockUserVerified),
    aspectRatio,
    imageBatchSize,
    minimumImageTarget,
    automaticModelFallback,
    allowPaidFallback,
    maxCostPerProjectUsd: allowPaidFallback ? maxCostPerProjectUsd : 0,
    costPolicy: allowPaidFallback ? 'allow-paid' : 'free-tier-first',
    outputQuality,
    trendingMode,
    customScriptPromptId: customScriptPromptId || undefined,
    autoApproveCharacters,
    autoPrepareYoutube,
  });

  const handleSubmit = async (startImmediately: boolean) => {
    if (topic.trim().length < 3) {
      setErrorBanner('Please enter a documentary topic or idea (at least 3 characters).');
      return;
    }
    if (startImmediately && !aiConfigured) {
      setErrorBanner('Configure a Free Cloud API key or Local AI model in AI Models before starting automated production.');
      return;
    }

    setSubmitting(true);
    try {
      const proj = await window.autoDoc.projects.create({
        name: projectName.trim() || undefined,
        config: buildConfig(),
        startImmediately,
      });
      await refreshAll();
      await selectProject(proj.id);
      setActiveNav(startImmediately ? 'production_queue' : 'projects');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDiscoverTrends = async () => {
    setLoadingTrends(true);
    try {
      const ideas = await window.autoDoc.pipeline.suggestTrendingTopics(
        trendingNiche || topic || 'Science, History, and Hidden Systems',
        language
      );
      setTrendIdeas(ideas);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingTrends(false);
    }
  };

  const handleVoicePreview = async () => {
    setPreviewingVoice(true);
    try {
      const res = await window.autoDoc.pipeline.previewVoice(
        narrationVoice,
        voiceStyle,
        'Welcome back. Today we uncover the surprising hidden story behind how this ordinary breakthrough changed everything.'
      );
      setVoicePreviewPath(res.filePath);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setPreviewingVoice(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight studio-text-primary">New Documentary Production</h1>
          <p className="text-xs studio-text-secondary mt-0.5">
            Enter a single idea and launch automated research, narration, 2D cartoon illustration, editing, and MP4 export.
          </p>
        </div>
        <Badge tone={allowPaidFallback ? 'warning' : 'success'}>
          {allowPaidFallback ? 'Paid Fallback Allowed' : 'Free-Tier-First ($0 cap)'}
        </Badge>
      </div>

      {!aiConfigured && (
        <AlertBox tone="warning" title="Configure Free Cloud API or Local AI Provider">
          Add a free cloud API key (Gemini, OpenRouter, NVIDIA NIM) or configure a local model under{' '}
          <button onClick={() => setActiveNav('ai_models')} className="underline font-semibold cursor-pointer">
            AI Models
          </button>{' '}
          before launching full production. You can still save a draft anytime.
        </AlertBox>
      )}

      {!styleLockPrompt?.isLockedVerbatim && !settings?.imageGeneration.styleLockUserVerified && (
        <AlertBox tone="info" title="Built-in 2D Cartoon Style Active (Custom Verbatim Phrase Optional)">
          Using AutoDoc Studio&apos;s built-in Modern 2D Cartoon Explainer style specification. If you have an exact verbatim style phrase you want locked character-for-character across all scene prompts, paste it in{' '}
          <button onClick={() => setActiveNav('prompt_library')} className="underline font-semibold cursor-pointer">
            Prompt Library
          </button>.
        </AlertBox>
      )}

      <Card className="p-5 space-y-5">
        <Field label="Documentary Topic or Idea *" hint="Core premise or question">
          <textarea
            rows={3}
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            placeholder="e.g., Why did humanity lose the formula for Roman self-healing concrete for 1,500 years — and how did engineers rediscover it?"
            className={`${inputCls} resize-y`}
          />
        </Field>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Field label="Project Name (Optional)" hint="Auto-derived from topic if blank">
            <input
              type="text"
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder="e.g., Roman Self-Healing Concrete"
              className={inputCls}
            />
          </Field>

          <Field label="Target Video Duration (Minutes)" hint="Guides script word budget (~145 wpm)">
            <input
              type="number"
              min={1}
              max={60}
              value={targetDurationMinutes}
              onChange={(e) => setTargetDurationMinutes(Math.max(1, Number(e.target.value) || 8))}
              className={inputCls}
            />
          </Field>
        </div>

        <Field label="Optional Additional Context / Angle Notes">
          <textarea
            rows={2}
            value={additionalContext}
            onChange={(e) => setAdditionalContext(e.target.value)}
            placeholder="Optional specific angle, facts to emphasize, target tone, or constraints..."
            className={inputCls}
          />
        </Field>

        {/* Core Defaults Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <Field label="Language">
            <select value={language} onChange={(e) => setLanguage(e.target.value)} className={inputCls}>
              <option value="English">English</option>
              <option value="Spanish">Spanish</option>
              <option value="French">French</option>
              <option value="German">German</option>
              <option value="Hindi">Hindi</option>
              <option value="Portuguese">Portuguese</option>
              <option value="Japanese">Japanese</option>
            </select>
          </Field>

          <Field label="Narration Voice" hint="Preferred: Enzo">
            <select
              value={narrationVoice}
              onChange={(e) => setNarrationVoice(e.target.value)}
              className={inputCls}
            >
              {GEMINI_TTS_VOICES.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label}
                </option>
              ))}
            </select>
          </Field>

          <Field label="Visual Style">
            <select value={visualStyle} onChange={(e) => setVisualStyle(e.target.value)} className={inputCls}>
              <option value="Modern 2D Cartoon Explainer">Modern 2D Cartoon Explainer</option>
              <option value="Custom Prompt Library Lock">Use Prompt Library Style Lock</option>
            </select>
          </Field>

          <Field label="Aspect Ratio & Quality">
            <div className="grid grid-cols-2 gap-2">
              <select
                value={aspectRatio}
                onChange={(e) => setAspectRatio(e.target.value as AspectRatio)}
                className={inputCls}
              >
                <option value="16:9">16:9</option>
                <option value="9:16">9:16</option>
                <option value="4:3">4:3</option>
                <option value="1:1">1:1</option>
              </select>
              <select
                value={outputQuality}
                onChange={(e) => setOutputQuality(e.target.value as OutputQuality)}
                className={inputCls}
              >
                <option value="Draft">Draft</option>
                <option value="Standard">Standard</option>
                <option value="High Quality">High</option>
              </select>
            </div>
          </Field>
        </div>

        {/* Voice Preview Bar */}
        <div className="p-3 rounded-lg studio-elevated flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs studio-text-secondary">
            <span className="font-medium studio-text-primary">Voice Style:</span> Friendly Storyteller ·{' '}
            <span>Selected: <strong>{narrationVoice}</strong></span>
          </div>
          <div className="flex items-center gap-2.5">
            {voicePreviewPath && (
              <audio controls src={mediaUrl(voicePreviewPath)} className="h-8 max-w-[230px]" />
            )}
            <Button
              variant="secondary"
              size="sm"
              loading={previewingVoice}
              disabled={!aiConfigured}
              onClick={() => void handleVoicePreview()}
            >
              <Volume2 className="w-3.5 h-3.5" /> Test Voice Sample
            </Button>
          </div>
        </div>

        {/* Advanced Settings Accordion */}
        <div className="border-t studio-border pt-3">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="flex items-center gap-2 text-xs font-medium studio-text-secondary hover:studio-text-primary cursor-pointer"
          >
            {showAdvanced ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            Advanced Settings (Batching, Target Audience, Prompts, Fallback & Publishing)
          </button>

          {showAdvanced && (
            <div className="mt-4 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <Field label="Target Audience">
                  <input
                    type="text"
                    value={targetAudience}
                    onChange={(e) => setTargetAudience(e.target.value)}
                    className={inputCls}
                  />
                </Field>
                <Field label="Storytelling Style Profile">
                  <select
                    value={documentaryType}
                    onChange={(e) => setDocumentaryType(e.target.value)}
                    className={inputCls}
                  >
                    {STORYTELLING_STYLE_PROFILES.map((profile) => (
                      <option key={profile.id} value={profile.id}>
                        {profile.label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Custom Script Prompt">
                  <select
                    value={customScriptPromptId}
                    onChange={(e) => setCustomScriptPromptId(e.target.value)}
                    className={inputCls}
                  >
                    <option value="">Default Documentary Script Prompt</option>
                    {prompts
                      .filter((p) => p.category === 'script' || p.category === 'custom')
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} (v{p.version})
                        </option>
                      ))}
                  </select>
                </Field>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <Field label="Image Batch Size" hint="Auto-continues">
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={imageBatchSize}
                    onChange={(e) => setImageBatchSize(Math.max(1, Number(e.target.value) || 10))}
                    className={inputCls}
                  />
                </Field>
                <Field label="Minimum Image Target" hint="Adaptive">
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    value={minimumImageTarget}
                    onChange={(e) => setMinimumImageTarget(Math.max(1, Number(e.target.value) || 200))}
                    className={inputCls}
                  />
                </Field>
                <Field label="Speaking Pace">
                  <input
                    type="number"
                    step={0.05}
                    min={0.7}
                    max={1.4}
                    value={voicePace}
                    onChange={(e) => setVoicePace(Number(e.target.value) || 1.0)}
                    className={inputCls}
                  />
                </Field>
                <Field label="Max Paid Cost ($)" hint="If paid enabled">
                  <input
                    type="number"
                    step={0.25}
                    min={0}
                    disabled={!allowPaidFallback}
                    value={maxCostPerProjectUsd}
                    onChange={(e) => setMaxCostPerProjectUsd(Math.max(0, Number(e.target.value) || 0))}
                    className={inputCls}
                  />
                </Field>
              </div>

              <Field label="Narration Delivery Instructions">
                <textarea
                  rows={2}
                  value={voiceStyle}
                  onChange={(e) => setVoiceStyle(e.target.value)}
                  className={inputCls}
                />
              </Field>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                <label className="flex items-center gap-2 studio-elevated p-2.5 rounded-lg cursor-pointer">
                  <input
                    type="checkbox"
                    checked={trendingMode}
                    onChange={(e) => setTrendingMode(e.target.checked)}
                  />
                  <span>Trending & Current Context Research</span>
                </label>
                <label className="flex items-center gap-2 studio-elevated p-2.5 rounded-lg cursor-pointer">
                  <input
                    type="checkbox"
                    checked={automaticModelFallback}
                    onChange={(e) => setAutomaticModelFallback(e.target.checked)}
                  />
                  <span>Automatic Free-First Model Fallback</span>
                </label>
                <label className="flex items-center gap-2 studio-elevated p-2.5 rounded-lg cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoApproveCharacters}
                    onChange={(e) => setAutoApproveCharacters(e.target.checked)}
                  />
                  <span>Auto-Proceed After Character Refs</span>
                </label>
                <label className="flex items-center gap-2 studio-elevated p-2.5 rounded-lg cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoPrepareYoutube}
                    onChange={(e) => setAutoPrepareYoutube(e.target.checked)}
                  />
                  <span>Prepare YouTube Package After Render</span>
                </label>
                <label className="flex items-center gap-2 studio-elevated p-2.5 rounded-lg cursor-pointer text-amber-300">
                  <input
                    type="checkbox"
                    checked={allowPaidFallback}
                    onChange={(e) => setAllowPaidFallback(e.target.checked)}
                  />
                  <span className="flex items-center gap-1">
                    <AlertTriangle className="w-3.5 h-3.5" /> Allow Paid Model Fallback
                  </span>
                </label>
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-3 pt-2 border-t studio-border">
          <Button
            variant="secondary"
            disabled={submitting}
            onClick={() => void handleSubmit(false)}
          >
            <Save className="w-4 h-4" /> Save Draft
          </Button>
          <Button
            variant="primary"
            size="lg"
            loading={submitting}
            onClick={() => void handleSubmit(true)}
          >
            <Play className="w-4 h-4" /> START FULL PRODUCTION
          </Button>
        </div>
      </Card>

      {/* Trending Mode Topic Finder */}
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold studio-text-primary flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-cyan-400" />
              Trending Documentary Topic Discovery
            </h2>
            <p className="text-[11px] studio-text-muted">
              Uses grounded search to suggest timely or evergreen documentary angles without fabricated trend numbers.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={trendingNiche}
              onChange={(e) => setTrendingNiche(e.target.value)}
              placeholder="Niche (e.g., Space, AI, Engineering)"
              className={`${inputCls} w-56`}
            />
            <Button
              variant="secondary"
              size="sm"
              loading={loadingTrends}
              disabled={!aiConfigured}
              onClick={() => void handleDiscoverTrends()}
            >
              Find Ideas
            </Button>
          </div>
        </div>

        {trendIdeas.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {trendIdeas.map((idea, idx) => (
              <div
                key={idx}
                onClick={() => setTopic(`${idea.topic} — ${idea.angle}`)}
                className="p-3 rounded-lg studio-elevated hover:bg-[var(--bg-hover)] cursor-pointer space-y-1 transition-colors"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold studio-text-primary">{idea.topic}</span>
                  <Badge tone="info">Evergreen {idea.evergreenScore}/10</Badge>
                </div>
                <p className="text-[11px] studio-text-secondary">{idea.angle}</p>
                <p className="text-[10px] studio-text-muted">{idea.sourceNote}</p>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
