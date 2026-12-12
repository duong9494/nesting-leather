import { Component, inject } from '@angular/core';
import { ConfigStateService } from '../../../store/config-state.service';
import { ConfigFormService } from '../../../store/config-form.service';
import { SidebarSectionTitleComponent } from '../../shared/components/sidebar-section-title/sidebar-section-title.component';

@Component({
  selector: 'cad-leather-sheet',
  standalone: true,
  templateUrl: './leather-sheet.component.html',
  styleUrl: '../nesting-sidebar-sections.css',
  imports: [SidebarSectionTitleComponent],
})
export class LeatherSheetComponent {
  readonly configState = inject(ConfigStateService);
  readonly configFormService = inject(ConfigFormService);
  status = '';

  get hasBoundary(): boolean {
    const config = this.configState.config();
    return Boolean(config.sheetMask || config.sheetMaskSource);
  }

  clearLeather(): void {
    if (!this.configFormService.ready()) {
      this.status = 'Wait for the nesting controls to finish initializing.';
      return;
    }

    const current = this.configState.config();
    if (!current.sheetMask && !current.sheetMaskSource) {
      this.status = 'No mobile leather boundary is currently applied.';
      return;
    }

    this.configState.setConfig({
      ...current,
      sheetMask: undefined,
      sheetMaskSource: undefined,
    });
    this.status = 'Mobile leather boundary cleared. Nesting uses the rectangular sheet.';
  }
}
