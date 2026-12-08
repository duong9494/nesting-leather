import {
  setRendererFramePending,
  setRendererInteractionActive,
} from '../utils/three-render-utils';
import type { WebGPURenderer as WebGPURendererType } from 'three/webgpu';
import type { Camera, Scene } from 'three';

export class NestingCanvasRenderLoop {
  private renderFrame: number | null = null;
  private interactionIdleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly renderer: WebGPURendererType,
    private readonly scene: Scene,
    private readonly camera: Camera,
    private readonly updateBillboards: () => void
  ) {}

  render(): void {
    setRendererInteractionActive(this.renderer, true);
    this.scheduleInteractionEnd();
    if (this.renderFrame !== null) return;

    setRendererFramePending(this.renderer, true);
    this.renderFrame = requestAnimationFrame(() => {
      this.renderFrame = null;
      try {
        this.renderNow();
      } finally {
        setRendererFramePending(this.renderer, false);
      }
    });
  }

  renderInCurrentFrame(): void {
    setRendererInteractionActive(this.renderer, true);
    this.scheduleInteractionEnd();
    if (this.renderFrame !== null) {
      cancelAnimationFrame(this.renderFrame);
      this.renderFrame = null;
    } else {
      setRendererFramePending(this.renderer, true);
    }

    try {
      this.renderNow();
    } finally {
      setRendererFramePending(this.renderer, false);
    }
  }

  renderNow(): void {
    this.updateBillboards();
    this.renderer.render(this.scene, this.camera);
  }

  interactionStarted(): void {
    if (this.interactionIdleTimer !== null) clearTimeout(this.interactionIdleTimer);
    this.interactionIdleTimer = null;
    setRendererInteractionActive(this.renderer, true);
  }

  interactionEnded(): void {
    this.scheduleInteractionEnd();
  }

  dispose(): void {
    if (this.renderFrame !== null) {
      cancelAnimationFrame(this.renderFrame);
      setRendererFramePending(this.renderer, false);
    }
    this.renderFrame = null;
    if (this.interactionIdleTimer !== null) clearTimeout(this.interactionIdleTimer);
    this.interactionIdleTimer = null;
    setRendererInteractionActive(this.renderer, false);
  }

  private scheduleInteractionEnd(): void {
    if (this.interactionIdleTimer !== null) clearTimeout(this.interactionIdleTimer);
    this.interactionIdleTimer = setTimeout(() => {
      this.interactionIdleTimer = null;
      setRendererInteractionActive(this.renderer, false);
    }, 120);
  }
}
