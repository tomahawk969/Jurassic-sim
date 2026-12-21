import { Vector3 } from 'three';
import { damp } from '../fauna/gait';
import { activities, Motion, flat, slope, type Activity } from './motion';
import { sculpt } from './sculpt';
import { portrait, type Render, type Model } from './portrait';

type State = {
  modelContent?: { activity?: Activity; view?: string };
  privateContent?: { paused?: boolean; slow?: boolean; yaw?: number };
};
type Host = { widgetState?: State; setWidgetState?: (s: State) => Promise<void> };

export function showPrototype(
  root: HTMLElement,
  gpu?: (canvas: HTMLCanvasElement, model: Model) => Render | null,
) {
  const api = (window as Window & { openai?: Host }).openai;
  const canvas = root.querySelector('canvas')!;
  const model = sculpt();
  const accelerated = gpu?.(canvas, model);
  const render = accelerated ?? portrait(canvas, model);
  const buttons = root.querySelectorAll<HTMLButtonElement>('[data-act]');
  const play = root.querySelector<HTMLButtonElement>('[data-play]')!;
  const slowButton = root.querySelector<HTMLButtonElement>('[data-rate]')!;
  const camera = root.querySelector('select')!;
  const status = root.querySelector<HTMLElement>('[data-status]')!;
  const motion = new Motion();
  let paused = false,
    slow = false,
    action: Activity = 'walk',
    yaw = 0.38,
    target = yaw,
    dirty = true;
  let prevX: number | null = null,
    focus = 0,
    legs = 0;
  const skull = new Vector3();
  function sync(save = true) {
    dirty = true;
    buttons.forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.act === action));
      if (b.dataset.act === action) status.textContent = b.textContent;
    });
    play.textContent = paused ? 'เล่นต่อ' : 'หยุด';
    slowButton.setAttribute('aria-pressed', String(slow));
    if (save)
      api
        ?.setWidgetState?.({
          modelContent: { activity: action, view: camera.value },
          privateContent: { paused, slow, yaw: target },
        })
        ?.catch(() => {});
  }
  function restore(state?: State) {
    const m = state?.modelContent,
      p = state?.privateContent;
    if (m?.activity && activities.includes(m.activity)) action = m.activity;
    camera.value = m?.view === 'head' || m?.view === 'feet' ? m.view : 'full';
    paused = p?.paused ?? matchMedia('(prefers-reduced-motion: reduce)').matches;
    slow = p?.slow ?? false;
    yaw = target = typeof p?.yaw === 'number' && Number.isFinite(p.yaw) ? p.yaw : 0.38;
    if (paused) motion.step(3, action);
    sync(false);
  }
  restore(api?.widgetState);
  window.addEventListener('openai:set_globals', (e) => {
    const state = (e as CustomEvent).detail?.globals?.widgetState;
    if (state) restore(state);
  });
  buttons.forEach(
    (b) =>
      (b.onclick = () => {
        action = b.dataset.act as Activity;
        if (paused) motion.step(2, action);
        sync();
      }),
  );
  play.onclick = () => {
    paused = !paused;
    sync();
  };
  slowButton.onclick = () => {
    slow = !slow;
    sync();
  };
  camera.onchange = () => sync();
  root.querySelector<HTMLButtonElement>('[data-turn]')!.onclick = () => {
    target += Math.PI / 4;
    sync();
  };
  canvas.onpointerdown = (e) => {
    prevX = e.clientX;
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove = (e) => {
    if (prevX === null) return;
    target += ((prevX - e.clientX) * 6.28) / canvas.clientWidth;
    prevX = e.clientX;
    dirty = true;
  };
  canvas.onlostpointercapture = () => {
    prevX = null;
    sync();
  };
  let last = performance.now(),
    visible = true;
  const observer = new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    dirty = true;
  });
  observer.observe(root);
  const resize = new ResizeObserver(() => {
    dirty = true;
  });
  resize.observe(canvas);
  function draw(now: number) {
    if (!root.isConnected) {
      observer.disconnect();
      resize.disconnect();
      return;
    }
    requestAnimationFrame(draw);
    const dt = Math.min(0.075, Math.max(0, (now - last) * 0.001));
    last = now;
    if (!visible || document.hidden || (!dirty && paused)) return;
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    const ratio = Math.min(
      accelerated ? 2 : 1.6,
      (accelerated ? 1920 : 1150) / w,
      Math.max(1.35, devicePixelRatio),
    );
    const width = Math.round(w * ratio),
      height = Math.round(h * ratio);
    if (width !== canvas.width || height !== canvas.height) {
      canvas.width = width;
      canvas.height = height;
    }
    yaw = damp(yaw, target, dt, prevX === null ? 15 : 30);
    const face = Number(camera.value === 'head'),
      feet = Number(camera.value === 'feet');
    focus = damp(focus, face, dt, 12);
    legs = damp(legs, feet, dt, 12);
    dirty = Math.abs(yaw - target) + Math.abs(focus - face) + Math.abs(legs - feet) > 0.0002;
    if (!paused) motion.step(dt * (slow ? 0.5 : 1), action);
    const rough = Boolean(accelerated) && legs > 0.99 && action !== 'sleep';
    motion.pose(model, rough ? slope : flat);
    skull.set(0.52, 0.006, 0).applyMatrix4(model.nodes.head.matrixWorld);
    const full = 1 - focus - legs;
    const center = [
      -1.16 * full + skull.x * focus,
      (1.5 - 0.42 * motion.weights.sleep) * full +
        (skull.y - 0.055 * motion.weights.watch) * focus +
        legs * 1.04,
      skull.z * focus,
    ];
    const extent = Math.abs(Math.cos(yaw)) * 8.0 + Math.abs(Math.sin(yaw)) * 1.05;
    const span =
      full * Math.max(1.073 * extent, (w / h) * (3.73 + 0.44 * Math.abs(Math.sin(yaw)))) +
      focus *
        Math.max(1.67, (w / h) * (1.12 + 0.32 * (motion.weights.feed + motion.weights.drink))) +
      legs * Math.max(3.2, (w / h) * 2.8);
    render({ center, yaw, span, motion, rough });
  }
  draw(last);
}
