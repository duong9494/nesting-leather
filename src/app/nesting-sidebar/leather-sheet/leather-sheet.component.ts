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
  LeatherScanOptions,
} from '../../../modules/leather-scan-processor';
import {
  scanLeatherImage,
  type LeatherImageScanResult,
} from '../../../modules/leather-image-scan';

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
  referenceMode: LeatherReferenceMode = 'corner-markers';
  foregroundPolarity: LeatherForegroundPolarity = 'dark';
  referenceWidthMM = 1000;
  referenceHeightMM = 700;
  private disposed = false;

  get hasBoundary(): boolean {
    const config = this.configState.config();
    return Boolean(config.sheetMask || config.sheetMaskSource);
  }

  ngOnDestroy(): void {
    this.disposed = true;
    this.revokePreviewUrl();
    this.revokeSourcePreviewUrl();
  }

  onImageSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.selectedFile = input.files?.[0] || null;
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
    input.value = '';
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
