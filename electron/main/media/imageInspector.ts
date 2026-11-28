import fs from 'node:fs';
import sharp from 'sharp';

export interface ImageVerificationResult {
  exists: boolean;
  valid: boolean;
  width: number;
  height: number;
  format: string;
  sizeBytes: number;
  aspectMatch: boolean;
  isBlankOrCorrupt: boolean;
  perceptualHash: string;
  error?: string;
}

function expectedRatio(aspectRatio: '16:9' | '9:16' | '1:1' | '4:3'): number {
  switch (aspectRatio) {
    case '16:9':
      return 16 / 9;
    case '9:16':
      return 9 / 16;
    case '4:3':
      return 4 / 3;
    case '1:1':
    default:
      return 1;
  }
}

export async function inspectImageFile(
  filePath: string,
  targetAspect: '16:9' | '9:16' | '1:1' | '4:3' = '16:9'
): Promise<ImageVerificationResult> {
  if (!fs.existsSync(filePath)) {
    return {
      exists: false,
      valid: false,
      width: 0,
      height: 0,
      format: '',
      sizeBytes: 0,
      aspectMatch: false,
      isBlankOrCorrupt: true,
      perceptualHash: '',
      error: 'Image file missing on disk',
    };
  }

  const stat = fs.statSync(filePath);
  if (stat.size < 1024) {
    return {
      exists: true,
      valid: false,
      width: 0,
      height: 0,
      format: '',
      sizeBytes: stat.size,
      aspectMatch: false,
      isBlankOrCorrupt: true,
      perceptualHash: '',
      error: `Image file suspiciously small (${stat.size} bytes)`,
    };
  }

  try {
    const img = sharp(filePath);
    const meta = await img.metadata();
    const width = meta.width ?? 0;
    const height = meta.height ?? 0;
    const format = meta.format ?? '';

    if (width < 256 || height < 256) {
      return {
        exists: true,
        valid: false,
        width,
        height,
        format,
        sizeBytes: stat.size,
        aspectMatch: false,
        isBlankOrCorrupt: true,
        perceptualHash: '',
        error: `Image dimensions too small (${width}x${height})`,
      };
    }

    const stats = await img.stats();
    const avgStdDev =
      stats.channels.reduce((acc, ch) => acc + ch.stdev, 0) / Math.max(1, stats.channels.length);
    const isBlankOrCorrupt = avgStdDev < 4.5;

    const actualRatio = width / height;
    const desired = expectedRatio(targetAspect);
    const aspectMatch = Math.abs(actualRatio - desired) <= 0.2;

    // 9x8 grayscale dHash (64-bit) for fast duplicate detection
    const hashBuf = await sharp(filePath)
      .grayscale()
      .resize(9, 8, { fit: 'fill' })
      .raw()
      .toBuffer();

    let bits = '';
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const left = hashBuf[y * 9 + x];
        const right = hashBuf[y * 9 + x + 1];
        bits += left > right ? '1' : '0';
      }
    }
    const perceptualHash = BigInt(`0b${bits}`).toString(16).padStart(16, '0');

    return {
      exists: true,
      valid: !isBlankOrCorrupt,
      width,
      height,
      format,
      sizeBytes: stat.size,
      aspectMatch,
      isBlankOrCorrupt,
      perceptualHash,
      error: isBlankOrCorrupt ? 'Image appears solid/blank (insufficient visual variance)' : undefined,
    };
  } catch (err) {
    return {
      exists: true,
      valid: false,
      width: 0,
      height: 0,
      format: '',
      sizeBytes: stat.size,
      aspectMatch: false,
      isBlankOrCorrupt: true,
      perceptualHash: '',
      error: err instanceof Error ? err.message : 'Corrupt or unreadable image',
    };
  }
}

export function hashHammingDistance(hexA: string, hexB: string): number {
  if (!hexA || !hexB || hexA.length !== hexB.length) return 64;
  const xor = BigInt(`0x${hexA}`) ^ BigInt(`0x${hexB}`);
  let dist = 0;
  let v = xor;
  while (v > 0n) {
    dist += Number(v & 1n);
    v >>= 1n;
  }
  return dist;
}

export async function normalizeImageForVideo(
  inputPath: string,
  outputPath: string,
  targetWidth: number,
  targetHeight: number
): Promise<void> {
  await sharp(inputPath)
    .resize(targetWidth, targetHeight, { fit: 'cover', position: 'centre' })
    .png()
    .toFile(outputPath);
}
