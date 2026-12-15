import { setupCanvasCommandHandler } from './canvas-command-controller';
import { setupConfigChangeHandler } from './config-change-controller';
import { setupPartLibraryCommandHandler } from './part-library-command-controller';
import type { CanvasCommandsBridgeService } from '../store/canvas-commands-bridge.service';
import type { ConfigFormCommandsBridgeService } from '../store/config-form-commands-bridge.service';
import type { PartLibraryCommandsBridgeService } from '../store/part-library-commands-bridge.service';

interface ApplicationCommandBindingsDependencies {
  canvasCommandsBridge: Pick<CanvasCommandsBridgeService, 'registerHandler'>;
  configFormCommandsBridge: Pick<ConfigFormCommandsBridgeService, 'registerHandler'>;
  partLibraryCommandsBridge: Pick<PartLibraryCommandsBridgeService, 'registerHandler'>;
  configureCamera(): void;
  resizeCanvas(): void;
  focusNestingPiece(code: string): void;
  clearNestingResult(): void;
  refreshQueueStatus(): void;
  restartNestingAfterInputChange(message: string): void;
}

export function setupApplicationCommandBindings({
  canvasCommandsBridge,
  configFormCommandsBridge,
  partLibraryCommandsBridge,
  configureCamera,
  resizeCanvas,
  focusNestingPiece,
  clearNestingResult,
  refreshQueueStatus,
  restartNestingAfterInputChange,
}: ApplicationCommandBindingsDependencies): () => void {
  const disposeCanvasCommands = setupCanvasCommandHandler({
    canvasCommandsBridge,
    configureCamera,
    resizeCanvas,
    focusNestingPiece,
    clearNestingResult,
    restartNestingAfterInputChange,
  });
  const disposePartLibraryCommands = setupPartLibraryCommandHandler({
    partLibraryCommandsBridge,
    clearNestingResult,
    refreshQueueStatus,
    restartNestingAfterInputChange,
    focusNestingPiece,
  });
  const disposeConfigChanges = setupConfigChangeHandler({
    configFormCommandsBridge,
    clearNestingResult,
    configureCamera,
    restartNestingAfterInputChange,
  });

  return () => {
    disposePartLibraryCommands();
    disposeConfigChanges();
    disposeCanvasCommands();
  };
}
