import { Component, Input } from '@angular/core';
import type { NestingProgressSummary } from '../store/application-status.types';

type RotationSummary =
  | { type: 'single'; angle: number }
  | { type: 'range'; first: number; last: number; step: number }
  | { type: 'count'; count: number }
  | null;

@Component({
  selector: 'cad-nesting-progress',
  standalone: true,
  template: `
    <div id="statusMonitor" class="cad-nesting-status" role="status" aria-live="polite">
      <p>
        Leather free-rotation nesting — Gen: {{ progress.generation }}
        | Best at: {{ progress.bestGeneration }}
        @if (rotationSummary; as rotation) {
          |
          @if (rotation.type === 'single') {
            Current angle: {{ rotation.angle }}°
          } @else if (rotation.type === 'range') {
            Current angles: {{ rotation.first }}°–{{ rotation.last }}° ({{ rotation.step }}° step)
          } @else {
            Current angles: {{ rotation.count }} rotations
          }
        }
      </p>
      <p>Placed: {{ progress.placedParts }}/{{ progress.totalParts }} parts</p>
    </div>
  `,
})
export class NestingProgressComponent {
  @Input({ required: true }) progress!: NestingProgressSummary;

  get rotationSummary(): RotationSummary {
    const angles = this.progress.rotationAngles;
    if (angles.length === 0) return null;
    if (angles.length === 1) return { type: 'single', angle: angles[0] };

    const step = angles[1] - angles[0];
    const evenlySpaced = angles.every((angle, index) =>
      index === 0 || Math.abs(angle - angles[index - 1] - step) < 1e-6
    );
    if (!evenlySpaced) return { type: 'count', count: angles.length };

    return {
      type: 'range',
      first: angles[0],
      last: angles[angles.length - 1],
      step,
    };
  }
}
