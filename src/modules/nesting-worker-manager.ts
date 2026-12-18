import { buildPlacedPartsSnapshot } from '../utils/placed-part-utils';
import type { ApplicationRuntimeState } from '../store/application-runtime-state';
import type { NestingConfig } from '../store/config-defaults';
import type {
  NestingCompletionSummary,
  NestingEngineStartSummary,
  NestingProgressSummary,
} from '../store/application-status.types';
import type { NestingWorkerMessage } from '../workers/nesting-contracts';

interface NestingCanvasView {
  render(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(isFiniteNumber);
}

function isNestingWorkerMessage(value: unknown): value is NestingWorkerMessage {
  if (!isRecord(value)) return false;

  switch (value['type']) {
    case 'nesting_started': {
      const engine = value['engine'];
      const rotationAngleCount = value['rotationAngleCount'];
      const edgeClearanceMM = value['edgeClearanceMM'];
      const sheetWidthMM = value['sheetWidthMM'];
      const sheetHeightMM = value['sheetHeightMM'];
      return (
        (engine === 'leather' || engine === 'rectangular') &&
        isFiniteNumber(rotationAngleCount) &&
        rotationAngleCount > 0 &&
        isFiniteNumber(edgeClearanceMM) &&
        edgeClearanceMM >= 0 &&
        isFiniteNumber(sheetWidthMM) &&
        sheetWidthMM > 0 &&
        isFiniteNumber(sheetHeightMM) &&
        sheetHeightMM > 0
      );
    }
    case 'status_update':
      return typeof value['message'] === 'string';
    case 'generation': {
      const generation = value['generation'];
      const parts = value['parts'];
      const bestParts = value['bestParts'];
      const bestGen = value['bestGen'];
      const rotationAngles = value['rotationAngles'];
      return (
        isFiniteNumber(generation) &&
        Array.isArray(parts) &&
        (bestParts === undefined || Array.isArray(bestParts)) &&
        (bestGen === undefined || isFiniteNumber(bestGen)) &&
        (rotationAngles === undefined || isNumberArray(rotationAngles))
      );
    }
    case 'error': {
      const message = value['message'];
      const stack = value['stack'];
      return (
        typeof message === 'string' &&
        (stack === undefined || typeof stack === 'string')
      );
    }
    case 'cancelled':
      return true;
    case 'complete': {
      const algorithm = value['algorithm'];
      const singleSheetOnly = value['singleSheetOnly'];
      const configProps = value['configProps'];
      const result = value['result'];
      if (!isRecord(result)) return false;
      const parts = result['parts'];
      const sheetCount = result['sheetCount'];
      const unplacedParts = result['unplacedParts'];
      const nestingTimeMs = result['nestingTimeMs'];
      return (
        typeof algorithm === 'string' &&
        typeof singleSheetOnly === 'boolean' &&
        (configProps === null || isRecord(configProps)) &&
        Array.isArray(parts) &&
        isFiniteNumber(sheetCount) &&
        isFiniteNumber(unplacedParts) &&
        isFiniteNumber(nestingTimeMs)
      );
    }
    default:
      return false;
  }
}

interface NestingWorkerManagerCallbacks {
  setLastAlgorithm(algorithm: string): void;
  setNestingComplete(complete: boolean): void;
  setNestingResultAvailable(available: boolean): void;
  setNestingWorkerRunning(running: boolean): void;
  setNestingEngineStarted(summary: NestingEngineStartSummary): void;
  setNestingProgress(summary: NestingProgressSummary): void;
  setNestingStopped(): void;
  setNestingCompletion(summary: NestingCompletionSummary): void;
  renderScene(): void;
  updateStatus(message: string): void;
  refreshScene(): void;
  clearNestingResult(): void;
  startNestingWorkflow(): void;
  applyWorkerSheetConfig?(config: NestingConfig): void;
  nestingCanvas: NestingCanvasView;
}

export class NestingWorkerManager {
  constructor(
    private readonly state: ApplicationRuntimeState,
    private readonly callbacks: NestingWorkerManagerCallbacks
  ) {}

  setupNestingWorkerListener(worker: Worker, activeEntitiesCount: number): void {
    worker.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (this.state.worker !== worker) return;
      if (!isNestingWorkerMessage(data)) {
        console.error('Nesting worker sent an invalid message:', data);
        this.handleWorkerFailure(worker, '❌ Nesting worker sent an invalid message.');
        return;
      }

      if (data.type === 'nesting_started') {
        this.callbacks.setNestingEngineStarted({
          engine: data.engine,
          rotationAngleCount: data.rotationAngleCount,
          edgeClearanceMM: data.edgeClearanceMM,
          sheetWidthMM: data.sheetWidthMM,
          sheetHeightMM: data.sheetHeightMM,
        });
        return;
      }

      if (data.type === 'status_update') {
        if (typeof data.message === 'string' && data.message.trim()) {
          this.callbacks.updateStatus(data.message);
        }
        return;
      }

      if (data.type === 'generation') {
        if (this.state.discardWorkerResult) return;
        const bestParts = data.bestParts?.length ? data.bestParts : data.parts;
        this.state.placedParts = buildPlacedPartsSnapshot(bestParts);
        this.callbacks.setNestingResultAvailable(this.state.placedParts.length > 0);
        this.callbacks.renderScene();
        this.callbacks.setNestingProgress({
          generation: data.generation,
          bestGeneration: data.bestGen || 1,
          rotationAngles: data.rotationAngles ?? [],
          placedParts: this.state.placedParts.length,
          totalParts: activeEntitiesCount,
        });
        return;
      }

      if (data.type === 'error') {
        console.error('Nesting worker reported an error:', data.message, data.stack);
        const errorMessage = data.message.trim()
          ? data.message
          : 'Unknown nesting worker error. See the browser console for details.';
        this.handleWorkerFailure(worker, `❌ Nesting failed: ${errorMessage}`);
        return;
      }

      if (data.type === 'cancelled') {
        this.handleWorkerCancellation(worker);
        return;
      }

      if (this.state.discardWorkerResult) {
        this.handleWorkerCancellation(worker);
        return;
      }
      this.finishWorker(worker);

      const result = data.result;
      this.callbacks.setLastAlgorithm(data.algorithm);
      if (data.configProps) {
        const previousRunConfig = this.state.activeRunConfig || this.state.config;
        this.state.activeRunConfig = {
          ...data.configProps,
          GA: { ...previousRunConfig.GA },
        };
        this.callbacks.applyWorkerSheetConfig?.(data.configProps);
      }
      this.callbacks.setNestingComplete(true);
      this.state.placedParts = buildPlacedPartsSnapshot(result.parts);
      this.callbacks.setNestingResultAvailable(this.state.placedParts.length > 0);
      const sheetCount = Math.max(1, Number(result.sheetCount) || 1);
      const unplacedParts = Math.max(0, Number(result.unplacedParts) || 0);

      this.callbacks.refreshScene();

      const nestingTimeMs = Number(result.nestingTimeMs);
      this.callbacks.setNestingCompletion({
        placedParts: this.state.placedParts.length,
        totalParts: activeEntitiesCount,
        sheetsUsed: sheetCount,
        unplacedParts,
        runtimeSeconds: Number.isFinite(nestingTimeMs) ? nestingTimeMs / 1000 : null,
        singleSheetOnly: data.singleSheetOnly,
      });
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
        this.callbacks.setNestingStopped();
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
      this.callbacks.setNestingStopped();
    }
  }

}
