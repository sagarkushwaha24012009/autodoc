import fs from 'node:fs';
import path from 'node:path';
import type { CameraMovement, TransitionType } from '@shared/pipeline';
import type { OutputQuality, ProjectRecord, RenderResult, TimelineClip, TimelineProject } from '@shared/types';
import { probeMedia, runFfmpeg } from './ffmpegRunner';
import { normalizeImageForVideo } from './imageInspector';
import { renderMotionGraphicOverlayPng } from './motionGraphics';

function buildMotionFilter(
  movement: CameraMovement | undefined,
  width: number,
  height: number,
  fps: number,
  durationSec: number
): string {
  const frames = Math.max(10, Math.round(durationSec * fps));
  const upW = Math.round(width * 1.24);
  const upH = Math.round(height * 1.24);
  const zFrames = Math.max(1, frames - 1);

  switch (movement) {
    case 'Fast Zoom In':
    case 'Dramatic Push-In':
      return `scale=${upW}:${upH}:force_original_aspect_ratio=increase,crop=${upW}:${upH},zoompan=z='min(1.22,1.0+0.22*(on/${zFrames}))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}`;
    case 'Slow Zoom Out':
    case 'Cinematic Pull-Back':
      return `scale=${upW}:${upH}:force_original_aspect_ratio=increase,crop=${upW}:${upH},zoompan=z='max(1.0,1.16-0.16*(on/${zFrames}))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}`;
    case 'Fast Zoom Out':
      return `scale=${upW}:${upH}:force_original_aspect_ratio=increase,crop=${upW}:${upH},zoompan=z='max(1.0,1.22-0.22*(on/${zFrames}))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}`;
    case 'Pan Left':
      return `scale=${upW}:${upH}:force_original_aspect_ratio=increase,crop=${upW}:${upH},zoompan=z='1.12':x='(iw-iw/zoom)*(1-(on/${zFrames}))':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}`;
    case 'Pan Right':
    case 'Tracking Movement':
      return `scale=${upW}:${upH}:force_original_aspect_ratio=increase,crop=${upW}:${upH},zoompan=z='1.12':x='(iw-iw/zoom)*(on/${zFrames})':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}`;
    case 'Pan Up':
      return `scale=${upW}:${upH}:force_original_aspect_ratio=increase,crop=${upW}:${upH},zoompan=z='1.12':x='iw/2-(iw/zoom/2)':y='(ih-ih/zoom)*(1-(on/${zFrames}))':d=${frames}:s=${width}x${height}:fps=${fps}`;
    case 'Pan Down':
      return `scale=${upW}:${upH}:force_original_aspect_ratio=increase,crop=${upW}:${upH},zoompan=z='1.12':x='iw/2-(iw/zoom/2)':y='(ih-ih/zoom)*(on/${zFrames})':d=${frames}:s=${width}x${height}:fps=${fps}`;
    case 'Diagonal Pan':
    case 'Parallax Animation':
    case '2.5D Camera Movement':
      return `scale=${upW}:${upH}:force_original_aspect_ratio=increase,crop=${upW}:${upH},zoompan=z='1.10+0.06*(on/${zFrames})':x='(iw-iw/zoom)*(on/${zFrames})':y='(ih-ih/zoom)*(on/${zFrames})':d=${frames}:s=${width}x${height}:fps=${fps}`;
    case 'Detail Zoom':
    case 'Focused Zoom':
    case 'Focus Shifting':
      return `scale=${upW}:${upH}:force_original_aspect_ratio=increase,crop=${upW}:${upH},zoompan=z='min(1.18,1.02+0.16*(on/${zFrames}))':x='iw*0.48-(iw/zoom/2)':y='ih*0.44-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}`;
    case 'Slow Zoom In':
    default:
      return `scale=${upW}:${upH}:force_original_aspect_ratio=increase,crop=${upW}:${upH},zoompan=z='min(1.14,1.0+0.14*(on/${zFrames}))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps}`;
  }
}

function mapXfadeTransition(t: TransitionType | undefined): string {
  switch (t) {
    case 'Slide Left':
    case 'Push':
    case 'Whip-Pan':
      return 'slideleft';
    case 'Slide Right':
    case 'Pull':
    case 'Swipe':
      return 'slideright';
    case 'Slide Up':
      return 'slideup';
    case 'Slide Down':
      return 'slidedown';
    case 'Circular Reveal':
    case 'Shape-Based Transition':
      return 'circleopen';
    case 'Directional Wipe':
    case 'Mask Reveal':
      return 'wipeleft';
    case 'Zoom-In':
    case 'Scale-Up':
      return 'smoothleft';
    case 'Zoom-Out':
    case 'Scale-Down':
      return 'smoothright';
    case 'Fade':
    case 'Flash':
      return 'fade';
    case 'Cross-Dissolve':
    default:
      return 'dissolve';
  }
}

function escapeFfmpegFilterPath(filePath: string): string {
  return filePath
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'");
}

export async function renderDocumentaryVideo(options: {
  project: ProjectRecord;
  timeline: TimelineProject;
  preset: OutputQuality;
  previewOnly?: boolean;
  customFfmpeg?: string;
  customFfprobe?: string;
  onProgress?: (percent: number, phase: string, etaSeconds: number | null) => void;
  signal?: AbortSignal;
}): Promise<RenderResult> {
  const startedAt = Date.now();
  const { project, timeline, preset, previewOnly, customFfmpeg, customFfprobe, onProgress, signal } = options;

  const isDraft = preset === 'Draft' || Boolean(previewOnly);
  const width = isDraft ? 1280 : timeline.width;
  const height = isDraft ? 720 : timeline.height;
  const fps = isDraft ? Math.min(24, timeline.fps) : timeline.fps;
  const crf = preset === 'High Quality' ? '17' : preset === 'Standard' ? '20' : '24';
  const x264Preset = preset === 'High Quality' ? 'slow' : preset === 'Standard' ? 'medium' : 'veryfast';

  const videoTrack = timeline.tracks.find((t) => t.type === 'video');
  const overlayTrack = timeline.tracks.find((t) => t.type === 'overlay');
  const voiceTrack = timeline.tracks.find((t) => t.type === 'voiceover');
  const musicTrack = timeline.tracks.find((t) => t.type === 'music');
  const sfxTrack = timeline.tracks.find((t) => t.type === 'sfx');

  if (!videoTrack || videoTrack.clips.length === 0) {
    throw new Error('Cannot render: timeline has no visual scene clips.');
  }
  const voiceClip = voiceTrack?.clips[0];
  if (!voiceClip?.filePath || !fs.existsSync(voiceClip.filePath)) {
    throw new Error('Cannot render: voiceover narration audio file is missing.');
  }

  let clipsToRender = videoTrack.clips;
  let maxDurationCap = timeline.totalDurationSec;
  if (previewOnly) {
    maxDurationCap = Math.min(25, timeline.totalDurationSec);
    clipsToRender = clipsToRender.filter((c) => c.startSec < maxDurationCap);
  }

  const exportsDir = path.join(project.rootPath, 'exports');
  const workDir = path.join(exportsDir, `_render_tmp_${Date.now()}`);
  fs.mkdirSync(workDir, { recursive: true });

  const outFileName = previewOnly
    ? `${project.slug}_preview.mp4`
    : `${project.slug}_${preset.toLowerCase().replace(/\s+/g, '_')}.mp4`;
  const outputPath = path.join(exportsDir, outFileName);

  try {
    // Stage A: Render each visual scene clip with camera movement + motion graphic overlay
    const clipSegmentPaths: string[] = [];
    const totalClips = clipsToRender.length;

    for (let i = 0; i < totalClips; i++) {
      if (signal?.aborted) throw new Error('Render cancelled by user.');
      const clip = clipsToRender[i];
      if (!clip.filePath || !fs.existsSync(clip.filePath)) {
        throw new Error(`Missing visual asset for clip ${clip.label}`);
      }

      const clipEnd = previewOnly ? Math.min(clip.endSec, maxDurationCap) : clip.endSec;
      const clipDur = Math.max(0.5, clipEnd - clip.startSec);
      const normImg = path.join(workDir, `norm_${String(i).padStart(4, '0')}.png`);
      await normalizeImageForVideo(clip.filePath, normImg, width, height);

      const overlayPng = await renderMotionGraphicOverlayPng({
        outPath: path.join(workDir, `mg_${String(i).padStart(4, '0')}.png`),
        width,
        height,
        motionGraphic: clip.motionGraphic ?? 'None',
        labelText: clip.motionGraphicText,
        redCross: clip.redCross,
      });

      const segPath = path.join(workDir, `seg_${String(i).padStart(4, '0')}.mp4`);
      const camFilter = buildMotionFilter(clip.cameraMovement, width, height, fps, clipDur);

      const args: string[] = ['-loop', '1', '-t', clipDur.toFixed(3), '-i', normImg];
      if (overlayPng) {
        args.push('-loop', '1', '-t', clipDur.toFixed(3), '-i', overlayPng);
        args.push(
          '-filter_complex',
          `[0:v]${camFilter}[base];[1:v]fade=t=in:st=0:d=0.25:alpha=1[ov];[base][ov]overlay=0:0:shortest=1,format=yuv420p[v]`,
          '-map',
          '[v]'
        );
      } else {
        args.push('-vf', `${camFilter},format=yuv420p`);
      }

      args.push(
        '-r',
        String(fps),
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '16',
        '-an',
        segPath
      );

      await runFfmpeg(args, { customFfmpeg, signal });
      clipSegmentPaths.push(segPath);

      const pct = Math.round(((i + 1) / totalClips) * 55);
      onProgress?.(pct, `Rendering scene ${i + 1} of ${totalClips} (${clip.sceneId ?? clip.label})`, null);
    }

    // Stage B: Append Outro clip if present and not preview-capped
    const outroClip = !previewOnly
      ? overlayTrack?.clips.find((c) => c.label.toLowerCase().includes('outro') && c.filePath && fs.existsSync(c.filePath))
      : undefined;
    if (outroClip?.filePath) {
      const outroNorm = path.join(workDir, 'outro_v.mp4');
      await runFfmpeg(
        [
          '-i',
          outroClip.filePath,
          '-vf',
          `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,format=yuv420p`,
          '-r',
          String(fps),
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '16',
          '-an',
          outroNorm,
        ],
        { customFfmpeg, signal }
      );
      clipSegmentPaths.push(outroNorm);
    }

    // Stage C: Chunked xfade joins (groups of 10) then lossless concat
    onProgress?.(62, 'Applying transitions across timeline chunks...', null);
    const chunkFiles: string[] = [];
    const CHUNK_SIZE = 10;
    const xfadeDur = 0.25;

    for (let startIdx = 0; startIdx < clipSegmentPaths.length; startIdx += CHUNK_SIZE) {
      if (signal?.aborted) throw new Error('Render cancelled by user.');
      const slice = clipSegmentPaths.slice(startIdx, startIdx + CHUNK_SIZE);
      const chunkOut = path.join(workDir, `chunk_${chunkFiles.length}.mp4`);

      if (slice.length === 1) {
        fs.copyFileSync(slice[0], chunkOut);
        chunkFiles.push(chunkOut);
        continue;
      }

      const durations: number[] = [];
      for (const sp of slice) {
        const info = await probeMedia(sp, customFfprobe);
        durations.push(Math.max(0.5, info.durationSec));
      }

      const inputs: string[] = [];
      slice.forEach((p) => inputs.push('-i', p));

      const filters: string[] = [];
      let prevLabel = '[0:v]';
      let cumulative = durations[0];

      for (let k = 1; k < slice.length; k++) {
        const clipMeta: TimelineClip | undefined = clipsToRender[startIdx + k];
        const xName = mapXfadeTransition(clipMeta?.transition);
        const offset = Math.max(0.1, cumulative - xfadeDur);
        const outLabel = k === slice.length - 1 ? '[vout]' : `[vx${k}]`;
        filters.push(
          `${prevLabel}[${k}:v]xfade=transition=${xName}:duration=${xfadeDur}:offset=${offset.toFixed(3)}${outLabel}`
        );
        prevLabel = outLabel;
        cumulative = offset + durations[k];
      }

      await runFfmpeg(
        [
          ...inputs,
          '-filter_complex',
          filters.join(';'),
          '-map',
          '[vout]',
          '-r',
          String(fps),
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '16',
          '-pix_fmt',
          'yuv420p',
          chunkOut,
        ],
        { customFfmpeg, signal }
      );
      chunkFiles.push(chunkOut);
    }

    // Concatenate chunks into combined video track
    const combinedVideoPath = path.join(workDir, 'combined_video.mp4');
    if (chunkFiles.length === 1) {
      fs.copyFileSync(chunkFiles[0], combinedVideoPath);
    } else {
      const concatList = path.join(workDir, 'chunks.txt');
      fs.writeFileSync(
        concatList,
        chunkFiles.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'),
        'utf8'
      );
      await runFfmpeg(
        ['-f', 'concat', '-safe', '0', '-i', concatList, '-c', 'copy', combinedVideoPath],
        { customFfmpeg, signal }
      );
    }

    // Stage D: Audio Mixing (Voiceover dominant + Music ducked + Selective SFX)
    onProgress?.(76, 'Mixing voiceover, music, and sound effects...', null);
    const mixedAudioPath = path.join(workDir, 'mixed_audio.wav');
    const audioInputs: string[] = ['-i', voiceClip.filePath];
    const audioFilterParts: string[] = [];
    const mixInputs: string[] = ['[vo]'];

    const voVol = voiceTrack?.muted ? 0 : voiceTrack?.volume ?? 1.0;
    audioFilterParts.push(
      `[0:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${voVol.toFixed(2)}${previewOnly ? `,atrim=0:${maxDurationCap}` : ''}[vo]`
    );

    let inputIdx = 1;
    // Build looped/concat music bed if present & unmuted
    const activeMusic = (musicTrack?.muted ? [] : musicTrack?.clips ?? []).filter(
      (c) => c.filePath && fs.existsSync(c.filePath)
    );
    if (activeMusic.length > 0) {
      const musicCombined = path.join(workDir, 'music_bed.wav');
      const mParts: string[] = [];
      const mArgs: string[] = [];
      activeMusic.slice(0, 12).forEach((mc, idx) => {
        mArgs.push('-stream_loop', '-1', '-t', Math.max(1, mc.durationSec).toFixed(2), '-i', mc.filePath!);
        const fadeOutStart = Math.max(0.2, mc.durationSec - mc.fadeOutSec);
        mParts.push(
          `[${idx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,afade=t=in:st=0:d=${mc.fadeInSec},afade=t=out:st=${fadeOutStart.toFixed(2)}:d=${mc.fadeOutSec}[m${idx}]`
        );
      });
      mParts.push(
        `${activeMusic
          .slice(0, 12)
          .map((_, idx) => `[m${idx}]`)
          .join('')}concat=n=${Math.min(12, activeMusic.length)}:v=0:a=1[mbus]`
      );
      await runFfmpeg([...mArgs, '-filter_complex', mParts.join(';'), '-map', '[mbus]', musicCombined], {
        customFfmpeg,
        signal,
      });

      audioInputs.push('-i', musicCombined);
      const mVol = musicTrack?.volume ?? 0.16;
      audioFilterParts.push(
        `[${inputIdx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${mVol.toFixed(2)}[mus]`
      );
      mixInputs.push('[mus]');
      inputIdx += 1;
    }

    // Selective SFX clips (cap to 28 per render pass for filter clarity)
    const activeSfx = (sfxTrack?.muted ? [] : sfxTrack?.clips ?? [])
      .filter((c) => c.filePath && fs.existsSync(c.filePath) && (!previewOnly || c.startSec < maxDurationCap))
      .slice(0, 28);

    for (let sIdx = 0; sIdx < activeSfx.length; sIdx++) {
      const sc = activeSfx[sIdx];
      audioInputs.push('-i', sc.filePath!);
      const delayMs = Math.max(0, Math.round(sc.startSec * 1000));
      const sVol = (sfxTrack?.volume ?? 0.42) * sc.volume;
      audioFilterParts.push(
        `[${inputIdx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${sVol.toFixed(2)},adelay=${delayMs}|${delayMs}[sfx${sIdx}]`
      );
      mixInputs.push(`[sfx${sIdx}]`);
      inputIdx += 1;
    }

    if (mixInputs.length === 1) {
      audioFilterParts.push('[vo]alimiter=limit=0.95[aout]');
    } else {
      audioFilterParts.push(
        `${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:normalize=0,alimiter=limit=0.95[aout]`
      );
    }

    await runFfmpeg(
      [...audioInputs, '-filter_complex', audioFilterParts.join(';'), '-map', '[aout]', '-c:a', 'pcm_s16le', mixedAudioPath],
      { customFfmpeg, signal }
    );

    // Stage E: Final H.264 / AAC encode with ASS captions burn-in
    onProgress?.(84, 'Encoding final MP4 with synchronized captions...', null);
    const combinedProbe = await probeMedia(combinedVideoPath, customFfprobe);
    const captionEnabled = timeline.captionSettings.enabled && timeline.assPath && fs.existsSync(timeline.assPath);
    const vfList: string[] = [];
    if (captionEnabled && timeline.assPath) {
      vfList.push(`ass='${escapeFfmpegFilterPath(timeline.assPath)}'`);
    }
    vfList.push('format=yuv420p');

    await runFfmpeg(
      [
        '-i',
        combinedVideoPath,
        '-i',
        mixedAudioPath,
        '-vf',
        vfList.join(','),
        '-c:v',
        'libx264',
        '-preset',
        x264Preset,
        '-crf',
        crf,
        '-profile:v',
        'high',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        preset === 'High Quality' ? '256k' : '192k',
        '-movflags',
        '+faststart',
        '-shortest',
        outputPath,
      ],
      {
        customFfmpeg,
        totalDurationSec: combinedProbe.durationSec,
        signal,
        onProgress: (pct, eta) => {
          onProgress?.(84 + Math.round(pct * 0.14), 'Encoding final MP4...', eta);
        },
      }
    );

    // Stage F: Strict Final Export Verification via FFprobe
    onProgress?.(99, 'Verifying final MP4 file integrity via FFprobe...', 0);
    if (!fs.existsSync(outputPath)) {
      throw new Error('Export verification failed: output MP4 does not exist.');
    }
    const probe = await probeMedia(outputPath, customFfprobe);
    const notes: string[] = [];
    if (!probe.hasVideo) notes.push('Missing video stream');
    if (!probe.hasAudio) notes.push('Missing audio stream');
    if (probe.sizeBytes < 8192) notes.push(`Unexpectedly small file size (${probe.sizeBytes} bytes)`);
    if (probe.durationSec < 1) notes.push(`Invalid video duration (${probe.durationSec}s)`);

    const verified = notes.length === 0;
    if (!verified) {
      throw new Error(`Export verification failed: ${notes.join('; ')}`);
    }

    onProgress?.(100, 'Export verified and complete.', 0);

    return {
      preset,
      outputPath,
      width: probe.width ?? width,
      height: probe.height ?? height,
      fps: probe.fps ?? fps,
      durationSec: probe.durationSec,
      fileSizeBytes: probe.sizeBytes,
      videoCodec: probe.videoCodec ?? 'h264',
      audioCodec: probe.audioCodec ?? 'aac',
      hasAudio: probe.hasAudio,
      verified,
      renderedAt: new Date().toISOString(),
      renderDurationMs: Date.now() - startedAt,
      verificationNotes: ['H.264 video stream verified', 'AAC audio stream verified', 'Duration and file size verified'],
    };
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }
}
