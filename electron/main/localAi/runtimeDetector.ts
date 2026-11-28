import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { AppSettings, LocalRuntimeStatus } from '@shared/types';
import { getFfmpegBinary } from '../media/ffmpegRunner';

function getElectronUserDataDir(): string {
  try {
    // Dynamic require avoids crashing pure Node/Vitest unit runs where Electron app is absent.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as { app?: { getPath?: (name: string) => string } };
    const userData = electron?.app?.getPath?.('userData');
    if (userData) return userData;
  } catch {
    // Running outside Electron main (e.g. Vitest or CLI script).
  }
  const appData = process.env.APPDATA || process.env.LOCALAPPDATA || process.cwd();
  return path.join(appData, 'autodoc-studio');
}

export function getLocalAiStorageDir(settings?: AppSettings): string {
  const configured = settings?.localAi?.storageDir?.trim();
  const base = configured || path.join(getElectronUserDataDir(), 'local-ai');
  return path.resolve(base);
}

function execFileQuick(
  binary: string,
  args: string[],
  timeoutMs = 2000
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    try {
      execFile(binary, args, { windowsHide: true, timeout: timeoutMs }, (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: String(stdout ?? '').trim(),
          stderr: String(stderr ?? '').trim(),
        });
      });
    } catch {
      resolve({ ok: false, stdout: '', stderr: '' });
    }
  });
}

async function findExecutable(candidates: string[], commandName: string): Promise<string | null> {
  for (const p of candidates) {
    if (p && fs.existsSync(p)) {
      return p;
    }
  }
  const whereRes = await execFileQuick(process.platform === 'win32' ? 'where.exe' : 'which', [commandName], 1500);
  if (whereRes.ok && whereRes.stdout) {
    const first = whereRes.stdout.split(/\r?\n/)[0]?.trim();
    if (first && fs.existsSync(first)) return first;
  }
  return null;
}

async function probeHttpJson(url: string, timeoutMs = 1500): Promise<{ ok: boolean; data?: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'GET', signal: controller.signal });
    if (!res.ok) return { ok: false };
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      return { ok: true, data: await res.json() };
    }
    return { ok: true };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

async function probePythonModule(moduleName: string): Promise<string | null> {
  const pyCandidates = process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python'];
  for (const py of pyCandidates) {
    const args = py === 'py' ? ['-3', '-c', `import ${moduleName}; print('ok')`] : ['-c', `import ${moduleName}; print('ok')`];
    const res = await execFileQuick(py, args, 2200);
    if (res.ok && res.stdout.includes('ok')) {
      return `${py}:${moduleName}`;
    }
  }
  return null;
}

export async function listOllamaInstalledTags(baseUrl: string): Promise<string[]> {
  const cleanUrl = (baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const probe = await probeHttpJson(`${cleanUrl}/api/tags`, 1800);
  if (!probe.ok || !probe.data || typeof probe.data !== 'object') return [];
  const models = (probe.data as { models?: Array<{ name?: string; model?: string }> }).models ?? [];
  return models
    .map((m) => m.name || m.model || '')
    .filter((n): n is string => Boolean(n));
}

export async function detectAllLocalRuntimes(settings?: AppSettings): Promise<LocalRuntimeStatus[]> {
  const storageDir = getLocalAiStorageDir(settings);
  const binDir = path.join(storageDir, 'bin');
  const ollamaUrl = (settings?.localAi?.ollamaBaseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const llamaUrl = (settings?.localAi?.llamaServerBaseUrl || 'http://127.0.0.1:8080').replace(/\/+$/, '');

  const localAppData = process.env.LOCALAPPDATA || '';
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';

  const [
    ollamaBin,
    ollamaHttp,
    llamaBin,
    llamaHttp,
    whisperBin,
    fasterWhisperPy,
    piperBin,
    piperPy,
    sdBin,
  ] = await Promise.all([
    findExecutable(
      [
        path.join(binDir, 'ollama', 'ollama.exe'),
        path.join(localAppData, 'Programs', 'Ollama', 'ollama.exe'),
        path.join(programFiles, 'Ollama', 'ollama.exe'),
      ],
      'ollama'
    ),
    probeHttpJson(`${ollamaUrl}/api/version`, 1500),
    findExecutable(
      [
        path.join(binDir, 'llamacpp', 'llama-server.exe'),
        path.join(binDir, 'llamacpp', 'build', 'bin', 'llama-server.exe'),
      ],
      'llama-server'
    ),
    probeHttpJson(`${llamaUrl}/health`, 1200),
    findExecutable(
      [
        path.join(binDir, 'whisper', 'whisper-cli.exe'),
        path.join(binDir, 'whisper', 'Release', 'whisper-cli.exe'),
        path.join(binDir, 'whisper', 'main.exe'),
      ],
      'whisper-cli'
    ),
    probePythonModule('faster_whisper'),
    findExecutable(
      [
        path.join(binDir, 'piper', 'piper.exe'),
        path.join(binDir, 'piper', 'piper', 'piper.exe'),
      ],
      'piper'
    ),
    probePythonModule('piper'),
    findExecutable(
      [
        path.join(binDir, 'sd', 'sd.exe'),
        path.join(binDir, 'sd', 'sd-cli.exe'),
      ],
      'sd'
    ),
  ]);

  let ollamaVersion: string | null = null;
  if (ollamaHttp.ok && ollamaHttp.data && typeof ollamaHttp.data === 'object') {
    ollamaVersion = String((ollamaHttp.data as { version?: string }).version ?? 'running');
  } else if (ollamaBin) {
    const v = await execFileQuick(ollamaBin, ['--version'], 1500);
    ollamaVersion = v.stdout || v.stderr || 'installed';
  }

  let ffmpegPath: string | null = null;
  try {
    ffmpegPath = getFfmpegBinary(settings?.export?.ffmpegPath);
  } catch {
    ffmpegPath = null;
  }

  return [
    {
      id: 'ollama',
      name: 'Ollama (Local LLM Server)',
      installed: Boolean(ollamaBin || ollamaHttp.ok),
      running: Boolean(ollamaHttp.ok),
      binaryPath: ollamaBin,
      version: ollamaVersion,
      endpointUrl: ollamaUrl,
      canAutoInstallHelper: true,
      recommendedSizeMb: 420,
      notes: ollamaHttp.ok
        ? `Running on ${ollamaUrl} with auto-unload (keep_alive: "0") on stage completion.`
        : 'Recommended primary runtime for local script, research synthesis, captions, and JSON planning.',
      installUrl: 'https://ollama.com/download/windows',
    },
    {
      id: 'llamacpp',
      name: 'llama.cpp (Portable GGUF Server)',
      installed: Boolean(llamaBin || llamaHttp.ok),
      running: Boolean(llamaHttp.ok),
      binaryPath: llamaBin,
      version: llamaBin ? 'portable' : llamaHttp.ok ? 'external' : null,
      endpointUrl: llamaUrl,
      canAutoInstallHelper: true,
      recommendedSizeMb: 35,
      notes: 'Standalone AVX2 Windows server for running .gguf files without a background daemon.',
      installUrl: 'https://github.com/ggml-org/llama.cpp/releases',
    },
    {
      id: 'whisper',
      name: 'whisper.cpp / faster-whisper (Audio Transcription)',
      installed: Boolean(whisperBin || fasterWhisperPy),
      running: Boolean(whisperBin || fasterWhisperPy),
      binaryPath: whisperBin || fasterWhisperPy,
      version: whisperBin ? 'whisper-cli' : fasterWhisperPy ? 'python faster-whisper' : null,
      endpointUrl: null,
      canAutoInstallHelper: true,
      recommendedSizeMb: 18,
      notes: 'Runs 100% offline CPU speech-to-text with exact word & sentence JSON timestamps.',
      installUrl: 'https://github.com/ggml-org/whisper.cpp/releases',
    },
    {
      id: 'piper',
      name: 'Piper TTS (Offline Neural Narration)',
      installed: Boolean(piperBin || piperPy),
      running: Boolean(piperBin || piperPy),
      binaryPath: piperBin || piperPy,
      version: piperBin ? 'piper.exe' : piperPy ? 'python piper-tts' : null,
      endpointUrl: null,
      canAutoInstallHelper: true,
      recommendedSizeMb: 28,
      notes: 'Generates expressive offline WAV voiceovers 10x-25x faster than real-time on CPU.',
      installUrl: 'https://github.com/rhasspy/piper/releases',
    },
    {
      id: 'sd',
      name: 'stable-diffusion.cpp (CPU AVX2 Image Engine)',
      installed: Boolean(sdBin),
      running: Boolean(sdBin),
      binaryPath: sdBin,
      version: sdBin ? 'sd.cpp AVX2' : null,
      endpointUrl: null,
      canAutoInstallHelper: true,
      recommendedSizeMb: 22,
      notes: 'Optional offline 4-step LCM Dreamshaper diffusion on CPU; Instant SVG/Sharp renderer needs zero install.',
      installUrl: 'https://github.com/leejet/stable-diffusion.cpp/releases',
    },
    {
      id: 'ffmpeg',
      name: 'FFmpeg Audio/Image Processing (Built-in)',
      installed: Boolean(ffmpegPath),
      running: Boolean(ffmpegPath),
      binaryPath: ffmpegPath,
      version: ffmpegPath ? 'bundled' : null,
      endpointUrl: null,
      canAutoInstallHelper: false,
      recommendedSizeMb: 0,
      notes: 'Powers offline audio denoising/normalization (afftdn, loudnorm), sharpening, and Ken Burns animation.',
      installUrl: 'https://ffmpeg.org',
    },
  ];
}
