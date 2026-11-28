import os from 'node:os';
import fs from 'node:fs';
import type { LocalSystemResources, PipelineTaskKey } from '@shared/types';

export interface HeavySlotHandle {
  release: () => Promise<void>;
}

/**
 * Coordinates sequential local AI execution, CPU thread caps, child priority
 * throttling, and RAM/disk telemetry for low-end 4-thread / 16 GB Windows PCs.
 */
export class LocalResourceManager {
  private mutexChain: Promise<void> = Promise.resolve();
  private activeHeavyModel: string | null = null;
  private activeUnloadHook: (() => Promise<void>) | null = null;
  private lastExecutionByTask: LocalSystemResources['lastExecutionByTask'] = {};

  /**
   * Computes a safe CPU thread cap leaving at least one logical thread for
   * Windows desktop + Electron responsiveness (max 3 threads on a 4-thread i5).
   */
  public getSafeThreadLimit(configuredLimit?: number): number {
    const logicalThreads = Math.max(1, os.cpus()?.length || 4);
    const recommendedMax = Math.max(1, Math.min(3, logicalThreads - 1));
    if (typeof configuredLimit === 'number' && Number.isFinite(configuredLimit) && configuredLimit >= 1) {
      return Math.max(1, Math.min(logicalThreads, Math.floor(configuredLimit)));
    }
    return recommendedMax;
  }

  public getMemoryStats(): {
    cpuModel: string;
    logicalThreads: number;
    physicalCoresEst: number;
    totalRamGb: number;
    freeRamGb: number;
  } {
    const cpus = os.cpus() ?? [];
    const logicalThreads = Math.max(1, cpus.length || 4);
    return {
      cpuModel: cpus[0]?.model?.trim() || 'x64 CPU',
      logicalThreads,
      physicalCoresEst: Math.max(1, Math.round(logicalThreads / 2)),
      totalRamGb: Number((os.totalmem() / 1024 ** 3).toFixed(2)),
      freeRamGb: Number((os.freemem() / 1024 ** 3).toFixed(2)),
    };
  }

  public getFreeDiskGb(targetDir: string): number {
    try {
      const checkDir = fs.existsSync(targetDir) ? targetDir : process.cwd();
      if (typeof fs.statfsSync === 'function') {
        const stat = fs.statfsSync(checkDir);
        const freeBytes = Number(stat.bavail) * Number(stat.bsize);
        return Number((freeBytes / 1024 ** 3).toFixed(2));
      }
    } catch {
      // Fall back gracefully if filesystem telemetry is unavailable.
    }
    return 0;
  }

  /**
   * Soft RAM sanity check before loading a multi-gigabyte local model. Only
   * aborts when free physical RAM is critically exhausted (< 0.35 GB) so
   * normal Windows standby cache does not block legitimate runs.
   */
  public assertCriticalMemoryAvailable(modelLabel: string, minExpectedGb = 0.35): void {
    const { freeRamGb } = this.getMemoryStats();
    const threshold = Math.min(0.35, minExpectedGb);
    if (freeRamGb < threshold) {
      throw new Error(
        `Insufficient free system RAM (${freeRamGb} GB free) to load ${modelLabel}. Close unused apps or switch to a smaller model / Cloud mode.`
      );
    }
  }

  /**
   * Lowers child-process scheduling priority so local inference (Ollama,
   * whisper.cpp, stable-diffusion.cpp) will not freeze Windows UI responsiveness.
   */
  public applyLowPriority(pid: number | undefined): void {
    if (!pid || pid <= 0) return;
    try {
      os.setPriority(pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      // Ignore permission/exit races on short-lived child processes.
    }
  }

  public recordTaskExecution(
    taskKey: PipelineTaskKey | undefined,
    entry: {
      providerId: string;
      modelId: string;
      runtime: 'local' | 'cloud';
      latencyMs: number;
    }
  ): void {
    if (!taskKey) return;
    this.lastExecutionByTask[taskKey] = {
      ...entry,
      timestamp: new Date().toISOString(),
    };
  }

  public getSystemResources(storageDir: string): LocalSystemResources {
    const mem = this.getMemoryStats();
    return {
      ...mem,
      storageDir,
      freeDiskGb: this.getFreeDiskGb(storageDir),
      activeHeavyModel: this.activeHeavyModel,
      lastExecutionByTask: { ...this.lastExecutionByTask },
    };
  }

  /**
   * Unloads any currently active heavy local model weights (when registered)
   * and acquires exclusive sequential execution access when sequential=true.
   */
  public async acquireHeavySlot(
    label: string,
    opts?: {
      sequential?: boolean;
      unloadPrevious?: boolean;
      unloadHook?: () => Promise<void>;
    }
  ): Promise<HeavySlotHandle> {
    const sequential = opts?.sequential ?? true;
    const unloadPrevious = opts?.unloadPrevious ?? true;

    const enterSlot = async (): Promise<HeavySlotHandle> => {
      if (unloadPrevious && this.activeUnloadHook && this.activeHeavyModel !== label) {
        try {
          await this.activeUnloadHook();
        } catch {
          // Best-effort weight eviction before switching local models.
        }
        this.activeUnloadHook = null;
      }

      this.assertCriticalMemoryAvailable(label);
      this.activeHeavyModel = label;
      this.activeUnloadHook = opts?.unloadHook ?? null;

      return {
        release: async () => {
          if (opts?.unloadHook && opts.unloadPrevious !== false) {
            try {
              await opts.unloadHook();
            } catch {
              // Ignore unload errors on shutdown/abort.
            }
          }
          if (this.activeHeavyModel === label) {
            this.activeHeavyModel = null;
          }
          if (this.activeUnloadHook === opts?.unloadHook) {
            this.activeUnloadHook = null;
          }
        },
      };
    };

    if (!sequential) {
      return enterSlot();
    }

    let releaseChain!: () => void;
    const waitTurn = this.mutexChain;
    this.mutexChain = new Promise<void>((resolve) => {
      releaseChain = resolve;
    });

    await waitTurn;
    try {
      const innerHandle = await enterSlot();
      return {
        release: async () => {
          try {
            await innerHandle.release();
          } finally {
            releaseChain();
          }
        },
      };
    } catch (err) {
      releaseChain();
      throw err;
    }
  }
}

export const localResourceManager = new LocalResourceManager();
