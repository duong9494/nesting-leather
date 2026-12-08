import { Injectable, signal } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class NestingRunStateService {
  private readonly currentLastAlgorithm = signal<string | null>(null);
  readonly lastAlgorithm = this.currentLastAlgorithm.asReadonly();

  setLastAlgorithm(algorithm: string | null): void {
    this.currentLastAlgorithm.set(algorithm);
  }
}
