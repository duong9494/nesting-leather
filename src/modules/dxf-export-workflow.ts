import type { ApplicationRuntimeState } from '../store/application-runtime-state';

interface DxfExportWorkerMessage {
  type?: string;
  message?: unknown;
  result?: {
    blob?: Blob;
    filename?: string;
  } | null;
}

interface DxfExportWorkflowCallbacks {
  createWorker(): Worker;
  isDisabled(): boolean;
  updateStatus(message: string): void;
}

export class DxfExportWorkflow {
  constructor(
    private readonly state: ApplicationRuntimeState,
    private readonly callbacks: DxfExportWorkflowCallbacks
  ) {}

  exportNesting(onStart: () => void, onComplete: () => void): void {
    if (this.state.placedParts.length === 0 || this.callbacks.isDisabled()) return;
    onStart();
    this.callbacks.updateStatus('📤 Preparing DXF export...');

    let worker: Worker;
    try {
      worker = this.callbacks.createWorker();
    } catch (error) {
      onComplete();
      this.callbacks.updateStatus(
        `❌ Export failed: ${error instanceof Error ? error.message : String(error)}`
      );
      return;
    }

    let completed = false;
    const finish = (message?: string): void => {
      if (completed) return;
      completed = true;
      worker.terminate();
      onComplete();
      if (message) this.callbacks.updateStatus(`❌ Export failed: ${message}`);
    };

    worker.onmessage = ({ data }: MessageEvent<DxfExportWorkerMessage>) => {
      if (data?.type === 'complete' && data.result?.blob) {
        try {
          const link = document.createElement('a');
          const objectUrl = URL.createObjectURL(data.result.blob);
          link.href = objectUrl;
          link.download = data.result.filename || 'nesting.dxf';
          try {
            link.click();
          } finally {
            setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
          }
          finish();
          this.callbacks.updateStatus(`✅ Exported: ${link.download}`);
        } catch (error) {
          finish(error instanceof Error ? error.message : String(error));
        }
        return;
      }

      const message = typeof data?.message === 'string' && data.message
        ? data.message
        : 'Unknown error';
      finish(message);
    };

    worker.onerror = (event: ErrorEvent): void => {
      finish(event.message || 'DXF export worker failed.');
      event.preventDefault();
    };

    worker.onmessageerror = (): void => {
      finish('DXF export worker response could not be deserialized.');
    };

    try {
      worker.postMessage({
        placedParts: this.state.placedParts,
        sourceParts: this.state.pieces,
        config: this.state.config,
      });
    } catch (error) {
      finish(error instanceof Error ? error.message : String(error));
    }
  }
}
