import { wingSpan, flightHead } from './v6/flight';
import { detailed } from './ui/specimen';
import { hasDetail, waterAnimal, snoutLength, tailFraction } from './v6/freshwater';
import { activity, poseSpecies } from './v6/locomotion';
import { settle, steer, steerLand, steerShore, strideCycles, travelSpeed, swimDepth, immersion, cornerSpeed, wrapAngle } from './fauna/steering';
import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { QUALITY_PRESETS } from './core/quality';
import { getEraConfig } from './data/eras/eraRegistry';
import { getAllFaunaSpecies } from './fauna/faunaRegistry';
import { FaunaRenderer } from './fauna/faunaRenderer';
import { createEmptyRecord } from './fauna/faunaSimulation';
import { strideMetres } from './fauna/gait';
import { anatomy as profiles } from './v6/profiles';
import './modelViewer.css';

export function showModels() {
  document.documentElement.lang = 'th';
  document.title = 'Jurassic Sim · ดูโมเดล 3D';
  const app = document.querySelector<HTMLElement>('#app')!;
  app.className = 'studio';
  app.innerHTML = `<header><div><small>JURASSIC SIM &nbsp; / &nbsp; V13.3 · FAUNA</small>
    <h1></h1><span id="period"></span></div><button id="forest">เปิดระบบจำลอง</button></header>
    <section><p>ลากเพื่อหมุน · เลื่อนหรือจีบเพื่อซูม</p>
    <nav><button id="prev" aria-label="ตัวก่อนหน้า">‹</button>
    <select id="species" aria-label="เลือกชนิดสัตว์"></select><button id="next" aria-label="ตัวถัดไป">›</button>
    <select id="action" aria-label="ท่าทาง">
      <option value="walk">เดิน</option><option value="run">วิ่ง</option>
      <option value="fly">บิน</option><option value="glide">ร่อน</option>
      <option value="swim">ว่ายน้ำ</option>
      <option value="swimTurn">ว่ายน้ำเลี้ยว</option>
      <option value="cruise">เร่งแล้วผ่อนแรง</option>
      <option value="swimBack">กลับตัวในน้ำ</option>
      <option value="shore">ขึ้นลงฝั่ง</option>
      <option value="bend">เลี้ยวซ้าย–ขวา</option><option value="reverse">กลับตัว</option>
      <option value="pivot">ชะลอแล้วหมุนตัว</option>
      <option value="watch">มองรอบตัว</option><option value="feed">กินอาหาร</option>
      <option value="drink">ดื่มน้ำ</option><option value="sleep">นอน</option>
    </select>
    <button id="map">แผนที่</button>
    <button id="face" aria-pressed="false">ใบหน้า</button>
    <button id="play">หยุด</button><button id="slow" aria-label="เล่นช้าครึ่งความเร็ว" aria-pressed="false">½×</button><button id="reset">คืนมุมกล้อง</button></nav></section>`;
  const el = (id: string) => document.getElementById(id)!;
  const picker = el('species') as HTMLSelectElement;
  const action = el('action') as HTMLSelectElement;
  const canvas = document.createElement('canvas');
  const params = new URLSearchParams(location.search);
  const gl = params.get('render') === 'cpu'
    ? null
    : canvas.getContext('webgl2', { antialias: true, alpha: true });
  const list = getAllFaunaSpecies().filter((spec) => gl || hasDetail(spec));
  const featured = [
    'allosaurus',
    'spinosaurus',
    'deinosuchus',
    'phytosaur',
    'goniopholis',
    'proganochelys',
    'pterosaur',
    'postosuchus',
    'triceratops',
    'tyrannosaurus',
  ];
  list.sort(
    (a, b) =>
      (featured.includes(a.id) ? featured.indexOf(a.id) : featured.length) -
      (featured.includes(b.id) ? featured.indexOf(b.id) : featured.length),
  );
  const title = (name: string) => name[0].toUpperCase() + name.slice(1);
  list.forEach((sp) => picker.add(new Option(title(sp.id), sp.id)));
  const renderer = gl
    ? new T.WebGLRenderer({ canvas, context: gl, alpha: true, antialias: true })
    : undefined;
  let software: ReturnType<typeof detailed> | undefined;
  let initialDistance = 1;
  if (renderer) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFShadowMap;
  }
  const waterBackdrop = document.createElement('div');
  waterBackdrop.className = 'water-backdrop';
  app.prepend(waterBackdrop, canvas);
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(32, 1, 0.01, 400);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  if (!renderer) {
    controls.enablePan = false;
    controls.minPolarAngle = Math.PI * 0.465;
    controls.maxPolarAngle = controls.minPolarAngle;
  }
  if (renderer) controls.maxPolarAngle = Math.PI * 0.51;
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
  let close = false,
    refocus = false;
  const aim = new T.Vector3();
  function focus(on: boolean) {
    close = on;
    refocus = on;
    el('face').textContent = on ? 'เต็มตัว' : 'ใบหน้า';
    el('face').setAttribute('aria-pressed', String(on));
  }
  function trackHead() {
    const animal = layer.group.getObjectByName('detail-' + species.id);
    const skull = animal?.getObjectByName('head');
    if (!skull) return;
    const h = profiles[species.id]?.head;
    const length =
      h?.[2] ??
      (species.id === 'pterosaur'
        ? flightHead
        : waterAnimal(species)
          ? snoutLength(species)
          : 1.08);
    const frill = species.id === 'triceratops',
      crest = species.id === 'parasaurolophus';
    const angle = ((h?.[5] ?? 0) * Math.PI) / 180;
    aim.set(
      length * (crest ? -0.05 : frill ? 0.21 : 0.48),
      length * (frill ? 0.086 : crest ? -0.08 : 0.48 * Math.sin(angle) - 0.058),
      0,
    );
    skull.localToWorld(aim);
    if (refocus) {
      const span = length * (frill ? 2.59 : crest ? 2.56 : 1.67);
      const dist =
        Math.max(span / camera.aspect, span * 0.895) / (2 * Math.tan((camera.fov * Math.PI) / 360));
      camera.position.set(-1, 0.075, 0.42).normalize().multiplyScalar(dist).add(aim);
      controls.minDistance = length * 0.52;
      refocus = false;
    } else camera.position.add(aim).sub(controls.target);
    controls.target.copy(aim);
    controls.update();
  }
  let bodyCenter = 0;
  function frame() {
    const flying = species.locomotion === 'flying';
    const len = flying ? wingSpan * 1.055 : species.bodyLengthM,
      h = species.bodyHeightM;
    const p = profiles[species.id];
    const offset = flying
      ? 0
      : p
        ? (p.spine[0][0] + p.head[0] + p.head[2]) * 0.5
        : species.id === 'allosaurus'
          ? -1.16
          : waterAnimal(species)
            ? (0.5 - tailFraction(species)) * len
            : -0.06 * len;
    const d =
      (Math.max(h * (flying ? 3.15 : 1.63), (len * 1.25) / camera.aspect) * 0.5) /
      Math.tan((camera.fov * Math.PI) / 360);
    bodyCenter = offset;
    controls.target.set(offset * Math.sin(record.heading), flying ? record.y : h * 0.5,
      offset * Math.cos(record.heading));
    const elevation = flying ? 0.83 : species.locomotion === 'semiaquatic' ? 0.48 : 0.12;
    camera.position
      .copy(controls.target)
      .add(
        new T.Vector3(-1, elevation, flying ? 1.48 : 0.23).normalize().multiplyScalar(d),
      );
    initialDistance = d;
    controls.minDistance = len * 0.07;
    controls.maxDistance = d * 2.4;
    controls.update();
    refocus = close;
  }
  function resize() {
    const w = app.clientWidth,
      h = app.clientHeight;
    if (renderer) {
      renderer.setPixelRatio(Math.min(devicePixelRatio, 2.25));
      renderer.setSize(w, h);
    } else {
      const scale = Math.min(1.5, 1040 / Math.max(w, h));
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
    }
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    frame();
  }
  function choose() {
    species = list[picker.selectedIndex];
    const era = species.eras[0];
    if (!renderer) {
      software?.mesh.geometry.dispose();
      software?.mesh.rig.dispose();
      software = detailed(species, canvas);
    } else if (period !== era) {
      if (layer) {
        scene.remove(layer.group);
        layer.dispose();
      }
      layer = new FaunaRenderer(source, getEraConfig(era), QUALITY_PRESETS.high, true);
      scene.add(layer.group);
      period = era;
    }
    record.heading = record.turnRate = record.lookTurn = record.tailTurn = record.bank = 0;
    record.speciesId = species.id;
    record.mind.serial++;
    record.stridePhase = 0.12;
    action.hidden = el('face').hidden = !hasDetail(species);
    const flying = species.locomotion === 'flying';
    for (const opt of Array.from(action.options)) {
      if (opt.value === 'pivot') {
        opt.hidden = opt.disabled = flying || species.locomotion === 'aquatic';
        continue;
      }
      if (waterTurns.includes(opt.value)) {
        opt.hidden = opt.disabled = species.locomotion !== 'semiaquatic';
        continue;
      }
      if (flying || opt.value === 'fly' || opt.value === 'glide') {
        opt.disabled = !(flying && ['fly', 'glide', 'bend', 'reverse', 'feed', 'sleep'].includes(opt.value));
        opt.hidden = opt.disabled;
        continue;
      }
      opt.hidden = false;
      opt.disabled =
        opt.value === 'swim'
          ? !waterAnimal(species)
          : species.locomotion === 'aquatic' && ['walk', 'run', 'drink'].includes(opt.value);
    }
    // Keep the selected turn for comparisons across species.
    if (!turning() || action.selectedOptions[0]?.disabled) {
      if (flying) action.value = 'fly';
      else if (waterAnimal(species)) action.value = 'swim';
      else if (action.selectedOptions[0]?.disabled) action.value = 'walk';
    }
    if (!hasDetail(species)) {
      action.value = 'walk';
      focus(false);
    }
    setPose();
    record.vz = commandedSpeed;
    wet = Number(action.value === 'swim' || waterTurns.includes(action.value));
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
  const waterTurns = ['swimTurn', 'swimBack', 'shore', 'cruise'];
  const turning = () => waterTurns.includes(action.value) ||
    action.value === 'bend' || action.value === 'reverse' || action.value === 'pivot';
  let turnTime = 0;
  let wet = 0;
  let startHeading = 0;
  let commandedSpeed = 0;
  let slow = false;
  function setPose() {
    turnTime = 0;
    startHeading = record.heading;
    const key = action.value;
    record.state =
      key === 'feed'
        ? 'graze'
        : key === 'drink'
          ? 'drink'
          : key === 'sleep'
            ? 'sleep'
            : key === 'run'
              ? 'flee'
              : 'wander';
    record.mind.feeding = Number(key === 'feed' || key === 'drink');
    commandedSpeed =
      key === 'run'
        ? species.runSpeedMps * 0.73
        : turning() || ['walk', 'swim', 'fly'].includes(key)
          ? species.walkSpeedMps * 0.76
          : 0;
    if (paused) {
      record.mind.serial++;
      record.vz = commandedSpeed;
    }
  }
  action.onchange = setPose;
  el('face').onclick = () => {
    focus(!close);
    if (!close) frame();
  };
  picker.onchange = choose;
  el('prev').onclick = () => step(-1);
  el('next').onclick = () => step(1);
  el('reset').onclick = () => {
    focus(false);
    frame();
  };
  el('slow').onclick = () => {
    slow = !slow;
    el('slow').setAttribute('aria-pressed', String(slow));
  };
  el('play').onclick = () => {
    paused = !paused;
    el('play').textContent = paused ? 'เล่นต่อ' : 'หยุด';
  };
  el('map').onclick = () => {
    location.hash = 'ecology';
  };
  const selected = params.get('animal');
  if (selected && list.some(s => s.id === selected)) picker.value = selected;
  if (params.get('turn') === 'pivot' || location.hash.includes('?pivot')) {
    action.value = 'pivot';
  } else if (params.get('turn') === 'cruise' || location.hash.includes('?cruise')) {
    if (!selected) picker.value = 'deinosuchus';
    action.value = 'cruise';
  } else if (params.get('turn') === 'water' || location.hash.includes('?water')) {
    if (!selected) picker.value = 'spinosaurus';
    action.value = 'swimTurn';
  } else if (location.hash.includes('?turn') || params.get('turn') === '1') {
    action.value = 'bend';
  }
  el('forest').onclick = () => {
    location.hash = 'forest';
    location.reload();
  };
  window.addEventListener('resize', resize);
  choose();
  resize();
  let last = performance.now();
  function draw(now: number) {
    const dt = paused ? 0 : Math.max(0, Math.min(0.08, (now - last) * 0.001)) * (slow ? 0.5 : 1);
    last = now;
    time += dt;
    const biped = species.locomotion === 'biped' || species.id === 'spinosaurus';
    let speed = commandedSpeed;
    const previousHeading = record.heading;
    const land = species.locomotion === 'biped' || species.locomotion === 'quadruped';
    const shore = species.locomotion === 'semiaquatic';
    const desiredWet = action.value === 'shore'
      ? T.MathUtils.smoothstep(Math.cos(turnTime * 0.55), -0.65, 0.65)
      : Number(action.value === 'swim' || waterTurns.includes(action.value));
    wet += (desiredWet - wet) * (1 - Math.exp(-5 * dt));
    const depth = swimDepth(species, wet);
    const swim = immersion(species, depth);
    const opacity = swim.toFixed(2);
    waterBackdrop.style.opacity = opacity;
    if (turning()) {
      turnTime += dt;
      const rate = species.turnSpeedRadps;
      const pivot = action.value === 'pivot';
      const reverse = action.value === 'reverse' || action.value === 'swimBack' || pivot;
      const duration = Math.PI / (rate * (shore ? 0.66 : 1)) + 1.45;
      if (pivot) {
        const cycle = turnTime % duration;
        const stop = T.MathUtils.smoothstep(cycle / duration, 0.08, 0.25);
        const resume = T.MathUtils.smoothstep(cycle / duration, 0.74, 0.94);
        speed *= 1 - stop + resume;
      } else if (action.value === 'cruise') {
        const pulse = 0.5 - 0.5 * Math.cos(turnTime * 1.06);
        speed *= 0.21 + 2.23 * pulse * pulse;
      }
      const target = startHeading + (reverse
        ? (Math.floor(turnTime / duration + 0.75) % 2) * Math.PI
        : 1.23 * Math.sin(turnTime * Math.min(rate, 1.27) * (shore ? 0.64 : 1)));
      if (shore) {
        speed *= steerShore(record, species, target, swim, dt);
      } else if (land) {
        speed *= steerLand(record, species, target, dt);
      } else {
        steer(record, target, rate, dt);
        record.bank = -record.turnRate * 0.028;
        speed *= cornerSpeed(wrapAngle(target - record.heading));
      }
    } else {
      settle(record, dt);
      record.bank *= Math.exp(-6 * dt);
    }
    const stride = strideMetres(species.id, species.bodyHeightM, biped);
    if ((land || shore) && commandedSpeed > 0)
      speed = travelSpeed(species, record.vz, speed, swim, dt);
    record.vz = speed;
    const cycles = land || shore
      ? strideCycles(dt * speed / stride, wrapAngle(record.heading - previousHeading), biped, swim)
      : dt * speed / stride;
    record.stridePhase = (record.stridePhase + cycles) % 1;
    record.animPhase += dt * (species.locomotion === 'flying' ? 4.2 : 2);
    if (renderer && !close && record.heading !== previousHeading) {
      // Follow the rotating centre of the silhouette, preserving manual
      // pan and zoom even when a long tail reverses direction.
      aim.set(bodyCenter * (Math.sin(record.heading) - Math.sin(previousHeading)), 0,
        bodyCenter * (Math.cos(record.heading) - Math.cos(previousHeading)));
      controls.target.add(aim);
      camera.position.add(aim);
    }
    controls.update();
    if (software) {
      const { mesh, motion, length, height, center } = software;
      motion.step(dt, activity(record, species), species, record, swim);
      motion.stride = record.stridePhase;
      poseSpecies(species, mesh, motion, record, swim);
      const angle = controls.getAzimuthalAngle() + Math.PI / 2 - record.heading;
      const zoom = controls.getDistance() / initialDistance;
      const airborne = species.locomotion === 'flying';
      const span = airborne
        ? Math.max(wingSpan * 1.19, 3.4 * camera.aspect)
        : Math.max(length * 1.24, height * camera.aspect * 1.95);
      aim.set(center, airborne ? 0 : height * 0.54, 0);
      let extent = span;
      if (close) {
        const skull = profiles[species.id]?.head;
        const l =
          skull?.[2] ??
          (species.id === 'pterosaur'
            ? flightHead
            : waterAnimal(species)
              ? snoutLength(species)
              : 1.08);
        aim.set(l * 0.39, l * (-0.05 + 0.45 * Math.sin(((skull?.[5] ?? 0) * Math.PI) / 180)), 0);
        mesh.nodes.head.localToWorld(aim);
        extent = l * Math.max(2.1, 1.75 * camera.aspect);
      }
      software.draw({
        swim: airborne ? 1 : swim,
        yaw: angle,
        elevation: shore && !close ? 0.4 : undefined,
        center: aim.toArray(),
        span: extent * zoom,
        motion,
        rough: false,
      });
    } else if (renderer) {
      layer.update(
        time,
        dt,
        camera,
        null,
        shore ? record.y + depth : undefined,
      );
      if (close) trackHead();
      renderer.render(scene, camera);
    }
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
}
