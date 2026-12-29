import type {
  AudioEnvironmentInput,
  FaunaArchetype,
  MeteorPhase,
} from '../data/types';

const MUTE_STORAGE_KEY = 'dino-sim-muted';
const MASTER_VOLUME = 0.72;
const MUTE_RAMP_SECONDS = 0.08;
const UNDERWATER_LOWPASS_HZ = 360;
const ABOVE_WATER_LOWPASS_HZ = 20000;
const ANIMAL_CALL_MIN_INTERVAL_SEC = 5.0;
const ANIMAL_CALL_MAX_INTERVAL_SEC = 11.0;

/**
 * Minimal cross-browser AudioContext constructor type.
 */
type AudioContextCtor = new () => AudioContext;

/**
 * Clamps a numeric value to the inclusive range [min, max].
 */
function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return value < min ? min : value > max ? max : value;
}

/**
 * Clamps a numeric value to the inclusive unit interval [0, 1].
 */
function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

/**
 * Clamps an optional stereo pan value to [-1, 1], defaulting non-finite values to center (0).
 */
function clampPan(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return value < -1 ? -1 : value > 1 ? 1 : value;
}

/**
 * Linearly interpolates between a and b by t.
 */
function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Safely reads the persisted mute flag from localStorage.
 */
function readPersistedMute(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return false;
    }
    return window.localStorage.getItem(MUTE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

/**
 * Safely writes the mute flag to localStorage.
 */
function writePersistedMute(muted: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.setItem(MUTE_STORAGE_KEY, muted ? 'true' : 'false');
  } catch {
    // Ignore storage access errors in restricted browsing contexts.
  }
}

/**
 * Resolves the browser AudioContext constructor if available.
 */
function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const win = window as Window & {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

/**
 * Simple deterministic PRNG for generating repeatable procedural noise buffers.
 */
function createNoiseRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Crossfades the tail of a noise buffer into its head for seamless looping.
 */
function applyLoopCrossfade(data: Float32Array, fadeSamples: number): void {
  const count = Math.min(fadeSamples, Math.floor(data.length / 4));
  for (let i = 0; i < count; i++) {
    const t = i / count;
    const headIdx = i;
    const tailIdx = data.length - count + i;
    const blended = data[tailIdx] * (1 - t) + data[headIdx] * t;
    data[headIdx] = blended;
  }
}

/**
 * Generates a looped white noise AudioBuffer.
 */
function createWhiteNoiseBuffer(
  ctx: AudioContext,
  durationSeconds: number,
  seed: number,
): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.max(1024, Math.floor(sampleRate * durationSeconds));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  const data = buffer.getChannelData(0);
  const rand = createNoiseRng(seed);

  for (let i = 0; i < length; i++) {
    data[i] = rand() * 2 - 1;
  }

  applyLoopCrossfade(data, Math.floor(sampleRate * 0.08));
  return buffer;
}

/**
 * Generates a looped pink-weighted noise AudioBuffer using Paul Kellet's filter.
 */
function createPinkNoiseBuffer(
  ctx: AudioContext,
  durationSeconds: number,
  seed: number,
): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.max(1024, Math.floor(sampleRate * durationSeconds));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  const data = buffer.getChannelData(0);
  const rand = createNoiseRng(seed);

  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  let maxAbs = 0.0001;

  for (let i = 0; i < length; i++) {
    const white = rand() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
    b6 = white * 0.115926;
    data[i] = pink;
    const abs = Math.abs(pink);
    if (abs > maxAbs) maxAbs = abs;
  }

  const norm = 0.85 / maxAbs;
  for (let i = 0; i < length; i++) {
    data[i] *= norm;
  }

  applyLoopCrossfade(data, Math.floor(sampleRate * 0.12));
  return buffer;
}

/**
 * Fully procedural Web Audio API soundscape manager for the Mesozoic simulation.
 * Generates wind, rain, thunder, flowing water, forest insects, archetype-tuned
 * animal calls, and volcanic/wildfire/meteor disaster audio with zero external files.
 */
export class SoundscapeManager {
  private ctx: AudioContext | null = null;
  private initialized = false;
  private disposed = false;
  private muted: boolean;
  private muteListeners = new Set<(muted: boolean) => void>();

  // Master bus and shared buffers
  private masterGain: GainNode | null = null;
  private submixBus: GainNode | null = null;
  private underwaterFilter: BiquadFilterNode | null = null;
  private whiteNoiseBuffer: AudioBuffer | null = null;
  private pinkNoiseBuffer: AudioBuffer | null = null;

  // Continuous layer nodes for clean modulation and disposal
  private continuousNodes: AudioNode[] = [];
  private activeSources: Array<AudioBufferSourceNode | OscillatorNode> = [];
  private pendingTimeouts = new Set<ReturnType<typeof setTimeout>>();

  // Wind layer
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private windGustDepth: GainNode | null = null;
  private windWhistleFilter: BiquadFilterNode | null = null;
  private windWhistleGain: GainNode | null = null;

  // Rain layer
  private rainHighFilter: BiquadFilterNode | null = null;
  private rainBodyFilter: BiquadFilterNode | null = null;
  private rainGain: GainNode | null = null;

  // Water layer
  private waterFilter: BiquadFilterNode | null = null;
  private waterGain: GainNode | null = null;

  // Forest canopy ambient bed
  private forestBedGain: GainNode | null = null;

  // Disaster layers
  private volcanoFilter: BiquadFilterNode | null = null;
  private volcanoGain: GainNode | null = null;
  private volcanoSubGain: GainNode | null = null;
  private volcanoPanner: StereoPannerNode | null = null;
  private wildfireBedFilter: BiquadFilterNode | null = null;
  private wildfireBedGain: GainNode | null = null;
  private wildfirePanner: StereoPannerNode | null = null;
  private meteorApproachFilter: BiquadFilterNode | null = null;
  private meteorApproachGain: GainNode | null = null;

  // Event edge-detection & procedural schedulers
  private lastLightningTime: number | null = null;
  private lastMeteorPhase: MeteorPhase = 'idle';
  private nextAnimalCallTimer = 4.2;
  private nextInsectChirpTimer = 1.4;
  private nextFireCrackleTimer = 0.25;
  private randomSeed = 0;

  constructor() {
    this.muted = readPersistedMute();
  }

  /**
   * Lazily constructs and resumes the Web Audio graph after a user gesture.
   * Idempotent and safe as a no-op in headless or SSR environments.
   */
  public unlock(): void {
    if (this.disposed) {
      return;
    }

    if (this.initialized && this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {
          // Ignore autoplay restriction errors until the next user gesture.
        });
      }
      return;
    }

    const AudioCtx = getAudioContextCtor();
    if (!AudioCtx) {
      return;
    }

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;
      this.buildAudioGraph(ctx);
      this.initialized = true;

      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {
          // Browser may wait for a subsequent gesture to finish resuming.
        });
      }
    } catch {
      // Gracefully remain disabled if Web Audio cannot be initialized.
      this.ctx = null;
      this.initialized = false;
    }
  }

  /**
   * Returns true once the Web Audio graph has been initialized.
   */
  public isUnlocked(): boolean {
    return this.initialized && this.ctx !== null && !this.disposed;
  }

  /**
   * Returns the current mute state.
   */
  public isMuted(): boolean {
    return this.muted;
  }

  /**
   * Updates the mute flag, persists it, and smoothly ramps master gain over ~80ms.
   */
  public setMuted(muted: boolean): void {
    const nextMuted = Boolean(muted);
    const changed = this.muted !== nextMuted;
    this.muted = nextMuted;
    writePersistedMute(nextMuted);

    if (this.ctx && this.masterGain && !this.disposed) {
      const now = this.ctx.currentTime;
      const target = nextMuted ? 0 : MASTER_VOLUME;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(this.masterGain.gain.value, now);
      this.masterGain.gain.linearRampToValueAtTime(
        target,
        now + MUTE_RAMP_SECONDS,
      );
    }

    if (changed) {
      for (const listener of this.muteListeners) {
        listener(nextMuted);
      }
    }
  }

  /**
   * Toggles the mute flag and returns the new state.
   */
  public toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  /**
   * Registers a callback invoked whenever the mute state changes.
   */
  public onMuteChange(cb: (muted: boolean) => void): () => void {
    this.muteListeners.add(cb);
    return () => {
      this.muteListeners.delete(cb);
    };
  }

  /**
   * Smoothly updates all continuous soundscape layers and triggers event-driven cues.
   */
  public update(input: AudioEnvironmentInput): void {
    if (this.disposed) {
      return;
    }

    // Track edge-triggered events even before unlock so stale booms do not play on first click.
    const isNewLightning =
      input.lightningTime !== null &&
      input.lightningTime !== this.lastLightningTime;
    const isMeteorImpactStart =
      input.meteorPhase === 'impact' && this.lastMeteorPhase !== 'impact';
    const isMeteorShockwaveStart =
      input.meteorPhase === 'shockwave' && this.lastMeteorPhase !== 'shockwave';

    this.lastLightningTime = input.lightningTime;
    this.lastMeteorPhase = input.meteorPhase;

    if (!this.initialized || !this.ctx || !this.submixBus) {
      return;
    }

    const ctx = this.ctx;
    if (ctx.state === 'suspended') {
      return;
    }

    const now = ctx.currentTime;
    const realDt = clamp(input.realDeltaSeconds, 0, 0.25);

    const wind = clamp01(input.windStrength);
    const rain = clamp01(input.rainIntensity);
    const water = clamp01(input.waterProximity);
    const sun = clamp01(input.sunlightLevel);
    const humidity = clamp01(input.humidity);
    const volcano = clamp01(input.volcanoIntensity);
    const wildfire = clamp01(input.wildfireIntensity);
    const meteorPhase = input.meteorPhase;
    const cameraUnderwater = input.cameraUnderwater === true;

    const isMeteorAftermath = meteorPhase === 'aftermath';
    const isMeteorCataclysm =
      meteorPhase === 'impact' || meteorPhase === 'shockwave';

    // 0. Master underwater lowpass muffling
    if (this.underwaterFilter) {
      const targetCutoff = cameraUnderwater
        ? UNDERWATER_LOWPASS_HZ
        : ABOVE_WATER_LOWPASS_HZ;
      this.underwaterFilter.frequency.setTargetAtTime(
        targetCutoff,
        now,
        cameraUnderwater ? 0.12 : 0.16,
      );
    }

    // 1. Wind layer modulation
    if (this.windFilter && this.windGain && this.windGustDepth) {
      const shockBoost = meteorPhase === 'shockwave' ? 0.55 : 0;
      const effectiveWind = clamp01(wind + shockBoost);
      const targetWindFreq = lerp(155, 920, effectiveWind * effectiveWind);
      const targetWindGain = lerp(0.022, 0.24, effectiveWind);
      const targetGustDepth = lerp(35, 210, effectiveWind);

      this.windFilter.frequency.setTargetAtTime(targetWindFreq, now, 0.28);
      this.windGain.gain.setTargetAtTime(targetWindGain, now, 0.25);
      this.windGustDepth.gain.setTargetAtTime(targetGustDepth, now, 0.35);
    }

    if (this.windWhistleFilter && this.windWhistleGain) {
      const whistleAmount = clamp01((wind - 0.38) / 0.62);
      const whistleFreq = lerp(520, 1080, whistleAmount);
      const whistleGain = whistleAmount * whistleAmount * 0.055;
      this.windWhistleFilter.frequency.setTargetAtTime(whistleFreq, now, 0.32);
      this.windWhistleGain.gain.setTargetAtTime(whistleGain, now, 0.32);
    }

    // 2. Rain layer modulation + thunder trigger
    if (this.rainHighFilter && this.rainBodyFilter && this.rainGain) {
      const rainCurve = Math.pow(rain, 1.15);
      this.rainHighFilter.frequency.setTargetAtTime(
        lerp(1850, 2900, rain),
        now,
        0.22,
      );
      this.rainBodyFilter.frequency.setTargetAtTime(
        lerp(560, 980, rain),
        now,
        0.25,
      );
      this.rainGain.gain.setTargetAtTime(rainCurve * 0.27, now, 0.22);
    }

    if (isNewLightning) {
      this.triggerThunder(clampPan(input.lightningPan));
    }

    // 3. Water wash modulation
    if (this.waterFilter && this.waterGain) {
      const rippleBoost = lerp(1.0, 1.25, wind);
      this.waterFilter.frequency.setTargetAtTime(
        lerp(480, 680, water),
        now,
        0.25,
      );
      this.waterGain.gain.setTargetAtTime(
        water * water * 0.16 * rippleBoost + water * 0.035,
        now,
        0.2,
      );
    }

    // 4. Forest ambience & insect chirp layer
    const insectSuppression =
      (1 - clamp01(rain * 2.1)) *
      (isMeteorAftermath || isMeteorCataclysm ? 0 : 1) *
      (1 - clamp01(volcano * 1.15));
    const warmthFactor = clamp01(0.28 + sun * 0.72);
    const humidityFactor = clamp01(0.22 + humidity * 0.85);
    const insectIntensity = warmthFactor * humidityFactor * insectSuppression;

    if (this.forestBedGain) {
      this.forestBedGain.gain.setTargetAtTime(
        insectIntensity * 0.022,
        now,
        0.4,
      );
    }

    // 5. Volcanic rumble & wildfire roaring bed
    if (this.volcanoFilter && this.volcanoGain && this.volcanoSubGain) {
      this.volcanoFilter.frequency.setTargetAtTime(
        lerp(75, 165, volcano),
        now,
        0.25,
      );
      this.volcanoGain.gain.setTargetAtTime(
        Math.pow(volcano, 0.9) * 0.34,
        now,
        0.22,
      );
      this.volcanoSubGain.gain.setTargetAtTime(volcano * 0.18, now, 0.28);
    }

    if (this.volcanoPanner) {
      this.volcanoPanner.pan.setTargetAtTime(
        clampPan(input.volcanoPan),
        now,
        0.25,
      );
    }

    if (this.wildfireBedFilter && this.wildfireBedGain) {
      this.wildfireBedFilter.frequency.setTargetAtTime(
        lerp(280, 560, wildfire),
        now,
        0.2,
      );
      this.wildfireBedGain.gain.setTargetAtTime(
        Math.pow(wildfire, 0.95) * 0.18,
        now,
        0.2,
      );
    }

    if (this.wildfirePanner) {
      this.wildfirePanner.pan.setTargetAtTime(
        clampPan(input.wildfirePan),
        now,
        0.25,
      );
    }

    // 6. Meteor atmospheric descent whistle & impact boom
    if (this.meteorApproachFilter && this.meteorApproachGain) {
      if (meteorPhase === 'approach') {
        this.meteorApproachFilter.frequency.setTargetAtTime(620, now, 1.2);
        this.meteorApproachGain.gain.setTargetAtTime(0.16, now, 0.65);
      } else {
        this.meteorApproachFilter.frequency.setTargetAtTime(220, now, 0.3);
        this.meteorApproachGain.gain.setTargetAtTime(0, now, 0.14);
      }
    }

    if (isMeteorImpactStart) {
      this.triggerMeteorImpactBoom();
    } else if (isMeteorShockwaveStart) {
      this.triggerShockwaveTail();
    }

    // Time-gated procedural events pause cleanly when the simulation is paused.
    if (input.paused || realDt <= 0) {
      return;
    }

    // Periodic Mesozoic insect/cicada chirps
    if (insectIntensity > 0.08) {
      this.nextInsectChirpTimer -= realDt;
      if (this.nextInsectChirpTimer <= 0) {
        this.triggerInsectChirp(insectIntensity);
        this.nextInsectChirpTimer = lerp(2.8, 0.95, insectIntensity) * (0.7 + this.nextRand() * 0.6);
      }
    }

    // Periodic wildfire crackle sparks
    if (wildfire > 0.04) {
      this.nextFireCrackleTimer -= realDt;
      if (this.nextFireCrackleTimer <= 0) {
        this.triggerFireCrackle(wildfire, clampPan(input.wildfirePan));
        this.nextFireCrackleTimer = lerp(0.55, 0.09, wildfire) * (0.65 + this.nextRand() * 0.75);
      }
    }

    // Throttled nearby fauna calls (every ~5-11 real seconds)
    if (input.nearbyAnimalCall) {
      this.nextAnimalCallTimer -= realDt;
      if (this.nextAnimalCallTimer <= 0) {
        const distNorm = clamp01(input.nearbyAnimalCall.distanceNorm);
        this.triggerAnimalCall(
          input.nearbyAnimalCall.archetype,
          distNorm,
          clampPan(input.animalCallPan),
        );
        this.nextAnimalCallTimer =
          ANIMAL_CALL_MIN_INTERVAL_SEC +
          this.nextRand() *
            (ANIMAL_CALL_MAX_INTERVAL_SEC - ANIMAL_CALL_MIN_INTERVAL_SEC);
      }
    } else if (this.nextAnimalCallTimer < 2.2) {
      // Keep a brief cooldown so calls do not fire instantaneously upon moving near a herd.
      this.nextAnimalCallTimer = 2.2;
    }
  }

  /**
   * Disconnects all audio nodes, clears pending timers, and closes the AudioContext cleanly.
   */
  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    for (const timer of this.pendingTimeouts) {
      clearTimeout(timer);
    }
    this.pendingTimeouts.clear();

    for (const src of this.activeSources) {
      try {
        src.stop();
      } catch {
        // Source may already have stopped.
      }
      try {
        src.disconnect();
      } catch {
        // Ignore already-disconnected nodes.
      }
    }
    this.activeSources.length = 0;

    for (const node of this.continuousNodes) {
      try {
        node.disconnect();
      } catch {
        // Ignore already-disconnected nodes.
      }
    }
    this.continuousNodes.length = 0;

    const ctx = this.ctx;
    this.ctx = null;
    this.initialized = false;
    this.masterGain = null;
    this.submixBus = null;
    this.underwaterFilter = null;
    this.whiteNoiseBuffer = null;
    this.pinkNoiseBuffer = null;
    this.windFilter = null;
    this.windGain = null;
    this.windGustDepth = null;
    this.windWhistleFilter = null;
    this.windWhistleGain = null;
    this.rainHighFilter = null;
    this.rainBodyFilter = null;
    this.rainGain = null;
    this.waterFilter = null;
    this.waterGain = null;
    this.forestBedGain = null;
    this.volcanoFilter = null;
    this.volcanoGain = null;
    this.volcanoSubGain = null;
    this.volcanoPanner = null;
    this.wildfireBedFilter = null;
    this.wildfireBedGain = null;
    this.wildfirePanner = null;
    this.meteorApproachFilter = null;
    this.meteorApproachGain = null;
    this.muteListeners.clear();

    if (ctx && ctx.state !== 'closed') {
      void ctx.close().catch(() => {
        // Ignore close rejections in restricted audio contexts.
      });
    }
  }

  /**
   * Builds the full procedural continuous audio graph connected to the master bus.
   */
  private buildAudioGraph(ctx: AudioContext): void {
    this.whiteNoiseBuffer = createWhiteNoiseBuffer(ctx, 3.0, 0x1337beef);
    this.pinkNoiseBuffer = createPinkNoiseBuffer(ctx, 4.0, 0x517cc1b7);

    // Master submix -> underwater lowpass filter -> gentle limiter compressor -> master gain -> destination
    const submixBus = ctx.createGain();
    submixBus.gain.value = 1.0;

    const underwaterFilter = ctx.createBiquadFilter();
    underwaterFilter.type = 'lowpass';
    underwaterFilter.frequency.value = ABOVE_WATER_LOWPASS_HZ;
    underwaterFilter.Q.value = 0.75;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -10;
    compressor.knee.value = 18;
    compressor.ratio.value = 4;
    compressor.attack.value = 0.008;
    compressor.release.value = 0.2;

    const masterGain = ctx.createGain();
    masterGain.gain.value = this.muted ? 0 : MASTER_VOLUME;

    submixBus.connect(underwaterFilter);
    underwaterFilter.connect(compressor);
    compressor.connect(masterGain);
    masterGain.connect(ctx.destination);

    this.submixBus = submixBus;
    this.underwaterFilter = underwaterFilter;
    this.masterGain = masterGain;
    this.continuousNodes.push(submixBus, underwaterFilter, compressor, masterGain);

    // --- Layer 1: Wind (pink noise + lowpass + slow gust LFO + high canopy whistle) ---
    const windSource = this.createLoopingSource(ctx, this.pinkNoiseBuffer);
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'lowpass';
    windFilter.frequency.value = 240;
    windFilter.Q.value = 1.6;

    const windGain = ctx.createGain();
    windGain.gain.value = 0.04;

    const gustLfo = ctx.createOscillator();
    gustLfo.type = 'sine';
    gustLfo.frequency.value = 0.11;
    this.activeSources.push(gustLfo);
    const windGustDepth = ctx.createGain();
    windGustDepth.gain.value = 60;

    gustLfo.connect(windGustDepth);
    windGustDepth.connect(windFilter.frequency);
    windSource.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(submixBus);

    const windWhistleSource = this.createLoopingSource(ctx, this.pinkNoiseBuffer);
    const windWhistleFilter = ctx.createBiquadFilter();
    windWhistleFilter.type = 'bandpass';
    windWhistleFilter.frequency.value = 620;
    windWhistleFilter.Q.value = 4.2;
    const windWhistleGain = ctx.createGain();
    windWhistleGain.gain.value = 0;

    windWhistleSource.connect(windWhistleFilter);
    windWhistleFilter.connect(windWhistleGain);
    windWhistleGain.connect(submixBus);

    windSource.start();
    windWhistleSource.start();
    gustLfo.start();

    this.windFilter = windFilter;
    this.windGain = windGain;
    this.windGustDepth = windGustDepth;
    this.windWhistleFilter = windWhistleFilter;
    this.windWhistleGain = windWhistleGain;
    this.continuousNodes.push(
      windFilter,
      windGain,
      windGustDepth,
      windWhistleFilter,
      windWhistleGain,
    );

    // --- Layer 2: Rain (high bandpass hiss + mid-low patter body) ---
    const rainHighSrc = this.createLoopingSource(ctx, this.whiteNoiseBuffer);
    const rainHighFilter = ctx.createBiquadFilter();
    rainHighFilter.type = 'bandpass';
    rainHighFilter.frequency.value = 2200;
    rainHighFilter.Q.value = 0.72;
    const rainHighMix = ctx.createGain();
    rainHighMix.gain.value = 0.7;

    const rainBodySrc = this.createLoopingSource(ctx, this.pinkNoiseBuffer);
    const rainBodyFilter = ctx.createBiquadFilter();
    rainBodyFilter.type = 'lowpass';
    rainBodyFilter.frequency.value = 740;
    rainBodyFilter.Q.value = 0.85;
    const rainBodyMix = ctx.createGain();
    rainBodyMix.gain.value = 0.55;

    const rainGain = ctx.createGain();
    rainGain.gain.value = 0;

    rainHighSrc.connect(rainHighFilter);
    rainHighFilter.connect(rainHighMix);
    rainHighMix.connect(rainGain);

    rainBodySrc.connect(rainBodyFilter);
    rainBodyFilter.connect(rainBodyMix);
    rainBodyMix.connect(rainGain);

    rainGain.connect(submixBus);

    rainHighSrc.start();
    rainBodySrc.start();

    this.rainHighFilter = rainHighFilter;
    this.rainBodyFilter = rainBodyFilter;
    this.rainGain = rainGain;
    this.continuousNodes.push(
      rainHighFilter,
      rainHighMix,
      rainBodyFilter,
      rainBodyMix,
      rainGain,
    );

    // --- Layer 3: Water (flowing stream / lake shore resonant bandpass) ---
    const waterSrc = this.createLoopingSource(ctx, this.pinkNoiseBuffer);
    const waterFilter = ctx.createBiquadFilter();
    waterFilter.type = 'bandpass';
    waterFilter.frequency.value = 540;
    waterFilter.Q.value = 1.45;

    const waterLfo = ctx.createOscillator();
    waterLfo.type = 'sine';
    waterLfo.frequency.value = 0.19;
    this.activeSources.push(waterLfo);
    const waterLfoDepth = ctx.createGain();
    waterLfoDepth.gain.value = 125;

    const waterShimmerSrc = this.createLoopingSource(ctx, this.whiteNoiseBuffer);
    const waterShimmerFilter = ctx.createBiquadFilter();
    waterShimmerFilter.type = 'bandpass';
    waterShimmerFilter.frequency.value = 1480;
    waterShimmerFilter.Q.value = 2.6;
    const waterShimmerMix = ctx.createGain();
    waterShimmerMix.gain.value = 0.28;

    const waterGain = ctx.createGain();
    waterGain.gain.value = 0;

    waterLfo.connect(waterLfoDepth);
    waterLfoDepth.connect(waterFilter.frequency);
    waterSrc.connect(waterFilter);
    waterFilter.connect(waterGain);

    waterShimmerSrc.connect(waterShimmerFilter);
    waterShimmerFilter.connect(waterShimmerMix);
    waterShimmerMix.connect(waterGain);

    waterGain.connect(submixBus);

    waterSrc.start();
    waterShimmerSrc.start();
    waterLfo.start();

    this.waterFilter = waterFilter;
    this.waterGain = waterGain;
    this.continuousNodes.push(
      waterFilter,
      waterLfoDepth,
      waterShimmerFilter,
      waterShimmerMix,
      waterGain,
    );

    // --- Layer 4: Forest canopy warm floor bed ---
    const forestSrc = this.createLoopingSource(ctx, this.pinkNoiseBuffer);
    const forestFilter = ctx.createBiquadFilter();
    forestFilter.type = 'bandpass';
    forestFilter.frequency.value = 340;
    forestFilter.Q.value = 0.9;
    const forestBedGain = ctx.createGain();
    forestBedGain.gain.value = 0;

    forestSrc.connect(forestFilter);
    forestFilter.connect(forestBedGain);
    forestBedGain.connect(submixBus);
    forestSrc.start();

    this.forestBedGain = forestBedGain;
    this.continuousNodes.push(forestFilter, forestBedGain);

    // --- Layer 6a: Volcanic rumble bed ---
    const volcanoSrc = this.createLoopingSource(ctx, this.pinkNoiseBuffer);
    const volcanoFilter = ctx.createBiquadFilter();
    volcanoFilter.type = 'lowpass';
    volcanoFilter.frequency.value = 95;
    volcanoFilter.Q.value = 2.2;
    const volcanoGain = ctx.createGain();
    volcanoGain.gain.value = 0;

    const volcanoSubOsc = ctx.createOscillator();
    volcanoSubOsc.type = 'sine';
    volcanoSubOsc.frequency.value = 39;
    this.activeSources.push(volcanoSubOsc);
    const volcanoSubGain = ctx.createGain();
    volcanoSubGain.gain.value = 0;

    const volcanoLfo = ctx.createOscillator();
    volcanoLfo.type = 'sine';
    volcanoLfo.frequency.value = 0.37;
    this.activeSources.push(volcanoLfo);
    const volcanoLfoDepth = ctx.createGain();
    volcanoLfoDepth.gain.value = 26;

    volcanoLfo.connect(volcanoLfoDepth);
    volcanoLfoDepth.connect(volcanoFilter.frequency);
    volcanoSrc.connect(volcanoFilter);
    volcanoFilter.connect(volcanoGain);

    const volcanoPanner = this.createStereoPanner(ctx, 0);
    const volcanoDest: AudioNode = volcanoPanner ?? submixBus;
    volcanoGain.connect(volcanoDest);

    volcanoSubOsc.connect(volcanoSubGain);
    volcanoSubGain.connect(volcanoDest);

    if (volcanoPanner) {
      volcanoPanner.connect(submixBus);
    }

    volcanoSrc.start();
    volcanoSubOsc.start();
    volcanoLfo.start();

    this.volcanoFilter = volcanoFilter;
    this.volcanoGain = volcanoGain;
    this.volcanoSubGain = volcanoSubGain;
    this.volcanoPanner = volcanoPanner;
    this.continuousNodes.push(
      volcanoFilter,
      volcanoGain,
      volcanoSubGain,
      volcanoLfoDepth,
    );
    if (volcanoPanner) {
      this.continuousNodes.push(volcanoPanner);
    }

    // --- Layer 6b: Wildfire low roaring bed ---
    const wildfireSrc = this.createLoopingSource(ctx, this.pinkNoiseBuffer);
    const wildfireBedFilter = ctx.createBiquadFilter();
    wildfireBedFilter.type = 'bandpass';
    wildfireBedFilter.frequency.value = 340;
    wildfireBedFilter.Q.value = 0.9;
    const wildfireBedGain = ctx.createGain();
    wildfireBedGain.gain.value = 0;

    wildfireSrc.connect(wildfireBedFilter);
    wildfireBedFilter.connect(wildfireBedGain);
    const wildfirePanner = this.connectWithPan(ctx, wildfireBedGain, submixBus, 0);
    wildfireSrc.start();

    this.wildfireBedFilter = wildfireBedFilter;
    this.wildfireBedGain = wildfireBedGain;
    this.wildfirePanner = wildfirePanner;
    this.continuousNodes.push(wildfireBedFilter, wildfireBedGain);
    if (wildfirePanner) {
      this.continuousNodes.push(wildfirePanner);
    }

    // --- Layer 6c: Meteor approach atmospheric roar ---
    const meteorApproachSrc = this.createLoopingSource(ctx, this.pinkNoiseBuffer);
    const meteorApproachFilter = ctx.createBiquadFilter();
    meteorApproachFilter.type = 'bandpass';
    meteorApproachFilter.frequency.value = 240;
    meteorApproachFilter.Q.value = 1.8;
    const meteorApproachGain = ctx.createGain();
    meteorApproachGain.gain.value = 0;

    meteorApproachSrc.connect(meteorApproachFilter);
    meteorApproachFilter.connect(meteorApproachGain);
    meteorApproachGain.connect(submixBus);
    meteorApproachSrc.start();

    this.meteorApproachFilter = meteorApproachFilter;
    this.meteorApproachGain = meteorApproachGain;
    this.continuousNodes.push(meteorApproachFilter, meteorApproachGain);
  }

  /**
   * Creates a tracked looping AudioBufferSourceNode with randomized phase offset.
   */
  private createLoopingSource(
    ctx: AudioContext,
    buffer: AudioBuffer,
  ): AudioBufferSourceNode {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.loopStart = 0;
    src.loopEnd = buffer.duration;
    this.activeSources.push(src);
    return src;
  }

  /**
   * Schedules a lightweight pseudo-random float in [0, 1).
   */
  private nextRand(): number {
    this.randomSeed = (this.randomSeed + 1) % 997;
    return (Math.random() * 0.85 + (this.randomSeed / 997) * 0.15) % 1;
  }

  /**
   * Schedules a tracked timeout that clears automatically on dispose.
   */
  private scheduleTimeout(cb: () => void, delayMs: number): void {
    const id = setTimeout(() => {
      this.pendingTimeouts.delete(id);
      if (!this.disposed) {
        cb();
      }
    }, delayMs);
    this.pendingTimeouts.add(id);
  }

  /**
   * Creates a StereoPannerNode when supported by the current AudioContext.
   * Returns null in headless or legacy environments without createStereoPanner.
   */
  private createStereoPanner(
    ctx: AudioContext,
    pan: number,
  ): StereoPannerNode | null {
    if (typeof ctx.createStereoPanner !== 'function') {
      return null;
    }
    const panner = ctx.createStereoPanner();
    panner.pan.value = clampPan(pan);
    return panner;
  }

  /**
   * Routes a node through a StereoPannerNode when supported, or connects directly to dest.
   * Returns the created panner so callers can track or disconnect it onended.
   */
  private connectWithPan(
    ctx: AudioContext,
    source: AudioNode,
    dest: AudioNode,
    pan: number,
  ): StereoPannerNode | null {
    const panner = this.createStereoPanner(ctx, pan);
    if (panner) {
      source.connect(panner);
      panner.connect(dest);
      return panner;
    }
    source.connect(dest);
    return null;
  }

  /**
   * Synthesizes a distant or near thunder crack followed by a rolling low rumble.
   */
  private triggerThunder(pan = 0): void {
    if (this.muted) return;
    const ctx = this.ctx;
    const dest = this.submixBus;
    const white = this.whiteNoiseBuffer;
    const pink = this.pinkNoiseBuffer;
    if (!ctx || !dest || !white || !pink) return;

    const capturedPan = clampPan(pan);
    const distanceDelayMs = Math.floor(80 + this.nextRand() * 380);
    const strength = lerp(0.55, 1.0, this.nextRand());

    this.scheduleTimeout(() => {
      if (!this.ctx || !this.submixBus || this.disposed || this.muted) return;
      const now = this.ctx.currentTime;

      // Sharp atmospheric crack
      const crackSrc = this.ctx.createBufferSource();
      crackSrc.buffer = white;
      const crackFilter = this.ctx.createBiquadFilter();
      crackFilter.type = 'lowpass';
      crackFilter.frequency.setValueAtTime(2400, now);
      crackFilter.frequency.exponentialRampToValueAtTime(260, now + 0.42);
      const crackGain = this.ctx.createGain();
      crackGain.gain.setValueAtTime(0.0001, now);
      crackGain.gain.linearRampToValueAtTime(0.28 * strength, now + 0.015);
      crackGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.55);

      crackSrc.connect(crackFilter);
      crackFilter.connect(crackGain);
      const crackPanner = this.connectWithPan(
        this.ctx,
        crackGain,
        this.submixBus,
        capturedPan,
      );
      crackSrc.start(now, this.nextRand() * 1.5, 0.65);
      crackSrc.onended = () => {
        crackSrc.disconnect();
        crackFilter.disconnect();
        crackGain.disconnect();
        crackPanner?.disconnect();
      };

      // Deep rolling rumble
      const duration = 3.1 + this.nextRand() * 1.8;
      const rumbleSrc = this.ctx.createBufferSource();
      rumbleSrc.buffer = pink;
      const rumbleFilter = this.ctx.createBiquadFilter();
      rumbleFilter.type = 'lowpass';
      rumbleFilter.frequency.setValueAtTime(195, now);
      rumbleFilter.frequency.exponentialRampToValueAtTime(52, now + duration);
      rumbleFilter.Q.value = 1.6;

      const rumbleGain = this.ctx.createGain();
      rumbleGain.gain.setValueAtTime(0.0001, now);
      rumbleGain.gain.linearRampToValueAtTime(0.46 * strength, now + 0.09);
      rumbleGain.gain.setValueAtTime(0.32 * strength, now + 0.45);
      rumbleGain.gain.linearRampToValueAtTime(0.4 * strength, now + 0.85);
      rumbleGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      rumbleSrc.connect(rumbleFilter);
      rumbleFilter.connect(rumbleGain);
      const rumblePanner = this.connectWithPan(
        this.ctx,
        rumbleGain,
        this.submixBus,
        capturedPan,
      );
      rumbleSrc.start(now, this.nextRand() * 2.0, duration + 0.1);
      rumbleSrc.onended = () => {
        rumbleSrc.disconnect();
        rumbleFilter.disconnect();
        rumbleGain.disconnect();
        rumblePanner?.disconnect();
      };

      // Low sub-bass thunder swell
      const subOsc = this.ctx.createOscillator();
      subOsc.type = 'sine';
      subOsc.frequency.setValueAtTime(64, now);
      subOsc.frequency.exponentialRampToValueAtTime(34, now + 1.9);
      const subGain = this.ctx.createGain();
      subGain.gain.setValueAtTime(0.0001, now);
      subGain.gain.linearRampToValueAtTime(0.2 * strength, now + 0.06);
      subGain.gain.exponentialRampToValueAtTime(0.0001, now + 2.0);

      subOsc.connect(subGain);
      const subPanner = this.connectWithPan(
        this.ctx,
        subGain,
        this.submixBus,
        capturedPan,
      );
      subOsc.start(now);
      subOsc.stop(now + 2.05);
      subOsc.onended = () => {
        subOsc.disconnect();
        subGain.disconnect();
        subPanner?.disconnect();
      };
    }, distanceDelayMs);
  }

  /**
   * Synthesizes a subtle periodic Mesozoic insect/cicada FM chirp pulse train.
   */
  private triggerInsectChirp(intensity: number): void {
    if (this.muted) return;
    const ctx = this.ctx;
    const dest = this.submixBus;
    if (!ctx || !dest) return;

    const now = ctx.currentTime;
    const pulses = 2 + Math.floor(this.nextRand() * 3);
    const carrierBase = lerp(3200, 4950, this.nextRand());
    const modFreq = lerp(38, 62, this.nextRand());
    const pulseDur = lerp(0.055, 0.095, this.nextRand());
    const gap = lerp(0.04, 0.08, this.nextRand());
    const totalDur = pulses * (pulseDur + gap) + 0.08;

    const carrier = ctx.createOscillator();
    carrier.type = 'sine';
    carrier.frequency.setValueAtTime(carrierBase, now);

    const modulator = ctx.createOscillator();
    modulator.type = 'sine';
    modulator.frequency.setValueAtTime(modFreq, now);
    const modGain = ctx.createGain();
    modGain.gain.setValueAtTime(carrierBase * 0.065, now);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(carrierBase, now);
    filter.Q.value = 3.2;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    const peak = clamp(0.022 * intensity * lerp(0.65, 1.0, this.nextRand()), 0.002, 0.03);

    for (let i = 0; i < pulses; i++) {
      const t0 = now + i * (pulseDur + gap);
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(peak, t0 + pulseDur * 0.35);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + pulseDur);
    }

    modulator.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(filter);
    filter.connect(env);
    env.connect(dest);

    carrier.start(now);
    modulator.start(now);
    carrier.stop(now + totalDur);
    modulator.stop(now + totalDur);

    carrier.onended = () => {
      carrier.disconnect();
      modulator.disconnect();
      modGain.disconnect();
      filter.disconnect();
      env.disconnect();
    };
  }

  /**
   * Synthesizes a crisp high-frequency wildfire ember crackle pop.
   */
  private triggerFireCrackle(wildfireIntensity: number, pan = 0): void {
    if (this.muted) return;
    const ctx = this.ctx;
    const dest = this.submixBus;
    const white = this.whiteNoiseBuffer;
    if (!ctx || !dest || !white) return;

    const now = ctx.currentTime;
    const dur = 0.008 + this.nextRand() * 0.018;
    const src = ctx.createBufferSource();
    src.buffer = white;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(lerp(1900, 5200, this.nextRand()), now);
    filter.Q.value = lerp(1.8, 4.0, this.nextRand());

    const gain = ctx.createGain();
    const peak = lerp(0.04, 0.14, this.nextRand()) * clamp01(wildfireIntensity);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(peak, now + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    const cracklePan = clampPan(pan + (this.nextRand() * 2 - 1) * 0.15);
    src.connect(filter);
    filter.connect(gain);
    const panner = this.connectWithPan(ctx, gain, dest, cracklePan);
    src.start(now, this.nextRand() * 2.5, dur + 0.01);
    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      gain.disconnect();
      panner?.disconnect();
    };
  }

  /**
   * Synthesizes a dramatic meteor impact boom, sub-bass pressure drop, and debris roar.
   */
  private triggerMeteorImpactBoom(): void {
    if (this.muted) return;
    const ctx = this.ctx;
    const dest = this.submixBus;
    const pink = this.pinkNoiseBuffer;
    const white = this.whiteNoiseBuffer;
    if (!ctx || !dest || !pink || !white) return;

    const now = ctx.currentTime;

    // Sub-bass planetary impact drop
    const subOsc = ctx.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(118, now);
    subOsc.frequency.exponentialRampToValueAtTime(24, now + 2.8);
    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.0001, now);
    subGain.gain.linearRampToValueAtTime(0.55, now + 0.025);
    subGain.gain.exponentialRampToValueAtTime(0.0001, now + 3.4);

    subOsc.connect(subGain);
    subGain.connect(dest);
    subOsc.start(now);
    subOsc.stop(now + 3.5);
    subOsc.onended = () => {
      subOsc.disconnect();
      subGain.disconnect();
    };

    // Massive blast roar
    const blastSrc = ctx.createBufferSource();
    blastSrc.buffer = pink;
    const blastFilter = ctx.createBiquadFilter();
    blastFilter.type = 'lowpass';
    blastFilter.frequency.setValueAtTime(2200, now);
    blastFilter.frequency.exponentialRampToValueAtTime(75, now + 4.2);
    blastFilter.Q.value = 1.1;

    const blastGain = ctx.createGain();
    blastGain.gain.setValueAtTime(0.0001, now);
    blastGain.gain.linearRampToValueAtTime(0.65, now + 0.03);
    blastGain.gain.setValueAtTime(0.45, now + 0.7);
    blastGain.gain.exponentialRampToValueAtTime(0.0001, now + 4.8);

    blastSrc.connect(blastFilter);
    blastFilter.connect(blastGain);
    blastGain.connect(dest);
    blastSrc.start(now, 0.1, 4.9);
    blastSrc.onended = () => {
      blastSrc.disconnect();
      blastFilter.disconnect();
      blastGain.disconnect();
    };

    // Sharp atmospheric transient flash burst
    const snapSrc = ctx.createBufferSource();
    snapSrc.buffer = white;
    const snapFilter = ctx.createBiquadFilter();
    snapFilter.type = 'highpass';
    snapFilter.frequency.setValueAtTime(900, now);
    const snapGain = ctx.createGain();
    snapGain.gain.setValueAtTime(0.0001, now);
    snapGain.gain.linearRampToValueAtTime(0.32, now + 0.01);
    snapGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);

    snapSrc.connect(snapFilter);
    snapFilter.connect(snapGain);
    snapGain.connect(dest);
    snapSrc.start(now, 0.2, 0.4);
    snapSrc.onended = () => {
      snapSrc.disconnect();
      snapFilter.disconnect();
      snapGain.disconnect();
    };
  }

  /**
   * Synthesizes a rolling shockwave sweep tail following the meteor blast.
   */
  private triggerShockwaveTail(): void {
    if (this.muted) return;
    const ctx = this.ctx;
    const dest = this.submixBus;
    const pink = this.pinkNoiseBuffer;
    if (!ctx || !dest || !pink) return;

    const now = ctx.currentTime;
    const dur = 3.8;
    const src = ctx.createBufferSource();
    src.buffer = pink;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(460, now);
    filter.frequency.exponentialRampToValueAtTime(95, now + dur);
    filter.Q.value = 1.4;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.32, now + 0.25);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    src.start(now, this.nextRand() * 1.2, dur + 0.1);
    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      gain.disconnect();
    };
  }

  /**
   * Dispatches an archetype-tailored synthesized animal call attenuated by distance.
   */
  private triggerAnimalCall(
    archetype: FaunaArchetype,
    distanceNorm: number,
    pan = 0,
  ): void {
    if (this.muted) return;
    const attenuation = Math.pow(clamp01(1 - distanceNorm), 1.35);
    if (attenuation <= 0.03) {
      return;
    }

    const callPan = clampPan(pan);
    switch (archetype) {
      case 'brachiosaurus':
      case 'diplodocus':
      case 'plateosaurus':
        this.playSauropodBellow(
          attenuation,
          archetype === 'plateosaurus',
          callPan,
        );
        break;
      case 'parasaurolophus':
      case 'edmontosaurus':
      case 'triceratops':
      case 'stegosaurus':
      case 'ankylosaurus':
        this.playHerbivoreHorn(attenuation, archetype, callPan);
        break;
      case 'tyrannosaurus':
      case 'allosaurus':
      case 'herrerasaurus':
      case 'postosuchus':
        this.playPredatorGrowl(
          attenuation,
          archetype === 'tyrannosaurus' ? 0.85 : 1.0,
          callPan,
        );
        break;
      case 'compsognathus':
      case 'coelophysis':
        this.playSmallTheropodChirp(attenuation, callPan);
        break;
      case 'pterosaur':
        this.playPterosaurCry(attenuation, callPan);
        break;
      case 'phytosaur':
        this.playPhytosaurBellow(attenuation, callPan);
        break;
      case 'proganochelys':
        this.playProganochelysGrunt(attenuation, callPan);
        break;
      case 'goniopholis':
        this.playGoniopholisBark(attenuation, callPan);
        break;
      case 'deinosuchus':
        this.playDeinosuchusRoar(attenuation, callPan);
        break;
      case 'spinosaurus':
        this.playSpinosaurusRoar(attenuation, callPan);
        break;
      case 'leptocleidus':
        this.playLeptocleidusChirp(attenuation, callPan);
        break;
    }
  }

  /**
   * Deep resonant sauropod bellow with slow pitch drop and warm lowpass swell.
   */
  private playSauropodBellow(
    gainScale: number,
    lighter: boolean,
    pan = 0,
  ): void {
    const ctx = this.ctx;
    const dest = this.submixBus;
    if (!ctx || !dest) return;

    const now = ctx.currentTime;
    const dur = (lighter ? 2.1 : 3.2) + this.nextRand() * 0.6;
    const baseFreq = lighter
      ? lerp(88, 108, this.nextRand())
      : lerp(54, 72, this.nextRand());

    const oscA = ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscA.frequency.setValueAtTime(baseFreq * 1.15, now);
    oscA.frequency.exponentialRampToValueAtTime(baseFreq * 0.78, now + dur);

    const oscB = ctx.createOscillator();
    oscB.type = 'triangle';
    oscB.frequency.setValueAtTime(baseFreq * 1.14, now);
    oscB.frequency.exponentialRampToValueAtTime(baseFreq * 0.76, now + dur);

    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 4.2;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 2.6;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(160, now);
    filter.frequency.linearRampToValueAtTime(lighter ? 420 : 310, now + dur * 0.35);
    filter.frequency.exponentialRampToValueAtTime(125, now + dur);
    filter.Q.value = 3.2;

    const env = ctx.createGain();
    const peak = 0.22 * gainScale;
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peak, now + dur * 0.25);
    env.gain.setValueAtTime(peak * 0.85, now + dur * 0.58);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    lfo.connect(lfoGain);
    lfoGain.connect(oscA.frequency);
    oscA.connect(filter);
    oscB.connect(filter);
    filter.connect(env);
    const panner = this.connectWithPan(ctx, env, dest, pan);

    oscA.start(now);
    oscB.start(now);
    lfo.start(now);
    oscA.stop(now + dur + 0.05);
    oscB.stop(now + dur + 0.05);
    lfo.stop(now + dur + 0.05);

    oscA.onended = () => {
      oscA.disconnect();
      oscB.disconnect();
      lfo.disconnect();
      lfoGain.disconnect();
      filter.disconnect();
      env.disconnect();
      panner?.disconnect();
    };
  }

  /**
   * Mid-range resonant horn/grunt tailored for hadrosaurs, ceratopsians, and armored herbivores.
   */
  private playHerbivoreHorn(
    gainScale: number,
    archetype: FaunaArchetype,
    pan = 0,
  ): void {
    const ctx = this.ctx;
    const dest = this.submixBus;
    if (!ctx || !dest) return;

    const now = ctx.currentTime;
    const isCrested = archetype === 'parasaurolophus';
    const isHadrosaur = isCrested || archetype === 'edmontosaurus';
    const dur = isCrested ? 1.85 : isHadrosaur ? 1.45 : 0.95;

    const startFreq = isCrested
      ? lerp(165, 205, this.nextRand())
      : isHadrosaur
        ? lerp(115, 145, this.nextRand())
        : lerp(82, 108, this.nextRand());

    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(
      isCrested ? startFreq * 1.42 : startFreq * 1.18,
      now + dur * 0.38,
    );
    osc.frequency.exponentialRampToValueAtTime(startFreq * 0.84, now + dur);

    const formant = ctx.createBiquadFilter();
    formant.type = 'bandpass';
    formant.frequency.setValueAtTime(isCrested ? 360 : 280, now);
    formant.frequency.linearRampToValueAtTime(isCrested ? 640 : 410, now + dur * 0.4);
    formant.frequency.linearRampToValueAtTime(240, now + dur);
    formant.Q.value = isCrested ? 5.0 : 3.0;

    const env = ctx.createGain();
    const peak = (isCrested ? 0.2 : 0.17) * gainScale;
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peak, now + 0.12);
    env.gain.setValueAtTime(peak * 0.8, now + dur * 0.55);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc.connect(formant);
    formant.connect(env);
    const panner = this.connectWithPan(ctx, env, dest, pan);

    osc.start(now);
    osc.stop(now + dur + 0.05);
    osc.onended = () => {
      osc.disconnect();
      formant.disconnect();
      env.disconnect();
      panner?.disconnect();
    };
  }

  /**
   * Guttural FM growl blended with breath noise for large theropods and Postosuchus.
   */
  private playPredatorGrowl(
    gainScale: number,
    pitchScale: number,
    pan = 0,
  ): void {
    const ctx = this.ctx;
    const dest = this.submixBus;
    const pink = this.pinkNoiseBuffer;
    if (!ctx || !dest || !pink) return;

    const now = ctx.currentTime;
    const dur = 1.45 + this.nextRand() * 0.7;
    const baseFreq = lerp(62, 82, this.nextRand()) * pitchScale;

    const carrier = ctx.createOscillator();
    carrier.type = 'sawtooth';
    carrier.frequency.setValueAtTime(baseFreq * 1.12, now);
    carrier.frequency.exponentialRampToValueAtTime(baseFreq * 0.68, now + dur);

    const mod = ctx.createOscillator();
    mod.type = 'sine';
    mod.frequency.setValueAtTime(26 + this.nextRand() * 9, now);
    const modGain = ctx.createGain();
    modGain.gain.setValueAtTime(22, now);

    const growlFilter = ctx.createBiquadFilter();
    growlFilter.type = 'lowpass';
    growlFilter.frequency.setValueAtTime(380, now);
    growlFilter.frequency.linearRampToValueAtTime(620, now + dur * 0.28);
    growlFilter.frequency.exponentialRampToValueAtTime(160, now + dur);
    growlFilter.Q.value = 2.8;

    const breathSrc = ctx.createBufferSource();
    breathSrc.buffer = pink;
    const breathFilter = ctx.createBiquadFilter();
    breathFilter.type = 'bandpass';
    breathFilter.frequency.setValueAtTime(420, now);
    breathFilter.Q.value = 1.8;
    const breathMix = ctx.createGain();
    breathMix.gain.value = 0.45;

    const env = ctx.createGain();
    const peak = 0.24 * gainScale;
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peak, now + 0.14);
    env.gain.setValueAtTime(peak * 0.78, now + dur * 0.45);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    mod.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(growlFilter);
    growlFilter.connect(env);

    breathSrc.connect(breathFilter);
    breathFilter.connect(breathMix);
    breathMix.connect(env);

    const panner = this.connectWithPan(ctx, env, dest, pan);

    carrier.start(now);
    mod.start(now);
    breathSrc.start(now, this.nextRand() * 1.5, dur + 0.05);
    carrier.stop(now + dur + 0.05);
    mod.stop(now + dur + 0.05);

    carrier.onended = () => {
      carrier.disconnect();
      mod.disconnect();
      modGain.disconnect();
      growlFilter.disconnect();
      breathSrc.disconnect();
      breathFilter.disconnect();
      breathMix.disconnect();
      env.disconnect();
      panner?.disconnect();
    };
  }

  /**
   * Light quick bird-like chirps for Compsognathus and Coelophysis.
   */
  private playSmallTheropodChirp(gainScale: number, pan = 0): void {
    const ctx = this.ctx;
    const dest = this.submixBus;
    if (!ctx || !dest) return;

    const now = ctx.currentTime;
    const notes = 2 + Math.floor(this.nextRand() * 2);

    for (let i = 0; i < notes; i++) {
      const start = now + i * 0.14;
      const dur = 0.09 + this.nextRand() * 0.04;
      const startFreq = lerp(1100, 1750, this.nextRand());
      const endFreq = startFreq * lerp(1.25, 0.72, this.nextRand());

      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(startFreq, start);
      osc.frequency.exponentialRampToValueAtTime(Math.max(400, endFreq), start + dur);

      const env = ctx.createGain();
      const peak = 0.11 * gainScale;
      env.gain.setValueAtTime(0.0001, start);
      env.gain.linearRampToValueAtTime(peak, start + 0.018);
      env.gain.exponentialRampToValueAtTime(0.0001, start + dur);

      osc.connect(env);
      const panner = this.connectWithPan(ctx, env, dest, pan);
      osc.start(start);
      osc.stop(start + dur + 0.02);
      osc.onended = () => {
        osc.disconnect();
        env.disconnect();
        panner?.disconnect();
      };
    }
  }

  /**
   * Soaring airy cry for Pterosaurs with swept pitch and soft wind breath.
   */
  private playPterosaurCry(gainScale: number, pan = 0): void {
    const ctx = this.ctx;
    const dest = this.submixBus;
    const white = this.whiteNoiseBuffer;
    if (!ctx || !dest || !white) return;

    const now = ctx.currentTime;
    const dur = 0.95 + this.nextRand() * 0.35;
    const peakFreq = lerp(1420, 1880, this.nextRand());

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(peakFreq * 0.76, now);
    osc.frequency.exponentialRampToValueAtTime(peakFreq, now + dur * 0.25);
    osc.frequency.exponentialRampToValueAtTime(peakFreq * 0.56, now + dur);

    const vib = ctx.createOscillator();
    vib.type = 'sine';
    vib.frequency.value = 18;
    const vibGain = ctx.createGain();
    vibGain.gain.value = 28;

    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = white;
    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = 'bandpass';
    noiseFilter.frequency.setValueAtTime(peakFreq * 0.9, now);
    noiseFilter.frequency.exponentialRampToValueAtTime(peakFreq * 0.6, now + dur);
    noiseFilter.Q.value = 3.5;
    const noiseMix = ctx.createGain();
    noiseMix.gain.value = 0.35;

    const mainFilter = ctx.createBiquadFilter();
    mainFilter.type = 'bandpass';
    mainFilter.frequency.setValueAtTime(peakFreq * 0.85, now);
    mainFilter.Q.value = 2.4;

    const env = ctx.createGain();
    const peak = 0.13 * gainScale;
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peak, now + 0.08);
    env.gain.setValueAtTime(peak * 0.7, now + dur * 0.48);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    vib.connect(vibGain);
    vibGain.connect(osc.frequency);
    osc.connect(mainFilter);
    mainFilter.connect(env);
    noiseSrc.connect(noiseFilter);
    noiseFilter.connect(noiseMix);
    noiseMix.connect(env);
    const panner = this.connectWithPan(ctx, env, dest, pan);

    osc.start(now);
    vib.start(now);
    noiseSrc.start(now, this.nextRand() * 1.5, dur + 0.05);
    osc.stop(now + dur + 0.05);
    vib.stop(now + dur + 0.05);

    osc.onended = () => {
      osc.disconnect();
      vib.disconnect();
      vibGain.disconnect();
      mainFilter.disconnect();
      noiseSrc.disconnect();
      noiseFilter.disconnect();
      noiseMix.disconnect();
      env.disconnect();
      panner?.disconnect();
    };
  }

  /**
   * Deep throaty crocodilian bellow paired with a raspy water hiss for Phytosaurs.
   */
  private playPhytosaurBellow(gainScale: number, pan = 0): void {
    const ctx = this.ctx;
    const dest = this.submixBus;
    const white = this.whiteNoiseBuffer;
    if (!ctx || !dest || !white) return;

    const now = ctx.currentTime;
    const dur = 1.75 + this.nextRand() * 0.45;
    const baseFreq = lerp(56, 72, this.nextRand());

    const carrier = ctx.createOscillator();
    carrier.type = 'sawtooth';
    carrier.frequency.setValueAtTime(baseFreq * 1.1, now);
    carrier.frequency.exponentialRampToValueAtTime(baseFreq * 0.72, now + dur);

    const subOsc = ctx.createOscillator();
    subOsc.type = 'triangle';
    subOsc.frequency.setValueAtTime(baseFreq * 0.54, now);
    subOsc.frequency.exponentialRampToValueAtTime(baseFreq * 0.38, now + dur);
    const subMix = ctx.createGain();
    subMix.gain.value = 0.55;

    const mod = ctx.createOscillator();
    mod.type = 'sine';
    mod.frequency.setValueAtTime(19 + this.nextRand() * 6, now);
    const modGain = ctx.createGain();
    modGain.gain.setValueAtTime(16, now);

    const bodyFilter = ctx.createBiquadFilter();
    bodyFilter.type = 'lowpass';
    bodyFilter.frequency.setValueAtTime(250, now);
    bodyFilter.frequency.linearRampToValueAtTime(420, now + dur * 0.3);
    bodyFilter.frequency.exponentialRampToValueAtTime(125, now + dur);
    bodyFilter.Q.value = 2.9;

    const bodyEnv = ctx.createGain();
    const peak = 0.22 * gainScale;
    bodyEnv.gain.setValueAtTime(0.0001, now);
    bodyEnv.gain.linearRampToValueAtTime(peak, now + 0.18);
    bodyEnv.gain.setValueAtTime(peak * 0.82, now + dur * 0.52);
    bodyEnv.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    // Raspy water exhale hiss layered across the second half of the bellow
    const hissStart = now + dur * 0.22;
    const hissDur = dur * 0.72;
    const hissSrc = ctx.createBufferSource();
    hissSrc.buffer = white;
    const hissFilter = ctx.createBiquadFilter();
    hissFilter.type = 'bandpass';
    hissFilter.frequency.setValueAtTime(1420, hissStart);
    hissFilter.frequency.exponentialRampToValueAtTime(640, hissStart + hissDur);
    hissFilter.Q.value = 2.1;

    const hissEnv = ctx.createGain();
    const hissPeak = 0.095 * gainScale;
    hissEnv.gain.setValueAtTime(0.0001, hissStart);
    hissEnv.gain.linearRampToValueAtTime(hissPeak, hissStart + 0.12);
    hissEnv.gain.exponentialRampToValueAtTime(0.0001, hissStart + hissDur);

    const mixBus = ctx.createGain();
    mixBus.gain.value = 1.0;

    mod.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(bodyFilter);
    subOsc.connect(subMix);
    subMix.connect(bodyFilter);
    bodyFilter.connect(bodyEnv);
    bodyEnv.connect(mixBus);

    hissSrc.connect(hissFilter);
    hissFilter.connect(hissEnv);
    hissEnv.connect(mixBus);

    const panner = this.connectWithPan(ctx, mixBus, dest, pan);

    carrier.start(now);
    subOsc.start(now);
    mod.start(now);
    hissSrc.start(hissStart, this.nextRand() * 1.4, hissDur + 0.04);

    const endTime = now + dur + 0.06;
    carrier.stop(endTime);
    subOsc.stop(endTime);
    mod.stop(endTime);

    carrier.onended = () => {
      carrier.disconnect();
      subOsc.disconnect();
      subMix.disconnect();
      mod.disconnect();
      modGain.disconnect();
      bodyFilter.disconnect();
      bodyEnv.disconnect();
      hissSrc.disconnect();
      hissFilter.disconnect();
      hissEnv.disconnect();
      mixBus.disconnect();
      panner?.disconnect();
    };
  }

  /**
   * Soft low prehistoric tortoise grunt followed by a subtle water plop for Proganochelys.
   */
  private playProganochelysGrunt(gainScale: number, pan = 0): void {
    const ctx = this.ctx;
    const dest = this.submixBus;
    const pink = this.pinkNoiseBuffer;
    if (!ctx || !dest || !pink) return;

    const now = ctx.currentTime;
    const gruntDur = 0.56 + this.nextRand() * 0.22;
    const baseFreq = lerp(92, 118, this.nextRand());

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.12, now + gruntDur * 0.28);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.66, now + gruntDur);

    const gruntFilter = ctx.createBiquadFilter();
    gruntFilter.type = 'lowpass';
    gruntFilter.frequency.setValueAtTime(290, now);
    gruntFilter.frequency.exponentialRampToValueAtTime(145, now + gruntDur);
    gruntFilter.Q.value = 1.9;

    const gruntEnv = ctx.createGain();
    const gruntPeak = 0.14 * gainScale;
    gruntEnv.gain.setValueAtTime(0.0001, now);
    gruntEnv.gain.linearRampToValueAtTime(gruntPeak, now + 0.08);
    gruntEnv.gain.exponentialRampToValueAtTime(0.0001, now + gruntDur);

    osc.connect(gruntFilter);
    gruntFilter.connect(gruntEnv);
    const gruntPanner = this.connectWithPan(ctx, gruntEnv, dest, pan);

    osc.start(now);
    osc.stop(now + gruntDur + 0.04);
    osc.onended = () => {
      osc.disconnect();
      gruntFilter.disconnect();
      gruntEnv.disconnect();
      gruntPanner?.disconnect();
    };

    // Subtle water plop (resonant bubble chirp + tiny splash transient)
    const plopStart = now + gruntDur * 0.68 + this.nextRand() * 0.14;
    const plopDur = 0.13;
    const plopOsc = ctx.createOscillator();
    plopOsc.type = 'sine';
    plopOsc.frequency.setValueAtTime(lerp(175, 225, this.nextRand()), plopStart);
    plopOsc.frequency.exponentialRampToValueAtTime(lerp(460, 580, this.nextRand()), plopStart + 0.085);

    const plopEnv = ctx.createGain();
    const plopPeak = 0.105 * gainScale;
    plopEnv.gain.setValueAtTime(0.0001, plopStart);
    plopEnv.gain.linearRampToValueAtTime(plopPeak, plopStart + 0.012);
    plopEnv.gain.exponentialRampToValueAtTime(0.0001, plopStart + plopDur);

    const splashSrc = ctx.createBufferSource();
    splashSrc.buffer = pink;
    const splashFilter = ctx.createBiquadFilter();
    splashFilter.type = 'bandpass';
    splashFilter.frequency.setValueAtTime(920, plopStart);
    splashFilter.frequency.exponentialRampToValueAtTime(420, plopStart + 0.16);
    splashFilter.Q.value = 1.6;

    const splashEnv = ctx.createGain();
    splashEnv.gain.setValueAtTime(0.0001, plopStart);
    splashEnv.gain.linearRampToValueAtTime(0.065 * gainScale, plopStart + 0.018);
    splashEnv.gain.exponentialRampToValueAtTime(0.0001, plopStart + 0.17);

    const plopMix = ctx.createGain();
    plopMix.gain.value = 1.0;

    plopOsc.connect(plopEnv);
    plopEnv.connect(plopMix);
    splashSrc.connect(splashFilter);
    splashFilter.connect(splashEnv);
    splashEnv.connect(plopMix);
    const plopPanner = this.connectWithPan(ctx, plopMix, dest, pan);

    plopOsc.start(plopStart);
    plopOsc.stop(plopStart + plopDur + 0.02);
    splashSrc.start(plopStart, this.nextRand() * 2.0, 0.2);

    splashSrc.onended = () => {
      plopOsc.disconnect();
      plopEnv.disconnect();
      splashSrc.disconnect();
      splashFilter.disconnect();
      splashEnv.disconnect();
      plopMix.disconnect();
      plopPanner?.disconnect();
    };
  }

  /**
   * Resonant mid-low crocodyliform bark/growl with a water splash ripple for Goniopholis.
   */
  private playGoniopholisBark(gainScale: number, pan = 0): void {
    const ctx = this.ctx;
    const dest = this.submixBus;
    const white = this.whiteNoiseBuffer;
    const pink = this.pinkNoiseBuffer;
    if (!ctx || !dest || !white || !pink) return;

    const now = ctx.currentTime;
    const barkDur = 0.72 + this.nextRand() * 0.28;
    const baseFreq = lerp(88, 114, this.nextRand());

    const carrier = ctx.createOscillator();
    carrier.type = 'sawtooth';
    carrier.frequency.setValueAtTime(baseFreq * 1.18, now);
    carrier.frequency.exponentialRampToValueAtTime(baseFreq * 1.24, now + 0.08);
    carrier.frequency.exponentialRampToValueAtTime(baseFreq * 0.64, now + barkDur);

    const mod = ctx.createOscillator();
    mod.type = 'sine';
    mod.frequency.setValueAtTime(32 + this.nextRand() * 10, now);
    const modGain = ctx.createGain();
    modGain.gain.setValueAtTime(24, now);

    const formant = ctx.createBiquadFilter();
    formant.type = 'bandpass';
    formant.frequency.setValueAtTime(520, now);
    formant.frequency.exponentialRampToValueAtTime(190, now + barkDur);
    formant.Q.value = 3.1;

    const barkEnv = ctx.createGain();
    const barkPeak = 0.21 * gainScale;
    barkEnv.gain.setValueAtTime(0.0001, now);
    barkEnv.gain.linearRampToValueAtTime(barkPeak, now + 0.038);
    barkEnv.gain.setValueAtTime(barkPeak * 0.72, now + barkDur * 0.35);
    barkEnv.gain.exponentialRampToValueAtTime(0.0001, now + barkDur);

    // Water splash ripple following the sharp croc bark
    const splashStart = now + 0.14;
    const splashDur = 0.65 + this.nextRand() * 0.2;
    const splashSrc = ctx.createBufferSource();
    splashSrc.buffer = white;
    const splashFilter = ctx.createBiquadFilter();
    splashFilter.type = 'bandpass';
    splashFilter.frequency.setValueAtTime(1550, splashStart);
    splashFilter.frequency.exponentialRampToValueAtTime(390, splashStart + splashDur);
    splashFilter.Q.value = 1.5;

    const rippleSrc = ctx.createBufferSource();
    rippleSrc.buffer = pink;
    const rippleFilter = ctx.createBiquadFilter();
    rippleFilter.type = 'bandpass';
    rippleFilter.frequency.setValueAtTime(640, splashStart);
    rippleFilter.frequency.exponentialRampToValueAtTime(280, splashStart + splashDur);
    rippleFilter.Q.value = 2.0;

    const splashEnv = ctx.createGain();
    const splashPeak = 0.11 * gainScale;
    splashEnv.gain.setValueAtTime(0.0001, splashStart);
    splashEnv.gain.linearRampToValueAtTime(splashPeak, splashStart + 0.055);
    splashEnv.gain.setValueAtTime(splashPeak * 0.48, splashStart + splashDur * 0.42);
    splashEnv.gain.linearRampToValueAtTime(splashPeak * 0.62, splashStart + splashDur * 0.58);
    splashEnv.gain.exponentialRampToValueAtTime(0.0001, splashStart + splashDur);

    const mixBus = ctx.createGain();
    mixBus.gain.value = 1.0;

    mod.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(formant);
    formant.connect(barkEnv);
    barkEnv.connect(mixBus);

    splashSrc.connect(splashFilter);
    splashFilter.connect(splashEnv);
    rippleSrc.connect(rippleFilter);
    rippleFilter.connect(splashEnv);
    splashEnv.connect(mixBus);

    const panner = this.connectWithPan(ctx, mixBus, dest, pan);

    const totalEnd = Math.max(now + barkDur, splashStart + splashDur) + 0.05;
    carrier.start(now);
    mod.start(now);
    carrier.stop(totalEnd);
    mod.stop(totalEnd);
    splashSrc.start(splashStart, this.nextRand() * 1.4, splashDur + 0.03);
    rippleSrc.start(splashStart, this.nextRand() * 2.0, splashDur + 0.03);

    carrier.onended = () => {
      carrier.disconnect();
      mod.disconnect();
      modGain.disconnect();
      formant.disconnect();
      barkEnv.disconnect();
      splashSrc.disconnect();
      splashFilter.disconnect();
      rippleSrc.disconnect();
      rippleFilter.disconnect();
      splashEnv.disconnect();
      mixBus.disconnect();
      panner?.disconnect();
    };
  }

  /**
   * Booming sub-bass giant crocodilian roar and infrasonic water rumble for Deinosuchus.
   */
  private playDeinosuchusRoar(gainScale: number, pan = 0): void {
    const ctx = this.ctx;
    const dest = this.submixBus;
    const pink = this.pinkNoiseBuffer;
    if (!ctx || !dest || !pink) return;

    const now = ctx.currentTime;
    const dur = 2.45 + this.nextRand() * 0.7;
    const subStart = lerp(34, 42, this.nextRand());
    const growlStart = lerp(52, 66, this.nextRand());

    // Infrasonic sub-bass core with slow crocodilian water-dance throb
    const subOsc = ctx.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.setValueAtTime(subStart, now);
    subOsc.frequency.exponentialRampToValueAtTime(subStart * 0.68, now + dur);

    const throbLfo = ctx.createOscillator();
    throbLfo.type = 'sine';
    throbLfo.frequency.setValueAtTime(7.2 + this.nextRand() * 2.4, now);
    const throbDepth = ctx.createGain();
    throbDepth.gain.value = 0.22;

    const subGain = ctx.createGain();
    subGain.gain.value = 0.78;

    // Deep guttural crocodilian roar body
    const carrier = ctx.createOscillator();
    carrier.type = 'sawtooth';
    carrier.frequency.setValueAtTime(growlStart, now);
    carrier.frequency.exponentialRampToValueAtTime(growlStart * 0.64, now + dur);

    const mod = ctx.createOscillator();
    mod.type = 'sine';
    mod.frequency.setValueAtTime(17 + this.nextRand() * 5, now);
    const modGain = ctx.createGain();
    modGain.gain.setValueAtTime(18, now);

    const roarFilter = ctx.createBiquadFilter();
    roarFilter.type = 'lowpass';
    roarFilter.frequency.setValueAtTime(210, now);
    roarFilter.frequency.linearRampToValueAtTime(350, now + dur * 0.28);
    roarFilter.frequency.exponentialRampToValueAtTime(92, now + dur);
    roarFilter.Q.value = 3.0;

    // Churning deep-water rumble noise
    const waterSrc = ctx.createBufferSource();
    waterSrc.buffer = pink;
    const waterFilter = ctx.createBiquadFilter();
    waterFilter.type = 'lowpass';
    waterFilter.frequency.setValueAtTime(145, now);
    waterFilter.frequency.exponentialRampToValueAtTime(68, now + dur);
    waterFilter.Q.value = 1.9;
    const waterMix = ctx.createGain();
    waterMix.gain.value = 0.52;

    const env = ctx.createGain();
    const peak = 0.27 * gainScale;
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peak, now + 0.24);
    env.gain.setValueAtTime(peak * 0.88, now + dur * 0.56);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    throbLfo.connect(throbDepth);
    throbDepth.connect(subGain.gain);
    subOsc.connect(subGain);
    subGain.connect(env);

    mod.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(roarFilter);
    roarFilter.connect(env);

    waterSrc.connect(waterFilter);
    waterFilter.connect(waterMix);
    waterMix.connect(env);

    const panner = this.connectWithPan(ctx, env, dest, pan);

    const stopAt = now + dur + 0.06;
    subOsc.start(now);
    throbLfo.start(now);
    carrier.start(now);
    mod.start(now);
    waterSrc.start(now, this.nextRand() * 1.5, dur + 0.05);

    subOsc.stop(stopAt);
    throbLfo.stop(stopAt);
    carrier.stop(stopAt);
    mod.stop(stopAt);

    carrier.onended = () => {
      subOsc.disconnect();
      throbLfo.disconnect();
      throbDepth.disconnect();
      subGain.disconnect();
      carrier.disconnect();
      mod.disconnect();
      modGain.disconnect();
      roarFilter.disconnect();
      waterSrc.disconnect();
      waterFilter.disconnect();
      waterMix.disconnect();
      env.disconnect();
      panner?.disconnect();
    };
  }

  /**
   * Deep cavernous booming piscivore roar with hollow nasal resonance for Spinosaurus.
   */
  private playSpinosaurusRoar(gainScale: number, pan = 0): void {
    const ctx = this.ctx;
    const dest = this.submixBus;
    const pink = this.pinkNoiseBuffer;
    if (!ctx || !dest || !pink) return;

    const now = ctx.currentTime;
    const dur = 2.15 + this.nextRand() * 0.6;
    const baseFreq = lerp(64, 80, this.nextRand());

    const oscA = ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscA.frequency.setValueAtTime(baseFreq, now);
    oscA.frequency.exponentialRampToValueAtTime(baseFreq * 1.09, now + dur * 0.2);
    oscA.frequency.exponentialRampToValueAtTime(baseFreq * 0.65, now + dur);

    const oscB = ctx.createOscillator();
    oscB.type = 'triangle';
    oscB.frequency.setValueAtTime(baseFreq * 0.99, now);
    oscB.frequency.exponentialRampToValueAtTime(baseFreq * 1.08, now + dur * 0.2);
    oscB.frequency.exponentialRampToValueAtTime(baseFreq * 0.63, now + dur);

    const mod = ctx.createOscillator();
    mod.type = 'sine';
    mod.frequency.setValueAtTime(24 + this.nextRand() * 7, now);
    const modGain = ctx.createGain();
    modGain.gain.setValueAtTime(19, now);

    // Deep cavernous chest body
    const bodyFilter = ctx.createBiquadFilter();
    bodyFilter.type = 'lowpass';
    bodyFilter.frequency.setValueAtTime(260, now);
    bodyFilter.frequency.linearRampToValueAtTime(340, now + dur * 0.26);
    bodyFilter.frequency.exponentialRampToValueAtTime(135, now + dur);
    bodyFilter.Q.value = 2.4;
    const bodyMix = ctx.createGain();
    bodyMix.gain.value = 0.72;

    // Hollow elongated snout / nasal crest resonance formant
    const nasalFormant = ctx.createBiquadFilter();
    nasalFormant.type = 'bandpass';
    nasalFormant.frequency.setValueAtTime(310, now);
    nasalFormant.frequency.linearRampToValueAtTime(530, now + dur * 0.32);
    nasalFormant.frequency.exponentialRampToValueAtTime(225, now + dur);
    nasalFormant.Q.value = 5.8;
    const nasalMix = ctx.createGain();
    nasalMix.gain.value = 0.85;

    // Cavernous rushing breath air
    const breathSrc = ctx.createBufferSource();
    breathSrc.buffer = pink;
    const breathFilter = ctx.createBiquadFilter();
    breathFilter.type = 'bandpass';
    breathFilter.frequency.setValueAtTime(480, now);
    breathFilter.frequency.exponentialRampToValueAtTime(240, now + dur);
    breathFilter.Q.value = 2.1;
    const breathMix = ctx.createGain();
    breathMix.gain.value = 0.38;

    const env = ctx.createGain();
    const peak = 0.25 * gainScale;
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peak, now + 0.16);
    env.gain.setValueAtTime(peak * 0.86, now + dur * 0.5);
    env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    mod.connect(modGain);
    modGain.connect(oscA.frequency);
    oscA.connect(bodyFilter);
    oscB.connect(bodyFilter);
    bodyFilter.connect(bodyMix);
    bodyMix.connect(env);

    oscA.connect(nasalFormant);
    oscB.connect(nasalFormant);
    nasalFormant.connect(nasalMix);
    nasalMix.connect(env);

    breathSrc.connect(breathFilter);
    breathFilter.connect(breathMix);
    breathMix.connect(env);

    const panner = this.connectWithPan(ctx, env, dest, pan);

    const stopAt = now + dur + 0.06;
    oscA.start(now);
    oscB.start(now);
    mod.start(now);
    breathSrc.start(now, this.nextRand() * 1.5, dur + 0.05);
    oscA.stop(stopAt);
    oscB.stop(stopAt);
    mod.stop(stopAt);

    oscA.onended = () => {
      oscA.disconnect();
      oscB.disconnect();
      mod.disconnect();
      modGain.disconnect();
      bodyFilter.disconnect();
      bodyMix.disconnect();
      nasalFormant.disconnect();
      nasalMix.disconnect();
      breathSrc.disconnect();
      breathFilter.disconnect();
      breathMix.disconnect();
      env.disconnect();
      panner?.disconnect();
    };
  }

  /**
   * Resonant aquatic chirps/clicks followed by a surface breath and splash whoosh for Leptocleidus.
   */
  private playLeptocleidusChirp(gainScale: number, pan = 0): void {
    const ctx = this.ctx;
    const dest = this.submixBus;
    const white = this.whiteNoiseBuffer;
    if (!ctx || !dest || !white) return;

    const now = ctx.currentTime;
    const chirps = 2 + Math.floor(this.nextRand() * 2);

    for (let i = 0; i < chirps; i++) {
      const start = now + i * 0.17;
      const dur = 0.12 + this.nextRand() * 0.045;
      const baseFreq = lerp(640, 1020, this.nextRand());

      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(baseFreq * 0.86, start);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.38, start + dur * 0.34);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.78, start + dur);

      const chirpFilter = ctx.createBiquadFilter();
      chirpFilter.type = 'bandpass';
      chirpFilter.frequency.setValueAtTime(baseFreq * 1.1, start);
      chirpFilter.Q.value = 4.2;

      const env = ctx.createGain();
      const peak = 0.13 * gainScale;
      env.gain.setValueAtTime(0.0001, start);
      env.gain.linearRampToValueAtTime(peak, start + 0.014);
      env.gain.exponentialRampToValueAtTime(0.0001, start + dur);

      osc.connect(chirpFilter);
      chirpFilter.connect(env);
      const panner = this.connectWithPan(ctx, env, dest, pan);

      osc.start(start);
      osc.stop(start + dur + 0.02);
      osc.onended = () => {
        osc.disconnect();
        chirpFilter.disconnect();
        env.disconnect();
        panner?.disconnect();
      };
    }

    // Surface breath exhale & splash whoosh
    const whooshStart = now + chirps * 0.14 + 0.06;
    const whooshDur = 0.48 + this.nextRand() * 0.18;
    const whooshSrc = ctx.createBufferSource();
    whooshSrc.buffer = white;

    const whooshFilter = ctx.createBiquadFilter();
    whooshFilter.type = 'bandpass';
    whooshFilter.frequency.setValueAtTime(440, whooshStart);
    whooshFilter.frequency.exponentialRampToValueAtTime(1480, whooshStart + whooshDur * 0.35);
    whooshFilter.frequency.exponentialRampToValueAtTime(520, whooshStart + whooshDur);
    whooshFilter.Q.value = 1.8;

    const whooshEnv = ctx.createGain();
    const whooshPeak = 0.115 * gainScale;
    whooshEnv.gain.setValueAtTime(0.0001, whooshStart);
    whooshEnv.gain.linearRampToValueAtTime(whooshPeak, whooshStart + whooshDur * 0.25);
    whooshEnv.gain.exponentialRampToValueAtTime(0.0001, whooshStart + whooshDur);

    whooshSrc.connect(whooshFilter);
    whooshFilter.connect(whooshEnv);
    const whooshPanner = this.connectWithPan(ctx, whooshEnv, dest, pan);

    whooshSrc.start(whooshStart, this.nextRand() * 1.4, whooshDur + 0.04);
    whooshSrc.onended = () => {
      whooshSrc.disconnect();
      whooshFilter.disconnect();
      whooshEnv.disconnect();
      whooshPanner?.disconnect();
    };
  }
}
