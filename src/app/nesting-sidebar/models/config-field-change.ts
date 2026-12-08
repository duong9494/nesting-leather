import type { ConfigFormField } from '../../../store/config-form-commands-bridge.service';

export interface ConfigFieldChange {
  field: ConfigFormField;
  value: number;
}
