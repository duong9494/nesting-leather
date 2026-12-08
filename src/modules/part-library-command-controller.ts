import type {
  PartLibraryCommand,
  PartLibraryCommandsBridgeService,
} from '../store/part-library-commands-bridge.service';

interface PartLibraryCommandControllerDependencies {
  partLibraryCommandsBridge: Pick<PartLibraryCommandsBridgeService, 'registerHandler'>;
  clearNestingResult(): void;
  refreshQueueStatus(): void;
  restartNestingAfterInputChange(message: string): void;
  focusNestingPiece(code: string): void;
}

export function setupPartLibraryCommandHandler({
  partLibraryCommandsBridge,
  clearNestingResult,
  refreshQueueStatus,
  restartNestingAfterInputChange,
  focusNestingPiece,
}: PartLibraryCommandControllerDependencies): () => void {
  return partLibraryCommandsBridge.registerHandler((command: PartLibraryCommand) => {
    switch (command.type) {
      case 'material-change':
        clearNestingResult();
        refreshQueueStatus();
        restartNestingAfterInputChange('🧵 Material changed. Click Optimize to start nesting.');
        break;
      case 'quantity-change':
        clearNestingResult();
        refreshQueueStatus();
        restartNestingAfterInputChange('🔢 Part quantities updated. Click Optimize to start nesting.');
        break;
      case 'quantities-change':
        clearNestingResult();
        refreshQueueStatus();
        restartNestingAfterInputChange(
          '🔢 Selected part quantities multiplied. Click Optimize to start nesting.'
        );
        break;
      case 'piece-inclusion-change':
        clearNestingResult();
        refreshQueueStatus();
        restartNestingAfterInputChange(
          '📦 Part selection updated. Click Optimize to start nesting.'
        );
        break;
      case 'piece-focus':
        focusNestingPiece(command.code);
        break;
    }
  });
}
