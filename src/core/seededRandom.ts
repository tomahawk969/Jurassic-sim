/**
 * Deterministic pseudo-random number generator backed by FNV-1a seed hashing
 * and a Mulberry32 state step. Given the same seed, every sequence and fork is
 * completely reproducible across platforms.
 */
export class SeededRandom {
  readonly seed: string;
  private state: number;

  constructor(seed: string | number) {
    this.seed = String(seed);
    this.state = hashSeed(this.seed);
  }

  /**
   * Returns a pseudo-random floating point number in [0, 1).
   */
  next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /**
   * Returns a pseudo-random floating point number in [min, max).
   */
  range(min: number, max: number): number {
    if (max <= min) {
      return min;
    }
    return min + this.next() * (max - min);
  }

  /**
   * Returns a pseudo-random integer in [min, max] inclusive.
   */
  int(min: number, max: number): number {
    const low = Math.ceil(min);
    const high = Math.floor(max);
    if (high <= low) {
      return low;
    }
    return Math.floor(this.next() * (high - low + 1)) + low;
  }

  /**
   * Returns true with the given probability in [0, 1].
   */
  chance(probability: number): boolean {
    if (probability <= 0) {
      return false;
    }
    if (probability >= 1) {
      return true;
    }
    return this.next() < probability;
  }

  /**
   * Picks a deterministic element from a non-empty array.
   */
  pick<T>(items: readonly T[]): T {
    if (items.length === 0) {
      throw new Error('SeededRandom.pick requires a non-empty array.');
    }
    return items[this.int(0, items.length - 1)];
  }

  /**
   * Creates an independent deterministic generator derived from this seed and salt.
   */
  fork(salt: string | number): SeededRandom {
    return new SeededRandom(`${this.seed}::${String(salt)}`);
  }
}

/**
 * FNV-1a 32-bit string hash ensuring a non-zero initial Mulberry32 state.
 */
function hashSeed(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const unsigned = hash >>> 0;
  return unsigned === 0 ? 0x9e3779b9 : unsigned;
}
