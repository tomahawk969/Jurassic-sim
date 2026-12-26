import * as T from 'three';
import type { PlantRecord, QualityLevel } from '../data/types';

// Low fog builds in humid air near sunrise and in the wake of rain.
// Direct light and turbulent wind disperse the layer.
export function mistStrength(
  humidity: number,
  sun: number,
  film: number,
  rain: number,
  wind: number,
) {
  const dawn = Math.exp(-(((sun - 0.16) / 0.24) ** 2));
  const sheltered = 1 / (1 + wind * wind * 0.85);
  return Math.min(1, (0.58 * dawn * humidity + film * (1 - rain) * 0.86 + rain * 0.21) * sheltered);
}

export class Understory {
  private readonly mat = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      tint: { value: new T.Color() },
      density: { value: 0 },
      flow: { value: new T.Vector2() },
    },
    vertexShader: `
   varying vec2 vCoords;
   varying vec2 vPatch;
   varying float vFade;
   void main(){
     vec3 pivot=instanceMatrix[3].xyz;
     vec4 centre=modelViewMatrix*vec4(pivot,1.);
     vFade=smoothstep(3.,13.,-centre.z)*(1.-smoothstep(35.,63.,-centre.z));
     vec2 extent=vec2(instanceMatrix[0].x,instanceMatrix[1].y);
     centre.xy+=position.xy*extent;
     vCoords=uv;
     vPatch=pivot.xz*0.27+position.xy*extent*vec2(.22,.35);
     gl_Position=projectionMatrix*centre;
   }`,
    fragmentShader: `
   uniform vec3 tint;
   uniform float density;
   uniform vec2 flow;
   varying vec2 vCoords;
   varying vec2 vPatch;
   varying float vFade;
   void main(){
     float mask=1.-smoothstep(.05,.50,length(vCoords-.5));
     vec2 p=vPatch-flow;
     float wisps=.57+.21*sin(p.x*2.+sin(p.y*3.))+.19*cos(p.y*4.1+p.x+sin(p.x*3.));
     gl_FragColor=vec4(tint, .39*mask*wisps*density*vFade);
     #include <tonemapping_fragment>
     #include <colorspace_fragment>
   }`,
  });
  readonly mesh = new T.InstancedMesh(new T.PlaneGeometry(), this.mat, 54);
  private readonly matrix = new T.Matrix4();
  private nextScan = 0;
  private lastCamera = new T.Vector3(Infinity, 0, Infinity);
  constructor() {
    this.mesh.name = 'Understory mist';
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
  }
  update(
    time: number,
    camera: T.Vector3,
    level: QualityLevel,
    plants: readonly PlantRecord[],
    strength: number,
    color: T.Color,
    flow: T.Vector2,
  ) {
    const mesh = this.mesh;
    mesh.visible = strength > 0.025;
    if (!mesh.visible) return;
    this.mat.uniforms.tint.value.copy(color);
    this.mat.uniforms.density.value = strength;
    this.mat.uniforms.flow.value.copy(flow).multiplyScalar(0.18);
    if (time < this.nextScan && this.lastCamera.distanceToSquared(camera) < 9) return;
    this.nextScan = time + 1;
    this.lastCamera.copy(camera);
    mesh.count = 0;
    const cap = level === 'high' ? 54 : level === 'medium' ? 32 : 12;
    for (const p of plants) {
      if (
        !p.active ||
        p.stage === 'dead' ||
        p.heightScale < 4 ||
        (p.x - camera.x) ** 2 + (p.z - camera.z) ** 2 > 64 ** 2
      )
        continue;
      const span = 12 + Math.min(14, p.heightScale);
      this.matrix.makeScale(span, 2.2 + 0.061 * span, 1).setPosition(p.x, p.y + 1.06, p.z);
      mesh.setMatrixAt(mesh.count++, this.matrix);
      if (mesh.count >= cap) break;
    }
    mesh.instanceMatrix.needsUpdate = true;
  }
  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.dispose();
    this.mat.dispose();
  }
}
