import type { FaunaRecord } from '../data/types';

function forward(from: number, to: number, period: number, alpha: number) {
  return (from + (to - from + (to < from ? period : 0)) * alpha) % period;
}

// The simulation mutates pooled records in place. Copy numeric values before
// each fixed tick, including the birth serial rather than just the pool index.
type Snapshot = Pick<
  FaunaRecord,
  'x' | 'y' | 'z' | 'vx' | 'vz' | 'heading' | 'tailTurn' | 'lookTurn' | 'turnRate' | 'pitch' | 'bank' | 'stridePhase' | 'completedStrides' | 'animPhase'
> & { serial: number };

export class FaunaFrames {
  private readonly previous: (Snapshot | undefined)[] = [];
  private readonly visual: FaunaRecord[] = [];

  capture(pool: readonly FaunaRecord[]) {
    for (let i = 0; i < pool.length; i++) {
      const a = pool[i];
      if (!a.active) {
        this.previous[i] = undefined;
        continue;
      }
      const p = (this.previous[i] ??= {} as Snapshot);
      p.serial = a.mind.serial;
      p.x = a.x;
      p.y = a.y;
      p.z = a.z;
      p.vx = a.vx;
      p.vz = a.vz;
      p.turnRate = a.turnRate;
      p.lookTurn = a.lookTurn;
      p.tailTurn = a.tailTurn;
      p.heading = a.heading;
      p.pitch = a.pitch;
      p.bank = a.bank;
      p.stridePhase = a.stridePhase;
      p.completedStrides = a.completedStrides;
      p.animPhase = a.animPhase;
    }
  }

  sample(pool: readonly FaunaRecord[], alpha: number): readonly FaunaRecord[] {
    this.visual.length = pool.length;
    for (let i = 0; i < pool.length; i++) {
      const a = pool[i],
        p = this.previous[i];
      const v = (this.visual[i] ??= { ...a });
      Object.assign(v, a);
      if (!a.active || !p || p.serial !== a.mind.serial) continue;
      v.x = p.x + (a.x - p.x) * alpha;
      v.y = p.y + (a.y - p.y) * alpha;
      v.z = p.z + (a.z - p.z) * alpha;
      v.vx = p.vx + (a.vx - p.vx) * alpha;
      v.vz = p.vz + (a.vz - p.vz) * alpha;
      const turn = a.heading - p.heading;
      v.heading = p.heading + Math.atan2(Math.sin(turn), Math.cos(turn)) * alpha;
      v.turnRate = p.turnRate + (a.turnRate - p.turnRate) * alpha;
      v.lookTurn = p.lookTurn + (a.lookTurn - p.lookTurn) * alpha;
      v.tailTurn = p.tailTurn + (a.tailTurn - p.tailTurn) * alpha;
      v.pitch = p.pitch + (a.pitch - p.pitch) * alpha;
      v.bank = p.bank + (a.bank - p.bank) * alpha;
      const laps = a.completedStrides - p.completedStrides;
      v.stridePhase = laps > 0
        ? (p.stridePhase + (a.stridePhase - p.stridePhase + laps) * alpha) % 1
        : forward(p.stridePhase, a.stridePhase, 1, alpha);
      v.animPhase = forward(p.animPhase, a.animPhase, 200 * Math.PI, alpha);
    }
    return this.visual;
  }
}
