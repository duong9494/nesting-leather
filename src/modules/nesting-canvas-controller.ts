import {
  canReusePartRender,
  createDimensionMaterial,
  drawPart,
  setDxfPreviewVisibility,
} from '../utils/nesting-render-utils';
import {
  disposeObjectTreesAfterGpuWork,
  setRendererInteractionActive,
} from '../utils/three-render-utils';
import { clearGroup, renderSelection } from '../utils/canvas-render-helper';
import { resizeSheetMask } from './sheet-mask';
import type { Group, Object3D } from 'three';
import type { NestingCanvas } from '../ui-nesting-3d/nesting-canvas';
import type { ApplicationRuntimeState } from '../store/application-runtime-state';

interface GeometryVertex {
  x: number;
  y: number;
}

type RenderablePlacedPart = ApplicationRuntimeState['placedParts'][number] & {
  rawVertices: GeometryVertex[];
};

interface NestingCanvasControllerDependencies {
  state: ApplicationRuntimeState;
  setSelectedPieceCode(code: string): void;
  isNestingComplete(): boolean;
  nestingCanvas: NestingCanvas;
  selectionContent: Group;
}

function hasRenderableVertices(
  part: ApplicationRuntimeState['placedParts'][number]
): part is RenderablePlacedPart {
  const vertices = part['rawVertices'];
  return Array.isArray(vertices) && vertices.length >= 3;
}

export class NestingCanvasController {
  private readonly state: ApplicationRuntimeState;
  private readonly setSelectedPieceCode: NestingCanvasControllerDependencies['setSelectedPieceCode'];
  private readonly isNestingComplete: NestingCanvasControllerDependencies['isNestingComplete'];
  private readonly nestingCanvas: NestingCanvas;
  private readonly renderer: NestingCanvas['renderer'];
  private readonly selectionContent: Group;
  private readonly sceneContent: Group;
  private readonly camera: NestingCanvas['camera'];
  private readonly controls: NestingCanvas['controls'];

  constructor({
    state,
    setSelectedPieceCode,
    isNestingComplete,
    nestingCanvas,
    selectionContent,
  }: NestingCanvasControllerDependencies) {
    this.state = state;
    this.setSelectedPieceCode = setSelectedPieceCode;
    this.isNestingComplete = isNestingComplete;
    this.nestingCanvas = nestingCanvas;
    this.renderer = nestingCanvas.renderer;
    this.selectionContent = selectionContent;
    this.sceneContent = nestingCanvas.content;
    this.camera = nestingCanvas.camera;
    this.controls = nestingCanvas.controls;
  }

  updateDxfPreviewVisibility(): void {
    setDxfPreviewVisibility(
      this.sceneContent,
      this.isNestingComplete() && this.state.placedParts.length > 0
    );
  }

  renderScene(): void {
    const { state } = this;
    setRendererInteractionActive(this.renderer, true);
    const reusablePartGroups = new Map<unknown, Object3D>();
    for (const child of [...this.sceneContent.children]) {
      this.sceneContent.remove(child);
      const part = child.userData['part'];
      if (part) {
        const key = part['uid'] ?? part;
        const duplicate = reusablePartGroups.get(key);
        if (duplicate) disposeObjectTreesAfterGpuWork([duplicate], this.renderer);
        reusablePartGroups.set(key, child);
      } else {
        disposeObjectTreesAfterGpuWork([child], this.renderer);
      }
    }
    clearGroup(this.selectionContent, this.renderer);

    const { widthPX, heightPX } = state.config;
    if (widthPX <= 0 || heightPX <= 0) {
      disposeObjectTreesAfterGpuWork([...reusablePartGroups.values()], this.renderer);
      this.nestingCanvas.render();
      return;
    }

    const sheetMask = state.config.sheetMask || (
      state.config.sheetMaskSource
        ? resizeSheetMask(state.config.sheetMaskSource, widthPX, heightPX)
        : undefined
    );
    this.nestingCanvas.setSheetSize({
      widthPX,
      heightPX,
      widthMM: state.config.sheetWidthMM,
      heightMM: state.config.sheetHeightMM,
      scale: state.config.CURRENT_SCALE,
      sheetMask,
      sheetCount: state.placedParts.reduce(
        (count, part) => Math.max(count, (Number(part['sheetIndex']) || 0) + 1),
        1
      ),
    });

    state.placedParts.forEach((part) => {
      const key = part['uid'] ?? part;
      let reusablePartGroup: Object3D | null = reusablePartGroups.get(key) ?? null;
      reusablePartGroups.delete(key);
      if (!hasRenderableVertices(part)) {
        if (reusablePartGroup) {
          disposeObjectTreesAfterGpuWork([reusablePartGroup], this.renderer);
        }
        return;
      }
      if (reusablePartGroup && !canReusePartRender(part, state.config, reusablePartGroup)) {
        disposeObjectTreesAfterGpuWork([reusablePartGroup], this.renderer);
        reusablePartGroup = null;
      }
      drawPart(part, state.config, this.sceneContent, reusablePartGroup, this.renderer);
    });
    disposeObjectTreesAfterGpuWork([...reusablePartGroups.values()], this.renderer);
    this.updateDxfPreviewVisibility();
    renderSelection(state, this.selectionContent, createDimensionMaterial, this.renderer);
    this.nestingCanvas.render();
  }

  configureCamera(): void {
    const { widthPX, heightPX } = this.state.config;
    const max = Math.max(widthPX, heightPX, 1);
    this.camera.position.set(0, 0, max * 2.2);
    this.camera.zoom = 1;
    this.camera.near = 0.1;
    this.camera.far = max * 10;
    this.camera.updateProjectionMatrix();
    this.controls.target.set(0, 0, 0);
    this.controls.update();
    this.nestingCanvas.resize();
  }

  focusPiece(code: string): void {
    const piece = this.state.placedParts.find((part) =>
      String(part['handle'] || part['groupKey'] || part['code'] || '') === String(code)
    );
    if (!piece) return;

    this.setSelectedPieceCode(code);
    renderSelection(this.state, this.selectionContent, createDimensionMaterial, this.renderer);
    const partGroup = this.sceneContent.children.find((child) =>
      String(child.userData['part']?.['handle'] || child.userData['part']?.['groupKey'] ||
        child.userData['part']?.['code'] || '') === String(code)
    );
    if (!partGroup || !this.nestingCanvas.focusObject(partGroup)) this.nestingCanvas.render();
  }

  refreshScene(): void {
    this.renderScene();
  }
}
