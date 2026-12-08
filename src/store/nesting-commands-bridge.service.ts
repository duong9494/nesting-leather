import { Injectable, signal } from '@angular/core';

export type NestingCommand = 'estimate' | 'optimize' | 'stop' | 'export';

@Injectable({ providedIn: 'root' })
export class NestingCommandsBridgeService {
  readonly ready = signal(false);
  private handler: ((command: NestingCommand) => void) | null = null;

  registerHandler(handler: (command: NestingCommand) => void): () => void {
    if (this.handler) {
      throw new Error('Nesting command handler is already registered.');
    }

    this.handler = handler;
    this.ready.set(true);
    return () => {
      if (this.handler !== handler) return;
      this.handler = null;
      this.ready.set(false);
    };
  }

  dispatch(command: NestingCommand): void {
    if (!this.handler) {
      throw new Error('Nesting commands are not initialized.');
    }
    this.handler(command);
  }
}
