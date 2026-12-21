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
import { getEraConfig } from './data/eras/eraRegistry';
import type {
  AnimalInfoCardData,
  AudioEnvironmentInput,
  EraConfig,
  EraId,
  FaunaArchetype,
  FaunaEnvironmentInput,
  FloraEnvironmentState,
  FollowTargetPose,
  InfoCardData,
  PlantInfoCardData,
  QualityLevel,
  QualityPresetConfig,
  SeasonState,
  WeatherState,
} from './data/types';
import { DisasterManager } from './disasters/disasterManager';
import { getFaunaSpecies } from './fauna/faunaRegistry';
import { FaunaRenderer } from './fauna/faunaRenderer';
import { FaunaSimulation } from './fauna/faunaSimulation';
import { CanopyAir } from './world/canopyAir';
import { ForestFloor } from './flora/forestFloor';
import { FloraRenderer } from './flora/floraRenderer';
import { FloraSimulation } from './flora/floraSimulation';
import { getFloraSpecies } from './flora/speciesRegistry';
import { HudController } from './ui/hud';
import { I18n, loadStoredLocale } from './ui/i18n';
import { InfoCardController } from './ui/infoCard';
import { TouchControls } from './ui/touchControls';
import { SeasonSystem } from './world/season';
import { SkySystem, type SkyAtmosphereOutput } from './world/sky';
import { TerrainSystem } from './world/terrain';
import { WaterSystem } from './world/water';
import { WeatherSystem } from './world/weather';

const DEFAULT_SEED = 'jurassic-valley-001';
const AUDIBLE_ANIMAL_RANGE_M = 90;
const AUDIBLE_ANIMAL_RANGE_SQ = AUDIBLE_ANIMAL_RANGE_M * AUDIBLE_ANIMAL_RANGE_M;
const WATER_PROBE_RADII = [6, 14, 24, 38] as const;
const WATER_PROBE_ANGLES = 8;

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
  outCall: { archetype: FaunaArchetype; distanceNorm: number },
): { archetype: FaunaArchetype; distanceNorm: number } | null {
  const pool = faunaSimulation.getPool();
  const len = pool.length;
  let bestDistSq = AUDIBLE_ANIMAL_RANGE_SQ;
  let bestSpeciesId: string | null = null;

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

function bootstrap(): void {
  const appRoot = document.getElementById('app');
  if (!appRoot) {
    throw new Error('Root #app element not found.');
  }

  const canvasHost = document.createElement('div');
  canvasHost.className = 'viewport-canvas-host';
  appRoot.appendChild(canvasHost);

  let currentEra: EraConfig = getEraConfig('jurassic');
  const i18n = new I18n();
  const soundscape = new SoundscapeManager();
  const qualityManager = new QualityManager();
  const adaptiveQuality = new AdaptiveQuality();
  const clock = new SimulationClock(1 / 30, SimulationClock.FOREST_START);
  let rendererManager: RendererManager;
  try {
    rendererManager = new RendererManager(canvasHost, qualityManager.getConfig());
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('creating WebGL context')) throw error;
    showStudy(appRoot, true);
    return;
  }

  const scene = new THREE.Scene();
  const fogColor = new THREE.Color(currentEra.atmosphere.fogColor);
  const sceneFog = new THREE.FogExp2(
    fogColor.getHex(),
    currentEra.atmosphere.fogDensity,
  );
  scene.background = fogColor;
  scene.fog = sceneFog;

  let currentSeed = DEFAULT_SEED;
  let terrain = new TerrainSystem(
    currentSeed,
    qualityManager.getConfig(),
    currentEra,
  );
  let seasonSystem = new SeasonSystem(currentEra, currentSeed);
  let seasonState: SeasonState = seasonSystem.update(clock.getSimTime());
  terrain.setWaterLevelOffset(seasonState.waterLevelOffset);

  let forestFloor = new ForestFloor(terrain,currentEra,qualityManager.getLevel());
  let traces=new AnimalTraces();
  let canopy = new CanopyAir(currentSeed,currentEra.atmosphere.humidity);
  let water = new WaterSystem(terrain, currentEra, qualityManager.getConfig());
  let sky = new SkySystem(
    currentEra,
    currentSeed,
    terrain.getVolcanoSummit(),
    qualityManager.getConfig(),
  );
  let weatherSystem = new WeatherSystem(
    currentEra,
    currentSeed,
    qualityManager.getConfig(),
  );
  let floraSimulation = new FloraSimulation(
    terrain,
    currentEra,
    currentSeed,
    qualityManager.getConfig(),
  );
  let floraRenderer = new FloraRenderer(
    floraSimulation,
    currentEra,
    qualityManager.getConfig(),
  );
  let faunaSimulation = new FaunaSimulation(
    terrain,
    floraSimulation,
    currentEra,
    currentSeed,
    qualityManager.getConfig(),
  );
  let faunaRenderer = new FaunaRenderer(
    faunaSimulation,
    currentEra,
    qualityManager.getConfig(),
  );
  let disasterManager = new DisasterManager(
    terrain,
    currentEra,
    currentSeed,
    qualityManager.getConfig(),
  );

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
  let cachedWaterProximity = 0;
  let cachedNearbyAnimalCall: { archetype: FaunaArchetype; distanceNorm: number } | null = null;

  const nearestCallScratch: { archetype: FaunaArchetype; distanceNorm: number } = {
    archetype: 'brachiosaurus',
    distanceNorm: 1,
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

  scene.add(terrain.group,forestFloor.group,canopy.group,traces.group);
  scene.add(water.mesh);
  scene.add(sky.group);
  scene.add(weatherSystem.group);
  scene.add(floraRenderer.group);
  scene.add(faunaRenderer.group);
  scene.add(disasterManager.group);

  const input = new ExplorationInput(rendererManager.domElement);
  const cameraManager = new CameraManager(terrain, input, 'drone');
  cameraManager.setShakeEnabled(disasterManager.isCameraShakeEnabled());
  cameraManager.setObstacleQuery((x, z, r) =>
    floraSimulation.isBlockedByTree(x, z, r),
  );
  const initialSize = rendererManager.getSize();
  cameraManager.resize(initialSize.width, initialSize.height);

  let lastAtmosphere: SkyAtmosphereOutput = sky.update(
    clock.getSimTime(),
    clock.getDayProgress(),
    weatherState,
    seasonState,
    cameraManager.camera.position,
    disasterManager.getAtmosphereEffects(),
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

    scene.remove(terrain.group);
    scene.remove(forestFloor.group, canopy.group, traces.group);
    scene.remove(water.mesh);
    scene.remove(sky.group);
    scene.remove(weatherSystem.group);
    scene.remove(floraRenderer.group);
    scene.remove(faunaRenderer.group);
    scene.remove(disasterManager.group);

    selectedAnimalId = null;
    selectedAnimalGen = null;
    infoCardAnimalGen = null;
    selectedPlantId = null;
    infoCard?.setData(null);
    lastSelectedSpeciesId = undefined;
    lastAudioSpatialMs = -Infinity;
    lastAudioCamX = Number.NaN;
    lastAudioCamZ = Number.NaN;
    cachedWaterProximity = 0;
    cachedNearbyAnimalCall = null;
    if (cameraManager.getMode() === 'follow') {
      cameraManager.setMode('drone', true);
    }

    cameraManager.setObstacleQuery(null);
    cameraManager.setShakeIntensity(0);
    disasterManager.dispose();
    faunaRenderer.dispose();
    faunaSimulation.dispose();
    floraRenderer.dispose();
    floraSimulation.dispose();
    weatherSystem.dispose();
    forestFloor.dispose();
    canopy.dispose();
    traces.dispose();
    terrain.dispose();
    water.dispose();
    sky.dispose();
    rendererManager.renderer.renderLists.dispose();

    currentEra = nextEra;
    currentSeed = nextSeed;

    terrain = new TerrainSystem(currentSeed, activeQuality, currentEra);
    const simTime = clock.getSimTime();
    seasonSystem = new SeasonSystem(currentEra, currentSeed);
    seasonState = seasonSystem.update(simTime);
    terrain.setWaterLevelOffset(seasonState.waterLevelOffset);

    forestFloor=new ForestFloor(terrain,currentEra,activeQuality.level);
    traces=new AnimalTraces();
    canopy=new CanopyAir(currentSeed,currentEra.atmosphere.humidity);
    water = new WaterSystem(terrain, currentEra, activeQuality);
    sky = new SkySystem(
      currentEra,
      currentSeed,
      terrain.getVolcanoSummit(),
      activeQuality,
    );
    weatherSystem = new WeatherSystem(currentEra, currentSeed, activeQuality);
    if (activeWeatherMode !== 'auto') {
      weatherSystem.setMode(activeWeatherMode);
    }
    floraSimulation = new FloraSimulation(
      terrain,
      currentEra,
      currentSeed,
      activeQuality,
    );
    floraRenderer = new FloraRenderer(
      floraSimulation,
      currentEra,
      activeQuality,
    );
    faunaSimulation = new FaunaSimulation(
      terrain,
      floraSimulation,
      currentEra,
      currentSeed,
      activeQuality,
    );
    faunaRenderer = new FaunaRenderer(
      faunaSimulation,
      currentEra,
      activeQuality,
    );
    disasterManager = new DisasterManager(
      terrain,
      currentEra,
      currentSeed,
      activeQuality,
    );
    disasterManager.setRandomEventsEnabled(preservedRandomEvents);
    disasterManager.setCameraShakeEnabled(preservedCameraShake);
    cameraManager.setShakeEnabled(preservedCameraShake);

    scene.add(terrain.group,forestFloor.group,canopy.group,traces.group);
    scene.add(water.mesh);
    scene.add(sky.group);
    scene.add(weatherSystem.group);
    scene.add(floraRenderer.group);
    scene.add(faunaRenderer.group);
    scene.add(disasterManager.group);

    weatherState = weatherSystem.getState();

    cameraManager.setObstacleQuery((x, z, r) =>
      floraSimulation.isBlockedByTree(x, z, r),
    );
    cameraManager.setTerrain(terrain);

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
    faunaRenderer.update(simTime, 0, camera, null);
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
          animalId,
          selectedAnimalGen ?? undefined,
        ),
      );
      pushHudTelemetry();
    },
  });

  const pushHudTelemetry = (): void => {
    hud.update(buildTelemetry());
    syncOpenInfoCard();
  };

  let lastHudSyncMs = 0;

  gameLoop = new GameLoop(clock, {
    onFixedUpdate: (dt) => {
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
      faunaRenderer.captureStep();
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
        lastAtmosphere,weatherState,camera.position.y-terrain.sampleSurface(camera.position.x,camera.position.z).h);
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
        Math.max(0, simTime - (1 - alpha) * clock.fixedStepSeconds),
        realDeltaSeconds,
        cameraManager.camera,
        activeSelectedId,
      );

      const nowMs = performance.now();
      {
        const ds = disasterManager.getStats();
        audioInputScratch.realDeltaSeconds = realDeltaSeconds;
        audioInputScratch.paused = clock.isPaused();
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
          const camX = cameraManager.camera.position.x;
          const camZ = cameraManager.camera.position.z;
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
        } else {
          audioInputScratch.waterProximity = cachedWaterProximity;
          audioInputScratch.nearbyAnimalCall = null;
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
        pushHudTelemetry();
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
    terrain.applyQuality(nextQuality);
    forestFloor.applyQuality(nextQuality.level);
    water.applyQuality(nextQuality);
    sky.applyQuality(nextQuality);
    weatherSystem.applyQuality(nextQuality);
    floraRenderer.applyQuality(nextQuality);
    faunaSimulation.applyQuality(nextQuality);
    faunaRenderer.applyQuality(nextQuality);
    disasterManager.applyQuality(nextQuality);
    pushHudTelemetry();
  });

  const unsubscribeCameraMode = cameraManager.onModeChange((mode) => {
    touchControls.setMode(mode);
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
  gameLoop.start();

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
    tapUnsubscribe();
    gameLoop?.stop();
    infoCard?.dispose();
    infoCard = null;
    hud.dispose();
    touchControls.dispose();
    soundscape.dispose();
    cameraManager.setFollowTargetProvider(null);
    cameraManager.dispose();
    input.dispose();
    forestFloor.dispose();
    canopy.dispose();
    traces.dispose();
    terrain.dispose();
    water.dispose();
    sky.dispose();
    weatherSystem.dispose();
    floraRenderer.dispose();
    floraSimulation.dispose();
    faunaRenderer.dispose();
    faunaSimulation.dispose();
    disasterManager.dispose();
    rendererManager.dispose();
  });
}

const localPreview = Boolean(document.getElementById('embedded-models'));
if (location.hash === '#ecology') {
  const appRoot = document.getElementById('app');
  if (appRoot) {
    showStudy(appRoot);
  }
} else if (location.hash === '#gallery') {
  const appRoot = document.getElementById('app');
  if (appRoot) {
    showForestPreview(appRoot, new I18n(loadStoredLocale() ?? 'th'));
  }
} else if (location.hash === '#models') {
  void import('./modelViewer').then(({ showModels }) => {
    showModels();
  });
} else {
  bootstrap();
  if (localPreview && !document.querySelector('.study')) {
    const back = document.createElement('button');
    back.id = 'to-models';
    back.textContent = 'ดูโมเดล 3D';
    back.onclick = () => { location.hash='models'; location.reload(); };
    document.body.appendChild(back);
  }
}
