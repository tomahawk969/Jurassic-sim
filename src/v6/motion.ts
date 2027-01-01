import type { FaunaRecord, FaunaSpeciesConfig } from '../data/types';
import { Maneuver } from '../fauna/maneuver';
import { Bone, Skeleton, Vector3 } from 'three';
import { clearance, damp, reach } from '../fauna/gait';

export const activities = ['walk', 'run', 'watch', 'feed', 'drink', 'sleep'] as const;
export type Activity = (typeof activities)[number];
const turn = Math.PI * 2;
const { sin, cos, atan2, acos, hypot } = Math;
export const sides = [-1, 1] as const;

export function boneTree() {
  const nodes: Record<string, Bone> = {};
  const joint = (name: string, parent: string, x: number, y: number, z = 0) => {
    const b = (nodes[name] = new Bone());
    b.name = name;
    b.position.set(x, y, z);
    if (parent) {
      nodes[parent].worldToLocal(b.position);
      nodes[parent].add(b);
    }
    b.updateWorldMatrix(true, false);
  };
  return { nodes, joint, finish: () => ({ nodes, rig: new Skeleton(Object.values(nodes)) }) };
}

export function skeleton() {
  const { joint, finish } = boneTree();
  joint('hips', '', 0, 2.08);
  joint('chest', 'hips', 0.32, 2.03);
  joint('neck', 'chest', 1.04, 1.97);
  joint('head', 'neck', 1.66, 2.56);
  joint('jaw', 'head', 1.85, 2.46);
  for (let i = 1; i <= 6; i++)
    joint(
      'tail' + i,
      i === 1 ? 'hips' : 'tail' + (i - 1),
      -0.48 - (i - 1) * 0.72,
      [0, 2.12, 2.07, 1.98, 1.84, 1.7, 1.61][i],
    );
  for (const s of sides) {
    joint('eye' + s, 'head', 2.025, 2.68, s * 0.254);
    joint('iris' + s, 'eye' + s, 2.025, 2.68, s * 0.254);
    joint('arm' + s, 'chest', 1.035, 1.86, s * 0.388);
    joint('forearm' + s, 'arm' + s, 0.89, 1.46, s * 0.425);
    joint('hand' + s, 'forearm' + s, 1.24, 1.22, s * 0.412);
    joint('thigh' + s, 'hips', 0, 2.08, s * 0.35);
    joint('shin' + s, 'thigh' + s, 0.48, 1.26, s * 0.35);
    joint('ankle' + s, 'shin' + s, -0.28, 0.53, s * 0.35);
    joint('foot' + s, 'ankle' + s, -0.1, 0.105, s * 0.35);
  }
  return finish();
}
export type Rig = ReturnType<typeof skeleton>;
export type Ground = (x: number, z: number) => number;
export const flat: Ground = () => 0;
export const slope: Ground = (x, z) => 0.046 * sin(2.1 * x + z) + 0.045 * sin(3 * z + 0.8 * x);
const length1 = hypot(0.48, 0.82),
  length2 = hypot(0.76, 0.73);
const restThigh = atan2(-0.82, 0.48),
  restShin = atan2(-0.73, -0.76);
const meta = atan2(-0.425, 0.18);
const lower = hypot(0.18, 0.425);

// Solve in the sagittal plane after placing the metatarsus. The knee
// points forward, the hock points back and the toe pad follows the slope.
export function solveLeg(x: number, y: number, hipY: number, ankleAngle: number) {
  const dx = x - lower * cos(ankleAngle),
    dy = y - hipY - lower * sin(ankleAngle);
  const r = Math.min(
    length1 + length2 - 1e-6,
    Math.max(Math.abs(length1 - length2) + 1e-6, hypot(dx, dy)),
  );
  const knee = -acos((r * r - length1 * length1 - length2 * length2) / (2 * length1 * length2));
  const thigh = atan2(dy, dx) - atan2(length2 * sin(knee), length1 + length2 * cos(knee));
  return {
    thigh: thigh - restThigh,
    shin: knee - (restShin - restThigh),
    ankle: ankleAngle - (thigh + knee) - (meta - restShin),
  };
}

export class Motion {
  maneuver?: Maneuver;
  time = 0;
  stride = 0.12;
  weights = { walk: 0, run: 0, watch: 0, feed: 0, drink: 0, sleep: 0 };
  readonly contacts = sides.map(() => new Vector3());
  constructor(initial: Activity = 'walk') {
    this.weights[initial] = 1;
  }
  step(dt: number, action: Activity, spec?: FaunaSpeciesConfig, animal?: FaunaRecord, swim = 0) {
    if (animal && spec && spec.locomotion !== 'aquatic' && spec.locomotion !== 'flying') {
      this.maneuver ??= new Maneuver(spec, animal, this.time);
      this.maneuver.advance(spec, animal, swim, dt);
    }
    this.time += dt;
    for (const key of activities)
      this.weights[key] = damp(this.weights[key], Number(action === key), dt, 4.2);
    this.stride = (this.stride + dt * (this.weights.walk * 0.79 + this.weights.run * 1.59)) % 1;
  }
  pose(
    { nodes: b, rig }: Rig,
    ground: Ground = flat,
    strideLength?: number,
    articulate?: () => void,
    arc = 0,
  ) {
    const { walk, run, watch, feed, drink, sleep } = this.weights;
    const t = this.time,
      v = walk + run,
      phase = turn * this.stride,
      down = feed + drink;
    const breathe = sin(t * 2.15);
    const lift = (0.037 * walk + 0.09 * run) * -cos(2 * phase + 0.5);
    const hipY = 2.08 + lift - 0.1 * run - 0.35 * down - 1.115 * sleep;
    b.hips.position.y = hipY;
    const path = this.maneuver;
    const transfer = path ? 0.06 * path.chest * v : 0;
    b.hips.position.z = 0.043 * v * sin(phase) - transfer;
    b.chest.scale.set(1, 1 + 0.009 * breathe, 1 + 0.022 * breathe + 0.018 * run);
    b.chest.rotation.set(
      0.028 * v * sin(phase),
      0.028 * v * cos(phase),
      0.009 * breathe - 0.19 * down - 0.125 * sleep,
    );
    const chew = sin(6 * t + 0.3);
    b.neck.rotation.set(
      0,
      0.042 * sin(t * 1.6) + 0.31 * watch * sin(t * 1.8) + 0.42 * sleep,
      0.032 * v * cos(phase * 2 - 0.34) +
        0.09 * watch -
        0.115 * (1 - down - sleep) -
        0.94 * down -
        0.52 * sleep -
        0.09 * run +
        0.042 * chew * feed +
        0.17 * drink * (0.5 + 0.5 * sin(t * 2.75)) ** 5,
    );
    b.head.rotation.set(
      0.075 * watch * sin(t * 2),
      0.12 * watch * sin(t * 1.8 + 0.35) - 0.015 * v * sin(phase),
      -0.022 * v * cos(2 * phase) +
        0.023 * sin(t * 1.7) -
        0.18 * down +
        0.223 * sleep +
        0.07 * run +
        0.063 * (1 - down - sleep),
    );
    b.jaw.rotation.z =
      -(
        0.054 * walk +
        0.026 * walk * breathe +
        0.13 * run +
        0.29 * watch * (0.5 - 0.5 * cos(t * 2.6)) +
        feed * (0.13 + 0.108 * chew) +
        drink * (0.063 + 0.049 * sin(4 * t))
      ) *
      (1 - sleep);
    for (let i = 1; i <= 6; i++) {
      const lag = 0.43 * i;
      b['tail' + i].rotation.set(
        0,
        0.032 * v * sin(phase - lag) + 0.012 * sin(t * 1.54 - lag) + 0.21 * sleep,
        0.007 * v * sin(2 * phase - lag) +
          0.003 * sin(t - lag) -
          0.023 * down +
          (i < 3 ? 0.045 : -0.025) * sleep,
      );
    }
    const blinkTime = (((t + 0.22) % 3.45) - 1.725) / 0.067;
    const blink = Math.exp(-blinkTime * blinkTime);
    // The simulation advances phase by metres travelled. The isolated
    // study and exported clips retain their individually authored strides.
    const travel = strideLength === undefined ? 2.45 * walk + 2.96 * run : strideLength * v;
    const duty = strideLength === undefined ? 0.62 - 0.12 * run : 0.59 - 0.09 * run;
    for (const [i, s] of sides.entries()) {
      b['eye' + s].scale.y = Math.max(0.012, (1 - blink) * (1 - sleep));
      b['iris' + s].rotation.y = s * (0.22 * sin(2 * t) + 0.2 * watch * sin(t * 3));
      b['arm' + s].rotation.z =
        s * 0.18 * v * sin(phase - 0.36) +
        0.11 * watch -
        0.24 * (1 - down - sleep) -
        0.65 * down -
        0.77 * sleep;
      b['forearm' + s].rotation.z =
        -0.14 * run + 0.23 * (1 - down - sleep) + 0.07 * sin(t * 1.9) + 0.05 * down + 0.94 * sleep;
      b['hand' + s].rotation.z = 0.11 * sin(phase + 0.6) * v * s + 0.2 * down + 0.94 * sleep;
      const f = (this.stride + 0.5 * i) % 1;
      const step = clearance(f, duty) * v;
      const support = reach(f, duty);
      const toeYaw = (path?.sweep ?? 0) * support * v;
      const x =
        -0.1 + travel * (path?.strideScale ?? (1 + s * arc)) * support +
        s * 0.35 * sin(toeYaw) + 0.14 * sleep + 0.11 * s * (1 - v - sleep);
      const z = s * 0.35;
      const angle = atan2(ground(x + 0.26, z) - ground(x - 0.08, z), 0.34);
      const y = ground(x, z) + 0.105 + step * (0.265 + 0.14 * run);
      this.contacts[i].set(x, y, z);
      const hock = meta - 0.42 * step - 0.29 * sleep + 0.06 * down;
      const r = solveLeg(x, y, hipY, hock);
      b['thigh' + s].position.z = z - b.hips.position.z;
      b['thigh' + s].rotation.z = r.thigh;
      b['shin' + s].rotation.z = r.shin;
      b['ankle' + s].rotation.z = r.ankle;
      b['foot' + s].rotation.y = toeYaw;
      b['foot' + s].rotation.z = angle - (hock - meta) - step * 0.3;
      const stance = f < duty ? sin((Math.PI * f) / duty) ** 2 : 0;
      const load = v * stance * (1 + 0.36 * run);
      const thighWidth = 1 + 0.11 * s * arc * v + 0.084 * load - 0.021 * step;
      const calfWidth = 1 + 0.052 * load - 0.016 * step;
      // Cancel inherited lateral scale before the ankle and toes.
      b['thigh' + s].scale.z = thighWidth;
      b['shin' + s].scale.z = calfWidth / thighWidth;
      b['ankle' + s].scale.z = 1 / calfWidth;
    }
    articulate?.();
    b.hips.updateMatrixWorld(true);
    rig.update();
  }
}
