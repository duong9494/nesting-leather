import type { NestingCanvas } from '../ui-nesting-3d/nesting-canvas';
import type { ApplicationStatusService } from './application-status.service';
import type { ConfigStateService } from './config-state.service';
import type { ConfigFormCommandsBridgeService } from './config-form-commands-bridge.service';
import type { CanvasCommandsBridgeService } from './canvas-commands-bridge.service';
import type { CadUploadCommandsBridgeService } from './cad-upload-commands-bridge.service';
import type { NestingCommandsBridgeService } from './nesting-commands-bridge.service';
import type { NestingControlsStateService } from './nesting-controls-state.service';
import type { PartLibraryStateService } from './part-library-state.service';
import type { PartLibraryCommandsBridgeService } from './part-library-commands-bridge.service';
import type { PartSelectionStateService } from './part-selection-state.service';
import type { NestingRunStateService } from './nesting-run-state.service';
import type { ApplicationWorkerFactories } from '../workers/factories.worker';

export interface ApplicationDependencies {
  canvas: NestingCanvas;
  state: {
    config: ConfigStateService;
    status: ApplicationStatusService;
    nestingControls: NestingControlsStateService;
    partLibrary: PartLibraryStateService;
    partSelection: PartSelectionStateService;
    nestingRun: NestingRunStateService;
  };
  commands: {
    configForm: ConfigFormCommandsBridgeService;
    canvas: CanvasCommandsBridgeService;
    cadUpload: CadUploadCommandsBridgeService;
    nesting: NestingCommandsBridgeService;
    partLibrary: PartLibraryCommandsBridgeService;
  };
  workers: ApplicationWorkerFactories;
}
