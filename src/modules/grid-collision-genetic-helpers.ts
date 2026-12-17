import type {
    NestingPart,
    RasterizedPart,
    RotationAngle,
} from '../workers/nesting-contracts';
import type { RotationMode } from '../store/config-defaults';

export const GRID_COLLISION_ROTATION_ANGLES: RotationAngle[] =
    Array.from({ length: 72 }, (_, index) => index * 5);
export const PROGRESSIVE_RANDOM_CHROMOSOME_INTERVAL = 4;
export const PLACED_PART_SCORE = 10000;
export const ROTATION_MUTATION_FRACTION = 0.1;
const DEFAULT_GPU_POPULATION_SIZE = 16;
const MAX_GPU_POPULATION_SIZE = 64;
const DEFAULT_GPU_GENERATION_COUNT = 10;
const MAX_GPU_GENERATION_COUNT = 50;
const PARTIAL_LAYOUT_SCORE = -10000;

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
}

export function getEffectiveGpuPopulationSize(
    configuredPopulationSize: number | undefined,
    partCount: number
): number {
    const configuredSize = Number(configuredPopulationSize);
    const rawSize = Number.isFinite(configuredSize)
        ? Math.max(2, Math.min(MAX_GPU_POPULATION_SIZE, Math.trunc(configuredSize)))
        : DEFAULT_GPU_POPULATION_SIZE;
    const targetSize = partCount <= 2
        ? 8
        : partCount > 100
        ? 16
        : partCount >= 50
            ? 24
            : partCount > 30
                ? 32
                : partCount > 15
                    ? 40
                    : MAX_GPU_POPULATION_SIZE;
    return Math.min(rawSize, targetSize);
}

export function getEffectiveGpuGenerationCount(
    configuredGenerationCount: number | undefined,
    partCount: number
): number {
    const configuredCount = Number(configuredGenerationCount);
    const rawCount = Number.isFinite(configuredCount)
        ? Math.max(1, Math.trunc(configuredCount))
        : DEFAULT_GPU_GENERATION_COUNT;
    const targetCount = partCount > 100
        ? 15
        : partCount >= 50
            ? 20
            : partCount > 30
                ? 25
                : partCount > 15
                    ? 30
                    : Math.min(rawCount, MAX_GPU_GENERATION_COUNT);
    return Math.min(rawCount, targetCount);
}

export function createRotationAngles(rotationStepDegrees: number): RotationAngle[] {
    const step = Number.isFinite(rotationStepDegrees)
        ? Math.max(1, Math.min(5, Math.trunc(rotationStepDegrees)))
        : 5;
    return Array.from({ length: Math.floor(360 / step) }, (_, index) => index * step);
}

export function getRotationAnglesForMode(mode: RotationMode | undefined): RotationAngle[] {
    if (mode === 'trigonometric') {
        return [0, 30, 45, 60, 90, 120, 135, 150, 180, 210, 225, 240, 270, 300, 315, 330];
    }
    if (mode === 'quarter-turn') return [0, 90, 180, 270];
    return [...GRID_COLLISION_ROTATION_ANGLES];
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
    const chromosome: ChromosomeGene[] = parts.map((part) => ({ part, rotation: 0 }));
    shuffleChromosomeOrder(chromosome);
    return chromosome;
}

export function shuffleChromosomeOrder(chromosome: ChromosomeGene[]): void {
    for (let index = chromosome.length - 1; index > 0; index -= 1) {
        const swapIndex = Math.floor(Math.random() * (index + 1));
        [chromosome[index], chromosome[swapIndex]] = [
            chromosome[swapIndex],
            chromosome[index],
        ];
    }
}

export function interleaveChromosomeBySize(
    chromosome: ChromosomeGene[],
    getSize: (gene: ChromosomeGene) => number
): void {
    if (chromosome.length < 2) return;
    const sortedGenes = [...chromosome].sort((first, second) =>
        getSize(second) - getSize(first)
    );
    const sizeBands: ChromosomeGene[][] = [[], [], []];
    sortedGenes.forEach((gene, index) => {
        const bandIndex = Math.min(2, Math.floor(index * sizeBands.length / sortedGenes.length));
        sizeBands[bandIndex].push(gene);
    });
    sizeBands.forEach(shuffleChromosomeOrder);

    const interleaved: ChromosomeGene[] = [];
    for (let index = 0; interleaved.length < chromosome.length; index += 1) {
        for (const band of sizeBands) {
            if (band[index]) interleaved.push(band[index]);
        }
    }
    chromosome.splice(0, chromosome.length, ...interleaved);
}

function cloneChromosome(chromosome: ChromosomeGene[]): ChromosomeGene[] {
    return chromosome.map((gene) => ({ ...gene }));
}

function selectByTournament(population: ScoredIndividual[]): ScoredIndividual {
    const first = population[Math.floor(Math.random() * population.length)];
    const second = population[Math.floor(Math.random() * population.length)];
    return first.fitnessScore >= second.fitnessScore ? first : second;
}

function crossoverChromosomes(
    parentA: ChromosomeGene[],
    parentB: ChromosomeGene[]
): ChromosomeGene[] {
    const size = parentA.length;
    if (size <= 1) return cloneChromosome(parentA);
    const start = Math.floor(Math.random() * size);
    const end = start + Math.floor(Math.random() * (size - start));
    const child: Array<ChromosomeGene | undefined> = new Array(size);
    const partCounts = new Map<NestingPart, number>();
    for (const gene of parentA) {
        partCounts.set(gene.part, (partCounts.get(gene.part) || 0) + 1);
    }

    const usedPartCounts = new Map<NestingPart, number>();
    for (let index = start; index <= end; index += 1) {
        const gene = parentA[index];
        child[index] = { ...gene };
        usedPartCounts.set(gene.part, (usedPartCounts.get(gene.part) || 0) + 1);
    }

    let childIndex = (end + 1) % size;
    for (let offset = 0; offset < size; offset += 1) {
        const gene = parentB[(end + 1 + offset) % size];
        const usedCount = usedPartCounts.get(gene.part) || 0;
        if (usedCount >= (partCounts.get(gene.part) || 0)) continue;
        while (child[childIndex] !== undefined) childIndex = (childIndex + 1) % size;
        child[childIndex] = { ...gene };
        usedPartCounts.set(gene.part, usedCount + 1);
    }

    let parentAIndex = 0;
    for (let index = 0; index < size; index += 1) {
        if (child[index] !== undefined) continue;
        while (parentAIndex < size && (usedPartCounts.get(parentA[parentAIndex].part) || 0) >=
            (partCounts.get(parentA[parentAIndex].part) || 0)) {
            parentAIndex += 1;
        }
        const gene = parentA[parentAIndex++];
        child[index] = { ...gene };
        usedPartCounts.set(gene.part, (usedPartCounts.get(gene.part) || 0) + 1);
    }
    return child as ChromosomeGene[];
}

function mutateChromosome(
    chromosome: ChromosomeGene[],
    mutationRate: number,
    rotationAngles: RotationAngle[],
    preservePartOrder: boolean
): void {
    if (chromosome.length > 1 && !preservePartOrder && Math.random() < mutationRate) {
        swapTwoRandomGenes(chromosome);
    }
    if (chromosome.length === 0 || rotationAngles.length < 2 ||
        Math.random() >= mutationRate) return;

    const gene = chromosome[Math.floor(Math.random() * chromosome.length)];
    const currentIndex = Math.max(0, rotationAngles.indexOf(gene.rotation));
    const localOffset = (Math.random() < 0.5 ? -1 : 1) *
        (1 + Math.floor(Math.random() * Math.min(3, rotationAngles.length - 1)));
    const nextIndex = Math.random() < 0.85
        ? (currentIndex + localOffset + rotationAngles.length) % rotationAngles.length
        : (currentIndex + 1 + Math.floor(Math.random() * (rotationAngles.length - 1))) %
            rotationAngles.length;
    gene.rotation = rotationAngles[nextIndex];
}

export function evolveChromosomePopulation(
    evaluatedPopulation: ScoredIndividual[],
    populationSize: number,
    mutationRate: number,
    rotationAngles: RotationAngle[],
    preservePartOrder: boolean
): ChromosomeGene[][] {
    if (evaluatedPopulation.length === 0 || populationSize <= 0) return [];
    const sortedPopulation = [...evaluatedPopulation].sort(
        (first, second) => second.fitnessScore - first.fitnessScore
    );
    const nextPopulation = sortedPopulation
        .slice(0, Math.min(2, populationSize, sortedPopulation.length))
        .map((individual) => cloneChromosome(individual.chromosome));

    while (nextPopulation.length < populationSize) {
        const parentA = selectByTournament(sortedPopulation).chromosome;
        const parentB = selectByTournament(sortedPopulation).chromosome;
        const child = preservePartOrder
            ? cloneChromosome(parentA)
            : crossoverChromosomes(parentA, parentB);
        mutateChromosome(child, mutationRate, rotationAngles, preservePartOrder);
        nextPopulation.push(child);
    }
    return nextPopulation;
}

export function calculateGeneticFitness(
    placedParts: NestingPart[],
    chromosomeSize: number,
    efficiency: number
): number {
    return placedParts.length === chromosomeSize
        ? placedParts.length * PLACED_PART_SCORE + efficiency
        : PARTIAL_LAYOUT_SCORE + placedParts.length * 10;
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
        { parts: [], fitnessScore: Number.NEGATIVE_INFINITY, totalPlaced: 0, generation: 1 }
    );
}
