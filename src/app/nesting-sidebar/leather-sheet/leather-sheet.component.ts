import { CommonModule } from '@angular/common';
import { Component, inject, NgZone, OnDestroy } from '@angular/core';
import { buildDynamicConfig, MAX_SHEET_HEIGHT_MM, MAX_SHEET_WIDTH_MM } from '../../../store/config-defaults';
import { ConfigStateService } from '../../../store/config-state.service';
import { ConfigFormService } from '../../../store/config-form.service';
import { CanvasCommandsBridgeService } from '../../../store/canvas-commands-bridge.service';
import { SidebarSectionTitleComponent } from '../../shared/components/sidebar-section-title/sidebar-section-title.component';
import { LeatherCameraComponent } from './leather-camera.component';
import { resizeSheetMask } from '../../../modules/sheet-mask';
import type {
  LeatherForegroundPolarity,
  LeatherReferenceMode,
  LeatherScanOptions,
} from '../../../modules/leather-scan-processor';
import {
  scanLeatherImage,
  type LeatherImageScanResult,
} from '../../../modules/leather-image-scan';
import {
  excludeDefectRegionsFromMask,
  type LeatherDefectPoint,
} from '../../../modules/leather-defect-mask';

@Component({
  selector: 'cad-leather-sheet',
  standalone: true,
  templateUrl: './leather-sheet.component.html',
  styleUrl: '../nesting-sidebar-sections.css',
  imports: [CommonModule, SidebarSectionTitleComponent, LeatherCameraComponent],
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
  cameraActive = false;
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
  private panStart: {
    pointerId: number;
    startX: number;
    startY: number;
    panX: number;
    panY: number;
  } | null = null;
  private disposed = false;

  get hasBoundary(): boolean {
    const config = this.configState.config();
    return Boolean(config.sheetMask || config.sheetMaskSource);
  }

  ngOnDestroy(): void {
    this.disposed = true;
    this.revokePreviewUrl();
  }

  onImageSelected(file: File | null): void {
    this.selectImage(file);
  }

  onCameraStatus(message: string): void {
    this.status = message;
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
    const calibratedPixelScale = result.pixelsPerMM !== undefined &&
      result.maskWidth === Math.ceil(result.widthMM * result.pixelsPerMM) &&
      result.maskHeight === Math.ceil(result.heightMM * result.pixelsPerMM)
      ? result.pixelsPerMM
      : undefined;
    const sheetMaskSource = {
      data: maskData,
      width: result.maskWidth,
      height: result.maskHeight,
      widthMM: result.widthMM,
      heightMM: result.heightMM,
      ...(calibratedPixelScale !== undefined
        ? { pixelsPerMM: calibratedPixelScale }
        : {}),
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
