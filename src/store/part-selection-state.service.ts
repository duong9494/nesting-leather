import { Injectable, signal } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class PartSelectionStateService {
  private readonly currentSelectedPieceCode = signal<string | null>(null);
  readonly selectedPieceCode = this.currentSelectedPieceCode.asReadonly();

  selectPiece(code: string): void {
    this.currentSelectedPieceCode.set(code);
  }

  clearSelection(): void {
    this.currentSelectedPieceCode.set(null);
  }
}
