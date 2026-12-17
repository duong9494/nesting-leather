import { inject, Injectable } from '@angular/core';
import {
  buildDynamicConfig,
  MAX_SHEET_HEIGHT_MM,
  MAX_SHEET_WIDTH_MM,
  sanitizeNumber,
} from './config-defaults';
import { ConfigStateService } from './config-state.service';
import { resizeSheetMask } from '../modules/sheet-mask';
import {
  ConfigFormCommandsBridgeService,
  type ConfigFormField,
  type ConfigFormValues,
} from './config-form-commands-bridge.service';

@Injectable({ providedIn: 'root' })
export class ConfigFormService {
  private readonly configState = inject(ConfigStateService);
  private readonly configFormCommands = inject(ConfigFormCommandsBridgeService);
  readonly ready = this.configFormCommands.ready;

  update(field: ConfigFormField, values: ConfigFormValues): void {
    const currentConfig = this.configState.config();

    if (field === 'sheetWidth' || field === 'sheetHeight') {
      const widthMM = sanitizeNumber(values.width, 1.5, {
        min: 0.1,
        max: MAX_SHEET_WIDTH_MM / 1000,
      }) * 1000;
      const heightMM = sanitizeNumber(values.height, 3, {
        min: 0.1,
        max: MAX_SHEET_HEIGHT_MM / 1000,
      }) * 1000;
      const nextConfig = buildDynamicConfig(widthMM, heightMM);
      if (currentConfig.sheetMaskSource) {
        nextConfig.sheetMaskSource = currentConfig.sheetMaskSource;
        nextConfig.sheetMask = resizeSheetMask(
          currentConfig.sheetMaskSource,
          nextConfig.widthPX,
          nextConfig.heightPX
        );
      }
      nextConfig.GA = {
        ...currentConfig.GA,
        GENERATIONS: sanitizeNumber(values.generations, currentConfig.GA.GENERATIONS, {
          min: 1,
          integer: true,
        }),
        POPULATION_SIZE: sanitizeNumber(values.population, currentConfig.GA.POPULATION_SIZE, {
          min: 1,
          integer: true,
        }),
        MUTATION_RATE: sanitizeNumber(values.mutation, currentConfig.GA.MUTATION_RATE, {
          min: 0,
          max: 1,
        }),
      };
      nextConfig.paddingMM = sanitizeNumber(values.padding, nextConfig.paddingMM, { min: 0.1 });
      nextConfig.paddingPX = Math.max(
        1,
        Math.ceil(nextConfig.paddingMM * nextConfig.CURRENT_SCALE)
      );
      this.configState.setConfig(nextConfig);
    } else if (field === 'generations' || field === 'population' || field === 'mutation') {
      this.configState.setConfig({
        ...currentConfig,
        GA: {
          ...currentConfig.GA,
          GENERATIONS: sanitizeNumber(values.generations, currentConfig.GA.GENERATIONS, {
            min: 1,
            integer: true,
          }),
          POPULATION_SIZE: sanitizeNumber(values.population, currentConfig.GA.POPULATION_SIZE, {
            min: 1,
            integer: true,
          }),
          MUTATION_RATE: sanitizeNumber(values.mutation, currentConfig.GA.MUTATION_RATE, {
            min: 0,
            max: 1,
          }),
        },
      });
    } else if (field === 'padding') {
      const paddingMM = sanitizeNumber(values.padding, currentConfig.paddingMM, { min: 0.1 });
      this.configState.setConfig({
        ...currentConfig,
        paddingMM,
        paddingPX: Math.max(1, Math.ceil(paddingMM * currentConfig.CURRENT_SCALE)),
      });
    } else if (field === 'rotationMode') {
      if (values.rotationMode !== 'five-degree' &&
          values.rotationMode !== 'trigonometric' &&
          values.rotationMode !== 'quarter-turn') {
        throw new RangeError(`Unsupported rotation mode: ${values.rotationMode}`);
      }
      this.configState.setConfig({
        ...currentConfig,
        GA: {
          ...currentConfig.GA,
          ROTATION_MODE: values.rotationMode,
        },
      });
    }

    this.configFormCommands.dispatch(field, values);
  }
}
