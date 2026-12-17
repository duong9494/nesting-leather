import type {
  ConfigFormCommandsBridgeService,
  ConfigFormField,
} from '../store/config-form-commands-bridge.service';

interface ConfigChangeControllerDependencies {
  configFormCommandsBridge: Pick<ConfigFormCommandsBridgeService, 'registerHandler'>;
  clearNestingResult(): void;
  configureCamera(): void;
  restartNestingAfterInputChange(message: string): void;
}

export function setupConfigChangeHandler({
  configFormCommandsBridge,
  clearNestingResult,
  configureCamera,
  restartNestingAfterInputChange,
}: ConfigChangeControllerDependencies): () => void {
  return configFormCommandsBridge.registerHandler((field: ConfigFormField) => {
    if (field === 'sheetWidth' || field === 'sheetHeight') {
      clearNestingResult();
      configureCamera();
      restartNestingAfterInputChange(
        '📐 Sheet dimensions updated. Click Optimize to start nesting.'
      );
    } else if (field === 'generations' || field === 'population' ||
      field === 'mutation' || field === 'rotationMode') {
      restartNestingAfterInputChange(
        '🧬 Optimization settings updated. Click Optimize to start nesting.'
      );
    } else if (field === 'padding') {
      clearNestingResult();
      restartNestingAfterInputChange('↔️ Part spacing updated. Click Optimize to start nesting.');
    }
  });
}
