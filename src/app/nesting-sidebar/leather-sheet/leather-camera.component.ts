import { CommonModule } from '@angular/common';
import { Component, EventEmitter, inject, Input, NgZone, OnDestroy, Output } from '@angular/core';
import type { LeatherCameraAlignment } from '../../../modules/leather-scan-processor';
import { inspectCornerMarkerAlignment } from '../../../modules/leather-scan-processor';
import { loadOpenCv } from '../../../modules/opencv-runtime';

@Component({
  selector: 'cad-leather-camera',
  standalone: true,
  templateUrl: './leather-camera.component.html',
  styleUrl: '../nesting-sidebar-sections.css',
  imports: [CommonModule],
})
export class LeatherCameraComponent implements OnDestroy {
  @Input() disabled = false;
  @Output() readonly imageSelected = new EventEmitter<File | null>();
  @Output() readonly cameraActiveChange = new EventEmitter<boolean>();
  @Output() readonly statusChange = new EventEmitter<string>();

  private readonly ngZone = inject(NgZone);
  cameraStream: MediaStream | null = null;
  cameraStarting = false;
  cameraDevices: MediaDeviceInfo[] = [];
  selectedCameraId = '';
  cameraAlignment: LeatherCameraAlignment | null = null;
  private disposed = false;
  private alignmentInterval: number | null = null;
  private alignmentCanvas: HTMLCanvasElement | null = null;
  private alignmentChecking = false;
  private alignmentGeneration = 0;

  ngOnDestroy(): void {
    this.disposed = true;
    this.stopCamera();
  }

  onImageSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.stopCamera();
    this.imageSelected.emit(input.files?.[0] || null);
    input.value = '';
  }

  async openCamera(): Promise<void> {
    if (this.disabled || this.cameraStarting || this.cameraStream) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.statusChange.emit(
        'Camera access is not available in this browser. Use HTTPS or localhost and choose an image file instead.'
      );
      return;
    }

    this.cameraStarting = true;
    this.statusChange.emit('Requesting camera access...');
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
        this.cameraActiveChange.emit(true);
        this.cameraAlignment = {
          state: 'searching',
          message: 'Preparing the live marker alignment guide...',
          corners: null,
        };
        this.statusChange.emit('Camera ready. Position the leather and capture a photo.');
      });
      void this.refreshCameraDevices(stream);
    } catch (error) {
      if (this.disposed) return;
      const name = error instanceof Error ? error.name : '';
      this.ngZone.run(() => {
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          this.statusChange.emit(
            'Camera access was denied. Allow camera permission in your browser and try again.'
          );
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          this.statusChange.emit('No camera was found. Connect a camera or choose an image file instead.');
        } else if (name === 'NotReadableError' || name === 'TrackStartError') {
          this.statusChange.emit(
            'The camera could not be started. It may already be in use by another app.'
          );
        } else if (!window.isSecureContext) {
          this.statusChange.emit('Camera access requires a secure connection (HTTPS or localhost).');
        } else {
          this.statusChange.emit(error instanceof Error
            ? `Unable to open camera: ${error.message}`
            : 'Unable to open camera. Check browser permissions and try again.');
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
      this.statusChange.emit('Wait for the camera preview to appear before capturing.');
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext('2d');
    if (!context) {
      this.statusChange.emit('Could not capture the camera image. Please try again.');
      return;
    }
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (this.disposed) return;
      if (!blob) {
        this.statusChange.emit('Could not capture the camera image. Please try again.');
        return;
      }
      const file = new File([blob], `leather-camera-${Date.now()}.jpg`, {
        type: 'image/jpeg',
      });
      this.ngZone.run(() => {
        this.stopCamera();
        this.imageSelected.emit(file);
        this.statusChange.emit('Photo captured. Processing will stay on this device.');
      });
    }, 'image/jpeg', 0.92);
  }

  stopCamera(): void {
    const wasActive = this.cameraStream !== null;
    this.stopCameraAlignment();
    this.cameraStream?.getTracks().forEach((track) => track.stop());
    this.cameraStream = null;
    this.cameraAlignment = null;
    if (wasActive) this.cameraActiveChange.emit(false);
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
        this.statusChange.emit(error instanceof Error
          ? `Camera is active, but the camera list could not be loaded: ${error.message}`
          : 'Camera is active, but the camera list could not be loaded.');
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
}