import { Injectable, signal } from '@angular/core';

export type PartLibraryCommand =
  | { type: 'material-change'; material: string }
  | { type: 'quantity-change'; code: string; quantity: number }
  | { type: 'quantities-change'; quantities: Record<string, number> }
  | { type: 'piece-inclusion-change' }
  | { type: 'piece-focus'; code: string };

@Injectable({ providedIn: 'root' })
export class PartLibraryCommandsBridgeService {
  readonly ready = signal(false);
  private handler: ((command: PartLibraryCommand) => void) | null = null;

  registerHandler(handler: (command: PartLibraryCommand) => void): () => void {
    if (this.handler) {
      throw new Error('Part library command handler is already registered.');
    }

    this.handler = handler;
    this.ready.set(true);
    return () => {
      if (this.handler !== handler) return;
      this.handler = null;
      this.ready.set(false);
    };
  }

  dispatch(command: PartLibraryCommand): void {
    if (!this.handler) {
      throw new Error('Part library commands are not initialized.');
    }
    this.handler(command);
  }
}
