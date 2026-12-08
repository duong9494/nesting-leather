import { Injectable, signal } from '@angular/core';

export type ConfigFormField =
  | 'sheetWidth'
  | 'sheetHeight'
  | 'generations'
  | 'population'
  | 'mutation'
  | 'padding';

export interface ConfigFormValues {
  width: number;
  height: number;
  generations: number;
  population: number;
  mutation: number;
  padding: number;
}

@Injectable({ providedIn: 'root' })
export class ConfigFormCommandsBridgeService {
  readonly ready = signal(false);
  private handler: ((field: ConfigFormField, values: ConfigFormValues) => void) | null = null;

  registerHandler(
    handler: (field: ConfigFormField, values: ConfigFormValues) => void
  ): () => void {
    if (this.handler) {
      throw new Error('Config form handler is already registered.');
    }

    this.handler = handler;
    this.ready.set(true);
    return () => {
      if (this.handler !== handler) return;
      this.handler = null;
      this.ready.set(false);
    };
  }

  dispatch(field: ConfigFormField, values: ConfigFormValues): void {
    if (!this.handler) {
      throw new Error('Config form is not initialized.');
    }
    this.handler(field, values);
  }
}
