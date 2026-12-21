import type { PlantRecord } from '../data/types';

/**
 * Computes a continuous height multiplier [0.08..1.05] from plant life stage,
 * growthProgress, and decayProgress without sudden pops across transitions.
 */
export function computeStageHeightFactor(plant: PlantRecord): number {
  const g = plant.growthProgress;
  let baseFactor: number;

  if (g < 0.15) {
    // Seed sprout: 0.08 -> 0.14
    baseFactor = 0.08 + (g / 0.15) * 0.06;
  } else if (g < 0.45) {
    // Sapling: 0.14 -> 0.62
    baseFactor = 0.14 + ((g - 0.15) / 0.3) * 0.48;
  } else if (g < 0.88) {
    // Mature: 0.62 -> 1.00
    baseFactor = 0.62 + ((g - 0.45) / 0.43) * 0.38;
  } else {
    // Old: 1.00 -> 1.05
    baseFactor = 1.0 + ((g - 0.88) / 0.12) * 0.05;
  }

  if (plant.stage === 'dead') {
    return baseFactor * Math.max(0.55, 1 - plant.decayProgress * 0.35);
  }
  return baseFactor;
}
