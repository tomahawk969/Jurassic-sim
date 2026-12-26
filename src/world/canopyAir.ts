import { Understory, mistStrength } from './understory';
import * as THREE from 'three';
import { SeededRandom } from '../core/seededRandom';
import type { PlantRecord, QualityLevel, WeatherState } from '../data/types';
import type { SkyAtmosphereOutput } from './sky';
import { computeStageHeightFactor } from '../flora/growth';

// Camera-facing sheets follow the solar direction from gaps at crown edges.
// Sampling the actual shadow map breaks up the light where branches occlude it.
export class CanopyAir {
  readonly group = new THREE.Group();
  private readonly light = new THREE.ShadowMaterial({
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
  });
  private readonly beams = new THREE.InstancedMesh(new THREE.PlaneGeometry(), this.light, 96);
  private readonly motes: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly matrix = new THREE.Matrix4();
  private readonly stem = new THREE.Vector3();
  private readonly side = new THREE.Vector3();
  private readonly axis = new THREE.Vector3();
  private readonly facing = new THREE.Vector3();
  private readonly flow = new THREE.Vector2();
  private previous = 0;
  private readonly mist = new Understory();

  constructor(
    seed: string,
    private humidity: number,
  ) {
    this.light.forceSinglePass = true;
    this.light.onBeforeCompile = (shader) => {
      shader.vertexShader =
        'varying vec2 vBeam;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvBeam=uv;',
        );
      shader.fragmentShader =
        'varying vec2 vBeam;\n' +
        shader.fragmentShader.replace(
          'gl_FragColor = vec4( color, opacity * ( 1.0 - getShadowMask() ) );',
          `
        float across=vBeam.x;
        float profile=sin(across*PI);
        float stripes=.64+.20*sin(20.*across)+.16*cos(41.*across);
        float falloff=smoothstep(0.,.28,vBeam.y)*(1.-smoothstep(.63,1.,vBeam.y));
        gl_FragColor=vec4(color,opacity*profile*profile*stripes*falloff*getShadowMask());
        `,
        );
    };
    this.beams.name = 'Canopy sunlight';
    this.beams.frustumCulled = false;
    this.beams.receiveShadow = true;
    this.beams.renderOrder = 3;
    const rng = new SeededRandom(seed + '::spores');
    const geom = new THREE.BufferGeometry();
    const positions = Float32Array.from({ length: 960 * 3 }, () => rng.range(-12, 12));
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uDrift: { value: this.flow },
        uColor: { value: new THREE.Color() },
        uLight: { value: 0 },
      },
      vertexShader: `
      uniform vec2 uDrift;
      uniform float uTime;
      varying float fade;
      void main(){
        vec3 p=position;
        p.xz+=uDrift+vec2(sin(p.z+uTime*.71),cos(p.x+uTime*.47))*.29;
        p.y+=sin(p.x+uTime*.44)*.38-uTime*.042;
        vec3 d=mod(p-cameraPosition+12.,24.)-12.;
        vec4 mv=viewMatrix*vec4(cameraPosition+d,1.);
        fade=(1.-smoothstep(4.,11.9,length(d)))*smoothstep(.6,1.8,length(d));
        gl_PointSize=clamp(11./max(.3,-mv.z),1.,4.);
        gl_Position=projectionMatrix*mv;
      }`,
      fragmentShader: `
      uniform vec3 uColor;
      uniform float uLight;
      varying float fade;
      void main(){
        float mask=1.-smoothstep(.08,.5,length(gl_PointCoord-.5));
        gl_FragColor=vec4(uColor,fade*mask*uLight);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    });
    this.motes = new THREE.Points(geom, material);
    this.motes.name = 'Windborne spores';
    this.motes.frustumCulled = false;
    this.motes.renderOrder = 4;
    this.group.add(this.beams, this.motes, this.mist.mesh);
  }

  update(
    time: number,
    camera: THREE.Vector3,
    level: QualityLevel,
    plants: readonly PlantRecord[],
    sun: THREE.Vector3,
    sky: SkyAtmosphereOutput,
    weather: WeatherState,
    heightAbove: number,
    film = 0,
  ) {
    const dt = Math.max(0, time - this.previous);
    this.previous = time;
    this.flow.x += weather.windDirectionX * weather.windStrength * dt * 0.67;
    this.flow.y += weather.windDirectionZ * weather.windStrength * dt * 0.67;
    const density = mistStrength(
      this.humidity,
      sky.sunlightLevel,
      film,
      weather.rainIntensity,
      weather.windStrength,
    );
    this.mist.update(
      time,
      camera,
      level,
      plants,
      density * (1 - THREE.MathUtils.smoothstep(heightAbove, 10, 32)),
      sky.fogColor,
      this.flow,
    );
    const visibility =
      (1 - THREE.MathUtils.smoothstep(heightAbove, 10, 25)) * (1 - weather.rainIntensity);
    const strength = sky.sunIntensity * 0.48 * visibility;
    const u = this.motes.material.uniforms;
    u.uTime.value = time;
    u.uColor.value.copy(sky.sunColor);
    u.uLight.value = 0.68 * strength;
    this.motes.visible = strength > 0.018;
    this.motes.geometry.setDrawRange(0, level === 'high' ? 960 : level === 'medium' ? 620 : 250);
    this.beams.visible = false;
    this.beams.count = 0;
    if (level === 'low' || strength < 0.07 || sun.y < 0.085) return;
    this.light.color.copy(sky.sunColor);
    this.light.opacity =
      0.34 * strength * (0.42 + 0.72 * this.humidity) * (1 - weather.cloudCover * 0.83);
    for (const p of plants) {
      if (
        !p.active ||
        p.heightScale < 7 ||
        p.stage === 'dead' ||
        (p.x - camera.x) ** 2 + (p.z - camera.z) ** 2 > 44 ** 2
      )
        continue;
      const h = p.heightScale * computeStageHeightFactor(p);
      if (h < 6) continue;
      const len = Math.min(31, (h * 0.7) / sun.y);
      this.stem.set(
        p.x + Math.sin(p.rotationY) * h * 0.18,
        p.y + h * 0.72,
        p.z + Math.cos(p.rotationY) * h * 0.18,
      );
      this.stem.addScaledVector(sun, -len * 0.5);
      this.facing.subVectors(camera, this.stem);
      if (this.facing.lengthSq() < 5) continue;
      this.side.crossVectors(sun, this.facing).normalize();
      this.facing.crossVectors(this.side, sun).normalize();
      this.side.multiplyScalar(Math.min(h * 0.29, 4.5));
      this.axis.copy(sun).multiplyScalar(len);
      this.matrix.makeBasis(this.side, this.axis, this.facing).setPosition(this.stem);
      this.beams.setMatrixAt(this.beams.count++, this.matrix);
      if (this.beams.count >= (level === 'high' ? 96 : 54)) break;
    }
    this.beams.visible = this.beams.count > 0;
    this.beams.instanceMatrix.needsUpdate = true;
  }
  dispose() {
    this.mist.dispose();
    this.group.removeFromParent();
    this.beams.dispose();
    this.beams.geometry.dispose();
    this.light.dispose();
    this.motes.geometry.dispose();
    this.motes.material.dispose();
  }
}
