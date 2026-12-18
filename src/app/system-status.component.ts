import { Component, inject } from '@angular/core';
import { ApplicationStatusService } from '../store/application-status.service';
import { NestingCompletionComponent } from './nesting-completion.component';
import { NestingProgressComponent } from './nesting-progress.component';

@Component({
  selector: 'cad-system-status',
  standalone: true,
  imports: [NestingCompletionComponent, NestingProgressComponent],
  template: `
    <section class="ui-section-card" aria-label="System status">
      <div class="ui-section-card__body">
        @let currentStatus = status.currentStatus();
        @switch (currentStatus.type) {
          @case ('ready') {
            <p id="statusMonitor" class="cad-nesting-status" role="status" aria-live="polite">
              Ready. Load a DXF file to get started.
            </p>
          }
          @case ('message') {
            <pre id="statusMonitor" class="cad-nesting-status cad-nesting-status--message" role="status" aria-live="polite">{{ currentStatus.message }}</pre>
          }
          @case ('starting') {
            <p id="statusMonitor" class="cad-nesting-status" role="status" aria-live="polite">
              Leather free-rotation nesting is starting.
            </p>
          }
          @case ('engine-started') {
            <p id="statusMonitor" class="cad-nesting-status" role="status" aria-live="polite">
              @if (currentStatus.summary.engine === 'leather') {
                Leather GPU nesting: optimizing the mobile-provided hide boundary with
                {{ currentStatus.summary.rotationAngleCount }} rotation angles and
                {{ currentStatus.summary.edgeClearanceMM }} mm edge clearance...
              } @else {
                Rectangular sheet GPU nesting:
                {{ currentStatus.summary.sheetWidthMM }} × {{ currentStatus.summary.sheetHeightMM }} mm,
                testing {{ currentStatus.summary.rotationAngleCount }} rotation angles with
                {{ currentStatus.summary.edgeClearanceMM }} mm edge clearance.
              }
            </p>
          }
          @case ('progress') {
            <cad-nesting-progress [progress]="currentStatus.summary"></cad-nesting-progress>
          }
          @case ('complete') {
            <cad-nesting-completion [completion]="currentStatus.summary"></cad-nesting-completion>
          }
          @case ('stopped') {
            <p id="statusMonitor" class="cad-nesting-status" role="status" aria-live="polite">
              🛑 Nesting stopped.
            </p>
          }
        }
      </div>
    </section>
  `,
  styles: [`
    :host {
      display: flex;
      min-height: 0;
      flex: none;
      flex-direction: column;
      position: static;
      width: min(340px, calc(100vw - 48px));
      max-height: min(22vh, 170px);
    }

    .ui-section-card {
      display: flex;
      min-width: 0;
      min-height: 0;
      flex: 1;
      flex-direction: column;
    }

    .ui-section-card__body {
      min-height: 0;
      flex: 1;
      overflow: hidden;
      padding: 8px 12px;
      border: 1px solid #dbe3ed;
      border-radius: 7px;
      background: #fff;
      box-shadow: 0 2px 8px rgb(15 23 42 / 3%);
    }

  `],
})
export class SystemStatusComponent {
  readonly status = inject(ApplicationStatusService);
}
