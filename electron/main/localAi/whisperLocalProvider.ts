import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { TranscribeRequest, TranscribeResponse } from '../ai/types';
import { getFfmpegBinary } from '../media/ffmpegRunner';
import { localResourceManager } from './resourceManager';

export interface WhisperExecutionOptions {
  storageDir: string;
  ffmpegPath?: string;
  numThread?: number;
  sequential?: boolean;
  timeoutMs?: number;
}

const MODEL_FILENAMES: Record<string, string> = {
  'whisper-base.en': 'ggml-base.en.bin',
  'whisper-small.en-q5_1': 'ggml-small.en-q5_1.bin',
  'whisper-tiny.en': 'ggml-tiny.en.bin',
};

const FASTER_WHISPER_MAP: Record<string, string> = {
  'whisper-base.en': 'base.en',
  'whisper-small.en-q5_1': 'small.en',
  'whisper-tiny.en': 'tiny.en',
};

function runChild(
  bin: string,
  args: string[],
  timeoutMs: number
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      bin,
      args,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`${err.message}\n${stderr || ''}`.trim()));
          return;
        }
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      }
    );
    localResourceManager.applyLowPriority(child.pid);
  });
}

function cleanWhisperTokenText(raw: string): string {
  return raw
    .replace(/\[_[^\]]+_\]/g, '')
    .replace(/<\|[^|>]+\|>/g, '')
    .replace(/\s+/g, ' ');
}

function secondsFromOffsets(offMs?: number, fallbackSec = 0): number {
  if (typeof offMs === 'number' && Number.isFinite(offMs)) {
    return Number((offMs / 1000).toFixed(3));
  }
  return fallbackSec;
}

export class WhisperLocalProvider {
  public findWhisperBinary(storageDir: string): string | null {
    const candidates = [
      path.join(storageDir, 'bin', 'whisper', 'whisper-cli.exe'),
      path.join(storageDir, 'bin', 'whisper', 'Release', 'whisper-cli.exe'),
      path.join(storageDir, 'bin', 'whisper', 'main.exe'),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return null;
  }

  public findModelFile(storageDir: string, modelId: string): string | null {
    const whisperDir = path.join(storageDir, 'models', 'whisper');
    const expected = MODEL_FILENAMES[modelId];
    if (expected) {
      const p = path.join(whisperDir, expected);
      if (fs.existsSync(p)) return p;
    }
    if (fs.existsSync(whisperDir)) {
      const fallbackOrder = ['ggml-base.en.bin', 'ggml-small.en-q5_1.bin', 'ggml-tiny.en.bin'];
      for (const name of fallbackOrder) {
        const p = path.join(whisperDir, name);
        if (fs.existsSync(p)) return p;
      }
      const anyBin = fs.readdirSync(whisperDir).find((f) => f.endsWith('.bin'));
      if (anyBin) return path.join(whisperDir, anyBin);
    }
    return null;
  }

  private async detectPythonWithFasterWhisper(): Promise<string | null> {
    for (const py of ['python', 'py']) {
      try {
        const args = py === 'py' ? ['-3', '-c', "import faster_whisper; print('ok')"] : ['-c', "import faster_whisper; print('ok')"];
        const res = await runChild(py, args, 2500);
        if (res.stdout.includes('ok')) return py;
      } catch {
        // Ignore missing Python runtime/module.
      }
    }
    return null;
  }

  private async ensure16kWav(inputAudio: string, tempWav: string, ffmpegPath?: string): Promise<string> {
    const ffmpeg = getFfmpegBinary(ffmpegPath);
    await runChild(
      ffmpeg,
      ['-y', '-i', inputAudio, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', tempWav],
      120_000
    );
    return tempWav;
  }

  public parseWhisperCliJson(
    jsonData: {
      transcription?: Array<{
        offsets?: { from?: number; to?: number };
        text?: string;
        tokens?: Array<{
          text?: string;
          offsets?: { from?: number; to?: number };
        }>;
      }>;
    },
    modelId = 'whisper-base.en'
  ): TranscribeResponse {
    const words: TranscribeResponse['words'] = [];
    const sentences: TranscribeResponse['sentences'] = [];
    const fullParts: string[] = [];

    for (const seg of jsonData.transcription ?? []) {
      const segText = cleanWhisperTokenText(seg.text ?? '').trim();
      if (!segText) continue;
      const segStart = secondsFromOffsets(seg.offsets?.from, 0);
      const segEnd = Math.max(segStart + 0.1, secondsFromOffsets(seg.offsets?.to, segStart + 1));

      sentences.push({ text: segText, startSec: segStart, endSec: segEnd });
      fullParts.push(segText);

      const tokens = seg.tokens ?? [];
      if (tokens.length > 0) {
        for (const tok of tokens) {
          const piece = cleanWhisperTokenText(tok.text ?? '').trim();
          if (!piece || /^[,.;:!?\-"'()]+$/.test(piece)) continue;
          const wStart = secondsFromOffsets(tok.offsets?.from, segStart);
          const wEnd = Math.max(wStart + 0.05, secondsFromOffsets(tok.offsets?.to, wStart + 0.2));
          if (words.length > 0 && tok.text && !tok.text.startsWith(' ')) {
            const prev = words[words.length - 1];
            prev.word = `${prev.word}${piece}`;
            prev.endSec = Math.max(prev.endSec, wEnd);
          } else {
            words.push({ word: piece, startSec: wStart, endSec: wEnd });
          }
        }
      } else {
        const splitWords = segText.split(/\s+/).filter(Boolean);
        const step = Math.max(0.15, (segEnd - segStart) / Math.max(1, splitWords.length));
        splitWords.forEach((w, idx) => {
          const s = Number((segStart + idx * step).toFixed(3));
          const e = Number(Math.min(segEnd, s + step).toFixed(3));
          words.push({ word: w, startSec: s, endSec: e });
        });
      }
    }

    return {
      fullText: fullParts.join(' ').trim(),
      words,
      sentences,
      model: modelId,
      provider: 'whisper_local',
    };
  }

  public async transcribeAudio(
    modelId: string,
    req: TranscribeRequest,
    opts: WhisperExecutionOptions
  ): Promise<TranscribeResponse> {
    if (!fs.existsSync(req.audioFilePath)) {
      throw new Error(`Audio file not found for transcription: ${req.audioFilePath}`);
    }

    const threadLimit = localResourceManager.getSafeThreadLimit(opts.numThread);
    const timeoutMs = opts.timeoutMs ?? 240_000;
    const slot = await localResourceManager.acquireHeavySlot(`whisper:${modelId}`, {
      sequential: opts.sequential ?? true,
      unloadPrevious: true,
    });

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autodoc-whisper-'));
    try {
      const whisperBin = this.findWhisperBinary(opts.storageDir);
      const modelPath = this.findModelFile(opts.storageDir, modelId);

      if (whisperBin && modelPath) {
        const wav16k = path.join(workDir, 'input_16k.wav');
        const outPrefix = path.join(workDir, 'transcript');
        await this.ensure16kWav(req.audioFilePath, wav16k, opts.ffmpegPath);

        await runChild(
          whisperBin,
          ['-m', modelPath, '-f', wav16k, '-t', String(threadLimit), '-ojf', '-of', outPrefix],
          timeoutMs
        );

        const jsonPath = `${outPrefix}.json`;
        if (!fs.existsSync(jsonPath)) {
          throw new Error('whisper-cli completed without producing JSON output.');
        }
        const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
        const result = this.parseWhisperCliJson(parsed, modelId);
        if (!result.fullText) {
          throw new Error('Local Whisper returned empty transcription text.');
        }
        return result;
      }

      const pyBin = await this.detectPythonWithFasterWhisper();
      if (pyBin) {
        const fwModel = FASTER_WHISPER_MAP[modelId] ?? 'base.en';
        const pyScript = [
          'import json, sys',
          'from faster_whisper import WhisperModel',
          'model = WhisperModel(sys.argv[1], device="cpu", compute_type="int8", cpu_threads=int(sys.argv[3]))',
          'segments, _ = model.transcribe(sys.argv[2], word_timestamps=True)',
          'words, sentences, texts = [], [], []',
          'for seg in segments:',
          '  st = seg.text.strip()',
          '  if not st: continue',
          '  texts.append(st)',
          '  sentences.append({"text": st, "startSec": round(seg.start, 3), "endSec": round(seg.end, 3)})',
          '  if seg.words:',
          '    for w in seg.words:',
          '      wt = w.word.strip()',
          '      if wt: words.append({"word": wt, "startSec": round(w.start, 3), "endSec": round(w.end, 3)})',
          'print(json.dumps({"fullText": " ".join(texts), "words": words, "sentences": sentences}))',
        ].join('\n');

        const baseArgs = pyBin === 'py' ? ['-3', '-c', pyScript] : ['-c', pyScript];
        const res = await runChild(
          pyBin,
          [...baseArgs, fwModel, req.audioFilePath, String(threadLimit)],
          timeoutMs
        );
        const parsed = JSON.parse(res.stdout.trim()) as Omit<TranscribeResponse, 'model' | 'provider'>;
        if (!parsed.fullText) {
          throw new Error('faster-whisper returned empty transcription.');
        }
        return {
          ...parsed,
          model: modelId,
          provider: 'whisper_local',
        };
      }

      throw new Error(
        '404 Local Whisper runtime/model not installed. Install whisper.cpp + ggml-base.en in AI Models -> Local AI Manager.'
      );
    } finally {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup failure on locked handle.
      }
      await slot.release();
    }
  }
}
