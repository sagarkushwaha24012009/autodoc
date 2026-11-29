import { useEffect, useMemo, useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  FolderOpen,
  Play,
  RefreshCw,
  ShieldAlert,
  Square,
  UploadCloud,
  Video,
} from 'lucide-react';
import type { PublishingJobRecord } from '@shared/types';
import { mediaUrl, useStudioStore } from '../store/useStudioStore';
import {
  AlertBox,
  Badge,
  Button,
  Card,
  ConfirmModal,
  EmptyState,
  Field,
  ProgressBar,
  formatBytes,
  formatDuration,
  inputCls,
  statusTone,
} from '../components/ui';

const YOUTUBE_CATEGORIES = [
  { id: '27', name: 'Education' },
  { id: '28', name: 'Science & Technology' },
  { id: '22', name: 'People & Blogs' },
  { id: '24', name: 'Entertainment' },
  { id: '1', name: 'Film & Animation' },
  { id: '25', name: 'News & Politics' },
  { id: '26', name: 'Howto & Style' },
];

function computeFormattedTagsLength(tags: string[]): number {
  let total = 0;
  tags.forEach((raw, idx) => {
    const t = raw.trim();
    if (!t) return;
    if (idx > 0) total += 1;
    total += t.includes(' ') ? t.length + 2 : t.length;
  });
  return total;
}

export function PublishingPage() {
  const {
    currentBundle,
    uplikaStatus,
    schedulerStatus,
    publishingJobs,
    refreshPublishing,
    refreshCurrentBundle,
    setActiveNav,
    setErrorBanner,
  } = useStudioStore();
  const [tickingScheduler, setTickingScheduler] = useState(false);
  const [queueingSlot, setQueueingSlot] = useState(false);

  const [filePath, setFilePath] = useState('');
  const [thumbnailPath, setThumbnailPath] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [categoryId, setCategoryId] = useState('27');
  const [destinationAccountId, setDestinationAccountId] = useState('');
  const [privacyStatus, setPrivacyStatus] = useState<'private' | 'unlisted' | 'public'>('private');
  const [scheduleMode, setScheduleMode] = useState<'none' | 'youtube_publish_at' | 'uplika_scheduled_at'>('none');
  const [scheduledLocal, setScheduledLocal] = useState('');
  const [containsSyntheticMedia, setContainsSyntheticMedia] = useState(true);
  const [defaultLanguage, setDefaultLanguage] = useState('en');
  const [madeForKids, setMadeForKids] = useState(false);

  const [validation, setValidation] = useState<{ valid: boolean; errors: string[]; warnings: string[] } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const activeYouTubeAccounts = useMemo(
    () => (uplikaStatus?.youtubeAccounts ?? []).filter((a) => a.status === 'active'),
    [uplikaStatus]
  );

  useEffect(() => {
    if (!currentBundle) return;
    const thumb = currentBundle.thumbnails.find((t) => t.selected) ?? currentBundle.thumbnails[0] ?? null;
    const meta = currentBundle.youtubeMetadata;
    const chapterBlock =
      meta && meta.chapters.length > 0
        ? `\n\nChapters:\n${meta.chapters.map((c) => `${c.timestamp} ${c.title}`).join('\n')}`
        : '';

    setFilePath(currentBundle.renderResult?.outputPath ?? '');
    setThumbnailPath(thumb?.finalImagePath ?? null);
    setTitle((meta?.title || currentBundle.project.name || '').slice(0, 100));
    setDescription(
      meta
        ? `${meta.description}${chapterBlock}`.slice(0, 4950)
        : currentBundle.script?.hook || currentBundle.project.topic
    );
    setTagsText((meta?.tags ?? []).join(', '));
    setCategoryId(meta?.categoryId || '27');
    setPrivacyStatus('private'); // Always default to PRIVATE for safety!
    setMadeForKids(meta?.madeForKids ?? false);
  }, [currentBundle?.project.id, currentBundle?.renderResult?.outputPath]);

  useEffect(() => {
    if (!destinationAccountId && activeYouTubeAccounts.length > 0) {
      setDestinationAccountId(activeYouTubeAccounts[0].id);
    }
  }, [activeYouTubeAccounts, destinationAccountId]);

  const parsedTags = useMemo(
    () => tagsText.split(',').map((t) => t.trim()).filter(Boolean),
    [tagsText]
  );
  const descUtf8Bytes = useMemo(() => new TextEncoder().encode(description).length, [description]);
  const tagsTotalLen = useMemo(() => computeFormattedTagsLength(parsedTags), [parsedTags]);

  const isPredictedShort = Boolean(
    currentBundle?.renderResult &&
      currentBundle.renderResult.width <= currentBundle.renderResult.height &&
      currentBundle.renderResult.durationSec <= 180
  );

  const isoScheduledAt = useMemo(() => {
    if (scheduleMode === 'none' || !scheduledLocal) return null;
    const dt = new Date(scheduledLocal);
    if (Number.isNaN(dt.getTime())) return null;
    return dt.toISOString();
  }, [scheduleMode, scheduledLocal]);

  useEffect(() => {
    if (!currentBundle || !filePath) {
      setValidation(null);
      return;
    }
    const timer = setTimeout(() => {
      void window.autoDoc.publishing
        .validateMetadata({
          title,
          description,
          tags: parsedTags,
          privacyStatus,
          scheduledAt: isoScheduledAt,
          scheduleMode,
          filePath,
          thumbnailPath,
          isVerticalOrSquareShort: isPredictedShort,
        })
        .then(setValidation)
        .catch(() => {});
    }, 150);
    return () => clearTimeout(timer);
  }, [currentBundle, filePath, thumbnailPath, title, description, parsedTags, privacyStatus, isoScheduledAt, scheduleMode, isPredictedShort]);

  const selectedAccount = activeYouTubeAccounts.find((a) => a.id === destinationAccountId) ?? null;

  const executeUpload = async (publicApproved: boolean) => {
    if (!currentBundle) return;
    setSubmitting(true);
    try {
      await window.autoDoc.publishing.startUpload({
        projectId: currentBundle.project.id,
        filePath,
        thumbnailPath,
        title: title.trim(),
        description,
        tags: parsedTags,
        categoryId,
        destinationAccountId,
        privacyStatus,
        scheduledAt: isoScheduledAt,
        scheduleMode,
        containsSyntheticMedia,
        defaultLanguage,
        madeForKids,
        publicApproved,
      });
      setConfirmOpen(false);
      await refreshPublishing();
      await refreshCurrentBundle();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handlePublishClick = () => {
    if (!destinationAccountId) {
      setErrorBanner('Connect and select a destination YouTube channel in Settings → Publishing first.');
      return;
    }
    if (privacyStatus === 'public' || scheduleMode !== 'none') {
      setConfirmOpen(true);
      return;
    }
    void executeUpload(false);
  };

  const renderResult = currentBundle?.renderResult;

  return (
    <div className="max-w-7xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight studio-text-primary">
            YouTube Publishing & Upload Manager
          </h1>
          <p className="text-xs studio-text-secondary mt-0.5">
            Review rendered video and metadata, approve visibility, and publish to YouTube via Uplika.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Badge tone={statusTone(uplikaStatus?.status || 'disabled')}>
            Uplika: {uplikaStatus?.status.replace('_', ' ') ?? 'unknown'}
          </Badge>
          <Button size="sm" variant="secondary" onClick={() => setActiveNav('settings')}>
            Uplika Settings
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void refreshPublishing()}>
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </Button>
        </div>
      </div>

      {(!uplikaStatus?.enabled || uplikaStatus.status !== 'connected' || activeYouTubeAccounts.length === 0) && (
        <AlertBox
          tone="warning"
          title={
            !uplikaStatus?.enabled
              ? 'Uplika Publishing Is Disabled'
              : uplikaStatus.status !== 'connected'
                ? 'Uplika API Key Setup Needed'
                : 'No Connected YouTube Channel in Uplika'
          }
        >
          {!uplikaStatus?.enabled
            ? 'Enable Uplika under Settings → Publishing to upload documentaries through Uplika.'
            : uplikaStatus.status !== 'connected'
              ? uplikaStatus.lastError || 'Add and test your Uplika API key under Settings → Publishing.'
              : 'Your Uplika API key is connected, but no YouTube channel is linked yet. Connect your channel under Settings → Publishing.'}{' '}
          <button onClick={() => setActiveNav('settings')} className="underline font-semibold cursor-pointer">
            Open Publishing Settings
          </button>
        </AlertBox>
      )}

      {/* Daily 10:00 AM Automated Uplika Scheduler */}
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <CalendarClock className="w-5 h-5 text-cyan-400 shrink-0" />
            <div>
              <div className="text-sm font-semibold studio-text-primary flex flex-wrap items-center gap-2">
                Daily Uplika Upload Schedule
                <Badge tone={schedulerStatus?.enabled ? 'success' : 'neutral'}>
                  {schedulerStatus?.enabled
                    ? `${schedulerStatus.cronExpression} · ${schedulerStatus.targetTime} (${schedulerStatus.timeZone})`
                    : 'Scheduler Paused'}
                </Badge>
              </div>
              <div className="text-xs studio-text-muted">
                Next Slot:{' '}
                <strong className="studio-text-primary">
                  {schedulerStatus?.nextRunIso
                    ? `${schedulerStatus.nextSlotDate} ${schedulerStatus.targetTime} (${new Date(schedulerStatus.nextRunIso).toLocaleString()})`
                    : '10:00 Asia/Kolkata'}
                </strong>
                {schedulerStatus?.lastDispatchedDate ? ` · Last Dispatched: ${schedulerStatus.lastDispatchedDate}` : ''}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {currentBundle?.renderResult?.outputPath && (
              <Button
                size="sm"
                variant="primary"
                loading={queueingSlot}
                disabled={uplikaStatus?.status !== 'connected'}
                onClick={async () => {
                  setQueueingSlot(true);
                  try {
                    await window.autoDoc.publishing.queueForDailySlot(currentBundle.project.id);
                    await refreshPublishing();
                    await refreshCurrentBundle();
                  } catch (err) {
                    setErrorBanner(err instanceof Error ? err.message : String(err));
                  } finally {
                    setQueueingSlot(false);
                  }
                }}
              >
                <CalendarClock className="w-3.5 h-3.5" /> Queue Current Video for 10:00 AM
              </Button>
            )}
            <Button
              size="sm"
              variant="secondary"
              loading={tickingScheduler}
              onClick={async () => {
                setTickingScheduler(true);
                try {
                  await window.autoDoc.publishing.runSchedulerTick();
                  await refreshPublishing();
                } catch (err) {
                  setErrorBanner(err instanceof Error ? err.message : String(err));
                } finally {
                  setTickingScheduler(false);
                }
              }}
            >
              <Play className="w-3.5 h-3.5" /> Run Scheduler Check
            </Button>
          </div>
        </div>

        {(schedulerStatus?.recentRuns?.length ?? 0) > 0 && (
          <div className="space-y-1.5 pt-2 border-t studio-border">
            <div className="text-[11px] font-medium studio-text-secondary">Recent Daily Scheduler Logs (Idempotent)</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
              {schedulerStatus!.recentRuns.slice(0, 4).map((run, idx) => (
                <div key={`${run.dateKey}-${idx}`} className="text-[11px] p-2 rounded-lg studio-elevated flex items-center justify-between gap-2">
                  <span className="truncate studio-text-secondary">
                    <strong className="studio-text-primary">{run.dateKey}</strong> · {run.outcome} · {run.message}
                  </span>
                  <span className="shrink-0 tabular-nums text-[10px] studio-text-muted">
                    {run.statusCode != null ? `HTTP ${run.statusCode} · ` : ''}
                    {new Date(run.triggeredAt).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </Card>

      {/* Review & Metadata Section */}
      {!currentBundle ? (
        <EmptyState
          icon={<Video className="w-5 h-5" />}
          title="No Documentary Selected"
          description="Select a rendered documentary project from the top bar or Projects page to review and publish it."
          action={<Button variant="primary" onClick={() => setActiveNav('projects')}>Browse Projects</Button>}
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
          {/* Left: Video & File Review */}
          <Card className="lg:col-span-2 p-4 space-y-3 h-fit">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold studio-text-primary">1. Final Video Review</h2>
              {renderResult?.verified && <Badge tone="success">Verified MP4</Badge>}
            </div>

            {filePath ? (
              <video controls src={mediaUrl(filePath)} className="w-full aspect-video rounded-lg bg-black" />
            ) : (
              <div className="aspect-video rounded-lg studio-elevated flex flex-col items-center justify-center p-4 text-center gap-2">
                <Video className="w-6 h-6 studio-text-muted" />
                <p className="text-xs studio-text-secondary">
                  No rendered MP4 selected yet. Render the documentary in Video Editor or pick an exported file.
                </p>
                <div className="flex gap-2">
                  <Button size="sm" variant="primary" onClick={() => setActiveNav('video_editor')}>
                    Go to Video Editor
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={async () => {
                      const picked = await window.autoDoc.app.selectFile([
                        { name: 'Video Files', extensions: ['mp4', 'mov', 'webm'] },
                      ]);
                      if (picked) setFilePath(picked);
                    }}
                  >
                    Browse Video
                  </Button>
                </div>
              </div>
            )}

            {thumbnailPath && (
              <div className="space-y-1">
                <div className="text-[11px] font-medium studio-text-muted">Thumbnail Preview</div>
                <img
                  src={mediaUrl(thumbnailPath)}
                  alt="Thumbnail Preview"
                  className="w-48 aspect-video rounded-md object-cover border studio-border"
                />
              </div>
            )}

            <div className="p-3 rounded-lg studio-elevated space-y-1.5 text-xs">
              <div className="flex justify-between gap-2">
                <span className="studio-text-muted">File Name</span>
                <span className="font-medium studio-text-primary truncate max-w-[200px]">
                  {filePath ? filePath.split(/[\\/]/).pop() : '—'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="studio-text-muted">File Size</span>
                <span className="tabular-nums">{renderResult ? formatBytes(renderResult.fileSizeBytes) : '—'}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="studio-text-muted">Duration</span>
                <span className="tabular-nums">{renderResult ? formatDuration(renderResult.durationSec) : '—'}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="studio-text-muted">Resolution & Format</span>
                <span className="tabular-nums">
                  {renderResult
                    ? `${renderResult.width}×${renderResult.height} · ${renderResult.videoCodec.toUpperCase()}/${renderResult.audioCodec.toUpperCase()}`
                    : '—'}
                </span>
              </div>
              {filePath && (
                <div className="pt-1 flex justify-between items-center gap-2 border-t studio-border">
                  <span className="text-[10px] studio-text-muted truncate" title={filePath}>
                    {filePath}
                  </span>
                  <Button size="sm" variant="ghost" onClick={() => void window.autoDoc.app.openFolder(filePath)}>
                    <FolderOpen className="w-3.5 h-3.5" />
                  </Button>
                </div>
              )}
            </div>
          </Card>

          {/* Right: Metadata Editor & Visibility */}
          <Card className="lg:col-span-3 p-4 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold studio-text-primary">2. YouTube Metadata & Visibility</h2>
              <Badge tone={privacyStatus === 'public' ? 'danger' : privacyStatus === 'unlisted' ? 'warning' : 'success'}>
                Default: {privacyStatus.toUpperCase()}
              </Badge>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <Field label="Destination YouTube Channel">
                <select
                  value={destinationAccountId}
                  onChange={(e) => setDestinationAccountId(e.target.value)}
                  className={inputCls}
                >
                  {activeYouTubeAccounts.length === 0 && <option value="">No active YouTube channel connected</option>}
                  {activeYouTubeAccounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.displayName || acc.handle || acc.id}
                    </option>
                  ))}
                </select>
              </Field>

              <Field label="YouTube Category">
                <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className={inputCls}>
                  {YOUTUBE_CATEGORIES.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            <Field label="Video Title" hint={`${title.length}/100 chars`}>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={100}
                placeholder="Documentary title..."
                className={inputCls}
              />
            </Field>

            <Field label="Description" hint={`${descUtf8Bytes}/5000 UTF-8 bytes`}>
              <textarea
                rows={5}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className={`${inputCls} text-xs`}
              />
            </Field>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <Field label="Tags (comma-separated)" hint={`${tagsTotalLen}/500 chars`}>
                <input
                  value={tagsText}
                  onChange={(e) => setTagsText(e.target.value)}
                  placeholder="documentary, science, history"
                  className={inputCls}
                />
              </Field>
              <Field label="Language (BCP-47)">
                <input
                  value={defaultLanguage}
                  onChange={(e) => setDefaultLanguage(e.target.value)}
                  placeholder="en"
                  className={inputCls}
                />
              </Field>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <Field label="Privacy / Visibility" hint="Defaults to Private">
                <select
                  value={privacyStatus}
                  onChange={(e) => {
                    const next = e.target.value as 'private' | 'unlisted' | 'public';
                    setPrivacyStatus(next);
                    if (next !== 'private' && scheduleMode === 'youtube_publish_at') {
                      setScheduleMode('none');
                    }
                  }}
                  className={inputCls}
                >
                  <option value="private">Private (Recommended — Only You)</option>
                  <option value="unlisted">Unlisted (Anyone with Link)</option>
                  <option value="public">Public (Requires Explicit Approval)</option>
                </select>
              </Field>

              <Field label="Publishing Schedule">
                <select
                  value={scheduleMode}
                  onChange={(e) => setScheduleMode(e.target.value as typeof scheduleMode)}
                  className={inputCls}
                >
                  <option value="none">Upload Immediately</option>
                  <option value="youtube_publish_at" disabled={privacyStatus !== 'private'}>
                    YouTube Native Schedule (Private → Public at time)
                  </option>
                  <option value="uplika_scheduled_at">Uplika Scheduled Hold (10m – 365d)</option>
                </select>
              </Field>
            </div>

            {scheduleMode !== 'none' && (
              <Field
                label="Scheduled Date & Time (Local Time)"
                hint={scheduleMode === 'youtube_publish_at' ? 'Requires Private visibility' : '10 min to 365 days ahead'}
              >
                <input
                  type="datetime-local"
                  value={scheduledLocal}
                  onChange={(e) => setScheduledLocal(e.target.value)}
                  className={inputCls}
                />
              </Field>
            )}

            <div className="flex flex-wrap gap-4 text-xs pt-1">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={containsSyntheticMedia}
                  onChange={(e) => setContainsSyntheticMedia(e.target.checked)}
                />
                <span>Declare Synthetic / AI-Generated Media</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={madeForKids} onChange={(e) => setMadeForKids(e.target.checked)} />
                <span>Made for Kids</span>
              </label>
            </div>

            {validation && validation.errors.length > 0 && (
              <AlertBox tone="danger" title="Fix Validation Errors Before Upload">
                <ul className="list-disc pl-4 space-y-0.5">
                  {validation.errors.map((e, i) => (
                    <li key={i}>{e}</li>
                  ))}
                </ul>
              </AlertBox>
            )}
            {validation && validation.warnings.length > 0 && (
              <AlertBox tone="warning" title="Publishing Notices">
                <ul className="list-disc pl-4 space-y-0.5">
                  {validation.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </AlertBox>
            )}

            <div className="flex items-center justify-between pt-2 border-t studio-border">
              <div className="text-[11px] studio-text-muted flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 text-amber-400" />
                {privacyStatus === 'public'
                  ? 'Explicit confirmation required before Public upload.'
                  : 'Uploads safely as ' + privacyStatus.toUpperCase() + '.'}
              </div>
              <Button
                variant="primary"
                size="lg"
                loading={submitting}
                disabled={
                  !filePath ||
                  !destinationAccountId ||
                  uplikaStatus?.status !== 'connected' ||
                  (validation ? !validation.valid : false)
                }
                onClick={handlePublishClick}
              >
                <UploadCloud className="w-4 h-4" />
                {privacyStatus === 'public'
                  ? 'Review & Publish Publicly'
                  : scheduleMode !== 'none'
                    ? 'Confirm & Schedule Upload'
                    : `Upload to YouTube (${privacyStatus})`}
              </Button>
            </div>
          </Card>
        </div>
      )}

      {/* Upload Manager */}
      <Card className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold studio-text-primary">Upload Manager ({publishingJobs.length})</h2>
          <span className="text-xs studio-text-muted">Persistent across application restarts</span>
        </div>

        {publishingJobs.length === 0 ? (
          <p className="text-xs studio-text-muted py-6 text-center">
            No YouTube publishing jobs yet. Review a rendered documentary above to start uploading.
          </p>
        ) : (
          <div className="space-y-3">
            {publishingJobs.map((job: PublishingJobRecord) => {
              const isInFlight = job.status === 'uploading' || job.status === 'processing' || job.status === 'publishing';
              return (
                <div key={job.id} className="p-3.5 rounded-xl studio-elevated space-y-2.5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      {job.thumbnailPath ? (
                        <img
                          src={mediaUrl(job.thumbnailPath)}
                          alt={job.title}
                          className="w-24 aspect-video rounded object-cover shrink-0 border studio-border"
                        />
                      ) : (
                        <div className="w-24 aspect-video rounded bg-black/40 flex items-center justify-center shrink-0">
                          <Video className="w-5 h-5 studio-text-muted" />
                        </div>
                      )}

                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold studio-text-primary truncate">{job.title}</span>
                          <Badge tone={statusTone(job.status)}>{job.status.replace('_', ' ')}</Badge>
                          <Badge tone="neutral">Uplika → YouTube ({job.privacyStatus})</Badge>
                        </div>
                        <div className="text-xs studio-text-secondary">
                          Channel: <strong>{job.destinationChannelName || 'Unknown'}</strong> · {job.stageLabel}
                        </div>
                        <div className="text-[11px] studio-text-muted tabular-nums">
                          Created {new Date(job.createdAt).toLocaleString()}
                          {job.publishedAt ? ` · Published ${new Date(job.publishedAt).toLocaleString()}` : ''}
                          {job.scheduledAt ? ` · Scheduled ${new Date(job.scheduledAt).toLocaleString()}` : ''}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {job.youtubeUrl && (
                        <a
                          href={job.youtubeUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-xs font-medium hover:bg-emerald-500/25"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" /> Open on YouTube <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                      {(job.status === 'ready' || job.status === 'awaiting_confirmation') && (
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={async () => {
                            try {
                              await window.autoDoc.publishing.approveJob(job.id, true);
                              await refreshPublishing();
                            } catch (err) {
                              setErrorBanner(err instanceof Error ? err.message : String(err));
                            }
                          }}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" /> Approve Job
                        </Button>
                      )}
                      {(job.status === 'processing' || job.status === 'publishing' || job.status === 'scheduled') && job.uplikaPostId && (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={async () => {
                            try {
                              await window.autoDoc.publishing.refreshJobStatus(job.id);
                              await refreshPublishing();
                            } catch (err) {
                              setErrorBanner(err instanceof Error ? err.message : String(err));
                            }
                          }}
                        >
                          <RefreshCw className="w-3.5 h-3.5" /> Check Status
                        </Button>
                      )}
                      {job.status === 'failed' && (
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={async () => {
                            try {
                              await window.autoDoc.publishing.retryJob(job.id);
                              await refreshPublishing();
                            } catch (err) {
                              setErrorBanner(err instanceof Error ? err.message : String(err));
                            }
                          }}
                        >
                          <RefreshCw className="w-3.5 h-3.5" /> Retry Safely
                        </Button>
                      )}
                      {(isInFlight || job.status === 'scheduled') && (
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={async () => {
                            try {
                              await window.autoDoc.publishing.cancelJob(job.id);
                              await refreshPublishing();
                            } catch (err) {
                              setErrorBanner(err instanceof Error ? err.message : String(err));
                            }
                          }}
                        >
                          <Square className="w-3 h-3" /> Cancel
                        </Button>
                      )}
                    </div>
                  </div>

                  {job.status === 'uploading' && job.uploadProgress !== null && (
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] studio-text-secondary tabular-nums">
                        <span>Streaming video file to Uplika storage</span>
                        <span>{job.uploadProgress}%</span>
                      </div>
                      <ProgressBar value={job.uploadProgress} />
                    </div>
                  )}

                  {job.errorMessage && (
                    <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/25 rounded-lg p-2.5">
                      <strong>{job.errorCode || 'Error'}:</strong> {job.errorMessage}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <ConfirmModal
        open={confirmOpen}
        title={privacyStatus === 'public' ? 'Confirm Public YouTube Publishing' : 'Confirm Scheduled YouTube Publishing'}
        message={
          privacyStatus === 'public'
            ? `You are about to publish "${title}" publicly to YouTube channel "${selectedAccount?.displayName || selectedAccount?.handle || ''}". Once published, this video will be publicly visible on YouTube.`
            : `Confirm scheduling "${title}" on YouTube channel "${selectedAccount?.displayName || selectedAccount?.handle || ''}" with visibility "${privacyStatus.toUpperCase()}" for ${scheduledLocal ? new Date(scheduledLocal).toLocaleString() : ''}.`
        }
        confirmLabel={privacyStatus === 'public' ? 'Approve & Publish Publicly' : 'Confirm Schedule'}
        danger={privacyStatus === 'public'}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => void executeUpload(privacyStatus === 'public')}
      />
    </div>
  );
}
