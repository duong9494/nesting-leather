import type {
  CanvasCommand,
  CanvasCommandsBridgeService,
} from '../store/canvas-commands-bridge.service';

interface CanvasCommandControllerDependencies {
  canvasCommandsBridge: Pick<CanvasCommandsBridgeService, 'registerHandler'>;
  configureCamera(): void;
  resizeCanvas(): void;
  focusNestingPiece(code: string): void;
}

export function setupCanvasCommandHandler({
  canvasCommandsBridge,
  configureCamera,
  resizeCanvas,
  focusNestingPiece,
}: CanvasCommandControllerDependencies): () => void {
  return canvasCommandsBridge.registerHandler((command: CanvasCommand) => {
    switch (command.type) {
      case 'fit-sheet':
        configureCamera();
        break;
      case 'resize':
        resizeCanvas();
        break;
      case 'select-piece':
        focusNestingPiece(command.code);
        break;
    }
  });
}
