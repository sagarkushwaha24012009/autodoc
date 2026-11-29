import type {
  DailyScheduleLogEntry,
  DailySchedulerStatus,
  PublishingJobRecord,
} from '@shared/types';
import type { StudioRepository } from '../db/repositories';
import type { PublishingService } from './publishingService';
import type { UplikaProvider } from './uplikaProvider';

export interface PersistedSchedulerState {
  dispatchedDates: string[];
  recentRuns: DailyScheduleLogEntry[];
}

export function parseDailyTime(hhmm?: string): { hour: number; minute: number; normalized: string } {
  const match = /^(\d{1,2}):(\d{2})$/.exec((hhmm ?? '10:00').trim());
  const hour = match ? Math.max(0, Math.min(23, Number(match[1]))) : 10;
  const minute = match ? Math.max(0, Math.min(59, Number(match[2]))) : 0;
  return {
    hour,
    minute,
    normalized: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
}

export function getZonedParts(date: Date, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dateKey: string;
} {
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
  } catch {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
  }

  const parts = fmt.formatToParts(date);
  const pick = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const year = pick('year');
  const month = pick('month');
  const day = pick('day');
  const hour = pick('hour') % 24;
  const minute = pick('minute');
  const second = pick('second');
  const dateKey = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, hour, minute, second, dateKey };
}

export function addDaysToDateKey(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

export function zonedDateTimeToUtcIso(dateKey: string, hour: number, minute: number, timeZone: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const targetUtcApprox = Date.UTC(y, m - 1, d, hour, minute, 0, 0);
  let guess = targetUtcApprox;
  for (let i = 0; i < 3; i++) {
    const zp = getZonedParts(new Date(guess), timeZone);
    const zonedAsUtc = Date.UTC(zp.year, zp.month - 1, zp.day, zp.hour, zp.minute, zp.second, 0);
    const diff = targetUtcApprox - zonedAsUtc;
    guess += diff;
    if (Math.abs(diff) < 1000) break;
  }
  return new Date(guess).toISOString();
}

export function computeNextDailySlot(opts: {
  now: Date;
  timeZone: string;
  targetTime: string;
  occupiedDates: Set<string>;
  dispatchedDates: Set<string>;
  minLeadMs?: number;
}): { dateKey: string; isoString: string } {
  const { hour, minute } = parseDailyTime(opts.targetTime);
  const minLead = opts.minLeadMs ?? 11 * 60_000; // satisfies Uplika 10m minimum window cleanly
  const nowParts = getZonedParts(opts.now, opts.timeZone);

  for (let dayOffset = 0; dayOffset < 365; dayOffset++) {
    const candidateKey = addDaysToDateKey(nowParts.dateKey, dayOffset);
    if (opts.occupiedDates.has(candidateKey) || opts.dispatchedDates.has(candidateKey)) {
      continue;
    }
    const candidateIso = zonedDateTimeToUtcIso(candidateKey, hour, minute, opts.timeZone);
    if (new Date(candidateIso).getTime() - opts.now.getTime() >= minLead) {
      return { dateKey: candidateKey, isoString: candidateIso };
    }
  }

  const fallbackKey = addDaysToDateKey(nowParts.dateKey, 1);
  return {
    dateKey: fallbackKey,
    isoString: zonedDateTimeToUtcIso(fallbackKey, hour, minute, opts.timeZone),
  };
}

export class UplikaDailyScheduler {
  private readonly repo: StudioRepository;
  private readonly publishing: PublishingService;
  private readonly uplika: UplikaProvider;
  private timer: ReturnType<typeof setInterval> | null = null;
  private tickRunning = false;

  constructor(repo: StudioRepository, publishing: PublishingService, uplika: UplikaProvider) {
    this.repo = repo;
    this.publishing = publishing;
    this.uplika = uplika;
  }

  public start(intervalMs = 30_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick(new Date());
    }, intervalMs);
    this.timer.unref?.();
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private getState(): PersistedSchedulerState {
    return this.repo.getSchedulerState();
  }

  private saveState(state: PersistedSchedulerState): void {
    this.repo.saveSchedulerState({
      dispatchedDates: state.dispatchedDates.slice(-60),
      recentRuns: state.recentRuns.slice(0, 40),
    });
  }

  private getOccupiedDates(timeZone: string, excludeProjectId?: string): Set<string> {
    const occupied = new Set<string>();
    const jobs = this.repo.listPublishingJobs();
    for (const j of jobs) {
      if (excludeProjectId && j.projectId === excludeProjectId) continue;
      if (!j.scheduledAt) continue;
      if (j.status === 'cancelled' || j.status === 'failed') continue;
      const dt = new Date(j.scheduledAt);
      if (!Number.isNaN(dt.getTime())) {
        occupied.add(getZonedParts(dt, timeZone).dateKey);
      }
    }
    return occupied;
  }

  public getStatus(now = new Date()): DailySchedulerStatus {
    const settings = this.repo.getSettings();
    const tz = settings.publishing.dailyScheduleTimezone || 'Asia/Kolkata';
    const parsedTime = parseDailyTime(settings.publishing.dailyScheduleTime || '10:00');
    const cronExpression = `${parsedTime.minute} ${parsedTime.hour} * * *`;
    const state = this.getState();
    const dispatchedSet = new Set(state.dispatchedDates);
    const occupied = this.getOccupiedDates(tz);

    const nextSlot = computeNextDailySlot({
      now,
      timeZone: tz,
      targetTime: parsedTime.normalized,
      occupiedDates: occupied,
      dispatchedDates: dispatchedSet,
      minLeadMs: 1000,
    });

    const jobs = this.repo.listPublishingJobs();
    const queuedJobIds = jobs
      .filter(
        (j) =>
          (j.status === 'ready' || j.status === 'awaiting_confirmation' || j.status === 'scheduled') &&
          Boolean(j.scheduledAt)
      )
      .map((j) => j.id);

    return {
      enabled: settings.publishing.dailyScheduleEnabled,
      cronExpression,
      targetTime: parsedTime.normalized,
      timeZone: tz,
      nextRunIso: nextSlot.isoString,
      nextSlotDate: nextSlot.dateKey,
      lastDispatchedDate: state.dispatchedDates[state.dispatchedDates.length - 1] ?? settings.publishing.lastScheduledDate ?? null,
      queuedJobIds,
      recentRuns: state.recentRuns.slice(0, 20),
    };
  }

  public async queueForDailySlot(
    projectId: string,
    opts?: { now?: Date; preferredDate?: string; approvePublic?: boolean }
  ): Promise<PublishingJobRecord> {
    const now = opts?.now ?? new Date();
    const settings = this.repo.getSettings();
    const tz = settings.publishing.dailyScheduleTimezone || 'Asia/Kolkata';
    const parsedTime = parseDailyTime(settings.publishing.dailyScheduleTime || '10:00');
    const baseJob = await this.publishing.prepareJob(projectId);

    // Prevent duplicate scheduling if already queued/scheduled/published for an active Uplika post
    if (baseJob.status === 'published' || baseJob.status === 'scheduled' || baseJob.uplikaPostId) {
      return baseJob;
    }

    const state = this.getState();
    const dispatchedSet = new Set(state.dispatchedDates);
    const occupied = this.getOccupiedDates(tz, projectId);

    let chosenSlot: { dateKey: string; isoString: string };
    if (opts?.preferredDate && /^\d{4}-\d{2}-\d{2}$/.test(opts.preferredDate) && !dispatchedSet.has(opts.preferredDate)) {
      chosenSlot = {
        dateKey: opts.preferredDate,
        isoString: zonedDateTimeToUtcIso(opts.preferredDate, parsedTime.hour, parsedTime.minute, tz),
      };
    } else {
      chosenSlot = computeNextDailySlot({
        now,
        timeZone: tz,
        targetTime: parsedTime.normalized,
        occupiedDates: occupied,
        dispatchedDates: dispatchedSet,
      });
    }

    const updated = this.repo.upsertPublishingJob({
      ...baseJob,
      providerId: 'uplika',
      scheduleMode: 'uplika_scheduled_at',
      scheduledAt: chosenSlot.isoString,
      idempotencyKey: `uplika-daily:${chosenSlot.dateKey}:${projectId}`,
      publicApproved: opts?.approvePublic ?? baseJob.publicApproved,
      status: baseJob.status === 'draft' && !baseJob.filePath ? 'draft' : 'ready',
      stageLabel: `Queued for Daily ${parsedTime.normalized} ${tz} (${chosenSlot.dateKey})`,
      updatedAt: now.toISOString(),
    });

    this.repo.addLog({
      projectId,
      stageKey: 'youtube_upload_preparation',
      level: 'info',
      category: 'scheduler',
      message: `Queued "${updated.title}" for Uplika Daily ${parsedTime.normalized} (${tz}) on ${chosenSlot.dateKey} [idempotency=${updated.idempotencyKey}].`,
    });

    return updated;
  }

  public async tick(now = new Date()): Promise<{ triggeredCount: number; status: DailySchedulerStatus }> {
    if (this.tickRunning) {
      return { triggeredCount: 0, status: this.getStatus(now) };
    }
    this.tickRunning = true;

    try {
      const settings = this.repo.getSettings();
      if (!settings.publishing.dailyScheduleEnabled || !settings.publishing.uplikaEnabled) {
        return { triggeredCount: 0, status: this.getStatus(now) };
      }

      const tz = settings.publishing.dailyScheduleTimezone || 'Asia/Kolkata';
      const parsedTime = parseDailyTime(settings.publishing.dailyScheduleTime || '10:00');
      const nowParts = getZonedParts(now, tz);
      const nowMins = nowParts.hour * 60 + nowParts.minute;
      const targetMins = parsedTime.hour * 60 + parsedTime.minute;

      if (nowMins < targetMins) {
        return { triggeredCount: 0, status: this.getStatus(now) };
      }

      const state = this.getState();
      if (state.dispatchedDates.includes(nowParts.dateKey)) {
        return { triggeredCount: 0, status: this.getStatus(now) };
      }

      const candidates = this.repo
        .listPublishingJobs()
        .filter(
          (j) =>
            j.providerId === 'uplika' &&
            (j.status === 'ready' || j.status === 'awaiting_confirmation') &&
            Boolean(j.filePath)
        );

      const eligibleForToday =
        candidates.find(
          (j) => j.scheduledAt && getZonedParts(new Date(j.scheduledAt), tz).dateKey <= nowParts.dateKey
        ) ?? candidates[0];

      if (!eligibleForToday) {
        return { triggeredCount: 0, status: this.getStatus(now) };
      }

      if (eligibleForToday.privacyStatus === 'public' && !eligibleForToday.publicApproved) {
        return { triggeredCount: 0, status: this.getStatus(now) };
      }

      const summary = await this.uplika.getStatus();
      if (summary.status !== 'connected' || summary.youtubeAccounts.length === 0) {
        const entry: DailyScheduleLogEntry = {
          dateKey: nowParts.dateKey,
          projectId: eligibleForToday.projectId,
          jobId: eligibleForToday.id,
          statusCode: summary.status === 'auth_error' ? 401 : 503,
          outcome: 'error',
          message: summary.lastError || 'Uplika not connected or no active YouTube channel linked.',
          triggeredAt: now.toISOString(),
        };
        this.saveState({
          dispatchedDates: state.dispatchedDates,
          recentRuns: [entry, ...state.recentRuns],
        });
        return { triggeredCount: 0, status: this.getStatus(now) };
      }

      const targetChannel =
        summary.youtubeAccounts.find((a) => a.id === eligibleForToday.destinationAccountId && a.status === 'active') ??
        summary.youtubeAccounts.find((a) => a.status === 'active');

      if (!targetChannel) {
        return { triggeredCount: 0, status: this.getStatus(now) };
      }

      // Claim dateKey BEFORE uploading so concurrent ticks or retries cannot double-post on the same day.
      const nextDispatched = [...state.dispatchedDates, nowParts.dateKey];
      this.saveState({
        dispatchedDates: nextDispatched,
        recentRuns: state.recentRuns,
      });
      this.repo.updateSettings({
        publishing: {
          ...settings.publishing,
          lastScheduledDate: nowParts.dateKey,
        },
      });

      const preparedForRun = this.repo.upsertPublishingJob({
        ...eligibleForToday,
        destinationAccountId: targetChannel.id,
        destinationChannelName: targetChannel.displayName || targetChannel.handle || 'YouTube Channel',
        // Because the 10:00 AM trigger time has arrived, submit cleanly to Uplika immediately for today's slot.
        scheduleMode: 'none',
        scheduledAt: null,
        idempotencyKey: `uplika-daily:${nowParts.dateKey}:${eligibleForToday.projectId}`,
        updatedAt: now.toISOString(),
      });

      try {
        const resultJob = await this.publishing.dispatchExistingJob(preparedForRun.id);
        if (resultJob.status === 'failed') {
          throw new Error(resultJob.errorMessage || 'Uplika scheduled publish failed.');
        }
        const runEntry: DailyScheduleLogEntry = {
          dateKey: nowParts.dateKey,
          projectId: preparedForRun.projectId,
          jobId: preparedForRun.id,
          statusCode: 200,
          outcome: resultJob.status === 'scheduled' ? 'scheduled' : 'published',
          message: `Daily ${parsedTime.normalized} ${tz} trigger dispatched "${resultJob.title}" to Uplika cleanly.`,
          triggeredAt: now.toISOString(),
        };
        const latestState = this.getState();
        this.saveState({
          dispatchedDates: latestState.dispatchedDates,
          recentRuns: [runEntry, ...latestState.recentRuns],
        });
        this.repo.addLog({
          projectId: preparedForRun.projectId,
          stageKey: 'youtube_upload',
          level: 'success',
          category: 'scheduler',
          message: `[200] ${runEntry.message} (${runEntry.triggeredAt})`,
        });
        return { triggeredCount: 1, status: this.getStatus(now) };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const runEntry: DailyScheduleLogEntry = {
          dateKey: nowParts.dateKey,
          projectId: preparedForRun.projectId,
          jobId: preparedForRun.id,
          statusCode: 500,
          outcome: 'error',
          message: msg,
          triggeredAt: now.toISOString(),
        };
        const latestState = this.getState();
        this.saveState({
          dispatchedDates: latestState.dispatchedDates,
          recentRuns: [runEntry, ...latestState.recentRuns],
        });
        this.repo.addLog({
          projectId: preparedForRun.projectId,
          stageKey: 'youtube_upload',
          level: 'error',
          category: 'scheduler',
          message: `[500] Daily ${parsedTime.normalized} ${tz} dispatch failed: ${msg}`,
        });
        return { triggeredCount: 0, status: this.getStatus(now) };
      }
    } finally {
      this.tickRunning = false;
    }
  }
}
