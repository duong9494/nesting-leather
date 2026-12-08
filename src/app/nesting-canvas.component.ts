import { AfterViewInit, Component, ElementRef, EventEmitter, inject, OnDestroy, Output, ViewChild } from '@angular/core';
import { NestingCanvas } from '../ui-nesting-3d/nesting-canvas';
import { ApplicationStatusService } from '../store/application-status.service';
import { loadDroidSansFont } from '../utils/droid-sans-font';

@Component({
  selector: 'cad-nesting-canvas',
  standalone: true,
  template: `<div #canvasHost class="nesting-canvas-host"></div>`,
  styles: [`
    :host {
      position: absolute;
      inset: 0;
    }

    .nesting-canvas-host {
      width: 100%;
      height: 100%;
    }
  `],
})
export class NestingCanvasComponent implements AfterViewInit, OnDestroy {
  private readonly host = inject(ElementRef<HTMLElement>);
  private readonly statusState = inject(ApplicationStatusService);

  get hostElement(): HTMLElement {
    return this.host.nativeElement;
  }

  @ViewChild('canvasHost', { static: true })
  private canvasHost!: ElementRef<HTMLDivElement>;

  @Output()
  readonly destroying = new EventEmitter<void>();

  readonly ready: Promise<NestingCanvas>;
  private resolveReady!: (canvas: NestingCanvas) => void;
  private rejectReady!: (error: unknown) => void;
  private canvas: NestingCanvas | null = null;
  private destroyed = false;

  constructor() {
    this.ready = new Promise<NestingCanvas>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
  }

  ngAfterViewInit(): void {
    void this.initialize();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.destroying.emit();
    const canvas = this.canvas;
    this.canvas = null;
    if (canvas) {
      void canvas.dispose().catch((error: unknown) => {
        console.error('Could not dispose the nesting canvas:', error);
      });
    }
  }

  private async initialize(): Promise<void> {
    try {
      try {
        await loadDroidSansFont();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.statusState.setNestingMessage(`❌ Could not load font: ${message}`);
      }

      if (this.destroyed) {
        throw new Error('The nesting canvas was destroyed during initialization.');
      }

      const canvas = await NestingCanvas.create(
        this.canvasHost.nativeElement,
        (error) => {
          if (!this.destroyed) {
            const message = error instanceof Error ? error.message : String(error);
            this.statusState.setNestingMessage(`❌ Could not load font: ${message}`);
          }
        }
      );
      if (this.destroyed) {
        await canvas.dispose();
        throw new Error('The nesting canvas was destroyed during initialization.');
      }
      this.canvas = canvas;
      this.resolveReady(canvas);
    } catch (error) {
      this.rejectReady(error);
    }
  }
}
