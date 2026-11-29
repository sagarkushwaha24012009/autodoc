import fs from 'node:fs';
import path from 'node:path';
import type { CaptionSettings, TimelineClip, TranscriptData } from '@shared/types';

function formatSrtTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const ms = Math.round((clamped - Math.floor(clamped)) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

function formatAssTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const cs = Math.min(99, Math.round((clamped - Math.floor(clamped)) * 100));
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function hexToAssBgr(hex: string, alphaHex = '00'): string {
  const clean = hex.replace('#', '').trim();
  if (clean.length !== 6) return `&H${alphaHex}FFFFFF`;
  const r = clean.slice(0, 2);
  const g = clean.slice(2, 4);
  const b = clean.slice(4, 6);
  return `&H${alphaHex}${b}${g}${r}`.toUpperCase();
}

export interface CaptionCue {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  words: Array<{ word: string; startSec: number; endSec: number; isKeyword: boolean }>;
}

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of', 'with',
  'is', 'was', 'are', 'were', 'be', 'been', 'it', 'this', 'that', 'these', 'those',
  'as', 'by', 'from', 'so', 'if', 'into', 'than', 'then', 'about', 'they', 'we', 'you',
]);

export function buildCaptionCues(transcript: TranscriptData, settings: CaptionSettings): CaptionCue[] {
  const maxWords = Math.max(2, Math.min(12, settings.maxWordsPerCaption || 6));
  const cues: CaptionCue[] = [];

  if (transcript.words.length > 0) {
    let chunk: typeof transcript.words = [];
    for (let i = 0; i < transcript.words.length; i++) {
      chunk.push(transcript.words[i]);
      const wordText = transcript.words[i].word.trim();
      const endsSentence = /[.!?]$/.test(wordText);
      const nextPause =
        i + 1 < transcript.words.length
          ? transcript.words[i + 1].startSec - transcript.words[i].endSec > 0.45
          : false;
      if (chunk.length >= maxWords || endsSentence || nextPause || i === transcript.words.length - 1) {
        const text = chunk.map((w) => w.word).join(' ').trim();
        if (text) {
          cues.push({
            id: `cap-${cues.length + 1}`,
            startSec: chunk[0].startSec,
            endSec: Math.max(chunk[chunk.length - 1].endSec, chunk[0].startSec + 0.35),
            text,
            words: chunk.map((w) => ({
              word: w.word,
              startSec: w.startSec,
              endSec: w.endSec,
              isKeyword:
                w.word.replace(/[^a-zA-Z0-9]/g, '').length >= 6 &&
                !STOP_WORDS.has(w.word.toLowerCase().replace(/[^a-z]/g, '')),
            })),
          });
        }
        chunk = [];
      }
    }
    return cues;
  }

  // Sentence fallback when provider does not supply word-level offsets
  for (const sent of transcript.sentences) {
    const tokens = sent.text.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const totalDur = Math.max(0.4, sent.endSec - sent.startSec);
    let offset = 0;
    for (let i = 0; i < tokens.length; i += maxWords) {
      const slice = tokens.slice(i, i + maxWords);
      const fracStart = offset / tokens.length;
      const fracEnd = (offset + slice.length) / tokens.length;
      const startSec = sent.startSec + totalDur * fracStart;
      const endSec = sent.startSec + totalDur * fracEnd;
      const sliceDur = Math.max(0.25, endSec - startSec);
      const perWord = sliceDur / slice.length;
      cues.push({
        id: `cap-${cues.length + 1}`,
        startSec,
        endSec,
        text: slice.join(' '),
        words: slice.map((w, idx) => ({
          word: w,
          startSec: startSec + idx * perWord,
          endSec: startSec + (idx + 1) * perWord,
          isKeyword:
            w.replace(/[^a-zA-Z0-9]/g, '').length >= 6 &&
            !STOP_WORDS.has(w.toLowerCase().replace(/[^a-z]/g, '')),
        })),
      });
      offset += slice.length;
    }
  }

  return cues;
}

export function generateSrtContent(cues: CaptionCue[]): string {
  return cues
    .map(
      (cue, idx) =>
        `${idx + 1}\n${formatSrtTime(cue.startSec)} --> ${formatSrtTime(cue.endSec)}\n${cue.text}\n`
    )
    .join('\n');
}

export function generateAssContent(
  cues: CaptionCue[],
  settings: CaptionSettings,
  videoWidth: number,
  videoHeight: number
): string {
  const alignment = settings.position === 'top' ? 8 : 2;
  const marginV =
    settings.position === 'lower-third'
      ? Math.round(videoHeight * 0.145)
      : Math.round(videoHeight * 0.11);

  const primary = hexToAssBgr(settings.color);
  const secondary = hexToAssBgr(settings.highlightColor);
  const outline = hexToAssBgr(settings.outlineColor);
  const shadow = hexToAssBgr(settings.shadowColor, '88');

  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${videoWidth}
PlayResY: ${videoHeight}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${settings.font || 'Segoe UI'},${Math.round(settings.fontSize || 56)},${primary},${secondary},${outline},${shadow},1,0,0,0,100,100,0.4,0,1,5,3,${alignment},84,84,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const lines = cues.map((cue) => {
    const start = formatAssTime(cue.startSec);
    const end = formatAssTime(cue.endSec);
    const cx = Math.round(videoWidth / 2);
    const cy =
      settings.position === 'top'
        ? marginV + 40
        : videoHeight - marginV - 24;

    let body = '';
    switch (settings.animation) {
      case 'Word-by-Word Highlighting': {
        body = cue.words
          .map((w) => {
            const cs = Math.max(5, Math.round((w.endSec - w.startSec) * 100));
            return `{\\kf${cs}}${w.word}`;
          })
          .join(' ');
        // Swap primary & secondary so unhighlighted is white and active sweep is highlightColor
        body = `{\\1c${secondary}\\2c${primary}}${body}`;
        break;
      }
      case 'Keyword Emphasis': {
        body = cue.words
          .map((w) =>
            w.isKeyword
              ? `{\\c${secondary}\\b1\\fscx108\\fscy108}${w.word}{\\c${primary}\\b1\\fscx100\\fscy100}`
              : w.word
          )
          .join(' ');
        break;
      }
      case 'Pop-Up':
      case 'Scale-Up': {
        body = `{\\fscx80\\fscy80\\t(0,120,\\fscx104\\fscy104)\\t(120,200,\\fscx100\\fscy100)}${cue.text}`;
        break;
      }
      case 'Slide-In': {
        body = `{\\move(${cx},${cy + 36},${cx},${cy},0,150)\\fad(100,80)}${cue.text}`;
        break;
      }
      case 'Fade-In':
      case 'Smooth Text Transitions': {
        body = `{\\fad(180,140)}${cue.text}`;
        break;
      }
      case 'Typewriter':
      case 'Text Mask Reveal': {
        body = cue.words
          .map((w) => {
            const cs = Math.max(4, Math.round((w.endSec - w.startSec) * 100));
            return `{\\k${cs}}${w.word}`;
          })
          .join(' ');
        break;
      }
      default:
        body = cue.text;
    }

    return `Dialogue: 0,${start},${end},Default,,0,0,0,,${body}`;
  });

  return header + lines.join('\n') + '\n';
}

export function writeCaptionFiles(
  captionsDir: string,
  cues: CaptionCue[],
  settings: CaptionSettings,
  width: number,
  height: number
): { srtPath: string; assPath: string } {
  fs.mkdirSync(captionsDir, { recursive: true });
  const srtPath = path.join(captionsDir, 'captions.srt');
  const assPath = path.join(captionsDir, 'captions.ass');
  fs.writeFileSync(srtPath, generateSrtContent(cues), 'utf8');
  fs.writeFileSync(assPath, generateAssContent(cues, settings, width, height), 'utf8');
  return { srtPath, assPath };
}

export function cuesToTimelineClips(cues: CaptionCue[]): TimelineClip[] {
  return cues.map((c) => ({
    id: c.id,
    trackId: 'track-caption',
    type: 'caption',
    label: c.text,
    startSec: c.startSec,
    endSec: c.endSec,
    durationSec: c.endSec - c.startSec,
    trimStartSec: 0,
    trimEndSec: 0,
    volume: 1,
    fadeInSec: 0,
    fadeOutSec: 0,
    captionText: c.text,
    highlightWords: c.words.filter((w) => w.isKeyword).map((w) => w.word),
  }));
}
