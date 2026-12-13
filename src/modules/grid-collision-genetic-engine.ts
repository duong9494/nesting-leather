import { rasterizeJsonPiece } from './json-rasterizer';
import { refineNestingAtFineResolution } from './fine-resolution-nesting';
import * as pool from './webgpu-buffer-pool';
import {
    collectActivePartWordCoordinates,
    createPartBitRows,
    nestOnePart
} from './webgpu-genetic-engine';
import {
    applyAlternatingRotationPattern,
    calculateBoundingBoxFitness,
    calculateSheetMaskFitness,
    createSheetMaskAreaPrefix,
    createChromosome,
    createRandomChromosome,
    getBestResult,
    getPartGroups,
    getPartName,
    getRasterizedVariant,
    getShuffledGroupOrder,
    groupChromosomeByPartName,
    mutateChromosomeOrder,
    reorderChromosome,
    swapTwoRandomGenes,
    GRID_COLLISION_ROTATION_ANGLES,
    PLACED_PART_SCORE,
    PROGRESSIVE_RANDOM_CHROMOSOME_INTERVAL,
    ROTATION_MUTATION_FRACTION,
} from './grid-collision-genetic-helpers';
import type {
    ChromosomeGene,
    PartGroup,
    ScoredIndividual,
    ScoredNestingResult,
} from './grid-collision-genetic-helpers';
import type {
    GridCollisionNestingOptions,
    NestingEngineResult,
    NestingPart,
    RasterizedPart,
    RotationAngle,
} from '../workers/nesting-contracts';

export const GRID_COLLISION_NESTING_ALGORITHM = 'runGridCollisionNesting';

const DEFAULT_POPULATION_SIZE = 5;
const DEFAULT_GENERATION_COUNT = 16;
const DEFAULT_MUTATION_RATE = 0.35;
const MAIN_THREAD_YIELD_INTERVAL = 16;

interface PartPlacement {
    x: number;
    y: number;
    placed: boolean;
}

function yieldToMainThread(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

export async function runGridCollisionNesting({
    baseParts,
    configProps,
    signal,
    onGenerationPreview,
    rotationAngles = GRID_COLLISION_ROTATION_ANGLES,
    rotationAngleSets,
    randomizeRotations = false,
    alternatingRotation = false,
    progressiveMutation = false,
    groupByPartName = false,
    preservePartOrder = false,
    shufflePartGroupsEachGeneration = false,
    partSpacingMM = 0,
    sheetEdgeClearanceMM,
}: GridCollisionNestingOptions): Promise<NestingEngineResult> {
    if (signal?.aborted) return { parts: [], bestGen: 1 };
    const { widthPX, heightPX, paddingMM, CURRENT_SCALE } = configProps;
    const sheetEdgeClearance = sheetEdgeClearanceMM ?? paddingMM;
    if (!Number.isFinite(sheetEdgeClearance) || sheetEdgeClearance < 0) {
        throw new RangeError('Sheet edge clearance must be a non-negative number.');
    }
    if (!Number.isFinite(partSpacingMM) || partSpacingMM < 0) {
        throw new RangeError('Part spacing must be a non-negative number.');
    }
    const partClearancePX = Math.ceil(partSpacingMM * CURRENT_SCALE);
    const populationSize = configProps.GA?.POPULATION_SIZE || DEFAULT_POPULATION_SIZE;
    const configuredMutationRate = Number(configProps.GA?.MUTATION_RATE);
    const mutationRate = Number.isFinite(configuredMutationRate)
        ? Math.max(0, Math.min(1, configuredMutationRate))
        : DEFAULT_MUTATION_RATE;
    const rotationSchedule = Array.isArray(rotationAngleSets) && rotationAngleSets.length > 0
        ? rotationAngleSets
        : [rotationAngles];
    const MAX_GENERATIONS = Math.max(
        configProps.GA?.GENERATIONS || DEFAULT_GENERATION_COUNT,
        rotationSchedule.length
    );
    const rasterRotationAngles = [...new Set(rotationSchedule.flat())];
    const { device, pipelines } = await pool.initWebGPU(widthPX, heightPX);
    const rasterizedPartCache = new Map<NestingPart, Map<RotationAngle, RasterizedPart>>();
    const ensureRasterizedVariant = (
        part: NestingPart,
        rotation: RotationAngle
    ): RasterizedPart | null => {
        let variants = rasterizedPartCache.get(part);
        if (!variants) {
            variants = new Map();
            rasterizedPartCache.set(part, variants);
        }
        const cached = variants.get(rotation);
        if (cached) {
            variants.delete(rotation);
            variants.set(rotation, cached);
            return cached;
        }
        const rasterPart = rasterizeJsonPiece(
            part,
            rotation,
            CURRENT_SCALE,
            paddingMM,
            { paddingPX: 0 }
        ) as RasterizedPart | null;
        if (!rasterPart?.grid) return null;
        rasterPart.partBitRows = createPartBitRows(rasterPart);
        rasterPart.activePartWordCoordinates = collectActivePartWordCoordinates(
            rasterPart.partBitRows,
            Math.ceil(rasterPart.w / 32),
            rasterPart.h
        );
        variants.set(rotation, rasterPart);
        return rasterPart;
    };

    for (let index = 0; index < baseParts.length; index += 1) {
        if (signal?.aborted) return { parts: [], bestGen: 1 };
        const part = baseParts[index];
        if (!rasterizedPartCache.has(part)) {
            for (const rotation of randomizeRotations ? [0] : rasterRotationAngles) {
                ensureRasterizedVariant(part, rotation);
            }
        }
        if ((index + 1) % MAIN_THREAD_YIELD_INTERVAL === 0) await yieldToMainThread();
    }
    if (signal?.aborted) return { parts: [], bestGen: 1 };
    const sizeOrderedParts = baseParts
        .map((part, originalIndex) => {
            const variants = [...(rasterizedPartCache.get(part)?.values() || [])];
            const smallestLongestSide = variants.length
                ? Math.min(...variants.map((variant) => Math.max(variant.w, variant.h)))
                : 0;
            const smallestShortSide = variants.length
                ? Math.min(...variants.map((variant) => Math.min(variant.w, variant.h)))
                : 0;
            return {
                part,
                originalIndex,
                longestSide: smallestLongestSide,
                shortestSide: smallestShortSide
            };
        })
        .sort((a, b) =>
            b.longestSide - a.longestSide ||
            b.shortestSide - a.shortestSide ||
            a.originalIndex - b.originalIndex
        )
        .map(({ part }) => part);
    const orderedParts = preservePartOrder ? baseParts : sizeOrderedParts;
    const partGroups = shufflePartGroupsEachGeneration
        ? getPartGroups(orderedParts)
        : null;
    const familyByPart = new Map<NestingPart, string>();
    const familyOrder: string[] = [];
    if (groupByPartName) {
        for (const part of orderedParts) {
            const familyKey = getPartName(part);
            familyByPart.set(part, familyKey);
            if (!familyOrder.includes(familyKey)) {
                familyOrder.push(familyKey);
            }
        }
    }
    const bestResultByRotation = new Map<string, ScoredNestingResult>();
    let previousPartGroupOrder: string[] | null = null;
    const sheetMask = configProps.sheetMask;
    const maskAreaByRow = sheetMask
        ? createSheetMaskAreaPrefix(sheetMask, widthPX, heightPX)
        : null;

    const getRandomViableAngle = (
        part: NestingPart,
        angles: RotationAngle[],
        excludedAngle?: RotationAngle
    ): RotationAngle => {
        const start = Math.floor(Math.random() * angles.length);
        for (let offset = 0; offset < angles.length; offset += 1) {
            const angle = angles[(start + offset) % angles.length];
            if (angle === excludedAngle) continue;
            const variant = ensureRasterizedVariant(part, angle);
            if (variant && variant.w <= widthPX && variant.h <= heightPX) return angle;
        }
        return excludedAngle ?? 0;
    };

    const pruneRotationVariants = (
        currentChromosome: ChromosomeGene[],
        bestGlobalChromosome?: ChromosomeGene[],
        bestGenerationChromosome?: ChromosomeGene[]
    ): void => {
        if (!randomizeRotations) return;
        const requiredAngles = new Map<NestingPart, Set<RotationAngle>>();
        for (const chromosome of [
            currentChromosome,
            bestGlobalChromosome || [],
            bestGenerationChromosome || [],
        ]) {
            for (const gene of chromosome) {
                let angles = requiredAngles.get(gene.part);
                if (!angles) {
                    angles = new Set();
                    requiredAngles.set(gene.part, angles);
                }
                angles.add(gene.rotation);
            }
        }
        for (const [part, variants] of rasterizedPartCache) {
            const recentAngles = [...variants.keys()].slice(-4);
            const required = requiredAngles.get(part) || new Set<RotationAngle>();
            for (const angle of variants.keys()) {
                if (!required.has(angle) && !recentAngles.includes(angle)) {
                    variants.delete(angle);
                }
            }
        }
    };

    for (let gen = 1; gen <= MAX_GENERATIONS; gen++) {
        if (signal?.aborted) break;
        const generationRotationAngles = rotationSchedule[(gen - 1) % rotationSchedule.length];
        const generationPartGroups: PartGroup[] | null = partGroups
            ? getShuffledGroupOrder(partGroups, previousPartGroupOrder)
            : null;
        if (generationPartGroups) {
            previousPartGroupOrder = generationPartGroups.map((group) => group.name);
        }
        const generationParts = generationPartGroups
            ? generationPartGroups.flatMap((group) => group.parts)
            : orderedParts;
        const rotationKey = generationRotationAngles.join(',');
        let bestGlobalResult = bestResultByRotation.get(rotationKey) || {
            parts: [],
            fitnessScore: -1,
            totalPlaced: 0,
            generation: 1,
        };
        const generationProgress = (gen - 1) / Math.max(MAX_GENERATIONS - 1, 1);
        let bestIndividualInGen: ScoredIndividual | null = null, maxFitnessInGen = -1;

        for (let pop = 0; pop < populationSize; pop++) {
            if (signal?.aborted) break;
            let currentChromosome;

            if (gen === 1) {
                currentChromosome = randomizeRotations && pop > 0
                    ? generationParts.map((part) => ({
                        part,
                        rotation: getRandomViableAngle(part, generationRotationAngles),
                    }))
                    : !preservePartOrder &&
                    progressiveMutation &&
                    pop > 0 &&
                    pop % PROGRESSIVE_RANDOM_CHROMOSOME_INTERVAL === 0
                    ? createRandomChromosome(generationParts)
                    : createChromosome(
                        generationParts,
                        rasterizedPartCache,
                        pop === 0 ? null : pop,
                        generationRotationAngles
                    );
                if (
                    !preservePartOrder &&
                    progressiveMutation &&
                    pop > 0 &&
                    pop % PROGRESSIVE_RANDOM_CHROMOSOME_INTERVAL !== 0
                ) {
                    mutateChromosomeOrder(currentChromosome, mutationRate, generationProgress);
                } else if (
                    !preservePartOrder &&
                    currentChromosome.length > 1 &&
                    pop > 0 &&
                    !progressiveMutation
                ) {
                    swapTwoRandomGenes(currentChromosome);
                }
            } else if (bestGlobalResult.chromosome) {
                if (
                    !preservePartOrder &&
                    progressiveMutation &&
                    pop > 0 &&
                    pop % PROGRESSIVE_RANDOM_CHROMOSOME_INTERVAL === 0
                ) {
                    currentChromosome = createRandomChromosome(generationParts);
                } else {
                    const inheritedChromosome = bestGlobalResult.chromosome.map((gene) => ({ ...gene }));
                    currentChromosome = preservePartOrder
                        ? reorderChromosome(inheritedChromosome, generationParts)
                        : inheritedChromosome;
                }
                if (!preservePartOrder && progressiveMutation) {
                    if (
                        pop > 0 &&
                        pop % PROGRESSIVE_RANDOM_CHROMOSOME_INTERVAL !== 0
                    ) {
                        mutateChromosomeOrder(currentChromosome, mutationRate, generationProgress);
                    }
                } else if (!preservePartOrder && currentChromosome.length > 1) {
                    swapTwoRandomGenes(currentChromosome);
                }
                if (!alternatingRotation) {
                    const rotationMutationCount = Math.max(
                        1,
                        Math.ceil(currentChromosome.length * ROTATION_MUTATION_FRACTION)
                    );
                    for (let mutation = 0; mutation < rotationMutationCount; mutation += 1) {
                        const gene = currentChromosome[Math.floor(Math.random() * currentChromosome.length)];
                        if (randomizeRotations) {
                            gene.rotation = getRandomViableAngle(
                                gene.part,
                                generationRotationAngles,
                                gene.rotation
                            );
                        } else {
                            const variants = rasterizedPartCache.get(gene.part);
                            const viableAngles = generationRotationAngles.filter((angle) => variants?.get(angle)?.grid);
                            if (viableAngles.length > 1) {
                                const alternatives = viableAngles.filter((angle) => angle !== gene.rotation);
                                gene.rotation = alternatives[Math.floor(Math.random() * alternatives.length)];
                            }
                        }
                    }
                }
            } else {
                currentChromosome = createChromosome(
                    generationParts,
                    rasterizedPartCache,
                    null,
                    generationRotationAngles
                );
                if (!preservePartOrder && currentChromosome.length > 1) {
                    swapTwoRandomGenes(currentChromosome);
                }
            }

            for (const gene of currentChromosome) {
                if (!ensureRasterizedVariant(gene.part, gene.rotation)) {
                    gene.rotation = getRandomViableAngle(gene.part, generationRotationAngles);
                }
            }

            if (groupByPartName) {
                groupChromosomeByPartName(
                    currentChromosome,
                    familyByPart,
                    familyOrder,
                    rasterizedPartCache,
                    gen === 1 && pop === 0
                );
            }

            if (alternatingRotation) {
                applyAlternatingRotationPattern(
                    currentChromosome,
                    rasterizedPartCache,
                    generationRotationAngles,
                    (pop + gen - 1) % 2
                );
            }

            const chromosomeParts = currentChromosome.map((gene) =>
                getRasterizedVariant(rasterizedPartCache, gene.part, gene.rotation)
            );
            await pool.preparePartBuffers(
                device,
                pipelines,
                chromosomeParts,
                configProps.sheetMask ? heightPX : 0
            );
            pool.beginSheetOnGPU(
                device,
                currentChromosome.length,
                0,
                configProps.sheetMask,
                widthPX,
                heightPX
            );

            for (let index = 0; index < currentChromosome.length; index++) {
                if (signal?.aborted) break;
                const { part, rotation } = currentChromosome[index];
                const rasterPart = getRasterizedVariant(rasterizedPartCache, part, rotation);
                if (!rasterPart?.grid) continue;

                nestOnePart(device, pipelines, rasterPart, widthPX, heightPX, index, 0, {
                    sheetPaddingPX: Math.ceil(
                        sheetEdgeClearance * CURRENT_SCALE
                    ),
                    partClearancePX,
                });
                if ((index + 1) % MAIN_THREAD_YIELD_INTERVAL === 0) await yieldToMainThread();
            }

            const placements = await pool.readSheetPlacements(device, currentChromosome.length);
            const placedParts = [];
            for (let index = 0; index < currentChromosome.length; index++) {
                const { part, rotation } = currentChromosome[index];
                const rasterPart = getRasterizedVariant(rasterizedPartCache, part, rotation);
                const placement = placements[index];
                if (rasterPart && placement?.placed) {
                    placedParts.push({
                        ...part,
                        x: placement.x,
                        y: placement.y,
                        w: rasterPart.w,
                        h: rasterPart.h,
                        rotation: rasterPart.rotation,
                        rotationCenter: rasterPart.rotationCenter,
                        paddingPX: rasterPart.paddingPX,
                        placed: true,
                        rawVertices: rasterPart.rawVertices,
                        previewEntities: rasterPart.previewEntities || [],
                        sourcePreviewEntities: part.previewEntities || [],
                        geometryPreRotated: true
                    });
                }
            }

            const efficiency = maskAreaByRow
                ? calculateSheetMaskFitness(placedParts, maskAreaByRow)
                : calculateBoundingBoxFitness(placedParts).efficiency;
            const fitnessScore = placedParts.length * PLACED_PART_SCORE + efficiency;

            if (fitnessScore > maxFitnessInGen) {
                maxFitnessInGen = fitnessScore;
                bestIndividualInGen = {
                    parts: placedParts,
                    chromosome: currentChromosome,
                    coarsePlacements: placements,
                    fitnessScore,
                    totalPlaced: placedParts.length,
                };
            }
            pruneRotationVariants(
                currentChromosome,
                bestGlobalResult.chromosome,
                bestIndividualInGen?.chromosome
            );
        }

        if (bestIndividualInGen) {
            const refinedResult = await refineNestingAtFineResolution({
                chromosome: bestIndividualInGen.chromosome,
                coarsePlacements: bestIndividualInGen.coarsePlacements || [],
                configProps,
                sheetEdgeClearanceMM: sheetEdgeClearance,
                partSpacingMM,
                signal,
            });
            if (signal?.aborted) return { parts: [], bestGen: 1 };
            if (refinedResult) {
                bestIndividualInGen = {
                    ...bestIndividualInGen,
                    parts: refinedResult.parts,
                    fitnessScore: refinedResult.fitnessScore,
                    totalPlaced: refinedResult.totalPlaced,
                };
            }
        }

        if (bestIndividualInGen && bestIndividualInGen.fitnessScore > bestGlobalResult.fitnessScore) {
            bestGlobalResult = { ...bestIndividualInGen, generation: gen };
            bestResultByRotation.set(rotationKey, bestGlobalResult);
        }

        const overallBestResult = getBestResult(bestResultByRotation.values());
        if (typeof onGenerationPreview === 'function') {
            onGenerationPreview({
                type: 'generation',
                generation: gen,
                bestGen: overallBestResult.generation,
                rotationAngles: generationRotationAngles,
                parts: overallBestResult.parts,
            });
        }
        await yieldToMainThread();
    }
    const bestResult = getBestResult(bestResultByRotation.values());
    return { parts: bestResult.parts, bestGen: bestResult.generation };
}
