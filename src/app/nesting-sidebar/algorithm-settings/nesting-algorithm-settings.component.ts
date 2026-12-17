import { Component, EventEmitter, inject, Output } from '@angular/core';
import { ConfigStateService } from '../../../store/config-state.service';
import { ConfigFormService } from '../../../store/config-form.service';
import type { ConfigFormField } from '../../../store/config-form-commands-bridge.service';
import type { ConfigFieldChange } from '../models/config-field-change';
import type { RotationMode } from '../../../store/config-defaults';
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

  @Output() readonly configChanged = new EventEmitter<ConfigFieldChange>();

  onConfigChange(field: Exclude<ConfigFormField, 'rotationMode'>, value: number): void {
    this.configChanged.emit({ field, value });
  }

  onRotationModeChange(event: Event): void {
    const mode = (event.currentTarget as HTMLSelectElement).value as RotationMode;
    this.configChanged.emit({ field: 'rotationMode', value: mode });
  }
}
