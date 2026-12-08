import { Component, EventEmitter, inject, Output } from '@angular/core';
import { ConfigStateService } from '../../../store/config-state.service';
import { ConfigFormService } from '../../../store/config-form.service';
import type { ConfigFormField } from '../../../store/config-form-commands-bridge.service';
import type { ConfigFieldChange } from '../models/config-field-change';
import { NumericFieldComponent } from '../../shared/components/numeric-field/numeric-field.component';
import { SidebarSectionTitleComponent } from '../../shared/components/sidebar-section-title/sidebar-section-title.component';

@Component({
  selector: 'cad-sheet-dimensions',
  standalone: true,
  templateUrl: './sheet-dimensions.component.html',
  styleUrl: '../nesting-sidebar-sections.css',
  imports: [NumericFieldComponent, SidebarSectionTitleComponent],
})
export class SheetDimensionsComponent {
  readonly config = inject(ConfigStateService).config;
  readonly configFormService = inject(ConfigFormService);

  @Output() readonly configChanged = new EventEmitter<ConfigFieldChange>();

  onConfigChange(field: ConfigFormField, value: number): void {
    this.configChanged.emit({ field, value });
  }
}
