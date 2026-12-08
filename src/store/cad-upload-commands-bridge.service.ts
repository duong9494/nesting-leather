import { Injectable, signal } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class CadUploadCommandsBridgeService {
  readonly ready = signal(false);
  private handler: ((file: File) => void) | null = null;

  registerHandler(handler: (file: File) => void): () => void {
    if (this.handler) {
      throw new Error('CAD upload handler is already registered.');
    }

    this.handler = handler;
    this.ready.set(true);
    return () => {
      if (this.handler !== handler) return;
      this.handler = null;
      this.ready.set(false);
    };
  }

  dispatch(file: File): void {
    if (!this.handler) {
      throw new Error('CAD upload is not initialized.');
    }
    this.handler(file);
  }
}
