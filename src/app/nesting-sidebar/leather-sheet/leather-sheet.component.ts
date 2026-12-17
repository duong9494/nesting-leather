import { CommonModule } from '@angular/common';
import { Component, inject, NgZone, OnDestroy } from '@angular/core';
import { buildDynamicConfig, MAX_SHEET_HEIGHT_MM, MAX_SHEET_WIDTH_MM } from '../../../store/config-defaults';
import { ConfigStateService } from '../../../store/config-state.service';
import { ConfigFormService } from '../../../store/config-form.service';
import { CanvasCommandsBridgeService } from '../../../store/canvas-commands-bridge.service';
import { SidebarSectionTitleComponent } from '../../shared/components/sidebar-section-title/sidebar-section-title.component';
import { resizeSheetMask } from '../../../modules/sheet-mask';
import type {
  LeatherForegroundPolarity,
  LeatherReferenceMode,
  LeatherCameraAlignment,
  LeatherScanOptions,
} from '../../../modules/leather-scan-processor';
import { inspectCornerMarkerAlignment } from '../../../modules/leather-scan-processor';
import {
  scanLeatherImage,
  type LeatherImageScanResult,
} from '../../../modules/leather-image-scan';
import { loadOpenCv } from '../../../modules/opencv-runtime';
import {
  excludeDefectRegionsFromMask,
  type LeatherDefectPoint,
} from '../../../modules/leather-defect-mask';

@Component({
  selector: 'cad-leather-sheet',
  standalone: true,
  templateUrl: './leather-sheet.component.html',
  styleUrl: '../nesting-sidebar-sections.css',
  imports: [CommonModule, SidebarSectionTitleComponent],
})
export class LeatherSheetComponent implements OnDestroy {
  readonly configState = inject(ConfigStateService);
  readonly configFormService = inject(ConfigFormService);
  private readonly canvasCommands = inject(CanvasCommandsBridgeService);
  private readonly ngZone = inject(NgZone);
  status = '';
  selectedFile: File | null = null;
  scanOutput: LeatherImageScanResult | null = null;
  previewUrl: string | null = null;
  scanning = false;
  cameraStream: MediaStream | null = null;
  cameraStarting = false;
  cameraDevices: MediaDeviceInfo[] = [];
  selectedCameraId = '';
  cameraAlignment: LeatherCameraAlignment | null = null;
  referenceMode: Exclude<LeatherReferenceMode, 'a4' | 'color-swatch'> = 'corner-markers';
  foregroundPolarity: LeatherForegroundPolarity = 'dark';
  defectRegions: LeatherDefectPoint[][] = [];
  activeDefectPoints: LeatherDefectPoint[] = [];
  defectDrawingEnabled = false;
  defectEditorOpen = false;
  defectZoom = 1;
  defectPanX = 0;
  defectPanY = 0;
  referenceWidthMM = 1000;
  referenceHeightMM = 700;
  private disposed = false;
  private alignmentInterval: number | null = null;
  private alignmentCanvas: HTMLCanvasElement | null = null;
  private alignmentChecking = false;
  private alignmentGeneration = 0;
  private panStart: {
    pointerId: number;
    startX: number;
    startY: number;
    panX: number;
    panY: number;
  } | null = null;

  get hasBoundary(): boolean {
    const config = this.configState.config();
    return Boolean(config.sheetMask || config.sheetMaskSource);
  }

  ngOnDestroy(): void {
    this.disposed = true;
    this.stopCamera();
    this.revokePreviewUrl();
  }

  onImageSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.stopCamera();
    this.selectImage(input.files?.[0] || null);
    input.value = '';
  }

  async openCamera(): Promise<void> {
    if (this.cameraStarting || this.cameraStream || this.scanning) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.status = 'Camera access is not available in this browser. Use HTTPS or localhost and choose an image file instead.';
      return;
    }

    this.cameraStarting = true;
    this.status = 'Requesting camera access...';
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: this.selectedCameraId
          ? { deviceId: { exact: this.selectedCameraId } }
          : { facingMode: { ideal: 'environment' } },
      });
      if (this.disposed) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      this.ngZone.run(() => {
        this.cameraStream = stream;
        this.selectedCameraId = stream.getVideoTracks()[0]?.getSettings().deviceId || '';
        this.cameraAlignment = {
          state: 'searching',
          message: 'Preparing the live marker alignment guide...',
          corners: null,
        };
        this.status = 'Camera ready. Position the leather and capture a photo.';
      });
      void this.refreshCameraDevices(stream);
    } catch (error) {
      if (this.disposed) return;
      const name = error instanceof Error ? error.name : '';
      this.ngZone.run(() => {
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          this.status = 'Camera access was denied. Allow camera permission in your browser and try again.';
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          this.status = 'No camera was found. Connect a camera or choose an image file instead.';
        } else if (name === 'NotReadableError' || name === 'TrackStartError') {
          this.status = 'The camera could not be started. It may already be in use by another app.';
        } else if (!window.isSecureContext) {
          this.status = 'Camera access requires a secure connection (HTTPS or localhost).';
        } else {
          this.status = error instanceof Error
            ? `Unable to open camera: ${error.message}`
            : 'Unable to open camera. Check browser permissions and try again.';
        }
      });
    } finally {
      if (!this.disposed) {
        this.ngZone.run(() => {
          this.cameraStarting = false;
        });
      }
    }
  }

  onCameraDeviceSelected(event: Event): void {
    const deviceId = (event.target as HTMLSelectElement).value;
    if (!deviceId || deviceId === this.selectedCameraId) return;
    this.selectedCameraId = deviceId;
    this.stopCamera();
    void this.openCamera();
  }

  startCameraAlignment(video: HTMLVideoElement): void {
    if (!this.cameraStream || this.alignmentInterval !== null) return;
    this.alignmentCanvas = document.createElement('canvas');
    this.ngZone.runOutsideAngular(() => {
      this.alignmentInterval = window.setInterval(() => {
        void this.checkCameraAlignment(video);
      }, 350);
    });
    void this.checkCameraAlignment(video);
  }

  captureCameraPhoto(video: HTMLVideoElement): void {
    if (!this.cameraStream || !video.videoWidth || !video.videoHeight) {
      this.status = 'Wait for the camera preview to appear before capturing.';
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext('2d');
    if (!context) {
      this.status = 'Could not capture the camera image. Please try again.';
      return;
    }
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (this.disposed) return;
      if (!blob) {
        this.status = 'Could not capture the camera image. Please try again.';
        return;
      }
      const file = new File([blob], `leather-camera-${Date.now()}.jpg`, {
        type: 'image/jpeg',
      });
      this.ngZone.run(() => {
        this.stopCamera();
        this.selectImage(file);
        this.status = 'Photo captured. Processing will stay on this device.';
      });
    }, 'image/jpeg', 0.92);
  }

  stopCamera(): void {
    this.stopCameraAlignment();
    this.cameraStream?.getTracks().forEach((track) => track.stop());
    this.cameraStream = null;
    this.cameraAlignment = null;
  }

  private async refreshCameraDevices(stream: MediaStream): Promise<void> {
    try {
      const devices = (await navigator.mediaDevices.enumerateDevices())
        .filter((device) => device.kind === 'videoinput');
      if (this.disposed || this.cameraStream !== stream) return;
      this.ngZone.run(() => {
        this.cameraDevices = devices;
      });
    } catch (error) {
      if (this.disposed || this.cameraStream !== stream) return;
      this.ngZone.run(() => {
        this.status = error instanceof Error
          ? `Camera is active, but the camera list could not be loaded: ${error.message}`
          : 'Camera is active, but the camera list could not be loaded.';
      });
    }
  }

  private async checkCameraAlignment(video: HTMLVideoElement): Promise<void> {
    if (!this.cameraStream || this.disposed || this.alignmentChecking ||
        !video.videoWidth || !video.videoHeight || !this.alignmentCanvas) return;
    const stream = this.cameraStream;
    const generation = this.alignmentGeneration;
    this.alignmentChecking = true;
    try {
      const maxFrameWidth = 640;
      const ratio = Math.min(1, maxFrameWidth / video.videoWidth);
      const width = Math.max(1, Math.round(video.videoWidth * ratio));
      const height = Math.max(1, Math.round(video.videoHeight * ratio));
      const canvas = this.alignmentCanvas;
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('Could not create the camera alignment preview.');
      context.drawImage(video, 0, 0, width, height);
      const frame = context.getImageData(0, 0, width, height);
      const { cv } = await loadOpenCv();
      if (this.disposed || this.cameraStream !== stream ||
          generation !== this.alignmentGeneration) return;
      const alignment = inspectCornerMarkerAlignment(cv, frame.data, width, height);
      this.ngZone.run(() => {
        this.cameraAlignment = alignment;
      });
    } catch (error) {
      if (this.disposed || this.cameraStream !== stream ||
          generation !== this.alignmentGeneration) return;
      this.stopCameraAlignment();
      this.ngZone.run(() => {
        this.cameraAlignment = {
          state: 'error',
          message: error instanceof Error
            ? `Live alignment guide unavailable: ${error.message}`
            : 'Live alignment guide unavailable. You can still capture the photo.',
          corners: null,
        };
      });
    } finally {
      if (generation === this.alignmentGeneration) this.alignmentChecking = false;
    }
  }

  private stopCameraAlignment(): void {
    this.alignmentGeneration += 1;
    if (this.alignmentInterval !== null) {
      window.clearInterval(this.alignmentInterval);
      this.alignmentInterval = null;
    }
    this.alignmentCanvas = null;
    this.alignmentChecking = false;
  }

  private selectImage(file: File | null): void {
    this.selectedFile = file;
    this.scanOutput = null;
    this.resetDefectRegions();
    this.revokePreviewUrl();
    this.status = this.selectedFile
      ? 'Image selected. Processing will stay on this device.'
      : '';
  }

  setReferenceMode(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    if (value === 'corner-markers' || value === 'square-reference') {
      this.referenceMode = value;
      this.scanOutput = null;
      this.resetDefectRegions();
    }
  }

  setForegroundPolarity(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    if (value === 'dark' || value === 'light') {
      this.foregroundPolarity = value;
      this.scanOutput = null;
      this.resetDefectRegions();
    }
  }

  setReferenceDimension(axis: 'width' | 'height', event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    if (!Number.isFinite(value) || value <= 0) return;
    if (axis === 'width') this.referenceWidthMM = value;
    else this.referenceHeightMM = value;
    this.scanOutput = null;
    this.resetDefectRegions();
  }

  startDefectRegion(): void {
    if (!this.scanOutput) return;
    this.activeDefectPoints = [];
    this.defectDrawingEnabled = true;
    this.defectEditorOpen = true;
    this.resetDefectView();
    this.status = 'Tap or click the leather image to add points around a defect.';
  }

  cancelDefectRegion(): void {
    this.activeDefectPoints = [];
  }

  closeDefectEditor(): void {
    this.activeDefectPoints = [];
    this.defectDrawingEnabled = false;
    this.defectEditorOpen = false;
    this.panStart = null;
  }

  setDefectTool(tool: 'draw' | 'pan'): void {
    this.defectDrawingEnabled = tool === 'draw';
    this.panStart = null;
  }

  toSvgPoints(points: LeatherDefectPoint[]): string {
    return points.map(({ x, y }) => `${x},${y}`).join(' ');
  }

  get defectViewTransform(): string {
    return `translate(${this.defectPanX} ${this.defectPanY}) scale(${this.defectZoom})`;
  }

  get defectPointRadius(): number {
    const shortestEdge = Math.min(
      this.scanOutput?.previewWidth || 0,
      this.scanOutput?.previewHeight || 0
    );
    return Math.max(12, shortestEdge * 0.018);
  }

  addDefectPoint(event: MouseEvent): void {
    if (!this.defectDrawingEnabled || !this.scanOutput) return;
    const svg = event.currentTarget as SVGSVGElement;
    const viewPoint = this.toSvgPoint(event, svg);
    if (!viewPoint) return;
    const imagePoint = {
      x: (viewPoint.x - this.defectPanX) / this.defectZoom,
      y: (viewPoint.y - this.defectPanY) / this.defectZoom,
    };
    if (imagePoint.x < 0 || imagePoint.y < 0 ||
        imagePoint.x > this.scanOutput.previewWidth ||
        imagePoint.y > this.scanOutput.previewHeight) return;
    this.activeDefectPoints = [...this.activeDefectPoints, imagePoint];
  }

  zoomIn(): void {
    this.zoomDefectView(this.defectZoom * 1.25);
  }

  zoomOut(): void {
    this.zoomDefectView(this.defectZoom / 1.25);
  }

  resetDefectView(): void {
    this.defectZoom = 1;
    this.defectPanX = 0;
    this.defectPanY = 0;
  }

  onDefectZoomWheel(event: WheelEvent): void {
    event.preventDefault();
    const svg = event.currentTarget as SVGSVGElement;
    const point = this.toSvgPoint(event, svg);
    if (!point) return;
    this.zoomDefectView(
      this.defectZoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15),
      point.x,
      point.y
    );
  }

  startPanning(event: PointerEvent): void {
    if (this.defectDrawingEnabled) return;
    const svg = event.currentTarget as SVGSVGElement;
    const point = this.toSvgPoint(event, svg);
    if (!point) return;
    event.preventDefault();
    svg.setPointerCapture(event.pointerId);
    this.panStart = {
      pointerId: event.pointerId,
      startX: point.x,
      startY: point.y,
      panX: this.defectPanX,
      panY: this.defectPanY,
    };
  }

  panImage(event: PointerEvent): void {
    if (!this.panStart || event.pointerId !== this.panStart.pointerId) return;
    const svg = event.currentTarget as SVGSVGElement;
    const point = this.toSvgPoint(event, svg);
    if (!point) return;
    this.defectPanX = this.panStart.panX + point.x - this.panStart.startX;
    this.defectPanY = this.panStart.panY + point.y - this.panStart.startY;
  }

  stopPanning(event: PointerEvent): void {
    if (!this.panStart || event.pointerId !== this.panStart.pointerId) return;
    const svg = event.currentTarget as SVGSVGElement;
    if (svg.hasPointerCapture(event.pointerId)) svg.releasePointerCapture(event.pointerId);
    this.panStart = null;
  }

  finishDefectRegion(): void {
    if (this.activeDefectPoints.length < 3) {
      this.status = 'Add at least three points to finish a defect region.';
      return;
    }
    this.defectRegions = [...this.defectRegions, this.activeDefectPoints];
    this.activeDefectPoints = [];
    this.status = `${this.defectRegions.length} defect region(s) marked. They will be excluded from nesting.`;
  }

  undoDefectPoint(): void {
    this.activeDefectPoints = this.activeDefectPoints.slice(0, -1);
  }

  undoDefectRegion(): void {
    this.defectRegions = this.defectRegions.slice(0, -1);
  }

  clearDefectRegions(): void {
    this.defectRegions = [];
    this.activeDefectPoints = [];
    this.status = 'Defect regions cleared.';
  }

  async scanLeather(): Promise<void> {
    if (!this.selectedFile || this.scanning) return;
    if (this.referenceMode === 'corner-markers' &&
        (!Number.isFinite(this.referenceWidthMM) || this.referenceWidthMM <= 0 ||
         !Number.isFinite(this.referenceHeightMM) || this.referenceHeightMM <= 0)) {
      this.status = 'Enter valid physical dimensions for the marker frame.';
      return;
    }
    let options: LeatherScanOptions;
    if (this.referenceMode === 'square-reference') {
      options = {
        referenceMode: 'square-reference',
        foregroundPolarity: this.foregroundPolarity,
      };
    } else {
      options = {
        referenceMode: 'corner-markers',
        referenceWidthMM: this.referenceWidthMM,
        referenceHeightMM: this.referenceHeightMM,
        foregroundPolarity: this.foregroundPolarity,
      };
    }

    this.scanning = true;
    this.scanOutput = null;
    this.resetDefectRegions();
    this.status = 'Preparing local image processing...';
    try {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      const output = await scanLeatherImage(this.selectedFile, options, (message) => {
        this.ngZone.run(() => {
          this.status = message;
        });
      });
      if (this.disposed) return;
      this.ngZone.run(() => {
        this.scanOutput = output;
        this.replacePreviewUrl(output.preview);
        this.status = `Outline detected: ${output.widthMM.toFixed(1)} × ` +
          `${output.heightMM.toFixed(1)} mm. Review the preview before applying.`;
      });
    } catch (error) {
      if (this.disposed) return;
      this.ngZone.run(() => {
        this.status = error instanceof Error
          ? error.message
          : 'OpenCV could not process this image.';
      });
    } finally {
      if (!this.disposed) {
        this.ngZone.run(() => {
          this.scanning = false;
        });
      }
    }
  }

  applyDetectedBoundary(): void {
    const result = this.scanOutput;
    if (!result) return;
    if (this.defectEditorOpen) {
      this.status = 'Close the defect editor before applying the scanned boundary.';
      return;
    }
    if (!this.configFormService.ready()) {
      this.status = 'Wait for the nesting controls to finish initializing.';
      return;
    }
    if (result.widthMM > MAX_SHEET_WIDTH_MM ||
        result.heightMM > MAX_SHEET_HEIGHT_MM ||
        result.widthMM < 1 ||
        result.heightMM < 1) {
      this.status = 'The detected hide exceeds the supported sheet dimensions. Rotate the photo or adjust the reference frame.';
      return;
    }

    const current = this.configState.config();
    const nextConfig = buildDynamicConfig(result.widthMM, result.heightMM);
    const maskRegions = this.defectRegions.map((region) =>
      region.map(({ x, y }) => ({
        x: x - result.maskOffsetX,
        y: y - result.maskOffsetY,
      }))
    );
    const maskData = excludeDefectRegionsFromMask(
      result.mask,
      result.maskWidth,
      result.maskHeight,
      maskRegions
    );
    const originalPixelCount = result.mask.reduce((total, pixel) => total + (pixel ? 1 : 0), 0);
    const usablePixelCount = maskData.reduce((total, pixel) => total + (pixel ? 1 : 0), 0);
    if (usablePixelCount === 0) {
      this.status = 'Every detected leather pixel is marked as defective. Clear or adjust the defect regions before applying.';
      return;
    }
    const usableAreaMM2 = originalPixelCount > 0
      ? result.areaMM2 * usablePixelCount / originalPixelCount
      : 0;
    const sheetMaskSource = {
      data: maskData,
      width: result.maskWidth,
      height: result.maskHeight,
      widthMM: result.widthMM,
      heightMM: result.heightMM,
      pixelsPerMM: result.pixelsPerMM,
    };
    nextConfig.GA = { ...current.GA };
    nextConfig.paddingMM = current.paddingMM;
    nextConfig.paddingPX = Math.max(
      1,
      Math.ceil(current.paddingMM * nextConfig.CURRENT_SCALE)
    );
    nextConfig.sheetMaskSource = sheetMaskSource;
    nextConfig.sheetMask = resizeSheetMask(
      sheetMaskSource,
      nextConfig.widthPX,
      nextConfig.heightPX
    );
    this.configState.setConfig(nextConfig);
    this.canvasCommands.dispatch({ type: 'refresh-sheet' });
    const excludedCount = originalPixelCount - usablePixelCount;
    this.status = `Leather boundary applied (${result.widthMM.toFixed(1)} × ` +
      `${result.heightMM.toFixed(1)} mm, ${usableAreaMM2.toFixed(0)} mm²` +
      `${excludedCount > 0 ? `, ${excludedCount} defect pixels excluded` : ''}).`;
  }

  clearLeather(): void {
    if (!this.configFormService.ready()) {
      this.status = 'Wait for the nesting controls to finish initializing.';
      return;
    }

    const current = this.configState.config();
    if (!current.sheetMask && !current.sheetMaskSource) {
      this.status = 'No mobile leather boundary is currently applied.';
      return;
    }

    this.configState.setConfig({
      ...current,
      sheetMask: undefined,
      sheetMaskSource: undefined,
    });
    this.canvasCommands.dispatch({ type: 'refresh-sheet' });
    this.status = 'Leather boundary cleared. Nesting uses the rectangular sheet.';
  }

  private replacePreviewUrl(blob: Blob): void {
    this.revokePreviewUrl();
    this.previewUrl = URL.createObjectURL(blob);
  }

  private revokePreviewUrl(): void {
    if (!this.previewUrl) return;
    URL.revokeObjectURL(this.previewUrl);
    this.previewUrl = null;
  }

  private resetDefectRegions(): void {
    this.defectRegions = [];
    this.activeDefectPoints = [];
    this.defectDrawingEnabled = false;
    this.defectEditorOpen = false;
    this.resetDefectView();
    this.panStart = null;
  }

  private zoomDefectView(nextZoom: number, anchorX?: number, anchorY?: number): void {
    const zoom = Math.max(1, Math.min(8, nextZoom));
    if (zoom === 1) {
      this.resetDefectView();
      return;
    }
    const centerX = anchorX ?? (this.scanOutput?.previewWidth || 0) / 2;
    const centerY = anchorY ?? (this.scanOutput?.previewHeight || 0) / 2;
    const imageX = (centerX - this.defectPanX) / this.defectZoom;
    const imageY = (centerY - this.defectPanY) / this.defectZoom;
    this.defectZoom = zoom;
    this.defectPanX = centerX - imageX * zoom;
    this.defectPanY = centerY - imageY * zoom;
  }

  private toSvgPoint(
    event: MouseEvent | PointerEvent | WheelEvent,
    svg: SVGSVGElement
  ): DOMPoint | null {
    const matrix = svg.getScreenCTM();
    if (!matrix) return null;
    const pointer = svg.createSVGPoint();
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    return pointer.matrixTransform(matrix.inverse());
  }

}
