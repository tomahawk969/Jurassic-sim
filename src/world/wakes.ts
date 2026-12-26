import { Vector4 } from 'three';
import type { FaunaRecord } from '../data/types';

// Six short-lived wavefronts shared by the whole lake. Work depends on
// animal count only on the CPU, never per fragment.
export class Wakes {
  readonly rings = Array.from({ length: 6 }, () => new Vector4(0, 0, -10, 0));
  private readonly emitted = new Map<number, number>();
  private cursor = 0;
  private previous = -1;
  count = 0;
  update(
    time: number,
    level: number,
    animals: readonly FaunaRecord[],
    height: (x: number, z: number) => number,
  ) {
    if (time === this.previous) return;
    if (time < this.previous) {
      this.emitted.clear();
      this.cursor = 0;
      for (const r of this.rings) r.w = 0;
    }
    this.previous = time;
    for (const [serial, t] of this.emitted) if (time - t > 3) this.emitted.delete(serial);
    for (const a of animals) {
      if (!a.active || a.state === 'die') continue;
      const sipping = a.state === 'drink' && a.mind.feeding > 0;
      const speed = Math.hypot(a.vx, a.vz);
      if (!sipping && (a.y > level + 0.04 || speed < 0.18)) continue;
      const interval = sipping ? 1.22 : Math.max(0.42, 0.99 - speed * 0.1);
      if (time - (this.emitted.get(a.mind.serial) ?? -10) < interval) continue;
      let x = a.x,
        z = a.z;
      if (sipping) {
        // Follow the snout to the first wet point on a sloping bank.
        for (let i = 0; i < 10 && height(x, z) > level; i++) {
          x += Math.sin(a.heading) * 0.32;
          z += Math.cos(a.heading) * 0.32;
        }
      }
      this.emitted.set(a.mind.serial, time);
      if (height(x, z) > level + 0.03) continue;
      this.rings[this.cursor].set(
        x,
        z,
        time,
        Math.min(1, a.scale * (sipping ? 0.57 : 0.6 + 0.12 * speed)),
      );
      this.cursor = (this.cursor + 1) % this.rings.length;
    }
    this.count = this.rings.some((r) => r.w > 0 && time - r.z < 2.7) ? this.rings.length : 0;
  }
}
