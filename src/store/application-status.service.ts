import { Injectable, signal } from '@angular/core';
import type {
  ApplicationStatus,
  NestingCompletionSummary,
  NestingEngineStartSummary,
  NestingProgressSummary,
} from './application-status.types';

@Injectable({ providedIn: 'root' })
export class ApplicationStatusService {
  readonly currentStatus = signal<ApplicationStatus>({ type: 'ready' });

  setNestingMessage(message: string): void {
    this.currentStatus.set({ type: 'message', message });
  }

  setNestingStarting(): void {
    this.currentStatus.set({ type: 'starting' });
  }

  setNestingEngineStarted(summary: NestingEngineStartSummary): void {
    this.currentStatus.set({ type: 'engine-started', summary });
  }

  setNestingProgress(summary: NestingProgressSummary): void {
    this.currentStatus.set({ type: 'progress', summary });
  }

  setNestingStopped(): void {
    this.currentStatus.set({ type: 'stopped' });
  }

  setNestingCompletion(summary: NestingCompletionSummary): void {
    this.currentStatus.set({ type: 'complete', summary });
  }
}
