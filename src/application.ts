import { NestingWorkerManager } from './modules/nesting-worker-manager';
import { DxfExportWorkflow } from './modules/dxf-export-workflow';
import { getActiveEntities } from './modules/nesting-data-provider';
import { NestingWorkflowController } from './modules/nesting-workflow-controller';
import { setupApplicationEvents } from './modules/main-event-orchestrator';
import { createApplicationCanvasRuntime } from './modules/application-canvas-runtime';
import { setupApplicationCommandBindings } from './modules/application-command-bindings';
import type { NestingConfig } from './store/config-defaults';
import type { ApplicationDependencies } from './store/application-dependencies';
import type { ApplicationRuntimeState } from './store/application-runtime-state';

export type ApplicationDisposer = () => void;

export async function startApplication(
  dependencies: ApplicationDependencies
): Promise<ApplicationDisposer> {
  const {
    canvas: nestingCanvas,
    state: applicationState,
    commands,
    workers,
  } = dependencies;
  const {
    config: configState,
    status: statusState,
    nestingControls: nestingControlsState,
    partLibrary: partLibraryState,
    partSelection: partSelectionState,
    nestingRun: nestingRunState,
  } = applicationState;
  const {
    configForm: configFormCommandsBridge,
    canvas: canvasCommandsBridge,
    cadUpload: cadUploadCommandsBridge,
    nesting: nestingCommandsBridge,
    partLibrary: partLibraryCommandsBridge,
  } = commands;

  const state: ApplicationRuntimeState = {
    get config() { return configState.config(); },
    set config(config) { configState.setConfig(config); },
    get pieces() { return partLibraryState.pieces(); },
    get materials() { return partLibraryState.materials(); },
    get selectedMaterial() { return partLibraryState.selectedMaterial(); },
    get quantities() { return partLibraryState.quantities(); },
    get includedPieceCodes() { return partLibraryState.includedPieceCodes(); },
    get selectedPieceCode() { return partSelectionState.selectedPieceCode(); },
    placedParts: [],
    worker: null,
    discardWorkerResult: false,
    restartAfterWorker: false,
    stopRequested: false,
    activeRunConfig: null,
  };

  const canvasRuntime = createApplicationCanvasRuntime({
    nestingCanvas,
    state,
    nestingControlsState,
    partSelectionState,
  });
  const {
    renderScene,
    configureCamera,
    focusNestingPiece,
    refreshScene,
  } = canvasRuntime;

  const workerManager = new NestingWorkerManager(state, {
    setLastAlgorithm: (algorithm) => nestingRunState.setLastAlgorithm(algorithm),
    setNestingComplete: (complete) => nestingControlsState.setNestingComplete(complete),
    setNestingResultAvailable: (available) =>
      nestingControlsState.setNestingResultAvailable(available),
    setNestingWorkerRunning: (running) =>
      nestingControlsState.setNestingWorkerRunning(running),
    setNestingEngineStarted: (summary) => statusState.setNestingEngineStarted(summary),
    setNestingProgress: (summary) => statusState.setNestingProgress(summary),
    setNestingStopped: () => statusState.setNestingStopped(),
    setNestingCompletion: (summary) => statusState.setNestingCompletion(summary),
    renderScene,
    updateStatus,
    refreshScene,
    clearNestingResult,
    startNestingWorkflow,
    applyWorkerSheetConfig,
    nestingCanvas,
  });
  const dxfExportWorkflow = new DxfExportWorkflow(state, {
    createWorker: workers.createDxfExportWorker,
    isDisabled: () => nestingControlsState.exportDisabled(),
    updateStatus,
  });
  const nestingWorkflowController = new NestingWorkflowController({
    state,
    nestingControlsState,
    nestingRunState,
    workerManager,
    getActiveEntities: () => getActiveEntities(state),
    clearNestingResult,
    setNestingStarting: () => statusState.setNestingStarting(),
    updateStatus,
    createNestingWorker: workers.createNestingWorker,
  });

  function updateStatus(message: string): void {
    statusState.setNestingMessage(message);
  }

  function applyWorkerSheetConfig(config: NestingConfig): void {
    const previousConfig = state.config;
    state.config = { ...config, GA: { ...previousConfig.GA } };
    configureCamera();
  }

  function clearNestingResult(): void {
    nestingRunState.setLastAlgorithm(null);
    nestingControlsState.setNestingComplete(false);
    nestingControlsState.setNestingResultAvailable(false);
    state.placedParts = [];
    partSelectionState.clearSelection();
    refreshScene();
  }

  function refreshQueueStatus(): void {
    const activeCount = getActiveEntities(state).length;
    if (activeCount > 0) {
      updateStatus(`${activeCount} parts ready for material [${state.selectedMaterial}].`);
    }
  }

  function restartNestingAfterInputChange(message = 'Settings updated.'): void {
    if (state.worker) {
      state.restartAfterWorker = false;
      state.discardWorkerResult = true;
      state.stopRequested = true;
      state.worker.postMessage({ type: 'cancel' });
    }
    updateStatus(message);
  }

  function stopWorker(discard = false): void {
    if (!state.worker) return;
    state.discardWorkerResult = discard;
    state.stopRequested = !discard;
    state.worker.postMessage({ type: 'cancel' });
  }

  function exportNesting(): void {
    dxfExportWorkflow.exportNesting(
      () => nestingControlsState.setExporting(true),
      () => nestingControlsState.setExporting(false)
    );
  }

  function startNestingWorkflow() {
    return nestingWorkflowController.start();
  }

  const disposeCommandBindings = setupApplicationCommandBindings({
    canvasCommandsBridge,
    configFormCommandsBridge,
    partLibraryCommandsBridge,
    configureCamera,
    resizeCanvas: () => nestingCanvas.resize(),
    focusNestingPiece,
    clearNestingResult,
    refreshQueueStatus,
    restartNestingAfterInputChange,
  });
  const disposeApplicationEvents = setupApplicationEvents({
    cadUploadCommandsBridge,
    partLibraryState,
    nestingCommandsBridge,
    components: { statusState },
    helpers: {
      configureCamera,
      startNestingWorkflow,
      stopWorker,
      exportNesting,
    },
  });

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    disposeApplicationEvents();
    disposeCommandBindings();
    const worker = state.worker;
    state.worker = null;
    if (worker) {
      worker.terminate();
      nestingControlsState.setNestingWorkerRunning(false);
    }
    state.discardWorkerResult = false;
    state.restartAfterWorker = false;
    state.stopRequested = false;
    state.activeRunConfig = null;
  };
}
