import { autoRouteNestingAlgorithm } from '../workers/nesting-algorithm-router';
import type {
  ApplicationRuntimeState,
  NestingDataEntity,
  NestingRunMode,
} from '../store/application-runtime-state';
import type { NestingControlsStateService } from '../store/nesting-controls-state.service';
import type { NestingRunStateService } from '../store/nesting-run-state.service';
import type { ApplicationWorkerFactories } from '../workers/factories.worker';

interface NestingWorkflowControllerDependencies {
  state: ApplicationRuntimeState;
  nestingControlsState: Pick<
    NestingControlsStateService,
    'lastRunMode' | 'setLastRunMode' | 'setNestingWorkerRunning'
  >;
  nestingRunState: Pick<NestingRunStateService, 'setLastAlgorithm'>;
  workerManager: {
    setupNestingWorkerListener(worker: Worker, activeEntitiesCount: number): void;
  };
  getActiveEntities(): NestingDataEntity[];
  clearNestingResult(): void;
  updateStatus(message: string): void;
  createNestingWorker: ApplicationWorkerFactories['createNestingWorker'];
}

export class NestingWorkflowController {
  private readonly state: ApplicationRuntimeState;
  private readonly nestingControlsState: NestingWorkflowControllerDependencies['nestingControlsState'];
  private readonly nestingRunState: NestingWorkflowControllerDependencies['nestingRunState'];
  private readonly workerManager: NestingWorkflowControllerDependencies['workerManager'];
  private readonly getActiveEntities: NestingWorkflowControllerDependencies['getActiveEntities'];
  private readonly clearNestingResult: NestingWorkflowControllerDependencies['clearNestingResult'];
  private readonly updateStatus: NestingWorkflowControllerDependencies['updateStatus'];
  private readonly createNestingWorker: NestingWorkflowControllerDependencies['createNestingWorker'];

  constructor({
    state,
    nestingControlsState,
    nestingRunState,
    workerManager,
    getActiveEntities,
    clearNestingResult,
    updateStatus,
    createNestingWorker,
  }: NestingWorkflowControllerDependencies) {
    this.state = state;
    this.nestingControlsState = nestingControlsState;
    this.nestingRunState = nestingRunState;
    this.workerManager = workerManager;
    this.getActiveEntities = getActiveEntities;
    this.clearNestingResult = clearNestingResult;
    this.updateStatus = updateStatus;
    this.createNestingWorker = createNestingWorker;
  }

  async start(mode: NestingRunMode = 'optimize'): Promise<void> {
    const { state, nestingControlsState } = this;
    if (state.worker) return;

    const activeEntities = this.getActiveEntities();
    if (activeEntities.length === 0) {
      this.updateStatus('No parts are queued for nesting.');
      return;
    }

    state.restartAfterWorker = false;
    state.discardWorkerResult = false;
    state.stopRequested = false;
    this.clearNestingResult();
    nestingControlsState.setLastRunMode(mode);

    state.activeRunConfig = {
      ...state.config,
      GA: {
        ...state.config.GA,
        GENERATIONS: mode === 'estimate' ? 1 : state.config.GA.GENERATIONS,
        POPULATION_SIZE: mode === 'estimate'
          ? Math.min(state.config.GA.POPULATION_SIZE, 8)
          : state.config.GA.POPULATION_SIZE,
      },
    };
    this.updateStatus(mode === 'estimate'
      ? 'Quick preview is running with one generation. Parts that do not fit will remain unplaced.'
      : 'Leather free-rotation nesting is starting.');

    let nestingWorker: Worker;
    try {
      nestingWorker = this.createNestingWorker();
      state.worker = nestingWorker;
      nestingControlsState.setNestingWorkerRunning(true);
    } catch (error) {
      nestingControlsState.setNestingWorkerRunning(false);
      state.activeRunConfig = null;
      this.updateStatus(
        `Could not start worker: ${error instanceof Error ? error.message : String(error)}`
      );
      return;
    }

    this.workerManager.setupNestingWorkerListener(nestingWorker, activeEntities.length);

    try {
      const selectedAlgorithm = await autoRouteNestingAlgorithm(
        activeEntities,
        state.activeRunConfig,
        (message) => {
          if (state.worker === nestingWorker) this.updateStatus(message);
        },
        nestingWorker,
        mode
      );
      if (state.worker === nestingWorker) {
        this.nestingRunState.setLastAlgorithm(selectedAlgorithm);
      }
    } catch (error) {
      console.error('Could not start the nesting algorithm:', error);
      nestingWorker.terminate();
      if (state.worker === nestingWorker) {
        state.worker = null;
        nestingControlsState.setNestingWorkerRunning(false);
        state.activeRunConfig = null;
        this.updateStatus(
          `Could not start nesting: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
  }
}
