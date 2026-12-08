import { Component, effect, inject, OnDestroy } from '@angular/core';
import { ConfigStateService } from '../../../store/config-state.service';
import { ConfigFormService } from '../../../store/config-form.service';
import {
  segmentLargestForeground,
  type BinarySheetMaskSource,
} from '../../../modules/sheet-mask';
import { SidebarSectionTitleComponent } from '../../shared/components/sidebar-section-title/sidebar-section-title.component';

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_IMAGE_EDGE = 1200;
const BACKGROUND_COLOR_TOLERANCE = 48;

@Component({
  selector: 'cad-leather-sheet',
  standalone: true,
  templateUrl: './leather-sheet.component.html',
  styleUrl: '../nesting-sidebar-sections.css',
  imports: [SidebarSectionTitleComponent],
})
export class LeatherSheetComponent implements OnDestroy {
  readonly configState = inject(ConfigStateService);
  readonly configFormService = inject(ConfigFormService);
  widthM = this.configState.config().sheetWidthMM / 1000;
  lengthM = this.configState.config().sheetHeightMM / 1000;
  originalPreview = '';
  maskPreview = '';
  boundingBoxRatio: number | null = null;
  status = '';

  private imagePixels: ImageData | null = null;
  private maskSource: BinarySheetMaskSource | null = null;
  private originalObjectUrl = '';

  constructor() {
    effect(() => {
      const config = this.configState.config();
      if (!this.maskSource || this.maskApplied) {
        this.widthM = config.sheetWidthMM / 1000;
        this.lengthM = config.sheetHeightMM / 1000;
      }
    });
  }

  get maskApplied(): boolean {
    return this.maskSource !== null &&
      this.configState.config().sheetMaskSource === this.maskSource;
  }

  get suggestedLengthM(): number | null {
    const width = Number(this.widthM);
    if (this.boundingBoxRatio === null || !Number.isFinite(width) || width <= 0) return null;
    const length = width / this.boundingBoxRatio;
    return Number.isFinite(length) ? Number(length.toFixed(2)) : null;
  }

  get canApplyRatioSuggestion(): boolean {
    const length = this.suggestedLengthM;
    return length !== null && length >= 0.1 && length <= 100;
  }

  async onFileSelected(event: Event): Promise<void> {
    const input = event.currentTarget;
    if (!(input instanceof HTMLInputElement) || input.type !== 'file') return;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (!this.configFormService.ready()) {
      this.status = 'Wait for the nesting controls to finish initializing.';
      return;
    }
    if (!file.type.startsWith('image/')) {
      this.status = 'Choose a supported image file.';
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      this.status = 'Image is too large. Choose a file smaller than 20 MB.';
      return;
    }

    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(file);
      const ratio = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * ratio));
      const height = Math.max(1, Math.round(bitmap.height * ratio));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('Could not read the selected image.');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, width, height);
      context.drawImage(bitmap, 0, 0, width, height);
      this.imagePixels = context.getImageData(0, 0, width, height);
      this.revokeOriginalPreview();
      this.originalObjectUrl = URL.createObjectURL(file);
      this.originalPreview = this.originalObjectUrl;
      this.maskSource = null;
      this.maskPreview = '';
      this.boundingBoxRatio = null;
      this.clearAppliedMask();
      this.detectMask();
    } catch (error) {
      this.status = `Image processing failed: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      bitmap?.close();
    }
  }

  onDimensionsChange(): void {
    const width = Number(this.widthM);
    const height = Number(this.lengthM);
    if (!Number.isFinite(width) || width < 0.1 || width > 100 ||
        !Number.isFinite(height) || height < 0.1 || height > 100) {
      this.status = 'Enter width and length between 0.1 m and 100 m.';
      return;
    }
    if (!this.configFormService.ready()) {
      this.status = 'Wait for the nesting controls to finish initializing.';
      return;
    }
    if (this.maskApplied) {
      this.updateConfigDimensions(width, height);
    } else if (this.maskSource) {
      this.status = 'Dimensions updated. Apply the detected boundary when ready.';
    }
  }

  onWidthChange(event: Event): void {
    this.widthM = Number((event.currentTarget as HTMLInputElement).value);
    this.onDimensionsChange();
  }

  onLengthChange(event: Event): void {
    this.lengthM = Number((event.currentTarget as HTMLInputElement).value);
    this.onDimensionsChange();
  }

  applyRatioSuggestion(): void {
    const suggestedLength = this.suggestedLengthM;
    if (suggestedLength === null || !this.canApplyRatioSuggestion) {
      this.status = 'The suggested length must be between 0.1 m and 100 m.';
      return;
    }
    this.lengthM = suggestedLength;
    this.onDimensionsChange();
  }

  applyDetectedMask(): void {
    if (!this.maskSource) return;
    if (!this.configFormService.ready()) {
      this.status = 'Wait for the nesting controls to finish initializing.';
      return;
    }
    const width = Number(this.widthM);
    const height = Number(this.lengthM);
    if (!Number.isFinite(width) || width < 0.1 || width > 100 ||
        !Number.isFinite(height) || height < 0.1 || height > 100) {
      this.status = 'Enter width and length between 0.1 m and 100 m.';
      return;
    }
    this.configState.setConfig({
      ...this.configState.config(),
      sheetMaskSource: this.maskSource,
    });
    this.updateConfigDimensions(width, height);
  }

  clearLeather(): void {
    if (!this.configFormService.ready()) {
      this.status = 'Wait for the nesting controls to finish initializing.';
      return;
    }
    this.maskSource = null;
    this.maskPreview = '';
    this.boundingBoxRatio = null;
    this.imagePixels = null;
    this.revokeOriginalPreview();
    const current = this.configState.config();
    this.configState.setConfig({
      ...current,
      sheetMask: undefined,
      sheetMaskSource: undefined,
    });
    this.widthM = current.sheetWidthMM / 1000;
    this.lengthM = current.sheetHeightMM / 1000;
    this.updateConfigDimensions(current.sheetWidthMM / 1000, current.sheetHeightMM / 1000);
    this.status = 'Leather boundary cleared. Nesting uses the rectangular sheet.';
  }

  ngOnDestroy(): void {
    this.revokeOriginalPreview();
  }

  private detectMask(): void {
    if (!this.imagePixels) return;
    try {
      const source = segmentLargestForeground(
        this.imagePixels.data,
        this.imagePixels.width,
        this.imagePixels.height,
        BACKGROUND_COLOR_TOLERANCE
      );
      if (!source) {
        this.maskSource = null;
        this.maskPreview = '';
        this.boundingBoxRatio = null;
        this.status = 'No leather boundary detected. Use a clearer photo with stronger contrast.';
        return;
      }

      const previewCanvas = document.createElement('canvas');
      previewCanvas.width = source.width;
      previewCanvas.height = source.height;
      const previewContext = previewCanvas.getContext('2d');
      if (!previewContext) throw new Error('Could not create the mask preview.');
      const preview = previewContext.createImageData(source.width, source.height);
      for (let index = 0; index < source.data.length; index += 1) {
        if (source.data[index]) {
          const offset = index * 4;
          preview.data[offset] = 87;
          preview.data[offset + 1] = 147;
          preview.data[offset + 2] = 63;
          preview.data[offset + 3] = 255;
        }
      }
      previewContext.putImageData(preview, 0, 0);
      this.maskPreview = previewCanvas.toDataURL();
      this.maskSource = source;
      this.boundingBoxRatio = source.width / source.height;
      this.status = `Detected hide shape (${source.width} × ${source.height} image pixels). Applying it to the nesting area.`;
      this.applyDetectedMask();
    } catch (error) {
      this.maskSource = null;
      this.maskPreview = '';
      this.status = `Boundary detection failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  private updateConfigDimensions(widthM: number, lengthM: number): void {
    const current = this.configState.config();
    this.configFormService.update('sheetWidth', {
      width: widthM,
      height: lengthM,
      generations: current.GA.GENERATIONS,
      population: current.GA.POPULATION_SIZE,
      mutation: current.GA.MUTATION_RATE,
      padding: current.paddingMM,
    });
    if (this.maskSource) {
      const excludedRegions = this.maskSource.excludedRegionCount || 0;
      const defectStatus = excludedRegions > 0
        ? ` ${excludedRegions} #ED1C24-marked defect area${excludedRegions === 1 ? '' : 's'} excluded.`
        : ' No closed, uniform #ED1C24 defect outline was detected.';
      this.status = `Leather shape calculated: ${widthM.toFixed(2)} × ${lengthM.toFixed(2)} m.${defectStatus} Nesting is constrained to the detected boundary.`;
    }
  }

  private clearAppliedMask(): void {
    const current = this.configState.config();
    if (!current.sheetMask && !current.sheetMaskSource) return;
    this.configState.setConfig({
      ...current,
      sheetMask: undefined,
      sheetMaskSource: undefined,
    });
  }

  private revokeOriginalPreview(): void {
    if (this.originalObjectUrl) URL.revokeObjectURL(this.originalObjectUrl);
    this.originalObjectUrl = '';
    this.originalPreview = '';
  }
}
