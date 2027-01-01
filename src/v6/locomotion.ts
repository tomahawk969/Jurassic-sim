import { fly } from './flight';
import { paddle, waterAnimal } from './freshwater';
import { Vector3 } from 'three';
import type { FaunaRecord, FaunaSpeciesConfig } from '../data/types';
import { clearance, contactFraction, reach, strideMetres } from '../fauna/gait';
import { Motion, sides, type Rig, type Activity } from './motion';
import { anatomy } from './profiles';
import { kneeBend } from './species';

const { sin, cos, hypot, atan2, PI } = Math;
const turn = PI * 2;

export function activity(a: FaunaRecord, spec?: FaunaSpeciesConfig): Activity {
  const speed = Math.hypot(a.vx, a.vz);
  // Roosting and basking include the approach to the resting place.
  if (a.state === 'die') return 'sleep';
  if (a.state === 'sleep') {
    const approaching = spec?.locomotion === 'flying' || spec?.locomotion === 'semiaquatic';
    return approaching && speed >= 0.03 ? 'walk' : 'sleep';
  }
  if (a.mind.feeding > 0) {
    if (a.state === 'drink') return 'drink';
    if (a.state === 'graze') return 'feed';
  }
  if (speed < 0.03) {
    // Even a stationary defensive turn needs alternating support feet.
    if (spec && spec.locomotion !== 'flying' && spec.locomotion !== 'aquatic' &&
        Math.abs(a.turnRate) > 0.12) return 'walk';
    return 'watch';
  }
  if (a.state === 'hunt' && spec && speed < 1.25 * spec.walkSpeedMps) return 'walk';
  return a.state === 'hunt' || a.state === 'flee' ? 'run' : 'walk';
}

// The knee is the intersection of two circles centred on the hip and
// planted foot. Reverse the bend for an elbow. Anchor the toe pad directly
// so long strides never pull a planted foot out of contact.
export function poseSpecies(
  spec: FaunaSpeciesConfig,
  rig: Rig,
  motion: Motion,
  turnState?: { turnRate: number; lookTurn: number; tailTurn: number },
  swim = spec.locomotion === 'aquatic' ? 1 : 0,
) {
  // The outside feet travel a longer arc. Preserve the existing gait cycle and lift.
  const yaw = turnState ? Math.tanh(turnState.turnRate / spec.turnSpeedRadps) : 0;
  const arc = 0.215 * yaw;
  const path = motion.maneuver;
  const bend = () => {
    if (!turnState) return;
    const b = rig.nodes;
    const weight = 1 - motion.weights.sleep - 0.72 * (motion.weights.feed + motion.weights.drink);
    const rate = (path?.chest ?? yaw) * weight;
    const aim = turnState.lookTurn * weight;
    const shore = spec.locomotion === 'semiaquatic';
    const turtle = spec.id === 'proganochelys';
    // Crocodilian skulls stay closer to the spine in a swimming turn.
    // Keep the turtle's shell rigid and let the neck and paddles do the work.
    const gazeScale = shore && !turtle ? 0.8 - 0.28 * swim : 1;
    const gaze = aim * gazeScale;
    const neck = path ? path.neck * weight * gazeScale : gaze;
    const heavy = spec.locomotion === 'quadruped';
    if (!turtle) {
      const twist = shore ? 0.15 + 0.075 * swim : heavy ? 0.106 : path ? 0.17 : 0.145;
      b.chest.rotation.y += rate * twist;
      b.chest.rotation.x -= rate * (heavy ? 0.036 : path ? 0.064 : 0.061);
    }
    b.neck.rotation.y += neck * (heavy ? 0.208 : 0.245);
    b.head.rotation.y += gaze * 0.165 + (gaze - neck) * 0.15;
    // Counter-roll the head as the ribcage leans into the turn.
    if (!turtle && path) b.head.rotation.x += rate * (heavy ? 0.024 : 0.05);
    // Part of the lateral stroke becomes a sustained arc in a fast turn.
    // The base follows the hips while the tip follows the delayed yaw.
    const effort = shore ? Math.abs(rate) * swim : 0;
    const arcScale = turtle ? 0.005 : shore ? 0.016 + 0.005 * swim : 0.016;
    for (let j = 1; j <= 6; j++) {
      const joint = b['tail' + j].rotation;
      joint.y *= 1 - 0.52 * effort;
      const follow = path
        ? path.trail[j - 1] * weight * (4.7 + 0.55 * j)
        : rate * (6 - j) + turnState.tailTurn * weight * j;
      joint.y -= follow * arcScale;
    }
  };
  if (spec.id === 'pterosaur' || (!spec.isDinosaur && waterAnimal(spec))) {
    if (spec.id === 'pterosaur') fly(rig, motion);
    else paddle(spec, rig, motion, swim, yaw);
    bend();
    rig.nodes.hips.updateMatrixWorld(true);
    rig.rig.update();
    return;
  }
  const stride = strideMetres(
    spec.id,
    spec.bodyHeightM,
    spec.locomotion === 'biped' || spec.id === 'spinosaurus',
  );
  if (spec.id === 'allosaurus') {
    motion.pose(rig, undefined, stride, bend, arc);
    return;
  }
  const p = anatomy[spec.id],
    b = rig.nodes;
  const { walk, run, feed, drink, sleep, watch } = motion.weights;
  const speed = (walk + run) * (1 - swim),
    down = feed + drink;
  const time = motion.time,
    cycle = motion.stride * turn;
  const hip = p.hip[1],
    biped = !!p.arm;
  const drop =
    p.rest * sleep +
    hip * ((0.018 + 0.022 * run) * speed * (1 + cos(cycle * 2 + 0.24)) + 0.079 * down);
  const transfer = (path?.chest ?? 0) * (biped ? 0.043 : 0.025);
  const sway = hip * speed * ((biped ? 0.026 : 0.014) * sin(cycle) - transfer);
  b.hips.position.set(0, hip - drop, sway);
  b.hips.rotation.x = 0;
  b.chest.rotation.set(0, 0, 0);
  b.chest.scale.set(1, 1 + 0.007 * sin(time * 2.1), 1 + 0.019 * sin(time * 2.1));
  const glance = sin(time * 1.52) * (0.039 + 0.198 * watch);
  const dip = p.bow * down + sleep * p.bow * 0.459;
  const breathe = 0.011 * sin(time * 2.1);
  b.neck.rotation.set(
    0,
    glance + 0.288 * sleep,
    breathe + 0.017 * speed * cos(cycle * 2) - dip + 0.082 * watch,
  );
  const nod = sin(time * 5.6) * 0.04 * feed + 0.094 * drink * (0.5 + 0.5 * sin(time * 2.11)) ** 6;
  b.head.rotation.set(
    0.061 * watch * cos(time),
    glance * 0.55,
    -breathe + nod - 0.013 * speed * cos(cycle * 2) + dip * 0.65 - 0.056 * watch,
  );
  b.jaw.rotation.z = -(
    (p.face === 'hunter' || p.face === 'blade' || p.face === 'long'
      ? ((p.face === 'long' ? 0.072 : 0.046) + 0.022 * sin(time * 2.1)) * walk + 0.128 * run
      : 0.026 * run) +
    (0.089 + 0.072 * cos(time * 6)) * feed +
    0.051 * drink +
    watch * (biped ? 0.207 : 0.077) * (0.5 + 0.5 * sin(time * 2.44))
  );
  for (let j = 1; j <= 6; j++) {
    b['tail' + j].rotation.set(
      0,
      0.026 * speed * sin(cycle - j * 0.42) + 0.011 * sin(time * 1.34 - j * 0.43) + 0.168 * sleep,
      0.006 * speed * sin(2 * cycle - j * 0.39) - 0.014 * down - (j < 3 ? 0.038 : 0) * sleep,
    );
  }
  const duty = contactFraction(biped, false) * (1 - run) + contactFraction(biped, true) * run;
  for (const [i, side] of sides.entries()) {
    const blink = (((time + 0.29) % 3.41) - 1.7) / 0.073;
    b['eye' + side].scale.y = Math.max(0.016, (1 - Math.exp(-blink * blink)) * (1 - sleep));
    if (p.arm)
      b['arm' + side].rotation.z =
        0.136 * side * speed * sin(cycle - 0.43) +
        0.029 * sin(time * 2) +
        1.023 * sleep -
        0.093 * down;
    for (const front of [false, true]) {
      if (front && biped) continue;
      const [x, y, spread] = front ? p.shoulder : p.hip;
      const k = (front ? 'front' : 'back') + side;
      const phase = (motion.stride + i * 0.5 + (front ? 0.76 - 0.24 * run : 0)) % 1;
      const lift = clearance(phase, duty) * speed;
      const support = reach(phase, duty);
      const toeYaw = (path?.sweep ?? 0) * speed * support;
      // Rotate the footprint about the hips, limiting lateral reach so
      // forefeet on the inside never cross the body's centre line.
      const dx =
        stride * speed * (path?.strideScale ?? (1 + side * arc)) * support +
        side * spread * sin(toeYaw) + x * (cos(toeYaw) - 1) +
        sleep * (front ? 0.18 : -0.116) * y;
      const lateral = Math.min(spread * 0.63, y * 0.19);
      const dz = Math.max(-lateral, Math.min(lateral, -x * sin(toeYaw) + side * spread * (cos(toeYaw) - 1)));
      const dy = -0.939 * y + drop + lift * y * (0.114 + 0.057 * run);
      const bend = kneeBend(p, front) * y;
      const len = hypot(dx, dy),
        a = hypot(bend, 0.399 * y),
        d = hypot(bend, 0.54 * y);
      const along = (a * a - d * d + len * len) / (2 * len);
      const off = Math.sqrt(Math.max(0, a * a - along * along)) * (front ? -1 : 1);
      const kx = (dx * along - dy * off) / len,
        ky = (dy * along + dx * off) / len;
      b[k].position.z = side * spread - sway * 0.42;
      b[k].rotation.z = atan2(ky, kx) - atan2(-0.399 * y, bend);
      const stance = phase < duty ? sin((PI * phase) / duty) ** 2 : 0;
      const load = speed * stance * (1 + 0.36 * run);
      b[k].scale.z = 1 + 0.11 * side * arc * speed + 0.084 * load - 0.021 * lift;
      b[k + 'Knee'].scale.z = 1 + 0.052 * load - 0.016 * lift;
      b[k + 'Knee'].position.set(x + kx, y - hip + ky, side * spread - sway + dz * 0.48);
      b[k + 'Knee'].rotation.z = atan2(dy - ky, dx - kx) - atan2(-0.54 * y, -bend);
      b[k + 'Foot'].position.set(x + dx, y - hip + dy, side * spread - sway + dz);
      b[k + 'Foot'].rotation.y = toeYaw;
      b[k + 'Foot'].rotation.z = -0.192 * lift;
      const index = i + (front ? 2 : 0);
      (motion.contacts[index] ??= new Vector3()).set(x + dx, y + dy - drop, side * spread + dz);
    }
  }
  if (swim > 0) {
    const stroke = path?.phase ?? time * 2.94;
    const power = path ? path.effort * (1 - sleep) : walk + run;
    b.hips.rotation.x = swim * (0.018 + 0.047 * power) * sin(stroke - 0.66);
    for (let j = 1; j <= 6; j++)
      b['tail' + j].rotation.y += swim * (0.016 + 0.113 * power) *
        (0.48 + 0.14 * j) * sin(stroke - j * 0.58);
    for (const side of sides) {
      const k = 'back' + side;
      const kick = swim * (-1.235 + (0.038 + power * 0.095) * sin(stroke) * side);
      for (const key of [k + 'Knee', k + 'Foot']) {
        const { x, y } = b[key].position;
        b[key].position.x = x * cos(kick) - y * sin(kick);
        b[key].position.y = x * sin(kick) + y * cos(kick);
        b[key].rotation.z += kick * (key.endsWith('Foot') ? 2.18 : 1);
      }
      b[k].rotation.z += kick;
      b['arm' + side].rotation.z -= 0.86 * swim;
    }
  }
  bend();
  b.hips.updateMatrixWorld(true);
  rig.rig.update();
}
