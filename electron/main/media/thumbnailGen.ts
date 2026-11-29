import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapTitle(text: string, maxChars = 16): string[] {
  const words = text.trim().toUpperCase().split(/\s+/).filter(Boolean);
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

export async function composeYouTubeThumbnail(options: {
  rawImagePath: string;
  outPath: string;
  titleOverlay: string;
  accentColor?: string;
}): Promise<{ finalPath: string; width: number; height: number; contrastScore: number }> {
  const { rawImagePath, outPath, titleOverlay, accentColor = '#22D3EE' } = options;
  const W = 1280;
  const H = 720;

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const compactTitle = (titleOverlay || 'THE UNTOLD STORY').trim().split(/\s+/).filter(Boolean).slice(0, 4).join(' ');
  const lines = wrapTitle(compactTitle, 12);
  const fontSize = lines.length >= 3 ? 88 : lines.length === 2 ? 104 : 114;
  const lineHeight = Math.round(fontSize * 1.1);
  const startY = Math.round(H * 0.36) - Math.round(((lines.length - 1) * lineHeight) / 2);

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
      <defs>
        <linearGradient id="leftScrim" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="rgba(5,8,15,0.92)"/>
          <stop offset="44%" stop-color="rgba(5,8,15,0.58)"/>
          <stop offset="85%" stop-color="rgba(5,8,15,0.06)"/>
          <stop offset="100%" stop-color="rgba(5,8,15,0.16)"/>
        </linearGradient>
        <linearGradient id="edgeVignette" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="rgba(5,8,15,0.22)"/>
          <stop offset="50%" stop-color="rgba(5,8,15,0.0)"/>
          <stop offset="100%" stop-color="rgba(5,8,15,0.68)"/>
        </linearGradient>
      </defs>
      <rect width="${W}" height="${H}" fill="url(#leftScrim)"/>
      <rect width="${W}" height="${H}" fill="url(#edgeVignette)"/>
      <rect x="52" y="${Math.max(44, startY - fontSize + 10)}" width="12" height="${lines.length * lineHeight}" rx="6" fill="${accentColor}"/>
      ${lines
        .map(
          (line, idx) => `
          <text x="86" y="${startY + idx * lineHeight}" font-family="Impact, 'Arial Black', 'Segoe UI Black', sans-serif" font-size="${fontSize}" font-weight="900" letter-spacing="1.5" fill="#05080F" stroke="#05080F" stroke-width="18" stroke-linejoin="round">${escapeXml(line)}</text>
          <text x="86" y="${startY + idx * lineHeight}" font-family="Impact, 'Arial Black', 'Segoe UI Black', sans-serif" font-size="${fontSize}" font-weight="900" letter-spacing="1.5" fill="${idx === lines.length - 1 ? accentColor : '#F8FAFC'}">${escapeXml(line)}</text>`
        )
        .join('')}
    </svg>
  `;

  await sharp(rawImagePath)
    .resize(W, H, { fit: 'cover', position: 'centre' })
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
    .png({ compressionLevel: 9, palette: true })
    .toFile(outPath);

  const stats = await sharp(outPath).stats();
  const avgStd = stats.channels.reduce((a, c) => a + c.stdev, 0) / Math.max(1, stats.channels.length);
  const contrastScore = Math.min(100, Math.round((avgStd / 72) * 100));

  return {
    finalPath: outPath,
    width: W,
    height: H,
    contrastScore,
  };
}
