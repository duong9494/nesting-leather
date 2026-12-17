import { rasterizeJsonPiece } from './json-rasterizer';
import { refineNestingAtFineResolution } from './fine-resolution-nesting';
import { runBoundedPlacementBeam } from './bounded-placement-beam';
import * as pool from './webgpu-buffer-pool';
import {
    collectActivePartWordCoordinates,
    createPartBitRows,
    nestOnePart
} from './webgpu-genetic-engine';
import {
    applyAlternatingRotationPattern,
    calculateBoundingBoxFitness,
    calculateGeneticFitness,
    calculateSheetMaskFitness,
    createSheetMaskAreaPrefix,
    createChromosome,
    createRandomChromosome,
    createRotationAngles,
    evolveChromosomePopulation,
    getEffectiveGpuGenerationCount,
    getEffectiveGpuPopulationSize,
    getBestResult,
    getPartGroups,
    getPartName,
    getRasterizedVariant,
    getShuffledGroupOrder,
    groupChromosomeByPartName,
    interleaveChromosomeBySize,
    mutateChromosomeOrder,
    swapTwoRandomGenes,
    PROGRESSIVE_RANDOM_CHROMOSOME_INTERVAL,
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

const DEFAULT_MUTATION_RATE = 0.35;
const MAIN_THREAD_YIELD_INTERVAL = 16;
const FINE_REFINEMENT_CANDIDATE_LIMIT = 3;
const EARLY_STOPPING_PATIENCE = 6;

interface PartPlacement {
    x: number;
    y: number;
    placed: boolean;
}

function yieldToMainThread(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

function isBetterNestingResult(
    candidate: ScoredNestingResult,
    current: ScoredNestingResult
): boolean {
    return candidate.totalPlaced > current.totalPlaced ||
        (candidate.totalPlaced === current.totalPlaced &&
            candidate.fitnessScore > current.fitnessScore);
}

export async function runGridCollisionNesting({
    baseParts,
    configProps,
    signal,
    onGenerationPreview,
    rotationAngles,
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
    const populationSize = getEffectiveGpuPopulationSize(
        configProps.GA?.POPULATION_SIZE,
        baseParts.length
    );
    const configuredMutationRate = Number(configProps.GA?.MUTATION_RATE);
    const mutationRate = Number.isFinite(configuredMutationRate)
        ? Math.max(0, Math.min(1, configuredMutationRate))
        : DEFAULT_MUTATION_RATE;
    const rotationSchedule = Array.isArray(rotationAngleSets) && rotationAngleSets.length > 0
        ? rotationAngleSets
        : [rotationAngles?.length
            ? rotationAngles
            : createRotationAngles(configProps.GA?.ROTATION_STEP_DEGREES ?? 5)];
    const effectiveGenerationCount = getEffectiveGpuGenerationCount(
        configProps.GA?.GENERATIONS,
        baseParts.length
    );
    const MAX_GENERATIONS = Array.isArray(rotationAngleSets) &&
        rotationAngleSets.length > 0
        ? Math.max(effectiveGenerationCount, rotationSchedule.length)
        : effectiveGenerationCount;
    const rasterRotationAngles = [...new Set(rotationSchedule.flat())];
    const { device, pipelines } = await pool.initWebGPU(widthPX, heightPX);
    pool.resetPartUploadCache();
    const rasterizedPartCache = new Map<NestingPart, Map<RotationAngle, RasterizedPart>>();
    const fineRasterizedPartCache = new Map<NestingPart, Map<RotationAngle, RasterizedPart>>();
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
            const warmupAngles = rasterRotationAngles.length > 4
                ? [rasterRotationAngles[0]]
                : rasterRotationAngles;
            for (const rotation of warmupAngles) {
                ensureRasterizedVariant(part, rotation);
            }
        }
        if ((index + 1) % MAIN_THREAD_YIELD_INTERVAL === 0) await yieldToMainThread();
    }
    if (signal?.aborted) return { parts: [], bestGen: 1 };
    const orderedParts = baseParts;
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
    const fineCandidatesByRotation = new Map<string, ScoredNestingResult[]>();
    let previousPartGroupOrder: string[] | null = null;
    let evolvingPopulation: ChromosomeGene[][] | null = null;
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

    let generationsWithoutImprovement = 0;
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
            fitnessScore: Number.NEGATIVE_INFINITY,
            totalPlaced: 0,
            generation: 1,
        };
        let bestIndividualInGen: ScoredIndividual | null = null;
        let maxFitnessInGen = Number.NEGATIVE_INFINITY;
        let generationImproved = false;
        const evaluatedPopulation: ScoredIndividual[] = [];

        for (let pop = 0; pop < populationSize; pop++) {
            if (signal?.aborted) break;
            let currentChromosome: ChromosomeGene[];
            if (evolvingPopulation) {
                currentChromosome = evolvingPopulation[pop].map((gene) => ({ ...gene }));
            } else {
                currentChromosome = (randomizeRotations || generationRotationAngles.length > 4) &&
                    pop > 0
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
                    mutateChromosomeOrder(
                        currentChromosome,
                        mutationRate,
                        (gen - 1) / Math.max(MAX_GENERATIONS - 1, 1)
                    );
                } else if (
                    !preservePartOrder &&
                    currentChromosome.length > 1 &&
                    pop > 0 &&
                    !progressiveMutation
                ) {
                    swapTwoRandomGenes(currentChromosome);
                }
            }

            if (gen === 1 && !preservePartOrder) {
                interleaveChromosomeBySize(currentChromosome, (gene) => {
                    const variant = rasterizedPartCache.get(gene.part)?.get(gene.rotation);
                    return variant ? variant.w * variant.h : 0;
                });
            }

            for (const gene of currentChromosome) {
                if (!generationRotationAngles.includes(gene.rotation) ||
                    !ensureRasterizedVariant(gene.part, gene.rotation)) {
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
            const fitnessScore = calculateGeneticFitness(
                placedParts,
                currentChromosome.length,
                efficiency
            );
            const evaluatedIndividual: ScoredIndividual = {
                parts: placedParts,
                chromosome: currentChromosome.map((gene) => ({ ...gene })),
                fitnessScore,
                totalPlaced: placedParts.length,
            };
            evaluatedPopulation.push(evaluatedIndividual);

            if (fitnessScore > maxFitnessInGen) {
                maxFitnessInGen = fitnessScore;
                bestIndividualInGen = evaluatedIndividual;
            }
            pruneRotationVariants(
                currentChromosome,
                bestGlobalResult.chromosome,
                bestIndividualInGen?.chromosome
            );
        }

        if (signal?.aborted) return { parts: [], bestGen: 1 };
        evolvingPopulation = evolveChromosomePopulation(
            evaluatedPopulation,
            populationSize,
            mutationRate,
            generationRotationAngles,
            preservePartOrder
        );

        if (bestIndividualInGen) {
            const candidate: ScoredNestingResult = {
                ...bestIndividualInGen,
                chromosome: bestIndividualInGen.chromosome.map((gene) => ({ ...gene })),
                generation: gen,
            };
            const fineCandidates = fineCandidatesByRotation.get(rotationKey) || [];
            const duplicateIndex = fineCandidates.findIndex((existing) =>
                existing.chromosome?.length === candidate.chromosome?.length &&
                existing.chromosome?.every((gene, index) =>
                    gene.part === candidate.chromosome?.[index].part &&
                    gene.rotation === candidate.chromosome?.[index].rotation
                )
            );
            if (duplicateIndex >= 0) {
                if (candidate.fitnessScore > fineCandidates[duplicateIndex].fitnessScore) {
                    fineCandidates[duplicateIndex] = candidate;
                }
            } else {
                fineCandidates.push(candidate);
            }
            fineCandidates.sort((first, second) => second.fitnessScore - first.fitnessScore);
            const candidateLimit = baseParts.length <= 2
                ? 1
                : FINE_REFINEMENT_CANDIDATE_LIMIT;
            fineCandidatesByRotation.set(
                rotationKey,
                fineCandidates.slice(0, candidateLimit)
            );

            if (bestIndividualInGen.fitnessScore > bestGlobalResult.fitnessScore) {
                bestGlobalResult = candidate;
                bestResultByRotation.set(rotationKey, bestGlobalResult);
                generationImproved = true;
            }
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
        generationsWithoutImprovement = generationImproved
            ? 0
            : generationsWithoutImprovement + 1;
        if (gen >= rotationSchedule.length &&
            generationsWithoutImprovement >= EARLY_STOPPING_PATIENCE) {
            break;
        }
    }
    if (signal?.aborted) return { parts: [], bestGen: 1 };
    const coarseBestResult = getBestResult(bestResultByRotation.values());
    let beamBestResult: ScoredNestingResult | null = null;
    if (coarseBestResult.chromosome && coarseBestResult.chromosome.length > 1) {
        const beamResult = await runBoundedPlacementBeam({
            entries: coarseBestResult.chromosome.map((gene) => ({
                part: gene.part,
                rasterizedPart: getRasterizedVariant(
                    rasterizedPartCache,
                    gene.part,
                    gene.rotation
                ),
            })),
            width: widthPX,
            height: heightPX,
            sheetPaddingPX: Math.ceil(sheetEdgeClearance * CURRENT_SCALE),
            partClearancePX,
            sheetMask: configProps.sheetMask,
            signal,
        });
        if (signal?.aborted) return { parts: [], bestGen: 1 };
        if (beamResult) {
            beamBestResult = {
                ...coarseBestResult,
                parts: beamResult.parts,
                fitnessScore: beamResult.fitnessScore,
                totalPlaced: beamResult.totalPlaced,
            };
        }
    }
    const fineResultByRotation = new Map<string, ScoredNestingResult>();
    for (const [rotationKey, candidates] of fineCandidatesByRotation) {
        for (const candidate of candidates) {
            if (signal?.aborted) return { parts: [], bestGen: 1 };
            const refinedResult = await refineNestingAtFineResolution({
                chromosome: candidate.chromosome || [],
                configProps,
                sheetEdgeClearanceMM: sheetEdgeClearance,
                partSpacingMM,
                rasterizedPartCache: fineRasterizedPartCache,
                signal,
            });
            if (signal?.aborted) return { parts: [], bestGen: 1 };
            if (!refinedResult) continue;
            const currentBest = fineResultByRotation.get(rotationKey);
            const scoredRefinedResult: ScoredNestingResult = {
                ...candidate,
                parts: refinedResult.parts,
                fitnessScore: refinedResult.fitnessScore,
                totalPlaced: refinedResult.totalPlaced,
            };
            if (!currentBest || isBetterNestingResult(scoredRefinedResult, currentBest)) {
                fineResultByRotation.set(rotationKey, scoredRefinedResult);
            }
        }
    }
    const bestResult = [
        ...(beamBestResult ? [beamBestResult] : []),
        ...fineResultByRotation.values(),
        ...bestResultByRotation.values(),
    ].reduce(
        (best, result) => isBetterNestingResult(result, best) ? result : best,
        { parts: [], fitnessScore: Number.NEGATIVE_INFINITY, totalPlaced: 0, generation: 1 }
    );
    return { parts: bestResult.parts, bestGen: bestResult.generation };
}
