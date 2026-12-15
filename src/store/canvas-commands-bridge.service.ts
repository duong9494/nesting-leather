import { Injectable, signal } from '@angular/core';

export type CanvasCommand =
  | { type: 'fit-sheet' }
  | { type: 'refresh-sheet' }
  | { type: 'resize' }
  | { type: 'select-piece'; code: string };

@Injectable({ providedIn: 'root' })
export class CanvasCommandsBridgeService {
  readonly ready = signal(false);
  private handler: ((command: CanvasCommand) => void) | null = null;
  private readonly pendingCommands: CanvasCommand[] = [];

  registerHandler(handler: (command: CanvasCommand) => void): () => void {
    if (this.handler) {
      throw new Error('Canvas command handler is already registered.');
    }

    this.handler = handler;
    this.ready.set(true);
    while (this.pendingCommands.length > 0) {
      handler(this.pendingCommands.shift()!);
    }

    return () => {
      if (this.handler !== handler) return;
      this.handler = null;
      this.ready.set(false);
    };
  }

  dispatch(command: CanvasCommand): void {
    if (this.handler) {
      this.handler(command);
      return;
    }
    this.pendingCommands.push(command);
  }
}
