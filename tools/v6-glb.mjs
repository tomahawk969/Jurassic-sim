// Bake the procedural studio poses into a portable glTF skin and six clips.
import { createServer } from 'vite';
import { writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { AnimationClip, QuaternionKeyframeTrack, VectorKeyframeTrack } from 'three';

const integer = (n, be = false) => {
  const b = Buffer.alloc(4);
  if (be) b.writeUInt32BE(n);
  else b.writeUInt32LE(n);
  return b;
};
function png(pixels, size) {
  function chunk(kind, bytes) {
    const payload = Buffer.concat([Buffer.from(kind), bytes]);
    return Buffer.concat([integer(bytes.length, true), payload, integer(crc32(payload), true)]);
  }
  const rows = Buffer.alloc(size * (1 + size * 4));
  for (let i = 0; i < size; i++)
    rows.set(pixels.subarray(i * size * 4, (i + 1) * size * 4), 1 + i * (size * 4 + 1));
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk(
      'IHDR',
      Buffer.concat([integer(size, true), integer(size, true), Buffer.from([8, 6, 0, 0, 0])]),
    ),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function padded(b, pad = 0) {
  return Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4, pad)]);
}
// Keep generation headless. Append PNGs as ordinary glTF buffer views
// so the exporter does not need an HTML canvas or native image libraries.
function withMaps(glb, { albedo, normal, size }) {
  const b = Buffer.from(glb),
    end = 20 + b.readUInt32LE(12);
  const json = JSON.parse(b.subarray(20, end).toString());
  const chunks = [b.subarray(end + 8)];
  json.textures = [{ source: 0 }, { source: 1 }];
  json.images = [albedo, normal].map((pixels, index) => {
    // glTF base colour textures are sRGB. Studio data maps are linear.
    if (index === 0)
      for (let i = 0; i < pixels.length; i += 4) {
        const c = pixels[i] / 255;
        pixels[i] =
          pixels[i + 1] =
          pixels[i + 2] =
            Math.round(255 * (1.055 * c ** (1 / 2.4) - 0.055));
      }
    const bytes = png(pixels, size);
    const bufferView = json.bufferViews.length;
    json.bufferViews.push({
      buffer: 0,
      byteOffset: chunks.reduce((s, c) => s + c.length, 0),
      byteLength: bytes.length,
    });
    chunks.push(padded(bytes));
    return { bufferView, mimeType: 'image/png' };
  });
  json.materials[0].pbrMetallicRoughness.baseColorTexture = { index: 0 };
  json.materials[0].normalTexture = { index: 1 };
  const bin = Buffer.concat(chunks);
  json.buffers[0].byteLength = bin.length;
  const data = padded(Buffer.from(JSON.stringify(json)), 32);
  return Buffer.concat([
    Buffer.from('glTF'),
    integer(2),
    integer(data.length + bin.length + 28),
    integer(data.length),
    Buffer.from('JSON'),
    data,
    integer(bin.length),
    integer(0x004e4942),
    bin,
  ]);
}

global.FileReader = class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend();
  }
};
const server = await createServer({
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
});
try {
  const { sculpt } = await server.ssrLoadModule('/src/v6/sculpt.ts');
  const { Motion, activities } = await server.ssrLoadModule('/src/v6/motion.ts');
  const { skinned, maps } = await server.ssrLoadModule('/src/v6/material.ts');
  const model = sculpt(),
    mesh = skinned(model, false);
  const bones = model.rig.bones;
  const clips = activities.map((action) => {
    const locomotion = action === 'walk' || action === 'run';
    const duration = locomotion ? 2 / (action === 'walk' ? 0.79 : 1.59) : 4;
    const samples = Math.ceil(duration * 36);
    const motion = new Motion(action);
    const times = [],
      tracks = [];
    const poses = bones.map(() => ({ position: [], quaternion: [], scale: [] }));
    for (let f = 0; f <= samples; f++) {
      const t = f / samples;
      times.push(t * duration);
      motion.time = t * duration;
      motion.stride = (t * 2 + 0.12) % 1;
      // Ease the nonperiodic breath and gaze into the first sample.
      const mix = Math.max(0, (t - 0.82) / 0.18);
      const w = mix * mix * (3 - 2 * mix);
      // Preserve foot speed during the seam blend by evaluating both
      // samples at the same stride phase.
      let seam;
      if (w > 0) {
        motion.time = 0;
        motion.pose(model);
        seam = bones.map((b) => ({
          position: b.position.clone(),
          quaternion: b.quaternion.clone(),
          scale: b.scale.clone(),
        }));
        motion.time = t * duration;
      }
      motion.pose(model);
      bones.forEach((bone, i) => {
        for (const key of ['position', 'quaternion', 'scale']) {
          const values = poses[i][key];
          const value = bone[key].clone();
          if (f && w > 0) {
            const first = seam[i][key];
            if (key === 'quaternion') value.slerp(first, w);
            else value.lerp(first, w);
          }
          values.push(...value.toArray());
        }
      });
    }
    poses.forEach((channels, i) => {
      for (const [key, values] of Object.entries(channels)) {
        const Track = key === 'quaternion' ? QuaternionKeyframeTrack : VectorKeyframeTrack;
        tracks.push(new Track(bones[i].name + '.' + key, times, values).optimize());
      }
    });
    return new AnimationClip(action, duration, tracks);
  });
  model.rig.pose();
  mesh.updateMatrixWorld(true);
  const glb = await new GLTFExporter().parseAsync(mesh, { binary: true, animations: clips });
  const buffer = withMaps(glb, maps());
  writeFileSync(process.argv[2] ?? 'dist/Allosaurus-V6.glb', buffer);
  console.log(
    buffer.length,
    'bytes',
    clips.map((c) => c.name),
  );
} finally {
  await server.close();
}
