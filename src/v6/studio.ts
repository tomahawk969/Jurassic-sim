import * as T from 'three';
import { skinned } from './material';
import { slope } from './motion';
import type { Render, Model } from './portrait';
import { showPrototype } from './view';
import layout from './panel.html?raw';
import './studio.css';

function studio(canvas: HTMLCanvasElement, model: Model): Render | null {
  const context = canvas.getContext('webgl2', { alpha: true, antialias: true });
  if (!context) return null;
  const renderer = new T.WebGLRenderer({ canvas, context, alpha: true, antialias: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-4, 4, 2, -2, 0.1, 50);
  const sun = new T.DirectionalLight(0xffe9c8, 3.1);
  sun.position.set(3, 7, 4);
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(matchMedia('(pointer:coarse)').matches ? 1024 : 2048);
  Object.assign(sun.shadow.camera, { left: -5, right: 5, top: 5, bottom: -5, near: 0.25, far: 22 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.normalBias = 0.009;
  sun.shadow.bias = -0.00025;
  sun.shadow.radius = 3;
  const rim = new T.DirectionalLight(0xd6f6ed, 2.5);
  rim.position.set(-2, 4, -4);
  const fill = new T.HemisphereLight(0xe5f5ff, 0xe8d2a6, 1.55);
  const floor = new T.Mesh(
    new T.PlaneGeometry(16, 16).rotateX(-Math.PI / 2),
    new T.ShadowMaterial({ opacity: 0.28 }),
  );
  floor.receiveShadow = true;
  const terrain = new T.PlaneGeometry(10, 10, 100, 100).rotateX(-Math.PI / 2);
  const points = terrain.attributes.position;
  for (let i = 0; i < points.count; i++) points.setY(i, slope(points.getX(i), points.getZ(i)));
  terrain.computeVertexNormals();
  const bank = new T.Mesh(terrain, new T.MeshStandardMaterial({ color: 0x777660, roughness: 1 }));
  bank.receiveShadow = true;
  const animal = skinned(model);
  scene.add(animal, sun, rim, fill, floor, bank);
  let width = 0,
    height = 0;
  return ({ center, yaw, span, rough }) => {
    if (width !== canvas.width || height !== canvas.height) {
      width = canvas.width;
      height = canvas.height;
      renderer.setSize(width, height, false);
    }
    bank.visible = rough;
    floor.visible = !rough;
    camera.right = span / 2;
    camera.left = -span / 2;
    camera.top = (span * 0.5 * height) / width;
    camera.bottom = -camera.top;
    camera.position.set(
      center[0] + 12 * Math.sin(yaw),
      center[1] + 1.38,
      center[2] + 12 * Math.cos(yaw),
    );
    camera.lookAt(center[0], center[1], center[2]);
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
  };
}
export function openStudio(app: HTMLElement) {
  document.title = 'Allosaurus fragilis · Jurassic Sim V6.1';
  document.documentElement.lang = 'th';
  app.className = 'allo-studio';
  app.innerHTML = layout;
  showPrototype(document.getElementById('allo-study')!, studio);
}
