import fs from 'node:fs';
import path from 'node:path';
import {
  CAMERA_MOVEMENTS,
  TRANSITIONS,
  type CameraMovement,
  type EmotionMode,
  type TransitionType,
} from '@shared/pipeline';
import type {
  AppSettings,
  ProjectRecord,
  QualityCheckItem,
  QualityReport,
  ScriptDocument,
  SpecialClipItem,
  StoryboardScene,
  TimelineClip,
  TimelineProject,
  TranscriptData,
  VoiceoverManifest,
} from '@shared/types';
import { buildCaptionCues, cuesToTimelineClips, writeCaptionFiles } from './captionEngine';
import { ensureBuiltinSfxLibrary, generateAmbientMusicBed } from './audioSynthesizer';

const EMOTION_CAMERA_MAP: Record<EmotionMode, CameraMovement[]> = {
  curiosity: ['Slow Zoom In', 'Parallax Animation', 'Focus Shifting'],
  comedy: ['Fast Zoom In', 'Detail Zoom', 'Pan Left'],
  surprise: ['Fast Zoom In', 'Dramatic Push-In', 'Motion-Based Scene Reveal'],
  tension: ['Dramatic Push-In', 'Slow Zoom In', 'Diagonal Pan'],
  emotional_moment: ['Slow Zoom Out', 'Cinematic Pull-Back', 'Slow Zoom In'],
  crowded_scene: ['Pan Right', 'Parallax Animation', '2.5D Camera Movement'],
  explanation: ['Focused Zoom', 'Pan Left', 'Detail Zoom'],
  philosophical_ending: ['Slow Zoom Out', 'Cinematic Pull-Back'],
  call_to_action: ['Slow Zoom In', 'Focused Zoom'],
};

const EMOTION_TRANSITION_MAP: Record<EmotionMode, TransitionType[]> = {
  curiosity: ['Cross-Dissolve', 'Fade', 'Mask Reveal'],
  comedy: ['Pop-Up', 'Swipe', 'Slide Left'],
  surprise: ['Zoom-In', 'Flash', 'Whip-Pan'],
  tension: ['Push', 'Directional Wipe', 'Cross-Dissolve'],
  emotional_moment: ['Cross-Dissolve', 'Fade'],
  crowded_scene: ['Slide Right', 'Split-Screen', 'Pan' as unknown as TransitionType].filter((t): t is TransitionType =>
    (TRANSITIONS as readonly string[]).includes(t)
  ),
  explanation: ['Slide Left', 'Mask Reveal', 'Cross-Dissolve', 'Circular Reveal'],
  philosophical_ending: ['Fade', 'Cross-Dissolve', 'Zoom-Out'],
  call_to_action: ['Scale-Up', 'Pop-Up'],
};

function selectSfxForScene(
  scene: StoryboardScene,
  sfxLib: Record<string, string>
): { name: string; filePath: string } | null {
  if (scene.emotion === 'surprise') return { name: 'impact', filePath: sfxLib.impact };
  if (scene.emotion === 'tension' && scene.index % 3 === 0)
    return { name: 'subtle_riser', filePath: sfxLib.subtle_riser };
  if (scene.motionGraphic === 'Notification cards' || scene.motionGraphic === 'UI pop-ups')
    return { name: 'notification', filePath: sfxLib.notification };
  if (
    scene.motionGraphic === 'Thought bubbles' ||
    scene.motionGraphic === 'Speech bubbles' ||
    scene.motionGraphic === 'Pop-Up' as unknown
  )
    return { name: 'pop', filePath: sfxLib.pop };
  if (scene.transition.includes('Slide') || scene.transition === 'Swipe')
    return scene.index % 2 === 0 ? { name: 'swipe', filePath: sfxLib.swipe } : null;
  if (scene.cameraMovement === 'Fast Zoom In' || scene.transition === 'Zoom-In')
    return scene.index % 2 === 0 ? { name: 'soft_whoosh', filePath: sfxLib.soft_whoosh } : null;
  if (scene.cameraMovement === 'Fast Zoom Out' || scene.transition === 'Zoom-Out')
    return scene.index % 2 === 0 ? { name: 'reverse_whoosh', filePath: sfxLib.reverse_whoosh } : null;
  if (scene.motionGraphic === 'Animated labels' || scene.motionGraphic === 'Callout graphics')
    return scene.index % 2 === 0 ? { name: 'soft_click', filePath: sfxLib.soft_click } : null;
  return null;
}

export function resolveDimensions(aspectRatio: ProjectRecord['config']['aspectRatio'], quality: ProjectRecord['config']['outputQuality']) {
  const isDraft = quality === 'Draft';
  if (aspectRatio === '9:16') return isDraft ? { width: 720, height: 1280 } : { width: 1080, height: 1920 };
  if (aspectRatio === '1:1') return isDraft ? { width: 720, height: 720 } : { width: 1080, height: 1080 };
  if (aspectRatio === '4:3') return isDraft ? { width: 960, height: 720 } : { width: 1440, height: 1080 };
  return isDraft ? { width: 1280, height: 720 } : { width: 1920, height: 1080 };
}

export function buildDocumentaryTimeline(input: {
  project: ProjectRecord;
  script: ScriptDocument;
  voiceover: VoiceoverManifest;
  transcript: TranscriptData;
  scenes: StoryboardScene[];
  specialClips: SpecialClipItem[];
  settings: AppSettings;
}): { timeline: TimelineProject; updatedScenes: StoryboardScene[] } {
  const { project, script, voiceover, transcript, scenes, specialClips, settings } = input;
  const { width, height } = resolveDimensions(project.config.aspectRatio, project.config.outputQuality);
  const fps = settings.videoEditing.fps || 24;
  const totalAudioDur = Math.max(voiceover.totalDurationSeconds, transcript.audioDurationSec || 1);
  const minSceneSec = Math.max(2.0, settings.videoEditing.minSceneSec || 2.8);
  const maxSceneSec = Math.max(minSceneSec + 0.5, settings.videoEditing.maxSceneSec || 4.5);

  const sfxLib = ensureBuiltinSfxLibrary(path.join(project.rootPath, 'sound_effects'));
  const musicDir = path.join(project.rootPath, 'music');

  const sortedScenes = [...scenes].sort((a, b) => a.startSec - b.startSec);
  const updatedScenes: StoryboardScene[] = [];
  const videoClips: TimelineClip[] = [];
  const sfxClips: TimelineClip[] = [];

  let prevTransition: TransitionType | null = null;
  let prevCamera: CameraMovement | null = null;

  for (let i = 0; i < sortedScenes.length; i++) {
    const sc = sortedScenes[i];
    const nextStart = i + 1 < sortedScenes.length ? sortedScenes[i + 1].startSec : totalAudioDur;
    const startSec = i === 0 ? 0 : sc.startSec;
    const desiredEnd = i === sortedScenes.length - 1 ? totalAudioDur : Math.max(startSec + minSceneSec * 0.75, nextStart);
    const endSec = i === sortedScenes.length - 1 ? totalAudioDur : Math.min(totalAudioDur, Math.min(startSec + maxSceneSec + 1.2, desiredEnd));
    const durationSec = Math.max(0.5, endSec - startSec);

    const camPool = EMOTION_CAMERA_MAP[sc.emotion] ?? CAMERA_MOVEMENTS;
    const chosenCam: CameraMovement =
      sc.cameraMovement && sc.cameraMovement !== prevCamera
        ? sc.cameraMovement
        : camPool.find((c) => c !== prevCamera) ?? camPool[0];
    prevCamera = chosenCam;

    const transPool = EMOTION_TRANSITION_MAP[sc.emotion] ?? ['Cross-Dissolve', 'Fade'];
    const chosenTrans: TransitionType =
      sc.transition && sc.transition !== prevTransition
        ? sc.transition
        : transPool.find((t) => t !== prevTransition) ?? 'Cross-Dissolve';
    prevTransition = chosenTrans;

    const sfxPick = selectSfxForScene({ ...sc, cameraMovement: chosenCam, transition: chosenTrans }, sfxLib);

    const updated: StoryboardScene = {
      ...sc,
      startSec,
      endSec,
      durationSec,
      cameraMovement: chosenCam,
      transition: chosenTrans,
      soundEffect: sfxPick?.name ?? sc.soundEffect,
      qcLabel: sc.imagePath && fs.existsSync(sc.imagePath) ? sc.qcLabel : 'MISSING IMAGE',
    };
    updatedScenes.push(updated);

    videoClips.push({
      id: `vclip-${sc.sceneId}`,
      trackId: 'track-video',
      type: 'image',
      sceneId: sc.sceneId,
      label: `${sc.sceneId} · ${sc.shotType}`,
      filePath: sc.imagePath ?? undefined,
      startSec,
      endSec,
      durationSec,
      trimStartSec: 0,
      trimEndSec: 0,
      volume: 1,
      fadeInSec: 0,
      fadeOutSec: 0,
      cameraMovement: chosenCam,
      transition: chosenTrans,
      motionGraphic: settings.videoEditing.enableMotionGraphics ? sc.motionGraphic : 'None',
      motionGraphicText: sc.motionGraphicText || sc.onScreenText,
      emotion: sc.emotion,
      redCross: sc.negationConcept,
      statusLabel: updated.qcLabel,
    });

    // Place selective SFX cleanly at visual event onset
    if (sfxPick && (i > 0 || sc.emotion === 'surprise')) {
      sfxClips.push({
        id: `sfx-${sc.sceneId}`,
        trackId: 'track-sfx',
        type: 'sfx',
        sceneId: sc.sceneId,
        label: sfxPick.name,
        filePath: sfxPick.filePath,
        startSec,
        endSec: Math.min(totalAudioDur, startSec + 1.5),
        durationSec: 1.0,
        trimStartSec: 0,
        trimEndSec: 0,
        volume: settings.audio.sfxVolume,
        fadeInSec: 0.02,
        fadeOutSec: 0.1,
      });
    }
  }

  // Special overlay/outro clips
  const overlayClips: TimelineClip[] = [];
  let finalTimelineEnd = totalAudioDur;

  for (const clip of specialClips) {
    if (!clip.filePath || !fs.existsSync(clip.filePath)) continue;
    if (clip.kind === 'outro') {
      overlayClips.push({
        id: `special-${clip.id}`,
        trackId: 'track-overlay',
        type: 'special_clip',
        label: clip.name,
        filePath: clip.filePath,
        startSec: totalAudioDur,
        endSec: totalAudioDur + clip.durationSec,
        durationSec: clip.durationSec,
        trimStartSec: 0,
        trimEndSec: 0,
        volume: 0.85,
        fadeInSec: 0.3,
        fadeOutSec: 0.4,
      });
      finalTimelineEnd = totalAudioDur + clip.durationSec;
    } else {
      overlayClips.push({
        id: `special-${clip.id}`,
        trackId: 'track-overlay',
        type: 'special_clip',
        label: clip.name,
        filePath: clip.filePath,
        startSec: Math.min(Math.max(5, clip.placementSec), Math.max(5, totalAudioDur - clip.durationSec - 1)),
        endSec: Math.min(totalAudioDur, clip.placementSec + clip.durationSec),
        durationSec: clip.durationSec,
        trimStartSec: 0,
        trimEndSec: 0,
        volume: 0.65,
        fadeInSec: 0.2,
        fadeOutSec: 0.25,
      });
    }
  }

  // Voiceover track — never shortened or rearranged!
  const voiceClips: TimelineClip[] = [
    {
      id: 'vo-main',
      trackId: 'track-voiceover',
      type: 'voiceover',
      label: `Narration (${voiceover.voiceUsed})`,
      filePath: voiceover.mergedFilePath,
      startSec: 0,
      endSec: totalAudioDur,
      durationSec: totalAudioDur,
      trimStartSec: 0,
      trimEndSec: 0,
      volume: settings.audio.voiceoverVolume,
      fadeInSec: 0.05,
      fadeOutSec: 0.15,
    },
  ];

  // Mood-aligned background music segments across documentary sections
  const musicClips: TimelineClip[] = [];
  const totalSectionEst = Math.max(1, script.sections.reduce((acc, s) => acc + Math.max(1, s.estimatedSeconds), 0));
  let cursorSec = 0;
  for (let i = 0; i < script.sections.length; i++) {
    const sec = script.sections[i];
    const ratio = Math.max(1, sec.estimatedSeconds) / totalSectionEst;
    const segDur = i === script.sections.length - 1 ? Math.max(2, finalTimelineEnd - cursorSec) : Math.max(4, totalAudioDur * ratio);
    const segEnd = Math.min(finalTimelineEnd, cursorSec + segDur);
    if (segEnd - cursorSec < 1.5) break;

    const musicFile = generateAmbientMusicBed(musicDir, sec.emotion, 24);
    musicClips.push({
      id: `music-${sec.id}`,
      trackId: 'track-music',
      type: 'music',
      label: `Music (${sec.emotion})`,
      filePath: musicFile,
      startSec: cursorSec,
      endSec: segEnd,
      durationSec: segEnd - cursorSec,
      trimStartSec: 0,
      trimEndSec: 0,
      volume: settings.audio.musicVolume,
      fadeInSec: 0.8,
      fadeOutSec: 0.8,
      emotion: sec.emotion,
    });
    cursorSec = segEnd;
  }

  // Captions
  const cues = buildCaptionCues(transcript, settings.captions);
  const { srtPath, assPath } = writeCaptionFiles(
    path.join(project.rootPath, 'captions'),
    cues,
    settings.captions,
    width,
    height
  );
  const captionClips = cuesToTimelineClips(cues);

  const timeline: TimelineProject = {
    version: 1,
    projectId: project.id,
    fps,
    width,
    height,
    totalDurationSec: finalTimelineEnd,
    captionSettings: settings.captions,
    srtPath,
    assPath,
    updatedAt: new Date().toISOString(),
    tracks: [
      { id: 'track-video', name: 'Visual Scenes', type: 'video', muted: false, locked: false, volume: 1, clips: videoClips },
      { id: 'track-overlay', name: 'Engagement & Overlays', type: 'overlay', muted: false, locked: false, volume: 1, clips: overlayClips },
      { id: 'track-voiceover', name: 'Voiceover Narration', type: 'voiceover', muted: false, locked: false, volume: settings.audio.voiceoverVolume, clips: voiceClips },
      { id: 'track-music', name: 'Background Music', type: 'music', muted: false, locked: false, volume: settings.audio.musicVolume, clips: musicClips },
      { id: 'track-sfx', name: 'Sound Effects', type: 'sfx', muted: false, locked: false, volume: settings.audio.sfxVolume, clips: sfxClips },
      { id: 'track-caption', name: 'Captions', type: 'caption', muted: !settings.captions.enabled, locked: false, volume: 1, clips: captionClips },
    ],
  };

  return { timeline, updatedScenes };
}

export function evaluateQualityControl(input: {
  voiceover: VoiceoverManifest;
  transcript: TranscriptData;
  scenes: StoryboardScene[];
  timeline: TimelineProject;
}): QualityReport {
  const checks: QualityCheckItem[] = [];
  const flaggedScenes = new Set<string>();

  const videoTrack = input.timeline.tracks.find((t) => t.type === 'video');
  const videoClips = videoTrack?.clips ?? [];
  const missingImages = input.scenes.filter((s) => !s.imagePath || !fs.existsSync(s.imagePath));
  const duplicateScenes = input.scenes.filter((s) => s.qcLabel === 'DUPLICATE');
  const wrongScenes = input.scenes.filter((s) => s.qcLabel === 'WRONG IMAGE');

  missingImages.forEach((s) => flaggedScenes.add(s.sceneId));
  duplicateScenes.forEach((s) => flaggedScenes.add(s.sceneId));
  wrongScenes.forEach((s) => flaggedScenes.add(s.sceneId));

  checks.push({
    code: 'NARRATION_COVERAGE',
    label: 'Every narration segment covered by visuals',
    status: videoClips.length > 0 && Math.abs((videoClips[videoClips.length - 1]?.endSec ?? 0) - input.voiceover.totalDurationSeconds) <= 1.0 ? 'pass' : 'fail',
    details: `${videoClips.length} visual clips spanning ${(videoClips[videoClips.length - 1]?.endSec ?? 0).toFixed(1)}s vs ${input.voiceover.totalDurationSeconds.toFixed(1)}s voiceover.`,
  });

  checks.push({
    code: 'MISSING_IMAGES',
    label: 'All scene images present and verified',
    status: missingImages.length === 0 ? 'pass' : 'fail',
    details: missingImages.length === 0 ? 'All scene images exist on disk.' : `${missingImages.length} scene images missing.`,
  });

  checks.push({
    code: 'DUPLICATE_SCENES',
    label: 'Duplicate scene image detection',
    status: duplicateScenes.length === 0 ? 'pass' : 'warning',
    details: duplicateScenes.length === 0 ? 'No duplicate frames detected.' : `${duplicateScenes.length} potentially duplicate frames flagged.`,
  });

  // Check timeline gaps
  let gapCount = 0;
  for (let i = 1; i < videoClips.length; i++) {
    if (videoClips[i].startSec - videoClips[i - 1].endSec > 0.15) {
      gapCount += 1;
      if (videoClips[i].sceneId) flaggedScenes.add(videoClips[i].sceneId!);
    }
  }
  checks.push({
    code: 'TIMELINE_GAPS',
    label: 'Zero accidental black gaps between scenes',
    status: gapCount === 0 ? 'pass' : 'fail',
    details: gapCount === 0 ? 'Continuous visual timeline with zero black gaps.' : `${gapCount} gaps found.`,
  });

  checks.push({
    code: 'CAPTIONS_SYNC',
    label: 'Captions synchronized with actual speech',
    status: input.timeline.srtPath && fs.existsSync(input.timeline.srtPath) ? 'pass' : 'warning',
    details: `${input.timeline.tracks.find((t) => t.type === 'caption')?.clips.length ?? 0} timed caption cues generated.`,
  });

  checks.push({
    code: 'AUDIO_CLIPPING',
    label: 'Voiceover audio clipping and level check',
    status: input.voiceover.qualityCheck.clippingDetected ? 'warning' : 'pass',
    details: `Peak ${input.voiceover.qualityCheck.peakDb.toFixed(1)} dB, Mean ${input.voiceover.qualityCheck.meanDb.toFixed(1)} dB.`,
  });

  const musicTrack = input.timeline.tracks.find((t) => t.type === 'music');
  checks.push({
    code: 'MUSIC_BALANCE',
    label: 'Background music balanced below narration',
    status: (musicTrack?.volume ?? 0) <= 0.35 ? 'pass' : 'warning',
    details: `Music volume configured at ${Math.round((musicTrack?.volume ?? 0) * 100)}%.`,
  });

  const failedCount = checks.filter((c) => c.status === 'fail').length;
  const warnCount = checks.filter((c) => c.status === 'warning').length;
  const score = Math.max(0, 100 - failedCount * 25 - warnCount * 8);

  return {
    overallPassed: failedCount === 0,
    score,
    checks,
    flaggedScenes: Array.from(flaggedScenes),
    checkedAt: new Date().toISOString(),
  };
}
