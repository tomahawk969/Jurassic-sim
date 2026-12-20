import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { QUALITY_PRESETS } from './core/quality';
import { getEraConfig } from './data/eras/eraRegistry';
import { getAllFaunaSpecies } from './fauna/faunaRegistry';
import { FaunaRenderer } from './fauna/faunaRenderer';
import { createEmptyRecord } from './fauna/faunaSimulation';
import { strideMetres } from './fauna/gait';
import './modelViewer.css';

export function showModels() {
  document.documentElement.lang = 'th';
  document.title = 'Jurassic Sim · ดูโมเดล 3D';
  const app = document.querySelector<HTMLElement>('#app')!;
  app.className = 'studio';
  app.innerHTML = `<header><div><small>JURASSIC SIM &nbsp; / &nbsp; FAUNA</small>
    <h1></h1><span id="period"></span></div><button id="forest">เปิดระบบจำลอง</button></header>
    <section><p>ลากเพื่อหมุน · เลื่อนหรือจีบเพื่อซูม</p>
    <nav><button id="prev" aria-label="ตัวก่อนหน้า">‹</button>
    <select id="species" aria-label="เลือกชนิดสัตว์"></select><button id="next" aria-label="ตัวถัดไป">›</button>
    <button id="play">หยุด</button><button id="reset">คืนมุมกล้อง</button></nav></section>`;
  const el = (id: string) => document.getElementById(id)!;
  const picker = el('species') as HTMLSelectElement;
  const list = [...getAllFaunaSpecies()];
  const featured = ['allosaurus', 'stegosaurus', 'brachiosaurus'];
  list.sort(
    (a, b) =>
      (featured.includes(a.id) ? featured.indexOf(a.id) : 9) -
      (featured.includes(b.id) ? featured.indexOf(b.id) : 9),
  );
  const title = (name: string) => name[0].toUpperCase() + name.slice(1);
  list.forEach((sp) => picker.add(new Option(title(sp.id), sp.id)));
  const canvas = document.createElement('canvas');
  if (!canvas.getContext('webgl2', { antialias: true, alpha: true })) {
    app.textContent =
      'อุปกรณ์นี้เปิด WebGL 2 ไม่ได้ ลองเปิดไฟล์ใน Chrome หรือ Safari ที่เปิดใช้กราฟิก 3D';
    return;
  }
  const renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  app.prepend(canvas);
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(32, 1, 0.01, 400);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * 0.51;
  const key = new T.DirectionalLight(0xffe3b9, 2.93);
  key.position.set(-9, 15, 6);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.normalBias = 0.012;
  key.shadow.radius = 4;
  const rim = new T.DirectionalLight(0xffedc7, 2.8);
  rim.position.set(5, 3, -4);
  const floor = new T.Mesh(new T.PlaneGeometry(150, 150), new T.ShadowMaterial({ opacity: 0.34 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor, key, rim, new T.HemisphereLight(0xe6f5ff, 0xe6ceb3, 1.35));
  const record = createEmptyRecord(1);
  record.active = true;
  const pool = [record];
  const source = { getPool: () => pool, getPoolCapacity: () => 1 };
  let species = list[0],
    period = '',
    layer: FaunaRenderer,
    paused = false;
  let time = 0;
  function frame() {
    const flying = species.locomotion === 'flying';
    const len = flying ? 5.6 : species.bodyLengthM,
      h = species.bodyHeightM;
    const offset =
      species.id === 'brachiosaurus'
        ? 0
        : species.id === 'allosaurus'
          ? -0.98
          : species.id === 'stegosaurus'
            ? -0.6
            : -0.06 * len;
    const d =
      (Math.max(h * 1.63, (len * 1.25) / camera.aspect) * 0.5) /
      Math.tan((camera.fov * Math.PI) / 360);
    controls.target.set(0, flying ? record.y : h * 0.5, offset);
    camera.position
      .copy(controls.target)
      .add(new T.Vector3(-1, flying ? 0.45 : 0.12, 0.23).normalize().multiplyScalar(d));
    controls.minDistance = len * 0.07;
    controls.maxDistance = d * 2.4;
    controls.update();
  }
  function resize() {
    const w = app.clientWidth,
      h = app.clientHeight;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    frame();
  }
  function choose() {
    species = list[picker.selectedIndex];
    const era = species.eras[0];
    if (period !== era) {
      if (layer) {
        scene.remove(layer.group);
        layer.dispose();
      }
      layer = new FaunaRenderer(source, getEraConfig(era), QUALITY_PRESETS.high);
      scene.add(layer.group);
      period = era;
    }
    record.speciesId = species.id;
    record.stridePhase = 0.12;
    record.vz = species.walkSpeedMps;
    record.y = species.locomotion === 'flying' ? 1.6 : 0;
    const size = Math.max(2, species.bodyLengthM * 0.86);
    key.position.set(-size, size * 1.6, size * 0.66);
    Object.assign(key.shadow.camera, {
      left: -size,
      right: size,
      top: size,
      bottom: -size,
      near: 0.05,
      far: size * 5,
    });
    key.shadow.camera.updateProjectionMatrix();
    app.querySelector('h1')!.textContent = species.scientificName;
    el('period').textContent =
      { triassic: 'ไทรแอสซิก', jurassic: 'จูแรสซิก', cretaceous: 'ครีเทเชียส' }[era] + 'ตอนปลาย';
    frame();
  }
  function step(n: number) {
    picker.selectedIndex = (picker.selectedIndex + n + list.length) % list.length;
    choose();
  }
  picker.onchange = choose;
  el('prev').onclick = () => step(-1);
  el('next').onclick = () => step(1);
  el('reset').onclick = frame;
  el('play').onclick = () => {
    paused = !paused;
    el('play').textContent = paused ? 'เล่นต่อ' : 'หยุด';
  };
  el('forest').onclick = () => {
    location.hash = 'forest';
    location.reload();
  };
  window.addEventListener('resize', resize);
  choose();
  resize();
  let last = performance.now();
  function draw(now: number) {
    const dt = paused ? 0 : Math.min(0.08, (now - last) * 0.001);
    last = now;
    time += dt;
    const biped = species.locomotion === 'biped';
    const speed = species.walkSpeedMps * 0.76;
    const stride = strideMetres(species.id, species.bodyHeightM, biped);
    record.stridePhase = (record.stridePhase + (dt * speed) / stride) % 1;
    record.animPhase += dt * (species.locomotion === 'flying' ? 4.2 : 2);
    controls.update();
    layer.update(time, dt, camera, null);
    renderer.render(scene, camera);
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
}
