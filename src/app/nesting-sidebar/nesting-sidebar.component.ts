import { Component, inject } from '@angular/core';
import { ConfigStateService } from '../../store/config-state.service';
import { ConfigFormService } from '../../store/config-form.service';
import type { ConfigFormValues } from '../../store/config-form-commands-bridge.service';
import type { ConfigFieldChange } from './models/config-field-change';
import { NestingAlgorithmSettingsComponent } from './algorithm-settings/nesting-algorithm-settings.component';
import { FileImportComponent } from './file-import/file-import.component';
import { NestingControlsComponent } from './nesting-controls/nesting-controls.component';
import { LeatherSheetComponent } from './leather-sheet/leather-sheet.component';

@Component({
  selector: 'cad-nesting-sidebar',
  standalone: true,
  templateUrl: './nesting-sidebar.component.html',
  styleUrl: './nesting-sidebar-sections.css',
  imports: [
    NestingAlgorithmSettingsComponent,
    FileImportComponent,
    LeatherSheetComponent,
    NestingControlsComponent,
  ],
})
export class NestingSidebarComponent {
  private readonly configState = inject(ConfigStateService);
  readonly configFormService = inject(ConfigFormService);

  onConfigChange({ field, value }: ConfigFieldChange): void {
    const config = this.configState.config();
    if (field === 'rotationMode') {
      this.configFormService.update(field, {
        width: config.sheetWidthMM / 1000,
        height: config.sheetHeightMM / 1000,
        generations: config.GA.GENERATIONS,
        population: config.GA.POPULATION_SIZE,
        mutation: config.GA.MUTATION_RATE,
        padding: config.paddingMM,
        rotationMode: value,
      });
      return;
    }

    const values: ConfigFormValues = {
      width: config.sheetWidthMM / 1000,
      height: config.sheetHeightMM / 1000,
      generations: config.GA.GENERATIONS,
      population: config.GA.POPULATION_SIZE,
      mutation: config.GA.MUTATION_RATE,
      padding: config.paddingMM,
    };
    switch (field) {
      case 'sheetWidth':
        values.width = value;
        break;
      case 'sheetHeight':
        values.height = value;
        break;
      case 'generations':
        values.generations = value;
        break;
      case 'population':
        values.population = value;
        break;
      case 'mutation':
        values.mutation = value;
        break;
      case 'padding':
        values.padding = value;
        break;
    }
    this.configFormService.update(field, values);
  }
}
