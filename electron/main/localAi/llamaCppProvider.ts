import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import type { TextGenRequest, TextGenResponse } from '../ai/types';
import { localResourceManager } from './resourceManager';

export interface LlamaCppExecutionOptions {
  baseUrl?: string;
  storageDir: string;
  numThread?: number;
  sequential?: boolean;
  unloadAfterStage?: boolean;
  timeoutMs?: number;
}

function getFreeLocalPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 18080;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(endpointBase: string, timeoutMs = 20_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 1000);
      const res = await fetch(`${endpointBase}/health`, { signal: controller.signal });
      clearTimeout(t);
      if (res.ok) return true;
    } catch {
      // Server still loading GGUF weights.
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

export class LlamaCppProvider {
  public findServerBinary(storageDir: string): string | null {
    const candidates = [
      path.join(storageDir, 'bin', 'llamacpp', 'llama-server.exe'),
      path.join(storageDir, 'bin', 'llamacpp', 'build', 'bin', 'llama-server.exe'),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return null;
  }

  public findModelGgufPath(storageDir: string, modelId: string): string | null {
    const dir = path.join(storageDir, 'models', 'llamacpp');
    const direct = path.join(dir, modelId.endsWith('.gguf') ? modelId : `${modelId}.gguf`);
    if (fs.existsSync(direct)) return direct;
    if (fs.existsSync(dir)) {
      const match = fs.readdirSync(dir).find((f) => f.toLowerCase().endsWith('.gguf'));
      if (match) return path.join(dir, match);
    }
    return null;
  }

  private async probeExternalEndpoint(baseUrl: string): Promise<string | null> {
    const clean = baseUrl.replace(/\/v1\/?$/, '').replace(/\/+$/, '');
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 1200);
      const res = await fetch(`${clean}/health`, { signal: controller.signal });
      clearTimeout(t);
      if (res.ok) return clean;
    } catch {
      // No external llama-server running.
    }
    return null;
  }

  public async generateText(
    modelId: string,
    req: TextGenRequest,
    opts: LlamaCppExecutionOptions
  ): Promise<TextGenResponse> {
    const threadLimit = localResourceManager.getSafeThreadLimit(opts.numThread);
    const sequential = opts.sequential ?? true;
    const timeoutMs = opts.timeoutMs ?? 240_000;

    let managedProc: ChildProcess | null = null;
    const slot = await localResourceManager.acquireHeavySlot(`llamacpp:${modelId}`, {
      sequential,
      unloadPrevious: true,
      unloadHook: async () => {
        if (managedProc && !managedProc.killed) {
          try {
            managedProc.kill('SIGTERM');
          } catch {
            // Ignore already-exited server.
          }
        }
      },
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      let endpointRoot = opts.baseUrl ? await this.probeExternalEndpoint(opts.baseUrl) : null;

      if (!endpointRoot) {
        const bin = this.findServerBinary(opts.storageDir);
        const gguf = this.findModelGgufPath(opts.storageDir, modelId);
        if (!bin) {
          throw new Error(
            '404 llama-server.exe not installed. Install llama.cpp runtime in AI Models -> Local AI Manager.'
          );
        }
        if (!gguf) {
          throw new Error(
            `404 Local GGUF model "${modelId}" not found. Download it in AI Models -> Local AI Manager.`
          );
        }

        const port = await getFreeLocalPort();
        endpointRoot = `http://127.0.0.1:${port}`;
        managedProc = spawn(
          bin,
          [
            '--host',
            '127.0.0.1',
            '--port',
            String(port),
            '-m',
            gguf,
            '-t',
            String(threadLimit),
            '-c',
            '4096',
            '--log-disable',
          ],
          { windowsHide: true, stdio: 'ignore' }
        );
        localResourceManager.applyLowPriority(managedProc.pid);

        const healthy = await waitForHealth(endpointRoot, 25_000);
        if (!healthy) {
          throw new Error('llama-server.exe failed to become ready within 25s.');
        }
      }

      const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
      const sysParts: string[] = [];
      if (req.systemInstruction?.trim()) sysParts.push(req.systemInstruction.trim());
      if (req.jsonSchema) {
        sysParts.push('Return ONLY valid JSON without markdown wrapping.');
      }
      if (sysParts.length > 0) {
        messages.push({ role: 'system', content: sysParts.join('\n\n') });
      }
      messages.push({ role: 'user', content: req.prompt });

      const payload: Record<string, unknown> = {
        model: modelId,
        messages,
        temperature: 0.35,
      };
      if (req.jsonSchema) {
        payload.response_format = { type: 'json_object' };
      }

      const res = await fetch(`${endpointRoot}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`llama.cpp server error (${res.status}): ${body || res.statusText}`);
      }

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const rawText = data.choices?.[0]?.message?.content?.trim() ?? '';
      if (!rawText) {
        throw new Error('llama.cpp returned an empty response.');
      }

      return {
        text: rawText,
        model: modelId,
        provider: 'llamacpp',
        inputTokens: Number(data.usage?.prompt_tokens ?? 0),
        outputTokens: Number(data.usage?.completion_tokens ?? 0),
        sources: [],
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error(`llama.cpp timed out after ${Math.round(timeoutMs / 1000)}s.`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      if (managedProc && !managedProc.killed) {
        try {
          managedProc.kill('SIGTERM');
        } catch {
          // Ignore exit race.
        }
      }
      await slot.release();
    }
  }
}
