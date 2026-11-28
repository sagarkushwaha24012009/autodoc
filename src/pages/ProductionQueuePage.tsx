import { useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  FolderOpen,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  SkipForward,
  Square,
  UploadCloud,
} from 'lucide-react';
import { PIPELINE_STAGES } from '@shared/pipeline';
import { mediaUrl, useStudioStore } from '../store/useStudioStore';
import {
  AlertBox,
  Badge,
  Button,
  Card,
  EmptyState,
  ProgressBar,
  formatDuration,
  inputCls,
  statusTone,
} from '../components/ui';

export function ProductionQueuePage() {
  const {
    currentBundle,
    liveProgress,
    lastRouteDecision,
    youtubeStatus,
    setActiveNav,
    refreshCurrentBundle,
    refreshAll,
    setErrorBanner,
  } = useStudioStore();

  const [detailTab, setDetailTab] = useState<'stages' | 'batches' | 'script' | 'youtube' | 'logs'>('stages');
  const [editingScript, setEditingScript] = useState<string | null>(null);
  const [uploadingYt, setUploadingYt] = useState(false);

  if (!currentBundle) {
    return (
      <EmptyState
        icon={<Play className="w-5 h-5" />}
        title="No Project Selected"
        description="Create a new documentary or select an existing project from the top bar to monitor its 30-stage production pipeline."
        action={
          <Button variant="primary" onClick={() => setActiveNav('new_production')}>
            Start New Documentary
          </Button>
        }
      />
    );
  }

  const { project, stages, batches, research, script, voiceover, characters, scenes, thumbnails, youtubeMetadata, youtubeUpload, logs } =
    currentBundle;
  const prog = liveProgress[project.id];
  const completedCount = stages.filter((s) => s.status === 'completed' || s.status === 'skipped').length;
  const activeStage = stages.find((s) => s.status === 'running') ?? stages.find((s) => s.stageKey === project.currentStage);
  const failedStages = stages.filter((s) => s.status === 'failed');
  const generatedImages = scenes.filter((s) => s.imagePath && (s.imageStatus === 'completed' || s.imageStatus === 'verified')).length;

  const isRunning = project.status === 'running';
  const canResume = project.status === 'paused' || project.status === 'failed' || project.status === 'draft' || project.status === 'cancelled';

  const handleAction = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await refreshAll();
      await refreshCurrentBundle();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="max-w-7xl mx-auto space-y-4">
      {/* Top Status & Controls Header */}
      <Card className="p-4 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-lg font-semibold studio-text-primary">{project.name}</h1>
              <Badge tone={statusTone(project.status)}>{project.status.replace('_', ' ')}</Badge>
              <Badge tone="neutral">
                {completedCount}/{stages.length} Stages
              </Badge>
            </div>
            <p className="text-xs studio-text-secondary">
              {prog?.message || `Current Stage: ${activeStage?.stageName ?? project.currentStage}`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isRunning && (
              <Button variant="secondary" size="sm" onClick={() => void handleAction(() => window.autoDoc.pipeline.pause(project.id))}>
                <Pause className="w-3.5 h-3.5" /> Pause
              </Button>
            )}
            {canResume && (
              <Button variant="primary" size="sm" onClick={() => void handleAction(() => window.autoDoc.pipeline.resume(project.id))}>
                <Play className="w-3.5 h-3.5" /> {project.status === 'draft' ? 'Start Production' : 'Resume Production'}
              </Button>
            )}
            {(isRunning || project.status === 'queued') && (
              <Button variant="danger" size="sm" onClick={() => void handleAction(() => window.autoDoc.pipeline.cancel(project.id))}>
                <Square className="w-3.5 h-3.5" /> Cancel
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => void window.autoDoc.app.openFolder(project.rootPath)}>
              <FolderOpen className="w-3.5 h-3.5" /> Output Folder
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setActiveNav('video_editor')}>
              Open Video Editor
            </Button>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex justify-between text-xs studio-text-secondary tabular-nums">
            <span>Overall Pipeline Progress</span>
            <span>{project.overallProgress}%</span>
          </div>
          <ProgressBar
            value={project.overallProgress}
            tone={project.status === 'failed' ? 'danger' : project.status === 'completed' ? 'success' : 'info'}
          />
        </div>

        {/* Live Telemetry Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5 pt-1 text-xs">
          <div className="p-2.5 rounded-lg studio-elevated" title={lastRouteDecision?.reason || undefined}>
            <div className="text-[10px] studio-text-muted">Active Model</div>
            <div className="font-medium studio-text-primary truncate">{project.activeModel || '—'}</div>
            {lastRouteDecision && (
              <div className="text-[10px] text-cyan-400 truncate mt-0.5">{lastRouteDecision.taskLabel}</div>
            )}
          </div>
          <div className="p-2.5 rounded-lg studio-elevated">
            <div className="text-[10px] studio-text-muted">Current Phase</div>
            <div className="font-medium studio-text-primary truncate">{activeStage?.stageName || '—'}</div>
          </div>
          <div className="p-2.5 rounded-lg studio-elevated">
            <div className="text-[10px] studio-text-muted">Batch Progress</div>
            <div className="font-medium studio-text-primary tabular-nums">
              {batches.length > 0
                ? `Batch ${batches.filter((b) => b.status === 'completed').length}/${Math.max(batches.length, Math.ceil(scenes.length / project.config.imageBatchSize))}`
                : 'Not started'}
            </div>
          </div>
          <div className="p-2.5 rounded-lg studio-elevated">
            <div className="text-[10px] studio-text-muted">Generated Images</div>
            <div className="font-medium studio-text-primary tabular-nums">
              {generatedImages} / {scenes.length || '—'}
            </div>
          </div>
          <div className="p-2.5 rounded-lg studio-elevated">
            <div className="text-[10px] studio-text-muted">Failed Tasks</div>
            <div className="font-medium studio-text-primary tabular-nums">{failedStages.length}</div>
          </div>
          <div className="p-2.5 rounded-lg studio-elevated">
            <div className="text-[10px] studio-text-muted">Estimated Cost</div>
            <div className="font-medium text-emerald-400 tabular-nums">${project.estimatedCostUsd.toFixed(2)}</div>
          </div>
        </div>
      </Card>

      {/* Character Approval Prompt if paused at Stage 11 */}
      {project.status === 'waiting_approval' && project.currentStage === 'character_image_generation' && (
        <AlertBox tone="info" title="Inspect & Approve Character Reference Sheets">
          <div className="space-y-3 mt-1">
            <p>Review generated character references before scene image generation begins.</p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {characters.map((ch) => (
                <div key={ch.id} className="studio-surface p-2 rounded-lg space-y-1.5">
                  {ch.imagePath && (
                    <img src={mediaUrl(ch.imagePath)} alt={ch.tag} className="w-full h-24 object-cover rounded" />
                  )}
                  <div className="font-semibold text-xs studio-text-primary">{ch.tag}</div>
                  <div className="text-[11px] studio-text-muted">{ch.role}</div>
                </div>
              ))}
            </div>
            <Button
              variant="primary"
              size="sm"
              onClick={() => void handleAction(() => window.autoDoc.pipeline.approveCharacters(project.id))}
            >
              <CheckCircle2 className="w-3.5 h-3.5" /> Approve Characters & Continue
            </Button>
          </div>
        </AlertBox>
      )}

      {/* Sub-Navigation Tabs */}
      <div className="flex items-center gap-1.5 border-b studio-border pb-2 overflow-x-auto">
        {[
          { id: 'stages', label: `30-Stage Pipeline (${completedCount}/30)` },
          { id: 'batches', label: `Image Batches (${batches.length})` },
          { id: 'script', label: 'Research, Script & Voiceover' },
          { id: 'youtube', label: 'Thumbnail, Metadata & YouTube' },
          { id: 'logs', label: `Logs (${logs.length})` },
        ].map((t) => (
          <Button
            key={t.id}
            size="sm"
            variant={detailTab === t.id ? 'primary' : 'ghost'}
            onClick={() => setDetailTab(t.id as typeof detailTab)}
          >
            {t.label}
          </Button>
        ))}
      </div>

      {/* Tab: 30 Stages */}
      {detailTab === 'stages' && (
        <Card className="divide-y divide-[var(--border-subtle)]">
          {stages.map((st) => {
            const meta = PIPELINE_STAGES.find((m) => m.key === st.stageKey);
            return (
              <div key={st.id} className="p-3 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2.5">
                    <span className="text-xs font-semibold studio-text-primary">{st.stageName}</span>
                    <Badge tone={statusTone(st.status)}>{st.status.replace('_', ' ')}</Badge>
                    {st.activeModel && <span className="text-[11px] studio-text-muted">{st.activeModel}</span>}
                  </div>
                  {st.outputSummary && <p className="text-xs studio-text-secondary">{st.outputSummary}</p>}
                  {st.errorMessage && (
                    <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/25 rounded p-2 mt-1">
                      <strong>{st.errorCategory || 'Error'}:</strong> {st.errorMessage}
                      {st.recommendedAction && (
                        <div className="text-[11px] opacity-85 mt-0.5">Action: {st.recommendedAction}</div>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {st.status === 'running' && (
                    <span className="text-xs text-cyan-400 tabular-nums mr-2">{st.progress}%</span>
                  )}
                  {(st.status === 'failed' || st.status === 'paused' || st.status === 'completed') && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void handleAction(() => window.autoDoc.pipeline.retryStage(project.id, st.stageKey))}
                    >
                      <RefreshCw className="w-3 h-3" /> {st.status === 'completed' ? 'Re-run' : 'Retry'}
                    </Button>
                  )}
                  {meta?.optional && st.status !== 'completed' && st.status !== 'skipped' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void handleAction(() => window.autoDoc.pipeline.skipStage(project.id, st.stageKey))}
                    >
                      <SkipForward className="w-3 h-3" /> Skip
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </Card>
      )}

      {/* Tab: Image Batch Manager */}
      {detailTab === 'batches' && (
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold studio-text-primary">Automatic Batch-of-{project.config.imageBatchSize} Manager</h2>
            <span className="text-xs studio-text-muted">
              Completed: {generatedImages} / {scenes.length} scenes
            </span>
          </div>
          {batches.length === 0 ? (
            <p className="text-xs studio-text-muted py-6 text-center">Image batches will appear here once Stage 14 begins.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="studio-text-muted border-b studio-border">
                  <tr>
                    <th className="py-2 pr-3">Batch</th>
                    <th className="py-2 pr-3">Scene IDs</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">OK / Fail / Retries</th>
                    <th className="py-2 pr-3">Provider / Model</th>
                    <th className="py-2 pr-3">Duration</th>
                    <th className="py-2">Error</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {batches.map((b) => (
                    <tr key={b.id}>
                      <td className="py-2 pr-3 font-medium">#{b.batchNumber}</td>
                      <td className="py-2 pr-3 studio-text-secondary max-w-[240px] truncate">{b.sceneIds.join(', ')}</td>
                      <td className="py-2 pr-3"><Badge tone={statusTone(b.status)}>{b.status}</Badge></td>
                      <td className="py-2 pr-3 tabular-nums">{b.successCount} / {b.failedCount} / {b.retryCount}</td>
                      <td className="py-2 pr-3 studio-text-secondary">{b.provider} · {b.model}</td>
                      <td className="py-2 pr-3 tabular-nums">{(b.durationMs / 1000).toFixed(1)}s</td>
                      <td className="py-2 text-rose-400 max-w-[200px] truncate">{b.errorDetails || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* Tab: Research, Script & Voiceover */}
      {detailTab === 'script' && (
        <div className="space-y-4">
          {research && (
            <Card className="p-4 space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold studio-text-primary">Research Report (Confidence: {research.researchConfidence}%)</h3>
                <Badge tone="info">{research.sources.length} Sources</Badge>
              </div>
              <p className="text-xs studio-text-secondary">{research.topicOverview}</p>
              <div className="text-xs studio-text-primary"><strong>Chosen Angle:</strong> {research.chosenAngle}</div>
              {research.factCheckWarnings.length > 0 && (
                <div className="text-xs text-amber-300 bg-amber-500/10 p-2 rounded">
                  Fact-Check Notes: {research.factCheckWarnings.join(' · ')}
                </div>
              )}
            </Card>
          )}

          {voiceover && (
            <Card className="p-4 space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold studio-text-primary">
                  Voiceover Narration ({voiceover.voiceUsed} · {formatDuration(voiceover.totalDurationSeconds)})
                </h3>
                <Badge tone={voiceover.qualityCheck.passed ? 'success' : 'warning'}>
                  Peak {voiceover.qualityCheck.peakDb.toFixed(1)} dB
                </Badge>
              </div>
              <audio controls src={mediaUrl(voiceover.mergedFilePath)} className="w-full h-9" />
            </Card>
          )}

          {script && (
            <Card className="p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold studio-text-primary">
                  Documentary Script ({script.wordCount} words)
                </h3>
                <div className="flex gap-2">
                  {editingScript === null ? (
                    <Button size="sm" variant="secondary" onClick={() => setEditingScript(script.fullNarration)}>
                      Edit Full Narration
                    </Button>
                  ) : (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => setEditingScript(null)}>Cancel</Button>
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={async () => {
                          await window.autoDoc.projects.saveScript(project.id, {
                            ...script,
                            fullNarration: editingScript,
                            wordCount: editingScript.split(/\s+/).filter(Boolean).length,
                          });
                          setEditingScript(null);
                          await refreshCurrentBundle();
                        }}
                      >
                        Save Script
                      </Button>
                    </>
                  )}
                </div>
              </div>
              {editingScript !== null ? (
                <textarea
                  rows={14}
                  value={editingScript}
                  onChange={(e) => setEditingScript(e.target.value)}
                  className={`${inputCls} font-mono text-xs`}
                />
              ) : (
                <div className="space-y-3 max-h-[420px] overflow-y-auto pr-1">
                  {script.sections.map((sec) => (
                    <div key={sec.id} className="p-3 rounded-lg studio-elevated space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold studio-text-primary">{sec.title}</span>
                        <Badge tone="neutral">{sec.emotion}</Badge>
                      </div>
                      <p className="text-xs studio-text-secondary whitespace-pre-wrap leading-relaxed">{sec.narrationText}</p>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          )}
        </div>
      )}

      {/* Tab: Thumbnail, Metadata & YouTube Publishing Gate */}
      {detailTab === 'youtube' && (
        <div className="space-y-4">
          {thumbnails.length > 0 && (
            <Card className="p-4 space-y-3">
              <h3 className="text-sm font-semibold studio-text-primary">Generated YouTube Thumbnails (1280×720)</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {thumbnails.map((th) => (
                  <div
                    key={th.id}
                    onClick={async () => {
                      await window.autoDoc.projects.selectThumbnail(project.id, th.id);
                      await refreshCurrentBundle();
                    }}
                    className={`p-3 rounded-xl border cursor-pointer space-y-2 transition-colors ${
                      th.selected ? 'border-cyan-500 bg-cyan-500/10' : 'studio-border studio-elevated'
                    }`}
                  >
                    <img src={mediaUrl(th.finalImagePath)} alt={th.titleOverlay} className="w-full rounded-lg aspect-video object-cover" />
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold studio-text-primary">{th.titleOverlay}</span>
                      <Badge tone={th.selected ? 'info' : 'neutral'}>
                        {th.selected ? 'Selected' : `Contrast ${th.contrastScore}%`}
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {youtubeMetadata && (
            <Card className="p-4 space-y-3">
              <h3 className="text-sm font-semibold studio-text-primary">YouTube Metadata & Chapters</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-lg studio-elevated space-y-1">
                  <div className="studio-text-muted">Title</div>
                  <div className="font-semibold studio-text-primary">{youtubeMetadata.title}</div>
                  <div className="studio-text-muted pt-2">Tags</div>
                  <div className="studio-text-secondary">{youtubeMetadata.tags.join(', ')}</div>
                </div>
                <div className="p-3 rounded-lg studio-elevated space-y-1">
                  <div className="studio-text-muted">Chapters ({youtubeMetadata.chapters.length})</div>
                  {youtubeMetadata.chapters.map((c, i) => (
                    <div key={i} className="tabular-nums studio-text-secondary">
                      <span className="text-cyan-400 mr-2">{c.timestamp}</span>
                      {c.title}
                    </div>
                  ))}
                </div>
              </div>
            </Card>
          )}

          {/* Uplika Recommended Publishing Card */}
          <Card className="p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold studio-text-primary flex items-center gap-2">
                  <UploadCloud className="w-4 h-4 text-cyan-400" />
                  Uplika → YouTube Publishing (Optional Recommended Workflow)
                </h3>
                <p className="text-xs studio-text-secondary">
                  Review your rendered video, edit metadata, choose Private/Unlisted/Public visibility, and publish via Uplika without custom Google OAuth setup.
                </p>
              </div>
              <Button
                size="sm"
                variant="primary"
                onClick={async () => {
                  await window.autoDoc.publishing.prepareJob(project.id);
                  setActiveNav('publishing');
                }}
              >
                Open Publishing Review
              </Button>
            </div>
          </Card>

          {/* YouTube Publishing Gate */}
          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold studio-text-primary flex items-center gap-2">
                <UploadCloud className="w-4 h-4 text-cyan-400" />
                Official YouTube Publishing Workflow
              </h3>
              <Badge tone={youtubeStatus?.connected ? 'success' : 'warning'}>
                {youtubeStatus?.connected ? `Connected: ${youtubeStatus.channelTitle}` : 'YouTube Not Connected'}
              </Badge>
            </div>

            {!youtubeStatus?.connected ? (
              <AlertBox tone="warning" title="Connect YouTube OAuth First">
                Configure your Google Cloud Desktop OAuth Client ID & Secret and authorize your channel in{' '}
                <button onClick={() => setActiveNav('settings')} className="underline font-semibold cursor-pointer">
                  Settings → YouTube
                </button>.
              </AlertBox>
            ) : (
              <div className="space-y-3">
                <div className="p-3 rounded-lg studio-elevated flex flex-wrap items-center justify-between gap-3">
                  <label className="flex items-center gap-2.5 text-xs studio-text-primary cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(youtubeUpload?.approvedForPublic)}
                      onChange={async (e) => {
                        await window.autoDoc.youtube.approvePublicUpload(project.id, e.target.checked);
                        await refreshCurrentBundle();
                      }}
                    />
                    <span className="flex items-center gap-1.5">
                      <ShieldAlert className="w-4 h-4 text-amber-400" />
                      I reviewed the final video & metadata and approve publishing (required for Public upload).
                    </span>
                  </label>

                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={uploadingYt}
                      onClick={async () => {
                        setUploadingYt(true);
                        try {
                          await window.autoDoc.youtube.upload(project.id, 'private');
                          await refreshCurrentBundle();
                        } catch (err) {
                          setErrorBanner(err instanceof Error ? err.message : String(err));
                        } finally {
                          setUploadingYt(false);
                        }
                      }}
                    >
                      Upload as Private
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      loading={uploadingYt}
                      disabled={!youtubeUpload?.approvedForPublic}
                      onClick={async () => {
                        setUploadingYt(true);
                        try {
                          await window.autoDoc.youtube.upload(project.id, 'public');
                          await refreshCurrentBundle();
                        } catch (err) {
                          setErrorBanner(err instanceof Error ? err.message : String(err));
                        } finally {
                          setUploadingYt(false);
                        }
                      }}
                    >
                      Publish Publicly
                    </Button>
                  </div>
                </div>

                {youtubeUpload?.videoUrl && (
                  <AlertBox tone="success" title="Upload Verified on YouTube">
                    Video ID: <strong>{youtubeUpload.videoId}</strong> · Privacy: {youtubeUpload.privacyStatus} ·{' '}
                    <a
                      href={youtubeUpload.videoUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="underline inline-flex items-center gap-1"
                    >
                      {youtubeUpload.videoUrl} <ExternalLink className="w-3 h-3" />
                    </a>
                  </AlertBox>
                )}
              </div>
            )}
          </Card>
        </div>
      )}

      {/* Tab: Logs */}
      {detailTab === 'logs' && (
        <Card className="p-3 max-h-[500px] overflow-y-auto font-mono text-[11px] space-y-1.5">
          {logs.map((l) => (
            <div key={l.id} className="flex items-start gap-2 border-b border-[var(--border-subtle)]/50 pb-1">
              <span className="studio-text-muted shrink-0 tabular-nums">
                {new Date(l.createdAt).toLocaleTimeString()}
              </span>
              <Badge tone={statusTone(l.level === 'error' ? 'failed' : l.level === 'warn' ? 'warning' : l.level === 'success' ? 'completed' : 'info')}>
                {l.category}
              </Badge>
              <span className="studio-text-primary break-words">{l.message}</span>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}
