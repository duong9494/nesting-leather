import { Injectable, signal } from '@angular/core';
import { buildInitialConfig, type NestingConfig } from './config-defaults';

@Injectable({ providedIn: 'root' })
export class ConfigStateService {
  private readonly currentConfig = signal(buildInitialConfig());
  readonly config = this.currentConfig.asReadonly();

  setConfig(config: NestingConfig): void {
    this.currentConfig.set(config);
  }
}
