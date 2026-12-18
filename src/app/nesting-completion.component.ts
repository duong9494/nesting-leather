import { DecimalPipe } from '@angular/common';
import { Component, Input } from '@angular/core';
import type { NestingCompletionSummary } from '../store/application-status.types';

@Component({
  selector: 'cad-nesting-completion',
  standalone: true,
  imports: [DecimalPipe],
  template: `
    <div id="statusMonitor" class="cad-nesting-status" role="status" aria-live="polite">
      @if (completion.placedParts === 0) {
        <p>Nesting finished with no parts placed.</p>
      } @else {
        <p class="cad-nesting-status__heading">
          {{ completion.placedParts === completion.totalParts ? 'NESTING COMPLETE' : 'NESTING PARTIAL' }}
        </p>
        <p>Placed: {{ completion.placedParts }}/{{ completion.totalParts }} parts</p>
        <p>
          Sheets used: {{ completion.sheetsUsed }}@if (completion.unplacedParts > 0) {
            · {{ completion.unplacedParts }} unplaced
          }
        </p>
      }

      @if (completion.runtimeSeconds !== null) {
        <p>Runtime: {{ completion.runtimeSeconds | number:'1.2-2' }} s.</p>
      }

      @if (completion.singleSheetOnly && completion.unplacedParts > 0) {
        <p class="cad-nesting-status__hint">📏 Increase Sheet Dimensions to fit more parts on this sheet.</p>
      }
    </div>
  `,
})
export class NestingCompletionComponent {
  @Input({ required: true }) completion!: NestingCompletionSummary;
}
