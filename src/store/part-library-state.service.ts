import { computed, Injectable, signal } from '@angular/core';
import { filterPiecesByMaterial } from '../utils/filter-pieces-by-material';

export interface NestingPiece {
  code: string;
  name?: string;
  material?: string;
  rawVertices?: unknown;
  previewVertices?: unknown;
  previewEntities?: unknown;
  pieceinfo?: {
    material?: unknown;
    quantity?: unknown;
  };
  [key: string]: unknown;
}

export interface ImportedPartLibrarySummary {
  uniqueMaterials: string[];
  totalQuantity: number;
}

@Injectable({ providedIn: 'root' })
export class PartLibraryStateService {
  private readonly currentPieces = signal<NestingPiece[]>([]);
  private readonly currentMaterials = signal<string[]>([]);
  private readonly currentSelectedMaterial = signal('');
  private readonly currentQuantities = signal<Partial<Record<string, number>>>({});
  private readonly currentDefaultQuantities = signal<Partial<Record<string, number>>>({});
  private readonly currentIncludedPieceCodes = signal<string[]>([]);
  private readonly currentAllPiecesSelected = signal(true);

  readonly pieces = this.currentPieces.asReadonly();
  readonly materials = this.currentMaterials.asReadonly();
  readonly selectedMaterial = this.currentSelectedMaterial.asReadonly();
  readonly quantities = this.currentQuantities.asReadonly();
  readonly defaultQuantities = this.currentDefaultQuantities.asReadonly();
  readonly includedPieceCodes = this.currentIncludedPieceCodes.asReadonly();
  readonly allPiecesSelected = this.currentAllPiecesSelected.asReadonly();
  readonly filteredPieces = computed(() =>
    filterPiecesByMaterial(this.pieces(), this.selectedMaterial())
  );

  setImportedPieces(pieces: NestingPiece[]): ImportedPartLibrarySummary {
    const materialSet = new Set<string>();
    const quantities: Partial<Record<string, number>> = {};
    let totalQuantity = 0;

    for (const piece of pieces) {
      const rawMaterial = String(piece.pieceinfo?.material || 'Default').trim();
      materialSet.add(rawMaterial === 'Mặc định' || !rawMaterial ? 'Default' : rawMaterial);

      const quantity = Math.max(1, Number(piece.pieceinfo?.quantity) || 1);
      quantities[piece.code] = quantity;
      totalQuantity += quantity;
    }

    const uniqueMaterials = [...materialSet];
    this.currentPieces.set(pieces);
    this.currentMaterials.set(uniqueMaterials);
    this.currentSelectedMaterial.set(uniqueMaterials[0]);
    this.currentQuantities.set(quantities);
    this.currentDefaultQuantities.set({ ...quantities });
    this.currentIncludedPieceCodes.set(pieces.map((piece) => piece.code));
    this.currentAllPiecesSelected.set(true);

    return { uniqueMaterials, totalQuantity };
  }

  setSelectedMaterial(material: string): void {
    this.currentSelectedMaterial.set(material);
  }

  updateQuantities(quantities: Partial<Record<string, number>>): void {
    this.currentQuantities.update((current) => ({ ...current, ...quantities }));
  }

  setQuantity(code: string, quantity: number): void {
    this.currentQuantities.update((current) => ({ ...current, [code]: quantity }));
  }

  setAllPiecesSelected(selected: boolean): void {
    this.currentAllPiecesSelected.set(selected);
    this.currentIncludedPieceCodes.set(
      selected ? this.pieces().map((piece) => piece.code) : []
    );
  }

  setPieceIncluded(code: string, included: boolean): void {
    this.currentIncludedPieceCodes.update((current) => {
      const next = new Set(current);
      if (included) next.add(code);
      else next.delete(code);
      const includedCodes = [...next];
      this.currentAllPiecesSelected.set(
        this.pieces().length > 0 &&
        this.pieces().every((piece) => next.has(piece.code))
      );
      return includedCodes;
    });
  }
}
