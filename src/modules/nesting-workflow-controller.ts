import { autoRouteNestingAlgorithm } from '../workers/nesting-algorithm-router';
import type {
  ApplicationRuntimeState,
  NestingDataEntity,
} from '../store/application-runtime-state';
import type { NestingControlsStateService } from '../store/nesting-controls-state.service';
import type { NestingRunStateService } from '../store/nesting-run-state.service';
import type { ApplicationWorkerFactories } from '../workers/factories.worker';

interface NestingWorkflowControllerDependencies {
  state: ApplicationRuntimeState;
  nestingControlsState: Pick<
    NestingControlsStateService,
    'setNestingWorkerRunning'
  >;
  nestingRunState: Pick<NestingRunStateService, 'setLastAlgorithm'>;
  workerManager: {
    setupNestingWorkerListener(worker: Worker, activeEntitiesCount: number): void;
  };
  getActiveEntities(): NestingDataEntity[];
  clearNestingResult(): void;
  setNestingStarting(): void;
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
  private readonly setNestingStarting: NestingWorkflowControllerDependencies['setNestingStarting'];
  private readonly updateStatus: NestingWorkflowControllerDependencies['updateStatus'];
  private readonly createNestingWorker: NestingWorkflowControllerDependencies['createNestingWorker'];

  constructor({
    state,
    nestingControlsState,
    nestingRunState,
    workerManager,
    getActiveEntities,
    clearNestingResult,
    setNestingStarting,
    updateStatus,
    createNestingWorker,
  }: NestingWorkflowControllerDependencies) {
    this.state = state;
    this.nestingControlsState = nestingControlsState;
    this.nestingRunState = nestingRunState;
    this.workerManager = workerManager;
    this.getActiveEntities = getActiveEntities;
    this.clearNestingResult = clearNestingResult;
    this.setNestingStarting = setNestingStarting;
    this.updateStatus = updateStatus;
    this.createNestingWorker = createNestingWorker;
  }

  async start(): Promise<void> {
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

    state.activeRunConfig = {
      ...state.config,
      GA: { ...state.config.GA },
    };
    this.setNestingStarting();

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
        nestingWorker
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
