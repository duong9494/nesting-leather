import { inject, Injectable } from '@angular/core';
import type { NestingCanvas } from '../ui-nesting-3d/nesting-canvas';
import { ApplicationStatusService } from '../store/application-status.service';
import { ConfigStateService } from '../store/config-state.service';
import { ConfigFormCommandsBridgeService } from '../store/config-form-commands-bridge.service';
import { CanvasCommandsBridgeService } from '../store/canvas-commands-bridge.service';
import { CadUploadCommandsBridgeService } from '../store/cad-upload-commands-bridge.service';
import { NestingCommandsBridgeService } from '../store/nesting-commands-bridge.service';
import { NestingControlsStateService } from '../store/nesting-controls-state.service';
import { PartLibraryStateService } from '../store/part-library-state.service';
import { PartSelectionStateService } from '../store/part-selection-state.service';
import { NestingRunStateService } from '../store/nesting-run-state.service';
import { PartLibraryCommandsBridgeService } from '../store/part-library-commands-bridge.service';
import {
  createDxfExportWorker,
  createNestingWorker,
} from '../workers/factories.worker';
import type { ApplicationDisposer } from '../application';

@Injectable({ providedIn: 'root' })
export class ApplicationRuntimeService {
  private readonly configState = inject(ConfigStateService);
  private readonly configFormCommandsBridge = inject(ConfigFormCommandsBridgeService);
  private readonly canvasCommandsBridge = inject(CanvasCommandsBridgeService);
  private readonly statusState = inject(ApplicationStatusService);
  private readonly cadUploadCommandsBridge = inject(CadUploadCommandsBridgeService);
  private readonly nestingCommandsBridge = inject(NestingCommandsBridgeService);
  private readonly nestingControlsState = inject(NestingControlsStateService);
  private readonly partLibraryState = inject(PartLibraryStateService);
  private readonly partSelectionState = inject(PartSelectionStateService);
  private readonly nestingRunState = inject(NestingRunStateService);
  private readonly partLibraryCommandsBridge = inject(PartLibraryCommandsBridgeService);

  private startup: Promise<void> | null = null;
  private disposeApplication: ApplicationDisposer | null = null;
  private disposed = false;

  start(canvasReady: Promise<NestingCanvas>): void {
    if (this.disposed || this.startup) return;
    this.startup = this.initialize(canvasReady);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeApplication?.();
    this.disposeApplication = null;
  }

  private async initialize(canvasReady: Promise<NestingCanvas>): Promise<void> {
    try {
      const canvas = await canvasReady;
      if (this.disposed) return;

      const application = await import('../application.js');
      if (this.disposed) return;

      const disposeApplication = await application.startApplication({
        canvas,
        state: {
          config: this.configState,
          status: this.statusState,
          nestingControls: this.nestingControlsState,
          partLibrary: this.partLibraryState,
          partSelection: this.partSelectionState,
          nestingRun: this.nestingRunState,
        },
        commands: {
          configForm: this.configFormCommandsBridge,
          canvas: this.canvasCommandsBridge,
          cadUpload: this.cadUploadCommandsBridge,
          nesting: this.nestingCommandsBridge,
          partLibrary: this.partLibraryCommandsBridge,
        },
        workers: {
          createDxfExportWorker,
          createNestingWorker,
        },
      });

      if (this.disposed) {
        disposeApplication();
        return;
      }
      this.disposeApplication = disposeApplication;
    } catch (error) {
      if (this.disposed) return;
      console.error('Could not start the CAD nesting application:', error);
      const message = error instanceof Error ? error.message : String(error);
      this.statusState.setNestingMessage(`❌ Could not start application: ${message}`);
    }
  }
}
