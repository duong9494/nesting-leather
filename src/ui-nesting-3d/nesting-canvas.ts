import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { MMRulerLayer } from './mm-ruler-layer';
import { NestingSheetLayer } from './nesting-sheet-layer';
import { NestingCanvasRenderLoop } from './nesting-canvas-render-loop';
import { NESTING_SHEET_GAP_MM } from '../store/config-defaults';
import { LEATHER_EDGE_CLEARANCE_MM } from '../modules/sheet-mask';
import {
  setRendererScene,
  waitForGpuDisposals,
} from '../utils/three-render-utils';
import type { WebGPURenderer as WebGPURendererType } from 'three/webgpu';

interface NestingSheetSize {
  widthPX: number;
  heightPX: number;
  widthMM: number;
  heightMM: number;
  scale: number;
  sheetCount?: number;
  sheetMask?: Uint8Array;
}

export class NestingCanvas {
  static readonly MAX_PIXEL_RATIO = 1.5;

  readonly container: HTMLElement;
  readonly renderer: WebGPURendererType;
  readonly scene: THREE.Scene;
  readonly camera: THREE.OrthographicCamera;
  readonly controls: OrbitControls;
  readonly content: THREE.Group;
  readonly sheetGroup: THREE.Group;
  readonly ruler: MMRulerLayer;
  readonly resizeObserver: ResizeObserver;
  readonly handleWindowResize: () => void;
  private pixelRatio: number;
  private readonly sheetLayer: NestingSheetLayer;
  private readonly renderLoop: NestingCanvasRenderLoop;

  private constructor(
    container: HTMLElement,
    onFontError: (error: unknown) => void,
    renderer: WebGPURendererType
  ) {
    this.container = container;
    this.pixelRatio = NestingCanvas.getPreferredPixelRatio();
    this.renderer = renderer;
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setClearColor('#e8edf3');
    this.container.append(this.renderer.domElement);
    this.container.dataset['renderer'] = 'webgpu';
    console.info('Nesting canvas renderer: webgpu');

    this.scene = new THREE.Scene();
    setRendererScene(this.renderer, this.scene);
    this.scene.background = new THREE.Color('#e8edf3');
    this.camera = new THREE.OrthographicCamera(-600, 600, 400, -400, 0.1, 100000);
    this.camera.up.set(0, 1, 0);
    this.renderLoop = new NestingCanvasRenderLoop(
      this.renderer,
      this.scene,
      this.camera,
      () => {
        this.ruler.updateBillboard(this.camera);
      }
    );
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableRotate = true;
    this.controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
    this.controls.mouseButtons.MIDDLE = THREE.MOUSE.DOLLY;
    this.controls.mouseButtons.RIGHT = THREE.MOUSE.PAN;
    this.controls.enableDamping = false;
    this.controls.addEventListener('change', this.requestRender);
    this.controls.addEventListener('start', this.handleInteractionStart);
    this.controls.addEventListener('end', this.handleInteractionEnd);

    this.content = new THREE.Group();
    this.scene.add(this.content);
    this.scene.add(new THREE.HemisphereLight('#ffffff', '#a8b5c5', 2));
    this.scene.add(new THREE.AmbientLight(0xffffffff, 0.6));
    const directionalLight = new THREE.DirectionalLight(0xffffffff, 0.8);
    directionalLight.position.set(10, 20, 15);
    this.scene.add(directionalLight);

    this.sheetLayer = new NestingSheetLayer(this.scene, this.renderer);
    this.sheetGroup = this.sheetLayer.group;
    this.ruler = new MMRulerLayer(this.scene, this.renderer, onFontError);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);
    this.handleWindowResize = () => this.resize();
    window.addEventListener('resize', this.handleWindowResize);
  }

  static getPreferredPixelRatio(): number {
    const devicePixelRatio = window.devicePixelRatio;
    return Math.min(
      Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1,
      NestingCanvas.MAX_PIXEL_RATIO
    );
  }

  static async create(
    container: HTMLElement,
    onFontError: (error: unknown) => void
  ): Promise<NestingCanvas> {
    if (!('gpu' in navigator) || !navigator.gpu) {
      throw new Error('WebGPU is not supported by this browser or graphics adapter.');
    }

    const renderer = new WebGPURenderer({ antialias: true, alpha: false });
    try {
      await renderer.init();
      const backend = renderer.backend;
      if (backend && 'isWebGLBackend' in backend && backend.isWebGLBackend) {
        throw new Error('Three.js could not initialize its WebGPU backend.');
      }
    } catch (error) {
      await renderer.dispose();
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Could not initialize the WebGPU nesting canvas: ${message}`, {
        cause: error,
      });
    }

    return new NestingCanvas(container, onFontError, renderer);
  }

  resize(): void {
    const { width, height } = this.container.getBoundingClientRect();
    if (!width || !height) return;
    const pixelRatio = NestingCanvas.getPreferredPixelRatio();
    if (pixelRatio !== this.pixelRatio) {
      this.pixelRatio = pixelRatio;
      this.renderer.setPixelRatio(pixelRatio);
    }
    this.renderer.setSize(width, height, false);
    const aspect = width / height;
    const sheetLayout = this.sheetLayer.layout;
    const sheetCount = sheetLayout?.sheetCount || 1;
    const gapPX = sheetLayout?.gapPX || 0;
    const fittedWidth = (sheetLayout?.widthPX || 1) * sheetCount +
      gapPX * Math.max(0, sheetCount - 1);
    const viewHeight = Math.max(
      sheetLayout?.heightPX || 1,
      fittedWidth / aspect,
      1
    ) * 1.15;
    const viewWidth = viewHeight * aspect;
    this.camera.left = -viewWidth / 2;
    this.camera.right = viewWidth / 2;
    this.camera.top = viewHeight / 2;
    this.camera.bottom = -viewHeight / 2;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  setSheetSize({
    widthPX,
    heightPX,
    widthMM,
    heightMM,
    scale,
    sheetCount = 1,
    sheetMask,
  }: NestingSheetSize): void {
    const gapPX = Math.ceil(NESTING_SHEET_GAP_MM * scale);
    const normalizedSheetCount = Math.max(1, Math.trunc(sheetCount) || 1);
    const alignment = this.sheetLayer.update(
      widthPX,
      heightPX,
      normalizedSheetCount,
      gapPX,
      sheetMask,
      sheetMask ? LEATHER_EDGE_CLEARANCE_MM * scale : 0
    );
    if (alignment) {
      this.controls.target.x = alignment.centerX;
      this.camera.position.x += alignment.centerOffset;
      this.controls.update();
      this.resize();
    }
    this.ruler.update({
      sheetWidthPX: widthPX,
      sheetHeightPX: heightPX,
      sheetWidthMM: widthMM,
      sheetHeightMM: heightMM,
      scale,
    });
  }

  focusObject(object: THREE.Object3D | null | undefined): boolean {
    if (!object?.isObject3D) return false;

    const bounds = new THREE.Box3().setFromObject(object);
    if (bounds.isEmpty()) return false;

    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const viewWidth = this.camera.right - this.camera.left;
    const viewHeight = this.camera.top - this.camera.bottom;
    const fitZoom = Math.min(
      viewWidth / Math.max(size.x * 1.8, 1),
      viewHeight / Math.max(size.y * 1.8, 1)
    );
    const cameraOffset = this.camera.position.clone().sub(this.controls.target);
    this.controls.target.copy(center);
    this.camera.position.copy(center).add(cameraOffset);
    this.camera.zoom = Math.max(0.1, Math.min(fitZoom, 100));
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.render();
    return true;
  }

  render(): void {
    this.renderLoop.render();
  }

  renderInCurrentFrame(): void {
    this.renderLoop.renderInCurrentFrame();
  }

  renderNow(): void {
    this.renderLoop.renderNow();
  }

  private requestRender = (): void => {
    this.render();
  };

  private handleInteractionStart = (): void => {
    this.renderLoop.interactionStarted();
  };

  private handleInteractionEnd = (): void => {
    this.renderLoop.interactionEnded();
  };

  async dispose(): Promise<void> {
    this.resizeObserver.disconnect();
    window.removeEventListener('resize', this.handleWindowResize);
    this.controls.dispose();
    this.renderLoop.dispose();
    this.ruler.dispose();
    this.sheetLayer.dispose();
    this.renderer.domElement.remove();
    await waitForGpuDisposals(this.renderer);
    await this.renderer.dispose();
  }
}
