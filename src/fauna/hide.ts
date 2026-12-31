import { wrapLight } from '../v6/sheen';
import * as THREE from 'three';

// A periodic field of irregular scutes. Red stores relief, green pigment and
// blue coarse variation. One shared mip chain keeps distant animals stable.
export function makeHide(): THREE.DataTexture {
  const size = 512,
    cells = 27;
  const pixels = new Uint8Array(size * size * 4);
  let seed = 7321;
  const noise = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) | 0) >>> 0) / 4294967296;
  const points = Array.from({ length: cells * cells }, () => [
    noise() * 0.76 + 0.12,
    noise() * 0.76 + 0.12,
    noise(),
  ]);
  const tau = Math.PI * 2;
  for (let y = 0; y < size; y++) {
    const v = (y / size) * tau;
    for (let x = 0; x < size; x++) {
      const u = (x / size) * tau;
      const a =
        (x / size) * cells + 0.32 * Math.sin(v * 3 + Math.sin(u * 2)) + 0.08 * Math.cos(9 * v + u);
      const b =
        (y / size) * cells + 0.4 * Math.sin(u * 2 + Math.cos(v * 4)) + 0.12 * Math.sin(u * 7 - v);
      const col = Math.floor(a),
        row = Math.floor(b);
      let first = 10,
        second = 10,
        tone = 0;
      for (let j = row - 1; j <= row + 1; j++) {
        for (let i = col - 1; i <= col + 1; i++) {
          const point = points[((j + cells) % cells) * cells + ((i + cells) % cells)];
          const d = (i + point[0] - a) ** 2 + (j + point[1] - b) ** 2;
          if (d < first) {
            second = first;
            first = d;
            tone = point[2];
          } else if (d < second) second = d;
        }
      }
      const edge = Math.sqrt(second) - Math.sqrt(first);
      const crown = THREE.MathUtils.smoothstep(edge, 0.005, 0.19);
      const grain = noise() - 0.5;
      const keel = THREE.MathUtils.smoothstep(tone, 0.68, 0.98) * Math.exp(-4.3 * first);
      const h = crown * (0.63 + 0.142 * tone - 0.275 * first + 0.18 * keel) + 0.073 * grain;
      const mottle =
        0.51 +
        0.18 * Math.sin(u * 2 + Math.sin(v * 3)) +
        0.16 * Math.sin(v * 5 - Math.cos(u * 4)) +
        0.1 * Math.cos(u * 8 + v * 3);
      const k = 4 * (x + y * size);
      pixels[k] = Math.max(0, h * 255);
      pixels[k + 1] = 255 * (0.13 + 0.32 * crown + 0.34 * tone + 0.105 * keel + 0.16 * grain);
      pixels[k + 2] = 255 * mottle;
      pixels[k + 3] = 255;
    }
  }
  const map = new THREE.DataTexture(pixels, size, size);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.anisotropy = 4;
  map.needsUpdate = true;
  return map;
}

// Project in the undeformed mesh frame. The pattern follows each leg and
// the bending neck without requiring UV seams around the eyes or joints.
export function dress(
  material: THREE.MeshStandardMaterial,
  map: THREE.Texture,
  length: number,
  winged: boolean,
) {
  material.metalness = 0;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.hideMap = { value: map };
    shader.uniforms.hideSpan = { value: THREE.MathUtils.clamp(length * 0.077, 0.13, 1.03) };
    shader.uniforms.hideDepth = { value: winged ? 0.23 : 1 };
    const varyings = 'varying vec3 hidePosition; varying vec3 hideNormal;\n';
    shader.vertexShader =
      varyings +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `
      #include <begin_vertex>
      hidePosition = position;
      hideNormal = normal;`,
      );
    shader.fragmentShader =
      varyings +
      `
      uniform sampler2D hideMap;
      uniform float hideSpan;
      uniform float hideDepth;
      vec3 sampleHide(vec3 p, vec3 w) {
        return texture2D(hideMap, p.yz).rgb*w.x + texture2D(hideMap,p.xz).rgb*w.y +
          texture2D(hideMap,p.xy).rgb*w.z;
      }
    ` +
      shader.fragmentShader
        .replace(
          '#include <color_fragment>',
          `
        #include <color_fragment>
        vec3 hp = hidePosition / hideSpan;
        vec3 weights = pow(abs(hideNormal),vec3(5.));
        weights /= max(dot(weights,vec3(1.)),0.0001);
        vec3 scales = sampleHide(hp, weights);
        vec3 patina = sampleHide(hp*.231 + vec3(.2,.17,.31), weights);
        // Fade relief as the projected diameter drops below a few pixels.
        vec3 footprint = fwidth(hp);
        float pixelSpan = max(footprint.x, max(footprint.y, footprint.z));
        float scaleDetail = 1. - smoothstep(.006, .024, pixelSpan);
        float pigment = scaleDetail * hideDepth * (scales.g-.61) * .72 + (patina.b-.5)*.62 + (scales.b-.5)*.31;
        diffuseColor.rgb *= 1. + pigment * vec3(1.05,1.,.91);
      `,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `
        #include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor + hideDepth*scaleDetail*(.05-.3*scales.r),.42,.95);
      `,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `
        #include <normal_fragment_maps>
        // Surface gradient of the height field, measured in view space.
        // Fine wrinkling breaks up the larger stretched patches of skin.
        float fold = sin(hp.y*34. + hp.x*3.5 + hp.z*4. + 3.*patina.b + sin(hp.y*7.));
        float crease = smoothstep(.55,1.,fold)*smoothstep(.35,.80,patina.b);
        float relief = hideDepth * hideSpan * (.0037*scales.r + .004*patina.b - .0029*crease);
        vec3 dx = dFdx(-vViewPosition), dy = dFdy(-vViewPosition);
        vec3 r1 = cross(dy,normal), r2 = cross(normal,dx);
        float det = dot(dx,r1);
        vec3 grad = (dFdx(relief)*r1 + dFdy(relief)*r2) * sign(det) / max(abs(det), 1.e-6);
        float gLen = length(grad);
        if (gLen > 1.e-5) {
          normal = normalize(normal - grad * scaleDetail * min(1.0, 0.45 / gLen));
        }
      `,
        );
    shader.fragmentShader = wrapLight(shader.fragmentShader);
  };
  material.customProgramCacheKey = () => 'jurassic-hide-v13';
}
