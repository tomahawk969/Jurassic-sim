import * as T from 'three';
import { strideMetres, clearance, contactFraction, reach } from '../src/fauna/gait.ts';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { writeFileSync } from 'node:fs';
global.FileReader = class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend();
  }
};
const { sin, cos, PI } = Math;
// Sagittal sections: forward, height, lateral radius, vertical radius.
const profiles = {
  allosaurus: [
    [-4.8, 1.55, 0.008, 0.01],
    [-4, 1.54, 0.05, 0.065],
    [-3, 1.63, 0.11, 0.14],
    [-2, 1.83, 0.19, 0.24],
    [-1, 1.98, 0.32, 0.43],
    [-0.35, 1.94, 0.49, 0.64],
    [0.35, 1.82, 0.53, 0.68],
    [1, 1.81, 0.39, 0.52],
    [1.38, 1.98, 0.25, 0.37],
    [1.58, 2.38, 0.21, 0.32],
    [1.84, 2.57, 0.24, 0.32],
    [2.11, 2.55, 0.23, 0.31],
    [2.52, 2.49, 0.16, 0.21],
    [2.7, 2.48, 0.115, 0.155],
    [2.76, 2.47, 0.005, 0.01],
  ],
  stegosaurus: [
    [-4.3, 1.73, 0.012, 0.02],
    [-3.7, 1.67, 0.09, 0.11],
    [-2.8, 1.59, 0.16, 0.195],
    [-1.8, 1.63, 0.27, 0.34],
    [-1, 1.74, 0.48, 0.62],
    [-0.3, 1.72, 0.72, 0.92],
    [0.48, 1.53, 0.79, 0.96],
    [1.15, 1.31, 0.62, 0.75],
    [1.65, 1.19, 0.4, 0.51],
    [2, 1.12, 0.27, 0.315],
    [2.48, 0.98, 0.16, 0.2],
    [2.69, 0.93, 0.18, 0.22],
    [2.94, 0.87, 0.13, 0.145],
    [3.13, 0.83, 0.008, 0.018],
  ],
  brachiosaurus: [
    [-8, 2.35, 0.02, 0.025],
    [-6, 2.58, 0.13, 0.16],
    [-4, 3.17, 0.32, 0.38],
    [-2, 3.74, 0.69, 0.81],
    [-0.6, 3.89, 1.19, 1.46],
    [1, 3.86, 1.48, 1.85],
    [2.64, 4.08, 1.38, 1.91],
    [3.8, 4.58, 1, 1.47],
    [4.55, 5.37, 0.78, 1.31],
    [5.4, 6.97, 0.59, 1.24],
    [6.32, 8.89, 0.45, 0.96],
    [7, 10.26, 0.35, 0.65],
    [7.49, 10.98, 0.3, 0.42],
    [7.88, 11.22, 0.39, 0.55],
    [8.19, 11.15, 0.36, 0.51],
    [8.57, 10.99, 0.29, 0.31],
    [8.68, 10.98, 0.01, 0.02],
  ],
};
for (const [name, profile] of Object.entries(profiles)) {
  const predator = name === 'allosaurus',
    tall = name === 'brachiosaurus';
  const root = new T.Group(),
    tracks = [],
    parts = new Map();
  const skin = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.83 });
  const base = tall ? 0x887352 : predator ? 0xa46540 : 0x797e50;
  const horn = 0x43352b;
  const cycle = Array.from({ length: 49 }, (_, i) => i / 48);
  function group(id, x, y, z, angle) {
    const g = new T.Group();
    g.name = id;
    g.position.set(x, y, z);
    root.add(g);
    parts.set(g, []);
    g.userData.swing = angle;
    if (Math.abs(angle) === 0.12)
      tracks.push(
        new T.QuaternionKeyframeTrack(
          id + '.quaternion',
          cycle,
          cycle.flatMap((t) =>
            new T.Quaternion()
              .setFromAxisAngle(new T.Vector3(0, 0, 1), -cos(t * 2 * PI) * angle)
              .toArray(),
          ),
        ),
      );
    return g;
  }
  const body = group('Spine', 0, 0, 0);
  function add(g, geo, color) {
    const p = geo.attributes.position,
      colors = [];
    for (let i = 0; i < p.count; i++) {
      const c = typeof color === 'function' ? color(i) : new T.Color(color);
      colors.push(c.r, c.g, c.b);
    }
    geo.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
    geo.deleteAttribute('uv');
    geo.translate(-g.position.x, -g.position.y, -g.position.z);
    parts.get(g).push(geo);
  }
  function oval(g, x, y, z, a, b, c, color, tilt = 0) {
    add(g, new T.SphereGeometry(1, 16, 10).scale(a, b, c).rotateZ(tilt).translate(x, y, z), color);
  }
  function spike(g, start, end, r, color) {
    const a = new T.Vector3(...start),
      b = new T.Vector3(...end),
      dir = b.clone().sub(a);
    const center = a.lerp(b, 0.5);
    add(
      g,
      new T.CylinderGeometry(0.004, r, dir.length(), 10)
        .applyQuaternion(
          new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), dir.normalize()),
        )
        .translate(...center),
      color,
    );
  }
  // Smooth elliptical rings along the trunk or down each limb.
  function loft(g, rows, z, vertical = false, tint = base, n = 24) {
    const curves = [0, 1, 2, 3].map(
      (k) =>
        new T.CatmullRomCurve3(
          rows.map((r, i) => new T.Vector3(i, r[k], 0)),
          false,
          'catmullrom',
        ),
    );
    const count = (rows.length - 1) * (vertical ? 3 : 9),
      pos = [],
      idx = [],
      colors = [];
    for (let j = 0; j <= count; j++) {
      const [x, y, w, h] = curves.map((c) => c.getPoint(j / count).y);
      for (let i = 0; i < n; i++) {
        const a = (i * 2 * PI) / n,
          v = cos(a),
          u = sin(a);
        pos.push(x + (vertical ? h * v : 0), y + (vertical ? 0 : h * v), z + w * u);
        const phase = (tall ? 3.6 : 7.8) * x + 1.7 * sin(y * 3 + u) + 0.7 * sin(x * 11 + v * 6);
        const band = Math.max(0, Math.min(1, (sin(phase) + v * 0.9 - 0.47) * 2));
        const c = new T.Color(tint);
        if (!vertical)
          c.multiplyScalar(1 - 0.45 * band - 0.24 * v).lerp(
            new T.Color(0xd6b98a),
            Math.max(0, -v - 0.23) * 0.84,
          );
        if (vertical && tint === base) {
          const f = j / count;
          c.multiplyScalar(0.85 + 0.1 * cos(f * 11 + u * 2) + 0.05 * sin(phase) * sin(a));
          if (f > 0.72) c.lerp(new T.Color(0x483829), (0.55 * (f - 0.72)) / 0.28);
        }
        colors.push(c.multiplyScalar(0.94 + 0.06 * sin(phase * 4 + u * 23)));
        const k = j * n + i,
          l = j * n + ((i + 1) % n);
        if (j) idx.push(k - n, l - n, k, l - n, l, k);
      }
    }
    for (let i = 1; i < n - 1; i++) {
      const k = count * n;
      idx.push(0, i + 1, i, k, k + i, k + i + 1);
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    add(g, geo, (i) => colors[i]);
  }
  loft(body, profile, 0, false, base, 32);
  for (const s of [-1, 1]) {
    const [x, y, z, r, tip, lip] = tall
      ? [7.92, 11.32, 0.373, 0.082, 8.59, 10.91]
      : predator
        ? [2.07, 2.64, 0.222, 0.055, 2.69, 2.4]
        : [2.73, 0.99, 0.165, 0.036, 3.05, 0.82];
    oval(body, x, y, s * z, r * 1.29, r * 1.08, r * 0.46, 0x503725);
    oval(body, x, y, s * z, r * 1.07, r * 0.9, r * 0.5, 0x221d19);
    oval(
      body,
      x + r * 0.12,
      y + r * 0.82,
      s * (z + r * 0.27),
      r * 1.39,
      r * 0.39,
      r * 0.31,
      base,
      -0.13,
    );
    oval(
      body,
      x + r * 0.1,
      y - r * 0.89,
      s * (z + r * 0.21),
      r * 1.25,
      r * 0.24,
      r * 0.28,
      base,
      0.08,
    );
    oval(
      body,
      x + r * 0.18,
      y + r * 0.26,
      s * (z + r * 0.74),
      r * 0.105,
      r * 0.1,
      r * 0.068,
      0xffebbc,
    );
    oval(body, x, y, s * (z + r * 0.33), r * 0.62, r * 0.62, r * 0.33, 0xb37525);
    oval(body, x, y, s * (z + r * 0.58), r * 0.38, r * 0.46, r * 0.17, 0x151412);
    oval(
      body,
      tip - r * 2,
      lip + 2.6 * r,
      s * (tall ? 0.294 : predator ? 0.143 : 0.105),
      r * 0.68,
      r * 0.37,
      r * 0.3,
      0x36261d,
    );
    oval(
      body,
      (x + tip) / 2,
      lip + 0.33 * r,
      s * (tall ? 0.286 : predator ? 0.148 : 0.106),
      (tip - x) * 0.51,
      r * 0.29,
      r * 0.96,
      0x452f26,
      -0.09,
    );
    if (predator) {
      oval(body, 2.36, 2.35, s * 0.096, 0.304, 0.068, 0.069, 0xb4784c, -0.045);
      spike(body, [2.14, 2.76, s * 0.136], [2.054, 2.929, s * 0.21], 0.107, 0x823b24);
      oval(body, 2.1, 2.72, s * 0.17, 0.17, 0.062, 0.061, base, -0.22);
    }
    for (const front of [false, true]) {
      const arm = front && predator;
      const X = front ? (tall ? 3.27 : 1.33) : -0.25,
        Y = front ? (tall ? 4.44 : predator ? 1.83 : 1.27) : tall ? 3.85 : 1.87;
      const Z = s * (tall ? 0.92 : arm ? 0.304 : predator ? 0.41 : front ? 0.48 : 0.61);
      const g = group(
        (front ? 'Fore' : 'Hind') + (s > 0 ? 'L' : 'R'),
        X,
        Y,
        Z,
        (front ? -s : s) * (arm ? 0.12 : tall ? 0.095 : 0.18),
      );
      if (arm) {
        loft(
          g,
          [
            [1.11, 2.104, 0.012, 0.012],
            [1.16, 2.03, 0.073, 0.088],
            [1.24, 1.94, 0.11, 0.136],
            [1.21, 1.72, 0.12, 0.135],
            [1.14, 1.43, 0.083, 0.085],
            [1.32, 1.29, 0.072, 0.105],
            [1.51, 1.18, 0.045, 0.06],
            [1.56, 1.09, 0.03, 0.056],
          ],
          Z,
          true,
        );
        for (let d = -1; d <= 1; d++)
          spike(g, [1.56, 1.12, Z + d * 0.028], [1.62, 0.992, Z + d * 0.054], 0.023, horn);
        continue;
      }
      const w = tall ? (front ? 0.42 : 0.48) : predator ? 0.224 : front ? 0.166 : 0.245;
      const knee = predator ? 0.47 : tall ? 0.25 : 0.17,
        ankle = predator ? -0.21 : tall ? -0.09 : -0.06;
      const rows = [
        [0, 1.19, 0.04, 0.06],
        [0, 1.14, 0.65, 0.87],
        [0, 1, 1.12, 1.55],
        [knee * 0.47, 0.82, 1.36, 1.88],
        [knee * 0.89, 0.72, 1.13, 1.46],
        [knee, 0.62, 0.93, 1.17],
        [knee * 0.36, 0.49, 0.88, 1.14],
        [ankle, 0.29, 0.52, 0.59],
        [0, 0.132, 0.45, 0.53],
        [0.045, 0.07, 0.69, 0.84],
        [0.05, 0.011, 0.73, 0.91],
      ];
      loft(
        g,
        rows.map(([dx, h, a, b]) => [X + dx, Y * h, w * a, w * b]),
        Z,
        true,
        base,
        14,
      );
      for (let d = -1; d <= 1; d++) {
        const len = w * (predator ? 1.16 : 0.65) * (d ? 0.8 : 1);
        oval(g, X + len, w * 0.37, Z + d * w * 0.49, len, w * 0.365, w * 0.317, base, -0.07);
        spike(
          g,
          [X + 1.68 * len, w * 0.33, Z + d * w * 0.49],
          [X + len * (predator ? 2.57 : 2.17), 0.012, Z + d * w * 0.58],
          w * 0.235,
          horn,
        );
      }
    }
  }
  if (name === 'stegosaurus') {
    for (let i = 0; i < 18; i++) {
      const t = i / 17,
        x = -3.13 + t * 5.54;
      const j = profile.findIndex((r) => r[0] > x),
        a = profile[j - 1],
        b = profile[j];
      const y = T.MathUtils.lerp(a[1] + a[3], b[1] + b[3], (x - a[0]) / (b[0] - a[0])) - 0.09;
      const h = 0.24 + 0.87 * sin(PI * t) ** 2,
        z = i % 2 ? 0.093 : -0.093;
      loft(
        body,
        [
          [x - 0.13 * h, y + h, 0.009, 0.012],
          [x - 0.12 * h, y + h * 0.78, 0.046, 0.184 * h],
          [x, y + h * 0.37, 0.074, 0.285 * h],
          [x, y, 0.079, 0.16 * h],
        ],
        z,
        true,
        i % 2 ? 0xa55532 : 0x90442a,
        12,
      );
    }
    for (const s of [-1, 1])
      for (const x of [-3.6, -3.99])
        spike(body, [x, 1.683, 0], [x - 0.31, 1.94, s * 0.66], 0.095, 0xc4ab83);
  }
  for (const [g, geos] of parts) g.add(new T.Mesh(mergeGeometries(geos), skin));
  const rest = new T.Box3().setFromObject(root, true);
  const intendedHeight = tall ? 12 : predator ? 3.4 : 4.2;
  const stride =
    (strideMetres(name, intendedHeight, predator) * (rest.max.y - rest.min.y)) / intendedHeight;
  // The ankle follows a contact path, the knee flexes, and the planted toes stay level.
  function makeTargets(mesh, positions) {
    const geo = mesh.geometry;
    geo.morphAttributes.position = positions;
    geo.morphAttributes.normal = positions.map((p) => {
      const copy = new T.BufferGeometry();
      copy.setIndex(geo.index);
      copy.setAttribute('position', p);
      copy.computeVertexNormals();
      return copy.attributes.normal;
    });
    mesh.updateMorphTargets();
  }
  for (const [g] of parts) {
    if (!g.userData.swing || (predator && g.name.startsWith('Fore'))) continue;
    const mesh = g.children[0];
    mesh.name = g.name + 'Skin';
    const p = mesh.geometry.attributes.position;
    const h = g.position.y,
      forward = p.clone(),
      up = p.clone();
    for (let k = 0; k < p.count; k++) {
      const f = -p.getY(k) / h;
      const weight = T.MathUtils.smoothstep(f, 0.02, 0.85);
      const joint =
        Math.exp(-(((f - 0.39) / 0.19) ** 2)) - 0.55 * Math.exp(-(((f - 0.68) / 0.12) ** 2));
      const flex = (g.name.startsWith('Fore') ? -1 : 1) * joint * h * (tall ? 0.043 : 0.092);
      forward.setX(k, p.getX(k) + stride * 0.36 * weight);
      up.setX(k, p.getX(k) + flex);
      up.setY(k, p.getY(k) + h * (tall ? 0.08 : 0.128) * T.MathUtils.smoothstep(f, 0.08, 0.78));
    }
    makeTargets(mesh, [forward, up]);
  }
  // Bend the neck progressively, keeping facial details attached to the skull.
  const torso = body.children[0];
  torso.name = 'Torso';
  const geo = torso.geometry;
  const pos = geo.attributes.position;
  const lowered = pos.clone();
  const pivot = tall ? 3.65 : predator ? 1.04 : 1.49;
  const height = tall ? 4.64 : predator ? 1.85 : 1.24;
  const bend = tall ? -1.51 : predator ? -1.53 : -0.47;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i),
      y = pos.getY(i);
    const factor = T.MathUtils.smoothstep(x, pivot - 0.28, pivot + (tall ? 1.42 : 0.68));
    const a = bend * factor;
    lowered.setXYZ(
      i,
      pivot + (x - pivot) * cos(a) - (y - height) * sin(a),
      height + (x - pivot) * sin(a) + (y - height) * cos(a),
      pos.getZ(i),
    );
  }
  const sway = pos.clone();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const tail = T.MathUtils.smoothstep(-x, 0.4, Math.abs(profile[0][0]));
    const head = T.MathUtils.smoothstep(x, 1, profile.at(-1)[0]);
    sway.setZ(i, pos.getZ(i) + tail * (tall ? 0.42 : 0.28) - head * (tall ? 0.13 : 0.043));
  }
  makeTargets(torso, [lowered, sway]);
  function gait(run) {
    const duration = run ? 0.62 : 1;
    const duty = contactFraction(predator, run);
    const times = cycle;
    const clips = tracks.map((t) => t.clone().scale(duration));
    const keyTimes = times.map((t) => t * duration);
    for (const [g] of parts) {
      if (g === body || (predator && g.name.startsWith('Fore'))) continue;
      const offset =
        (g.name.endsWith('L') ? 0.5 : 0) + (g.name.startsWith('Fore') ? (run ? 0.52 : 0.76) : 0);
      clips.push(
        new T.NumberKeyframeTrack(
          g.children[0].name + '.morphTargetInfluences',
          keyTimes,
          times.flatMap((t) => {
            const phase = (t + offset) % 1;
            return [reach(phase, duty) / 0.36, clearance(phase, duty) * (run ? 1.24 : 1)];
          }),
        ),
      );
    }
    clips.push(
      new T.NumberKeyframeTrack(
        'Torso.morphTargetInfluences',
        keyTimes,
        times.flatMap((t) => [0.014 * (1 + sin(4 * PI * t + 0.7)), sin(2 * PI * t - 0.45)]),
      ),
    );
    clips.push(
      new T.VectorKeyframeTrack(
        'Spine.position',
        keyTimes,
        times.flatMap((t) => [
          0,
          (0.5 - 0.5 * cos(4 * PI * t)) *
            (tall ? 0.054 : predator ? 0.056 : 0.032) *
            (run ? 1.32 : 1),
          (tall ? 0.055 : 0.03) * sin(2 * PI * t),
        ]),
      ),
    );
    return new T.AnimationClip(run ? 'Run' : 'Walk', duration, clips);
  }
  function pose(id, duration, depth) {
    const times = cycle.map((t) => t * duration);
    const breath = cycle.map((t) => 0.5 - 0.5 * cos(2 * PI * t));
    return new T.AnimationClip(id, duration, [
      new T.NumberKeyframeTrack(
        'Torso.morphTargetInfluences',
        times,
        breath.flatMap((b) => [depth * (1 - 0.05 * b), 0]),
      ),
      new T.VectorKeyframeTrack(
        'Spine.scale',
        times,
        breath.flatMap((b) => [1, 1 + 0.008 * b, 1 + 0.012 * b]),
      ),
    ]);
  }
  const animations = [
    pose('Idle', 3, 0),
    pose('Sleep', 5, 0.34),
    pose('Eat', 2, tall ? 0.31 : 0.84),
    pose('Drink', 3, 1),
    pose('Attack', 0.7, 0.22),
    gait(false),
    gait(true),
    new T.AnimationClip('Die', 1, [
      new T.NumberKeyframeTrack('Torso.morphTargetInfluences', [0, 1], [0, 0, 0.86, 0]),
    ]),
  ];
  const binary = await new GLTFExporter().parseAsync(root, { binary: true, animations });
  writeFileSync('public/assets/models/' + name + '.glb', new Uint8Array(binary));
}
