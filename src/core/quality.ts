import type { QualityLevel, QualityPresetConfig } from '../data/types';

/**
 * Quality presets tuned for mobile (<150 draw calls, <500k triangles) and
 * desktop (<500 draw calls, <2M triangles) targets.
 */
export const QUALITY_PRESETS: Record<QualityLevel, QualityPresetConfig> = {
  low: {
    level: 'low',
    maxPixelRatio: 1.0,
    shadowsEnabled: false,
    shadowMapSize: 512,
    antialias: false,
    postProcessing: false,
    maxDrawCallsTarget: 120,
    maxTrianglesTarget: 350_000,
    foliageDensityMultiplier: 0.55,
    lodDistanceMultiplier: 0.7,
  },
  medium: {
    level: 'medium',
    maxPixelRatio: 1.5,
    shadowsEnabled: true,
    shadowMapSize: 1024,
    antialias: true,
    postProcessing: false,
    maxDrawCallsTarget: 150,
    maxTrianglesTarget: 500_000,
    foliageDensityMultiplier: 0.85,
    lodDistanceMultiplier: 1.0,
  },
  high: {
    level: 'high',
    maxPixelRatio: 2.0,
    shadowsEnabled: true,
    shadowMapSize: 2048,
    antialias: true,
    postProcessing: true,
    maxDrawCallsTarget: 500,
    maxTrianglesTarget: 2_000_000,
    foliageDensityMultiplier: 1.25,
    lodDistanceMultiplier: 1.35,
  },
};

const QUALITY_STORAGE_KEY = 'dino-sim-quality';

/**
 * Detects an appropriate default quality preset from device characteristics.
 */
export function detectDefaultQuality(): QualityLevel {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return 'medium';
  }

  const ua = navigator.userAgent ?? '';
  const isMobileUa = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  const coarsePointer =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
  const isNarrowScreen = Math.min(window.innerWidth, window.innerHeight) < 768;
  const isMobile = isMobileUa || (coarsePointer && isNarrowScreen);

  const cores = navigator.hardwareConcurrency ?? 4;
  const deviceMemory =
    (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;

  if (isMobile) {
    if (cores <= 4 || deviceMemory <= 3) {
      return 'low';
    }
    return 'medium';
  }

  if (cores <= 2 || deviceMemory <= 2) {
    return 'low';
  }
  if (cores >= 8 && deviceMemory >= 8) {
    return 'high';
  }
  return 'medium';
}

/**
 * Manages the active quality preset, optional persistence, and change listeners.
 */
export class QualityManager {
  private level: QualityLevel;
  private readonly listeners = new Set<(config: QualityPresetConfig) => void>();

  constructor(initialLevel?: QualityLevel) {
    this.level = initialLevel ?? loadStoredQuality() ?? detectDefaultQuality();
  }

  getLevel(): QualityLevel {
    return this.level;
  }

  getConfig(): QualityPresetConfig {
    return QUALITY_PRESETS[this.level];
  }

  /**
   * Changes the preset. Pass `persist: false` for automatic changes so a
   * temporary slowdown does not become the saved choice.
   */
  setLevel(level: QualityLevel, options: { persist?: boolean } = {}): void {
    if (this.level === level) {
      return;
    }
    this.level = level;
    if (options.persist !== false) {
      saveStoredQuality(level);
    }
    const config = this.getConfig();
    for (const listener of this.listeners) {
      listener(config);
    }
  }

  onChange(cb: (config: QualityPresetConfig) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }
}

function loadStoredQuality(): QualityLevel | null {
  try {
    const raw = window.localStorage.getItem(QUALITY_STORAGE_KEY);
    if (raw === 'low' || raw === 'medium' || raw === 'high') {
      return raw;
    }
  } catch {
    // Ignore storage errors in restricted contexts.
  }
  return null;
}

function saveStoredQuality(level: QualityLevel): void {
  try {
    window.localStorage.setItem(QUALITY_STORAGE_KEY, level);
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}
