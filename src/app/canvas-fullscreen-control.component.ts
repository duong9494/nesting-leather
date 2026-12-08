import { Component, ElementRef, HostListener, inject, OnDestroy, signal } from '@angular/core';
import { ApplicationStatusService } from '../store/application-status.service';
import { CanvasCommandsBridgeService } from '../store/canvas-commands-bridge.service';

@Component({
  selector: 'cad-canvas-fullscreen-control',
  standalone: true,
  template: `
    <button
      id="toggleCanvasFullscreenBtn"
      type="button"
      class="fullscreen-button"
      [disabled]="!canvasCommands.ready()"
      [title]="isFullscreen() ? 'Exit fullscreen' : 'Enter fullscreen'"
      [attr.aria-label]="isFullscreen() ? 'Exit canvas fullscreen' : 'Enter canvas fullscreen'"
      (click)="toggleFullscreen()"
    >
      {{ isFullscreen() ? 'Exit fullscreen' : 'Fullscreen' }}
    </button>
  `,
  styles: [`
    :host {
      display: inline-flex;
      align-items: center;
    }

    .fullscreen-button {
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

    .fullscreen-button:hover {
      background: #f8fafc;
    }
  `],
})
export class CanvasFullscreenControlComponent implements OnDestroy {
  private readonly host = inject(ElementRef<HTMLElement>);
  private readonly status = inject(ApplicationStatusService);
  readonly canvasCommands = inject(CanvasCommandsBridgeService);
  private canvas: HTMLElement | null = null;
  private controlsParent: HTMLElement | null = null;
  readonly isFullscreen = signal(false);

  setTargets(canvas: HTMLElement): void {
    this.canvas = canvas;
    this.controlsParent = this.host.nativeElement.parentElement;
  }

  ngOnDestroy(): void {
    this.restoreControls();
  }

  async toggleFullscreen(): Promise<void> {
    const canvas = this.canvas;
    if (!canvas) {
      this.status.setNestingMessage('❌ Could not toggle canvas fullscreen: Canvas is unavailable.');
      return;
    }

    try {
      if (document.fullscreenElement === canvas) {
        await document.exitFullscreen();
      } else {
        if (typeof canvas.requestFullscreen !== 'function') {
          throw new Error('Fullscreen is not supported by this browser.');
        }
        await canvas.requestFullscreen();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.status.setNestingMessage(`❌ Could not toggle canvas fullscreen: ${message}`);
    }
  }

  @HostListener('document:fullscreenchange')
  private handleFullscreenChange(): void {
    const isFullscreen = document.fullscreenElement === this.canvas;
    this.isFullscreen.set(isFullscreen);
    if (isFullscreen) {
      this.host.nativeElement.classList.add('canvas-fullscreen-controls');
      this.canvas?.append(this.host.nativeElement);
    } else {
      this.restoreControls();
    }
    this.canvasCommands.dispatch({ type: 'resize' });
  }

  private restoreControls(): void {
    this.host.nativeElement.classList.remove('canvas-fullscreen-controls');
    this.controlsParent?.append(this.host.nativeElement);
  }
}
