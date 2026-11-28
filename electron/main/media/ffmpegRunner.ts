import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import ffmpegStatic from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';
import { resolveUnpackedBinary } from '../security/paths';

const execFileAsync = promisify(execFile);

export interface MediaProbeInfo {
  durationSec: number;
  width: number | null;
  height: number | null;
  fps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  hasVideo: boolean;
  hasAudio: boolean;
  sampleRate: number | null;
  channels: number | null;
  sizeBytes: number;
}

export interface AudioAnalysisResult {
  meanDb: number;
  peakDb: number;
  clippingDetected: boolean;
  silenceGaps: Array<{ startSec: number; endSec: number; durationSec: number }>;
}

export function getFfmpegBinary(customPath?: string): string {
  if (customPath && customPath.trim() && fs.existsSync(customPath.trim())) {
    return customPath.trim();
  }
  const bundled = resolveUnpackedBinary(ffmpegStatic ?? undefined);
  return bundled;
}

export function getFfprobeBinary(customPath?: string): string {
  if (customPath && customPath.trim() && fs.existsSync(customPath.trim())) {
    return customPath.trim();
  }
  const bundled = resolveUnpackedBinary((ffprobeStatic as { path?: string })?.path);
  return bundled;
}

export async function verifyBinaries(customFfmpeg?: string, customFfprobe?: string): Promise<{
  ffmpegReady: boolean;
  ffprobeReady: boolean;
  ffmpegPath: string;
  ffprobePath: string;
}> {
  const ffmpegPath = getFfmpegBinary(customFfmpeg);
  const ffprobePath = getFfprobeBinary(customFfprobe);
  let ffmpegReady = false;
  let ffprobeReady = false;

  if (ffmpegPath && fs.existsSync(ffmpegPath)) {
    try {
      await execFileAsync(ffmpegPath, ['-version'], { timeout: 8000 });
      ffmpegReady = true;
    } catch {
      ffmpegReady = false;
    }
  }
  if (ffprobePath && fs.existsSync(ffprobePath)) {
    try {
      await execFileAsync(ffprobePath, ['-version'], { timeout: 8000 });
      ffprobeReady = true;
    } catch {
      ffprobeReady = false;
    }
  }

  return { ffmpegReady, ffprobeReady, ffmpegPath, ffprobePath };
}

export async function probeMedia(filePath: string, customFfprobe?: string): Promise<MediaProbeInfo> {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Media file does not exist: ${filePath}`);
  }
  const ffprobePath = getFfprobeBinary(customFfprobe);
  if (!ffprobePath || !fs.existsSync(ffprobePath)) {
    throw new Error('FFprobe binary is unavailable.');
  }

  const stat = fs.statSync(filePath);
  const { stdout } = await execFileAsync(
    ffprobePath,
    ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { timeout: 30000 }
  );

  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string; size?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      sample_rate?: string;
      channels?: number;
      duration?: string;
    }>;
  };

  const streams = parsed.streams ?? [];
  const vStream = streams.find((s) => s.codec_type === 'video');
  const aStream = streams.find((s) => s.codec_type === 'audio');

  let fps: number | null = null;
  if (vStream?.r_frame_rate && vStream.r_frame_rate.includes('/')) {
    const [n, d] = vStream.r_frame_rate.split('/').map(Number);
    if (d > 0 && Number.isFinite(n)) {
      fps = Math.round((n / d) * 100) / 100;
    }
  }

  const durationSec = Number(parsed.format?.duration ?? vStream?.duration ?? aStream?.duration ?? 0) || 0;

  return {
    durationSec,
    width: vStream?.width ?? null,
    height: vStream?.height ?? null,
    fps,
    videoCodec: vStream?.codec_name ?? null,
    audioCodec: aStream?.codec_name ?? null,
    hasVideo: Boolean(vStream),
    hasAudio: Boolean(aStream),
    sampleRate: aStream?.sample_rate ? Number(aStream.sample_rate) : null,
    channels: aStream?.channels ?? null,
    sizeBytes: stat.size,
  };
}

export async function analyzeAudioLevels(filePath: string, customFfmpeg?: string): Promise<AudioAnalysisResult> {
  const ffmpegPath = getFfmpegBinary(customFfmpeg);
  if (!ffmpegPath || !fs.existsSync(ffmpegPath)) {
    throw new Error('FFmpeg binary is unavailable.');
  }

  const stderrChunks: string[] = [];
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      ffmpegPath,
      [
        '-hide_banner',
        '-i',
        filePath,
        '-af',
        'volumedetect,silencedetect=noise=-42dB:d=0.65',
        '-f',
        'null',
        '-',
      ],
      { shell: false, windowsHide: true }
    );
    proc.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk.toString('utf8')));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg audio analysis failed with exit code ${code}`));
    });
  });

  const text = stderrChunks.join('');
  const meanMatch = text.match(/mean_volume:\s*(-?[\d.]+)\s*dB/);
  const maxMatch = text.match(/max_volume:\s*(-?[\d.]+)\s*dB/);
  const meanDb = meanMatch ? Number(meanMatch[1]) : -20;
  const peakDb = maxMatch ? Number(maxMatch[1]) : -3;

  const silenceGaps: AudioAnalysisResult['silenceGaps'] = [];
  const endRegex = /silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/g;
  let m: RegExpExecArray | null;
  while ((m = endRegex.exec(text)) !== null) {
    const endSec = Number(m[1]);
    const durationSec = Number(m[2]);
    silenceGaps.push({
      startSec: Math.max(0, endSec - durationSec),
      endSec,
      durationSec,
    });
  }

  return {
    meanDb,
    peakDb,
    clippingDetected: peakDb >= -0.2,
    silenceGaps,
  };
}

export async function runFfmpeg(
  args: string[],
  options: {
    customFfmpeg?: string;
    totalDurationSec?: number;
    onProgress?: (percent: number, etaSeconds: number | null, frame?: number) => void;
    signal?: AbortSignal;
  } = {}
): Promise<void> {
  const ffmpegPath = getFfmpegBinary(options.customFfmpeg);
  if (!ffmpegPath || !fs.existsSync(ffmpegPath)) {
    throw new Error('FFmpeg binary is unavailable.');
  }

  const startedAt = Date.now();
  const fullArgs = ['-y', '-hide_banner', '-progress', 'pipe:1', '-nostats', ...args];

  await new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpegPath, fullArgs, { shell: false, windowsHide: true });
    let stderrTail = '';

    const onAbort = () => {
      child.kill('SIGTERM');
      setTimeout(() => {
        if (!child.killed) child.kill('SIGKILL');
      }, 2000);
      reject(new Error('FFmpeg process cancelled by user.'));
    };

    if (options.signal) {
      if (options.signal.aborted) {
        onAbort();
        return;
      }
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    let currentFrame: number | undefined;
    child.stdout.on('data', (chunk: Buffer) => {
      const lines = chunk.toString('utf8').split(/\r?\n/);
      for (const line of lines) {
        if (line.startsWith('frame=')) {
          const val = Number(line.slice(6).trim());
          if (Number.isFinite(val)) currentFrame = val;
        } else if (line.startsWith('out_time_us=')) {
          const us = Number(line.slice(12).trim());
          if (Number.isFinite(us) && options.totalDurationSec && options.totalDurationSec > 0) {
            const outSec = us / 1_000_000;
            const pct = Math.max(0, Math.min(99, Math.round((outSec / options.totalDurationSec) * 100)));
            const elapsedSec = (Date.now() - startedAt) / 1000;
            const eta = pct > 2 ? Math.max(0, Math.round((elapsedSec / pct) * (100 - pct))) : null;
            options.onProgress?.(pct, eta, currentFrame);
          }
        } else if (line === 'progress=end') {
          options.onProgress?.(100, 0, currentFrame);
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
    });

    child.on('error', (err) => {
      options.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', (code) => {
      options.signal?.removeEventListener('abort', onAbort);
      if (options.signal?.aborted) return;
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg failed (code ${code}): ${stderrTail.trim().slice(-500)}`));
    });
  });
}

export async function concatAudioFiles(
  inputPaths: string[],
  outputPath: string,
  customFfmpeg?: string
): Promise<void> {
  if (inputPaths.length === 0) {
    throw new Error('No audio segment files provided to concatenate.');
  }
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  if (inputPaths.length === 1) {
    await runFfmpeg(
      ['-i', inputPaths[0], '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', outputPath],
      { customFfmpeg }
    );
    return;
  }

  const listFile = path.join(path.dirname(outputPath), `concat_${Date.now()}.txt`);
  const listContent = inputPaths
    .map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`)
    .join('\n');
  fs.writeFileSync(listFile, listContent, 'utf8');

  try {
    await runFfmpeg(
      ['-f', 'concat', '-safe', '0', '-i', listFile, '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', outputPath],
      { customFfmpeg }
    );
  } finally {
    if (fs.existsSync(listFile)) fs.unlinkSync(listFile);
  }
}

/**
 * Applies local CPU FFmpeg voiceover cleanup (highpass rumble removal,
 * light FFT denoising, dynamic vocal compression, and broadcast loudness norm).
 */
export async function enhanceVoiceoverAudio(
  inputPath: string,
  outputPath: string,
  options: { customFfmpeg?: string; signal?: AbortSignal } = {}
): Promise<string> {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  await runFfmpeg(
    [
      '-i',
      inputPath,
      '-af',
      'highpass=f=80,afftdn=nf=-25,acompressor=threshold=-18dB:ratio=3:attack=10:release=120,loudnorm=I=-16:TP=-1.5:LRA=11',
      '-ar',
      '44100',
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      outputPath,
    ],
    options
  );
  return outputPath;
}
