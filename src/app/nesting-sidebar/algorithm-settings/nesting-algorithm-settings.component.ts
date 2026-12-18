import { Component, EventEmitter, inject, Output } from '@angular/core';
import { ConfigStateService } from '../../../store/config-state.service';
import { ConfigFormService } from '../../../store/config-form.service';
import type { ConfigFormField } from '../../../store/config-form-commands-bridge.service';
import type { ConfigFieldChange } from '../models/config-field-change';
import {
  MAX_SHEET_HEIGHT_MM,
  MAX_SHEET_WIDTH_MM,
  type RotationMode,
} from '../../../store/config-defaults';
import { NumericFieldComponent } from '../../shared/components/numeric-field/numeric-field.component';
import { SidebarSectionTitleComponent } from '../../shared/components/sidebar-section-title/sidebar-section-title.component';

@Component({
  selector: 'cad-nesting-algorithm-settings',
  standalone: true,
  templateUrl: './nesting-algorithm-settings.component.html',
  styleUrl: '../nesting-sidebar-sections.css',
  imports: [NumericFieldComponent, SidebarSectionTitleComponent],
})
export class NestingAlgorithmSettingsComponent {
  readonly config = inject(ConfigStateService).config;
  readonly configFormService = inject(ConfigFormService);
  readonly maxSheetWidthM = MAX_SHEET_WIDTH_MM / 1000;
  readonly maxSheetHeightM = MAX_SHEET_HEIGHT_MM / 1000;

  @Output() readonly configChanged = new EventEmitter<ConfigFieldChange>();

  get hasLeatherBoundary(): boolean {
    const config = this.config();
    return Boolean(config.sheetMask || config.sheetMaskSource);
  }

  get sheetWidthM(): number {
    return Number((this.config().sheetWidthMM / 1000).toFixed(2));
  }

  get sheetHeightM(): number {
    return Number((this.config().sheetHeightMM / 1000).toFixed(2));
  }

  onConfigChange(field: Exclude<ConfigFormField, 'rotationMode'>, value: number): void {
    const normalizedValue = Number.isFinite(value) &&
      (field === 'sheetWidth' || field === 'sheetHeight')
      ? Number(value.toFixed(2))
      : value;
    this.configChanged.emit({ field, value: normalizedValue });
  }

  onRotationModeChange(event: Event): void {
    const mode = (event.currentTarget as HTMLSelectElement).value as RotationMode;
    this.configChanged.emit({ field: 'rotationMode', value: mode });
  }
}
