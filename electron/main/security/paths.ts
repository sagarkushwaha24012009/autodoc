import path from 'node:path';
import fs from 'node:fs';
import { PROJECT_FOLDERS } from '@shared/pipeline';

export function safeSlug(input: string): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'documentary-project';
}

export function assertInsideDir(baseDir: string, targetPath: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  const baseWithSep = resolvedBase.endsWith(path.sep) ? resolvedBase : resolvedBase + path.sep;
  const normalizedBase = process.platform === 'win32' ? baseWithSep.toLowerCase() : baseWithSep;
  const normalizedTarget = process.platform === 'win32' ? resolvedTarget.toLowerCase() : resolvedTarget;
  const normalizedExactBase = process.platform === 'win32' ? resolvedBase.toLowerCase() : resolvedBase;

  if (normalizedTarget !== normalizedExactBase && !normalizedTarget.startsWith(normalizedBase)) {
    throw new Error(`Security violation: path escapes allowed root (${resolvedTarget})`);
  }
  return resolvedTarget;
}

export function ensureProjectFolders(projectRoot: string): void {
  fs.mkdirSync(projectRoot, { recursive: true });
  for (const folder of PROJECT_FOLDERS) {
    fs.mkdirSync(path.join(projectRoot, folder), { recursive: true });
  }
}

export function resolveUnpackedBinary(binaryPath: string | null | undefined): string {
  if (!binaryPath) return '';
  const unpacked = binaryPath.replace('app.asar', 'app.asar.unpacked');
  if (fs.existsSync(unpacked)) return unpacked;
  return binaryPath;
}

export function computeDirectoryBytes(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  const stack = [dirPath];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        try {
          total += fs.statSync(full).size;
        } catch {
          // ignore unreadable entry
        }
      }
    }
  }
  return total;
}
