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
  const lines = wrapTitle(titleOverlay || 'THE UNTOLD STORY', 15);

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
      <defs>
        <linearGradient id="leftScrim" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="rgba(8,11,17,0.92)"/>
          <stop offset="48%" stop-color="rgba(8,11,17,0.68)"/>
          <stop offset="100%" stop-color="rgba(8,11,17,0.05)"/>
        </linearGradient>
      </defs>
      <rect width="${W}" height="${H}" fill="url(#leftScrim)"/>
      <rect x="52" y="54" width="12" height="${lines.length * 98 + 20}" rx="6" fill="${accentColor}"/>
      ${lines
        .map(
          (line, idx) => `
          <text x="88" y="${142 + idx * 98}" font-family="Segoe UI, Arial Black, sans-serif" font-size="84" font-weight="900" fill="#0B0D12" stroke="#0B0D12" stroke-width="14" stroke-linejoin="round">${escapeXml(line)}</text>
          <text x="88" y="${142 + idx * 98}" font-family="Segoe UI, Arial Black, sans-serif" font-size="84" font-weight="900" fill="${idx === lines.length - 1 ? accentColor : '#FFFFFF'}">${escapeXml(line)}</text>`
        )
        .join('')}
      <rect x="88" y="${H - 94}" width="264" height="44" rx="10" fill="rgba(15,23,42,0.9)" stroke="${accentColor}" stroke-width="2"/>
      <text x="220" y="${H - 65}" font-family="Segoe UI, Arial, sans-serif" font-size="20" font-weight="800" fill="#F8FAFC" text-anchor="middle" letter-spacing="2">DOCUMENTARY</text>
    </svg>
  `;

  await sharp(rawImagePath)
    .resize(W, H, { fit: 'cover', position: 'centre' })
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
    .png()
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
