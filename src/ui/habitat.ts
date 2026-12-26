import { SeededRandom } from '../core/seededRandom';
import type { FieldStudy } from '../world/fieldStudy';

// Studio scenery provides scale and a light cue. It has no effect on ecology.
export class Habitat {
  private base = document.createElement('canvas');
  private fronds = document.createElement('canvas');
  private key = '';
  brightness = 1;
  constructor(
    private w: number,
    private h: number,
  ) {
    this.base.width = this.fronds.width = w;
    this.base.height = this.fronds.height = h;
  }
  private landscape(study: FieldStudy) {
    const { w, h } = this;
    const c = this.base.getContext('2d')!;
    const rng = new SeededRandom('riparian' + study.eraId);
    const dry = study.climate === 'dry',
      wet = study.climate === 'rain';
    const sand = dry || study.eraId === 'triassic';
    const sky = c.createLinearGradient(0, 0, 0, h * 0.72);
    sky.addColorStop(0, wet ? '#689099' : dry ? '#c29169' : '#6da8b3');
    sky.addColorStop(0.76, wet ? '#d4e3db' : dry ? '#ffe9b1' : '#fff3ce');
    c.fillStyle = sky;
    c.fillRect(0, 0, w, h);
    const glow = c.createRadialGradient(w * 0.26, 70, 5, w * 0.26, 70, 235);
    glow.addColorStop(0, '#fffdebf7');
    glow.addColorStop(1, '#ffefad00');
    c.fillStyle = glow;
    c.fillRect(0, 0, w, h);
    c.fillStyle = '#fffbe7';
    c.beginPath();
    c.arc(w * 0.26, 70, 21, 0, Math.PI * 2);
    c.fill();
    const conifer = (x: number, y: number, size: number, tint: string) => {
      c.fillStyle = tint;
      c.fillRect(x - size * 0.012, y - size, size * 0.024, size * 1.01);
      for (let j = 0; j < 18; j++) {
        const t = j / 18;
        const span = size * (0.025 + 0.15 * Math.pow(t, 0.64)) * rng.range(0.65, 1.15);
        const b = y - size * (1 - 0.71 * t);
        for (const side of [-1, 1]) {
          c.beginPath();
          c.moveTo(x, b);
          c.lineTo(x + side * span, b + size * rng.range(0.03, 0.093));
          for (let i = 5; i >= 0; i--)
            c.lineTo(x + (side * i * span) / 6, b + size * rng.range(0.072, 0.126));
          c.fill();
        }
      }
    };
    const hues = sand
      ? ['#bb9c76', '#987e5c', '#716748', '#455437']
      : ['#90ac9b', '#73958b', '#4b7668', '#284f44'];
    hues.forEach((tint, j) => {
      const ridge = (x: number) =>
        h * (0.37 + 0.088 * j) +
        Math.sin(x * 0.013 + j * 2) * 23 +
        Math.sin(x * 0.027 + j) * 8 +
        Math.sin(x * 0.061) * 3;
      c.fillStyle = tint;
      c.beginPath();
      c.moveTo(0, h);
      for (let x = 0; x <= w; x += 2) c.lineTo(x, ridge(x) + rng.range(-2, 2));
      c.lineTo(w, h);
      c.fill();
      for (let i = 0; i < 100; i++) {
        const x = rng.range(0, w);
        conifer(x, ridge(x) + 6, rng.range(7, 24) * (1 + j * 0.53), tint);
      }
      const haze = c.createLinearGradient(0, h * (0.28 + 0.09 * j), 0, h * (0.47 + 0.09 * j));
      haze.addColorStop(0, '#fff6d500');
      haze.addColorStop(1, '#fff6d56e');
      c.fillStyle = haze;
      c.fillRect(0, 0, w, h);
    });
    const bank = h * 0.72 - study.offset * 14;
    c.fillStyle = sand ? '#94774b' : '#558586';
    c.fillRect(0, bank - 25, w, h);
    for (let i = 0; i < 1100; i++) {
      c.fillStyle = i % 2 ? '#fff6cc65' : '#223b3444';
      c.fillRect(rng.range(0, w), bank + rng.range(-24, 34), rng.range(1, 36), rng.range(0.4, 2));
    }
    for (const edge of [0, w]) {
      for (let i = 0; i < 15; i++) {
        const x = edge + rng.range(-155, 155);
        conifer(x, bank - 15, rng.range(88, 310), i % 2 ? '#1a413a' : '#2c5746');
      }
    }
    const soil = c.createLinearGradient(0, h * 0.73, 0, h);
    soil.addColorStop(0, sand ? '#bc945f' : '#96a55f');
    soil.addColorStop(0.52, sand ? '#997146' : '#687741');
    soil.addColorStop(1, '#263928');
    c.fillStyle = soil;
    c.beginPath();
    c.moveTo(0, h);
    for (let x = 0; x <= w; x += 2)
      c.lineTo(x, h * 0.762 + 8 * Math.sin(x * 0.012) + rng.range(-2, 2));
    c.lineTo(w, h);
    c.fill();
    for (let i = 0; i < 4400; i++) {
      c.fillStyle = i % 2 ? '#eed1815c' : '#192a2380';
      c.fillRect(rng.range(0, w), rng.range(h * 0.788, h), rng.range(0.4, 7), rng.range(0.3, 2));
    }
    const f = this.fronds.getContext('2d')!;
    f.clearRect(0, 0, w, h);
    for (let i = 0; i < 44; i++) {
      const x = rng.range(0, w),
        size = (0.15 + Math.pow(Math.abs(x / w - 0.5) * 2, 4)) * rng.range(65, 168);
      for (let j = -4; j <= 4; j++) {
        f.save();
        f.translate(x, h + 7);
        f.rotate(j * 0.32 + rng.range(-0.11, 0.11));
        f.scale(size / 100, size / 100);
        f.fillStyle = f.strokeStyle = i % 2 ? '#142e24' : '#284830';
        f.beginPath();
        f.moveTo(0, 0);
        f.quadraticCurveTo(0, -60, 32, -87);
        f.stroke();
        for (let l = 0; l < 16; l++) {
          const t = l / 16,
            b = 32 * t * t,
            y = -120 * t + 33 * t * t;
          for (const side of [-1, 1]) {
            f.beginPath();
            f.moveTo(b, y);
            f.lineTo(b + side * 15 * (1 - t) + 6, y - 15);
            f.lineTo(b + 2, y - 6);
            f.fill();
          }
        }
        f.restore();
      }
    }
  }

  paint(c: CanvasRenderingContext2D, study: FieldStudy, time: number) {
    const key = study.eraId + study.climate + Math.round(study.offset * 5);
    if (key !== this.key) {
      this.landscape(study);
      this.key = key;
    }
    const sun = Math.sin((study.days - 0.25) * Math.PI * 2);
    const night = Math.max(0, Math.min(1, 0.4 - sun * 1.4));
    this.brightness = 1 - 0.6 * night - 0.22 * study.rainIntensity;
    c.drawImage(this.base, 0, 0);
    c.fillStyle = 'rgba(10,28,55,' + (0.73 * night + 0.16 * study.rainIntensity) + ')';
    c.fillRect(0, 0, this.w, this.h);
    if (night > 0.7) {
      c.fillStyle = '#f7f5dd';
      c.beginPath();
      c.arc(this.w * 0.26, 70, 18, 0, 2 * Math.PI);
      c.fill();
    }
    // Reflections and rain rings stay on the open strip of water between banks.
    const bank = this.h * 0.72 - study.offset * 14;
    const w = this.w;
    c.save();
    c.beginPath();
    c.rect(w * 0.14, bank - 22, w * 0.72, Math.min(30, this.h * 0.75 - bank + 22));
    c.clip();
    for (let i = 0; i < 100; i++) {
      const wave = (Math.sin(i * 17 + time * 2.2) + 1) * 0.5;
      const x = (w + i * 149 + time * (7 + study.wind * 5)) % w;
      c.fillStyle =
        'rgba(255,244,205,' + 0.32 * wave * (1 - night) * (1 - study.rainIntensity) + ')';
      c.fillRect(x, bank - 21 + ((i * 7.2) % 29), 6 + 24 * wave, 1.4);
    }
    c.lineWidth = 1.3;
    for (let i = 0; i < 80 * study.rainIntensity; i++) {
      const age = (time * 1.75 + i * 0.713) % 1;
      c.strokeStyle = 'rgba(212,242,248,' + 0.72 * (1 - age) + ')';
      c.beginPath();
      c.ellipse((i * 149) % w, bank - 19 + ((i * 31) % 24), 15 * age, 3 * age, 0, 0, 2 * Math.PI);
      c.stroke();
    }
    c.restore();
    for (let i = 0; i < 9 && study.mist > 0.01; i++) {
      const x = ((i * 277 + time * (4 + study.wind * 8) + w * 10) % (w + 300)) - 150;
      const y = bank - 46 + Math.cos(i * 71 + time * 0.5) * 21;
      c.save();
      c.translate(x, y);
      c.scale(1, 0.23);
      const haze = c.createRadialGradient(0, 0, 0, 0, 0, 180);
      haze.addColorStop(0, 'rgba(224,235,227,' + study.mist * (0.83 - 0.4 * night) + ')');
      haze.addColorStop(1, 'rgba(224,235,227,0)');
      c.fillStyle = haze;
      c.fillRect(-180, -180, 360, 360);
      c.restore();
    }
    c.fillStyle = 'rgba(255,244,204,' + 0.47 * (1 - study.rainIntensity) + ')';
    for (let i = 0; i < 30; i++) {
      c.beginPath();
      c.arc(
        (this.w + i * 83 + time * 8) % this.w,
        225 + Math.sin(time + i * 11) * 63,
        1.35,
        0,
        Math.PI * 2,
      );
      c.fill();
    }
  }

  foreground(c: CanvasRenderingContext2D, study: FieldStudy, t: number) {
    const dx = study.wind * (4 + Math.sin(t * 2.3) * 3);
    c.drawImage(this.fronds, dx - 8, study.film * 4, this.w + 16, this.h);
    const rain = study.rainIntensity;
    if (rain < 0.02) return;
    c.strokeStyle = 'rgba(225,245,255,.52)';
    c.lineWidth = 1.2;
    c.beginPath();
    for (let i = 0; i < 230 * rain; i++) {
      const y = (i * 131 + t * (540 + 19 * (i % 7))) % this.h,
        x = (i * 73 + y * study.wind * 0.32 + this.w) % this.w;
      c.moveTo(x, y);
      c.lineTo(x + 3.84 * study.wind, y + 12);
    }
    c.stroke();
  }
}
