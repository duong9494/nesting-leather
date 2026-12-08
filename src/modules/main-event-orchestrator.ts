import { createCadUploadHandler } from './cad-upload-handler';
import type { CadUploadCommandsBridgeService } from '../store/cad-upload-commands-bridge.service';
import type { NestingCommandsBridgeService } from '../store/nesting-commands-bridge.service';
import type { PartLibraryStateService, NestingPiece } from '../store/part-library-state.service';
import type { ApplicationStatusService } from '../store/application-status.service';
import type { ImportedPartLibrarySummary } from '../store/part-library-state.service';

interface CadUploadCallbacks {
  onImport(pieces: NestingPiece[]): ImportedPartLibrarySummary;
  setStatusText(message: string): void;
}

interface CadUploadHandler {
  (file: File, callbacks: CadUploadCallbacks): Promise<void>;
  cancelPending(): void;
}

interface ApplicationEventComponents {
  statusState: Pick<ApplicationStatusService, 'setNestingMessage'>;
}

interface ApplicationEventHelpers {
  configureCamera(): void;
  startNestingWorkflow(mode?: 'estimate'): void | Promise<void>;
  stopWorker(discard?: boolean): void;
  exportNesting(): void;
}

interface SetupApplicationEventsDependencies {
  cadUploadCommandsBridge: Pick<CadUploadCommandsBridgeService, 'registerHandler'>;
  partLibraryState: Pick<PartLibraryStateService, 'setImportedPieces'>;
  nestingCommandsBridge: Pick<NestingCommandsBridgeService, 'registerHandler'>;
  components: ApplicationEventComponents;
  helpers: ApplicationEventHelpers;
}

export function setupApplicationEvents({
  cadUploadCommandsBridge,
  partLibraryState,
  nestingCommandsBridge,
  components,
  helpers,
}: SetupApplicationEventsDependencies): () => void {
  const handleCadUpload: CadUploadHandler = createCadUploadHandler();

  // --- 1. Sự kiện thay đổi file CAD đầu vào ---
  const handleCadFileSelected = (file: File): void => {
    void handleCadUpload(file, {
      onImport: (pieces: NestingPiece[]): ImportedPartLibrarySummary => {
        const summary = partLibraryState.setImportedPieces(pieces);
        return summary;
      },
      setStatusText: (msg: string) => components.statusState.setNestingMessage(msg),
    });
  };
  const disposeCadUploadHandler = cadUploadCommandsBridge.registerHandler(handleCadFileSelected);

  // --- 2. Hệ thống nút điều khiển Nesting & Xuất file ---
  const handleNestingCommand = (command: 'estimate' | 'optimize' | 'stop' | 'export'): void => {
    switch (command) {
      case 'estimate':
        helpers.startNestingWorkflow('estimate');
        break;
      case 'optimize':
        helpers.startNestingWorkflow();
        break;
      case 'stop':
        helpers.stopWorker(false);
        break;
      case 'export':
        helpers.exportNesting();
        break;
    }
  };
  const disposeNestingCommandHandler = nestingCommandsBridge.registerHandler(handleNestingCommand);

  // --- Đồng bộ hóa và Render trạng thái khởi tạo ban đầu ---
  helpers.configureCamera();

  return () => {
    handleCadUpload.cancelPending();
    disposeCadUploadHandler();
    disposeNestingCommandHandler();
  };
}
