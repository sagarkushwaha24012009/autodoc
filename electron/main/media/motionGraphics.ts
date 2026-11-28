import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { MotionGraphicType } from '@shared/pipeline';
import { runFfmpeg } from './ffmpegRunner';

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapLines(text: string, maxChars = 24): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > maxChars && cur) {
      lines.push(cur.trim());
      cur = w;
    } else {
      cur = (cur + ' ' + w).trim();
    }
  }
  if (cur) lines.push(cur);
  return lines.slice(0, 3);
}

export async function renderMotionGraphicOverlayPng(options: {
  outPath: string;
  width: number;
  height: number;
  motionGraphic: MotionGraphicType;
  labelText?: string;
  redCross?: boolean;
}): Promise<string | null> {
  const { outPath, width, height, motionGraphic, labelText, redCross } = options;
  if (motionGraphic === 'None' && !redCross) return null;

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const parts: string[] = [];
  const safeText = (labelText || '').trim();
  const lines = wrapLines(safeText || 'KEY INSIGHT', 22);

  if (redCross) {
    const cx = Math.round(width * 0.5);
    const cy = Math.round(height * 0.48);
    const arm = Math.round(Math.min(width, height) * 0.17);
    const stroke = Math.max(14, Math.round(width * 0.015));
    parts.push(`
      <g opacity="0.93">
        <circle cx="${cx}" cy="${cy}" r="${arm + 26}" fill="rgba(15, 23, 42, 0.25)" stroke="#EF4444" stroke-width="${Math.round(stroke * 0.65)}" />
        <line x1="${cx - arm}" y1="${cy - arm}" x2="${cx + arm}" y2="${cy + arm}" stroke="#EF4444" stroke-width="${stroke}" stroke-linecap="round" />
        <line x1="${cx + arm}" y1="${cy - arm}" x2="${cx - arm}" y2="${cy + arm}" stroke="#EF4444" stroke-width="${stroke}" stroke-linecap="round" />
      </g>
    `);
  }

  switch (motionGraphic) {
    case 'Thought bubbles':
    case 'Speech bubbles':
    case 'Message bubbles': {
      const bx = Math.round(width * 0.63);
      const by = Math.round(height * 0.11);
      const bw = Math.round(width * 0.31);
      const bh = Math.round(height * 0.19);
      const tail =
        motionGraphic === 'Thought bubbles'
          ? `<circle cx="${bx + 42}" cy="${by + bh + 22}" r="14" fill="#F8FAFC" stroke="#0F172A" stroke-width="5"/>
             <circle cx="${bx + 18}" cy="${by + bh + 48}" r="8" fill="#F8FAFC" stroke="#0F172A" stroke-width="4"/>`
          : `<polygon points="${bx + 48},${by + bh - 2} ${bx + 20},${by + bh + 34} ${bx + 88},${by + bh - 2}" fill="#F8FAFC" stroke="#0F172A" stroke-width="5"/>`;
      parts.push(`
        <g>
          <rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="28" fill="#F8FAFC" stroke="#0F172A" stroke-width="6"/>
          ${tail}
          ${lines
            .map(
              (line, idx) =>
                `<text x="${bx + bw / 2}" y="${by + 58 + idx * 38}" font-family="Segoe UI, Arial, sans-serif" font-size="28" font-weight="700" fill="#0F172A" text-anchor="middle">${escapeXml(line)}</text>`
            )
            .join('')}
        </g>
      `);
      break;
    }

    case 'Notification cards':
    case 'UI pop-ups':
    case 'Callout graphics':
    case 'Animated labels': {
      const cx = Math.round(width * 0.05);
      const cy = Math.round(height * 0.08);
      const cw = Math.round(width * 0.34);
      const ch = Math.round(height * 0.14);
      parts.push(`
        <g>
          <rect x="${cx}" y="${cy}" width="${cw}" height="${ch}" rx="18" fill="rgba(15, 23, 42, 0.90)" stroke="#22D3EE" stroke-width="3"/>
          <rect x="${cx}" y="${cy}" width="10" height="${ch}" rx="5" fill="#22D3EE"/>
          ${lines
            .slice(0, 2)
            .map(
              (line, idx) =>
                `<text x="${cx + 28}" y="${cy + 52 + idx * 36}" font-family="Segoe UI, Arial, sans-serif" font-size="26" font-weight="700" fill="#F1F5F9">${escapeXml(line)}</text>`
            )
            .join('')}
        </g>
      `);
      break;
    }

    case 'Animated arrows':
    case 'Animated lines': {
      const ax = Math.round(width * 0.18);
      const ay = Math.round(height * 0.24);
      parts.push(`
        <g>
          <path d="M ${ax} ${ay} Q ${ax + 160} ${ay - 90} ${ax + 310} ${ay - 10}" fill="none" stroke="#F97316" stroke-width="9" stroke-linecap="round"/>
          <polygon points="${ax + 325},${ay - 6} ${ax + 285},${ay - 30} ${ax + 292},${ay + 14}" fill="#F97316"/>
        </g>
      `);
      break;
    }

    case 'Circles':
    case 'Highlights': {
      const rx = Math.round(width * 0.19);
      const ry = Math.round(height * 0.16);
      parts.push(`
        <ellipse cx="${Math.round(width * 0.5)}" cy="${Math.round(height * 0.47)}" rx="${rx}" ry="${ry}" fill="none" stroke="#22D3EE" stroke-width="8" stroke-dasharray="18 10" opacity="0.9"/>
      `);
      break;
    }

    case 'Question marks':
    case 'Exclamation marks':
    case 'Reaction graphics':
    case 'Floating icons':
    case 'Floating symbols': {
      const sym =
        motionGraphic === 'Question marks'
          ? '?'
          : motionGraphic === 'Exclamation marks'
            ? '!'
            : '★';
      const fill = motionGraphic === 'Question marks' ? '#22D3EE' : '#F97316';
      const x = Math.round(width * 0.84);
      const y = Math.round(height * 0.23);
      parts.push(`
        <g>
          <circle cx="${x}" cy="${y - 24}" r="48" fill="#0F172A" stroke="${fill}" stroke-width="6"/>
          <text x="${x}" y="${y - 4}" font-family="Segoe UI, Arial, sans-serif" font-size="60" font-weight="900" fill="${fill}" text-anchor="middle">${sym}</text>
        </g>
      `);
      break;
    }

    case 'Animated diagrams':
    case 'Visual comparisons':
    case 'Split-screen compositions': {
      const dx = Math.round(width * 0.65);
      const dy = Math.round(height * 0.08);
      parts.push(`
        <g>
          <rect x="${dx}" y="${dy}" width="${Math.round(width * 0.29)}" height="${Math.round(height * 0.13)}" rx="16" fill="rgba(15,23,42,0.88)" stroke="#4ADE80" stroke-width="3"/>
          <text x="${dx + 22}" y="${dy + 54}" font-family="Segoe UI, Arial, sans-serif" font-size="25" font-weight="700" fill="#4ADE80">${escapeXml(lines[0] || 'KEY COMPARISON')}</text>
        </g>
      `);
      break;
    }

    case 'Background particles': {
      parts.push(`
        <g opacity="0.42">
          <circle cx="${Math.round(width * 0.12)}" cy="${Math.round(height * 0.2)}" r="8" fill="#22D3EE"/>
          <circle cx="${Math.round(width * 0.88)}" cy="${Math.round(height * 0.28)}" r="10" fill="#F97316"/>
          <circle cx="${Math.round(width * 0.2)}" cy="${Math.round(height * 0.72)}" r="6" fill="#86EFAC"/>
          <circle cx="${Math.round(width * 0.82)}" cy="${Math.round(height * 0.75)}" r="7" fill="#22D3EE"/>
        </g>
      `);
      break;
    }

    case 'None':
    default:
      break;
  }

  if (parts.length === 0) return null;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    ${parts.join('\n')}
  </svg>`;

  await sharp(Buffer.from(svg)).png().toFile(outPath);
  return outPath;
}

export async function generateSpecialEngagementClip(options: {
  kind: 'like_animation' | 'subscribe_animation' | 'outro';
  projectTitle: string;
  outPath: string;
  width: number;
  height: number;
  fps: number;
  sfxPath?: string;
  customFfmpeg?: string;
}): Promise<string> {
  const { kind, projectTitle, outPath, width, height, fps, sfxPath, customFfmpeg } = options;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const cardPng = outPath.replace(/\.mp4$/i, '.png');

  let svgContent = '';
  const durationSec = kind === 'outro' ? 4.5 : 2.8;

  if (kind === 'like_animation') {
    const bw = Math.round(width * 0.42);
    const bh = Math.round(height * 0.16);
    const bx = Math.round((width - bw) / 2);
    const by = Math.round(height * 0.72);
    svgContent = `
      <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
        <rect width="${width}" height="${height}" fill="rgba(11,13,18,0.0)"/>
        <rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="28" fill="#0F172A" stroke="#22D3EE" stroke-width="5"/>
        <circle cx="${bx + 74}" cy="${by + bh / 2}" r="42" fill="#22D3EE"/>
        <text x="${bx + 74}" y="${by + bh / 2 + 14}" font-family="Segoe UI, Arial" font-size="40" font-weight="900" fill="#0B0D12" text-anchor="middle">👍🏻</text>
        <text x="${bx + 140}" y="${by + bh / 2 - 4}" font-family="Segoe UI, Arial" font-size="34" font-weight="800" fill="#F8FAFC">Enjoying the story?</text>
        <text x="${bx + 140}" y="${by + bh / 2 + 34}" font-family="Segoe UI, Arial" font-size="24" font-weight="600" fill="#22D3EE">Tap Like to support this documentary</text>
      </svg>`;
  } else if (kind === 'subscribe_animation') {
    const bw = Math.round(width * 0.46);
    const bh = Math.round(height * 0.16);
    const bx = Math.round((width - bw) / 2);
    const by = Math.round(height * 0.72);
    svgContent = `
      <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
        <rect width="${width}" height="${height}" fill="rgba(11,13,18,0.0)"/>
        <rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="28" fill="#0F172A" stroke="#F97316" stroke-width="5"/>
        <rect x="${bx + 28}" y="${by + 28}" width="210" height="${bh - 56}" rx="18" fill="#EF4444"/>
        <text x="${bx + 133}" y="${by + bh / 2 + 10}" font-family="Segoe UI, Arial" font-size="30" font-weight="900" fill="#FFFFFF" text-anchor="middle">SUBSCRIBE</text>
        <text x="${bx + 266}" y="${by + bh / 2 - 4}" font-family="Segoe UI, Arial" font-size="30" font-weight="800" fill="#F8FAFC">More documentaries ahead</text>
        <text x="${bx + 266}" y="${by + bh / 2 + 32}" font-family="Segoe UI, Arial" font-size="22" font-weight="600" fill="#CBD5E1">Turn on notifications for new episodes</text>
      </svg>`;
  } else {
    const titleLines = wrapLines(projectTitle || 'Thanks for Watching', 28);
    svgContent = `
      <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
        <defs>
          <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#0B0D12"/>
            <stop offset="100%" stop-color="#1E293B"/>
          </linearGradient>
        </defs>
        <rect width="${width}" height="${height}" fill="url(#bg)"/>
        <rect x="${Math.round(width * 0.08)}" y="${Math.round(height * 0.14)}" width="${Math.round(width * 0.84)}" height="${Math.round(height * 0.72)}" rx="32" fill="rgba(15,23,42,0.75)" stroke="#334155" stroke-width="3"/>
        <text x="${width / 2}" y="${Math.round(height * 0.34)}" font-family="Segoe UI, Arial" font-size="34" font-weight="700" fill="#22D3EE" text-anchor="middle">THANKS FOR WATCHING</text>
        ${titleLines
          .map(
            (l, i) =>
              `<text x="${width / 2}" y="${Math.round(height * 0.47) + i * 58}" font-family="Segoe UI, Arial" font-size="48" font-weight="900" fill="#F8FAFC" text-anchor="middle">${escapeXml(l)}</text>`
          )
          .join('')}
        <text x="${width / 2}" y="${Math.round(height * 0.74)}" font-family="Segoe UI, Arial" font-size="26" font-weight="600" fill="#94A3B8" text-anchor="middle">Subscribe for the next deep-dive documentary</text>
      </svg>`;
  }

  await sharp(Buffer.from(svgContent)).png().toFile(cardPng);

  const args: string[] = ['-loop', '1', '-t', String(durationSec), '-i', cardPng];
  if (sfxPath && fs.existsSync(sfxPath)) {
    args.push('-i', sfxPath);
  } else {
    args.push('-f', 'lavfi', '-t', String(durationSec), '-i', 'anullsrc=r=44100:cl=stereo');
  }
  args.push(
    '-vf',
    `scale=${width}:${height},fade=t=in:st=0:d=0.35,fade=t=out:st=${(durationSec - 0.4).toFixed(2)}:d=0.4,format=yuv420p`,
    '-af',
    `apad=whole_dur=${durationSec}`,
    '-t',
    String(durationSec),
    '-r',
    String(fps),
    '-c:v',
    'libx264',
    '-preset',
    'fast',
    '-crf',
    '20',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    outPath
  );

  await runFfmpeg(args, { customFfmpeg });
  return outPath;
}
