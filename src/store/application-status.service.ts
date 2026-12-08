import { Injectable, signal } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class ApplicationStatusService {
  readonly nestingMessage = signal('Ready. Load a DXF file to get started.');

  setNestingMessage(message: string): void {
    this.nestingMessage.set(message);
  }
}
