import { Component, inject } from '@angular/core';
import { NestingControlsStateService } from '../../../store/nesting-controls-state.service';
import { NestingCommandsBridgeService, type NestingCommand } from '../../../store/nesting-commands-bridge.service';
import { ControlButtonComponent } from '../../control-button/control-button.component';
import { SidebarSectionTitleComponent } from '../../shared/components/sidebar-section-title/sidebar-section-title.component';

@Component({
  selector: 'cad-nesting-controls',
  standalone: true,
  templateUrl: './nesting-controls.component.html',
  styleUrl: '../nesting-sidebar-sections.css',
  imports: [ControlButtonComponent, SidebarSectionTitleComponent],
})
export class NestingControlsComponent {
  readonly controls = inject(NestingControlsStateService);
  readonly nestingCommands = inject(NestingCommandsBridgeService);

  onNestingCommand(command: NestingCommand): void {
    this.nestingCommands.dispatch(command);
  }
}
