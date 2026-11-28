import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Film,
  FolderOpen,
  Pause,
  Play,
  Redo2,
  Replace,
  Save,
  Undo2,
  UploadCloud,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  CAMERA_MOVEMENTS,
  CAPTION_ANIMATIONS,
  MOTION_GRAPHICS,
  TRANSITIONS,
  type CameraMovement,
  type CaptionAnimation,
  type MotionGraphicType,
  type TransitionType,
} from '@shared/pipeline';
import type { OutputQuality, TimelineClip, TimelineProject } from '@shared/types';
import { mediaUrl, useStudioStore } from '../store/useStudioStore';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  ProgressBar,
  formatBytes,
  formatDuration,
  inputCls,
  statusTone,
} from '../components/ui';

export function VideoEditorPage() {
  const { currentBundle, renderProgress, refreshCurrentBundle, setErrorBanner, setActiveNav } = useStudioStore();
  const [draftTimeline, setDraftTimeline] = useState<TimelineProject | null>(null);
  const [undoStack, setUndoStack] = useState<TimelineProject[]>([]);
  const [redoStack, setRedoStack] = useState<TimelineProject[]>([]);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [zoomPxPerSec, setZoomPxPerSec] = useState(28);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [previewMode, setPreviewMode] = useState<'timeline' | 'rendered'>('timeline');
  const [renderedPreviewPath, setRenderedPreviewPath] = useState<string | null>(null);
  const [preset, setPreset] = useState<OutputQuality>('Standard');
  const [rendering, setRendering] = useState(false);
  const [saving, setSaving] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (currentBundle?.timeline) {
      setDraftTimeline(structuredClone(currentBundle.timeline));
      setUndoStack([]);
      setRedoStack([]);
      const firstVideo = currentBundle.timeline.tracks.find((t) => t.type === 'video')?.clips[0];
      setSelectedClipId(firstVideo?.id ?? null);
    } else {
      setDraftTimeline(null);
    }
    if (currentBundle?.renderResult?.outputPath) {
      setRenderedPreviewPath(currentBundle.renderResult.outputPath);
    }
  }, [currentBundle?.project.id, currentBundle?.timeline?.updatedAt, currentBundle?.renderResult?.renderedAt]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
        return;
      }
      if (e.code === 'Space' && previewMode === 'timeline') {
        e.preventDefault();
        togglePlay();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const voiceoverPath = currentBundle?.voiceover?.mergedFilePath;
  const activeProg = currentBundle ? renderProgress[currentBundle.project.id] : undefined;

  const commitTimelineEdit = (updater: (tl: TimelineProject) => TimelineProject) => {
    if (!draftTimeline) return;
    setUndoStack((prev) => [...prev.slice(-29), structuredClone(draftTimeline)]);
    setRedoStack([]);
    setDraftTimeline(updater(structuredClone(draftTimeline)));
  };

  const handleUndo = () => {
    if (undoStack.length === 0 || !draftTimeline) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((r) => [...r, structuredClone(draftTimeline)]);
    setDraftTimeline(prev);
  };

  const handleRedo = () => {
    if (redoStack.length === 0 || !draftTimeline) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((s) => [...s, structuredClone(draftTimeline)]);
    setDraftTimeline(next);
  };

  const togglePlay = () => {
    const aud = audioRef.current;
    if (!aud) {
      setIsPlaying((p) => !p);
      return;
    }
    if (aud.paused) {
      aud.currentTime = playheadSec;
      void aud.play();
      setIsPlaying(true);
    } else {
      aud.pause();
      setIsPlaying(false);
    }
  };

  const seekTo = (sec: number) => {
    const clamped = Math.max(0, Math.min(draftTimeline?.totalDurationSec ?? 0, sec));
    setPlayheadSec(clamped);
    if (audioRef.current) audioRef.current.currentTime = clamped;
  };

  const selectedClip: TimelineClip | null = useMemo(() => {
    if (!draftTimeline || !selectedClipId) return null;
    for (const tr of draftTimeline.tracks) {
      const found = tr.clips.find((c) => c.id === selectedClipId);
      if (found) return found;
    }
    return null;
  }, [draftTimeline, selectedClipId]);

  const activeVisualClip = useMemo(() => {
    const vTrack = draftTimeline?.tracks.find((t) => t.type === 'video');
    if (!vTrack) return null;
    return (
      vTrack.clips.find((c) => playheadSec >= c.startSec && playheadSec <= c.endSec) ??
      vTrack.clips[vTrack.clips.length - 1] ??
      null
    );
  }, [draftTimeline, playheadSec]);

  const activeCaptionClip = useMemo(() => {
    const cTrack = draftTimeline?.tracks.find((t) => t.type === 'caption');
    if (!cTrack || cTrack.muted || !draftTimeline?.captionSettings.enabled) return null;
    return cTrack.clips.find((c) => playheadSec >= c.startSec && playheadSec <= c.endSec) ?? null;
  }, [draftTimeline, playheadSec]);

  if (!currentBundle) {
    return (
      <EmptyState
        icon={<Film className="w-5 h-5" />}
        title="No Project Selected"
        description="Select a documentary project to edit its multi-track timeline, captions, camera movements, transitions, and render final MP4."
        action={<Button variant="primary" onClick={() => setActiveNav('projects')}>Browse Projects</Button>}
      />
    );
  }

  if (!draftTimeline) {
    return (
      <EmptyState
        icon={<Film className="w-5 h-5" />}
        title="Timeline Not Constructed Yet"
        description="Run the documentary production pipeline up through Stage 17 (Timeline Construction) before opening the multi-track editor."
        action={
          <Button variant="primary" onClick={() => setActiveNav('production_queue')}>
            View Production Monitor
          </Button>
        }
      />
    );
  }

  const updateSelectedClip = (patch: Partial<TimelineClip>) => {
    if (!selectedClip) return;
    commitTimelineEdit((tl) => {
      for (const tr of tl.tracks) {
        const idx = tr.clips.findIndex((c) => c.id === selectedClip.id);
        if (idx !== -1) {
          tr.clips[idx] = { ...tr.clips[idx], ...patch };
          if (patch.startSec !== undefined || patch.endSec !== undefined) {
            tr.clips[idx].durationSec = Math.max(0.2, tr.clips[idx].endSec - tr.clips[idx].startSec);
          }
          break;
        }
      }
      return tl;
    });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await window.autoDoc.projects.saveTimeline(currentBundle.project.id, draftTimeline);
      await refreshCurrentBundle();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRender = async (previewOnly: boolean) => {
    setRendering(true);
    try {
      await window.autoDoc.projects.saveTimeline(currentBundle.project.id, draftTimeline);
      const res = await window.autoDoc.pipeline.renderVideo(currentBundle.project.id, preset, previewOnly);
      setRenderedPreviewPath(res.outputPath);
      setPreviewMode('rendered');
      await refreshCurrentBundle();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setRendering(false);
    }
  };

  const totalWidthPx = Math.max(700, Math.ceil(draftTimeline.totalDurationSec * zoomPxPerSec));

  return (
    <div className="max-w-[1600px] mx-auto space-y-3">
      {/* Top Toolbar */}
      <Card className="p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h1 className="text-sm font-semibold studio-text-primary">{currentBundle.project.name}</h1>
          <Badge tone="neutral">{formatDuration(draftTimeline.totalDurationSec)}</Badge>
          <Badge tone="info">{draftTimeline.width}×{draftTimeline.height} · {draftTimeline.fps}fps</Badge>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" disabled={undoStack.length === 0} onClick={handleUndo} title="Undo">
            <Undo2 className="w-3.5 h-3.5" /> Undo
          </Button>
          <Button size="sm" variant="ghost" disabled={redoStack.length === 0} onClick={handleRedo} title="Redo">
            <Redo2 className="w-3.5 h-3.5" /> Redo
          </Button>
          <div className="h-4 w-px bg-[var(--border-subtle)]" />
          <Button size="sm" variant="secondary" loading={saving} onClick={() => void handleSave()}>
            <Save className="w-3.5 h-3.5" /> Save Project
          </Button>
          <select
            value={preset}
            onChange={(e) => setPreset(e.target.value as OutputQuality)}
            className={`${inputCls} w-32 py-1 text-xs`}
          >
            <option value="Draft">Draft (720p)</option>
            <option value="Standard">Standard (1080p)</option>
            <option value="High Quality">High Quality</option>
          </select>
          <Button size="sm" variant="secondary" loading={rendering} onClick={() => void handleRender(true)}>
            Render Preview
          </Button>
          <Button size="sm" variant="primary" loading={rendering} onClick={() => void handleRender(false)}>
            Render Final MP4
          </Button>
          {rendering && (
            <Button
              size="sm"
              variant="danger"
              onClick={() => void window.autoDoc.pipeline.cancelRender(currentBundle.project.id)}
            >
              Cancel Render
            </Button>
          )}
        </div>
      </Card>

      {/* Render Progress Banner */}
      {(rendering || (activeProg && activeProg.percent > 0 && activeProg.percent < 100)) && (
        <Card className="p-3 space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium studio-text-primary">{activeProg?.phase || 'Rendering with FFmpeg...'}</span>
            <span className="tabular-nums studio-text-secondary">
              {activeProg?.percent ?? 0}% {activeProg?.etaSeconds != null ? `· ETA ${activeProg.etaSeconds}s` : ''}
            </span>
          </div>
          <ProgressBar value={activeProg?.percent ?? 0} />
        </Card>
      )}

      {/* Main Split: Preview + Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        {/* Video / Timeline Preview Canvas */}
        <Card className="lg:col-span-2 p-3 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant={previewMode === 'timeline' ? 'primary' : 'ghost'}
                onClick={() => setPreviewMode('timeline')}
              >
                Timeline Preview
              </Button>
              <Button
                size="sm"
                variant={previewMode === 'rendered' ? 'primary' : 'ghost'}
                disabled={!renderedPreviewPath}
                onClick={() => setPreviewMode('rendered')}
              >
                Rendered MP4 Player
              </Button>
            </div>
            {currentBundle.renderResult?.verified && (
              <div className="flex items-center gap-2 text-xs">
                <Badge tone="success">
                  <CheckCircle2 className="w-3 h-3" /> Verified MP4 ({formatBytes(currentBundle.renderResult.fileSizeBytes)})
                </Badge>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void window.autoDoc.app.openFolder(currentBundle.renderResult!.outputPath)}
                >
                  <FolderOpen className="w-3.5 h-3.5" /> Open
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={async () => {
                    await window.autoDoc.publishing.prepareJob(currentBundle.project.id);
                    setActiveNav('publishing');
                  }}
                >
                  <UploadCloud className="w-3.5 h-3.5" /> Publish to YouTube
                </Button>
              </div>
            )}
          </div>

          {previewMode === 'rendered' && renderedPreviewPath ? (
            <video
              controls
              src={mediaUrl(renderedPreviewPath)}
              className="w-full aspect-video rounded-lg bg-black"
            />
          ) : (
            <div className="relative w-full aspect-video rounded-lg bg-black overflow-hidden border studio-border flex items-center justify-center">
              {activeVisualClip?.filePath ? (
                <img
                  src={mediaUrl(activeVisualClip.filePath)}
                  alt={activeVisualClip.label}
                  className="w-full h-full object-contain"
                />
              ) : (
                <span className="text-xs studio-text-muted">No visual frame at {formatDuration(playheadSec)}</span>
              )}

              {activeVisualClip && (
                <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5">
                  <Badge tone="info">{activeVisualClip.sceneId || activeVisualClip.label}</Badge>
                  {activeVisualClip.cameraMovement && (
                    <Badge tone="neutral">{activeVisualClip.cameraMovement}</Badge>
                  )}
                  {activeVisualClip.redCross && <Badge tone="danger">Red X</Badge>}
                </div>
              )}

              {activeCaptionClip && (
                <div
                  className={`absolute left-8 right-8 text-center px-3 py-1.5 rounded bg-black/70 font-bold text-lg ${
                    draftTimeline.captionSettings.position === 'top' ? 'top-6' : 'bottom-6'
                  }`}
                  style={{ color: draftTimeline.captionSettings.color }}
                >
                  {activeCaptionClip.captionText}
                </div>
              )}
            </div>
          )}

          {/* Transport Controls */}
          <div className="flex items-center gap-3">
            <Button size="sm" variant="primary" onClick={togglePlay}>
              {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {isPlaying ? 'Pause' : 'Play'}
            </Button>
            <input
              type="range"
              min={0}
              max={draftTimeline.totalDurationSec}
              step={0.1}
              value={playheadSec}
              onChange={(e) => seekTo(Number(e.target.value))}
              className="flex-1 accent-cyan-400"
            />
            <span className="text-xs tabular-nums studio-text-secondary">
              {formatDuration(playheadSec)} / {formatDuration(draftTimeline.totalDurationSec)}
            </span>
            {voiceoverPath && (
              <audio
                ref={audioRef}
                src={mediaUrl(voiceoverPath)}
                onTimeUpdate={(e) => setPlayheadSec((e.target as HTMLAudioElement).currentTime)}
                onEnded={() => setIsPlaying(false)}
                className="hidden"
              />
            )}
          </div>
        </Card>

        {/* Clip & Caption Inspector */}
        <Card className="p-3.5 space-y-3 max-h-[480px] overflow-y-auto">
          <h2 className="text-xs font-semibold uppercase tracking-wider studio-text-muted">
            {selectedClip ? `Inspector · ${selectedClip.label}` : 'Caption & Timeline Settings'}
          </h2>

          {selectedClip && (
            <div className="space-y-2.5 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <Field label="Start (sec)">
                  <input
                    type="number"
                    step={0.1}
                    min={0}
                    value={Number(selectedClip.startSec.toFixed(2))}
                    onChange={(e) => updateSelectedClip({ startSec: Math.max(0, Number(e.target.value) || 0) })}
                    className={inputCls}
                  />
                </Field>
                <Field label="End (sec)">
                  <input
                    type="number"
                    step={0.1}
                    min={selectedClip.startSec + 0.3}
                    value={Number(selectedClip.endSec.toFixed(2))}
                    onChange={(e) =>
                      updateSelectedClip({ endSec: Math.max(selectedClip.startSec + 0.3, Number(e.target.value) || 1) })
                    }
                    className={inputCls}
                  />
                </Field>
              </div>

              {selectedClip.type === 'image' && (
                <>
                  <Field label="Camera Movement">
                    <select
                      value={selectedClip.cameraMovement || 'Slow Zoom In'}
                      onChange={(e) => updateSelectedClip({ cameraMovement: e.target.value as CameraMovement })}
                      className={inputCls}
                    >
                      {CAMERA_MOVEMENTS.map((cm) => (
                        <option key={cm} value={cm}>
                          {cm}
                        </option>
                      ))}
                    </select>
                  </Field>

                  <Field label="Transition">
                    <select
                      value={selectedClip.transition || 'Cross-Dissolve'}
                      onChange={(e) => updateSelectedClip({ transition: e.target.value as TransitionType })}
                      className={inputCls}
                    >
                      {TRANSITIONS.map((tr) => (
                        <option key={tr} value={tr}>
                          {tr}
                        </option>
                      ))}
                    </select>
                  </Field>

                  <Field label="Motion Graphic">
                    <select
                      value={selectedClip.motionGraphic || 'None'}
                      onChange={(e) => updateSelectedClip({ motionGraphic: e.target.value as MotionGraphicType })}
                      className={inputCls}
                    >
                      {MOTION_GRAPHICS.map((mg) => (
                        <option key={mg} value={mg}>
                          {mg}
                        </option>
                      ))}
                    </select>
                  </Field>

                  <Field label="Overlay / Callout Text">
                    <input
                      value={selectedClip.motionGraphicText || ''}
                      onChange={(e) => updateSelectedClip({ motionGraphicText: e.target.value })}
                      placeholder="Optional graphic label..."
                      className={inputCls}
                    />
                  </Field>

                  <div className="flex items-center justify-between pt-1">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(selectedClip.redCross)}
                        onChange={(e) => updateSelectedClip({ redCross: e.target.checked })}
                      />
                      <span>Negation Red X Mark</span>
                    </label>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={async () => {
                        const file = await window.autoDoc.app.selectFile([
                          { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] },
                        ]);
                        if (file) updateSelectedClip({ filePath: file });
                      }}
                    >
                      <Replace className="w-3 h-3" /> Swap Image
                    </Button>
                  </div>
                </>
              )}

              {selectedClip.type === 'caption' && (
                <Field label="Caption Text">
                  <textarea
                    rows={2}
                    value={selectedClip.captionText || ''}
                    onChange={(e) =>
                      updateSelectedClip({ captionText: e.target.value, label: e.target.value })
                    }
                    className={inputCls}
                  />
                </Field>
              )}

              {(selectedClip.type === 'voiceover' || selectedClip.type === 'music' || selectedClip.type === 'sfx') && (
                <Field label={`Clip Volume (${Math.round(selectedClip.volume * 100)}%)`}>
                  <input
                    type="range"
                    min={0}
                    max={1.5}
                    step={0.05}
                    value={selectedClip.volume}
                    onChange={(e) => updateSelectedClip({ volume: Number(e.target.value) })}
                    className="w-full accent-cyan-400"
                  />
                </Field>
              )}
            </div>
          )}

          {/* Global Caption Style */}
          <div className="pt-3 border-t studio-border space-y-2 text-xs">
            <div className="font-semibold studio-text-primary">Global Caption Style</div>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Animation">
                <select
                  value={draftTimeline.captionSettings.animation}
                  onChange={(e) =>
                    commitTimelineEdit((tl) => {
                      tl.captionSettings.animation = e.target.value as CaptionAnimation;
                      return tl;
                    })
                  }
                  className={inputCls}
                >
                  {CAPTION_ANIMATIONS.map((ca) => (
                    <option key={ca} value={ca}>
                      {ca}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Position">
                <select
                  value={draftTimeline.captionSettings.position}
                  onChange={(e) =>
                    commitTimelineEdit((tl) => {
                      tl.captionSettings.position = e.target.value as 'bottom' | 'lower-third' | 'top';
                      return tl;
                    })
                  }
                  className={inputCls}
                >
                  <option value="bottom">Bottom</option>
                  <option value="lower-third">Lower Third</option>
                  <option value="top">Top</option>
                </select>
              </Field>
            </div>
          </div>
        </Card>
      </div>

      {/* Multi-Track Timeline */}
      <Card className="p-3 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold studio-text-primary">Multi-Track Timeline</span>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => setZoomPxPerSec((z) => Math.max(8, z - 6))}>
              <ZoomOut className="w-3.5 h-3.5" />
            </Button>
            <span className="text-[11px] studio-text-muted tabular-nums">{zoomPxPerSec}px/s</span>
            <Button size="sm" variant="ghost" onClick={() => setZoomPxPerSec((z) => Math.min(80, z + 6))}>
              <ZoomIn className="w-3.5 h-3.5" />
            </Button>
          </div>
        </div>

        <div className="flex border studio-border rounded-lg overflow-hidden">
          {/* Track Headers */}
          <div className="w-48 shrink-0 bg-[var(--bg-elevated)] border-r studio-border">
            <div className="h-7 border-b studio-border px-2 flex items-center text-[10px] studio-text-muted">
              Tracks
            </div>
            {draftTimeline.tracks.map((tr) => (
              <div key={tr.id} className="h-12 border-b studio-border px-2.5 flex items-center justify-between gap-2 text-xs">
                <span className="truncate font-medium studio-text-primary">{tr.name}</span>
                <div className="flex items-center gap-1">
                  {(tr.type === 'music' || tr.type === 'sfx' || tr.type === 'voiceover') && (
                    <input
                      type="range"
                      min={0}
                      max={1.2}
                      step={0.05}
                      value={tr.volume}
                      title="Track Volume"
                      onChange={(e) =>
                        commitTimelineEdit((tl) => {
                          const target = tl.tracks.find((x) => x.id === tr.id);
                          if (target) target.volume = Number(e.target.value);
                          return tl;
                        })
                      }
                      className="w-12 accent-cyan-400"
                    />
                  )}
                  <button
                    onClick={() =>
                      commitTimelineEdit((tl) => {
                        const target = tl.tracks.find((x) => x.id === tr.id);
                        if (target) target.muted = !target.muted;
                        return tl;
                      })
                    }
                    className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer"
                    title={tr.muted ? 'Unmute Track' : 'Mute Track'}
                  >
                    {tr.muted ? <VolumeX className="w-3.5 h-3.5 text-rose-400" /> : <Volume2 className="w-3.5 h-3.5 studio-text-muted" />}
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Scrollable Track Lanes */}
          <div className="flex-1 overflow-x-auto relative bg-[var(--bg-base)]">
            <div style={{ width: totalWidthPx }} className="relative">
              {/* Time Ruler */}
              <div
                onClick={(e) => {
                  const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
                  const x = e.clientX - rect.left;
                  seekTo(x / zoomPxPerSec);
                }}
                className="h-7 border-b studio-border relative cursor-pointer bg-[var(--bg-panel)]"
              >
                {Array.from({ length: Math.ceil(draftTimeline.totalDurationSec / 5) + 1 }).map((_, idx) => {
                  const sec = idx * 5;
                  return (
                    <span
                      key={sec}
                      style={{ left: sec * zoomPxPerSec }}
                      className="absolute top-1 text-[10px] studio-text-muted border-l studio-border pl-1 tabular-nums"
                    >
                      {formatDuration(sec)}
                    </span>
                  );
                })}
              </div>

              {/* Playhead Line */}
              <div
                style={{ left: playheadSec * zoomPxPerSec }}
                className="absolute top-0 bottom-0 w-0.5 bg-cyan-400 z-20 pointer-events-none"
              />

              {/* Tracks */}
              {draftTimeline.tracks.map((tr) => {
                const clipTone =
                  tr.type === 'video'
                    ? 'bg-cyan-500/20 border-cyan-500/40 text-cyan-200'
                    : tr.type === 'voiceover'
                      ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-200'
                      : tr.type === 'music'
                        ? 'bg-indigo-500/20 border-indigo-500/40 text-indigo-200'
                        : tr.type === 'sfx'
                          ? 'bg-amber-500/20 border-amber-500/40 text-amber-200'
                          : tr.type === 'caption'
                            ? 'bg-slate-500/25 border-slate-400/40 text-slate-200'
                            : 'bg-pink-500/20 border-pink-500/40 text-pink-200';
                return (
                  <div key={tr.id} className="h-12 border-b studio-border relative">
                    {tr.clips.map((c) => {
                      const left = c.startSec * zoomPxPerSec;
                      const width = Math.max(18, (c.endSec - c.startSec) * zoomPxPerSec);
                      const isSel = selectedClipId === c.id;
                      return (
                        <div
                          key={c.id}
                          onClick={() => {
                            setSelectedClipId(c.id);
                            seekTo(c.startSec);
                          }}
                          style={{ left, width }}
                          title={`${c.label} (${formatDuration(c.startSec)} - ${formatDuration(c.endSec)})`}
                          className={`absolute top-1.5 bottom-1.5 rounded border px-1.5 flex items-center text-[10px] font-medium truncate cursor-pointer ${clipTone} ${
                            isSel ? 'ring-2 ring-white' : ''
                          }`}
                        >
                          {c.label}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Quality Control Summary Strip */}
        {currentBundle.qualityReport && (
          <div className="pt-2 flex flex-wrap items-center gap-2 text-xs">
            <Badge tone={statusTone(currentBundle.qualityReport.overallPassed ? 'pass' : 'fail')}>
              QC Score: {currentBundle.qualityReport.score}/100
            </Badge>
            {currentBundle.qualityReport.checks.map((ch) => (
              <Badge key={ch.code} tone={statusTone(ch.status)}>
                {ch.label}
              </Badge>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
