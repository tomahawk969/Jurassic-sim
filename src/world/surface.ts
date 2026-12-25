import type { ForestLight } from './forestLight';
import * as THREE from 'three';
import type { SeededRandom } from '../core/seededRandom';

// Periodic, packed linear data: earth relief, stone boundaries, aggregate
// height and mineral variation. Reuse its mip chain at several world scales.
export function createSurfaceTile(rng: SeededRandom): THREE.DataTexture {
  const size = 512,
    pixels = new Uint8Array(size * size * 4);
  const field = (n: number) => {
    const values = Float32Array.from({ length: n * n }, () => rng.next());
    return (x: number, y: number) => {
      const px = x * n,
        py = y * n,
        i = Math.floor(px),
        j = Math.floor(py);
      const a = THREE.MathUtils.smoothstep(px - i, 0, 1),
        b = THREE.MathUtils.smoothstep(py - j, 0, 1);
      const next = (i + 1) % n,
        r = j * n,
        s = ((j + 1) % n) * n;
      return (
        (values[r + i] * (1 - a) + values[r + next] * a) * (1 - b) +
        (values[s + i] * (1 - a) + values[s + next] * a) * b
      );
    };
  };
  const bands = [4, 9, 18, 39, 81, 163].map(field);
  const count = 17;
  const sites = Array.from({ length: count * count }, () => [
    rng.range(0.06, 0.94),
    rng.range(0.06, 0.94),
    rng.next(),
  ]);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const u = x / size,
        v = y / size;
      const n =
        bands[0](u, v) * 0.34 +
        bands[1](u, v) * 0.25 +
        bands[2](u, v) * 0.16 +
        bands[3](u, v) * 0.12 +
        bands[4](u, v) * 0.08 +
        bands[5](u, v) * 0.05;
      const ax = u * count + bands[2](u, v) * 0.36,
        ay = v * count + bands[3](u, v) * 0.21;
      let first = 9,
        second = 9,
        tint = 0;
      for (let j = Math.floor(ay) - 1; j <= Math.floor(ay) + 1; j++)
        for (let i = Math.floor(ax) - 1; i <= Math.floor(ax) + 1; i++) {
          const p = sites[((j + count) % count) * count + ((i + count) % count)];
          const d = (i + p[0] - ax) ** 2 + (j + p[1] - ay) ** 2;
          if (d < first) {
            second = first;
            first = d;
            tint = p[2];
          } else second = Math.min(second, d);
        }
      const seam = THREE.MathUtils.smoothstep(Math.sqrt(second) - Math.sqrt(first), 0.015, 0.19);
      const grain = rng.next() - 0.5;
      const k = 4 * (x + size * y);
      pixels[k] = 255 * THREE.MathUtils.clamp(n + grain * 0.078, 0, 1);
      pixels[k + 1] = 255 * seam;
      pixels[k + 2] = 255 * seam * Math.max(0, 1 - first * 1.65) * (0.15 + 0.8 * tint);
      pixels[k + 3] = 255 * tint;
    }
  const tile = new THREE.DataTexture(pixels, size, size);
  tile.wrapS = tile.wrapT = THREE.RepeatWrapping;
  tile.magFilter = THREE.LinearFilter;
  tile.minFilter = THREE.LinearMipmapLinearFilter;
  tile.generateMipmaps = true;
  tile.anisotropy = 4;
  tile.needsUpdate = true;
  return tile;
}

export function groundMaterial(
  tile: THREE.Texture,
  water: { value: number },
  light: ForestLight,
  humidity: number,
) {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94 });
  material.customProgramCacheKey = () => 'erosion-v2';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSoil = { value: tile };
    shader.uniforms.uWaterline = water;
    shader.uniforms.uContact = { value: light.contact };
    shader.uniforms.uWindow = light.window;
    shader.uniforms.uRainFilm = light.film;
    shader.uniforms.uHumidity = { value: humidity };
    const common = 'varying vec3 groundPoint; varying vec3 groundNormal; varying float damp;\n';
    shader.vertexShader =
      common +
      'attribute float aDamp;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `
      #include <begin_vertex>
      groundPoint=position;
      groundNormal=normal;
      damp=aDamp;
    `,
      );
    shader.fragmentShader =
      common +
      `
      uniform sampler2D uSoil,uContact;
      uniform vec3 uWindow;
      uniform float uRainFilm;
      uniform float uWaterline, uHumidity;
    ` +
      shader.fragmentShader
        .replace(
          '#include <color_fragment>',
          `
      #include <color_fragment>
      vec3 p=groundPoint;
      vec2 st=p.xz;
      vec4 broad=texture2D(uSoil,st/74.);
      vec2 bend=vec2(textureLod(uSoil,st/83.,3.).r,textureLod(uSoil,st.yx/58.,3.).r);
      vec2 uv=st + (bend-.5)*4.1;
      vec4 patchTex=texture2D(uSoil,mat2(.6,-.8,.8,.6)*uv/27.5);
      vec4 loam=texture2D(uSoil,uv/10.7);
      vec4 chips=texture2D(uSoil,mat2(.8,.6,-.6,.8)*uv/1.83);
      vec4 grit=texture2D(uSoil,mat2(.96,-.28,.28,.96)*uv/.53);
      vec3 w=pow(abs(groundNormal),vec3(4.));
      w/=max(dot(w,vec3(1.)),.001);
      vec4 rock=w.x*texture2D(uSoil,p.zy*vec2(.058,.14))+
        w.z*texture2D(uSoil,p.xy*vec2(.058,.14))+w.y*loam;
      float slope=1.-clamp(groundNormal.y,0.,1.);
      float cliff=smoothstep(.035,.21,slope+.09*(loam.r-.5));
      float above=p.y-uWaterline+.26*(loam.r-.5);
      float film=uRainFilm*(.53+.47*smoothstep(.31,.61,loam.r))*(1.-.6*cliff);
      float wet=max(film,1.-smoothstep(-.05,.54,above));
      vec2 local=(st-uWindow.xy)*uWindow.z;
      float shade=texture2D(uContact,local+.5).r*(1.-smoothstep(.4,.49,max(abs(local.x),abs(local.y))));
      float beach=1.-smoothstep(.25,2.1,abs(above));
      float moistZone=clamp(damp*.56+uHumidity*.36,0.,1.);
      float mossNoise=(.55-broad.r)*.72+(.54-patchTex.r)*.52+(.52-loam.r)*.50+(.5-chips.r)*.20;
      float moss=smoothstep(.42,.82,moistZone+mossNoise);
      moss*=(1.-beach)*(1.-cliff)*smoothstep(.05,.38,above);
      float humus=smoothstep(.30,.80,damp*.60+uHumidity*.24+(.54-patchTex.r)*.44+shade*.52);
      humus*=(1.-beach)*(1.-cliff);
      float litterPatch=smoothstep(.32,.74,patchTex.r*.46+loam.r*.38+(1.-chips.g)*.30+shade*.38);
      float litterDapple=smoothstep(.26,.78,chips.r*.52+grit.r*.48);
      float litter=litterPatch*(1.-cliff)*(1.-beach*.85)*(1.-moss*.55)*smoothstep(.16,.62,damp+uHumidity*.36);
      float slopeBand=smoothstep(.015,.16,slope);
      float drySlope=slopeBand*(1.-moss*.78)*smoothstep(.18,.74,1.-damp*.78+(broad.r-.5)*.45);
      float strata=.5+.5*sin(p.y*5.4+broad.r*4.8+patchTex.r*2.6);
      float gravel=smoothstep(.30,.68,loam.r+.20*beach+.34*drySlope*(.55+.45*strata)-.18*moss);
      float bedding=sin(p.y*8.+rock.r*5.+p.x*.22+p.z*.09);
      float pebbles=chips.b*gravel;
      float finePebbles=grit.b*(gravel*.65+drySlope*.45);
      float aggregate=max(pebbles,finePebbles*.72);
      float value=1.12+(broad.r-.5)*1.08+(patchTex.r-.5)*.54+(loam.r-.5)*.96+(grit.r-.5)*1.32+
        (chips.r-.5)*.78+aggregate*.56-(1.-chips.g)*gravel*.26;
      float bare=smoothstep(.54,.76,loam.r*.52+broad.r*.48)*(1.-cliff)*(1.-beach)*(1.-moss*.72)*(1.-litter*.5);
      vec3 mossTint=mix(vec3(.56,1.18,.50),vec3(.78,1.26,.58),chips.a*.6+grit.r*.4);
      vec3 litterTint=mix(vec3(.82,.68,.50),vec3(1.18,.90,.56),litterDapple*(.45+.55*chips.a));
      vec3 pebbleTint=mix(vec3(.84,.82,.78),vec3(1.16,1.06,.92),chips.a*.65+grit.a*.35);
      diffuseColor.rgb*=mix(vec3(1.),vec3(.76,.80,.66),humus*.55);
      diffuseColor.rgb*=mix(vec3(1.),vec3(1.26,.94,.78),bare);
      diffuseColor.rgb*=mix(vec3(1.),litterTint,litter*.72);
      diffuseColor.rgb*=mix(vec3(1.),mossTint,moss);
      diffuseColor.rgb*=mix(vec3(1.),pebbleTint,clamp(aggregate*.82+drySlope*strata*.30,0.,.82));
      diffuseColor.rgb*=mix(vec3(1.),vec3(1.23,1.11,.96),beach);
      diffuseColor.rgb*=max(.32,value)*mix(1.,.6+rock.g*.33+rock.a*.34+bedding*.12,cliff);
      diffuseColor.rgb*=(1.-.31*wet)*(1.-shade);
      diffuseColor.rgb*=mix(vec3(1.),vec3(.82,1.16,.72),shade*damp*1.7);
      float relief=.006*grit.r+.0045*finePebbles+.018*chips.r+.017*aggregate+
        .008*moss*(chips.r-.5)+.007*litter*(grit.r-.5)+.011*drySlope*strata+.062*loam.r+
        cliff*(.124*rock.g+.046*rock.a+.022*bedding);
    `,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `
      #include <roughnessmap_fragment>
      roughnessFactor=clamp(.94+.04*moss+.03*litter-.48*wet-.19*aggregate-.10*cliff-.05*drySlope*strata,.24,.98);
    `,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `
      #include <normal_fragment_maps>
      vec3 dx=dFdx(-vViewPosition), dy=dFdy(-vViewPosition);
      vec3 tx=cross(dy,normal), ty=cross(normal,dx);
      float det=dot(dx,tx);
      vec3 grad=sign(det)*(tx*dFdx(relief)+ty*dFdy(relief))/max(abs(det),1.e-9);
      normal=normalize(normal-grad*min(.62,.38/max(length(grad),.001)));
    `,
        );
  };
  return material;
}
