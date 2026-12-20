import cretaceousJson from './cretaceous.json';
import jurassicJson from './jurassic.json';
import triassicJson from './triassic.json';
import type { EraConfig, EraId } from '../types';

/**
 * Chronological display order for all supported Mesozoic eras.
 */
export const ERA_ORDER: readonly EraId[] = ['triassic', 'jurassic', 'cretaceous'];

const ERA_CONFIG_MAP: Record<EraId, EraConfig> = {
  triassic: triassicJson as EraConfig,
  jurassic: jurassicJson as EraConfig,
  cretaceous: cretaceousJson as EraConfig,
};

const ALL_ERAS: readonly EraConfig[] = ERA_ORDER.map((id) => ERA_CONFIG_MAP[id]);

/**
 * Returns the static data-driven configuration for a geological era.
 */
export function getEraConfig(id: EraId): EraConfig {
  return ERA_CONFIG_MAP[id];
}

/**
 * Returns all supported geological era configurations in chronological order.
 */
export function getAllEras(): readonly EraConfig[] {
  return ALL_ERAS;
}
