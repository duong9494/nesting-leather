import type { ConfigFormField } from '../../../store/config-form-commands-bridge.service';
import type { RotationMode } from '../../../store/config-defaults';

export type ConfigFieldChange =
  | { field: Exclude<ConfigFormField, 'rotationMode'>; value: number }
  | { field: 'rotationMode'; value: RotationMode };
