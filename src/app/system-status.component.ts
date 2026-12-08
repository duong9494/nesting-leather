import { Component, inject } from '@angular/core';
import { ApplicationStatusService } from '../store/application-status.service';

@Component({
  selector: 'cad-system-status',
  standalone: true,
  template: `
    <section class="ui-section-card" aria-label="System status">
      <div class="ui-section-card__body">
        <pre id="statusMonitor" role="status" aria-live="polite">{{ status.nestingMessage() }}</pre>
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

    pre {
      min-height: 0;
      max-height: min(18vh, 140px);
      margin: 0;
      overflow: auto;
      color: #475569;
      font-family: Consolas, monospace;
      font-size: 10px;
      line-height: 1.55;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
  `],
})
export class SystemStatusComponent {
  readonly status = inject(ApplicationStatusService);
}
