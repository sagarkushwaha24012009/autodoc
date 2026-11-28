import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import sharp from 'sharp';
import type { AspectRatio } from '@shared/types';
import type { ImageGenRequest, ImageGenResponse } from '../ai/types';
import { getFfmpegBinary } from '../media/ffmpegRunner';
import { localResourceManager } from './resourceManager';

export interface LocalImageOptions {
  storageDir: string;
  ffmpegPath?: string;
  numThread?: number;
  sequential?: boolean;
  localImageFallbackMode?: 'sd_cpu' | 'procedural_svg';
}

function targetDimensions(aspectRatio: AspectRatio): { width: number; height: number; sdWidth: number; sdHeight: number } {
  switch (aspectRatio) {
    case '9:16':
      return { width: 720, height: 1280, sdWidth: 288, sdHeight: 512 };
    case '1:1':
      return { width: 1024, height: 1024, sdWidth: 384, sdHeight: 384 };
    case '4:3':
      return { width: 1024, height: 768, sdWidth: 448, sdHeight: 336 };
    default:
      return { width: 1280, height: 720, sdWidth: 512, sdHeight: 288 };
  }
}

function hashPrompt(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pickPalette(prompt: string, seed: number): {
  skyTop: string;
  skyBottom: string;
  horizon: string;
  accent: string;
  ground: string;
} {
  const lower = prompt.toLowerCase();
  if (lower.includes('ocean') || lower.includes('sea') || lower.includes('deep') || lower.includes('water')) {
    return { skyTop: '#081C2E', skyBottom: '#134E6F', horizon: '#22D3EE', accent: '#7DD3FC', ground: '#04121F' };
  }
  if (lower.includes('space') || lower.includes('cosmos') || lower.includes('star') || lower.includes('galaxy')) {
    return { skyTop: '#070614', skyBottom: '#1B1446', horizon: '#8B5CF6', accent: '#F472B6', ground: '#09091A' };
  }
  if (lower.includes('ancient') || lower.includes('desert') || lower.includes('rome') || lower.includes('history')) {
    return { skyTop: '#1F140E', skyBottom: '#5A341B', horizon: '#F59E0B', accent: '#FDE68A', ground: '#140B07' };
  }
  if (lower.includes('forest') || lower.includes('nature') || lower.includes('mountain')) {
    return { skyTop: '#0B1F1A', skyBottom: '#1B4332', horizon: '#34D399', accent: '#A7F3D0', ground: '#06130F' };
  }
  const palettes = [
    { skyTop: '#0B1020', skyBottom: '#1E293B', horizon: '#38BDF8', accent: '#FBBF24', ground: '#090D16' },
    { skyTop: '#1A1128', skyBottom: '#3B1D5E', horizon: '#F43F5E', accent: '#FDA4AF', ground: '#100A19' },
    { skyTop: '#0F172A', skyBottom: '#334155', horizon: '#22D3EE', accent: '#93C5FD', ground: '#020617' },
  ];
  return palettes[seed % palettes.length];
}

function escapeXml(str: string): string {
  return str.replace(/[<>&'"]/g, (ch) => {
    switch (ch) {
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '&': return '&amp;';
      case "'": return '&apos;';
      case '"': return '&quot;';
      default: return ch;
    }
  });
}

function buildProceduralSceneSvg(prompt: string, width: number, height: number): string {
  const seed = hashPrompt(prompt);
  const p = pickPalette(prompt, seed);
  const sunX = Math.round(width * (0.25 + ((seed % 50) / 100)));
  const sunY = Math.round(height * 0.36);
  const sunR = Math.round(Math.min(width, height) * 0.12);

  const ridgePoints = (baseY: number, amp: number, offset: number): string => {
    const pts: string[] = [`0,${height}`, `0,${baseY}`];
    const cols = 8;
    for (let i = 1; i <= cols; i += 1) {
      const x = Math.round((width / cols) * i);
      const wave = Math.sin((seed + i * 17 + offset) * 0.75) * amp;
      const y = Math.round(baseY + wave);
      pts.push(`${x},${y}`);
    }
    pts.push(`${width},${height}`);
    return pts.join(' ');
  };

  const lower = prompt.toLowerCase();
  const isUrban = /city|lab|server|factory|station|tower|bridge|architecture|street|library/.test(lower);
  const buildings: string[] = [];
  if (isUrban) {
    const count = 14;
    const slotW = Math.ceil(width / count);
    for (let i = 0; i < count; i += 1) {
      const h = Math.round(height * (0.14 + (((seed >> (i % 16)) & 7) / 28)));
      const bx = i * slotW + 4;
      const bw = Math.max(20, slotW - 10);
      const by = Math.round(height * 0.72) - h;
      buildings.push(
        `<rect x="${bx}" y="${by}" width="${bw}" height="${h}" rx="3" fill="${p.ground}" opacity="0.88" />`
      );
    }
  }

  const stars = Array.from({ length: 18 }, (_, i) => {
    const sx = ((seed * (i + 3) * 37) % width);
    const sy = ((seed * (i + 7) * 53) % Math.round(height * 0.55));
    const sr = (i % 3) + 1;
    return `<circle cx="${sx}" cy="${sy}" r="${sr}" fill="${p.accent}" opacity="${0.25 + (i % 4) * 0.15}" />`;
  }).join('');

  const subtitle = escapeXml(prompt.slice(0, 72).trim());

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${p.skyTop}" />
      <stop offset="68%" stop-color="${p.skyBottom}" />
      <stop offset="100%" stop-color="${p.ground}" />
    </linearGradient>
    <radialGradient id="glow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="${p.accent}" stop-opacity="0.72" />
      <stop offset="45%" stop-color="${p.horizon}" stop-opacity="0.25" />
      <stop offset="100%" stop-color="${p.horizon}" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="vignette" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#000000" stop-opacity="0.22" />
      <stop offset="50%" stop-color="#000000" stop-opacity="0" />
      <stop offset="100%" stop-color="#000000" stop-opacity="0.58" />
    </linearGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#sky)" />
  ${stars}
  <circle cx="${sunX}" cy="${sunY}" r="${sunR * 2.6}" fill="url(#glow)" />
  <circle cx="${sunX}" cy="${sunY}" r="${sunR}" fill="${p.accent}" opacity="0.88" />
  <polygon points="${ridgePoints(Math.round(height * 0.6), 44, 1)}" fill="${p.skyBottom}" opacity="0.92" />
  ${buildings.join('')}
  <polygon points="${ridgePoints(Math.round(height * 0.72), 28, 7)}" fill="${p.ground}" opacity="0.95" />
  <rect x="0" y="${Math.round(height * 0.74)}" width="${width}" height="${Math.round(height * 0.26)}" fill="${p.ground}" />
  <line x1="0" y1="${Math.round(height * 0.74)}" x2="${width}" y2="${Math.round(height * 0.74)}" stroke="${p.horizon}" stroke-width="2" opacity="0.35" />
  <rect width="${width}" height="${height}" fill="url(#vignette)" />
  <text x="${Math.round(width * 0.04)}" y="${height - 24}" font-family="Segoe UI, Arial, sans-serif" font-size="14" fill="${p.accent}" opacity="0.38">${subtitle}</text>
</svg>`;
}

export async function enhanceImageLocal(
  inputPath: string,
  outputPath: string,
  opts?: {
    targetWidth?: number;
    targetHeight?: number;
    ffmpegPath?: string;
    mode?: 'sharp_lanczos' | 'ffmpeg_cas';
  }
): Promise<string> {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const meta = await sharp(inputPath).metadata();
  const targetW = opts?.targetWidth ?? Math.max(meta.width ?? 1280, 1280);
  const targetH = opts?.targetHeight ?? Math.max(meta.height ?? 720, 720);

  if (opts?.mode === 'ffmpeg_cas') {
    const ffmpeg = getFfmpegBinary(opts.ffmpegPath);
    await new Promise<void>((resolve, reject) => {
      const child = execFile(
        ffmpeg,
        [
          '-y',
          '-i',
          inputPath,
          '-vf',
          `scale=${targetW}:${targetH}:flags=lanczos,hqdn3d=1.2:1.2:4:4,cas=0.4`,
          '-frames:v',
          '1',
          outputPath,
        ],
        { windowsHide: true, timeout: 45_000 },
        (err, _out, stderr) => {
          if (err) reject(new Error(`FFmpeg image enhancement failed: ${stderr || err.message}`));
          else resolve();
        }
      );
      localResourceManager.applyLowPriority(child.pid);
    });
    return outputPath;
  }

  await sharp(inputPath)
    .resize(targetW, targetH, { kernel: 'lanczos3', fit: 'cover' })
    .modulate({ saturation: 1.05 })
    .sharpen({ sigma: 0.9 })
    .png({ compressionLevel: 7 })
    .toFile(outputPath);

  return outputPath;
}

export class LocalImageProvider {
  public findSdBinary(storageDir: string): string | null {
    const candidates = [
      path.join(storageDir, 'bin', 'sd', 'sd.exe'),
      path.join(storageDir, 'bin', 'sd', 'sd-cli.exe'),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return null;
  }

  public findSdModel(storageDir: string): string | null {
    const sdDir = path.join(storageDir, 'models', 'sd');
    if (!fs.existsSync(sdDir)) return null;
    const match = fs.readdirSync(sdDir).find((f) => /\.(gguf|safetensors|ckpt)$/i.test(f));
    return match ? path.join(sdDir, match) : null;
  }

  public async renderProceduralScene(req: ImageGenRequest): Promise<ImageGenResponse> {
    const dims = targetDimensions(req.aspectRatio);
    const svg = buildProceduralSceneSvg(req.prompt, dims.width, dims.height);
    const imageBytes = await sharp(Buffer.from(svg, 'utf8')).png({ compressionLevel: 7 }).toBuffer();

    return {
      imageBytes,
      mimeType: 'image/png',
      model: 'procedural-cartoon-renderer',
      provider: 'sd_local',
    };
  }

  public async generateImage(
    modelId: string,
    req: ImageGenRequest,
    opts: LocalImageOptions
  ): Promise<ImageGenResponse> {
    if (modelId === 'procedural-cartoon-renderer') {
      return this.renderProceduralScene(req);
    }

    const sdBin = this.findSdBinary(opts.storageDir);
    const sdModel = this.findSdModel(opts.storageDir);
    if (!sdBin || !sdModel) {
      if (opts.localImageFallbackMode === 'procedural_svg') {
        return this.renderProceduralScene(req);
      }
      throw new Error(
        '404 Local Stable Diffusion runtime/model not installed. Download LCM Dreamshaper v7 or switch local image fallback to Procedural SVG.'
      );
    }

    const threadLimit = localResourceManager.getSafeThreadLimit(opts.numThread);
    const dims = targetDimensions(req.aspectRatio);
    const slot = await localResourceManager.acquireHeavySlot(`sd_local:${modelId}`, {
      sequential: opts.sequential ?? true,
      unloadPrevious: true,
    });

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autodoc-sd-'));
    const tmpRaw = path.join(workDir, 'raw.png');
    const tmpUpscaled = path.join(workDir, 'upscaled.png');
    try {
      await new Promise<void>((resolve, reject) => {
        const child = execFile(
          sdBin,
          [
            '-m',
            sdModel,
            '-p',
            req.prompt,
            '-n',
            'blurry, deformed, distorted face, text watermark, low resolution, artifacts',
            '-W',
            String(dims.sdWidth),
            '-H',
            String(dims.sdHeight),
            '--steps',
            '4',
            '--cfg-scale',
            '1.0',
            '--sampling-method',
            'lcm',
            '-t',
            String(threadLimit),
            '-o',
            tmpRaw,
          ],
          { windowsHide: true, timeout: 180_000 },
          (err, _out, stderr) => {
            if (err) {
              reject(new Error(`stable-diffusion.cpp failed: ${stderr || err.message}`));
              return;
            }
            resolve();
          }
        );
        localResourceManager.applyLowPriority(child.pid);
      });

      if (!fs.existsSync(tmpRaw)) {
        throw new Error('stable-diffusion.cpp exited without producing output image.');
      }

      const finalTargetW = req.imageSize === '2K' && req.aspectRatio === '16:9' ? 1920 : dims.width;
      const finalTargetH = req.imageSize === '2K' && req.aspectRatio === '16:9' ? 1080 : dims.height;

      await enhanceImageLocal(tmpRaw, tmpUpscaled, {
        targetWidth: finalTargetW,
        targetHeight: finalTargetH,
        ffmpegPath: opts.ffmpegPath,
        mode: 'sharp_lanczos',
      });

      return {
        imageBytes: fs.readFileSync(tmpUpscaled),
        mimeType: 'image/png',
        model: modelId,
        provider: 'sd_local',
      };
    } finally {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup failure.
      }
      await slot.release();
    }
  }
}
