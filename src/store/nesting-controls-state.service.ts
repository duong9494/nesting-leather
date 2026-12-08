import { computed, Injectable, signal } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class NestingControlsStateService {
  private readonly hasNestingResult = signal(false);
  private readonly nestingWorkerRunning = signal(false);
  readonly lastRunMode = signal<'optimize' | 'estimate'>('optimize');
  readonly exporting = signal(false);
  readonly nestingComplete = signal(false);
  readonly runControlsDisabled = computed(() => this.nestingWorkerRunning());
  readonly optimizeDisabled = this.runControlsDisabled;
  readonly estimateDisabled = this.runControlsDisabled;
  readonly stopDisabled = computed(() => !this.nestingWorkerRunning());
  readonly exportDisabled = computed(() =>
    !this.hasNestingResult() ||
    this.nestingWorkerRunning() ||
    this.exporting() ||
    this.lastRunMode() === 'estimate'
  );

  setExporting(exporting: boolean): void {
    this.exporting.set(exporting);
  }

  setNestingResultAvailable(available: boolean): void {
    this.hasNestingResult.set(available);
  }

  setNestingWorkerRunning(running: boolean): void {
    this.nestingWorkerRunning.set(running);
  }

  setLastRunMode(mode: 'optimize' | 'estimate'): void {
    this.lastRunMode.set(mode);
  }

  setNestingComplete(complete: boolean): void {
    this.nestingComplete.set(complete);
  }
}
