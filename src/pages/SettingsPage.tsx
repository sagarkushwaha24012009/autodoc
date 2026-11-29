import { useEffect, useState } from 'react';
import { CheckCircle2, Eye, EyeOff, FolderOpen, KeyRound, RefreshCw, Save, Trash2, UploadCloud } from 'lucide-react';
import { CAPTION_ANIMATIONS, type CaptionAnimation } from '@shared/pipeline';
import { GEMINI_TTS_VOICES } from '@shared/defaults';
import type { AppSettings, OutputQuality } from '@shared/types';
import { useStudioStore } from '../store/useStudioStore';
import { AlertBox, Badge, Button, Card, Field, inputCls, statusTone } from '../components/ui';

const CATEGORIES = [
  'General',
  'AI Providers',
  'API Keys',
  'Voice',
  'Image Generation',
  'Video Editing',
  'Captions',
  'Audio',
  'Export',
  'Publishing',
  'Storage',
  'Automation',
  'Notifications',
  'Appearance',
] as const;

type SettingsCategory = (typeof CATEGORIES)[number];

export function SettingsPage() {
  const { settings, uplikaStatus, schedulerStatus, refreshSettings, refreshPublishing, setActiveNav, setErrorBanner } =
    useStudioStore();

  const [category, setCategory] = useState<SettingsCategory>('General');
  const [draft, setDraft] = useState<AppSettings | null>(null);
  const [uplikaKeyInput, setUplikaKeyInput] = useState('');
  const [showUplikaKey, setShowUplikaKey] = useState(false);
  const [testingUplika, setTestingUplika] = useState(false);
  const [uplikaTestMsg, setUplikaTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [voiceProbeResult, setVoiceProbeResult] = useState<{ voices: string[]; enzoSupported: boolean; note: string } | null>(null);

  useEffect(() => {
    if (settings) setDraft(structuredClone(settings));
  }, [settings]);

  if (!draft) return null;

  const saveAll = async () => {
    try {
      await window.autoDoc.settings.update(draft);
      await refreshSettings();
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2200);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight studio-text-primary">Studio Settings</h1>
          <p className="text-xs studio-text-secondary mt-0.5">
            Configure storage, providers, voice, image batching, captions, audio mixing, FFmpeg export, and YouTube OAuth.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {savedNotice && (
            <Badge tone="success">
              <CheckCircle2 className="w-3 h-3" /> Settings Saved
            </Badge>
          )}
          <Button variant="primary" onClick={() => void saveAll()}>
            <Save className="w-4 h-4" /> Save Changes
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        {/* Category Rail */}
        <Card className="p-2 space-y-0.5 h-fit">
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              onClick={() => setCategory(cat)}
              className={`w-full text-left px-3 py-2 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                category === cat
                  ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                  : 'studio-text-secondary hover:bg-[var(--bg-hover)] border border-transparent'
              }`}
            >
              {cat}
            </button>
          ))}
        </Card>

        {/* Content Panel */}
        <Card className="md:col-span-3 p-5 space-y-4">
          <h2 className="text-sm font-semibold studio-text-primary border-b studio-border pb-2">{category}</h2>

          {category === 'General' && (
            <div className="space-y-3">
              <Field label="Default Language">
                <input
                  value={draft.general.defaultLanguage}
                  onChange={(e) => setDraft({ ...draft, general: { ...draft.general, defaultLanguage: e.target.value } })}
                  className={inputCls}
                />
              </Field>
              <Field label="Autosave Interval (seconds)">
                <input
                  type="number"
                  min={5}
                  value={draft.general.autosaveIntervalSec}
                  onChange={(e) => setDraft({ ...draft, general: { ...draft.general, autosaveIntervalSec: Number(e.target.value) || 10 } })}
                  className={inputCls}
                />
              </Field>
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.general.confirmDestructiveActions}
                  onChange={(e) => setDraft({ ...draft, general: { ...draft.general, confirmDestructiveActions: e.target.checked } })}
                />
                <span>Require confirmation before deleting projects or resetting assets</span>
              </label>
            </div>
          )}

          {category === 'AI Providers' && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label="Execution Mode (Hybrid Local + Cloud)">
                  <select
                    value={draft.localAi.executionMode}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        localAi: {
                          ...draft.localAi,
                          executionMode: e.target.value as 'local' | 'cloud' | 'automatic',
                        },
                      })
                    }
                    className={inputCls}
                  >
                    <option value="automatic">Automatic (Local + Cloud Hybrid)</option>
                    <option value="local">Local AI Only (100% Offline)</option>
                    <option value="cloud">Cloud AI Only (API Keys)</option>
                  </select>
                </Field>
                <Field label="CPU Thread Cap (i5-4570T Safe)">
                  <input
                    type="number"
                    min={1}
                    max={8}
                    value={draft.localAi.cpuThreadLimit}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        localAi: { ...draft.localAi, cpuThreadLimit: Math.max(1, Number(e.target.value) || 3) },
                      })
                    }
                    className={inputCls}
                  />
                </Field>
                <Field label="Ollama Local URL">
                  <input
                    value={draft.localAi.ollamaBaseUrl}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        localAi: { ...draft.localAi, ollamaBaseUrl: e.target.value },
                      })
                    }
                    className={inputCls}
                  />
                </Field>
                <Field label="Primary Text Model">
                  <input
                    value={draft.aiProviders.primaryTextModel}
                    onChange={(e) => setDraft({ ...draft, aiProviders: { ...draft.aiProviders, primaryTextModel: e.target.value } })}
                    className={inputCls}
                  />
                </Field>
                <Field label="Primary Transcription Model">
                  <input
                    value={draft.aiProviders.primaryTranscribeModel}
                    onChange={(e) =>
                      setDraft({ ...draft, aiProviders: { ...draft.aiProviders, primaryTranscribeModel: e.target.value } })
                    }
                    className={inputCls}
                  />
                </Field>
                <Field label="Primary Image Model">
                  <input
                    value={draft.aiProviders.primaryImageModel}
                    onChange={(e) => setDraft({ ...draft, aiProviders: { ...draft.aiProviders, primaryImageModel: e.target.value } })}
                    className={inputCls}
                  />
                </Field>
                <Field label="Primary TTS Model">
                  <input
                    value={draft.aiProviders.primaryTtsModel}
                    onChange={(e) => setDraft({ ...draft, aiProviders: { ...draft.aiProviders, primaryTtsModel: e.target.value } })}
                    className={inputCls}
                  />
                </Field>
                <Field label="Requests Per Minute Cap (Cloud)">
                  <input
                    type="number"
                    min={1}
                    max={120}
                    value={draft.aiProviders.requestsPerMinuteLimit}
                    onChange={(e) => setDraft({ ...draft, aiProviders: { ...draft.aiProviders, requestsPerMinuteLimit: Number(e.target.value) || 15 } })}
                    className={inputCls}
                  />
                </Field>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.aiProviders.allowPaidFallback}
                    onChange={(e) => setDraft({ ...draft, aiProviders: { ...draft.aiProviders, allowPaidFallback: e.target.checked } })}
                  />
                  <span>Allow paid model fallback (disabled by default)</span>
                </label>
                <button
                  type="button"
                  onClick={() => setActiveNav('ai_models')}
                  className="text-xs text-cyan-400 underline font-medium cursor-pointer"
                >
                  Open Per-Task Selector &amp; Local Model Manager
                </button>
              </div>
            </div>
          )}

          {category === 'API Keys' && (
            <AlertBox tone="info" title="Encrypted Credential Vault">
              API keys are stored encrypted via Windows DPAPI and never stored in project files or logs. Manage provider API keys and test live connectivity in{' '}
              <button onClick={() => setActiveNav('ai_models')} className="underline font-semibold cursor-pointer">
                AI Models
              </button>.
            </AlertBox>
          )}

          {category === 'Voice' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-end gap-3">
                <div className="flex-1">
                  <Field label="Default Narration Voice">
                    <select
                      value={draft.voice.defaultVoice}
                      onChange={(e) => setDraft({ ...draft, voice: { ...draft.voice, defaultVoice: e.target.value } })}
                      className={inputCls}
                    >
                      {GEMINI_TTS_VOICES.map((v) => (
                        <option key={v.id} value={v.id}>{v.label}</option>
                      ))}
                    </select>
                  </Field>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={async () => {
                    const res = await window.autoDoc.pipeline.probeVoices();
                    setVoiceProbeResult(res);
                  }}
                >
                  Verify Live Gemini Voices
                </Button>
              </div>
              {voiceProbeResult && (
                <AlertBox tone={voiceProbeResult.enzoSupported ? 'success' : 'warning'} title="Live Voice Probe">
                  {voiceProbeResult.note}
                </AlertBox>
              )}
              <Field label="Default Friendly Style Prompt">
                <textarea
                  rows={3}
                  value={draft.voice.defaultStylePrompt}
                  onChange={(e) => setDraft({ ...draft, voice: { ...draft.voice, defaultStylePrompt: e.target.value } })}
                  className={inputCls}
                />
              </Field>
            </div>
          )}

          {category === 'Image Generation' && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <Field label="Batch Size">
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={draft.imageGeneration.batchSize}
                    onChange={(e) => setDraft({ ...draft, imageGeneration: { ...draft.imageGeneration, batchSize: Number(e.target.value) || 10 } })}
                    className={inputCls}
                  />
                </Field>
                <Field label="Minimum Target">
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    value={draft.imageGeneration.minimumTarget}
                    onChange={(e) => setDraft({ ...draft, imageGeneration: { ...draft.imageGeneration, minimumTarget: Number(e.target.value) || 200 } })}
                    className={inputCls}
                  />
                </Field>
                <Field label="Max Retries Per Asset">
                  <input
                    type="number"
                    min={1}
                    max={5}
                    value={draft.imageGeneration.maxRetriesPerAsset}
                    onChange={(e) => setDraft({ ...draft, imageGeneration: { ...draft.imageGeneration, maxRetriesPerAsset: Number(e.target.value) || 3 } })}
                    className={inputCls}
                  />
                </Field>
              </div>
              <Field label="Verbatim Style Lock Phrase" hint="Appended unchanged to every scene prompt">
                <textarea
                  rows={3}
                  value={draft.imageGeneration.styleLockPhrase}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      imageGeneration: {
                        ...draft.imageGeneration,
                        styleLockPhrase: e.target.value,
                        styleLockUserVerified: true,
                      },
                    })
                  }
                  className={inputCls}
                />
              </Field>
            </div>
          )}

          {category === 'Video Editing' && (
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-3">
                <Field label="FPS">
                  <input
                    type="number"
                    min={24}
                    max={60}
                    value={draft.videoEditing.fps}
                    onChange={(e) => setDraft({ ...draft, videoEditing: { ...draft.videoEditing, fps: Number(e.target.value) || 30 } })}
                    className={inputCls}
                  />
                </Field>
                <Field label="Min Scene Beat (s)">
                  <input
                    type="number"
                    min={2}
                    max={10}
                    value={draft.videoEditing.minSceneSec}
                    onChange={(e) => setDraft({ ...draft, videoEditing: { ...draft.videoEditing, minSceneSec: Number(e.target.value) || 3 } })}
                    className={inputCls}
                  />
                </Field>
                <Field label="Max Scene Beat (s)">
                  <input
                    type="number"
                    min={3}
                    max={15}
                    value={draft.videoEditing.maxSceneSec}
                    onChange={(e) => setDraft({ ...draft, videoEditing: { ...draft.videoEditing, maxSceneSec: Number(e.target.value) || 6 } })}
                    className={inputCls}
                  />
                </Field>
              </div>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.videoEditing.enableMotionGraphics}
                  onChange={(e) => setDraft({ ...draft, videoEditing: { ...draft.videoEditing, enableMotionGraphics: e.target.checked } })}
                />
                <span>Enable motion graphics overlays (bubbles, callouts, arrows, Red X)</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.videoEditing.enableSpecialClips}
                  onChange={(e) => setDraft({ ...draft, videoEditing: { ...draft.videoEditing, enableSpecialClips: e.target.checked } })}
                />
                <span>Include Like, Subscribe, and Outro engagement clips</span>
              </label>
            </div>
          )}

          {category === 'Captions' && (
            <div className="space-y-3">
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.captions.enabled}
                  onChange={(e) => setDraft({ ...draft, captions: { ...draft.captions, enabled: e.target.checked } })}
                />
                <span>Burn synchronized captions into exported video</span>
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <Field label="Font">
                  <input
                    value={draft.captions.font}
                    onChange={(e) => setDraft({ ...draft, captions: { ...draft.captions, font: e.target.value } })}
                    className={inputCls}
                  />
                </Field>
                <Field label="Font Size">
                  <input
                    type="number"
                    min={24}
                    max={96}
                    value={draft.captions.fontSize}
                    onChange={(e) => setDraft({ ...draft, captions: { ...draft.captions, fontSize: Number(e.target.value) || 52 } })}
                    className={inputCls}
                  />
                </Field>
                <Field label="Max Words / Caption">
                  <input
                    type="number"
                    min={2}
                    max={12}
                    value={draft.captions.maxWordsPerCaption}
                    onChange={(e) => setDraft({ ...draft, captions: { ...draft.captions, maxWordsPerCaption: Number(e.target.value) || 6 } })}
                    className={inputCls}
                  />
                </Field>
                <Field label="Animation">
                  <select
                    value={draft.captions.animation}
                    onChange={(e) => setDraft({ ...draft, captions: { ...draft.captions, animation: e.target.value as CaptionAnimation } })}
                    className={inputCls}
                  >
                    {CAPTION_ANIMATIONS.map((a) => (
                      <option key={a} value={a}>{a}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Highlight Color">
                  <input
                    type="color"
                    value={draft.captions.highlightColor}
                    onChange={(e) => setDraft({ ...draft, captions: { ...draft.captions, highlightColor: e.target.value } })}
                    className="h-9 w-full rounded studio-elevated cursor-pointer"
                  />
                </Field>
              </div>
            </div>
          )}

          {category === 'Audio' && (
            <div className="space-y-3 text-xs">
              <Field label={`Voiceover Volume (${Math.round(draft.audio.voiceoverVolume * 100)}%)`}>
                <input
                  type="range"
                  min={0.5}
                  max={1.5}
                  step={0.05}
                  value={draft.audio.voiceoverVolume}
                  onChange={(e) => setDraft({ ...draft, audio: { ...draft.audio, voiceoverVolume: Number(e.target.value) } })}
                  className="w-full accent-cyan-400"
                />
              </Field>
              <Field label={`Background Music Volume (${Math.round(draft.audio.musicVolume * 100)}%)`}>
                <input
                  type="range"
                  min={0}
                  max={0.5}
                  step={0.02}
                  value={draft.audio.musicVolume}
                  onChange={(e) => setDraft({ ...draft, audio: { ...draft.audio, musicVolume: Number(e.target.value) } })}
                  className="w-full accent-cyan-400"
                />
              </Field>
              <Field label={`Sound Effects Volume (${Math.round(draft.audio.sfxVolume * 100)}%)`}>
                <input
                  type="range"
                  min={0}
                  max={1.0}
                  step={0.05}
                  value={draft.audio.sfxVolume}
                  onChange={(e) => setDraft({ ...draft, audio: { ...draft.audio, sfxVolume: Number(e.target.value) } })}
                  className="w-full accent-cyan-400"
                />
              </Field>
            </div>
          )}

          {category === 'Export' && (
            <div className="space-y-3">
              <Field label="Default Export Preset">
                <select
                  value={draft.export.defaultPreset}
                  onChange={(e) => setDraft({ ...draft, export: { ...draft.export, defaultPreset: e.target.value as OutputQuality } })}
                  className={inputCls}
                >
                  <option value="Draft">Draft (720p)</option>
                  <option value="Standard">Standard (1080p 30fps)</option>
                  <option value="High Quality">High Quality (1080p Slow CRF 17)</option>
                </select>
              </Field>
              <Field label="Custom FFmpeg Path (Optional — uses bundled FFmpeg when blank)">
                <input
                  value={draft.export.ffmpegPath}
                  onChange={(e) => setDraft({ ...draft, export: { ...draft.export, ffmpegPath: e.target.value } })}
                  placeholder="Bundled ffmpeg-static active"
                  className={inputCls}
                />
              </Field>
            </div>
          )}

          {category === 'Publishing' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-lg studio-elevated">
                <div className="flex items-center gap-2.5 text-xs">
                  <UploadCloud className="w-5 h-5 text-cyan-400" />
                  <div>
                    <div className="font-semibold studio-text-primary flex items-center gap-2">
                      Uplika → YouTube Publishing
                      <Badge tone={statusTone(uplikaStatus?.status || 'disabled')}>
                        {uplikaStatus?.status.replace('_', ' ') ?? 'unknown'}
                      </Badge>
                    </div>
                    <div className="studio-text-muted">
                      Publish rendered documentaries to YouTube via Uplika without maintaining Google Cloud OAuth apps.
                    </div>
                  </div>
                </div>
                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.publishing.uplikaEnabled}
                    onChange={async (e) => {
                      const next = e.target.checked;
                      setDraft({ ...draft, publishing: { ...draft.publishing, uplikaEnabled: next } });
                      await window.autoDoc.publishing.setUplikaEnabled(next);
                      await refreshPublishing();
                    }}
                  />
                  <span>Enable Uplika</span>
                </label>
              </div>

              <div className="space-y-2">
                <Field label="Uplika API Key" hint="Stored encrypted via Windows DPAPI">
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1">
                      <KeyRound className="w-3.5 h-3.5 studio-text-muted absolute left-3 top-2.5" />
                      <input
                        type={showUplikaKey ? 'text' : 'password'}
                        value={uplikaKeyInput}
                        onChange={(e) => setUplikaKeyInput(e.target.value)}
                        placeholder={
                          uplikaStatus?.hasApiKey
                            ? `Stored key: ${uplikaStatus.maskedKey}`
                            : 'Paste Uplika API key (sk_...)'
                        }
                        className={`${inputCls} pl-8 pr-9`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowUplikaKey((v) => !v)}
                        className="absolute right-2.5 top-2.5 studio-text-muted hover:studio-text-primary cursor-pointer"
                        title={showUplikaKey ? 'Hide API key' : 'Show API key'}
                      >
                        {showUplikaKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={async () => {
                        if (!uplikaKeyInput.trim()) return;
                        try {
                          await window.autoDoc.publishing.saveUplikaKey(uplikaKeyInput);
                          setUplikaKeyInput('');
                          setUplikaTestMsg(null);
                          await refreshPublishing();
                        } catch (err) {
                          setErrorBanner(err instanceof Error ? err.message : String(err));
                        }
                      }}
                    >
                      Save Credentials
                    </Button>
                    {uplikaStatus?.hasApiKey && (
                      <Button
                        size="sm"
                        variant="ghost"
                        title="Remove stored Uplika API key"
                        onClick={async () => {
                          await window.autoDoc.publishing.removeUplikaKey();
                          setUplikaTestMsg(null);
                          await refreshPublishing();
                        }}
                      >
                        <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                      </Button>
                    )}
                  </div>
                </Field>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs">
                    {uplikaTestMsg ? (
                      <span className={uplikaTestMsg.ok ? 'text-emerald-400' : 'text-rose-400'}>
                        {uplikaTestMsg.text}
                      </span>
                    ) : uplikaStatus?.lastError ? (
                      <span className="text-rose-400">{uplikaStatus.lastError}</span>
                    ) : uplikaStatus?.lastCheckedAt ? (
                      <span className="studio-text-muted">
                        Last verified {new Date(uplikaStatus.lastCheckedAt).toLocaleString()}
                      </span>
                    ) : (
                      <span className="studio-text-muted">Save your key and click Test Connection.</span>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={testingUplika}
                    onClick={async () => {
                      setTestingUplika(true);
                      try {
                        const res = await window.autoDoc.publishing.testUplikaConnection();
                        setUplikaTestMsg({ ok: res.ok, text: res.message });
                        await refreshPublishing();
                      } catch (err) {
                        setUplikaTestMsg({
                          ok: false,
                          text: err instanceof Error ? err.message : String(err),
                        });
                      } finally {
                        setTestingUplika(false);
                      }
                    }}
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Test Connection
                  </Button>
                </div>
              </div>

              {(uplikaStatus?.status === 'workspace_required' ||
                (uplikaStatus?.availableWorkspaces.length ?? 0) > 0 ||
                draft.publishing.uplikaWorkspaceId) && (
                <Field label="Uplika Workspace" hint="Required only for multi-workspace Uplika accounts">
                  <div className="flex gap-2">
                    {uplikaStatus && uplikaStatus.availableWorkspaces.length > 0 ? (
                      <select
                        value={draft.publishing.uplikaWorkspaceId}
                        onChange={async (e) => {
                          const ws = e.target.value;
                          setDraft({ ...draft, publishing: { ...draft.publishing, uplikaWorkspaceId: ws } });
                          await window.autoDoc.publishing.setUplikaWorkspace(ws);
                          await refreshPublishing();
                        }}
                        className={inputCls}
                      >
                        <option value="">Select workspace...</option>
                        {uplikaStatus.availableWorkspaces.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name} ({w.id})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        value={draft.publishing.uplikaWorkspaceId}
                        onChange={(e) =>
                          setDraft({ ...draft, publishing: { ...draft.publishing, uplikaWorkspaceId: e.target.value } })
                        }
                        placeholder="Optional workspace ID (ws_...)"
                        className={inputCls}
                      />
                    )}
                  </div>
                </Field>
              )}

              {/* Connected YouTube Channels in Uplika */}
              <div className="p-3.5 rounded-lg studio-elevated space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold studio-text-primary">Connected YouTube Channels via Uplika</div>
                    <div className="text-[11px] studio-text-muted">
                      Channel authorization happens securely in your browser via Google OAuth on Uplika.
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={!uplikaStatus?.hasApiKey}
                      onClick={async () => {
                        try {
                          await window.autoDoc.publishing.createYouTubeConnectLink();
                        } catch (err) {
                          setErrorBanner(err instanceof Error ? err.message : String(err));
                        }
                      }}
                    >
                      Connect YouTube Account
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void window.autoDoc.publishing.openUplikaConnectionsDashboard()}
                    >
                      Open Uplika Connections
                    </Button>
                  </div>
                </div>

                {(uplikaStatus?.youtubeAccounts.length ?? 0) === 0 ? (
                  <p className="text-xs studio-text-muted">
                    No YouTube channel connected in this Uplika workspace yet. Click &quot;Connect YouTube Account&quot;, complete Google consent in your browser, then click Test Connection.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {uplikaStatus!.youtubeAccounts.map((acc) => (
                      <div
                        key={acc.id}
                        className="p-2.5 rounded-lg studio-surface flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div>
                          <div className="font-semibold studio-text-primary flex items-center gap-2">
                            {acc.displayName || acc.handle || acc.id}
                            <Badge tone={statusTone(acc.status === 'active' ? 'connected' : 'failed')}>
                              {acc.status} · {acc.health}
                            </Badge>
                          </div>
                          <div className="text-[11px] studio-text-muted">
                            Account ID: {acc.id}
                            {acc.handle ? ` · @${acc.handle}` : ''}
                            {acc.expiresInDays != null ? ` · Token expires in ${acc.expiresInDays}d` : ''}
                          </div>
                          {acc.publishMissing && acc.publishMissing.length > 0 && (
                            <div className="text-[11px] text-amber-300">
                              Missing permissions ({acc.publishMissing.join(', ')}) — reconnect via Uplika Connections.
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={async () => {
                              await window.autoDoc.publishing.refreshUplikaAccount(acc.id);
                              await refreshPublishing();
                            }}
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={async () => {
                              try {
                                await window.autoDoc.publishing.disconnectUplikaAccount(acc.id);
                                await refreshPublishing();
                              } catch (err) {
                                setErrorBanner(err instanceof Error ? err.message : String(err));
                              }
                            }}
                          >
                            Disconnect
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Daily 10:00 AM Uplika Schedule */}
              <div className="p-3.5 rounded-lg studio-elevated space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold studio-text-primary flex items-center gap-2">
                      Daily Automated Publishing Schedule (10:00 AM)
                      <Badge tone={draft.publishing.dailyScheduleEnabled ? 'success' : 'neutral'}>
                        {draft.publishing.dailyScheduleEnabled ? `${draft.publishing.dailyScheduleTime} · ${draft.publishing.dailyScheduleTimezone}` : 'Paused'}
                      </Badge>
                    </div>
                    <div className="text-[11px] studio-text-muted">
                      Next scheduled window:{' '}
                      {schedulerStatus?.nextRunIso
                        ? `${schedulerStatus.nextSlotDate} at ${schedulerStatus.targetTime} (${schedulerStatus.timeZone}) · ${new Date(schedulerStatus.nextRunIso).toLocaleString()}`
                        : '10:00 AM (Asia/Kolkata)'}
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.publishing.dailyScheduleEnabled}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          publishing: { ...draft.publishing, dailyScheduleEnabled: e.target.checked },
                        })
                      }
                    />
                    <span>Enable Daily Slot</span>
                  </label>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <Field label="Daily Publish Time (24h)">
                    <input
                      type="time"
                      value={draft.publishing.dailyScheduleTime}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          publishing: { ...draft.publishing, dailyScheduleTime: e.target.value || '10:00' },
                        })
                      }
                      className={inputCls}
                    />
                  </Field>
                  <Field label="Target Timezone">
                    <input
                      value={draft.publishing.dailyScheduleTimezone}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          publishing: { ...draft.publishing, dailyScheduleTimezone: e.target.value || 'Asia/Kolkata' },
                        })
                      }
                      placeholder="Asia/Kolkata"
                      className={inputCls}
                    />
                  </Field>
                  <Field label="Default Privacy">
                    <select
                      value={draft.publishing.defaultPrivacy}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          publishing: {
                            ...draft.publishing,
                            defaultPrivacy: e.target.value as 'private' | 'unlisted' | 'public',
                          },
                        })
                      }
                      className={inputCls}
                    >
                      <option value="private">Private (Review Safe)</option>
                      <option value="unlisted">Unlisted</option>
                      <option value="public">Public (Approval Required)</option>
                    </select>
                  </Field>
                </div>

                <label className="flex items-center gap-2 text-xs studio-text-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.publishing.autoQueueCompletedProjects}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        publishing: { ...draft.publishing, autoQueueCompletedProjects: e.target.checked },
                      })
                    }
                  />
                  <span>Automatically queue completed documentaries for approval &amp; the next 10:00 AM Uplika slot</span>
                </label>
              </div>

              {/* Setup Guide & Docs */}
              <AlertBox tone="info" title="Uplika YouTube Publishing Setup">
                1. Create an API key on Uplika (Dashboard → API Keys) with <code>accounts:read</code>, <code>posts:read</code>, and <code>posts:write</code> scopes.
                <br />
                2. Paste the key above, click <strong>Save Credentials</strong>, then click <strong>Test Connection</strong>.
                <br />
                3. Click <strong>Connect YouTube Account</strong> to authorize your YouTube channel in your browser, then return and refresh.
                <br />
                Docs:{' '}
                <a href="https://uplika.com/en/docs/youtube" target="_blank" rel="noreferrer" className="underline">
                  uplika.com/en/docs/youtube
                </a>{' '}
                ·{' '}
                <a href="https://uplika.com/en/docs/quickstart" target="_blank" rel="noreferrer" className="underline">
                  Quickstart
                </a>
              </AlertBox>
            </div>
          )}

          {category === 'Storage' && (
            <div className="space-y-3">
              <Field label="Projects Workspace Directory">
                <div className="flex gap-2">
                  <input
                    value={draft.general.projectsBaseDir}
                    onChange={(e) => setDraft({ ...draft, general: { ...draft.general, projectsBaseDir: e.target.value } })}
                    className={inputCls}
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={async () => {
                      const dir = await window.autoDoc.app.selectDirectory('Select Projects Workspace Folder');
                      if (dir) setDraft({ ...draft, general: { ...draft.general, projectsBaseDir: dir } });
                    }}
                  >
                    <FolderOpen className="w-3.5 h-3.5" /> Browse
                  </Button>
                </div>
              </Field>
            </div>
          )}

          {category === 'Automation' && (
            <div className="space-y-2.5 text-xs">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.automation.autoContinueBatches}
                  onChange={(e) => setDraft({ ...draft, automation: { ...draft.automation, autoContinueBatches: e.target.checked } })}
                />
                <span>Automatically continue image batches without manual prompts</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.automation.autoApproveCharacters}
                  onChange={(e) => setDraft({ ...draft, automation: { ...draft.automation, autoApproveCharacters: e.target.checked } })}
                />
                <span>Proceed automatically after generating character reference sheets</span>
              </label>
              <Field label="Max Concurrent Production Jobs">
                <input
                  type="number"
                  min={1}
                  max={4}
                  value={draft.automation.maxConcurrentJobs}
                  onChange={(e) => setDraft({ ...draft, automation: { ...draft.automation, maxConcurrentJobs: Number(e.target.value) || 2 } })}
                  className={`${inputCls} w-28`}
                />
              </Field>
            </div>
          )}

          {category === 'Notifications' && (
            <div className="space-y-2.5 text-xs">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.notifications.onStageComplete}
                  onChange={(e) => setDraft({ ...draft, notifications: { ...draft.notifications, onStageComplete: e.target.checked } })}
                />
                <span>Notify when production finishes</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.notifications.onFailure}
                  onChange={(e) => setDraft({ ...draft, notifications: { ...draft.notifications, onFailure: e.target.checked } })}
                />
                <span>Notify on stage error or quota fallback exhaustion</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.notifications.onApprovalNeeded}
                  onChange={(e) => setDraft({ ...draft, notifications: { ...draft.notifications, onApprovalNeeded: e.target.checked } })}
                />
                <span>Notify when publishing or character approval is needed</span>
              </label>
            </div>
          )}

          {category === 'Appearance' && (
            <div className="space-y-3">
              <Field label="Theme">
                <select
                  value={draft.appearance.theme}
                  onChange={(e) => setDraft({ ...draft, appearance: { ...draft.appearance, theme: e.target.value as 'dark' | 'light' } })}
                  className={`${inputCls} w-48`}
                >
                  <option value="dark">Dark Studio (Default)</option>
                  <option value="light">Light Studio</option>
                </select>
              </Field>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
