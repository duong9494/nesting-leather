import { CommonModule } from '@angular/common';
import { Component, inject, NgZone, OnDestroy } from '@angular/core';
import { buildDynamicConfig, MAX_SHEET_HEIGHT_MM, MAX_SHEET_WIDTH_MM } from '../../../store/config-defaults';
import { ConfigStateService } from '../../../store/config-state.service';
import { ConfigFormService } from '../../../store/config-form.service';
import { CanvasCommandsBridgeService } from '../../../store/canvas-commands-bridge.service';
import { SidebarSectionTitleComponent } from '../../shared/components/sidebar-section-title/sidebar-section-title.component';
import { resizeSheetMask } from '../../../modules/sheet-mask';
import type {
  LeatherColorSamplePoint,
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
  sourcePreviewUrl: string | null = null;
  scanOutput: LeatherImageScanResult | null = null;
  previewUrl: string | null = null;
  referenceSamplePoint: LeatherColorSamplePoint | null = null;
  referenceMarkerPoint: LeatherColorSamplePoint | null = null;
  scanning = false;
  cameraStream: MediaStream | null = null;
  cameraStarting = false;
  cameraDevices: MediaDeviceInfo[] = [];
  selectedCameraId = '';
  cameraAlignment: LeatherCameraAlignment | null = null;
  referenceMode: LeatherReferenceMode = 'corner-markers';
  foregroundPolarity: LeatherForegroundPolarity = 'dark';
  referenceWidthMM = 1000;
  referenceHeightMM = 700;
  private disposed = false;
  private alignmentInterval: number | null = null;
  private alignmentCanvas: HTMLCanvasElement | null = null;
  private alignmentChecking = false;
  private alignmentGeneration = 0;

  get hasBoundary(): boolean {
    const config = this.configState.config();
    return Boolean(config.sheetMask || config.sheetMaskSource);
  }

  ngOnDestroy(): void {
    this.disposed = true;
    this.stopCamera();
    this.revokePreviewUrl();
    this.revokeSourcePreviewUrl();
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
    this.referenceSamplePoint = null;
    this.referenceMarkerPoint = null;
    this.revokePreviewUrl();
    this.revokeSourcePreviewUrl();
    if (this.selectedFile) {
      this.sourcePreviewUrl = URL.createObjectURL(this.selectedFile);
    }
    this.status = this.selectedFile
      ? 'Image selected. Processing will stay on this device.'
      : '';
  }

  setReferenceMode(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    if (value === 'corner-markers' || value === 'a4' || value === 'color-swatch') {
      this.referenceMode = value;
      this.scanOutput = null;
      this.referenceSamplePoint = null;
      this.referenceMarkerPoint = null;
    }
  }

  selectColorSample(event: MouseEvent): void {
    const image = event.currentTarget as HTMLImageElement;
    const bounds = image.getBoundingClientRect();
    if (!bounds.width || !bounds.height || !image.naturalWidth || !image.naturalHeight) return;
    const fitScale = Math.min(
      bounds.width / image.naturalWidth,
      bounds.height / image.naturalHeight
    );
    if (!(fitScale > 0)) return;
    const renderedWidth = image.naturalWidth * fitScale;
    const renderedHeight = image.naturalHeight * fitScale;
    const offsetX = (bounds.width - renderedWidth) / 2;
    const offsetY = (bounds.height - renderedHeight) / 2;
    const imageX = event.clientX - bounds.left - offsetX;
    const imageY = event.clientY - bounds.top - offsetY;
    if (imageX < 0 || imageX > renderedWidth ||
        imageY < 0 || imageY > renderedHeight) return;
    this.referenceSamplePoint = {
      x: imageX / renderedWidth,
      y: imageY / renderedHeight,
    };
    this.referenceMarkerPoint = {
      x: (offsetX + imageX) / bounds.width,
      y: (offsetY + imageY) / bounds.height,
    };
    this.scanOutput = null;
    this.status = 'Color sample selected. Run detection to calibrate from the 15 × 15 cm reference.';
  }

  setForegroundPolarity(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    if (value === 'dark' || value === 'light') {
      this.foregroundPolarity = value;
      this.scanOutput = null;
    }
  }

  setReferenceDimension(axis: 'width' | 'height', event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    if (!Number.isFinite(value) || value <= 0) return;
    if (axis === 'width') this.referenceWidthMM = value;
    else this.referenceHeightMM = value;
    this.scanOutput = null;
  }

  async scanLeather(): Promise<void> {
    if (!this.selectedFile || this.scanning) return;
    if (this.referenceMode === 'corner-markers' &&
        (!Number.isFinite(this.referenceWidthMM) || this.referenceWidthMM <= 0 ||
         !Number.isFinite(this.referenceHeightMM) || this.referenceHeightMM <= 0)) {
      this.status = 'Enter valid physical dimensions for the marker frame.';
      return;
    }
    if (this.referenceMode === 'color-swatch' && !this.referenceSamplePoint) {
      this.status = 'Click the solid-colored 15 × 15 cm reference in the photo first.';
      return;
    }
    let options: LeatherScanOptions;
    if (this.referenceMode === 'a4') {
      options = {
        referenceMode: 'a4',
        foregroundPolarity: this.foregroundPolarity,
      };
    } else if (this.referenceMode === 'color-swatch') {
      const samplePoint = this.referenceSamplePoint;
      if (!samplePoint) {
        this.status = 'Click the solid-colored 15 × 15 cm reference in the photo first.';
        return;
      }
      options = {
        referenceMode: 'color-swatch',
        samplePoint,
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
    const sheetMaskSource = {
      data: result.mask,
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
    this.status = `Leather boundary applied (${result.widthMM.toFixed(1)} × ` +
      `${result.heightMM.toFixed(1)} mm, ${result.areaMM2.toFixed(0)} mm²).`;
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

  private revokeSourcePreviewUrl(): void {
    if (!this.sourcePreviewUrl) return;
    URL.revokeObjectURL(this.sourcePreviewUrl);
    this.sourcePreviewUrl = null;
  }
}
