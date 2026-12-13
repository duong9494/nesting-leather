import type {
    NestingPart,
    RasterizedPart,
    RotationAngle,
} from '../workers/nesting-contracts';

export const GRID_COLLISION_ROTATION_ANGLES: RotationAngle[] = [0, 90, 180, 270];
export const PROGRESSIVE_RANDOM_CHROMOSOME_INTERVAL = 4;
export const PLACED_PART_SCORE = 10000;
export const ROTATION_MUTATION_FRACTION = 0.1;

const PROGRESSIVE_MUTATION_BASE_WEIGHT = 0.35;
const PROGRESSIVE_MUTATION_GROWTH_WEIGHT = 0.65;
const MAX_ORDER_MUTATION_FRACTION = 0.45;
const MIN_SEGMENT_MUTATION_LENGTH = 2;
const MAX_SEGMENT_MUTATION_LENGTH = 8;
const MAX_SEGMENT_LENGTH_FRACTION = 0.05;
const ORDER_SWAP_PROBABILITY = 0.4;
const ORDER_REVERSE_PROBABILITY = 0.75;

export interface ChromosomeGene {
    part: NestingPart;
    rotation: RotationAngle;
}

export interface PartGroup {
    name: string;
    parts: NestingPart[];
}

export interface ScoredNestingResult {
    parts: NestingPart[];
    fitnessScore: number;
    totalPlaced: number;
    generation: number;
    chromosome?: ChromosomeGene[];
}

export interface ScoredIndividual {
    parts: NestingPart[];
    fitnessScore: number;
    totalPlaced: number;
    chromosome: ChromosomeGene[];
    coarsePlacements?: Array<{ x: number; y: number; placed: boolean }>;
}

export function getRasterizedVariant(
    rasterizedPartCache: Map<NestingPart, Map<RotationAngle, RasterizedPart>>,
    part: NestingPart,
    rotation: RotationAngle
): RasterizedPart | null {
    return rasterizedPartCache.get(part)?.get(rotation) || null;
}

export function createChromosome(
    parts: NestingPart[],
    rasterizedPartCache: Map<NestingPart, Map<RotationAngle, RasterizedPart>>,
    rotationVariant: number | null,
    rotationAngles: RotationAngle[]
): ChromosomeGene[] {
    let orientationVariant = rotationVariant ?? 0;
    return parts.map((part) => {
        const variants = rasterizedPartCache.get(part);
        const viableAngles = rotationAngles.filter((angle) => variants?.get(angle)?.grid);
        const rotation = viableAngles.length === 0
            ? 0
            : rotationVariant !== null && viableAngles.length > 1
                ? viableAngles[orientationVariant % viableAngles.length]
                : viableAngles[0];
        orientationVariant = Math.floor(orientationVariant / Math.max(viableAngles.length, 1));
        return { part, rotation };
    });
}

export function swapTwoRandomGenes(chromosome: ChromosomeGene[]): void {
    const first = Math.floor(Math.random() * chromosome.length);
    let second = Math.floor(Math.random() * (chromosome.length - 1));
    if (second >= first) second += 1;
    [chromosome[first], chromosome[second]] = [chromosome[second], chromosome[first]];
}

export function applyAlternatingRotationPattern(
    chromosome: ChromosomeGene[],
    rasterizedPartCache: Map<NestingPart, Map<RotationAngle, RasterizedPart>>,
    rotationAngles: RotationAngle[],
    phase: number
): void {
    const [firstAngle, secondAngle] = rotationAngles;
    chromosome.forEach((gene, index) => {
        const preferredAngle = (index + phase) % 2 === 0 ? firstAngle : secondAngle;
        const variants = rasterizedPartCache.get(gene.part);
        gene.rotation = variants?.get(preferredAngle)?.grid
            ? preferredAngle
            : rotationAngles.find((angle) => variants?.get(angle)?.grid) ?? 0;
    });
}

export function createRandomChromosome(parts: NestingPart[]): ChromosomeGene[] {
    const shuffledParts = [...parts];
    for (let index = shuffledParts.length - 1; index > 0; index -= 1) {
        const swapIndex = Math.floor(Math.random() * (index + 1));
        [shuffledParts[index], shuffledParts[swapIndex]] = [
            shuffledParts[swapIndex],
            shuffledParts[index],
        ];
    }
    return shuffledParts.map((part) => ({ part, rotation: 0 }));
}

export function groupChromosomeByPartName(
    chromosome: ChromosomeGene[],
    familyByPart: Map<NestingPart, string>,
    familyOrder: string[],
    rasterizedPartCache: Map<NestingPart, Map<RotationAngle, RasterizedPart>>,
    sortFamiliesByDimensions: boolean
): void {
    const genesByFamily = new Map<string, ChromosomeGene[]>(
        familyOrder.map((familyKey) => [familyKey, []])
    );
    for (const gene of chromosome) {
        const familyKey = familyByPart.get(gene.part);
        if (familyKey) genesByFamily.get(familyKey)?.push(gene);
    }

    if (sortFamiliesByDimensions) {
        for (const familyGenes of genesByFamily.values()) {
            familyGenes.sort((first, second) => {
                const firstVariant = getRasterizedVariant(
                    rasterizedPartCache,
                    first.part,
                    first.rotation
                );
                const secondVariant = getRasterizedVariant(
                    rasterizedPartCache,
                    second.part,
                    second.rotation
                );
                return (secondVariant?.h || 0) - (firstVariant?.h || 0) ||
                    (secondVariant?.w || 0) - (firstVariant?.w || 0);
            });
        }
    }

    chromosome.splice(
        0,
        chromosome.length,
        ...familyOrder.flatMap((familyKey) => genesByFamily.get(familyKey) || [])
    );
}

export function getPartName(part: NestingPart): string {
    return String(part.name || part.pieceinfo?.piecename || part.code || part.uid || 'Unnamed part')
        .trim()
        .replace(/\s+/g, ' ')
        .toLocaleLowerCase();
}

export function getPartGroups(parts: NestingPart[]): PartGroup[] {
    const groupsByName = new Map<string, NestingPart[]>();
    for (const part of parts) {
        const name = getPartName(part);
        const groupParts = groupsByName.get(name);
        if (groupParts) groupParts.push(part);
        else groupsByName.set(name, [part]);
    }
    return [...groupsByName].map(([name, groupParts]) => ({ name, parts: groupParts }));
}

export function getShuffledGroupOrder(
    groups: PartGroup[],
    previousOrder: string[] | null
): PartGroup[] {
    const shuffled = [...groups];
    for (let index = shuffled.length - 1; index > 0; index -= 1) {
        const swapIndex = Math.floor(Math.random() * (index + 1));
        [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
    }

    if (
        shuffled.length > 1 &&
        previousOrder &&
        shuffled.every((group, index) => group.name === previousOrder[index])
    ) {
        const firstGroup = shuffled.shift();
        if (firstGroup) shuffled.push(firstGroup);
    }
    return shuffled;
}

export function reorderChromosome(
    chromosome: ChromosomeGene[],
    orderedParts: NestingPart[]
): ChromosomeGene[] {
    const genesByPart = new Map<NestingPart, ChromosomeGene[]>();
    for (const gene of chromosome) {
        const partGenes = genesByPart.get(gene.part);
        if (partGenes) partGenes.push(gene);
        else genesByPart.set(gene.part, [gene]);
    }
    return orderedParts
        .map((part) => genesByPart.get(part)?.shift())
        .filter((gene): gene is ChromosomeGene => gene !== undefined);
}

export function mutateChromosomeOrder(
    chromosome: ChromosomeGene[],
    mutationRate: number,
    generationProgress: number
): void {
    const length = chromosome.length;
    if (length < 2) return;

    const mutationCount = Math.min(
        Math.ceil(length * MAX_ORDER_MUTATION_FRACTION),
        Math.ceil(
            length * mutationRate *
            (PROGRESSIVE_MUTATION_BASE_WEIGHT + PROGRESSIVE_MUTATION_GROWTH_WEIGHT * generationProgress)
        )
    );
    const maxSegmentLength = Math.max(
        MIN_SEGMENT_MUTATION_LENGTH,
        Math.min(MAX_SEGMENT_MUTATION_LENGTH, Math.floor(length * MAX_SEGMENT_LENGTH_FRACTION))
    );

    for (let mutation = 0; mutation < mutationCount; mutation += 1) {
        const operation = Math.random();
        if (operation < ORDER_SWAP_PROBABILITY) {
            swapTwoRandomGenes(chromosome);
            continue;
        }

        const segmentStart = Math.floor(Math.random() * length);
        const segmentLength = 1 + Math.floor(Math.random() * Math.min(maxSegmentLength, length - segmentStart));
        const segment = chromosome.splice(segmentStart, segmentLength);
        const insertionIndex = Math.floor(Math.random() * (chromosome.length + 1));

        if (operation < ORDER_REVERSE_PROBABILITY) {
            chromosome.splice(insertionIndex, 0, ...segment);
        } else {
            chromosome.splice(insertionIndex, 0, ...segment.reverse());
        }
    }
}

export function calculateBoundingBoxFitness(placedParts: NestingPart[]): {
    efficiency: number;
    boxArea: number;
} {
    if (placedParts.length === 0) return { efficiency: 0, boxArea: Infinity };
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let totalPartsNetArea = 0;

    for (const part of placedParts) {
        const px = Number(part.x);
        const py = Number(part.y);
        const pw = Number(part.w);
        const ph = Number(part.h);
        if (px < minX) minX = px;
        if (px + pw > maxX) maxX = px + pw;
        if (py < minY) minY = py;
        if (py + ph > maxY) maxY = py + ph;
        totalPartsNetArea += Number(part.area) || pw * ph;
    }

    const boxArea = (maxX - minX) * (maxY - minY);
    return {
        efficiency: boxArea > 0 ? (totalPartsNetArea / boxArea) * 100 : 0,
        boxArea,
    };
}

export function createSheetMaskAreaPrefix(
    sheetMask: Uint8Array,
    sheetWidth: number,
    sheetHeight: number
): Float64Array {
    const prefix = new Float64Array(sheetHeight + 1);
    for (let y = 0; y < sheetHeight; y += 1) {
        const rowOffset = y * sheetWidth;
        let rowArea = 0;
        for (let x = 0; x < sheetWidth; x += 1) {
            rowArea += sheetMask[rowOffset + x] ? 1 : 0;
        }
        prefix[y + 1] = prefix[y] + rowArea;
    }
    return prefix;
}

export function calculateSheetMaskFitness(
    placedParts: NestingPart[],
    maskAreaByRow: Float64Array
): number {
    if (placedParts.length === 0) return 0;
    let usedHeight = 0;
    let totalPartsArea = 0;
    for (const part of placedParts) {
        usedHeight = Math.max(usedHeight, Number(part.y) + Number(part.h));
        const area = Number(part.area);
        totalPartsArea += Number.isFinite(area) && area > 0
            ? area
            : Math.max(0, Number(part.w) * Number(part.h));
    }

    const rows = Math.min(maskAreaByRow.length - 1, Math.max(0, Math.ceil(usedHeight)));
    const availableHideArea = maskAreaByRow[rows];
    const denominator = totalPartsArea + availableHideArea;
    const materialYield = denominator > 0
        ? (totalPartsArea / denominator) * 100
        : 0;
    const boundsEfficiency = calculateBoundingBoxFitness(placedParts).efficiency;
    return materialYield + boundsEfficiency / 1000;
}

export function getBestResult(results: Iterable<ScoredNestingResult>): ScoredNestingResult {
    return [...results].reduce(
        (best, result) => result.fitnessScore > best.fitnessScore ? result : best,
        { parts: [], fitnessScore: -1, totalPlaced: 0, generation: 1 }
    );
}
