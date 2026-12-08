import { Component, inject } from '@angular/core';
import { CanvasCommandsBridgeService } from '../store/canvas-commands-bridge.service';

@Component({
  selector: 'cad-canvas-fit-control',
  standalone: true,
  template: `
    <button id="resetCameraBtn" type="button" [disabled]="!canvasCommands.ready()" (click)="fitSheet()">
      Fit Sheet
    </button>
  `,
  styles: [`
    :host {
      display: inline-flex;
      align-items: center;
    }

    button {
      display: inline-flex;
      min-height: 26px;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 4px 8px;
      border: 1px solid var(--border);
      border-radius: 5px;
      background: rgb(255 255 255 / 85%);
      color: #334155;
      font: inherit;
      font-size: 10px;
      font-weight: 700;
      cursor: pointer;
    }

    button:hover {
      background: #f8fafc;
    }
  `],
})
export class CanvasFitControlComponent {
  readonly canvasCommands = inject(CanvasCommandsBridgeService);

  fitSheet(): void {
    this.canvasCommands.dispatch({ type: 'fit-sheet' });
  }
}
