import { AnimalTraces } from './world/animalTraces';
import { showStudy } from './ui/study';
import { showForestPreview } from './ui/forestPreview';
import './style.css';
import * as THREE from 'three';
import { CameraManager } from './camera/cameraManager';
import { ExplorationInput } from './camera/inputState';
import { GameLoop } from './core/gameLoop';
import { SoundscapeManager } from './core/audio';
import { AdaptiveQuality } from './core/adaptiveQuality';
import { QualityManager } from './core/quality';
import { RendererManager } from './core/renderer';
import { SimulationClock } from './core/time';
import { buildShareUrl, parseShareState } from './core/urlState';
import { getEraConfig } from './data/eras/eraRegistry';
import type {
  AnimalInfoCardData,
  AudioEnvironmentInput,
  CameraPresetId,
  DayPhase,
  EraConfig,
  EraId,
  FaunaArchetype,
  FaunaEnvironmentInput,
  FloraEnvironmentState,
  FollowTargetPose,
  InfoCardData,
  LiveEcosystemEvent,
  LiveEcosystemEventKind,
  PlantInfoCardData,
  QualityLevel,
  QualityPresetConfig,
  SeasonState,
  WeatherMode,
  WeatherState,
} from './data/types';
import { DisasterManager } from './disasters/disasterManager';
import { activityKey } from './fauna/ecology';
import { getFaunaSpecies } from './fauna/faunaRegistry';
import { FaunaRenderer } from './fauna/faunaRenderer';
import { FaunaSimulation } from './fauna/faunaSimulation';
import { NestRenderer } from './fauna/nestRenderer';
import { CanopyAir } from './world/canopyAir';
import { ForestFloor } from './flora/forestFloor';
import { FloraRenderer } from './flora/floraRenderer';
import { FloraSimulation } from './flora/floraSimulation';
import { getFloraSpecies } from './flora/speciesRegistry';
import { HudController } from './ui/hud';
import { I18n, loadStoredLocale } from './ui/i18n';
import { InfoCardController } from './ui/infoCard';
import type { MinimapDotKind, MinimapFrame } from './ui/minimap';
import { TouchControls } from './ui/touchControls';
import {
  LoadingOverlayController,
  WelcomeCardController,
} from './ui/welcome';
import { HorizonSkirt } from './world/horizonSkirt';
import { WorldHabitats } from './world/habitats';
import { WorldLandmarks } from './world/landmarks';
import { SeasonSystem } from './world/season';
import { SkySystem, type SkyAtmosphereOutput } from './world/sky';
import { SkyEnvironment } from './world/skyEnvironment';
import { TerrainSystem } from './world/terrain';
import { WaterSystem } from './world/water';
import { HeadwaterWaterfall } from './world/waterfall';
import { LivingWaterfront } from './world/waterfront';
import { WeatherSystem } from './world/weather';

const DEFAULT_SEED = 'jurassic-valley-001';
const AUDIBLE_ANIMAL_RANGE_M = 90;
const AUDIBLE_ANIMAL_RANGE_SQ = AUDIBLE_ANIMAL_RANGE_M * AUDIBLE_ANIMAL_RANGE_M;
const WATER_PROBE_RADII = [6, 14, 24, 38] as const;
const WATER_PROBE_ANGLES = 8;
const ECOSYSTEM_SAMPLE_INTERVAL_SECONDS = 5;
const UNDERWATER_FOG_SHALLOW_COLOR = new THREE.Color('#114b4f');
const UNDERWATER_FOG_DEEP_COLOR = new THREE.Color('#051d24');
const UNDERWATER_FOG_SHALLOW_DENSITY = 0.032;
const UNDERWATER_FOG_DEEP_DENSITY = 0.055;
const LIVE_TICKER_EVENT_KINDS = new Set<LiveEcosystemEventKind>([
  'packHunt',
  'hunt',
  'ambush',
  'fish',
  'birth',
  'migration',
  'nest',
  'hatch',
  'bask',
]);
const FRESHWATER_EVENT_SPECIES = new Set<string>([
  'spinosaurus',
  'deinosuchus',
  'leptocleidus',
  'phytosaur',
  'goniopholis',
]);

interface WorldLayer {
  readonly object: THREE.Object3D;
  applyQuality?(quality: QualityPresetConfig): void;
  dispose(): void;
}

interface WorldBundle {
  terrain: TerrainSystem;
  horizonSkirt: HorizonSkirt;
  landmarks: WorldLandmarks;
  habitats: WorldHabitats;
  minimapShelters: readonly { x: number; z: number; kind: 'shelter' | 'den' }[];
  waterfall: HeadwaterWaterfall;
  waterfront: LivingWaterfront;
  seasonSystem: SeasonSystem;
  seasonState: SeasonState;
  forestFloor: ForestFloor;
  traces: AnimalTraces;
  canopy: CanopyAir;
  water: WaterSystem;
  sky: SkySystem;
  weatherSystem: WeatherSystem;
  floraSimulation: FloraSimulation;
  floraRenderer: FloraRenderer;
  faunaSimulation: FaunaSimulation;
  faunaRenderer: FaunaRenderer;
  nestRenderer: NestRenderer;
  disasterManager: DisasterManager;
  layers: WorldLayer[];
  volcanoSummitX: number;
  volcanoSummitZ: number;
  lakeX: number;
  lakeZ: number;
  lakeRadius: number;
  worldHalfSize: number;
}

interface AudibleAnimalCallScratch {
  archetype: FaunaArchetype;
  distanceNorm: number;
  x: number;
  z: number;
}

function createWorld(
  era: EraConfig,
  seed: string,
  quality: QualityPresetConfig,
  simTime: number,
  weatherMode: WeatherMode,
): WorldBundle {
  const terrain = new TerrainSystem(seed, quality, era);
  const seasonSystem = new SeasonSystem(era, seed);
  const seasonState: SeasonState = seasonSystem.update(simTime);
  terrain.setWaterLevelOffset(seasonState.waterLevelOffset);

  const horizonSkirt = new HorizonSkirt(terrain, era, seed);
  const landmarks = new WorldLandmarks(terrain, era, seed, quality);
  const habitats = new WorldHabitats(
    terrain,
    era,
    seed,
    quality,
    landmarks.getExclusionZones(),
  );
  const habitatAnchors = habitats.getAnchors();
  const minimapShelters: { x: number; z: number; kind: 'shelter' | 'den' }[] = [];
  for (let i = 0; i < habitatAnchors.shelters.length; i += 1) {
    const site = habitatAnchors.shelters[i];
    minimapShelters.push({ x: site.x, z: site.z, kind: 'shelter' });
  }
  for (let i = 0; i < habitatAnchors.dens.length; i += 1) {
    const site = habitatAnchors.dens[i];
    minimapShelters.push({ x: site.x, z: site.z, kind: 'den' });
  }
  const exclusionZones = [
    ...landmarks.getExclusionZones(),
    ...habitats.getExclusionZones(),
  ];
  const waterfall = new HeadwaterWaterfall(terrain, era, seed, quality);
  const waterfront = new LivingWaterfront(
    terrain,
    era,
    seed,
    quality,
    exclusionZones,
  );
  const forestFloor = new ForestFloor(
    terrain,
    era,
    quality.level,
    exclusionZones,
  );
  const traces = new AnimalTraces();
  const canopy = new CanopyAir(seed, era.atmosphere.humidity);
  const water = new WaterSystem(terrain, era, quality);
  const volcanoSummit = terrain.getVolcanoSummit();
  const sky = new SkySystem(
    era,
    seed,
    volcanoSummit,
    quality,
    terrain.waterLevel,
  );
  const weatherSystem = new WeatherSystem(era, seed, quality);
  if (weatherMode !== 'auto') {
    weatherSystem.setMode(weatherMode);
  }
  const floraSimulation = new FloraSimulation(
    terrain,
    era,
    seed,
    quality,
    exclusionZones,
  );
  const floraRenderer = new FloraRenderer(floraSimulation, era, quality);
  const faunaSimulation = new FaunaSimulation(
    terrain,
    floraSimulation,
    era,
    seed,
    quality,
    habitatAnchors,
  );
  const faunaRenderer = new FaunaRenderer(faunaSimulation, era, quality);
  const nestRenderer = new NestRenderer(quality);
  nestRenderer.update(faunaSimulation.getNests(), 0);
  const disasterManager = new DisasterManager(terrain, era, seed, quality);
  const lake = terrain.getLakeInfo();

  // Ordered by dependency: disposeWorld runs in reverse so renderers dispose before
  // their simulations and terrain disposes last after everything reading it.
  const layers: WorldLayer[] = [
    {
      object: terrain.group,
      applyQuality: (q) => terrain.applyQuality(q),
      dispose: () => terrain.dispose(),
    },
    {
      object: horizonSkirt.mesh,
      dispose: () => horizonSkirt.dispose(),
    },
    {
      object: landmarks.group,
      applyQuality: (q) => landmarks.applyQuality(q),
      dispose: () => landmarks.dispose(),
    },
    {
      object: habitats.group,
      applyQuality: (q) => habitats.applyQuality(q),
      dispose: () => habitats.dispose(),
    },
    {
      object: water.mesh,
      applyQuality: (q) => water.applyQuality(q),
      dispose: () => water.dispose(),
    },
    {
      object: waterfall.group,
      applyQuality: (q) => waterfall.applyQuality(q),
      dispose: () => waterfall.dispose(),
    },
    {
      object: waterfront.group,
      applyQuality: (q) => waterfront.applyQuality(q),
      dispose: () => waterfront.dispose(),
    },
    {
      object: sky.group,
      applyQuality: (q) => sky.applyQuality(q),
      dispose: () => sky.dispose(),
    },
    {
      object: weatherSystem.group,
      applyQuality: (q) => weatherSystem.applyQuality(q),
      dispose: () => weatherSystem.dispose(),
    },
    {
      object: forestFloor.group,
      applyQuality: (q) => forestFloor.applyQuality(q.level),
      dispose: () => forestFloor.dispose(),
    },
    {
      object: canopy.group,
      dispose: () => canopy.dispose(),
    },
    {
      object: traces.group,
      dispose: () => traces.dispose(),
    },
    {
      object: floraRenderer.group,
      applyQuality: (q) => floraRenderer.applyQuality(q),
      dispose: () => floraRenderer.dispose(),
    },
    {
      object: faunaRenderer.group,
      applyQuality: (q) => faunaRenderer.applyQuality(q),
      dispose: () => faunaRenderer.dispose(),
    },
    {
      object: nestRenderer.group,
      applyQuality: (q) => nestRenderer.applyQuality(q),
      dispose: () => nestRenderer.dispose(),
    },
    {
      object: disasterManager.group,
      applyQuality: (q) => disasterManager.applyQuality(q),
      dispose: () => disasterManager.dispose(),
    },
  ];

  return {
    terrain,
    horizonSkirt,
    landmarks,
    habitats,
    minimapShelters,
    waterfall,
    waterfront,
    seasonSystem,
    seasonState,
    forestFloor,
    traces,
    canopy,
    water,
    sky,
    weatherSystem,
    floraSimulation,
    floraRenderer,
    faunaSimulation,
    faunaRenderer,
    nestRenderer,
    disasterManager,
    layers,
    volcanoSummitX: volcanoSummit.x,
    volcanoSummitZ: volcanoSummit.z,
    lakeX: lake.center.x,
    lakeZ: lake.center.y,
    lakeRadius: lake.radius,
    worldHalfSize: terrain.bounds.halfSize,
  };
}

function disposeWorld(scene: THREE.Scene, world: WorldBundle): void {
  for (let i = 0; i < world.layers.length; i += 1) {
    scene.remove(world.layers[i].object);
  }
  for (let i = world.layers.length - 1; i >= 0; i -= 1) {
    const layer = world.layers[i];
    layer.dispose();
    if (layer.object === world.faunaRenderer.group) {
      world.faunaSimulation.dispose();
    } else if (layer.object === world.floraRenderer.group) {
      world.floraSimulation.dispose();
    }
  }
}

function computeHorizontalPan(
  sourceX: number,
  sourceZ: number,
  camX: number,
  camZ: number,
  rightX: number,
  rightZ: number,
): number {
  const dx = sourceX - camX;
  const dz = sourceZ - camZ;
  const len = Math.hypot(dx, dz);
  if (len < 1e-4) {
    return 0;
  }
  const dot = (dx * rightX + dz * rightZ) / len;
  return dot < -1 ? -1 : dot > 1 ? 1 : dot;
}

function classifyMinimapSpecies(speciesId: string): MinimapDotKind {
  const species = getFaunaSpecies(speciesId);
  if (!species) {
    return 'herbivore';
  }
  if (species.locomotion === 'aquatic' || species.locomotion === 'semiaquatic') {
    return 'aquatic';
  }
  if (species.locomotion === 'flying') {
    return 'flyer';
  }
  if (species.diet === 'carnivore' || species.diet === 'piscivore') {
    return 'carnivore';
  }
  return 'herbivore';
}

function computePlantWorldHeight(
  heightScale: number,
  growthProgress: number,
  stage: string,
  decayProgress: number,
): number {
  let baseFactor: number;
  if (growthProgress < 0.15) {
    baseFactor = 0.08 + (growthProgress / 0.15) * 0.06;
  } else if (growthProgress < 0.45) {
    baseFactor = 0.14 + ((growthProgress - 0.15) / 0.3) * 0.48;
  } else if (growthProgress < 0.88) {
    baseFactor = 0.62 + ((growthProgress - 0.45) / 0.43) * 0.38;
  } else {
    baseFactor = 1.0 + ((growthProgress - 0.88) / 0.12) * 0.05;
  }
  if (stage === 'dead') {
    return heightScale * baseFactor * Math.max(0.55, 1 - decayProgress * 0.35);
  }
  return heightScale * baseFactor;
}

function buildPlantInfoCardData(
  floraSimulation: FloraSimulation,
  plantId: number,
): PlantInfoCardData | null {
  const plant = floraSimulation.getPlantById(plantId);
  if (!plant || !plant.active) {
    return null;
  }
  const species = getFloraSpecies(plant.speciesId);
  if (!species) {
    return null;
  }
  return {
    kind: 'plant',
    plantId: plant.id,
    speciesId: species.id,
    nameKey: species.nameKey,
    descriptionKey: species.descriptionKey,
    scientificName: species.scientificName,
    canopyLayer: species.canopyLayer,
    dispersalMode: species.dispersalMode,
    stage: plant.stage,
    heightMeters: computePlantWorldHeight(
      plant.heightScale,
      plant.growthProgress,
      plant.stage,
      plant.decayProgress,
    ),
    health: plant.health,
    ageSeconds: plant.ageSeconds,
  };
}

function buildAnimalInfoCardData(
  faunaSimulation: FaunaSimulation,
  i18n: I18n,
  animalId: number,
  expectedGeneration?: number,
): AnimalInfoCardData | null {
  const animal = faunaSimulation.getAnimalById(animalId, expectedGeneration);
  if (!animal || !animal.active) {
    return null;
  }
  const species = getFaunaSpecies(animal.speciesId);
  if (!species) {
    return null;
  }
  const nest = faunaSimulation.getNestForAnimal(animal.mind.serial);
  let familyStatus: string | undefined;
  if (nest) {
    familyStatus = i18n.t('habitat.nestStatus', {
      progress: Math.round(nest.progress * 100),
      eggs: nest.eggCount,
    });
  } else if (
    animal.ageStage === 'juvenile' &&
    animal.mind.guardianSerial !== undefined
  ) {
    familyStatus = i18n.t('habitat.guardianStatus');
  }
  return {
    kind: 'animal',
    animalId: animal.id,
    speciesId: species.id,
    nameKey: species.nameKey,
    descriptionKey: species.descriptionKey,
    scientificName: species.scientificName,
    isDinosaur: species.isDinosaur,
    diet: species.diet,
    locomotion: species.locomotion,
    ageStage: animal.ageStage,
    state: animal.state,
    activityKey: activityKey(animal),
    familyStatus,
    hunger: animal.hunger,
    thirst: animal.thirst,
    energy: animal.energy,
    health: animal.health,
    bodyLengthM: species.bodyLengthM * animal.scale,
    bodyHeightM: species.bodyHeightM * animal.scale,
  };
}

function computeWaterProximity(
  terrain: TerrainSystem,
  x: number,
  z: number,
): number {
  if (terrain.getWaterDepthAt(x, z) > 0.02) {
    return 1;
  }
  const lake = terrain.getLakeInfo();
  const distToLakeRim = Math.max(
    0,
    Math.hypot(x - lake.center.x, z - lake.center.y) - lake.radius,
  );
  let best = Math.max(0, 1 - distToLakeRim / 55);

  for (let rIdx = 0; rIdx < WATER_PROBE_RADII.length; rIdx += 1) {
    const radius = WATER_PROBE_RADII[rIdx];
    const probeProximity = Math.max(0, 1 - radius / 48);
    if (probeProximity <= best) {
      break;
    }
    for (let aIdx = 0; aIdx < WATER_PROBE_ANGLES; aIdx += 1) {
      const angle = (aIdx / WATER_PROBE_ANGLES) * Math.PI * 2;
      const sx = x + Math.cos(angle) * radius;
      const sz = z + Math.sin(angle) * radius;
      if (terrain.getWaterDepthAt(sx, sz) > 0.02) {
        best = probeProximity;
        return best;
      }
    }
  }
  return best;
}

function findNearestAudibleAnimalCall(
  faunaSimulation: FaunaSimulation,
  camX: number,
  camZ: number,
  outCall: AudibleAnimalCallScratch,
): AudibleAnimalCallScratch | null {
  const pool = faunaSimulation.getPool();
  const len = pool.length;
  let bestDistSq = AUDIBLE_ANIMAL_RANGE_SQ;
  let bestSpeciesId: string | null = null;
  let bestX = 0;
  let bestZ = 0;

  for (let i = 0; i < len; i += 1) {
    const rec = pool[i];
    if (!rec.active || rec.state === 'die' || rec.state === 'sleep') {
      continue;
    }
    const dx = rec.x - camX;
    const dz = rec.z - camZ;
    const distSq = dx * dx + dz * dz;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestSpeciesId = rec.speciesId;
      bestX = rec.x;
      bestZ = rec.z;
    }
  }

  if (bestSpeciesId === null) {
    return null;
  }
  const species = getFaunaSpecies(bestSpeciesId);
  if (!species) {
    return null;
  }
  outCall.archetype = species.archetype;
  outCall.distanceNorm = Math.min(
    1,
    Math.sqrt(bestDistSq) / AUDIBLE_ANIMAL_RANGE_M,
  );
  outCall.x = bestX;
  outCall.z = bestZ;
  return outCall;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

function createRandomSeed(currentSeed: string, eraId: EraId): string {
  const num = Math.floor(100 + Math.random() * 900);
  const tag = Math.random().toString(36).slice(2, 6);
  const candidate = `${eraId}-${tag}-${num}`;
  return candidate === currentSeed ? `${eraId}-${tag}-${num + 1}` : candidate;
}

function sanitizeFilenameSeed(seed: string): string {
  const cleaned = seed
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned.length > 0 ? cleaned : 'valley';
}

function syncFloraEnvironment(
  env: FloraEnvironmentState,
  season: SeasonState,
  weather: WeatherState,
  atmosphere: SkyAtmosphereOutput,
  waterLevel: number,
): void {
  env.seasonMoistureMultiplier = season.moistureMultiplier;
  env.seasonGrowthMultiplier = season.growthMultiplier;
  env.seasonFoliageDryness = season.foliageDryness;
  env.rainIntensity = weather.rainIntensity;
  env.sunlightLevel = atmosphere.sunlightLevel;
  env.windDirectionX = weather.windDirectionX;
  env.windDirectionZ = weather.windDirectionZ;
  env.windStrength = weather.windStrength;
  env.waterLevel = waterLevel;
}

function syncFaunaEnvironment(
  env: FaunaEnvironmentInput,
  season: SeasonState,
  weather: WeatherState,
  atmosphere: SkyAtmosphereOutput,
  waterLevel: number,
  cameraPosition: THREE.Vector3,
): void {
  env.dayPhase = atmosphere.dayPhase;
  env.sunlightLevel = atmosphere.sunlightLevel;
  env.fogMultiplier = weather.fogMultiplier;
  env.rainIntensity = weather.rainIntensity;
  env.thirstRateMultiplier = season.thirstRateMultiplier;
  env.shadeSeekingBias = season.shadeSeekingBias;
  env.waterLevel = waterLevel;
  env.cameraX = cameraPosition.x;
  env.cameraZ = cameraPosition.z;
}

async function bootstrap(): Promise<void> {
  const appRoot = document.getElementById('app');
  if (!appRoot) {
    throw new Error('Root #app element not found.');
  }

  const canvasHost = document.createElement('div');
  canvasHost.className = 'viewport-canvas-host';
  appRoot.appendChild(canvasHost);

  const initialShareState = parseShareState(location.search, {
    era: 'jurassic',
    seed: DEFAULT_SEED,
    weather: 'auto',
    time: SimulationClock.FOREST_START,
  });

  let currentEra: EraConfig = getEraConfig(initialShareState.era);
  const i18n = new I18n();
  const loadingOverlay = new LoadingOverlayController(appRoot, i18n);
  // Yield one paint so the loading screen is visible before heavy world generation.
  await new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
  loadingOverlay.setProgress(i18n.t('loading.world'), 0.45);

  const soundscape = new SoundscapeManager();
  const qualityManager = new QualityManager();
  const adaptiveQuality = new AdaptiveQuality();
  const clock = new SimulationClock(1 / 30, initialShareState.time);
  let rendererManager: RendererManager;
  try {
    rendererManager = new RendererManager(canvasHost, qualityManager.getConfig());
  } catch (error) {
    loadingOverlay.dispose();
    if (!(error instanceof Error) || !error.message.includes('creating WebGL context')) throw error;
    showStudy(appRoot, true);
    return;
  }

  const localPreview = Boolean(document.getElementById('embedded-models'));
  if (localPreview && !document.querySelector('.study')) {
    const back = document.createElement('button');
    back.id = 'to-models';
    back.textContent = 'ดูโมเดล 3D';
    back.onclick = () => {
      location.hash = 'models';
      location.reload();
    };
    document.body.appendChild(back);
  }

  const scene = new THREE.Scene();
  const fogColor = new THREE.Color(currentEra.atmosphere.fogColor);
  const sceneFog = new THREE.FogExp2(
    fogColor.getHex(),
    currentEra.atmosphere.fogDensity,
  );
  scene.background = fogColor;
  scene.fog = sceneFog;

  let currentSeed = initialShareState.seed;
  let world = createWorld(
    currentEra,
    currentSeed,
    qualityManager.getConfig(),
    clock.getSimTime(),
    initialShareState.weather,
  );
  let {
    terrain,
    landmarks,
    waterfall,
    waterfront,
    seasonSystem,
    seasonState,
    forestFloor,
    traces,
    canopy,
    water,
    sky,
    weatherSystem,
    floraSimulation,
    floraRenderer,
    faunaSimulation,
    faunaRenderer,
    disasterManager,
  } = world;

  let selectedAnimalId: number | null = null;
  let selectedAnimalGen: number | null = null;
  let infoCardAnimalGen: number | null = null;
  let selectedPlantId: number | null = null;
  let lastSelectedSpeciesId: string | undefined;
  let lastSelectedX = 0;
  let lastSelectedZ = 0;
  let isExitingFollow = false;
  let isSwitchingEra = false;
  let pendingEraId: EraId | null = null;
  let isUnloading = false;

  let lastAudioSpatialMs = -Infinity;
  let lastAudioCamX = Number.NaN;
  let lastAudioCamZ = Number.NaN;
  let lastAudioLightningTime: number | null = null;
  let cachedLightningPan = 0;
  let cachedWaterProximity = 0;
  let cachedNearbyAnimalCall: AudibleAnimalCallScratch | null = null;
  let lastEcoSampleSimTime = -Infinity;
  let underwaterFogBlend = 0;
  let lastUnderwaterDepthFrac = 0;
  let lastSeenFaunaEventId = 0;
  const lastEventPushByKind: Record<string, number> = {};
  const underwaterFogColorScratch = new THREE.Color().copy(UNDERWATER_FOG_SHALLOW_COLOR);

  const cameraRightScratch = new THREE.Vector3();
  const cameraEulerScratch = new THREE.Euler(0, 0, 0, 'YXZ');
  const nearestCallScratch: AudibleAnimalCallScratch = {
    archetype: 'brachiosaurus',
    distanceNorm: 1,
    x: 0,
    z: 0,
  };
  const audioInputScratch: AudioEnvironmentInput = {
    realDeltaSeconds: 0,
    paused: false,
    windStrength: 0,
    rainIntensity: 0,
    lightningTime: null,
    waterProximity: 0,
    sunlightLevel: 1,
    humidity: currentEra.atmosphere.humidity,
    volcanoIntensity: 0,
    wildfireIntensity: 0,
    meteorPhase: 'idle',
    nearbyAnimalCall: null,
    animalCallPan: 0,
    volcanoPan: 0,
    wildfirePan: 0,
    lightningPan: 0,
    cameraUnderwater: false,
  };
  const minimapLakeScratch = {
    x: world.lakeX,
    z: world.lakeZ,
    radius: world.lakeRadius,
  };
  const minimapVolcanoScratch = {
    x: world.volcanoSummitX,
    z: world.volcanoSummitZ,
  };
  const minimapCameraScratch = { x: 0, z: 0, yaw: 0 };
  const minimapFrameScratch: MinimapFrame = {
    halfSize: world.worldHalfSize,
    lake: minimapLakeScratch,
    riverPath: terrain.getRiverPath(),
    volcano: minimapVolcanoScratch,
    hazards: disasterManager.getActiveHazards(),
    nests: world.faunaSimulation.getNests(),
    shelters: world.minimapShelters,
    fauna: faunaSimulation.getPool(),
    classify: classifyMinimapSpecies,
    camera: minimapCameraScratch,
  };

  let weatherState: WeatherState = weatherSystem.getState();

  const floraAtmosphereScratch = {
    sunDirection: sky.sunDirection,
    sunColor: new THREE.Color(),
    sunIntensity: 1.0,
  };

  const floraEnv: FloraEnvironmentState = {
    seasonMoistureMultiplier: seasonState.moistureMultiplier,
    seasonGrowthMultiplier: seasonState.growthMultiplier,
    seasonFoliageDryness: seasonState.foliageDryness,
    rainIntensity: weatherState.rainIntensity,
    sunlightLevel: 1.0,
    windDirectionX: weatherState.windDirectionX,
    windDirectionZ: weatherState.windDirectionZ,
    windStrength: weatherState.windStrength,
    waterLevel: terrain.getEffectiveWaterLevel(),
  };

  const faunaEnv: FaunaEnvironmentInput = {
    dayPhase: 'day',
    sunlightLevel: 1.0,
    fogMultiplier: weatherState.fogMultiplier,
    rainIntensity: weatherState.rainIntensity,
    thirstRateMultiplier: seasonState.thirstRateMultiplier,
    shadeSeekingBias: seasonState.shadeSeekingBias,
    waterLevel: terrain.getEffectiveWaterLevel(),
    cameraX: 0,
    cameraZ: 0,
  };

  for (let i = 0; i < world.layers.length; i += 1) {
    scene.add(world.layers[i].object);
  }

  const input = new ExplorationInput(rendererManager.domElement);
  const cameraManager = new CameraManager(terrain, input, 'drone');
  cameraManager.setShakeEnabled(disasterManager.isCameraShakeEnabled());
  cameraManager.setObstacleQuery((x, z, r) =>
    floraSimulation.isBlockedByTree(x, z, r),
  );
  const initialSize = rendererManager.getSize();
  cameraManager.resize(initialSize.width, initialSize.height);

  const skyEnvironment = new SkyEnvironment(
    rendererManager.renderer,
    scene,
    qualityManager.getLevel(),
  );

  let lastAtmosphere: SkyAtmosphereOutput = sky.update(
    clock.getSimTime(),
    clock.getDayProgress(),
    weatherState,
    seasonState,
    cameraManager.camera.position,
    disasterManager.getAtmosphereEffects(),
  );
  skyEnvironment.update(
    lastAtmosphere,
    sky.sunDirection,
    terrain.getSoilPalette().valleyDry,
    performance.now(),
    rendererManager.isContextLost(),
  );
  landmarks.update(
    clock.getSimTime(),
    weatherState,
    lastAtmosphere,
    sky.sunDirection,
    0,
  );
  waterfall.update(
    clock.getSimTime(),
    weatherState,
    lastAtmosphere,
    sky.sunDirection,
    seasonState.waterLevelOffset,
  );
  waterfront.update(
    clock.getSimTime(),
    weatherState,
    lastAtmosphere,
    cameraManager.camera.position,
    sky.sunDirection,
  );
  fogColor.copy(lastAtmosphere.fogColor);
  sceneFog.color.copy(lastAtmosphere.fogColor);
  sceneFog.density = lastAtmosphere.fogDensity;
  syncFloraEnvironment(
    floraEnv,
    seasonState,
    weatherState,
    lastAtmosphere,
    terrain.getEffectiveWaterLevel(),
  );
  syncFaunaEnvironment(
    faunaEnv,
    seasonState,
    weatherState,
    lastAtmosphere,
    terrain.getEffectiveWaterLevel(),
    cameraManager.camera.position,
  );

  const selectAnimal = (id: number | null): void => {
    selectedAnimalId = id;
    if (id === null) {
      selectedAnimalGen = null;
      return;
    }
    const pose = faunaSimulation.getFollowTargetPose(id);
    if (pose) {
      selectedAnimalGen = pose.generation;
      lastSelectedSpeciesId = pose.speciesId;
      lastSelectedX = pose.x;
      lastSelectedZ = pose.z;
    } else {
      selectedAnimalId = null;
      selectedAnimalGen = null;
    }
  };

  const resolveFollowTarget = (): FollowTargetPose | null => {
    if (selectedAnimalId !== null) {
      const currentPose = faunaRenderer.followPose(
        faunaSimulation.getFollowTargetPose(
          selectedAnimalId,
          selectedAnimalGen ?? undefined,
        ),
      );
      if (currentPose) {
        selectedAnimalGen = currentPose.generation;
        lastSelectedSpeciesId = currentPose.speciesId;
        lastSelectedX = currentPose.x;
        lastSelectedZ = currentPose.z;
        return currentPose;
      }

      // Target vanished or slot was recycled; prefer nearest living animal of the same species.
      const prevId = selectedAnimalId;
      const fallbackSameSpecies = faunaSimulation.getNearestLivingAnimalId(
        lastSelectedX,
        lastSelectedZ,
        lastSelectedSpeciesId,
        prevId,
      );
      const fallbackId =
        fallbackSameSpecies ??
        faunaSimulation.getNearestLivingAnimalId(
          lastSelectedX,
          lastSelectedZ,
          undefined,
          prevId,
        );

      if (fallbackId !== null) {
        selectAnimal(fallbackId);
        return faunaRenderer.followPose(
          faunaSimulation.getFollowTargetPose(
            fallbackId,
            selectedAnimalGen ?? undefined,
          ),
        );
      }

      selectedAnimalId = null;
      selectedAnimalGen = null;
      lastSelectedSpeciesId = undefined;
      if (!isExitingFollow && cameraManager.getMode() === 'follow') {
        isExitingFollow = true;
        cameraManager.setMode('drone');
        isExitingFollow = false;
      }
      return null;
    }

    return null;
  };

  const cycleFollowTarget = (direction: 1 | -1): void => {
    const orderedIds = faunaSimulation.getOrderedActiveIds();
    if (orderedIds.length === 0) {
      selectedAnimalId = null;
      selectedAnimalGen = null;
      lastSelectedSpeciesId = undefined;
      cameraManager.setMode('drone');
      pushHudTelemetry();
      return;
    }
    const currentIndex =
      selectedAnimalId !== null ? orderedIds.indexOf(selectedAnimalId) : -1;
    const nextIndex =
      currentIndex === -1
        ? direction === 1
          ? 0
          : orderedIds.length - 1
        : (currentIndex + direction + orderedIds.length) % orderedIds.length;
    selectAnimal(orderedIds[nextIndex]);
    pushHudTelemetry();
  };

  cameraManager.setFollowTargetProvider(resolveFollowTarget);

  const touchControls = new TouchControls(appRoot, {
    i18n,
    input,
    initialMode: cameraManager.getMode(),
  });

  let infoCard: InfoCardController | null = null;

  const syncOpenInfoCard = (): void => {
    if (!infoCard) {
      return;
    }
    if (selectedPlantId !== null) {
      const nextPlantData = buildPlantInfoCardData(
        floraSimulation,
        selectedPlantId,
      );
      if (nextPlantData) {
        infoCard.setData(nextPlantData);
      } else {
        selectedPlantId = null;
        infoCard.setData(null);
      }
      return;
    }

    const currentCard: InfoCardData | null = infoCard.getData();
    if (currentCard?.kind === 'animal') {
      let trackedId = currentCard.animalId;
      let trackedGen: number | undefined = infoCardAnimalGen ?? undefined;
      let following = false;
      if (cameraManager.getMode() === 'follow' && selectedAnimalId !== null) {
        trackedId = selectedAnimalId;
        trackedGen = selectedAnimalGen ?? undefined;
        following = true;
      }
      const nextAnimalData = buildAnimalInfoCardData(
        faunaSimulation,
        i18n,
        trackedId,
        trackedGen,
      );
      if (!nextAnimalData) {
        infoCardAnimalGen = null;
      } else if (following) {
        infoCardAnimalGen = selectedAnimalGen;
      }
      infoCard.setData(nextAnimalData);
    }
  };

  let gameLoop: GameLoop | null = null;

  const buildTelemetry = () => ({
    fps: gameLoop ? gameLoop.getFps() : 0,
    renderStats: rendererManager.getRenderStats(),
    floraStats: {
      ...floraSimulation.getStats(),
      visibleInstances: floraRenderer.getVisibleInstanceCount(),
    },
    faunaStats: faunaSimulation.getStats(),
    faunaVisibleCount: faunaRenderer.getVisibleCount(),
    followTarget:
      cameraManager.getMode() === 'follow' && selectedAnimalId !== null
        ? faunaSimulation.getFollowTargetPose(
            selectedAnimalId,
            selectedAnimalGen ?? undefined,
          )
        : null,
    disasterStats: disasterManager.getStats(),
    meteorAllowed: disasterManager.canTriggerMeteor(),
    simTimeSeconds: clock.getSimTime(),
    dayProgress: clock.getDayProgress(),
    dayPhase: lastAtmosphere.dayPhase,
    season: seasonState,
    weather: weatherState,
    waterLevel: terrain.getEffectiveWaterLevel(),
    sunlightLevel: lastAtmosphere.sunlightLevel,
    paused: clock.isPaused(),
    timeScale: clock.getTimeScale(),
    qualityLevel: qualityManager.getLevel(),
    cameraMode: cameraManager.getMode(),
    autoOrbiting: cameraManager.isAutoOrbiting(),
    cameraPosition: {
      x: cameraManager.camera.position.x,
      y: cameraManager.camera.position.y,
      z: cameraManager.camera.position.z,
    },
    isTouchDevice: touchControls.isVisible(),
    seed: currentSeed,
    audioMuted: soundscape.isMuted(),
  });

  const rebuildWorld = (nextEra: EraConfig, nextSeed: string): void => {
    const activeQuality: QualityPresetConfig = qualityManager.getConfig();
    const activeWeatherMode = weatherSystem.getMode();
    const preservedRandomEvents = disasterManager.isRandomEventsEnabled();
    const preservedCameraShake = disasterManager.isCameraShakeEnabled();

    selectedAnimalId = null;
    selectedAnimalGen = null;
    infoCardAnimalGen = null;
    selectedPlantId = null;
    infoCard?.setData(null);
    lastSelectedSpeciesId = undefined;
    lastAudioSpatialMs = -Infinity;
    lastAudioCamX = Number.NaN;
    lastAudioCamZ = Number.NaN;
    lastAudioLightningTime = null;
    cachedLightningPan = 0;
    cachedWaterProximity = 0;
    cachedNearbyAnimalCall = null;
    lastEcoSampleSimTime = -Infinity;
    underwaterFogBlend = 0;
    lastUnderwaterDepthFrac = 0;
    lastSeenFaunaEventId = 0;
    for (const key in lastEventPushByKind) {
      delete lastEventPushByKind[key];
    }
    hud.clearLiveEvents();
    if (cameraManager.getMode() === 'follow') {
      cameraManager.setMode('drone', true);
    }

    cameraManager.setObstacleQuery(null);
    cameraManager.setShakeIntensity(0);
    disposeWorld(scene, world);
    rendererManager.renderer.renderLists.dispose();

    currentEra = nextEra;
    currentSeed = nextSeed;
    const simTime = clock.getSimTime();

    world = createWorld(
      currentEra,
      currentSeed,
      activeQuality,
      simTime,
      activeWeatherMode,
    );
    ({
      terrain,
      landmarks,
      waterfall,
      waterfront,
      seasonSystem,
      seasonState,
      forestFloor,
      traces,
      canopy,
      water,
      sky,
      weatherSystem,
      floraSimulation,
      floraRenderer,
      faunaSimulation,
      faunaRenderer,
      disasterManager,
    } = world);
    minimapLakeScratch.x = world.lakeX;
    minimapLakeScratch.z = world.lakeZ;
    minimapLakeScratch.radius = world.lakeRadius;
    minimapVolcanoScratch.x = world.volcanoSummitX;
    minimapVolcanoScratch.z = world.volcanoSummitZ;
    minimapFrameScratch.halfSize = world.worldHalfSize;
    minimapFrameScratch.riverPath = terrain.getRiverPath();
    minimapFrameScratch.nests = world.faunaSimulation.getNests();
    minimapFrameScratch.shelters = world.minimapShelters;

    disasterManager.setRandomEventsEnabled(preservedRandomEvents);
    disasterManager.setCameraShakeEnabled(preservedCameraShake);
    cameraManager.setShakeEnabled(preservedCameraShake);

    for (let i = 0; i < world.layers.length; i += 1) {
      scene.add(world.layers[i].object);
    }

    weatherState = weatherSystem.getState();

    cameraManager.setObstacleQuery((x, z, r) =>
      floraSimulation.isBlockedByTree(x, z, r),
    );
    cameraManager.setTerrain(terrain);
    if (cameraManager.isAutoOrbiting()) {
      cameraManager.startAutoOrbit(
        world.lakeX,
        world.lakeZ,
        Math.max(58, world.lakeRadius + 38),
        30,
      );
    }

    disasterManager.updateVisuals(
      simTime,
      cameraManager.camera.position,
      weatherState,
    );
    const disasterEffects = disasterManager.getAtmosphereEffects();
    lastAtmosphere = sky.update(
      simTime,
      clock.getDayProgress(),
      weatherState,
      seasonState,
      cameraManager.camera.position,
      disasterEffects,
    );
    rendererManager.setExposure(0.94 + lastAtmosphere.sunlightLevel * 0.1);
    cameraManager.setShakeIntensity(disasterEffects.cameraShake);
    hud.setFlashIntensity(disasterEffects.flashIntensity);
    fogColor.copy(lastAtmosphere.fogColor);
    sceneFog.color.copy(lastAtmosphere.fogColor);
    sceneFog.density = lastAtmosphere.fogDensity;
    syncFloraEnvironment(
      floraEnv,
      seasonState,
      weatherState,
      lastAtmosphere,
      terrain.getEffectiveWaterLevel(),
    );
    syncFaunaEnvironment(
      faunaEnv,
      seasonState,
      weatherState,
      lastAtmosphere,
      terrain.getEffectiveWaterLevel(),
      cameraManager.camera.position,
    );
    weatherSystem.updateVisuals(
      simTime,
      cameraManager.camera.position,
      lastAtmosphere.fogColor,
    );
    water.update(
      simTime,
      lastAtmosphere,
      weatherState,
      seasonState.waterLevelOffset,
    );
    skyEnvironment.forceRefresh();
    skyEnvironment.update(
      lastAtmosphere,
      sky.sunDirection,
      terrain.getSoilPalette().valleyDry,
      performance.now(),
      rendererManager.isContextLost(),
    );
    landmarks.update(
      simTime,
      weatherState,
      lastAtmosphere,
      sky.sunDirection,
      disasterManager.getStats().volcanoIntensity,
    );
    waterfall.update(
      simTime,
      weatherState,
      lastAtmosphere,
      sky.sunDirection,
      seasonState.waterLevelOffset,
    );
    waterfront.update(
      simTime,
      weatherState,
      lastAtmosphere,
      cameraManager.camera.position,
      sky.sunDirection,
    );
    floraAtmosphereScratch.sunDirection = sky.sunDirection;
    floraAtmosphereScratch.sunColor.copy(lastAtmosphere.sunColor);
    floraAtmosphereScratch.sunIntensity = lastAtmosphere.sunIntensity;
    const camera = cameraManager.camera;
    const plants = floraSimulation.getPool();
    terrain.forestLight.update(
      simTime,
      camera.position,
      weatherState.rainIntensity,
      lastAtmosphere.sunlightLevel,
      plants,
      faunaSimulation.getPool(),
    );
    floraRenderer.rainFilm = terrain.forestLight.film.value;
    floraRenderer.update(
      simTime,
      camera,
      floraEnv,
      selectedPlantId,
      floraAtmosphereScratch,
    );
    traces.update(simTime, terrain, faunaSimulation, camera.position);
    forestFloor.update(
      simTime,
      camera,
      plants,
      floraEnv,
      lastAtmosphere,
      sky.sunDirection,
    );
    canopy.update(
      simTime,
      camera.position,
      activeQuality.level,
      plants,
      sky.sunDirection,
      lastAtmosphere,
      weatherState,
      camera.position.y - terrain.sampleSurface(camera.position.x, camera.position.z).h,
    );
    faunaRenderer.update(simTime, 0, camera, null, terrain.getEffectiveWaterLevel());
    world.nestRenderer.update(world.faunaSimulation.getNests(), simTime);
    hud.resetEcosystemGraph();
    adaptiveQuality.reset();
  };

  const regenerateWorld = (nextSeed: string): void => {
    const trimmed = nextSeed.trim();
    if (!trimmed || isSwitchingEra || isUnloading) {
      return;
    }
    rebuildWorld(currentEra, trimmed);
    hud.setSeed(currentSeed);
    pushHudTelemetry();
  };

  const switchEra = async (nextEraId: EraId): Promise<void> => {
    if (isUnloading) {
      return;
    }
    if (isSwitchingEra) {
      pendingEraId = nextEraId;
      return;
    }
    if (nextEraId === currentEra.id) {
      return;
    }

    isSwitchingEra = true;
    const nextEra = getEraConfig(nextEraId);

    try {
      hud.showEraTransition(nextEra);
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 260);
      });
      if (isUnloading) {
        return;
      }

      rebuildWorld(nextEra, currentSeed);
      hud.setEra(currentEra);
      rendererManager.render(scene, cameraManager.camera);
      pushHudTelemetry();
    } finally {
      if (!isUnloading) {
        hud.hideEraTransition();
      }
      isSwitchingEra = false;
      const queued = pendingEraId;
      pendingEraId = null;
      if (queued !== null && queued !== currentEra.id && !isUnloading) {
        void switchEra(queued);
      }
    }
  };

  const handleScreenshot = (): void => {
    const dataUrl = rendererManager.captureScreenshot(
      scene,
      cameraManager.camera,
    );
    if (!dataUrl) {
      return;
    }
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `dino-forest-${currentEra.id}-${sanitizeFilenameSeed(currentSeed)}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    hud.showToast(i18n.t('screenshot.saved'));
  };

  const handleShareView = (): void => {
    const shareUrl = buildShareUrl(location.href, {
      era: currentEra.id,
      seed: currentSeed,
      weather: weatherSystem.getMode(),
      time: clock.getDayProgress(),
    });
    const copyFallback = (): boolean => {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = shareUrl;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.left = '-9999px';
        textarea.style.top = '0';
        document.body.appendChild(textarea);
        textarea.select();
        const copied = document.execCommand('copy');
        document.body.removeChild(textarea);
        return copied;
      } catch {
        return false;
      }
    };
    const notify = (ok: boolean): void => {
      hud.showToast(i18n.t(ok ? 'share.copied' : 'share.failed'));
    };
    if (
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      void navigator.clipboard
        .writeText(shareUrl)
        .then(() => notify(true))
        .catch(() => notify(copyFallback()));
    } else {
      notify(copyFallback());
    }
  };

  const presetPosScratch = new THREE.Vector3();
  const presetLookScratch = new THREE.Vector3();

  const flyToCameraPreset = (preset: CameraPresetId): void => {
    const lake = terrain.getLakeInfo();
    const summit = terrain.getVolcanoSummit();
    const waterLevel = terrain.getEffectiveWaterLevel();

    if (preset === 'overview') {
      const spawn = terrain.getRecommendedSpawnPoint();
      const y = Math.max(spawn.y + 30, waterLevel + 32);
      presetPosScratch.set(spawn.x, y, spawn.z);
      presetLookScratch.set(
        lake.center.x * 0.65 + summit.x * 0.35,
        waterLevel + 8,
        lake.center.y * 0.65 + summit.z * 0.35,
      );
      cameraManager.flyToPose(presetPosScratch, presetLookScratch);
      pushHudTelemetry();
      return;
    }

    if (preset === 'lake') {
      const angle = Math.atan2(
        cameraManager.camera.position.z - lake.center.y,
        cameraManager.camera.position.x - lake.center.x,
      );
      const dist = lake.radius + 5.5;
      const lx = lake.center.x + Math.cos(angle) * dist;
      const lz = lake.center.y + Math.sin(angle) * dist;
      const ly = Math.max(terrain.getHeightAt(lx, lz) + 4.8, waterLevel + 5.5);
      presetPosScratch.set(lx, ly, lz);
      presetLookScratch.set(
        lake.center.x + Math.cos(angle) * (lake.radius * 0.45),
        waterLevel + 0.4,
        lake.center.y + Math.sin(angle) * (lake.radius * 0.45),
      );
      cameraManager.flyToPose(presetPosScratch, presetLookScratch);
      pushHudTelemetry();
      return;
    }

    if (preset === 'waterfall') {
      const pose = waterfall.getViewPose();
      presetPosScratch.copy(pose.position);
      presetLookScratch.copy(pose.lookAt);
      cameraManager.flyToPose(presetPosScratch, presetLookScratch);
      pushHudTelemetry();
      return;
    }

    if (preset === 'volcano') {
      const toCenterAngle = Math.atan2(-summit.z, -summit.x);
      const vx = summit.x + Math.cos(toCenterAngle) * 78;
      const vz = summit.z + Math.sin(toCenterAngle) * 78;
      const vy = Math.max(terrain.getHeightAt(vx, vz) + 26, summit.y + 18);
      presetPosScratch.set(vx, vy, vz);
      presetLookScratch.set(summit.x, summit.y - 2, summit.z);
      cameraManager.flyToPose(presetPosScratch, presetLookScratch);
      pushHudTelemetry();
      return;
    }

    const nearestId = faunaSimulation.getNearestLivingAnimalId(
      lake.center.x,
      lake.center.y,
    );
    if (nearestId !== null) {
      selectAnimal(nearestId);
      cameraManager.setMode('follow');
    }
    pushHudTelemetry();
  };

  let welcomeCard: WelcomeCardController | null = null;

  const hud = new HudController(appRoot, {
    i18n,
    era: currentEra,
    seed: currentSeed,
    initialTelemetry: buildTelemetry(),
    callbacks: {
      onSelectEra: (eraId) => {
        void switchEra(eraId);
      },
      onTogglePause: () => {
        clock.togglePause();
        pushHudTelemetry();
      },
      onSelectTimeScale: (scale) => {
        clock.setTimeScale(scale);
        pushHudTelemetry();
      },
      onSelectQuality: (level) => {
        // A manual choice always wins over automatic adjustment.
        adaptiveQuality.disable();
        qualityManager.setLevel(level);
      },
      onSelectCameraMode: (mode) => {
        if (mode === 'follow' && selectedAnimalId === null) {
          const nearestId = faunaSimulation.getNearestLivingAnimalId(
            cameraManager.camera.position.x,
            cameraManager.camera.position.z,
          );
          if (nearestId !== null) {
            selectAnimal(nearestId);
          }
        }
        cameraManager.setMode(mode);
        pushHudTelemetry();
      },
      onSelectCameraPreset: (preset) => {
        flyToCameraPreset(preset);
      },
      onToggleAutoOrbit: () => {
        if (cameraManager.isAutoOrbiting()) {
          cameraManager.stopAutoOrbit();
        } else {
          const lake = terrain.getLakeInfo();
          cameraManager.startAutoOrbit(
            lake.center.x,
            lake.center.y,
            Math.max(58, lake.radius + 38),
            30,
          );
        }
        pushHudTelemetry();
      },
      onOpenHelp: () => {
        welcomeCard?.setTouchDevice(touchControls.isVisible());
        welcomeCard?.show();
      },
      onSelectWeatherMode: (mode) => {
        weatherSystem.setMode(mode);
        weatherState = weatherSystem.getState();
        pushHudTelemetry();
      },
      onFollowPrev: () => {
        cycleFollowTarget(-1);
      },
      onFollowNext: () => {
        cycleFollowTarget(1);
      },
      onFollowExit: () => {
        cameraManager.setMode('drone');
        pushHudTelemetry();
      },
      onApplySeed: (seed) => {
        regenerateWorld(seed);
      },
      onRandomSeed: () => {
        regenerateWorld(createRandomSeed(currentSeed, currentEra.id));
      },
      onTakeScreenshot: handleScreenshot,
      onShareView: handleShareView,
      onJumpDayPhase: (phase: DayPhase) => {
        clock.jumpToDayPhase(phase);
        pushHudTelemetry();
      },
      onScrubDayProgress: (progress: number) => {
        clock.setDayProgress(progress);
        pushHudTelemetry();
      },
      onToggleMute: () => {
        soundscape.unlock();
        soundscape.toggleMute();
        pushHudTelemetry();
      },
      onTriggerVolcano: () => {
        disasterManager.triggerVolcano();
        pushHudTelemetry();
      },
      onTriggerWildfire: () => {
        disasterManager.triggerWildfire();
        pushHudTelemetry();
      },
      onTriggerMeteor: () => {
        disasterManager.triggerMeteor();
        pushHudTelemetry();
      },
      onToggleRandomDisasters: () => {
        disasterManager.setRandomEventsEnabled(
          !disasterManager.isRandomEventsEnabled(),
        );
        pushHudTelemetry();
      },
      onToggleCameraShake: () => {
        const nextEnabled = !disasterManager.isCameraShakeEnabled();
        disasterManager.setCameraShakeEnabled(nextEnabled);
        cameraManager.setShakeEnabled(nextEnabled);
        pushHudTelemetry();
      },
      onResetWorld: () => {
        if (isSwitchingEra || isUnloading) {
          return;
        }
        rebuildWorld(currentEra, currentSeed);
        hud.setFlashIntensity(0);
        pushHudTelemetry();
      },
      onSelectLiveEvent: (event: LiveEcosystemEvent) => {
        soundscape.unlock();
        cameraManager.stopAutoOrbit();
        const pose = faunaSimulation.getFollowTargetPose(
          event.animalId,
          event.generation,
        );
        if (pose) {
          selectedPlantId = null;
          selectAnimal(event.animalId);
          infoCardAnimalGen = selectedAnimalGen;
          cameraManager.setMode('follow');
          infoCard?.setData(
            buildAnimalInfoCardData(
              faunaSimulation,
              i18n,
              event.animalId,
              selectedAnimalGen ?? undefined,
            ),
          );
        } else {
          const wl = terrain.getEffectiveWaterLevel();
          const bedY = terrain.getHeightAt(event.x, event.z);
          const isSubmerged = event.y < wl - 0.15 && bedY < wl;
          const camX = event.x + 11;
          const camZ = event.z + 11;
          const camBedY = terrain.getHeightAt(camX, camZ);
          const camY = isSubmerged
            ? Math.max(camBedY + 1.4, Math.min(wl - 0.6, event.y + 1.5))
            : Math.max(camBedY + 4.5, wl + 2.5, event.y + 6.0);
          presetPosScratch.set(camX, camY, camZ);
          presetLookScratch.set(event.x, event.y + (isSubmerged ? 0.4 : 1.4), event.z);
          cameraManager.flyToPose(presetPosScratch, presetLookScratch);
        }
        pushHudTelemetry();
      },
      onUiHiddenChange: (hidden) => {
        touchControls.setUiHidden(hidden);
        infoCard?.setUiHidden(hidden);
      },
    },
  });

  infoCard = new InfoCardController(hud.getInfoCardMount(), {
    i18n,
    onClose: () => {
      selectedPlantId = null;
      infoCardAnimalGen = null;
      infoCard?.setData(null);
    },
    onFollowAnimal: (animalId) => {
      selectedPlantId = null;
      selectAnimal(animalId);
      infoCardAnimalGen = selectedAnimalGen;
      cameraManager.setMode('follow');
      infoCard?.setData(
        buildAnimalInfoCardData(
          faunaSimulation,
          i18n,
          animalId,
          selectedAnimalGen ?? undefined,
        ),
      );
      pushHudTelemetry();
    },
  });

  const pushEcosystemSampleIfDue = (
    simTime: number,
    floraStats: ReturnType<FloraSimulation['getStats']>,
    faunaStats: ReturnType<FaunaSimulation['getStats']>,
  ): void => {
    if (
      lastEcoSampleSimTime !== -Infinity &&
      simTime >= lastEcoSampleSimTime &&
      simTime - lastEcoSampleSimTime < ECOSYSTEM_SAMPLE_INTERVAL_SECONDS
    ) {
      return;
    }
    lastEcoSampleSimTime = simTime;
    let herbivores = 0;
    let carnivores = 0;
    const bySpecies = faunaStats.bySpecies;
    for (const speciesId in bySpecies) {
      if (!Object.prototype.hasOwnProperty.call(bySpecies, speciesId)) {
        continue;
      }
      const count = bySpecies[speciesId];
      const species = getFaunaSpecies(speciesId);
      if (species && (species.diet === 'carnivore' || species.diet === 'piscivore')) {
        carnivores += count;
      } else {
        herbivores += count;
      }
    }
    hud.pushEcosystemSample({
      flora: Math.max(0, floraStats.totalActive - floraStats.dead),
      herbivores,
      carnivores,
    });
  };

  const syncLiveEvents = (nowMs: number): void => {
    const rawEvents = faunaSimulation.events;
    let maxId = lastSeenFaunaEventId;
    for (let i = rawEvents.length - 1; i >= 0; i -= 1) {
      const ev = rawEvents[i];
      if (ev.id <= lastSeenFaunaEventId) {
        continue;
      }
      if (ev.id > maxId) {
        maxId = ev.id;
      }
      if (!LIVE_TICKER_EVENT_KINDS.has(ev.kind as LiveEcosystemEventKind)) {
        continue;
      }
      const kind = ev.kind as LiveEcosystemEventKind;
      if (kind === 'fish' && !FRESHWATER_EVENT_SPECIES.has(ev.species)) {
        continue;
      }
      const minCooldownMs = kind === 'fish' ? 6000 : 2800;
      const lastPush = lastEventPushByKind[kind] ?? -Infinity;
      if (nowMs - lastPush < minCooldownMs) {
        continue;
      }
      lastEventPushByKind[kind] = nowMs;
      hud.pushLiveEvent(
        {
          id: ev.id,
          time: ev.time,
          kind,
          speciesId: ev.species,
          targetSpeciesId: ev.targetSpecies,
          animalId: ev.animalId,
          generation: ev.generation,
          x: ev.x,
          y: ev.y,
          z: ev.z,
        },
        nowMs,
      );
    }
    lastSeenFaunaEventId = maxId;
    hud.pruneLiveEvents(nowMs);
  };

  const pushHudTelemetry = (nowMs = performance.now()): void => {
    const telemetry = buildTelemetry();
    hud.update(telemetry);
    syncLiveEvents(nowMs);
    if (!hud.isUiHidden()) {
      const cam = cameraManager.camera;
      cameraEulerScratch.setFromQuaternion(cam.quaternion, 'YXZ');
      minimapCameraScratch.x = cam.position.x;
      minimapCameraScratch.z = cam.position.z;
      minimapCameraScratch.yaw = cameraEulerScratch.y;
      minimapFrameScratch.riverPath = terrain.getRiverPath();
      minimapFrameScratch.hazards = disasterManager.getActiveHazards();
      minimapFrameScratch.nests = world.faunaSimulation.getNests();
      minimapFrameScratch.shelters = world.minimapShelters;
      minimapFrameScratch.fauna = faunaSimulation.getPool();
      hud.updateMinimap(minimapFrameScratch, nowMs);
      pushEcosystemSampleIfDue(
        telemetry.simTimeSeconds,
        telemetry.floraStats,
        telemetry.faunaStats,
      );
    }
    syncOpenInfoCard();
  };

  pushHudTelemetry();

  let lastHudSyncMs = 0;

  gameLoop = new GameLoop(clock, {
    onFixedUpdate: (dt, isLastStep) => {
      const simTime = clock.getSimTime();
      seasonState = seasonSystem.update(simTime);
      weatherState = weatherSystem.step(dt, simTime, seasonState);
      terrain.setWaterLevelOffset(seasonState.waterLevelOffset);
      syncFloraEnvironment(
        floraEnv,
        seasonState,
        weatherState,
        lastAtmosphere,
        terrain.getEffectiveWaterLevel(),
      );
      syncFaunaEnvironment(
        faunaEnv,
        seasonState,
        weatherState,
        lastAtmosphere,
        terrain.getEffectiveWaterLevel(),
        cameraManager.camera.position,
      );
      floraSimulation.step(dt, floraEnv);
      disasterManager.step(
        dt,
        simTime,
        floraSimulation,
        weatherState,
        seasonState,
      );
      faunaEnv.hazards = disasterManager.getActiveHazards();
      if (isLastStep) {
        faunaRenderer.captureStep();
      }
      faunaSimulation.step(dt, faunaEnv);
    },
    onRender: (alpha, realDeltaSeconds) => {
      faunaRenderer.prepareFrame(alpha);
      const size = rendererManager.getSize();
      cameraManager.resize(size.width, size.height);
      const simTime = clock.getSimTime();
      disasterManager.updateVisuals(
        simTime,
        cameraManager.camera.position,
        weatherState,
      );
      const disasterEffects = disasterManager.getAtmosphereEffects();
      cameraManager.setShakeIntensity(disasterEffects.cameraShake);
      cameraManager.update(realDeltaSeconds);
      hud.setFlashIntensity(disasterEffects.flashIntensity);

      lastAtmosphere = sky.update(
        simTime,
        clock.getDayProgress(),
        weatherState,
        seasonState,
        cameraManager.camera.position,
        disasterEffects,
      );
      rendererManager.setExposure(0.94 + lastAtmosphere.sunlightLevel * 0.1);
      const effectiveWaterLevel = terrain.getEffectiveWaterLevel();
      const camPos = cameraManager.camera.position;
      const isUnderwater =
        camPos.y < effectiveWaterLevel - 0.05 &&
        terrain.getHeightAt(camPos.x, camPos.z) < effectiveWaterLevel;
      const targetUnderwater = isUnderwater ? 1 : 0;
      const underwaterDamp =
        1 - Math.exp(-Math.max(0, realDeltaSeconds) * (isUnderwater ? 10 : 8));
      underwaterFogBlend += (targetUnderwater - underwaterFogBlend) * underwaterDamp;
      if (Math.abs(underwaterFogBlend - targetUnderwater) < 1e-4) {
        underwaterFogBlend = targetUnderwater;
      }
      if (isUnderwater) {
        const submergeDepth = Math.max(0, effectiveWaterLevel - camPos.y);
        const targetDepthFrac = Math.min(1, submergeDepth / 12.0);
        lastUnderwaterDepthFrac +=
          (targetDepthFrac - lastUnderwaterDepthFrac) *
          (1 - Math.exp(-Math.max(0, realDeltaSeconds) * 7));
      }
      underwaterFogColorScratch
        .copy(UNDERWATER_FOG_SHALLOW_COLOR)
        .lerp(UNDERWATER_FOG_DEEP_COLOR, lastUnderwaterDepthFrac);
      const underwaterFogDensity =
        UNDERWATER_FOG_SHALLOW_DENSITY +
        (UNDERWATER_FOG_DEEP_DENSITY - UNDERWATER_FOG_SHALLOW_DENSITY) *
          lastUnderwaterDepthFrac;

      fogColor.copy(lastAtmosphere.fogColor);
      if (underwaterFogBlend > 0) {
        fogColor.lerp(underwaterFogColorScratch, underwaterFogBlend);
      }
      sceneFog.color.copy(fogColor);
      sceneFog.density =
        lastAtmosphere.fogDensity +
        (underwaterFogDensity - lastAtmosphere.fogDensity) * underwaterFogBlend;
      sky.setUnderwaterBlend(underwaterFogBlend, underwaterFogColorScratch);

      syncFloraEnvironment(
        floraEnv,
        seasonState,
        weatherState,
        lastAtmosphere,
        effectiveWaterLevel,
      );
      syncFaunaEnvironment(
        faunaEnv,
        seasonState,
        weatherState,
        lastAtmosphere,
        effectiveWaterLevel,
        cameraManager.camera.position,
      );
      weatherSystem.updateVisuals(
        simTime,
        cameraManager.camera.position,
        fogColor,
        underwaterFogBlend,
      );
      water.update(
        simTime,
        lastAtmosphere,
        weatherState,
        seasonState.waterLevelOffset,
        underwaterFogBlend,
        underwaterFogColorScratch,
        underwaterFogDensity,
      );
      skyEnvironment.update(
        lastAtmosphere,
        sky.sunDirection,
        terrain.getSoilPalette().valleyDry,
        performance.now(),
        rendererManager.isContextLost(),
      );
      landmarks.update(
        simTime,
        weatherState,
        lastAtmosphere,
        sky.sunDirection,
        disasterManager.getStats().volcanoIntensity,
      );
      waterfall.update(
        simTime,
        weatherState,
        lastAtmosphere,
        sky.sunDirection,
        seasonState.waterLevelOffset,
        fogColor,
        sceneFog.density,
      );
      waterfront.update(
        simTime,
        weatherState,
        lastAtmosphere,
        camPos,
        sky.sunDirection,
      );
      floraAtmosphereScratch.sunDirection = sky.sunDirection;
      floraAtmosphereScratch.sunColor.copy(lastAtmosphere.sunColor);
      floraAtmosphereScratch.sunIntensity = lastAtmosphere.sunIntensity;
      const camera = cameraManager.camera;
      const plants = floraSimulation.getPool();
      terrain.forestLight.update(simTime,camera.position,weatherState.rainIntensity,
        lastAtmosphere.sunlightLevel,plants,faunaSimulation.getPool());
      floraRenderer.rainFilm=terrain.forestLight.film.value;
      floraRenderer.update(
        simTime,
        cameraManager.camera,
        floraEnv,
        selectedPlantId,
        floraAtmosphereScratch,
      );
      traces.update(simTime,terrain,faunaSimulation,camera.position);
      forestFloor.update(simTime,camera,plants,floraEnv,lastAtmosphere,sky.sunDirection);
      canopy.update(simTime,camera.position,qualityManager.getLevel(),plants,sky.sunDirection,
        lastAtmosphere,weatherState,camera.position.y-terrain.sampleSurface(camera.position.x,camera.position.z).h,
        underwaterFogBlend);
      const activeSelectedId =
        cameraManager.getMode() === 'follow' &&
        selectedAnimalId !== null &&
        faunaSimulation.getAnimalById(
          selectedAnimalId,
          selectedAnimalGen ?? undefined,
        ) !== undefined
          ? selectedAnimalId
          : null;
      faunaRenderer.update(
        Math.max(0, simTime - (1 - alpha) * clock.getEffectiveStepSeconds()),
        realDeltaSeconds,
        cameraManager.camera,
        activeSelectedId,
        effectiveWaterLevel,
      );
      world.nestRenderer.update(world.faunaSimulation.getNests(), simTime);

      const nowMs = performance.now();
      {
        const ds = disasterManager.getStats();
        audioInputScratch.realDeltaSeconds = realDeltaSeconds;
        audioInputScratch.paused = clock.isPaused();
        audioInputScratch.cameraUnderwater = isUnderwater;
        audioInputScratch.windStrength = weatherState.windStrength;
        audioInputScratch.rainIntensity = weatherState.rainIntensity;
        audioInputScratch.lightningTime = weatherState.lastLightning
          ? weatherState.lastLightning.simTimeSeconds
          : null;
        audioInputScratch.sunlightLevel = lastAtmosphere.sunlightLevel;
        audioInputScratch.humidity = currentEra.atmosphere.humidity;
        audioInputScratch.volcanoIntensity = ds.volcanoIntensity;
        audioInputScratch.wildfireIntensity = ds.wildfireActive
          ? Math.min(1, ds.burningCells / 18)
          : 0;
        audioInputScratch.meteorPhase = ds.meteorPhase;

        if (soundscape.isUnlocked() && !soundscape.isMuted()) {
          const cam = cameraManager.camera;
          const camX = cam.position.x;
          const camZ = cam.position.z;
          cam.updateMatrixWorld();
          cameraRightScratch.setFromMatrixColumn(cam.matrixWorld, 0);
          const rightLen = Math.hypot(cameraRightScratch.x, cameraRightScratch.z);
          const rightX = rightLen > 1e-6 ? cameraRightScratch.x / rightLen : 1;
          const rightZ = rightLen > 1e-6 ? cameraRightScratch.z / rightLen : 0;

          const movedSq =
            Number.isFinite(lastAudioCamX) && Number.isFinite(lastAudioCamZ)
              ? (camX - lastAudioCamX) * (camX - lastAudioCamX) +
                (camZ - lastAudioCamZ) * (camZ - lastAudioCamZ)
              : Infinity;
          if (nowMs - lastAudioSpatialMs >= 100 || movedSq > 0.25) {
            lastAudioSpatialMs = nowMs;
            lastAudioCamX = camX;
            lastAudioCamZ = camZ;
            cachedWaterProximity = computeWaterProximity(terrain, camX, camZ);
            cachedNearbyAnimalCall = findNearestAudibleAnimalCall(
              faunaSimulation,
              camX,
              camZ,
              nearestCallScratch,
            );
          }

          audioInputScratch.waterProximity = cachedWaterProximity;
          audioInputScratch.nearbyAnimalCall = cachedNearbyAnimalCall;
          audioInputScratch.animalCallPan = cachedNearbyAnimalCall
            ? computeHorizontalPan(
                cachedNearbyAnimalCall.x,
                cachedNearbyAnimalCall.z,
                camX,
                camZ,
                rightX,
                rightZ,
              )
            : 0;
          audioInputScratch.volcanoPan = ds.volcanoActive
            ? computeHorizontalPan(
                world.volcanoSummitX,
                world.volcanoSummitZ,
                camX,
                camZ,
                rightX,
                rightZ,
              )
            : 0;

          let wildfirePan = 0;
          if (ds.wildfireActive) {
            const hazards = disasterManager.getActiveHazards();
            let bestDistSq = Infinity;
            let bestX = 0;
            let bestZ = 0;
            for (let i = 0; i < hazards.length; i += 1) {
              const hazard = hazards[i];
              if (hazard.type !== 'wildfire') {
                continue;
              }
              const dx = hazard.x - camX;
              const dz = hazard.z - camZ;
              const distSq = dx * dx + dz * dz;
              if (distSq < bestDistSq) {
                bestDistSq = distSq;
                bestX = hazard.x;
                bestZ = hazard.z;
              }
            }
            if (bestDistSq < Infinity) {
              wildfirePan = computeHorizontalPan(
                bestX,
                bestZ,
                camX,
                camZ,
                rightX,
                rightZ,
              );
            }
          }
          audioInputScratch.wildfirePan = wildfirePan;

          const lightning = weatherState.lastLightning;
          if (lightning && lightning.simTimeSeconds !== lastAudioLightningTime) {
            lastAudioLightningTime = lightning.simTimeSeconds;
            cachedLightningPan = computeHorizontalPan(
              lightning.x,
              lightning.z,
              camX,
              camZ,
              rightX,
              rightZ,
            );
          }
          audioInputScratch.lightningPan = lightning ? cachedLightningPan : 0;
        } else {
          audioInputScratch.waterProximity = cachedWaterProximity;
          audioInputScratch.nearbyAnimalCall = null;
          audioInputScratch.animalCallPan = 0;
          audioInputScratch.volcanoPan = 0;
          audioInputScratch.wildfirePan = 0;
          audioInputScratch.lightningPan = 0;
        }

        soundscape.update(audioInputScratch);
      }

      rendererManager.render(scene, cameraManager.camera);

      if (!rendererManager.isContextLost()) {
        const lowered = adaptiveQuality.update(
          realDeltaSeconds,
          qualityManager.getLevel(),
          clock.getTimeScale() <= 1,
        );
        if (lowered) {
          lowerQualityAutomatically(lowered, 'toast.qualityLowered');
        }
      }

      if (nowMs - lastHudSyncMs >= 100) {
        lastHudSyncMs = nowMs;
        pushHudTelemetry(nowMs);
      }
    },
  });

  const lowerQualityAutomatically = (
    level: QualityLevel,
    toastKey: string,
  ): void => {
    qualityManager.setLevel(level, { persist: false });
    hud.showToast(i18n.t(toastKey, { level: i18n.t(`quality.${level}`) }));
  };

  const unsubscribeContextLost = rendererManager.onContextLost(() => {
    hud.showToast(i18n.t('toast.contextLost'));
  });
  const unsubscribeContextRestored = rendererManager.onContextRestored(() => {
    skyEnvironment.handleContextRestored();
    const lowered = adaptiveQuality.registerContextLoss(
      performance.now() / 1000,
      qualityManager.getLevel(),
    );
    if (lowered) {
      lowerQualityAutomatically(lowered, 'toast.contextLostRepeated');
    } else {
      hud.showToast(i18n.t('toast.contextRestored'));
    }
    adaptiveQuality.reset();
  });

  const unsubscribeQuality = qualityManager.onChange((nextQuality) => {
    rendererManager.applyQuality(nextQuality);
    skyEnvironment.applyQuality(nextQuality.level);
    for (let i = 0; i < world.layers.length; i += 1) {
      world.layers[i].applyQuality?.(nextQuality);
    }
    world.faunaSimulation.applyQuality(nextQuality);
    pushHudTelemetry();
  });

  const unsubscribeCameraMode = cameraManager.onModeChange((mode) => {
    touchControls.setMode(mode);
    pushHudTelemetry();
  });

  const unsubscribeAutoOrbit = cameraManager.onAutoOrbitChange(() => {
    pushHudTelemetry();
  });

  const unsubscribeMute = soundscape.onMuteChange(() => {
    pushHudTelemetry();
  });

  const handleFirstInteractionUnlock = (): void => {
    soundscape.unlock();
    if (soundscape.isUnlocked()) {
      window.removeEventListener('pointerdown', handleFirstInteractionUnlock);
      window.removeEventListener('keydown', handleFirstInteractionUnlock);
    }
  };
  window.addEventListener('pointerdown', handleFirstInteractionUnlock, {
    passive: true,
  });
  window.addEventListener('keydown', handleFirstInteractionUnlock);

  const tapUnsubscribe = input.onCanvasTap((ndcX, ndcY) => {
    soundscape.unlock();
    const pickedAnimalId = faunaRenderer.pickAnimalAtNdc(
      ndcX,
      ndcY,
      cameraManager.camera,
    );
    if (pickedAnimalId !== null) {
      selectedPlantId = null;
      selectAnimal(pickedAnimalId);
      infoCardAnimalGen = selectedAnimalGen;
      cameraManager.setMode('follow');
      infoCard?.setData(
        buildAnimalInfoCardData(
          faunaSimulation,
          i18n,
          pickedAnimalId,
          selectedAnimalGen ?? undefined,
        ),
      );
      pushHudTelemetry();
      return;
    }

    const pickedPlantId = floraRenderer.pickPlantAtNdc(
      ndcX,
      ndcY,
      cameraManager.camera,
    );
    if (pickedPlantId !== null) {
      selectedPlantId = pickedPlantId;
      infoCardAnimalGen = null;
      infoCard?.setData(buildPlantInfoCardData(floraSimulation, pickedPlantId));
      pushHudTelemetry();
      return;
    }

    if (selectedPlantId !== null || infoCard?.getData() !== null) {
      selectedPlantId = null;
      infoCardAnimalGen = null;
      infoCard?.setData(null);
      pushHudTelemetry();
    }
  });

  const handleKeyDown = (event: KeyboardEvent): void => {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    if (event.code === 'Escape') {
      if (selectedPlantId !== null || infoCard?.getData() !== null) {
        selectedPlantId = null;
        infoCardAnimalGen = null;
        infoCard?.setData(null);
        pushHudTelemetry();
      }
      return;
    }
    if (isTypingTarget(event.target) || isTypingTarget(document.activeElement)) {
      return;
    }
    if (event.code === 'KeyV') {
      cameraManager.toggleMode();
      pushHudTelemetry();
    } else if (event.code === 'KeyM') {
      soundscape.unlock();
      soundscape.toggleMute();
      pushHudTelemetry();
    } else if (event.code === 'KeyH') {
      hud.toggleUiHidden();
    } else if (event.code === 'Space') {
      event.preventDefault();
      clock.togglePause();
      pushHudTelemetry();
    }
  };

  window.addEventListener('keydown', handleKeyDown);

  welcomeCard = new WelcomeCardController(appRoot, {
    i18n,
    isTouchDevice: touchControls.isVisible(),
    onStart: () => {
      soundscape.unlock();
      cameraManager.stopAutoOrbit();
    },
  });

  // Gentle intro orbit around the valley lake until user touches controls or clicks Start.
  cameraManager.startAutoOrbit(
    world.lakeX,
    world.lakeZ,
    Math.max(58, world.lakeRadius + 38),
    30,
  );
  pushHudTelemetry();

  gameLoop.start();
  loadingOverlay.setProgress(i18n.t('loading.ready'), 1);
  loadingOverlay.hide();
  if (welcomeCard.shouldShowOnLaunch()) {
    welcomeCard.show();
  }

  window.addEventListener('beforeunload', () => {
    isUnloading = true;
    pendingEraId = null;
    selectedPlantId = null;
    window.removeEventListener('pointerdown', handleFirstInteractionUnlock);
    window.removeEventListener('keydown', handleFirstInteractionUnlock);
    window.removeEventListener('keydown', handleKeyDown);
    unsubscribeMute();
    unsubscribeQuality();
    unsubscribeContextLost();
    unsubscribeContextRestored();
    unsubscribeCameraMode();
    unsubscribeAutoOrbit();
    tapUnsubscribe();
    gameLoop?.stop();
    loadingOverlay.dispose();
    welcomeCard?.dispose();
    welcomeCard = null;
    infoCard?.dispose();
    infoCard = null;
    hud.dispose();
    touchControls.dispose();
    soundscape.dispose();
    cameraManager.setFollowTargetProvider(null);
    cameraManager.dispose();
    input.dispose();
    skyEnvironment.dispose();
    disposeWorld(scene, world);
    rendererManager.dispose();
  });
}

const ROUTE_HASHES = new Set(['#v6', '#ecology', '#gallery', '#models', '']);
function normalizeRouteHash(hash: string): string {
  const clean = hash.split('?')[0].toLowerCase();
  return ROUTE_HASHES.has(clean) ? clean : '';
}

const initialRouteHash = normalizeRouteHash(location.hash);
window.addEventListener('hashchange', () => {
  if (normalizeRouteHash(location.hash) !== initialRouteHash) {
    window.setTimeout(() => {
      location.reload();
    }, 0);
  }
});

if (initialRouteHash === '#v6') {
  const appRoot = document.getElementById('app');
  if (appRoot) {
    void import('./v6/studio').then(({ openStudio }) => {
      openStudio(appRoot);
    });
  }
} else if (initialRouteHash === '#ecology') {
  const appRoot = document.getElementById('app');
  if (appRoot) {
    showStudy(appRoot);
  }
} else if (initialRouteHash === '#gallery') {
  const appRoot = document.getElementById('app');
  if (appRoot) {
    showForestPreview(appRoot, new I18n(loadStoredLocale() ?? 'th'));
  }
} else if (initialRouteHash === '#models') {
  void import('./modelViewer').then(({ showModels }) => {
    showModels();
  });
} else {
  void bootstrap();
}
