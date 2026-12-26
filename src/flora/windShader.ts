import type { FloraArchetype } from '../data/types';
import * as THREE from 'three';

/**
 * Shared shader uniforms driving vertex-level wind sway for instanced flora.
 */
export interface WindUniforms {
  uWindTime: { value: number };
  uRainFilm: { value: number };
  uWindStrength: { value: number };
  uWindDir: { value: THREE.Vector2 };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uSunIntensity: { value: number };
}

/**
 * Options for constructing a wind-animated flora material.
 */
export interface FoliageWindMaterialOptions {
  side?: THREE.Side;
  roughness?: number;
  metalness?: number;
  windAmplitude: number;
  map: THREE.Texture;
  kind: FloraArchetype;
}

const WIND_SHADER_COMMON_INJECT = /* glsl */ `#include <common>
uniform float uWindTime;
uniform float uRainFilm;
uniform float uWindStrength;
uniform vec2 uWindDir;
uniform float uWindAmplitude;
attribute float aWindWeight;
attribute float aFoliageMask;`;

const WIND_COLOR_VERTEX_PATCH = /* glsl */ `#if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA ) || defined( USE_INSTANCING_COLOR ) || defined( USE_BATCHING_COLOR )

	vColor = vec4( 1.0 );

#endif

#ifdef USE_COLOR_ALPHA

	vColor *= color;

#elif defined( USE_COLOR )

	vColor.rgb *= color;

#endif

#ifdef USE_INSTANCING_COLOR

	// Preserve baked woody bark colors when aFoliageMask is 0, and apply
	// per-instance life-stage/health tinting to foliage vertices where mask is 1.
	vColor.rgb *= mix( vec3( 1.0 ), instanceColor.rgb, aFoliageMask );

#endif

#ifdef USE_BATCHING_COLOR

	vColor *= getBatchingColor( getIndirectIndex( gl_DrawID ) );

#endif`;

const WIND_BEGIN_VERTEX_PATCH = /* glsl */ `#include <begin_vertex>
if ( aWindWeight > 0.0001 && uWindStrength > 0.0001 && uWindAmplitude > 0.0001 ) {
	vec2 windDirNorm = length( uWindDir ) > 0.0001 ? normalize( uWindDir ) : vec2( 1.0, 0.0 );
	vec2 windPerp = vec2( -windDirNorm.y, windDirNorm.x );

	vec2 windWorldXZ = position.xz;
	vec2 localWindDir = windDirNorm;
	vec2 localWindPerp = windPerp;

	#ifdef USE_INSTANCING
		windWorldXZ = instanceMatrix[3].xz;
		vec2 instCol0 = vec2( instanceMatrix[0].x, instanceMatrix[0].z );
		vec2 instCol2 = vec2( instanceMatrix[2].x, instanceMatrix[2].z );
		float len0 = max( length( instCol0 ), 0.0001 );
		float len2 = max( length( instCol2 ), 0.0001 );
		vec2 axisX = instCol0 / len0;
		vec2 axisZ = instCol2 / len2;
		localWindDir = vec2( dot( windDirNorm, axisX ), dot( windDirNorm, axisZ ) );
		localWindPerp = vec2( dot( windPerp, axisX ), dot( windPerp, axisZ ) );
	#endif

	float gustPhase = dot( windWorldXZ, windDirNorm ) * 0.13 - uWindTime * 1.45;
	float crossPhase = windWorldXZ.x * 0.31 - windWorldXZ.y * 0.27 + uWindTime * 2.35 + position.y * 1.7;
	float flutterPhase = uWindTime * 4.1 + position.x * 4.5 + position.z * 3.9;

	float primarySway = sin( gustPhase ) * 0.65 + sin( gustPhase * 0.53 + 1.15 ) * 0.35;
	float crossSway = sin( crossPhase ) * 0.32 + cos( flutterPhase ) * 0.14;
	// A moving gust front crosses neighbouring trees. Wet leaflets sag,
  // flutter less, and respond later than exposed branch tips.
  float gust = smoothstep(0.24,0.97,sin(gustPhase*0.56+0.38*sin(crossPhase*0.28)));
  float wet = aFoliageMask*uRainFilm;
  float windAmp = uWindStrength*uWindAmplitude*aWindWeight*(0.83+0.58*gust);
  primarySway=mix(primarySway,sin(gustPhase-0.43),wet*0.42);
  crossSway*=1.-0.48*wet;
  transformed.y-=0.14*wet*aWindWeight*uWindAmplitude;

	transformed.xz += localWindDir * ( primarySway * windAmp ) + localWindPerp * ( crossSway * windAmp );
	transformed.y -= ( abs( primarySway ) * 0.14 + 0.04 ) * windAmp;
}`;

/**
 * Creates a vertex-colored MeshStandardMaterial patched via onBeforeCompile for
 * GPU wind sway and selective instance-color tinting of foliage vs. bark.
 */
export function createFoliageWindMaterial(options: FoliageWindMaterialOptions): {
  material: THREE.MeshStandardMaterial;
  depth: THREE.MeshDepthMaterial;
  uniforms: WindUniforms;
} {
  const uniforms: WindUniforms = {
    uWindTime: { value: 0 },
    uRainFilm: { value: 0 },
    uWindStrength: { value: 0.35 },
    uWindDir: { value: new THREE.Vector2(0.85, 0.52).normalize() },
    uSunDir: { value: new THREE.Vector3(0.45, 0.78, 0.42).normalize() },
    uSunColor: { value: new THREE.Color('#ffe8c2') },
    uSunIntensity: { value: 1.8 },
  };
  const amplitudeUniform = { value: options.windAmplitude };

  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    alphaTest: 0.24,
    map: options.map,
    side: options.side ?? THREE.DoubleSide,
    roughness: options.roughness ?? 0.84,
    metalness: options.metalness ?? 0.0,
    flatShading: false,
  });

  const depth = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    map: options.map,
    alphaTest: 0.24,
    side: THREE.DoubleSide,
  });
  depth.customProgramCacheKey = () => 'leaf-depth-v2';
  depth.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms, { uWindAmplitude: amplitudeUniform });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', WIND_SHADER_COMMON_INJECT)
      .replace('#include <begin_vertex>', WIND_BEGIN_VERTEX_PATCH);
  };
  material.customProgramCacheKey = () => 'foliage-wind-v3';

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = uniforms.uWindTime;
    shader.uniforms.uWindStrength = uniforms.uWindStrength;
    shader.uniforms.uWindDir = uniforms.uWindDir;
    shader.uniforms.uWindAmplitude = amplitudeUniform;
    shader.uniforms.uRainFilm = uniforms.uRainFilm;
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uSunColor = uniforms.uSunColor;
    shader.uniforms.uSunIntensity = uniforms.uSunIntensity;
    shader.uniforms.uBarkType = {
      value: options.kind === 'cycad' ? 2 : ['palm', 'tree-fern'].includes(options.kind) ? 1 : 0,
    };

    const varying = 'varying vec3 plantPoint; varying float leafMask; varying vec3 vFoliageWorldPos;\n';
    shader.vertexShader =
      varying +
      shader.vertexShader
        .replace('#include <common>', WIND_SHADER_COMMON_INJECT)
        .replace('#include <color_vertex>', WIND_COLOR_VERTEX_PATCH)
        .replace(
          '#include <begin_vertex>',
          WIND_BEGIN_VERTEX_PATCH +
            `\nplantPoint=position;leafMask=aFoliageMask;
#ifdef USE_INSTANCING
  vFoliageWorldPos=(modelMatrix*instanceMatrix*vec4(transformed,1.0)).xyz;
#else
  vFoliageWorldPos=(modelMatrix*vec4(transformed,1.0)).xyz;
#endif`,
        );
    shader.fragmentShader =
      varying +
      'uniform float uRainFilm; uniform float uBarkType;\nuniform vec3 uSunDir;\nuniform vec3 uSunColor;\nuniform float uSunIntensity;\n' +
      shader.fragmentShader
        .replace(
          '#include <color_fragment>',
          `
      #include <color_fragment>
      // Long bark fissures follow the trunk while canopy AO deepens lower foliage.
      vec3 p=plantPoint;
      float ridge=sin(p.x*503.+p.z*375.+sin(p.y*24.+p.z*105.)*1.9);
      float crease=sin(p.z*919.-p.x*654.+sin(p.y*61.+p.x*19.)*2.);
      float bark=1.+.17*ridge+.09*crease-.23*smoothstep(.57,1.,ridge)*smoothstep(-.3,.62,crease);
      // Scars left by old fronds: annular on palms and tessellated on cycads.
      float ring=p.y*179.+sin(p.y*23.)+sin(p.x*61.+p.z*48.)*.52;
      float scar=sin(ring);
      if(uBarkType>1.5) scar=.5*(sin(ring+p.x*140.)+sin(ring-p.x*140.+p.z*172.));
      float detail=1.-smoothstep(.65,3.1,fwidth(ring));
      if(uBarkType>.5) bark=mix(bark,.98+.25*scar-.35*smoothstep(.5,.93,scar)+.08*ridge,detail);
      float mossyBase=(1.-smoothstep(.0,.19,p.y+.016*ridge+.008*crease))*smoothstep(-1.,.65,crease+ridge*.6);
      diffuseColor.rgb*=mix(vec3(1.),vec3(.79,1.72,.56),mossyBase*(1.-leafMask));
      diffuseColor.rgb*=1.-.19*uRainFilm;
      float canopyAO=mix(0.76,1.06,clamp(plantPoint.y,0.0,1.0));
      diffuseColor.rgb*=mix(vec3(bark),vec3(1.02,1.07,1.)*canopyAO,smoothstep(.0,.1,leafMask));
    `,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          '#include <roughnessmap_fragment>\nroughnessFactor=mix(roughnessFactor,.23,uRainFilm*(.56+.44*leafMask));',
        )
        .replace(
          '#include <opaque_fragment>',
          `
      // View-dependent sun translucency: warm golden-emerald glow when backlit, soft bounce front-lit.
      vec3 sunDirNorm = length(uSunDir) > 0.0001 ? normalize(uSunDir) : vec3(0.45, 0.78, 0.42);
      vec3 viewToLeaf = normalize(vFoliageWorldPos - cameraPosition);
      float sunScale = clamp(uSunIntensity / 2.1, 0.0, 1.15);
      float backScatter = pow(max(dot(viewToLeaf, sunDirNorm), 0.0), 3.0);
      float backFaceBoost = gl_FrontFacing ? 0.45 : 1.0;
      vec3 transTint = mix(vec3(0.68, 1.02, 0.52), uSunColor, 0.50);
      float ambientBounce = (gl_FrontFacing ? 0.032 : 0.072) * (0.14 + 0.86 * sunScale);
      outgoingLight += diffuseColor.rgb * leafMask * (
        transTint * backScatter * backFaceBoost * 0.38 * sunScale +
        vec3(ambientBounce)
      );
      #include <opaque_fragment>
    `,
        );
  };

  return { material, depth, uniforms };
}
