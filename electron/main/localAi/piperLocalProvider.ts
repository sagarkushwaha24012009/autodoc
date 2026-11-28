import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { TtsGenRequest, TtsGenResponse } from '../ai/types';
import { enhanceVoiceoverAudio } from '../media/ffmpegRunner';
import { localResourceManager } from './resourceManager';

export interface PiperExecutionOptions {
  storageDir: string;
  ffmpegPath?: string;
  polishAudio?: boolean;
  timeoutMs?: number;
}

const VOICE_TO_ONNX: Record<string, string> = {
  'piper-lessac-medium': 'en_US-lessac-medium.onnx',
  'piper-amy-medium': 'en_US-amy-medium.onnx',
  'piper-ryan-medium': 'en_US-ryan-medium.onnx',
};

function sanitizeNarrationForPiper(text: string): string {
  return text
    .replace(/\[(?:pause|beat|emphasis|slow|fast)[^\]]*\]/gi, '...')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export class PiperLocalProvider {
  public findPiperBinary(storageDir: string): string | null {
    const candidates = [
      path.join(storageDir, 'bin', 'piper', 'piper.exe'),
      path.join(storageDir, 'bin', 'piper', 'piper', 'piper.exe'),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return null;
  }

  public findOnnxModel(storageDir: string, modelId: string, preferredVoice?: string): string | null {
    const dir = path.join(storageDir, 'models', 'piper');
    if (!fs.existsSync(dir)) return null;

    const femaleHints = ['kore', 'zephyr', 'aoede', 'leda', 'amy'];
    const voiceLower = (preferredVoice || '').toLowerCase();
    if (modelId === 'piper-lessac-medium' && femaleHints.some((v) => voiceLower.includes(v))) {
      const amyPath = path.join(dir, VOICE_TO_ONNX['piper-amy-medium']);
      if (fs.existsSync(amyPath)) return amyPath;
    }

    const mapped = VOICE_TO_ONNX[modelId];
    if (mapped) {
      const target = path.join(dir, mapped);
      if (fs.existsSync(target)) return target;
    }

    const fallbackOrder = [
      'en_US-lessac-medium.onnx',
      'en_US-amy-medium.onnx',
      'en_US-ryan-medium.onnx',
    ];
    for (const f of fallbackOrder) {
      const p = path.join(dir, f);
      if (fs.existsSync(p)) return p;
    }
    const anyOnnx = fs.readdirSync(dir).find((f) => f.endsWith('.onnx'));
    return anyOnnx ? path.join(dir, anyOnnx) : null;
  }

  private async detectPythonPiper(): Promise<string | null> {
    for (const py of ['python', 'py']) {
      const ok = await new Promise<boolean>((resolve) => {
        const args = py === 'py' ? ['-3', '-m', 'piper', '--help'] : ['-m', 'piper', '--help'];
        execFile(py, args, { windowsHide: true, timeout: 2000 }, (err) => resolve(!err));
      });
      if (ok) return py;
    }
    return null;
  }

  private runPiperProcess(
    bin: string,
    args: string[],
    inputText: string,
    timeoutMs: number
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = execFile(bin, args, { windowsHide: true, timeout: timeoutMs }, (err, _out, stderr) => {
        if (err) {
          reject(new Error(`Piper TTS failed: ${err.message} ${stderr || ''}`.trim()));
          return;
        }
        resolve();
      });
      localResourceManager.applyLowPriority(child.pid);
      if (child.stdin) {
        child.stdin.write(inputText + '\n');
        child.stdin.end();
      }
    });
  }

  public async generateSpeech(
    modelId: string,
    req: TtsGenRequest,
    opts: PiperExecutionOptions
  ): Promise<TtsGenResponse> {
    const cleanText = sanitizeNarrationForPiper(req.text);
    if (!cleanText) {
      throw new Error('Cannot synthesize empty narration text.');
    }

    const onnxPath = this.findOnnxModel(opts.storageDir, modelId, req.voiceName);
    if (!onnxPath) {
      throw new Error(
        `404 Local Piper voice model not installed (${modelId}). Download Piper Lessac Medium (63 MB) in AI Models -> Local AI Manager.`
      );
    }

    const piperBin = this.findPiperBinary(opts.storageDir);
    const pyPiper = piperBin ? null : await this.detectPythonPiper();
    if (!piperBin && !pyPiper) {
      throw new Error(
        '404 Piper TTS binary not installed. Install Piper TTS runtime in AI Models -> Local AI Manager.'
      );
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autodoc-piper-'));
    const rawWav = path.join(workDir, 'raw.wav');
    const polishedWav = path.join(workDir, 'polished.wav');
    const configPath = `${onnxPath}.json`;
    const timeoutMs = opts.timeoutMs ?? 90_000;

    try {
      if (piperBin) {
        const args = ['--model', onnxPath, '--output_file', rawWav];
        if (fs.existsSync(configPath)) args.push('--config', configPath);
        await this.runPiperProcess(piperBin, args, cleanText, timeoutMs);
      } else if (pyPiper) {
        const base = pyPiper === 'py' ? ['-3', '-m', 'piper'] : ['-m', 'piper'];
        const args = [...base, '--model', onnxPath, '--output_file', rawWav];
        if (fs.existsSync(configPath)) args.push('--config', configPath);
        await this.runPiperProcess(pyPiper, args, cleanText, timeoutMs);
      }

      if (!fs.existsSync(rawWav) || fs.statSync(rawWav).size < 256) {
        throw new Error('Piper TTS finished without generating a valid WAV file.');
      }

      let finalWav = rawWav;
      if (opts.polishAudio !== false) {
        try {
          await enhanceVoiceoverAudio(rawWav, polishedWav, { customFfmpeg: opts.ffmpegPath });
          if (fs.existsSync(polishedWav) && fs.statSync(polishedWav).size > 256) {
            finalWav = polishedWav;
          }
        } catch {
          // Keep raw WAV cleanly if FFmpeg filter pass is unavailable in minimal test env.
        }
      }

      const audioBytes = fs.readFileSync(finalWav);
      return {
        audioBytes,
        mimeType: 'audio/wav',
        model: modelId,
        provider: 'piper_local',
        voiceUsed: path.basename(onnxPath, '.onnx'),
      };
    } finally {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup failure.
      }
    }
  }
}
