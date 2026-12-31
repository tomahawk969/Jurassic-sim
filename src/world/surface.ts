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
  material.customProgramCacheKey = () => 'erosion-v7';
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
      vec2 rockWarp=vec2((broad.r-.5)*.28+(patchTex.r-.5)*.14,(patchTex.r-.5)*.24+(bend.x-.5)*.16);
      mat2 rockRot=mat2(.93,-.37,.37,.93);
      mat2 rockRot2=mat2(.68,.73,-.73,.68);
      vec2 rZY=rockRot*(p.zy*vec2(.036,.048))+rockWarp;
      vec2 rXY=rockRot*(p.xy*vec2(.036,.048))+rockWarp.yx;
      vec4 rock=w.x*texture2D(uSoil,rZY)+w.z*texture2D(uSoil,rXY)+w.y*loam;
      vec2 rfZY=rockRot2*(p.zy*vec2(.11,.13))+rockWarp*1.85+vec2(rock.r-.5,patchTex.r-.5)*.18;
      vec2 rfXY=rockRot2*(p.xy*vec2(.11,.13))+rockWarp.yx*1.85+vec2(rock.r-.5,patchTex.r-.5)*.18;
      vec4 rockFine=w.x*texture2D(uSoil,rfZY)+w.z*texture2D(uSoil,rfXY)+w.y*chips;
      float rockMacro=w.x*texture2D(uSoil,p.zy*vec2(.014,.019)+rockWarp*.45).r+
        w.z*texture2D(uSoil,p.xy*vec2(.014,.019)+rockWarp.yx*.45).r+w.y*broad.r;
      float rockRidge=1.-abs(rock.r*2.-1.);
      float rockFineRidge=1.-abs(rockFine.r*2.-1.);
      float rockCrevice=smoothstep(.15,.72,rockRidge)*(.55+.45*rockMacro);
      float rockWeather=rockMacro*.48+rock.r*.34+rockFine.r*.18;
      float slope=1.-clamp(groundNormal.y,0.,1.);
      float cliff=smoothstep(.075,.28,slope+.09*(loam.r-.5));
      float steepRock=smoothstep(.085,.30,slope+.06*(rock.r-.5));
      float baseLuma=dot(diffuseColor.rgb,vec3(.3,.59,.11));
      float darkVolcanic=smoothstep(.105,.042,baseLuma)*smoothstep(20.,38.,p.y);
      float volcanicFlank=clamp(darkVolcanic*(.55+.45*smoothstep(.03,.18,slope))+
        smoothstep(32.,58.,p.y)*steepRock*.65,0.,1.);
      float sedimentaryCliff=cliff*(1.-darkVolcanic*.78);
      float above=p.y-uWaterline+.26*(loam.r-.5);
      float film=uRainFilm*(.53+.47*smoothstep(.31,.61,loam.r))*(1.-.58*cliff);
      float aboveAir=smoothstep(-.10,.08,above);
      float wetBreakup=(broad.r-.5)*.22+(patchTex.r-.5)*.16+(loam.r-.5)*.18+(chips.r-.5)*.08;
      float wetAbove=p.y-uWaterline+wetBreakup;
      float riverbankWet=1.-smoothstep(-.04,.58,wetAbove);
      float shoreWetGloss=riverbankWet*smoothstep(-.24,.06,wetAbove);
      float submergedDepth=max(0.,-above);
      vec2 local=(st-uWindow.xy)*uWindow.z;
      float shade=texture2D(uContact,local+.5).r*(1.-smoothstep(.4,.49,max(abs(local.x),abs(local.y))));
      float beach=1.-smoothstep(.22,2.15,abs(above));
      float moistZone=clamp(damp*.56+uHumidity*.36,0.,1.);
      float mossNoise=(.55-broad.r)*.72+(.54-patchTex.r)*.52+(.52-loam.r)*.50+(.5-chips.r)*.20;
      float moss=smoothstep(.44,.84,moistZone+mossNoise);
      moss*=(1.-beach)*(1.-cliff)*(1.-darkVolcanic)*smoothstep(.08,.42,above);
      float humus=smoothstep(.30,.80,damp*.60+uHumidity*.24+(.54-patchTex.r)*.44+shade*.52);
      humus*=(1.-beach)*(1.-cliff)*(1.-darkVolcanic*.85);
      float litterPatch=smoothstep(.32,.74,patchTex.r*.46+loam.r*.38+(1.-chips.g)*.30+shade*.38);
      float litterDapple=smoothstep(.26,.78,chips.r*.52+grit.r*.48);
      float litter=litterPatch*(1.-cliff)*(1.-beach*.85)*(1.-moss*.55)*(1.-darkVolcanic*.85)*
        smoothstep(.16,.62,damp+uHumidity*.36);
      float slopeBand=smoothstep(.015,.16,slope);
      float drySlope=slopeBand*(1.-moss*.78)*smoothstep(.18,.74,1.-damp*.78+(broad.r-.5)*.45);
      float strata=.5+.5*sin(p.y*2.2+broad.r*4.8+patchTex.r*2.6);
      float gravel=smoothstep(.28,.66,loam.r+.26*beach+.36*drySlope*(.55+.45*strata)+.22*darkVolcanic-.18*moss)*(1.-cliff*.85);
      float bedCoord=p.y*.65+p.x*.034-p.z*.024+broad.r*2.4+rockMacro*1.9+rock.r*1.1;
      float bedMajor=sin(bedCoord*2.1);
      float bedMinor=sin(bedCoord*3.1+rockFine.r*2.2);
      float bedLedge=smoothstep(-.22,.66,bedMajor*.78+bedMinor*.22);
      float bedSeam=1.-smoothstep(.0,.23,abs(fract(bedCoord*.34+.25)-.5));
      float bedding=bedMajor*.58+bedMinor*.22-bedSeam*.22;
      float pebbles=chips.b*gravel;
      float finePebbles=grit.b*(gravel*.70+drySlope*.48*(1.-cliff*.85)+darkVolcanic*.42*(1.-cliff*.75));
      float aggregate=max(pebbles,finePebbles*.76);
      float screeZone=clamp(darkVolcanic*smoothstep(.03,.24,slope)+steepRock*smoothstep(24.,46.,p.y)*.45,0.,1.);
      float viewDist=length(vViewPosition);
      float detailDistFade=1.-smoothstep(18.,88.,viewDist);
      float rockFineDistFade=1.-smoothstep(32.,145.,viewDist);
      float gritMask=detailDistFade*(1.-volcanicFlank*.82)*(1.-cliff*.78);
      float value=1.12+(broad.r-.5)*1.04+(patchTex.r-.5)*.52+(loam.r-.5)*.92*(1.-cliff*.45)+(grit.r-.5)*(1.18*gritMask)+
        (chips.r-.5)*(.74*(.28+.72*detailDistFade)*(1.-volcanicFlank*.55)*(1.-cliff*.75))+aggregate*(.58*gritMask)-(1.-chips.g)*gravel*(.34*detailDistFade);
      float bare=smoothstep(.54,.76,loam.r*.52+broad.r*.48)*(1.-cliff)*(1.-beach)*(1.-moss*.72)*(1.-litter*.5);
      vec3 mossTint=mix(vec3(.56,1.14,.50),vec3(.76,1.22,.56),chips.a*.6+grit.r*.4);
      vec3 litterTint=mix(vec3(.82,.68,.50),vec3(1.18,.90,.56),litterDapple*(.45+.55*chips.a));
      vec3 pebbleTint=mix(vec3(.76,.74,.70),vec3(1.18,1.08,.94),chips.a*.65+grit.a*.35);
      vec3 strataTint=mix(vec3(.86,.81,.75),vec3(1.12,1.07,.98),bedLedge);
      vec3 rockTint=mix(vec3(.88,.84,.78),vec3(1.10,1.06,.98),rockMacro);
      diffuseColor.rgb*=mix(vec3(1.),vec3(.76,.80,.66),humus*.55);
      diffuseColor.rgb*=mix(vec3(1.),vec3(1.26,.94,.78),bare);
      diffuseColor.rgb*=mix(vec3(1.),litterTint,litter*.72);
      diffuseColor.rgb*=mix(vec3(1.),mossTint,moss);
      diffuseColor.rgb*=mix(vec3(1.),pebbleTint,clamp(aggregate*.86*gritMask+drySlope*strata*.32*(1.-cliff*.8)+beach*gravel*.24,0.,.88));
      diffuseColor.rgb*=mix(vec3(1.),vec3(1.20,1.09,.94),beach*(1.-riverbankWet*.75));
      diffuseColor.rgb*=mix(vec3(1.),rockTint,cliff*.38);
      diffuseColor.rgb*=mix(vec3(1.),strataTint,sedimentaryCliff*.34);
      diffuseColor.rgb*=(1.-bedSeam*.10*sedimentaryCliff);
      diffuseColor.rgb*=mix(vec3(1.),vec3(.74,.72,.70)+vec3(((rockFine.r-.5)*.24+(rockMacro-.5)*.14)*rockFineDistFade),screeZone*.48);
      float cliffShade=.74+rockWeather*.36+(rockFine.r-.5)*(.16*rockFineDistFade)-rockCrevice*.14+bedding*.10*(1.-darkVolcanic*.72);
      diffuseColor.rgb*=max(.30,value)*mix(1.,cliffShade,cliff);
      diffuseColor.rgb*=mix(vec3(1.),vec3(.45,.43,.39),clamp(riverbankWet*(.62+.24*(1.-loam.r)+.18*(1.-chips.g)),0.,1.));
      diffuseColor.rgb*=mix(vec3(1.),vec3(.62,.68,.66),smoothstep(.25,4.5,submergedDepth));
      diffuseColor.rgb*=(1.-.26*film*aboveAir)*(1.-shade);
      diffuseColor.rgb*=mix(vec3(1.),vec3(.82,1.14,.72),shade*damp*1.6);
      float cragWeight=clamp(max(cliff,steepRock)*.82+volcanicFlank*.55,0.,1.15);
      float relief=(.005*grit.r+.0042*finePebbles)*gritMask+
        (.015*chips.r+.020*aggregate*(1.+.45*beach))*detailDistFade*(1.-volcanicFlank*.75)*(1.-cliff*.8)+
        .008*moss*(chips.r-.5)*detailDistFade+.007*litter*(grit.r-.5)*detailDistFade+
        .014*drySlope*strata*(1.-cliff*.8)+.058*loam.r*(1.-cliff*.65)+
        cliff*(.115*rock.r+.052*rockMacro-.045*rockCrevice+.044*rockFine.r*rockFineDistFade+.024*rockFineRidge*rockFineDistFade+.032*bedding*(1.-darkVolcanic*.75))+
        cragWeight*(.038*rockFine.r*rockFineDistFade+.056*(rock.r-.5)+.018*chips.b*screeZone*detailDistFade*(1.-cliff*.75));
    `,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `
      #include <roughnessmap_fragment>
      float subMatte=smoothstep(.15,1.2,submergedDepth);
      float baseRough=clamp(.94+.04*moss+.03*litter-.52*shoreWetGloss-.38*film*aboveAir-.21*aggregate*(1.-subMatte*.65)-.12*cliff-.08*rockFine.r*screeZone-.05*drySlope*strata,.20,.98);
      roughnessFactor=mix(baseRough,max(baseRough,.88),subMatte);
    `,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `
      #include <normal_fragment_maps>
      vec3 dx=dFdx(-vViewPosition), dy=dFdy(-vViewPosition);
      vec3 tx=cross(dy,normal), ty=cross(normal,dx);
      float det=dot(dx,tx);
      float derivDamp=1./(1.+1.35*length(fwidth(groundPoint.xz)));
      float volcanoSoften=mix(1.,.50,volcanicFlank);
      vec3 grad=sign(det)*(tx*dFdx(relief)+ty*dFdy(relief))/max(abs(det),1.e-7);
      grad*=derivDamp*volcanoSoften;
      float cragClamp=clamp(cragWeight,0.,1.);
      float maxGradScale=mix(.56,.82,cragClamp);
      float maxNormalBend=mix(.34,.56,cragClamp);
      normal=normalize(normal-grad*min(maxGradScale,maxNormalBend/max(length(grad),.001)));
    `,
        );
  };
  return material;
}
