/**
 * Supported UI localization codes.
 */
export type LocaleCode = 'en' | 'th' | 'lo';

/**
 * Graphics quality preset identifiers.
 */
export type QualityLevel = 'low' | 'medium' | 'high';

/**
 * Supported simulation speed multipliers.
 */
export type TimeScale = 1 | 10 | 100;

/**
 * Geological era identifiers supported by the simulation.
 */
export type EraId = 'triassic' | 'jurassic' | 'cretaceous';

/**
 * Atmospheric and climate baseline parameters for an era.
 */
export interface EraAtmosphereConfig {
  skyTopColor: string;
  skyHorizonColor: string;
  fogColor: string;
  fogDensity: number;
  sunColor: string;
  ambientColor: string;
  humidity: number;
  temperatureC: number;
}

/**
 * Scientific accuracy and disaster eligibility rules for an era.
 */
export interface EraRulesConfig {
  allowGrass: boolean;
  allowFlowers: boolean;
  allowOpenGrasslands: boolean;
  allowMeteor: boolean;
}

/**
 * Terrain surface color palette for a geological era (CSS hex strings).
 */
export interface EraSoilPalette {
  waterbed: string;
  shore: string;
  valleyLow: string;
  valleyDry: string;
  hill: string;
  rock: string;
  volcano: string;
  caldera: string;
}

/**
 * Complete data-driven configuration for a geological era.
 */
export interface EraConfig {
  id: EraId;
  nameKey: string;
  periodKey: string;
  descriptionKey: string;
  atmosphere: EraAtmosphereConfig;
  soilPalette: EraSoilPalette;
  rules: EraRulesConfig;
  floraSpeciesIds: string[];
  faunaSpeciesIds: string[];
}

/**
 * Rendering and simulation-detail parameters for a quality preset.
 */
export interface QualityPresetConfig {
  level: QualityLevel;
  maxPixelRatio: number;
  shadowsEnabled: boolean;
  shadowMapSize: number;
  antialias: boolean;
  postProcessing: boolean;
  maxDrawCallsTarget: number;
  maxTrianglesTarget: number;
  foliageDensityMultiplier: number;
  lodDistanceMultiplier: number;
}

/**
 * Per-frame WebGL renderer statistics captured after rendering a frame.
 */
export interface RenderStats {
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
}

/**
 * Supported exploration camera control modes.
 */
export type CameraMode = 'drone' | 'firstPerson' | 'follow';

/**
 * Curated cinematic camera vantage point identifiers.
 */
export type CameraPresetId = 'overview' | 'lake' | 'waterfall' | 'volcano' | 'herd';

/**
 * Coarse terrain biome zone classification for a world coordinate.
 */
export type TerrainBiomeZone =
  | 'waterbed'
  | 'shore'
  | 'valley'
  | 'hill'
  | 'volcano';

/**
 * Complete terrain query result at a world (x, z) position.
 */
export interface TerrainSample {
  height: number;
  waterLevel: number;
  waterDepth: number; // >= 0 (0 on dry land, > 0 submerged)
  slope: number;      // 0 = flat, 1 = vertical
  moisture: number;   // 0..1
  biomeZone: TerrainBiomeZone;
}

/**
 * Axis-aligned horizontal bounds of the playable world in meters.
 */
export interface WorldBounds {
  size: number;     // 500
  halfSize: number; // 250
  minX: number;     // -250
  maxX: number;     // 250
  minZ: number;     // -250
  maxZ: number;     // 250
}

/**
 * Discrete developmental stages in a plant's life cycle.
 */
export type PlantLifeStage = 'seed' | 'sapling' | 'mature' | 'old' | 'dead';

/**
 * Procedural geometry and growth archetype identifiers for flora species.
 */
export type FloraArchetype =
  | 'araucaria'
  | 'tree-fern'
  | 'cycad'
  | 'ginkgo'
  | 'ground-fern'
  | 'early-conifer'
  | 'horsetail'
  | 'magnolia'
  | 'palm'
  | 'flowering-shrub'
  | 'williamsonia'
  | 'wollemia'
  | 'metasequoia'
  | 'tempskya';

/**
 * Seed and spore propagation mechanisms for flora species.
 */
export type DispersalMode = 'wind' | 'water' | 'both';

/**
 * Data-driven ecological, morphological, and visual configuration for a flora species.
 */
export interface FloraSpeciesConfig {
  id: string;
  archetype: FloraArchetype;
  nameKey: string;
  descriptionKey: string;
  scientificName: string;
  eras: EraId[];
  canopyLayer: 'canopy' | 'understory' | 'ground';
  minHeightM: number;
  maxHeightM: number;
  trunkRadiusM: number;
  blocksMovement: boolean;
  preferredMoisture: [number, number];
  preferredElevation: [number, number];
  maxSlope: number;
  lightRequirement: number;
  canopyShade: number;
  growthRatePerSec: number;
  maxAgeSeconds: number;
  dispersalMode: DispersalMode;
  dispersalRadiusM: number;
  seedIntervalSeconds: number;
  edibleNutrition: number;
  recoveryRatePerSec: number;
  targetWeight: number;
  colors: {
    trunk: string;
    foliageYoung: string;
    foliageMature: string;
    foliageOld: string;
    dead: string;
  };
}

/**
 * Dynamic environmental drivers passed into flora simulation and rendering each step.
 */
export interface FloraEnvironmentState {
  seasonMoistureMultiplier: number;
  seasonGrowthMultiplier: number;
  seasonFoliageDryness: number;
  rainIntensity: number;
  sunlightLevel: number;
  windDirectionX: number;
  windDirectionZ: number;
  windStrength: number;
  waterLevel: number;
}

/**
 * Mutable pooled state record for an individual simulated plant instance.
 */
export interface PlantRecord {
  id: number;
  active: boolean;
  speciesId: string;
  x: number;
  y: number;
  z: number;
  rotationY: number;
  leanX: number;
  leanZ: number;
  heightScale: number;
  hueShift: number;
  stage: PlantLifeStage;
  ageSeconds: number;
  growthProgress: number;
  health: number;
  decayProgress: number;
  seedCooldown: number;
  cellIndex: number;
}

/**
 * Aggregated population and rendering statistics for the flora layer.
 */
export interface FloraStats {
  totalActive: number;
  seeds: number;
  saplings: number;
  mature: number;
  old: number;
  dead: number;
  visibleInstances: number;
}

/**
 * Discrete weather regimes supported by the atmospheric simulator.
 */
export type WeatherType = 'clear' | 'cloudy' | 'rain' | 'thunderstorm' | 'fog';

/**
 * User-selectable weather control mode ('auto' cycling or forced weather state).
 */
export type WeatherMode = 'auto' | WeatherType;

/**
 * Seasonal cycle phase identifiers.
 */
export type SeasonType = 'wet' | 'dry';

/**
 * Diurnal sky and lighting phase identifiers.
 */
export type DayPhase = 'dawn' | 'day' | 'dusk' | 'night';

/**
 * Dynamic seasonal climate state computed each simulation step.
 */
export interface SeasonState {
  season: SeasonType;
  yearNumber: number;
  yearProgress: number;
  wetness: number;
  waterLevelOffset: number;
  moistureMultiplier: number;
  growthMultiplier: number;
  foliageDryness: number;
  thirstRateMultiplier: number;
  shadeSeekingBias: number;
}

/**
 * Spatial and timing metadata for a simulated lightning strike.
 */
export interface LightningEvent {
  x: number;
  z: number;
  simTimeSeconds: number;
  intensity: number;
}

/**
 * Dynamic weather state driving sky, clouds, rain, wind, fog, and lightning.
 */
export interface WeatherState {
  mode: WeatherMode;
  current: WeatherType;
  target: WeatherType;
  transitionProgress: number;
  cloudCover: number;
  rainIntensity: number;
  fogMultiplier: number;
  windStrength: number;
  windDirectionX: number;
  windDirectionZ: number;
  stormDarkening: number;
  lightningFlash: number;
  lastLightning: LightningEvent | null;
}

/**
 * Dietary guild classification for simulated fauna species.
 */
export type FaunaDiet = 'herbivore' | 'carnivore' | 'piscivore';

/**
 * Primary locomotion mode used by fauna navigation and animation.
 */
export type FaunaLocomotion = 'quadruped' | 'biped' | 'flying' | 'semiaquatic' | 'aquatic';

/**
 * Discrete age stages in a fauna individual's life cycle.
 */
export type FaunaAgeStage = 'juvenile' | 'adult' | 'elder';

/**
 * Behavior state machine identifiers for autonomous fauna AI.
 */
export type FaunaAIState =
  | 'wander'
  | 'graze'
  | 'drink'
  | 'hunt'
  | 'flee'
  | 'sleep'
  | 'reproduce'
  | 'die';

/**
 * Procedural and model archetype identifiers for Mesozoic fauna species.
 */
export type FaunaArchetype =
  | 'brachiosaurus'
  | 'diplodocus'
  | 'stegosaurus'
  | 'allosaurus'
  | 'compsognathus'
  | 'pterosaur'
  | 'plateosaurus'
  | 'coelophysis'
  | 'herrerasaurus'
  | 'postosuchus'
  | 'tyrannosaurus'
  | 'triceratops'
  | 'edmontosaurus'
  | 'ankylosaurus'
  | 'parasaurolophus'
  | 'phytosaur'
  | 'proganochelys'
  | 'goniopholis'
  | 'deinosuchus'
  | 'spinosaurus'
  | 'leptocleidus';

/**
 * Data-driven ecological, physical, and behavioral configuration for a fauna species.
 */
export interface FaunaSpeciesConfig {
  id: string;
  archetype: FaunaArchetype;
  nameKey: string;
  descriptionKey: string;
  scientificName: string;
  isDinosaur: boolean;
  eras: EraId[];
  diet: FaunaDiet;
  locomotion: FaunaLocomotion;
  bodyLengthM: number;
  bodyHeightM: number;
  bodyRadiusM: number;
  walkSpeedMps: number;
  runSpeedMps: number;
  turnSpeedRadps: number;
  sightRangeM: number;
  hearingRangeM: number;
  maxWaterDepthM: number;
  maxSlope: number;
  socialMode: 'herd' | 'territorial' | 'flock';
  territoryRadiusM: number;
  preySpeciesIds: string[];
  predatorSpeciesIds: string[];
  preferredFloraLayers: ('canopy' | 'understory' | 'ground')[];
  hungerRatePerSec: number;
  thirstRatePerSec: number;
  energyDrainPerSec: number;
  lifespanSeconds: number;
  adultAgeSeconds: number;
  reproCooldownSeconds: number;
  initialCountHigh: number;
  minPopulation: number;
  maxPopulation: number;
  colors: { primary: string; secondary: string; accent: string };
}

/**
 * Procedural 3D habitat site categories placed across the valley.
 */
export type HabitatSiteKind = 'shelter' | 'den' | 'basking' | 'roost' | 'nesting';

/**
 * Grounded world anchor for a procedural habitat structure.
 */
export interface HabitatSite {
  id: string;
  kind: HabitatSiteKind;
  x: number;
  y: number;
  z: number;
  facing: number;
  radius: number;
}

/**
 * Grouped habitat site anchors passed from WorldHabitats into FaunaSimulation.
 */
export interface HabitatAnchors {
  shelters: readonly HabitatSite[];
  dens: readonly HabitatSite[];
  basking: readonly HabitatSite[];
  roosts: readonly HabitatSite[];
  nesting: readonly HabitatSite[];
}

/**
 * Visual nest architecture matching the parent species' morphology and ecology.
 */
export type NestKind = 'mound' | 'twig' | 'scrape';

/**
 * Active guarded egg-clutch nest simulated in the valley.
 */
export interface NestRecord {
  id: number;
  speciesId: string;
  kind: NestKind;
  x: number;
  y: number;
  z: number;
  radius: number;
  eggCount: number;
  herdId: number;
  parentASerial: number;
  parentBSerial: number;
  homeX: number;
  homeZ: number;
  duration: number;
  progress: number;
  floodedSeconds: number;
  attended: boolean;
}

/**
 * High-level purposeful behavioral intent explaining why an animal is performing
 * its current state (used by AI decision making, HUD/InfoCard, and 24h telemetry).
 */
export type FaunaIntent =
  | 'none'
  | 'morningDrink'
  | 'riverDrink'
  | 'waterfallVisit'
  | 'forage'
  | 'herdMigrate'
  | 'seasonalMigrate'
  | 'shadeRest'
  | 'patrol'
  | 'packFlank'
  | 'seekShelter'
  | 'shelter'
  | 'evacuateHazard'
  | 'bedDown'
  | 'roost'
  | 'soar'
  | 'guardNest'
  | 'bask'
  | 'denRest';

/**
 * Mutable pooled state record for an individual simulated animal.
 */
export interface AnimalMemory {
  serial: number;
  caution: number;
  stress: number;
  guardian: number;
  guardianSerial?: number;
  guarding: boolean;
  intent: FaunaIntent;
  roost: {x:number;z:number;groundY:number}|null;
  feeding: number;
  scanning: number;
  meat: number;
  water: RememberedSite | null;
  food: RememberedSite | null;
  danger: RememberedSite | null;
  avoid: RememberedSite | null;
}
export type FaunaMind = AnimalMemory;
interface RememberedSite {x:number; z:number; ttl:number}

export interface FaunaRecord {
  mind: AnimalMemory;
  id: number;
  generation: number;
  active: boolean;
  speciesId: string;
  herdId: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  heading: number;
  /** Angular velocity (rad/s), anticipatory gaze and delayed tail bend (both signed units). */
  turnRate: number;
  lookTurn: number;
  tailTurn: number;
  pitch: number;
  bank: number;
  scale: number;
  hueShift: number;
  state: FaunaAIState;
  stateTimer: number;
  animPhase: number;
  stridePhase: number;
  ageStage: FaunaAgeStage;
  ageSeconds: number;
  hunger: number;
  thirst: number;
  energy: number;
  health: number;
  decayProgress: number;
  reproCooldown: number;
  satiatedCooldown: number;
  territoryX: number;
  territoryZ: number;
  targetX: number;
  targetZ: number;
  targetY: number;
  targetAnimalId: number;
  targetAnimalGen: number;
  targetPlantId: number;
}

/**
 * Aggregated population and behavioral event statistics for the fauna layer.
 */
export interface FaunaStats {
  totalActive: number;
  bySpecies: Record<string, number>;
  byState: Record<FaunaAIState, number>;
  births: number;
  deaths: number;
  migrations: number;
  huntsCompleted: number;
  grazesCompleted: number;
  drinksCompleted: number;
  fleesTriggered: number;
}

/**
 * Dynamic environmental inputs passed into the fauna simulation each step.
 */
export interface FaunaEnvironmentInput {
  dayPhase: DayPhase;
  sunlightLevel: number;
  fogMultiplier: number;
  rainIntensity: number;
  thirstRateMultiplier: number;
  shadeSeekingBias: number;
  waterLevel: number;
  cameraX?: number;
  cameraZ?: number;
  hazards?: readonly DisasterHazard[];
}

/**
 * Lightweight snapshot of a followed animal for camera tracking and HUD display.
 */
export interface FollowTargetPose {
  activityKey:string;
  stress:number;
  id: number;
  generation: number;
  speciesId: string;
  x: number;
  y: number;
  z: number;
  heading: number;
  bodyHeightM: number;
  bodyLengthM: number;
  state: FaunaAIState;
  ageStage: FaunaAgeStage;
  hunger: number;
  thirst: number;
  energy: number;
  health: number;
}

/**
 * Ecological event categories surfaced in the clickable HUD Live Event Ticker.
 */
export type LiveEcosystemEventKind =
  | 'packHunt'
  | 'hunt'
  | 'ambush'
  | 'fish'
  | 'birth'
  | 'migration'
  | 'nest'
  | 'hatch'
  | 'bask';

/**
 * Clickable ecological event surfaced by the HUD Live Event Ticker for camera warping.
 */
export interface LiveEcosystemEvent {
  id: number;
  time: number;
  kind: LiveEcosystemEventKind;
  speciesId: string;
  targetSpeciesId?: string;
  animalId: number;
  generation: number;
  x: number;
  y: number;
  z: number;
}

/**
 * Supported natural disaster identifiers.
 */
export type DisasterType = 'volcano' | 'wildfire' | 'meteor';

/**
 * Lifecycle phase of the Cretaceous meteor impact sequence.
 */
export type MeteorPhase = 'idle' | 'approach' | 'impact' | 'shockwave' | 'aftermath';

/**
 * Active spatial hazard zone queried by fauna AI during disasters.
 */
export interface DisasterHazard {
  type: DisasterType;
  x: number;
  z: number;
  radius: number;
  lethalRadius: number;
  intensity: number;
}

/**
 * Atmospheric and camera feedback drivers produced by active disasters.
 */
export interface DisasterAtmosphereEffects {
  skyDarkening: number;
  ashDensity: number;
  flashIntensity: number;
  warmTint: number;
  cameraShake: number;
}

/**
 * Aggregated status snapshot for the disaster subsystem and HUD.
 */
export interface DisasterStats {
  activeDisaster: DisasterType | null;
  volcanoActive: boolean;
  volcanoIntensity: number;
  wildfireActive: boolean;
  burningCells: number;
  burnedCells: number;
  meteorPhase: MeteorPhase;
  meteorResetAvailable: boolean;
  randomEventsEnabled: boolean;
  cameraShakeEnabled: boolean;
  eventsTriggered: number;
}

/**
 * Structured inspection snapshot for a selected plant displayed in the info card.
 */
export interface PlantInfoCardData {
  kind: 'plant';
  plantId: number;
  speciesId: string;
  nameKey: string;
  descriptionKey: string;
  scientificName: string;
  canopyLayer: 'canopy' | 'understory' | 'ground';
  dispersalMode: DispersalMode;
  stage: PlantLifeStage;
  heightMeters: number;
  health: number;
  ageSeconds: number;
}

/**
 * Structured inspection snapshot for a selected animal displayed in the info card.
 */
export interface AnimalInfoCardData {
  kind: 'animal';
  animalId: number;
  speciesId: string;
  nameKey: string;
  descriptionKey: string;
  scientificName: string;
  isDinosaur: boolean;
  diet: FaunaDiet;
  locomotion: FaunaLocomotion;
  ageStage: FaunaAgeStage;
  state: FaunaAIState;
  activityKey?: string;
  familyStatus?: string;
  hunger: number;
  thirst: number;
  energy: number;
  health: number;
  bodyLengthM: number;
  bodyHeightM: number;
}

/**
 * Discriminated union of selectable world entity info card payloads.
 */
export type InfoCardData = PlantInfoCardData | AnimalInfoCardData;

/**
 * Real-time environmental telemetry driving procedural ambient and event audio.
 */
export interface AudioEnvironmentInput {
  realDeltaSeconds: number;
  paused: boolean;
  windStrength: number;
  rainIntensity: number;
  lightningTime: number | null;
  waterProximity: number;
  sunlightLevel: number;
  humidity: number;
  volcanoIntensity: number;
  wildfireIntensity: number;
  meteorPhase: MeteorPhase;
  nearbyAnimalCall: {
    archetype: FaunaArchetype;
    distanceNorm: number;
  } | null;
  /** Stereo pan for nearby animal calls, normalized from -1 (left) to +1 (right). */
  animalCallPan?: number;
  /** Stereo pan for volcanic rumble bed, normalized from -1 (left) to +1 (right). */
  volcanoPan?: number;
  /** Stereo pan for wildfire roar and crackles, normalized from -1 (left) to +1 (right). */
  wildfirePan?: number;
  /** Stereo pan for thunder strikes, normalized from -1 (left) to +1 (right). */
  lightningPan?: number;
  /** Whether the active camera is currently submerged below the water surface. */
  cameraUnderwater?: boolean;
}
