import * as THREE from 'three';
import { NestingCanvasController } from './nesting-canvas-controller';
import type { NestingCanvas } from '../ui-nesting-3d/nesting-canvas';
import type { NestingControlsStateService } from '../store/nesting-controls-state.service';
import type { PartSelectionStateService } from '../store/part-selection-state.service';
import type { ApplicationRuntimeState } from '../store/application-runtime-state';

interface ApplicationCanvasRuntimeDependencies {
  nestingCanvas: NestingCanvas;
  state: ApplicationRuntimeState;
  nestingControlsState: Pick<NestingControlsStateService, 'nestingComplete'>;
  partSelectionState: Pick<PartSelectionStateService, 'selectPiece'>;
}

export function createApplicationCanvasRuntime({
  nestingCanvas,
  state,
  nestingControlsState,
  partSelectionState,
}: ApplicationCanvasRuntimeDependencies) {
  const { scene } = nestingCanvas;
  const selectionContent = new THREE.Group();
  scene.add(selectionContent);

  const controller = new NestingCanvasController({
    state,
    setSelectedPieceCode: (code) => partSelectionState.selectPiece(code),
    isNestingComplete: () => nestingControlsState.nestingComplete(),
    nestingCanvas,
    selectionContent,
  });

  return {
    renderScene: () => controller.renderScene(),
    configureCamera: () => controller.configureCamera(),
    focusNestingPiece: (code: string) => controller.focusPiece(code),
    refreshScene: () => controller.refreshScene(),
  };
}
