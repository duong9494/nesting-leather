import { Component, inject } from '@angular/core';
import { PartLibraryStateService } from '../../../store/part-library-state.service';
import { PartLibraryCommandsBridgeService } from '../../../store/part-library-commands-bridge.service';
import { CadUploadCommandsBridgeService } from '../../../store/cad-upload-commands-bridge.service';
import { NestingControlsStateService } from '../../../store/nesting-controls-state.service';
import { SidebarSectionTitleComponent } from '../../shared/components/sidebar-section-title/sidebar-section-title.component';

@Component({
  selector: 'cad-file-import',
  standalone: true,
  templateUrl: './file-import.component.html',
  styleUrl: '../nesting-sidebar-sections.css',
  imports: [SidebarSectionTitleComponent],
})
export class FileImportComponent {
  quantityMultiplier = '1';
  readonly partLibrary = inject(PartLibraryStateService);
  readonly partLibraryCommands = inject(PartLibraryCommandsBridgeService);
  readonly cadUploadCommands = inject(CadUploadCommandsBridgeService);
  readonly nestingControls = inject(NestingControlsStateService);

  onFileSelected(event: Event): void {
    const input = event.currentTarget;
    if (!(input instanceof HTMLInputElement) || input.type !== 'file') return;
    const file = input.files?.[0];
    if (!file) return;
    input.value = '';
    this.cadUploadCommands.dispatch(file);
  }

  onMaterialChange(event: Event): void {
    const material = (event.currentTarget as HTMLSelectElement).value;
    this.quantityMultiplier = '1';
    this.partLibrary.setSelectedMaterial(material);
    this.partLibraryCommands.dispatch({ type: 'material-change', material });
  }

  onQuantityMultiplierInput(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    this.quantityMultiplier = input.value;
  }

  onAllPiecesSelectedChange(event: Event): void {
    const selected = (event.currentTarget as HTMLInputElement).checked;
    this.partLibrary.setAllPiecesSelected(selected);
    this.partLibraryCommands.dispatch({ type: 'piece-inclusion-change' });
  }

  onPieceIncludedChange(event: Event, code: string): void {
    const included = (event.currentTarget as HTMLInputElement).checked;
    this.partLibrary.setPieceIncluded(code, included);
    this.partLibraryCommands.dispatch({ type: 'piece-inclusion-change' });
  }

  onQuantityChange(event: Event, code: string): void {
    const input = event.currentTarget as HTMLInputElement;
    const quantity = input.value === '' ? 1 : Number(input.value);
    input.setCustomValidity('');
    if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > 500) {
      input.setCustomValidity('Enter a whole number between 0 and 500.');
      input.reportValidity();
      input.value = input.dataset['previousValue'] || '1';
      return;
    }

    input.value = String(quantity);
    input.dataset['previousValue'] = input.value;
    this.partLibrary.setQuantity(code, quantity);
    this.partLibraryCommands.dispatch({ type: 'quantity-change', code, quantity });
  }

  onQuantityMultiplierChange(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    const multiplier = Number(input.value);
    if (!input.value.trim() || !Number.isSafeInteger(multiplier) ||
      multiplier < 1 || multiplier > 500) {
      input.setCustomValidity('Enter a whole number between 1 and 500.');
      input.reportValidity();
      input.value = '1';
      this.quantityMultiplier = '1';
      return;
    }

    input.setCustomValidity('');
    this.quantityMultiplier = String(multiplier);

    const quantities: Record<string, number> = {};
    for (const piece of this.partLibrary.filteredPieces()) {
      const defaultQuantity = this.partLibrary.defaultQuantities()[piece.code] ?? 1;
      const multipliedQuantity = defaultQuantity * multiplier;
      if (!Number.isSafeInteger(multipliedQuantity) ||
        multipliedQuantity < 0 || multipliedQuantity > 500) {
        input.setCustomValidity('The resulting quantity must be between 1 and 500.');
        input.reportValidity();
        input.value = '1';
        this.quantityMultiplier = '1';
        return;
      }
      quantities[piece.code] = multipliedQuantity;
    }

    if (Object.keys(quantities).length > 0) {
      this.partLibrary.updateQuantities(quantities);
      this.partLibraryCommands.dispatch({ type: 'quantities-change', quantities });
    }
  }

  focusPiece(code: string): void {
    this.partLibraryCommands.dispatch({ type: 'piece-focus', code });
  }
}
