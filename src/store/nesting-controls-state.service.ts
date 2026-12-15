import { computed, Injectable, signal } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class NestingControlsStateService {
  private readonly hasNestingResult = signal(false);
  private readonly nestingWorkerRunning = signal(false);
  readonly exporting = signal(false);
  readonly nestingComplete = signal(false);
  readonly runControlsDisabled = computed(() => this.nestingWorkerRunning());
  readonly optimizeDisabled = this.runControlsDisabled;
  readonly stopDisabled = computed(() => !this.nestingWorkerRunning());
  readonly exportDisabled = computed(() =>
    !this.hasNestingResult() ||
    this.nestingWorkerRunning() ||
    this.exporting()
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

  setNestingComplete(complete: boolean): void {
    this.nestingComplete.set(complete);
  }
}
