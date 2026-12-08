import { buildPlacedPartsSnapshot } from '../utils/placed-part-utils';
import type { ApplicationRuntimeState, NestingRunMode } from '../store/application-runtime-state';
import type { NestingConfig } from '../store/config-defaults';

interface NestingCanvasView {
  render(): void;
}

interface NestingWorkerResult {
  parts?: Array<{ x?: number; y?: number; rotation?: number; [key: string]: unknown }>;
  sheetCount?: number;
  unplacedParts?: number;
  nestingTimeMs?: number;
}

interface NestingWorkerMessage {
  type?: string;
  message?: unknown;
  stack?: unknown;
  generation?: number;
  bestGen?: number;
  bestParts?: Array<{ x?: number; y?: number; rotation?: number; [key: string]: unknown }>;
  parts?: Array<{ x?: number; y?: number; rotation?: number; [key: string]: unknown }>;
  rotationAngles?: number[];
  mode?: NestingRunMode;
  algorithm?: string;
  singleSheetOnly?: boolean;
  estimateFallback?: { reason: string } | null;
  configProps?: NestingConfig | null;
  result?: NestingWorkerResult;
}

interface DxfExportWorkerMessage {
  type?: string;
  message?: unknown;
  result?: {
    blob?: Blob;
    filename?: string;
  } | null;
}

function formatRotationProgress(angles: number[] | undefined): string {
  if (!angles?.length) return '';
  if (angles.length === 1) return ` | Current angle: ${angles[0]}°`;

  const step = angles[1] - angles[0];
  const evenlySpaced = angles.every((angle, index) =>
    index === 0 || Math.abs(angle - angles[index - 1] - step) < 1e-6
  );
  if (!evenlySpaced) return ` | Current angles: ${angles.length} rotations`;

  return ` | Current angles: ${angles[0]}°–${angles[angles.length - 1]}° (${step}° step)`;
}

interface NestingWorkerManagerCallbacks {
  getLastRunMode(): NestingRunMode;
  getLastAlgorithm(): string | null;
  setLastAlgorithm(algorithm: string): void;
  setNestingComplete(complete: boolean): void;
  setNestingResultAvailable(available: boolean): void;
  setNestingWorkerRunning(running: boolean): void;
  renderScene(): void;
  updateStatus(message: string): void;
  refreshScene(): void;
  cancelGenerationPreview(): void;
  clearNestingResult(): void;
  startNestingWorkflow(): void;
  applyWorkerSheetConfig?(config: NestingConfig): void;
  nestingCanvas: NestingCanvasView;
  isExportDisabled(): boolean;
  createDxfExportWorker(): Worker;
}

export class NestingWorkerManager {
  constructor(
    private readonly state: ApplicationRuntimeState,
    private readonly callbacks: NestingWorkerManagerCallbacks
  ) {}

  setupNestingWorkerListener(worker: Worker, activeEntitiesCount: number): void {
    worker.onmessage = ({ data }: MessageEvent<NestingWorkerMessage>) => {
      if (this.state.worker !== worker) return;

      if (data?.type === 'status_update') {
        if (typeof data.message === 'string' && data.message.trim()) {
          this.callbacks.updateStatus(data.message);
        }
        return;
      }

      if (data?.type === 'generation') {
        if (this.state.discardWorkerResult) return;
        const bestParts = data.bestParts?.length ? data.bestParts : data.parts || [];
        this.state.placedParts = buildPlacedPartsSnapshot(bestParts);
        this.callbacks.setNestingResultAvailable(this.state.placedParts.length > 0);
        this.callbacks.renderScene();
        const progressLabel = this.callbacks.getLastRunMode() === 'estimate'
          ? 'Quick preview — Leather free rotation'
          : 'Leather free-rotation nesting';
        const rotationProgress = formatRotationProgress(data.rotationAngles);
        this.callbacks.updateStatus(
          `${progressLabel} — Gen: ${data.generation} | Best at: ${data.bestGen || 1}${rotationProgress}\nPlaced: ${this.state.placedParts.length}/${activeEntitiesCount} parts`
        );
        return;
      }

      if (data?.type === 'error') {
        console.error('Nesting worker reported an error:', data.message, data.stack);
        const errorMessage = typeof data.message === 'string' && data.message.trim()
          ? data.message
          : 'Unknown nesting worker error. See the browser console for details.';
        this.handleWorkerFailure(worker, `❌ Nesting failed: ${errorMessage}`);
        return;
      }

      if (data?.type === 'cancelled') {
        this.handleWorkerCancellation(worker);
        return;
      }

      if (data?.type !== 'complete') return;
      if (this.state.discardWorkerResult) {
        this.handleWorkerCancellation(worker);
        return;
      }
      this.callbacks.cancelGenerationPreview();
      this.finishWorker(worker);

      const result = data.result || {};
      const runMode = data.mode === 'estimate' ? 'estimate' : 'optimize';
      if (typeof data.algorithm === 'string') {
        this.callbacks.setLastAlgorithm(data.algorithm);
      }
      if (runMode === 'estimate') {
      }
      if (data.configProps) {
        const previousRunConfig = this.state.activeRunConfig || this.state.config;
        this.state.activeRunConfig = {
          ...data.configProps,
          GA: { ...previousRunConfig.GA },
        };
        this.callbacks.applyWorkerSheetConfig?.(data.configProps);
      }
      const completionFallbackStatus = data.estimateFallback
        ? `\n🧩 ${data.estimateFallback.reason}`
        : '';
      this.callbacks.setNestingComplete(true);
      this.state.placedParts = buildPlacedPartsSnapshot(result.parts || []);
      this.callbacks.setNestingResultAvailable(this.state.placedParts.length > 0);
      const sheetCount = Math.max(1, Number(result.sheetCount) || 1);
      const unplacedParts = Math.max(0, Number(result.unplacedParts) || 0);
      const singleSheetStatus = data.singleSheetOnly && unplacedParts > 0
        ? '\n📏 Increase Sheet Dimensions to fit more parts on this sheet.'
        : '';

      this.callbacks.refreshScene();

      const nestingTimeMs = Number(result.nestingTimeMs);
      const completionLabel = runMode === 'estimate'
        ? 'QUICK PREVIEW COMPLETE'
        : this.state.placedParts.length === activeEntitiesCount
          ? 'NESTING COMPLETE'
          : 'NESTING PARTIAL';
      const runtimeStatus = Number.isFinite(nestingTimeMs)
        ? `\nRuntime: ${(nestingTimeMs / 1000).toFixed(2)} s.`
        : '';
      this.callbacks.updateStatus(this.state.placedParts.length > 0
        ? `${completionLabel}\nPlaced: ${this.state.placedParts.length}/${activeEntitiesCount} parts\nSheets used: ${sheetCount}${unplacedParts > 0 ? ` · ${unplacedParts} unplaced` : ''}${runtimeStatus}${singleSheetStatus}${completionFallbackStatus}`
        : `Nesting finished with no parts placed.${runtimeStatus}${completionFallbackStatus}`);
      this.state.activeRunConfig = null;
    };

    worker.onerror = (event) => {
      if (this.state.worker !== worker) return;
      const location = event.filename
        ? `${event.filename}${event.lineno ? `:${event.lineno}:${event.colno || 0}` : ''}`
        : '';
      const details = event.message || event.error?.message || location;
      console.error('Nesting worker runtime error:', event.error || event, location);
      this.handleWorkerFailure(
        worker,
        `❌ Nesting worker error: ${details || 'Unknown worker runtime error. See the browser console for details.'}`
      );
    };

    worker.onmessageerror = (event) => {
      if (this.state.worker !== worker) return;
      console.error('Nesting worker message could not be deserialized:', event);
      this.handleWorkerFailure(worker, '❌ Nesting worker message could not be deserialized.');
    };
  }

  finishWorker(worker: Worker): void {
    worker.terminate();
    if (this.state.worker !== worker) return;
    this.callbacks.cancelGenerationPreview();
    this.state.worker = null;
    this.callbacks.setNestingWorkerRunning(false);
    this.state.discardWorkerResult = false;
  }

  handleWorkerFailure(worker: Worker, message: string): void {
    const discard = this.state.discardWorkerResult;
    const shouldRestart = this.state.restartAfterWorker;
    this.finishWorker(worker);
    this.state.activeRunConfig = null;
    
    if (discard) {
      this.callbacks.clearNestingResult();
      if (shouldRestart) {
        this.callbacks.startNestingWorkflow();
      } else {
        this.callbacks.updateStatus('🛑 Nesting stopped.');
      }
      return;
    }
    this.callbacks.nestingCanvas.render();
    this.callbacks.updateStatus(message);
  }

  handleWorkerCancellation(worker: Worker): void {
    const shouldRestart = this.state.restartAfterWorker;
    this.finishWorker(worker);
    this.state.activeRunConfig = null;
    this.callbacks.clearNestingResult();
    if (shouldRestart) {
      this.callbacks.startNestingWorkflow();
    } else {
      this.callbacks.updateStatus('🛑 Nesting stopped.');
    }
  }

  exportNesting(onStart: () => void, onComplete: () => void): void {
    if (this.state.placedParts.length === 0 || this.callbacks.isExportDisabled()) return;
    onStart();
    this.callbacks.updateStatus('📤 Preparing DXF export...');

    let worker: Worker;
    try {
      worker = this.callbacks.createDxfExportWorker();
    } catch (error) {
      onComplete();
      this.callbacks.updateStatus(
        `❌ Export failed: ${error instanceof Error ? error.message : String(error)}`
      );
      return;
    }

    worker.onmessage = ({ data }: MessageEvent<DxfExportWorkerMessage>) => {
      worker.terminate();
      onComplete();
      if (data?.type === 'complete' && data.result?.blob) {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(data.result.blob);
        link.download = data.result.filename || 'nesting.dxf';
        link.click();
        this.callbacks.updateStatus(`✅ Exported: ${link.download}`);
      } else {
        const message = typeof data.message === 'string' && data.message
          ? data.message
          : 'Unknown error';
        this.callbacks.updateStatus(`❌ Export failed: ${message}`);
      }
    };

    worker.postMessage({ placedParts: this.state.placedParts, sourceParts: this.state.pieces, config: this.state.config });
  }
}
