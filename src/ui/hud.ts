import {SimulationClock} from '../core/time';
import { ERA_ORDER, getEraConfig } from '../data/eras/eraRegistry';
import type {
  CameraMode,
  CameraPresetId,
  DayPhase,
  DisasterStats,
  EraConfig,
  EraId,
  FaunaStats,
  FloraStats,
  FollowTargetPose,
  LiveEcosystemEvent,
  LocaleCode,
  QualityLevel,
  RenderStats,
  SeasonState,
  TimeScale,
  WeatherMode,
  WeatherState,
} from '../data/types';
import {
  EcosystemGraphController,
  type EcosystemSample,
} from './ecosystemGraph';
import { I18n, SUPPORTED_LOCALES } from './i18n';
import { MinimapController, type MinimapFrame } from './minimap';

export interface HudTelemetry {
  fps: number;
  renderStats: RenderStats;
  floraStats: FloraStats;
  faunaStats: FaunaStats;
  faunaVisibleCount: number;
  followTarget: FollowTargetPose | null;
  disasterStats: DisasterStats;
  meteorAllowed: boolean;
  simTimeSeconds: number;
  dayProgress: number;
  dayPhase: DayPhase;
  season: SeasonState;
  weather: WeatherState;
  waterLevel: number;
  sunlightLevel: number;
  paused: boolean;
  timeScale: TimeScale;
  qualityLevel: QualityLevel;
  cameraMode: CameraMode;
  autoOrbiting: boolean;
  cameraPosition: { x: number; y: number; z: number };
  isTouchDevice: boolean;
  seed: string;
  audioMuted: boolean;
}

export interface HudCallbacks {
  onSelectEra: (eraId: EraId) => void;
  onTogglePause: () => void;
  onSelectTimeScale: (scale: TimeScale) => void;
  onSelectQuality: (level: QualityLevel) => void;
  onSelectCameraMode: (mode: CameraMode) => void;
  onSelectCameraPreset: (preset: CameraPresetId) => void;
  onToggleAutoOrbit: () => void;
  onOpenHelp: () => void;
  onSelectWeatherMode: (mode: WeatherMode) => void;
  onFollowPrev: () => void;
  onFollowNext: () => void;
  onFollowExit: () => void;
  onApplySeed: (seed: string) => void;
  onRandomSeed: () => void;
  onTakeScreenshot: () => void;
  onShareView: () => void;
  onJumpDayPhase: (phase: DayPhase) => void;
  onScrubDayProgress: (progress: number) => void;
  onToggleMute: () => void;
  onTriggerVolcano: () => void;
  onTriggerWildfire: () => void;
  onTriggerMeteor: () => void;
  onToggleRandomDisasters: () => void;
  onToggleCameraShake: () => void;
  onResetWorld: () => void;
  onSelectLiveEvent?: (event: LiveEcosystemEvent) => void;
  onUiHiddenChange?: (hidden: boolean) => void;
}

const LIVE_EVENT_MAX_VISIBLE = 3;
const LIVE_EVENT_TTL_MS = 14000;

const QUALITY_LEVELS: readonly QualityLevel[] = ['low', 'medium', 'high'];
const TIME_SCALES: readonly TimeScale[] = [1, 10, 100];
const CAMERA_MODES: readonly CameraMode[] = ['drone', 'firstPerson', 'follow'];
const CAMERA_PRESETS: readonly CameraPresetId[] = ['overview', 'lake', 'waterfall', 'volcano', 'herd'];
const WEATHER_MODES: readonly WeatherMode[] = [
  'auto',
  'clear',
  'cloudy',
  'rain',
  'thunderstorm',
  'fog',
];
const DAY_PHASES: readonly DayPhase[] = ['dawn', 'day', 'dusk', 'night'];

const SHARE_ICON_PATH =
  'M14.5 13a2.5 2.5 0 00-1.95.94l-5.2-2.6a2.52 2.52 0 000-2.68l5.2-2.6a2.5 2.5 0 10-.9-1.79l-5.2 2.6a2.5 2.5 0 100 5.26l5.2 2.6A2.5 2.5 0 1014.5 13z';

const PLAY_ICON_PATH = 'M6 4l10 6-10 6V4z';
const PAUSE_ICON_PATH = 'M5 4h4v12H5V4zm6 0h4v12h-4V4z';
const DEBUG_ICON_PATH =
  'M3 4h14v2H3V4zm0 5h9v2H3V9zm0 5h14v2H3v-2zm11-5l3 1.5L14 12V9z';
const CAMERA_ICON_PATH =
  'M7 4l1.2-1.5h3.6L13 4h3a2 2 0 012 2v9a2 2 0 01-2 2H4a2 2 0 01-2-2V6a2 2 0 012-2h3zm3 3.5a3.5 3.5 0 100 7 3.5 3.5 0 000-7z';
const EYE_OFF_ICON_PATH =
  'M3.2 2.2L2 3.4l2.7 2.7A10.7 10.7 0 001.5 10c1.4 3 4.7 5.2 8.5 5.2 1.7 0 3.3-.4 4.7-1.2l2.1 2.1 1.2-1.2L3.2 2.2zM10 13.4c-1.9 0-3.4-1.5-3.4-3.4 0-.5.1-1 .3-1.4l1.2 1.2a1.8 1.8 0 002.1 2.1l1.2 1.2c-.4.2-.9.3-1.4.3zm0-8.6c3.8 0 7.1 2.2 8.5 5.2-.5 1.1-1.3 2.1-2.2 2.9l-1.5-1.5c.6-.4 1.1-.9 1.5-1.4-1.2-2-3.6-3.4-6.3-3.4-.7 0-1.4.1-2 .3L6.5 5.4c1.1-.4 2.3-.6 3.5-.6z';
const EYE_ON_ICON_PATH =
  'M10 4.5C5.8 4.5 2.3 7 1 10c1.3 3 4.8 5.5 9 5.5s7.7-2.5 9-5.5c-1.3-3-4.8-5.5-9-5.5zm0 8.8A3.3 3.3 0 1110 6.7a3.3 3.3 0 010 6.6zm0-5.2a1.9 1.9 0 100 3.8 1.9 1.9 0 000-3.8z';
const DISASTER_ICON_PATH =
  'M10 2.2l1.8 3.8 4.1.6-2.9 3 .7 4.2-3.7-2-3.7 2 .7-4.2-2.9-3 4.1-.6L10 2.2zM4 16h12v1.8H4V16z';
const SPEAKER_ON_ICON_PATH =
  'M3 7.5h3.2L10.5 4v12l-4.3-3.5H3v-5zm9.8-.8a5 5 0 010 6.6l1.1 1.1a6.5 6.5 0 000-8.8l-1.1 1.1zm2.2-2.2a8 8 0 010 11l1.1 1.1a9.5 9.5 0 000-13.2L15 4.5z';
const SPEAKER_MUTED_ICON_PATH =
  'M3 7.5h3.2L10.5 4v12l-4.3-3.5H3v-5zm9.5 1.1l1.1-1.1L15.5 9.4l1.9-1.9 1.1 1.1-1.9 1.9 1.9 1.9-1.1 1.1-1.9-1.9-1.9 1.9-1.1-1.1 1.9-1.9-1.9-1.9z';
const MENU_ICON_PATH =
  'M3 5h14v2H3V5zm0 4h14v2H3V9zm0 4h14v2H3v-2z';
const COMPASS_ICON_PATH =
  'M10 2a8 8 0 100 16 8 8 0 000-16zm3.8 4.2l-1.9 5.7-5.7 1.9 1.9-5.7 5.7-1.9zM10 9.1a.9.9 0 100 1.8.9.9 0 000-1.8z';

/**
 * Glassmorphic HUD controller with zero hardcoded UI strings.
 * All labels, tooltips, and placeholders reactively update on I18n changes.
 */
export class HudController {
  private readonly i18n: I18n;
  private era: EraConfig;
  private readonly callbacks: HudCallbacks;
  private readonly root: HTMLDivElement;
  private readonly chromeEl: HTMLDivElement;
  private readonly unsubscribeI18n: () => void;

  private seed: string;
  private debugVisible: boolean;
  private disasterMenuOpen = false;
  private settingsMenuOpen = false;
  private tourMenuOpen = false;
  private ecoGraphEnabled = false;
  private minimapEnabled = false;
  private uiHidden = false;
  private toastTimerId: number | null = null;
  private eraVeilHideTimerId: number | null = null;
  private transitionEra: EraConfig | null = null;
  private lastTelemetry: HudTelemetry;

  private titleEl!: HTMLHeadingElement;
  private subtitleEl!: HTMLParagraphElement;
  private eraBadgeEl!: HTMLDivElement;
  private eraLabelEl!: HTMLSpanElement;
  private eraSelectEl!: HTMLSelectElement;
  private eraOptions = new Map<EraId, HTMLOptionElement>();
  private eraPeriodEl!: HTMLSpanElement;
  private eraVeilEl!: HTMLDivElement;
  private eraVeilStatusEl!: HTMLDivElement;
  private eraVeilTitleEl!: HTMLDivElement;
  private eraVeilPeriodEl!: HTMLDivElement;
  private climateBadgeEl!: HTMLDivElement;
  private seasonStatusEl!: HTMLSpanElement;
  private dayPhaseStatusEl!: HTMLSpanElement;
  private weatherStatusEl!: HTMLSpanElement;

  private weatherLabelEl!: HTMLSpanElement;
  private weatherSelectEl!: HTMLSelectElement;
  private weatherOptions = new Map<WeatherMode, HTMLOptionElement>();

  private cameraLabelEl!: HTMLSpanElement;
  private cameraGroupEl!: HTMLDivElement;
  private cameraButtons = new Map<CameraMode, HTMLButtonElement>();

  private seedFormEl!: HTMLFormElement;
  private seedInputLabelEl!: HTMLSpanElement;
  private seedInputEl!: HTMLInputElement;
  private seedApplyBtn!: HTMLButtonElement;
  private seedRandomBtn!: HTMLButtonElement;

  private langGroupEl!: HTMLDivElement;
  private langLabelEl!: HTMLSpanElement;
  private langButtons = new Map<LocaleCode, HTMLButtonElement>();

  private qualityGroupEl!: HTMLDivElement;
  private qualityLabelEl!: HTMLSpanElement;
  private qualityButtons = new Map<QualityLevel, HTMLButtonElement>();

  private muteBtn!: HTMLButtonElement;
  private muteIconPathEl!: SVGPathElement;
  private muteLabelEl!: HTMLSpanElement;
  private shareBtn!: HTMLButtonElement;
  private shareLabelEl!: HTMLSpanElement;
  private screenshotBtn!: HTMLButtonElement;
  private screenshotLabelEl!: HTMLSpanElement;
  private hideUiBtn!: HTMLButtonElement;
  private hideUiLabelEl!: HTMLSpanElement;
  private showUiBtn!: HTMLButtonElement;
  private showUiLabelEl!: HTMLSpanElement;
  private toastEl!: HTMLDivElement;

  private studyBtn!: HTMLButtonElement;
  private galleryBtn!: HTMLButtonElement;
  private modelsBtn!: HTMLButtonElement;
  private v6StudioBtn!: HTMLButtonElement;
  private helpBtn!: HTMLButtonElement;
  private ecoGraphToggleBtn!: HTMLButtonElement;
  private ecoGraphToggleLabelEl!: HTMLSpanElement;
  private ecoGraphToggleStateEl!: HTMLSpanElement;
  private minimapToggleBtn!: HTMLButtonElement;
  private minimapToggleLabelEl!: HTMLSpanElement;
  private minimapToggleStateEl!: HTMLSpanElement;
  private debugToggleBtn!: HTMLButtonElement;
  private debugToggleLabelEl!: HTMLSpanElement;

  private tourMenuAnchorEl!: HTMLDivElement;
  private tourToggleBtn!: HTMLButtonElement;
  private tourToggleLabelEl!: HTMLSpanElement;
  private tourPopoverEl!: HTMLDivElement;
  private tourPopoverTitleEl!: HTMLDivElement;
  private tourPresetButtons = new Map<CameraPresetId, HTMLButtonElement>();
  private tourOrbitBtn!: HTMLButtonElement;
  private tourOrbitLabelEl!: HTMLSpanElement;
  private tourOrbitStateEl!: HTMLSpanElement;

  private settingsMenuAnchorEl!: HTMLDivElement;
  private settingsToggleBtn!: HTMLButtonElement;
  private settingsToggleLabelEl!: HTMLSpanElement;
  private settingsPopoverEl!: HTMLDivElement;
  private settingsPopoverTitleEl!: HTMLDivElement;
  private settingsWidgetsTitleEl!: HTMLDivElement;
  private settingsViewsTitleEl!: HTMLDivElement;

  private disasterMenuAnchorEl!: HTMLDivElement;
  private disasterToggleBtn!: HTMLButtonElement;
  private disasterToggleLabelEl!: HTMLSpanElement;
  private disasterPopoverEl!: HTMLDivElement;
  private disasterPopoverTitleEl!: HTMLDivElement;
  private disasterVolcanoBtn!: HTMLButtonElement;
  private disasterWildfireBtn!: HTMLButtonElement;
  private disasterMeteorBtn!: HTMLButtonElement;
  private disasterMeteorNoteEl!: HTMLDivElement;
  private disasterRandomBtn!: HTMLButtonElement;
  private disasterRandomLabelEl!: HTMLSpanElement;
  private disasterRandomStateEl!: HTMLSpanElement;
  private disasterShakeBtn!: HTMLButtonElement;
  private disasterShakeLabelEl!: HTMLSpanElement;
  private disasterShakeStateEl!: HTMLSpanElement;

  private bannerStackEl!: HTMLDivElement;
  private activeDisasterBannerEl!: HTMLDivElement;
  private activeDisasterTextEl!: HTMLSpanElement;
  private activeDisasterDetailEl!: HTMLSpanElement;
  private resetBannerEl!: HTMLDivElement;
  private resetBannerTitleEl!: HTMLDivElement;
  private resetBannerDescEl!: HTMLDivElement;
  private resetWorldBtn!: HTMLButtonElement;
  private flashOverlayEl!: HTMLDivElement;

  private leftStackEl!: HTMLDivElement;
  private rightStackEl!: HTMLDivElement;
  private ecoGraphMountEl!: HTMLDivElement;
  private ecosystemGraph!: EcosystemGraphController;
  private minimap!: MinimapController;
  private followPanelEl!: HTMLElement;
  private followTitleEl!: HTMLDivElement;
  private followPrevBtn!: HTMLButtonElement;
  private followNextBtn!: HTMLButtonElement;
  private followExitBtn!: HTMLButtonElement;
  private followBodyEl!: HTMLDivElement;
  private followSpeciesEl!: HTMLDivElement;
  private followBadgesEl!: HTMLDivElement;
  private followAgeBadgeEl!: HTMLSpanElement;
  private followStateBadgeEl!: HTMLSpanElement;
  private followBarsEl!: HTMLDivElement;
  private followHungerLabelEl!: HTMLSpanElement;
  private followHungerValEl!: HTMLSpanElement;
  private followHungerFillEl!: HTMLDivElement;
  private followThirstLabelEl!: HTMLSpanElement;
  private followThirstValEl!: HTMLSpanElement;
  private followThirstFillEl!: HTMLDivElement;
  private followEnergyLabelEl!: HTMLSpanElement;
  private followEnergyValEl!: HTMLSpanElement;
  private followEnergyFillEl!: HTMLDivElement;
  private stressBar!: ReturnType<typeof createFollowBarRow>;
  private followHealthLabelEl!: HTMLSpanElement;
  private followHealthValEl!: HTMLSpanElement;
  private followHealthFillEl!: HTMLDivElement;
  private followEmptyEl!: HTMLDivElement;
  private followEmptyTitleEl!: HTMLDivElement;
  private followEmptyHintEl!: HTMLDivElement;

  private debugPanelEl!: HTMLElement;
  private debugHeaderEl!: HTMLDivElement;
  private debugFpsLabelEl!: HTMLElement;
  private debugFpsValEl!: HTMLElement;
  private debugDrawCallsLabelEl!: HTMLElement;
  private debugDrawCallsValEl!: HTMLElement;
  private debugTrianglesLabelEl!: HTMLElement;
  private debugTrianglesValEl!: HTMLElement;
  private debugGeometriesLabelEl!: HTMLElement;
  private debugGeometriesValEl!: HTMLElement;
  private debugTexturesLabelEl!: HTMLElement;
  private debugTexturesValEl!: HTMLElement;
  private debugQualityLabelEl!: HTMLElement;
  private debugQualityValEl!: HTMLElement;
  private debugSimTimeLabelEl!: HTMLElement;
  private debugSimTimeValEl!: HTMLElement;
  private debugCameraModeLabelEl!: HTMLElement;
  private debugCameraModeValEl!: HTMLElement;
  private debugPositionLabelEl!: HTMLElement;
  private debugPositionValEl!: HTMLElement;
  private debugFloraTotalLabelEl!: HTMLElement;
  private debugFloraTotalValEl!: HTMLElement;
  private debugFloraVisibleLabelEl!: HTMLElement;
  private debugFloraVisibleValEl!: HTMLElement;
  private debugFloraStagesLabelEl!: HTMLElement;
  private debugFloraStagesValEl!: HTMLElement;
  private debugFaunaTotalLabelEl!: HTMLElement;
  private debugFaunaTotalValEl!: HTMLElement;
  private debugFaunaVisibleLabelEl!: HTMLElement;
  private debugFaunaVisibleValEl!: HTMLElement;
  private debugFaunaActivityLabelEl!: HTMLElement;
  private debugFaunaActivityValEl!: HTMLElement;
  private debugDayPhaseLabelEl!: HTMLElement;
  private debugDayPhaseValEl!: HTMLElement;
  private debugWeatherLabelEl!: HTMLElement;
  private debugWeatherValEl!: HTMLElement;
  private debugSeasonLabelEl!: HTMLElement;
  private debugSeasonValEl!: HTMLElement;
  private debugWaterLevelLabelEl!: HTMLElement;
  private debugWaterLevelValEl!: HTMLElement;
  private debugSunlightLabelEl!: HTMLElement;
  private debugSunlightValEl!: HTMLElement;
  private debugDisasterLabelEl!: HTMLElement;
  private debugDisasterValEl!: HTMLElement;

  private pauseBtn!: HTMLButtonElement;
  private pauseIconPathEl!: SVGPathElement;
  private pauseTextEl!: HTMLSpanElement;
  private speedGroupEl!: HTMLDivElement;
  private speedLabelEl!: HTMLSpanElement;
  private speedButtons = new Map<TimeScale, HTMLButtonElement>();
  private timeOfDayLabelEl!: HTMLSpanElement;
  private timeOfDayButtons = new Map<DayPhase, HTMLButtonElement>();
  private timeOfDaySliderEl!: HTMLInputElement;
  private isScrubbingTime = false;
  private statusPillEl!: HTMLSpanElement;

  private simTimeLabelEl!: HTMLSpanElement;
  private simTimeValueEl!: HTMLSpanElement;
  private controlHintEl!: HTMLDivElement;

  private eventTickerEl!: HTMLDivElement;
  private liveEvents: Array<{ event: LiveEcosystemEvent; addedMs: number }> = [];

  constructor(
    container: HTMLElement,
    options: {
      i18n: I18n;
      era: EraConfig;
      seed: string;
      initialTelemetry: HudTelemetry;
      callbacks: HudCallbacks;
    },
  ) {
    this.i18n = options.i18n;
    this.era = options.era;
    this.seed = options.seed;
    this.callbacks = options.callbacks;
    this.lastTelemetry = options.initialTelemetry;
    this.debugVisible = false;

    this.root = document.createElement('div');
    this.root.className = 'hud-overlay';

    this.chromeEl = document.createElement('div');
    this.chromeEl.className = 'hud-chrome';

    this.buildDom();
    container.appendChild(this.root);

    this.unsubscribeI18n = this.i18n.onChange(() => {
      this.refreshLocaleText();
      this.renderTelemetryValues();
    });

    this.refreshLocaleText();
    this.update(this.lastTelemetry);

    document.addEventListener('pointerdown', this.handleDocumentPointerDown);
    document.addEventListener('keydown', this.handleDocumentKeyDown);
  }

  private readonly handleDocumentPointerDown = (event: PointerEvent): void => {
    const target = event.target as Node | null;
    if (
      this.settingsMenuOpen &&
      !(target && this.settingsMenuAnchorEl.contains(target))
    ) {
      this.setSettingsMenuOpen(false);
    }
    if (
      this.tourMenuOpen &&
      !(target && this.tourMenuAnchorEl.contains(target))
    ) {
      this.setTourMenuOpen(false);
    }
  };

  private readonly handleDocumentKeyDown = (event: KeyboardEvent): void => {
    if (event.code === 'Escape') {
      if (this.settingsMenuOpen) {
        this.setSettingsMenuOpen(false);
      }
      if (this.tourMenuOpen) {
        this.setTourMenuOpen(false);
      }
    }
  };

  update(telemetry: HudTelemetry): void {
    this.lastTelemetry = telemetry;
    if (telemetry.seed !== this.seed) {
      this.setSeed(telemetry.seed);
    }
    this.renderTelemetryValues();
  }

  setSeed(seed: string): void {
    this.seed = seed;
    if (document.activeElement !== this.seedInputEl) {
      this.seedInputEl.value = seed;
    }
  }

  setEra(era: EraConfig): void {
    this.era = era;
    this.eraBadgeEl.dataset.era = era.id;
    this.eraSelectEl.value = era.id;
    this.eraPeriodEl.textContent = this.i18n.t(era.periodKey);
    this.eraBadgeEl.title = this.i18n.t(era.descriptionKey);
  }

  showEraTransition(era: EraConfig): void {
    if (this.eraVeilHideTimerId !== null) {
      window.clearTimeout(this.eraVeilHideTimerId);
      this.eraVeilHideTimerId = null;
    }
    this.transitionEra = era;
    this.eraVeilEl.dataset.era = era.id;
    this.refreshEraTransitionText();
    this.eraVeilEl.hidden = false;
    this.eraVeilEl.setAttribute('aria-hidden', 'false');
    this.eraSelectEl.disabled = true;
    // Flush layout so the CSS opacity transition always starts from 0.
    void this.eraVeilEl.offsetWidth;
    this.eraVeilEl.dataset.visible = 'true';
  }

  hideEraTransition(): void {
    if (this.eraVeilHideTimerId !== null) {
      window.clearTimeout(this.eraVeilHideTimerId);
      this.eraVeilHideTimerId = null;
    }
    this.eraVeilEl.dataset.visible = 'false';
    this.eraVeilEl.setAttribute('aria-hidden', 'true');
    this.eraSelectEl.disabled = false;
    this.eraVeilHideTimerId = window.setTimeout(() => {
      this.eraVeilEl.hidden = true;
      this.transitionEra = null;
      this.eraVeilHideTimerId = null;
    }, 340);
  }

  getInfoCardMount(): HTMLElement {
    return this.leftStackEl;
  }

  getEcosystemGraph(): EcosystemGraphController {
    return this.ecosystemGraph;
  }

  getMinimap(): MinimapController {
    return this.minimap;
  }

  pushEcosystemSample(sample: EcosystemSample): void {
    if (this.uiHidden) {
      return;
    }
    this.ecosystemGraph.pushSample(sample);
  }

  resetEcosystemGraph(): void {
    this.ecosystemGraph.dispose();
    this.ecosystemGraph = new EcosystemGraphController(this.ecoGraphMountEl, {
      i18n: this.i18n,
    });
    this.ecosystemGraph.setVisible(!this.uiHidden && this.ecoGraphEnabled);
  }

  updateMinimap(frame: MinimapFrame, nowMs: number): void {
    if (this.uiHidden || !this.minimapEnabled) {
      return;
    }
    this.minimap.update(frame, nowMs);
  }

  isDebugVisible(): boolean {
    return this.debugVisible;
  }

  setDebugVisible(visible: boolean): void {
    this.debugVisible = visible;
    this.debugPanelEl.hidden = !visible;
    this.debugToggleBtn.setAttribute('aria-pressed', String(visible));
    if (visible && !this.uiHidden) {
      this.renderTelemetryValues();
    }
  }

  setSettingsMenuOpen(open: boolean): void {
    this.settingsMenuOpen = open;
    this.settingsPopoverEl.hidden = !open;
    this.settingsToggleBtn.setAttribute('aria-expanded', String(open));
    this.settingsToggleBtn.setAttribute('aria-pressed', String(open));
    if (open) {
      this.setTourMenuOpen(false);
    } else {
      this.setDisasterMenuOpen(false);
    }
  }

  setTourMenuOpen(open: boolean): void {
    this.tourMenuOpen = open;
    this.tourPopoverEl.hidden = !open;
    this.tourToggleBtn.setAttribute('aria-expanded', String(open));
    this.tourToggleBtn.setAttribute('aria-pressed', String(open));
    if (open) {
      this.setSettingsMenuOpen(false);
    }
  }

  setDisasterMenuOpen(open: boolean): void {
    this.disasterMenuOpen = open;
    this.disasterPopoverEl.hidden = !open;
    this.disasterToggleBtn.setAttribute('aria-expanded', String(open));
    this.disasterToggleBtn.setAttribute('aria-pressed', String(open));
  }

  setFlashIntensity(intensity: number): void {
    const clamped = Math.max(0, Math.min(1, intensity));
    this.flashOverlayEl.style.opacity =
      clamped > 0.002 ? clamped.toFixed(3) : '0';
  }

  isUiHidden(): boolean {
    return this.uiHidden;
  }

  setUiHidden(hidden: boolean): void {
    if (this.uiHidden === hidden) {
      return;
    }
    this.uiHidden = hidden;
    if (hidden) {
      this.setDisasterMenuOpen(false);
      this.setSettingsMenuOpen(false);
      this.setTourMenuOpen(false);
    }
    this.chromeEl.hidden = hidden;
    this.showUiBtn.hidden = !hidden;
    this.hideUiBtn.setAttribute('aria-pressed', String(hidden));
    this.ecosystemGraph.setVisible(!hidden && this.ecoGraphEnabled);
    this.minimap.setVisible(!hidden && this.minimapEnabled);
    if (!hidden) {
      this.renderTelemetryValues();
    }
    this.callbacks.onUiHiddenChange?.(hidden);
  }

  toggleUiHidden(): boolean {
    const next = !this.uiHidden;
    this.setUiHidden(next);
    return next;
  }

  showToast(message: string): void {
    if (this.toastTimerId !== null) {
      window.clearTimeout(this.toastTimerId);
      this.toastTimerId = null;
    }
    this.toastEl.textContent = message;
    this.toastEl.hidden = false;
    this.toastEl.dataset.visible = 'true';
    this.toastTimerId = window.setTimeout(() => {
      this.toastEl.dataset.visible = 'false';
      this.toastEl.hidden = true;
      this.toastTimerId = null;
    }, 2600);
  }

  pushLiveEvent(event: LiveEcosystemEvent, nowMs = performance.now()): void {
    for (let i = 0; i < this.liveEvents.length; i += 1) {
      if (this.liveEvents[i].event.id === event.id) {
        return;
      }
    }
    this.liveEvents.unshift({ event, addedMs: nowMs });
    if (this.liveEvents.length > LIVE_EVENT_MAX_VISIBLE) {
      this.liveEvents.length = LIVE_EVENT_MAX_VISIBLE;
    }
    this.renderLiveEvents();
  }

  pruneLiveEvents(nowMs = performance.now()): void {
    if (this.liveEvents.length === 0) {
      return;
    }
    const prevLen = this.liveEvents.length;
    this.liveEvents = this.liveEvents.filter(
      (entry) => nowMs - entry.addedMs < LIVE_EVENT_TTL_MS,
    );
    if (this.liveEvents.length !== prevLen) {
      this.renderLiveEvents();
    }
  }

  clearLiveEvents(): void {
    if (this.liveEvents.length === 0) {
      return;
    }
    this.liveEvents = [];
    this.renderLiveEvents();
  }

  getLiveEvents(): readonly LiveEcosystemEvent[] {
    return this.liveEvents.map((entry) => entry.event);
  }

  dispose(): void {
    if (this.toastTimerId !== null) {
      window.clearTimeout(this.toastTimerId);
      this.toastTimerId = null;
    }
    if (this.eraVeilHideTimerId !== null) {
      window.clearTimeout(this.eraVeilHideTimerId);
      this.eraVeilHideTimerId = null;
    }
    document.removeEventListener('pointerdown', this.handleDocumentPointerDown);
    document.removeEventListener('keydown', this.handleDocumentKeyDown);
    this.ecosystemGraph.dispose();
    this.minimap.dispose();
    this.unsubscribeI18n();
    if (this.root.parentNode) {
      this.root.parentNode.removeChild(this.root);
    }
  }

  private buildDom(): void {
    const header = document.createElement('header');
    header.className = 'hud-header glass-panel';

    const brandGroup = document.createElement('div');
    brandGroup.className = 'hud-brand-group';

    const brand = document.createElement('div');
    brand.className = 'hud-brand';
    this.titleEl = document.createElement('h1');
    this.titleEl.className = 'hud-title';
    this.subtitleEl = document.createElement('p');
    this.subtitleEl.className = 'hud-subtitle';
    brand.append(this.titleEl, this.subtitleEl);

    this.eraBadgeEl = document.createElement('div');
    this.eraBadgeEl.className = 'hud-era-badge';
    this.eraBadgeEl.dataset.era = this.era.id;
    this.eraLabelEl = document.createElement('span');
    this.eraLabelEl.className = 'era-label';
    this.eraSelectEl = document.createElement('select');
    this.eraSelectEl.className = 'hud-select era-select';
    this.eraSelectEl.dataset.control = 'era-select';
    for (const eraId of ERA_ORDER) {
      const option = document.createElement('option');
      option.value = eraId;
      this.eraOptions.set(eraId, option);
      this.eraSelectEl.appendChild(option);
    }
    this.eraSelectEl.value = this.era.id;
    this.eraSelectEl.addEventListener('change', () => {
      const selected = this.eraSelectEl.value as EraId;
      this.callbacks.onSelectEra(selected);
    });
    this.eraPeriodEl = document.createElement('span');
    this.eraPeriodEl.className = 'era-period';
    this.eraBadgeEl.append(
      this.eraLabelEl,
      this.eraSelectEl,
      this.eraPeriodEl,
    );

    this.climateBadgeEl = document.createElement('div');
    this.climateBadgeEl.className = 'hud-climate-badge';
    this.seasonStatusEl = document.createElement('span');
    this.seasonStatusEl.className = 'climate-season';
    this.dayPhaseStatusEl = document.createElement('span');
    this.dayPhaseStatusEl.className = 'climate-day-phase';
    this.weatherStatusEl = document.createElement('span');
    this.weatherStatusEl.className = 'climate-weather';
    this.climateBadgeEl.append(
      this.seasonStatusEl,
      this.dayPhaseStatusEl,
      this.weatherStatusEl,
    );

    brandGroup.append(brand, this.eraBadgeEl, this.climateBadgeEl);

    const controlsGroup = document.createElement('div');
    controlsGroup.className = 'hud-controls-group';

    // Camera mode segmented switcher
    const cameraCluster = document.createElement('div');
    cameraCluster.className = 'control-cluster';
    this.cameraLabelEl = document.createElement('span');
    this.cameraLabelEl.className = 'control-label';
    this.cameraGroupEl = document.createElement('div');
    this.cameraGroupEl.className = 'segmented-group';
    this.cameraGroupEl.setAttribute('role', 'group');

    for (const mode of CAMERA_MODES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hud-btn';
      btn.dataset.cameraMode = mode;
      btn.addEventListener('click', () => {
        this.callbacks.onSelectCameraMode(mode);
      });
      this.cameraButtons.set(mode, btn);
      this.cameraGroupEl.appendChild(btn);
    }
    cameraCluster.append(this.cameraLabelEl, this.cameraGroupEl);

    // Seed form
    this.seedFormEl = document.createElement('form');
    this.seedFormEl.className = 'seed-form';
    this.seedInputLabelEl = document.createElement('span');
    this.seedInputLabelEl.className = 'control-label';
    this.seedInputEl = document.createElement('input');
    this.seedInputEl.type = 'text';
    this.seedInputEl.className = 'hud-input seed-input';
    this.seedInputEl.value = this.seed;
    this.seedInputEl.spellcheck = false;
    this.seedInputEl.autocomplete = 'off';
    this.seedInputEl.maxLength = 48;

    this.seedApplyBtn = document.createElement('button');
    this.seedApplyBtn.type = 'submit';
    this.seedApplyBtn.className = 'hud-btn';
    this.seedApplyBtn.dataset.action = 'apply-seed';

    this.seedRandomBtn = document.createElement('button');
    this.seedRandomBtn.type = 'button';
    this.seedRandomBtn.className = 'hud-btn';
    this.seedRandomBtn.dataset.action = 'random-seed';
    this.seedRandomBtn.addEventListener('click', () => {
      this.callbacks.onRandomSeed();
    });

    this.seedFormEl.addEventListener('submit', (event) => {
      event.preventDefault();
      const nextSeed = this.seedInputEl.value.trim();
      if (nextSeed.length > 0) {
        this.callbacks.onApplySeed(nextSeed);
      } else {
        this.seedInputEl.value = this.seed;
      }
      this.seedInputEl.blur();
    });

    this.seedFormEl.append(
      this.seedInputLabelEl,
      this.seedInputEl,
      this.seedApplyBtn,
      this.seedRandomBtn,
    );

    // Language cluster
    const langCluster = document.createElement('div');
    langCluster.className = 'control-cluster';
    this.langLabelEl = document.createElement('span');
    this.langLabelEl.className = 'control-label';
    this.langGroupEl = document.createElement('div');
    this.langGroupEl.className = 'segmented-group';
    this.langGroupEl.setAttribute('role', 'group');

    for (const locale of SUPPORTED_LOCALES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hud-btn';
      btn.lang = locale;
      btn.dataset.locale = locale;
      btn.addEventListener('click', () => {
        this.i18n.setLocale(locale);
      });
      this.langButtons.set(locale, btn);
      this.langGroupEl.appendChild(btn);
    }
    langCluster.append(this.langLabelEl, this.langGroupEl);

    // Quality cluster
    const qualityCluster = document.createElement('div');
    qualityCluster.className = 'control-cluster';
    this.qualityLabelEl = document.createElement('span');
    this.qualityLabelEl.className = 'control-label';
    this.qualityGroupEl = document.createElement('div');
    this.qualityGroupEl.className = 'segmented-group';
    this.qualityGroupEl.setAttribute('role', 'group');

    for (const level of QUALITY_LEVELS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hud-btn';
      btn.dataset.quality = level;
      btn.addEventListener('click', () => {
        this.callbacks.onSelectQuality(level);
      });
      this.qualityButtons.set(level, btn);
      this.qualityGroupEl.appendChild(btn);
    }
    qualityCluster.append(this.qualityLabelEl, this.qualityGroupEl);

    // Weather mode selector
    const weatherCluster = document.createElement('div');
    weatherCluster.className = 'control-cluster weather-cluster';
    this.weatherLabelEl = document.createElement('span');
    this.weatherLabelEl.className = 'control-label';
    this.weatherSelectEl = document.createElement('select');
    this.weatherSelectEl.className = 'hud-select';
    this.weatherSelectEl.dataset.control = 'weather-mode';
    for (const mode of WEATHER_MODES) {
      const option = document.createElement('option');
      option.value = mode;
      this.weatherOptions.set(mode, option);
      this.weatherSelectEl.appendChild(option);
    }
    this.weatherSelectEl.addEventListener('change', () => {
      const selected = this.weatherSelectEl.value as WeatherMode;
      this.callbacks.onSelectWeatherMode(selected);
    });
    weatherCluster.append(this.weatherLabelEl, this.weatherSelectEl);

    // Action buttons: Disasters menu, Screenshot, Hide UI, Debug toggle
    const actionCluster = document.createElement('div');
    actionCluster.className = 'control-cluster hud-utility-cluster';

    this.disasterMenuAnchorEl = document.createElement('div');
    this.disasterMenuAnchorEl.className = 'disaster-menu-anchor';

    this.disasterToggleBtn = document.createElement('button');
    this.disasterToggleBtn.type = 'button';
    this.disasterToggleBtn.className = 'hud-btn disaster-toggle-btn';
    this.disasterToggleBtn.dataset.action = 'toggle-disasters';
    this.disasterToggleBtn.setAttribute('aria-haspopup', 'true');
    this.disasterToggleBtn.setAttribute('aria-expanded', 'false');
    this.disasterToggleBtn.setAttribute('aria-pressed', 'false');
    this.disasterToggleBtn.setAttribute('aria-controls', 'disaster-popover');
    const disasterIcon = createSvgIcon(DISASTER_ICON_PATH);
    this.disasterToggleLabelEl = document.createElement('span');
    this.disasterToggleBtn.append(disasterIcon, this.disasterToggleLabelEl);
    this.disasterToggleBtn.addEventListener('click', () => {
      this.setDisasterMenuOpen(!this.disasterMenuOpen);
    });

    this.disasterPopoverEl = document.createElement('div');
    this.disasterPopoverEl.id = 'disaster-popover';
    this.disasterPopoverEl.className = 'disaster-popover glass-panel';
    this.disasterPopoverEl.setAttribute('role', 'region');
    this.disasterPopoverEl.hidden = true;

    this.disasterPopoverTitleEl = document.createElement('div');
    this.disasterPopoverTitleEl.className = 'disaster-popover-title';

    const triggerGroup = document.createElement('div');
    triggerGroup.className = 'disaster-trigger-group';

    this.disasterVolcanoBtn = document.createElement('button');
    this.disasterVolcanoBtn.type = 'button';
    this.disasterVolcanoBtn.className = 'hud-btn disaster-action-btn';
    this.disasterVolcanoBtn.dataset.action = 'trigger-volcano';
    this.disasterVolcanoBtn.addEventListener('click', () => {
      this.callbacks.onTriggerVolcano();
      this.setDisasterMenuOpen(false);
      this.setSettingsMenuOpen(false);
    });

    this.disasterWildfireBtn = document.createElement('button');
    this.disasterWildfireBtn.type = 'button';
    this.disasterWildfireBtn.className = 'hud-btn disaster-action-btn';
    this.disasterWildfireBtn.dataset.action = 'trigger-wildfire';
    this.disasterWildfireBtn.addEventListener('click', () => {
      this.callbacks.onTriggerWildfire();
      this.setDisasterMenuOpen(false);
      this.setSettingsMenuOpen(false);
    });

    this.disasterMeteorBtn = document.createElement('button');
    this.disasterMeteorBtn.type = 'button';
    this.disasterMeteorBtn.className =
      'hud-btn disaster-action-btn disaster-meteor-btn';
    this.disasterMeteorBtn.dataset.action = 'trigger-meteor';
    this.disasterMeteorBtn.addEventListener('click', () => {
      if (this.disasterMeteorBtn.disabled) {
        return;
      }
      this.callbacks.onTriggerMeteor();
      this.setDisasterMenuOpen(false);
      this.setSettingsMenuOpen(false);
    });

    this.disasterMeteorNoteEl = document.createElement('div');
    this.disasterMeteorNoteEl.className = 'disaster-meteor-note';

    triggerGroup.append(
      this.disasterVolcanoBtn,
      this.disasterWildfireBtn,
      this.disasterMeteorBtn,
      this.disasterMeteorNoteEl,
    );

    const divider = document.createElement('div');
    divider.className = 'disaster-divider';

    const toggleGroup = document.createElement('div');
    toggleGroup.className = 'disaster-toggle-group';

    this.disasterRandomBtn = document.createElement('button');
    this.disasterRandomBtn.type = 'button';
    this.disasterRandomBtn.className = 'hud-btn disaster-toggle-item';
    this.disasterRandomBtn.dataset.action = 'toggle-random-disasters';
    this.disasterRandomBtn.setAttribute('aria-pressed', 'false');
    this.disasterRandomLabelEl = document.createElement('span');
    this.disasterRandomStateEl = document.createElement('span');
    this.disasterRandomStateEl.className = 'disaster-toggle-state';
    this.disasterRandomBtn.append(
      this.disasterRandomLabelEl,
      this.disasterRandomStateEl,
    );
    this.disasterRandomBtn.addEventListener('click', () => {
      this.callbacks.onToggleRandomDisasters();
    });

    this.disasterShakeBtn = document.createElement('button');
    this.disasterShakeBtn.type = 'button';
    this.disasterShakeBtn.className = 'hud-btn disaster-toggle-item';
    this.disasterShakeBtn.dataset.action = 'toggle-camera-shake';
    this.disasterShakeBtn.setAttribute('aria-pressed', 'true');
    this.disasterShakeLabelEl = document.createElement('span');
    this.disasterShakeStateEl = document.createElement('span');
    this.disasterShakeStateEl.className = 'disaster-toggle-state';
    this.disasterShakeBtn.append(
      this.disasterShakeLabelEl,
      this.disasterShakeStateEl,
    );
    this.disasterShakeBtn.addEventListener('click', () => {
      this.callbacks.onToggleCameraShake();
    });

    toggleGroup.append(this.disasterRandomBtn, this.disasterShakeBtn);

    this.disasterPopoverEl.append(
      this.disasterPopoverTitleEl,
      triggerGroup,
      divider,
      toggleGroup,
    );
    this.disasterMenuAnchorEl.append(
      this.disasterToggleBtn,
      this.disasterPopoverEl,
    );

    this.muteBtn = document.createElement('button');
    this.muteBtn.type = 'button';
    this.muteBtn.className = 'hud-btn hud-mute-btn';
    this.muteBtn.dataset.action = 'toggle-mute';
    this.muteBtn.setAttribute('aria-pressed', 'false');
    const muteSvg = createSvgIcon(SPEAKER_ON_ICON_PATH);
    this.muteIconPathEl = muteSvg.querySelector('path') as SVGPathElement;
    this.muteLabelEl = document.createElement('span');
    this.muteBtn.append(muteSvg, this.muteLabelEl);
    this.muteBtn.addEventListener('click', () => {
      this.callbacks.onToggleMute();
    });

    this.shareBtn = document.createElement('button');
    this.shareBtn.type = 'button';
    this.shareBtn.className = 'hud-share-btn';
    this.shareBtn.dataset.action = 'share-view';
    const shareIcon = createSvgIcon(SHARE_ICON_PATH);
    this.shareLabelEl = document.createElement('span');
    this.shareBtn.append(shareIcon, this.shareLabelEl);
    this.shareBtn.addEventListener('click', () => {
      this.callbacks.onShareView();
    });

    this.screenshotBtn = document.createElement('button');
    this.screenshotBtn.type = 'button';
    this.screenshotBtn.className = 'hud-btn';
    this.screenshotBtn.dataset.action = 'screenshot';
    const cameraIcon = createSvgIcon(CAMERA_ICON_PATH);
    this.screenshotLabelEl = document.createElement('span');
    this.screenshotBtn.append(cameraIcon, this.screenshotLabelEl);
    this.screenshotBtn.addEventListener('click', () => {
      this.callbacks.onTakeScreenshot();
    });

    this.hideUiBtn = document.createElement('button');
    this.hideUiBtn.type = 'button';
    this.hideUiBtn.className = 'hud-btn';
    this.hideUiBtn.dataset.action = 'hide-ui';
    this.hideUiBtn.setAttribute('aria-pressed', 'false');
    const eyeOffIcon = createSvgIcon(EYE_OFF_ICON_PATH);
    this.hideUiLabelEl = document.createElement('span');
    this.hideUiBtn.append(eyeOffIcon, this.hideUiLabelEl);
    this.hideUiBtn.addEventListener('click', () => {
      this.setUiHidden(true);
    });

    this.debugToggleBtn = document.createElement('button');
    this.debugToggleBtn.type = 'button';
    this.debugToggleBtn.className = 'hud-btn';
    this.debugToggleBtn.dataset.action = 'toggle-debug';
    this.debugToggleBtn.setAttribute('aria-pressed', String(this.debugVisible));
    const debugIcon = createSvgIcon(DEBUG_ICON_PATH);
    this.debugToggleLabelEl = document.createElement('span');
    this.debugToggleBtn.append(debugIcon, this.debugToggleLabelEl);
    this.debugToggleBtn.addEventListener('click', () => {
      this.setDebugVisible(!this.debugVisible);
    });

    this.studyBtn = document.createElement('button');
    this.studyBtn.type = 'button';
    this.studyBtn.className = 'hud-btn settings-item-btn';
    this.studyBtn.onclick = () => {
      this.setSettingsMenuOpen(false);
      window.open('#ecology', '_blank', 'noopener');
    };

    this.galleryBtn = document.createElement('button');
    this.galleryBtn.type = 'button';
    this.galleryBtn.className = 'hud-btn settings-item-btn';
    this.galleryBtn.onclick = () => {
      this.setSettingsMenuOpen(false);
      window.open('#gallery', '_blank', 'noopener');
    };

    this.modelsBtn = document.createElement('button');
    this.modelsBtn.type = 'button';
    this.modelsBtn.className = 'hud-btn settings-item-btn';
    this.modelsBtn.onclick = () => {
      this.setSettingsMenuOpen(false);
      window.open('#models', '_blank', 'noopener');
    };

    this.v6StudioBtn = document.createElement('button');
    this.v6StudioBtn.type = 'button';
    this.v6StudioBtn.className = 'hud-btn settings-item-btn';
    this.v6StudioBtn.onclick = () => {
      this.setSettingsMenuOpen(false);
      window.open('#v6', '_blank', 'noopener');
    };

    this.helpBtn = document.createElement('button');
    this.helpBtn.type = 'button';
    this.helpBtn.className = 'hud-btn settings-item-btn';
    this.helpBtn.addEventListener('click', () => {
      this.setSettingsMenuOpen(false);
      this.callbacks.onOpenHelp();
    });

    // Tour / Cinematic camera presets popover
    this.tourMenuAnchorEl = document.createElement('div');
    this.tourMenuAnchorEl.className = 'disaster-menu-anchor';

    this.tourToggleBtn = document.createElement('button');
    this.tourToggleBtn.type = 'button';
    this.tourToggleBtn.className = 'hud-btn';
    this.tourToggleBtn.dataset.action = 'toggle-tour';
    this.tourToggleBtn.setAttribute('aria-haspopup', 'true');
    this.tourToggleBtn.setAttribute('aria-expanded', 'false');
    this.tourToggleBtn.setAttribute('aria-pressed', 'false');
    const tourIcon = createSvgIcon(COMPASS_ICON_PATH);
    this.tourToggleLabelEl = document.createElement('span');
    this.tourToggleBtn.append(tourIcon, this.tourToggleLabelEl);
    this.tourToggleBtn.addEventListener('click', () => {
      this.setTourMenuOpen(!this.tourMenuOpen);
    });

    this.tourPopoverEl = document.createElement('div');
    this.tourPopoverEl.className = 'tour-popover glass-panel';
    this.tourPopoverEl.setAttribute('role', 'region');
    this.tourPopoverEl.hidden = true;

    this.tourPopoverTitleEl = document.createElement('div');
    this.tourPopoverTitleEl.className = 'settings-section-title';

    const tourPresetGroup = document.createElement('div');
    tourPresetGroup.className = 'disaster-trigger-group';
    for (const preset of CAMERA_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hud-btn disaster-action-btn';
      btn.dataset.cameraPreset = preset;
      btn.addEventListener('click', () => {
        this.callbacks.onSelectCameraPreset(preset);
        this.setTourMenuOpen(false);
      });
      this.tourPresetButtons.set(preset, btn);
      tourPresetGroup.appendChild(btn);
    }

    const tourDivider = document.createElement('div');
    tourDivider.className = 'disaster-divider';

    this.tourOrbitBtn = document.createElement('button');
    this.tourOrbitBtn.type = 'button';
    this.tourOrbitBtn.className = 'hud-btn disaster-toggle-item';
    this.tourOrbitBtn.dataset.action = 'toggle-auto-orbit';
    this.tourOrbitBtn.setAttribute('aria-pressed', String(this.lastTelemetry.autoOrbiting));
    this.tourOrbitLabelEl = document.createElement('span');
    this.tourOrbitStateEl = document.createElement('span');
    this.tourOrbitStateEl.className = 'disaster-toggle-state';
    this.tourOrbitBtn.append(this.tourOrbitLabelEl, this.tourOrbitStateEl);
    this.tourOrbitBtn.addEventListener('click', () => {
      this.callbacks.onToggleAutoOrbit();
    });

    this.tourPopoverEl.append(
      this.tourPopoverTitleEl,
      tourPresetGroup,
      tourDivider,
      this.tourOrbitBtn,
    );
    this.tourMenuAnchorEl.append(this.tourToggleBtn, this.tourPopoverEl);

    // Collapsible Settings / Menu popover keeping launch HUD clean
    this.settingsMenuAnchorEl = document.createElement('div');
    this.settingsMenuAnchorEl.className = 'disaster-menu-anchor';

    this.settingsToggleBtn = document.createElement('button');
    this.settingsToggleBtn.type = 'button';
    this.settingsToggleBtn.className = 'hud-btn settings-toggle-btn';
    this.settingsToggleBtn.dataset.action = 'toggle-settings';
    this.settingsToggleBtn.setAttribute('aria-haspopup', 'true');
    this.settingsToggleBtn.setAttribute('aria-expanded', 'false');
    this.settingsToggleBtn.setAttribute('aria-pressed', 'false');
    const menuIcon = createSvgIcon(MENU_ICON_PATH);
    this.settingsToggleLabelEl = document.createElement('span');
    this.settingsToggleBtn.append(menuIcon, this.settingsToggleLabelEl);
    this.settingsToggleBtn.addEventListener('click', () => {
      this.setSettingsMenuOpen(!this.settingsMenuOpen);
    });

    this.settingsPopoverEl = document.createElement('div');
    this.settingsPopoverEl.className = 'settings-popover glass-panel';
    this.settingsPopoverEl.setAttribute('role', 'region');
    this.settingsPopoverEl.hidden = true;

    this.settingsPopoverTitleEl = document.createElement('div');
    this.settingsPopoverTitleEl.className = 'settings-popover-title';

    const worldSection = document.createElement('div');
    worldSection.className = 'settings-section';
    worldSection.append(qualityCluster, weatherCluster, this.seedFormEl);

    const divider1 = document.createElement('div');
    divider1.className = 'disaster-divider';

    this.disasterToggleBtn.classList.add('settings-item-btn');
    this.disasterMenuAnchorEl.classList.add('settings-disaster-inline');

    const widgetsSection = document.createElement('div');
    widgetsSection.className = 'settings-section';
    this.settingsWidgetsTitleEl = document.createElement('div');
    this.settingsWidgetsTitleEl.className = 'settings-section-title';

    this.ecoGraphToggleBtn = document.createElement('button');
    this.ecoGraphToggleBtn.type = 'button';
    this.ecoGraphToggleBtn.className = 'hud-btn disaster-toggle-item';
    this.ecoGraphToggleBtn.setAttribute('aria-pressed', String(this.ecoGraphEnabled));
    this.ecoGraphToggleLabelEl = document.createElement('span');
    this.ecoGraphToggleStateEl = document.createElement('span');
    this.ecoGraphToggleStateEl.className = 'disaster-toggle-state';
    this.ecoGraphToggleBtn.append(this.ecoGraphToggleLabelEl, this.ecoGraphToggleStateEl);
    this.ecoGraphToggleBtn.addEventListener('click', () => {
      this.ecoGraphEnabled = !this.ecoGraphEnabled;
      this.ecosystemGraph.setVisible(!this.uiHidden && this.ecoGraphEnabled);
      this.renderTelemetryValues();
    });

    this.minimapToggleBtn = document.createElement('button');
    this.minimapToggleBtn.type = 'button';
    this.minimapToggleBtn.className = 'hud-btn disaster-toggle-item';
    this.minimapToggleBtn.setAttribute('aria-pressed', String(this.minimapEnabled));
    this.minimapToggleLabelEl = document.createElement('span');
    this.minimapToggleStateEl = document.createElement('span');
    this.minimapToggleStateEl.className = 'disaster-toggle-state';
    this.minimapToggleBtn.append(this.minimapToggleLabelEl, this.minimapToggleStateEl);
    this.minimapToggleBtn.addEventListener('click', () => {
      this.minimapEnabled = !this.minimapEnabled;
      this.minimap.setVisible(!this.uiHidden && this.minimapEnabled);
      this.renderTelemetryValues();
    });

    widgetsSection.append(
      this.settingsWidgetsTitleEl,
      this.ecoGraphToggleBtn,
      this.minimapToggleBtn,
    );

    const divider2 = document.createElement('div');
    divider2.className = 'disaster-divider';

    const toolsGrid = document.createElement('div');
    toolsGrid.className = 'settings-tools-grid';
    this.shareBtn.addEventListener('click', () => this.setSettingsMenuOpen(false));
    this.screenshotBtn.addEventListener('click', () => this.setSettingsMenuOpen(false));
    this.hideUiBtn.addEventListener('click', () => this.setSettingsMenuOpen(false));
    toolsGrid.append(
      this.shareBtn,
      this.screenshotBtn,
      this.hideUiBtn,
      this.debugToggleBtn,
    );

    const divider3 = document.createElement('div');
    divider3.className = 'disaster-divider';

    const viewsSection = document.createElement('div');
    viewsSection.className = 'settings-section';
    this.settingsViewsTitleEl = document.createElement('div');
    this.settingsViewsTitleEl.className = 'settings-section-title';
    const viewsGrid = document.createElement('div');
    viewsGrid.className = 'settings-tools-grid';
    viewsGrid.append(
      this.studyBtn,
      this.galleryBtn,
      this.modelsBtn,
      this.v6StudioBtn,
    );
    viewsSection.append(this.settingsViewsTitleEl, viewsGrid, this.helpBtn);

    this.settingsPopoverEl.append(
      this.settingsPopoverTitleEl,
      worldSection,
      divider1,
      this.disasterMenuAnchorEl,
      divider2,
      widgetsSection,
      toolsGrid,
      divider3,
      viewsSection,
    );
    this.settingsMenuAnchorEl.append(
      this.settingsToggleBtn,
      this.settingsPopoverEl,
    );

    actionCluster.append(
      this.tourMenuAnchorEl,
      this.muteBtn,
      this.settingsMenuAnchorEl,
    );

    controlsGroup.append(
      cameraCluster,
      langCluster,
      actionCluster,
    );
    header.append(brandGroup, controlsGroup);

    // Middle region: Follow Status Panel (left) + Debug overlay (right)
    const middle = document.createElement('main');
    middle.className = 'hud-middle';

    this.followPanelEl = document.createElement('section');
    this.followPanelEl.className = 'hud-follow-panel glass-panel';
    this.followPanelEl.hidden = true;

    const followHeader = document.createElement('div');
    followHeader.className = 'follow-header';
    this.followTitleEl = document.createElement('div');
    this.followTitleEl.className = 'follow-title';

    const followActions = document.createElement('div');
    followActions.className = 'follow-actions';

    this.followPrevBtn = document.createElement('button');
    this.followPrevBtn.type = 'button';
    this.followPrevBtn.className = 'hud-btn follow-btn';
    this.followPrevBtn.dataset.action = 'follow-prev';
    this.followPrevBtn.addEventListener('click', () => {
      this.callbacks.onFollowPrev();
    });

    this.followNextBtn = document.createElement('button');
    this.followNextBtn.type = 'button';
    this.followNextBtn.className = 'hud-btn follow-btn';
    this.followNextBtn.dataset.action = 'follow-next';
    this.followNextBtn.addEventListener('click', () => {
      this.callbacks.onFollowNext();
    });

    this.followExitBtn = document.createElement('button');
    this.followExitBtn.type = 'button';
    this.followExitBtn.className = 'hud-btn follow-btn follow-btn-exit';
    this.followExitBtn.dataset.action = 'follow-exit';
    this.followExitBtn.addEventListener('click', () => {
      this.callbacks.onFollowExit();
    });

    followActions.append(
      this.followPrevBtn,
      this.followNextBtn,
      this.followExitBtn,
    );
    followHeader.append(this.followTitleEl, followActions);

    this.followBodyEl = document.createElement('div');
    this.followBodyEl.className = 'follow-body';

    this.followSpeciesEl = document.createElement('div');
    this.followSpeciesEl.className = 'follow-species';

    this.followBadgesEl = document.createElement('div');
    this.followBadgesEl.className = 'follow-badges';
    this.followAgeBadgeEl = document.createElement('span');
    this.followAgeBadgeEl.className = 'follow-badge follow-badge-age';
    this.followStateBadgeEl = document.createElement('span');
    this.followStateBadgeEl.className = 'follow-badge follow-badge-state';
    this.followBadgesEl.append(this.followAgeBadgeEl, this.followStateBadgeEl);

    this.followBarsEl = document.createElement('div');
    this.followBarsEl.className = 'follow-bars';

    const hungerBar = createFollowBarRow('hunger');
    this.followHungerLabelEl = hungerBar.label;
    this.followHungerValEl = hungerBar.value;
    this.followHungerFillEl = hungerBar.fill;

    const thirstBar = createFollowBarRow('thirst');
    this.followThirstLabelEl = thirstBar.label;
    this.followThirstValEl = thirstBar.value;
    this.followThirstFillEl = thirstBar.fill;

    const energyBar = createFollowBarRow('energy');
    this.followEnergyLabelEl = energyBar.label;
    this.followEnergyValEl = energyBar.value;
    this.followEnergyFillEl = energyBar.fill;

    const healthBar = createFollowBarRow('health');
    this.followHealthLabelEl = healthBar.label;
    this.followHealthValEl = healthBar.value;
    this.followHealthFillEl = healthBar.fill;

    this.stressBar = createFollowBarRow('stress');
    this.followBarsEl.append(
      hungerBar.row,
      thirstBar.row,
      energyBar.row,
      healthBar.row,
      this.stressBar.row,
    );
    this.followBodyEl.append(
      this.followSpeciesEl,
      this.followBadgesEl,
      this.followBarsEl,
    );

    this.followEmptyEl = document.createElement('div');
    this.followEmptyEl.className = 'follow-empty';
    this.followEmptyTitleEl = document.createElement('div');
    this.followEmptyTitleEl.className = 'follow-empty-title';
    this.followEmptyHintEl = document.createElement('div');
    this.followEmptyHintEl.className = 'follow-empty-hint';
    this.followEmptyEl.append(this.followEmptyTitleEl, this.followEmptyHintEl);

    this.followPanelEl.append(
      followHeader,
      this.followBodyEl,
      this.followEmptyEl,
    );

    this.debugPanelEl = document.createElement('aside');
    this.debugPanelEl.className = 'hud-debug glass-panel';
    this.debugPanelEl.hidden = !this.debugVisible;

    this.debugHeaderEl = document.createElement('div');
    this.debugHeaderEl.className = 'debug-header';

    const debugGrid = document.createElement('dl');
    debugGrid.className = 'debug-grid';

    const fpsRow = createDebugRow();
    this.debugFpsLabelEl = fpsRow.dt;
    this.debugFpsValEl = fpsRow.dd;

    const drawCallsRow = createDebugRow();
    this.debugDrawCallsLabelEl = drawCallsRow.dt;
    this.debugDrawCallsValEl = drawCallsRow.dd;

    const trianglesRow = createDebugRow();
    this.debugTrianglesLabelEl = trianglesRow.dt;
    this.debugTrianglesValEl = trianglesRow.dd;

    const geometriesRow = createDebugRow();
    this.debugGeometriesLabelEl = geometriesRow.dt;
    this.debugGeometriesValEl = geometriesRow.dd;

    const texturesRow = createDebugRow();
    this.debugTexturesLabelEl = texturesRow.dt;
    this.debugTexturesValEl = texturesRow.dd;

    const qualityRow = createDebugRow();
    this.debugQualityLabelEl = qualityRow.dt;
    this.debugQualityValEl = qualityRow.dd;

    const simTimeRow = createDebugRow();
    this.debugSimTimeLabelEl = simTimeRow.dt;
    this.debugSimTimeValEl = simTimeRow.dd;

    const cameraModeRow = createDebugRow();
    this.debugCameraModeLabelEl = cameraModeRow.dt;
    this.debugCameraModeValEl = cameraModeRow.dd;

    const positionRow = createDebugRow();
    this.debugPositionLabelEl = positionRow.dt;
    this.debugPositionValEl = positionRow.dd;

    const floraTotalRow = createDebugRow();
    this.debugFloraTotalLabelEl = floraTotalRow.dt;
    this.debugFloraTotalValEl = floraTotalRow.dd;

    const floraVisibleRow = createDebugRow();
    this.debugFloraVisibleLabelEl = floraVisibleRow.dt;
    this.debugFloraVisibleValEl = floraVisibleRow.dd;

    const floraStagesRow = createDebugRow();
    this.debugFloraStagesLabelEl = floraStagesRow.dt;
    this.debugFloraStagesValEl = floraStagesRow.dd;

    const faunaTotalRow = createDebugRow();
    this.debugFaunaTotalLabelEl = faunaTotalRow.dt;
    this.debugFaunaTotalValEl = faunaTotalRow.dd;

    const faunaVisibleRow = createDebugRow();
    this.debugFaunaVisibleLabelEl = faunaVisibleRow.dt;
    this.debugFaunaVisibleValEl = faunaVisibleRow.dd;

    const faunaActivityRow = createDebugRow();
    this.debugFaunaActivityLabelEl = faunaActivityRow.dt;
    this.debugFaunaActivityValEl = faunaActivityRow.dd;

    const dayPhaseRow = createDebugRow();
    this.debugDayPhaseLabelEl = dayPhaseRow.dt;
    this.debugDayPhaseValEl = dayPhaseRow.dd;

    const weatherRow = createDebugRow();
    this.debugWeatherLabelEl = weatherRow.dt;
    this.debugWeatherValEl = weatherRow.dd;

    const seasonRow = createDebugRow();
    this.debugSeasonLabelEl = seasonRow.dt;
    this.debugSeasonValEl = seasonRow.dd;

    const waterLevelRow = createDebugRow();
    this.debugWaterLevelLabelEl = waterLevelRow.dt;
    this.debugWaterLevelValEl = waterLevelRow.dd;

    const sunlightRow = createDebugRow();
    this.debugSunlightLabelEl = sunlightRow.dt;
    this.debugSunlightValEl = sunlightRow.dd;

    const disasterRow = createDebugRow();
    this.debugDisasterLabelEl = disasterRow.dt;
    this.debugDisasterValEl = disasterRow.dd;

    debugGrid.append(
      fpsRow.dt,
      fpsRow.dd,
      drawCallsRow.dt,
      drawCallsRow.dd,
      trianglesRow.dt,
      trianglesRow.dd,
      geometriesRow.dt,
      geometriesRow.dd,
      texturesRow.dt,
      texturesRow.dd,
      qualityRow.dt,
      qualityRow.dd,
      simTimeRow.dt,
      simTimeRow.dd,
      dayPhaseRow.dt,
      dayPhaseRow.dd,
      weatherRow.dt,
      weatherRow.dd,
      seasonRow.dt,
      seasonRow.dd,
      waterLevelRow.dt,
      waterLevelRow.dd,
      sunlightRow.dt,
      sunlightRow.dd,
      cameraModeRow.dt,
      cameraModeRow.dd,
      positionRow.dt,
      positionRow.dd,
      floraTotalRow.dt,
      floraTotalRow.dd,
      floraVisibleRow.dt,
      floraVisibleRow.dd,
      floraStagesRow.dt,
      floraStagesRow.dd,
      faunaTotalRow.dt,
      faunaTotalRow.dd,
      faunaVisibleRow.dt,
      faunaVisibleRow.dd,
      faunaActivityRow.dt,
      faunaActivityRow.dd,
      disasterRow.dt,
      disasterRow.dd,
    );

    this.leftStackEl = document.createElement('div');
    this.leftStackEl.className = 'hud-left-stack';
    this.ecoGraphMountEl = document.createElement('div');
    this.ecoGraphMountEl.style.display = 'contents';
    this.ecosystemGraph = new EcosystemGraphController(this.ecoGraphMountEl, {
      i18n: this.i18n,
    });
    this.leftStackEl.append(this.followPanelEl, this.ecoGraphMountEl);

    this.rightStackEl = document.createElement('div');
    this.rightStackEl.className = 'hud-right-stack';
    this.minimap = new MinimapController(this.rightStackEl, {
      i18n: this.i18n,
    });
    this.ecosystemGraph.setVisible(false);
    this.minimap.setVisible(false);

    this.debugPanelEl.append(this.debugHeaderEl, debugGrid);
    this.rightStackEl.append(this.debugPanelEl);
    middle.append(this.leftStackEl, this.rightStackEl);

    // Footer: Time controls + Sim time + Control hints
    const footer = document.createElement('footer');
    footer.className = 'hud-footer glass-panel';

    const footerTopRow = document.createElement('div');
    footerTopRow.className = 'footer-top-row';

    const timeControls = document.createElement('div');
    timeControls.className = 'footer-time-controls';

    this.pauseBtn = document.createElement('button');
    this.pauseBtn.type = 'button';
    this.pauseBtn.className = 'hud-btn hud-btn-play';
    this.pauseBtn.dataset.action = 'toggle-pause';
    const pauseSvg = createSvgIcon(PAUSE_ICON_PATH);
    this.pauseIconPathEl = pauseSvg.querySelector('path') as SVGPathElement;
    this.pauseTextEl = document.createElement('span');
    this.pauseBtn.append(pauseSvg, this.pauseTextEl);
    this.pauseBtn.addEventListener('click', () => {
      this.callbacks.onTogglePause();
    });

    const speedCluster = document.createElement('div');
    speedCluster.className = 'control-cluster';
    this.speedLabelEl = document.createElement('span');
    this.speedLabelEl.className = 'control-label';
    this.speedGroupEl = document.createElement('div');
    this.speedGroupEl.className = 'segmented-group';
    this.speedGroupEl.setAttribute('role', 'group');

    for (const scale of TIME_SCALES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hud-btn';
      btn.dataset.scale = String(scale);
      btn.addEventListener('click', () => {
        this.callbacks.onSelectTimeScale(scale);
      });
      this.speedButtons.set(scale, btn);
      this.speedGroupEl.appendChild(btn);
    }
    speedCluster.append(this.speedLabelEl, this.speedGroupEl);

    this.statusPillEl = document.createElement('span');
    this.statusPillEl.className = 'status-pill';

    const timeOfDayCluster = document.createElement('div');
    timeOfDayCluster.className = 'hud-time-of-day';
    this.timeOfDayLabelEl = document.createElement('span');
    this.timeOfDayLabelEl.className = 'control-label';
    timeOfDayCluster.appendChild(this.timeOfDayLabelEl);

    for (const phase of DAY_PHASES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'time-of-day-btn';
      btn.dataset.dayPhase = phase;
      btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('click', () => {
        this.callbacks.onJumpDayPhase(phase);
      });
      this.timeOfDayButtons.set(phase, btn);
      timeOfDayCluster.appendChild(btn);
    }

    this.timeOfDaySliderEl = document.createElement('input');
    this.timeOfDaySliderEl.type = 'range';
    this.timeOfDaySliderEl.className = 'time-of-day-slider';
    this.timeOfDaySliderEl.min = '0';
    this.timeOfDaySliderEl.max = '1';
    this.timeOfDaySliderEl.step = '0.001';
    this.timeOfDaySliderEl.value = String(this.lastTelemetry.dayProgress);
    const stopScrubbing = (): void => {
      this.isScrubbingTime = false;
    };
    this.timeOfDaySliderEl.addEventListener('pointerdown', () => {
      this.isScrubbingTime = true;
    });
    this.timeOfDaySliderEl.addEventListener('pointerup', stopScrubbing);
    this.timeOfDaySliderEl.addEventListener('pointercancel', stopScrubbing);
    this.timeOfDaySliderEl.addEventListener('change', stopScrubbing);
    this.timeOfDaySliderEl.addEventListener('blur', stopScrubbing);
    this.timeOfDaySliderEl.addEventListener('input', () => {
      this.callbacks.onScrubDayProgress(Number(this.timeOfDaySliderEl.value));
    });
    timeOfDayCluster.appendChild(this.timeOfDaySliderEl);

    timeControls.append(
      this.pauseBtn,
      speedCluster,
      timeOfDayCluster,
      this.statusPillEl,
    );

    const footerMeta = document.createElement('div');
    footerMeta.className = 'footer-meta';

    const simTimeChip = document.createElement('div');
    simTimeChip.className = 'meta-chip';
    this.simTimeLabelEl = document.createElement('span');
    this.simTimeLabelEl.className = 'meta-chip-label';
    this.simTimeValueEl = document.createElement('span');
    this.simTimeValueEl.className = 'meta-chip-value';
    simTimeChip.append(this.simTimeLabelEl, this.simTimeValueEl);

    footerMeta.appendChild(simTimeChip);
    footerTopRow.append(timeControls, footerMeta);

    this.controlHintEl = document.createElement('div');
    this.controlHintEl.className = 'footer-hints';

    // Non-intrusive disaster banners (placed between header and middle for zero overlap)
    this.bannerStackEl = document.createElement('div');
    this.bannerStackEl.className = 'hud-banner-stack';
    this.bannerStackEl.hidden = true;

    this.activeDisasterBannerEl = document.createElement('div');
    this.activeDisasterBannerEl.className = 'hud-disaster-banner glass-panel';
    this.activeDisasterBannerEl.setAttribute('role', 'status');
    this.activeDisasterBannerEl.setAttribute('aria-live', 'polite');
    this.activeDisasterBannerEl.hidden = true;
    this.activeDisasterTextEl = document.createElement('span');
    this.activeDisasterTextEl.className = 'disaster-banner-text';
    this.activeDisasterDetailEl = document.createElement('span');
    this.activeDisasterDetailEl.className = 'disaster-banner-detail';
    this.activeDisasterBannerEl.append(
      this.activeDisasterTextEl,
      this.activeDisasterDetailEl,
    );

    this.resetBannerEl = document.createElement('div');
    this.resetBannerEl.className = 'hud-reset-banner glass-panel';
    this.resetBannerEl.setAttribute('role', 'alert');
    this.resetBannerEl.hidden = true;
    const resetCopy = document.createElement('div');
    resetCopy.className = 'reset-banner-copy';
    this.resetBannerTitleEl = document.createElement('div');
    this.resetBannerTitleEl.className = 'reset-banner-title';
    this.resetBannerDescEl = document.createElement('div');
    this.resetBannerDescEl.className = 'reset-banner-desc';
    resetCopy.append(this.resetBannerTitleEl, this.resetBannerDescEl);

    this.resetWorldBtn = document.createElement('button');
    this.resetWorldBtn.type = 'button';
    this.resetWorldBtn.className = 'hud-btn reset-world-btn';
    this.resetWorldBtn.dataset.action = 'reset-world';
    this.resetWorldBtn.addEventListener('click', () => {
      this.callbacks.onResetWorld();
    });

    this.resetBannerEl.append(resetCopy, this.resetWorldBtn);
    this.bannerStackEl.append(this.activeDisasterBannerEl, this.resetBannerEl);

    this.eventTickerEl = document.createElement('div');
    this.eventTickerEl.className = 'hud-event-ticker';
    this.eventTickerEl.setAttribute('role', 'region');
    this.eventTickerEl.setAttribute('aria-live', 'polite');
    this.eventTickerEl.hidden = true;

    footer.append(footerTopRow, this.controlHintEl);
    this.chromeEl.append(
      header,
      this.bannerStackEl,
      middle,
      this.eventTickerEl,
      footer,
    );

    // Floating Show UI restore button (visible only when UI is hidden)
    this.showUiBtn = document.createElement('button');
    this.showUiBtn.type = 'button';
    this.showUiBtn.className = 'hud-btn hud-show-ui-btn glass-panel';
    this.showUiBtn.dataset.action = 'show-ui';
    this.showUiBtn.hidden = true;
    const eyeOnIcon = createSvgIcon(EYE_ON_ICON_PATH);
    this.showUiLabelEl = document.createElement('span');
    this.showUiBtn.append(eyeOnIcon, this.showUiLabelEl);
    this.showUiBtn.addEventListener('click', () => {
      this.setUiHidden(false);
    });

    // Toast notification for screenshot confirmation
    this.toastEl = document.createElement('div');
    this.toastEl.className = 'hud-toast glass-panel';
    this.toastEl.setAttribute('role', 'status');
    this.toastEl.setAttribute('aria-live', 'polite');
    this.toastEl.hidden = true;

    // Fullscreen era fade transition veil
    this.eraVeilEl = document.createElement('div');
    this.eraVeilEl.className = 'era-transition-veil';
    this.eraVeilEl.dataset.visible = 'false';
    this.eraVeilEl.dataset.era = this.era.id;
    this.eraVeilEl.setAttribute('role', 'status');
    this.eraVeilEl.setAttribute('aria-live', 'polite');
    this.eraVeilEl.setAttribute('aria-hidden', 'true');
    this.eraVeilEl.hidden = true;

    const veilCard = document.createElement('div');
    veilCard.className = 'era-veil-card';
    this.eraVeilStatusEl = document.createElement('div');
    this.eraVeilStatusEl.className = 'era-veil-status';
    this.eraVeilTitleEl = document.createElement('div');
    this.eraVeilTitleEl.className = 'era-veil-title';
    this.eraVeilPeriodEl = document.createElement('div');
    this.eraVeilPeriodEl.className = 'era-veil-period';
    veilCard.append(
      this.eraVeilStatusEl,
      this.eraVeilTitleEl,
      this.eraVeilPeriodEl,
    );
    this.eraVeilEl.appendChild(veilCard);

    // Fullscreen pointer-events-none meteor impact flash overlay
    this.flashOverlayEl = document.createElement('div');
    this.flashOverlayEl.className = 'meteor-flash-overlay';
    this.flashOverlayEl.setAttribute('aria-hidden', 'true');

    this.root.append(
      this.chromeEl,
      this.showUiBtn,
      this.toastEl,
      this.flashOverlayEl,
      this.eraVeilEl,
    );
  }

  private refreshEraTransitionText(): void {
    const target = this.transitionEra ?? this.era;
    this.eraVeilStatusEl.textContent = this.i18n.t('era.switching');
    this.eraVeilTitleEl.textContent = this.i18n.t('era.entering', {
      era: this.i18n.t(target.nameKey),
    });
    this.eraVeilPeriodEl.textContent = this.i18n.t(target.periodKey);
  }

  private refreshLocaleText(): void {
    const t = (key: string, params?: Record<string, string | number>) =>
      this.i18n.t(key, params);

    this.studyBtn.textContent = t('settings.ecologyView');
    this.galleryBtn.textContent = t('settings.galleryView');
    this.modelsBtn.textContent = t('settings.modelsView');
    this.v6StudioBtn.textContent = t('settings.v6StudioView');
    this.helpBtn.textContent = t('settings.help');

    this.settingsToggleLabelEl.textContent = t('settings.toggle');
    this.settingsToggleBtn.title = t('settings.title');
    this.settingsToggleBtn.setAttribute('aria-label', t('settings.title'));
    this.settingsPopoverTitleEl.textContent = t('settings.title');
    this.settingsPopoverEl.setAttribute('aria-label', t('settings.title'));
    this.settingsWidgetsTitleEl.textContent = t('settings.widgets');
    this.settingsViewsTitleEl.textContent = t('settings.views');
    this.ecoGraphToggleLabelEl.textContent = t('ecoGraph.title');
    this.minimapToggleLabelEl.textContent = t('minimap.title');

    this.tourToggleLabelEl.textContent = t('tour.toggle');
    this.tourToggleBtn.title = t('tour.title');
    this.tourToggleBtn.setAttribute('aria-label', t('tour.title'));
    this.tourPopoverTitleEl.textContent = t('tour.title');
    this.tourPopoverEl.setAttribute('aria-label', t('tour.title'));
    for (const [preset, btn] of this.tourPresetButtons) {
      btn.textContent = t(`tour.${preset}`);
    }
    this.tourOrbitLabelEl.textContent = t('tour.autoOrbit');

    this.titleEl.textContent = t('app.title');
    this.subtitleEl.textContent = t('app.subtitle');

    this.eraLabelEl.textContent = t('era.label');
    this.eraSelectEl.setAttribute('aria-label', t('era.label'));
    this.eraSelectEl.title = t('era.selectTooltip');
    for (const [eraId, option] of this.eraOptions) {
      const cfg = getEraConfig(eraId);
      option.textContent = t(cfg.nameKey);
    }
    this.eraSelectEl.value = this.era.id;
    this.eraBadgeEl.dataset.era = this.era.id;
    this.eraPeriodEl.textContent = t(this.era.periodKey);
    this.eraBadgeEl.title = t(this.era.descriptionKey);
    this.refreshEraTransitionText();

    this.cameraLabelEl.textContent = t('camera.label');
    this.cameraGroupEl.setAttribute('aria-label', t('camera.label'));
    const cameraTooltip = t('camera.toggleTooltip');
    this.cameraGroupEl.title = cameraTooltip;
    for (const [mode, btn] of this.cameraButtons) {
      btn.textContent = t(`camera.${mode}`);
      btn.title = cameraTooltip;
    }

    this.seedInputLabelEl.textContent = t('seed.label');
    this.seedInputEl.placeholder = t('seed.placeholder');
    this.seedInputEl.setAttribute('aria-label', t('seed.label'));
    this.seedApplyBtn.textContent = t('seed.apply');
    this.seedApplyBtn.title = t('seed.applyTooltip');
    this.seedRandomBtn.textContent = t('seed.random');
    this.seedRandomBtn.title = t('seed.randomTooltip');

    this.langLabelEl.textContent = t('language.label');
    this.langGroupEl.setAttribute('aria-label', t('language.label'));
    const activeLocale = this.i18n.getLocale();
    for (const [locale, btn] of this.langButtons) {
      btn.textContent = t(`language.${locale}`);
      btn.setAttribute('aria-pressed', String(locale === activeLocale));
    }

    this.qualityLabelEl.textContent = t('quality.label');
    this.qualityGroupEl.setAttribute('aria-label', t('quality.label'));
    for (const [level, btn] of this.qualityButtons) {
      btn.textContent = t(`quality.${level}`);
    }

    this.weatherLabelEl.textContent = t('weather.label');
    this.weatherSelectEl.setAttribute('aria-label', t('weather.label'));
    this.weatherSelectEl.title = t('weather.label');
    for (const [mode, option] of this.weatherOptions) {
      option.textContent = t(`weather.${mode}`);
    }

    this.updateMuteButton();
    this.updateToggleStates();

    this.shareLabelEl.textContent = t('share.button');
    this.shareBtn.title = t('share.tooltip');
    this.shareBtn.setAttribute('aria-label', t('share.tooltip'));

    this.screenshotLabelEl.textContent = t('screenshot.button');
    this.screenshotBtn.title = t('screenshot.tooltip');
    this.screenshotBtn.setAttribute('aria-label', t('screenshot.tooltip'));

    this.hideUiLabelEl.textContent = t('ui.hide');
    this.hideUiBtn.title = t('ui.hideTooltip');
    this.hideUiBtn.setAttribute('aria-label', t('ui.hideTooltip'));

    this.showUiLabelEl.textContent = t('ui.show');
    this.showUiBtn.title = t('ui.showTooltip');
    this.showUiBtn.setAttribute('aria-label', t('ui.showTooltip'));

    const debugTooltip = t('debug.showTooltip');
    this.debugToggleLabelEl.textContent = t('debug.toggle');
    this.debugToggleBtn.title = debugTooltip;
    this.debugToggleBtn.setAttribute('aria-label', debugTooltip);

    this.disasterToggleLabelEl.textContent = t('disaster.menuToggle');
    this.disasterToggleBtn.title = t('disaster.label');
    this.disasterToggleBtn.setAttribute('aria-label', t('disaster.label'));
    this.disasterPopoverTitleEl.textContent = t('disaster.label');
    this.disasterPopoverEl.setAttribute('aria-label', t('disaster.label'));
    this.disasterVolcanoBtn.textContent = t('disaster.volcano');
    this.disasterWildfireBtn.textContent = t('disaster.wildfire');
    this.disasterMeteorBtn.textContent = t('disaster.meteor');
    this.disasterMeteorNoteEl.textContent = t('disaster.meteorCretaceousOnly');
    this.disasterRandomLabelEl.textContent = t('disaster.randomEvents');
    this.disasterShakeLabelEl.textContent = t('disaster.cameraShake');
    this.resetBannerTitleEl.textContent = t('disaster.banner.meteorAftermath');
    this.resetBannerDescEl.textContent = t('disaster.resetDescription');
    this.resetWorldBtn.textContent = t('disaster.resetWorld');

    this.debugHeaderEl.textContent = t('debug.title');
    this.debugFpsLabelEl.textContent = t('debug.fps');
    this.debugDrawCallsLabelEl.textContent = t('debug.drawCalls');
    this.debugTrianglesLabelEl.textContent = t('debug.triangles');
    this.debugGeometriesLabelEl.textContent = t('debug.geometries');
    this.debugTexturesLabelEl.textContent = t('debug.textures');
    this.debugQualityLabelEl.textContent = t('debug.quality');
    this.debugSimTimeLabelEl.textContent = t('debug.simTime');
    this.debugCameraModeLabelEl.textContent = t('debug.cameraMode');
    this.debugPositionLabelEl.textContent = t('debug.position');
    this.debugFloraTotalLabelEl.textContent = t('debug.floraTotal');
    this.debugFloraVisibleLabelEl.textContent = t('debug.floraVisible');
    this.debugFloraStagesLabelEl.textContent = t('debug.floraStages');
    this.debugFaunaTotalLabelEl.textContent = t('debug.faunaTotal');
    this.debugFaunaVisibleLabelEl.textContent = t('debug.faunaVisible');
    this.debugFaunaActivityLabelEl.textContent = t('debug.faunaActivity');
    this.debugDayPhaseLabelEl.textContent = t('debug.dayPhase');

    this.followTitleEl.textContent = t('follow.title');
    this.followPrevBtn.textContent = t('follow.prev');
    this.followPrevBtn.setAttribute('aria-label', t('follow.prev'));
    this.followNextBtn.textContent = t('follow.next');
    this.followNextBtn.setAttribute('aria-label', t('follow.next'));
    this.followExitBtn.textContent = t('follow.exit');
    this.followExitBtn.setAttribute('aria-label', t('follow.exit'));
    this.followHungerLabelEl.textContent = t('follow.hunger');
    this.followThirstLabelEl.textContent = t('follow.thirst');
    this.followEnergyLabelEl.textContent = t('follow.energy');
    this.stressBar.label.textContent = t('study.stress');
    this.followHealthLabelEl.textContent = t('follow.health');
    this.followEmptyTitleEl.textContent = t('follow.noneSelected');
    this.followEmptyHintEl.textContent = t('follow.clickHint');
    this.debugWeatherLabelEl.textContent = t('debug.weather');
    this.debugSeasonLabelEl.textContent = t('debug.season');
    this.debugWaterLevelLabelEl.textContent = t('debug.waterLevel');
    this.debugSunlightLabelEl.textContent = t('debug.sunlight');
    this.debugDisasterLabelEl.textContent = t('debug.disaster');

    this.speedLabelEl.textContent = t('time.label');
    this.speedGroupEl.setAttribute('aria-label', t('time.label'));
    for (const [scale, btn] of this.speedButtons) {
      btn.textContent = t(`time.scale${scale}x`);
    }

    this.timeOfDayLabelEl.textContent = t('timeOfDay.label');
    for (const [phase, btn] of this.timeOfDayButtons) {
      btn.textContent = t(`timeOfDay.${phase}`);
    }
    this.timeOfDaySliderEl.title = t('timeOfDay.sliderTooltip');
    this.timeOfDaySliderEl.setAttribute('aria-label', t('timeOfDay.sliderTooltip'));

    this.simTimeLabelEl.textContent = t('time.simTime');
    this.eventTickerEl.setAttribute('aria-label', t('ticker.label'));
    this.renderLiveEvents();
  }

  private renderLiveEvents(): void {
    this.eventTickerEl.replaceChildren();
    if (this.liveEvents.length === 0) {
      this.eventTickerEl.hidden = true;
      return;
    }

    this.eventTickerEl.hidden = false;
    const warpHint = this.i18n.t('ticker.warpHint');

    for (let i = 0; i < this.liveEvents.length; i += 1) {
      const { event } = this.liveEvents[i];
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'hud-event-pill glass-panel';
      pill.dataset.eventKind = event.kind;
      pill.dataset.eventId = String(event.id);
      pill.title = warpHint;

      const dot = document.createElement('span');
      dot.className = 'event-pill-dot';
      dot.setAttribute('aria-hidden', 'true');

      const speciesName = this.i18n.t(`species.fauna.${event.speciesId}.name`);
      const text = document.createElement('span');
      text.className = 'event-pill-text';
      text.textContent = this.i18n.t(`ticker.event.${event.kind}`, {
        species: speciesName,
      });

      const warpIcon = document.createElement('span');
      warpIcon.className = 'event-pill-warp';
      warpIcon.setAttribute('aria-hidden', 'true');
      warpIcon.textContent = '↗';

      pill.append(dot, text, warpIcon);
      pill.addEventListener('click', () => {
        this.callbacks.onSelectLiveEvent?.(event);
      });
      this.eventTickerEl.appendChild(pill);
    }
  }

  private updateMuteButton(): void {
    const muted = this.lastTelemetry.audioMuted;
    const label = this.i18n.t(muted ? 'audio.unmute' : 'audio.mute');
    const tooltip = this.i18n.t(
      muted ? 'audio.mutedTooltip' : 'audio.unmutedTooltip',
    );
    this.muteBtn.setAttribute('aria-pressed', String(muted));
    this.muteBtn.setAttribute('aria-label', tooltip);
    this.muteBtn.title = tooltip;
    this.muteLabelEl.textContent = label;
    this.muteIconPathEl.setAttribute(
      'd',
      muted ? SPEAKER_MUTED_ICON_PATH : SPEAKER_ON_ICON_PATH,
    );
  }

  private updateToggleStates(): void {
    const telemetry = this.lastTelemetry;
    this.ecoGraphToggleBtn.setAttribute('aria-pressed', String(this.ecoGraphEnabled));
    this.ecoGraphToggleStateEl.textContent = this.i18n.t(
      this.ecoGraphEnabled ? 'disaster.on' : 'disaster.off',
    );
    this.minimapToggleBtn.setAttribute('aria-pressed', String(this.minimapEnabled));
    this.minimapToggleStateEl.textContent = this.i18n.t(
      this.minimapEnabled ? 'disaster.on' : 'disaster.off',
    );
    this.tourOrbitBtn.setAttribute('aria-pressed', String(telemetry.autoOrbiting));
    this.tourOrbitStateEl.textContent = this.i18n.t(
      telemetry.autoOrbiting ? 'disaster.on' : 'disaster.off',
    );
  }

  private renderTelemetryValues(): void {
    if (this.uiHidden) {
      return;
    }

    const telemetry = this.lastTelemetry;
    const activeLocale = this.i18n.getLocale();

    for (const [locale, btn] of this.langButtons) {
      btn.setAttribute('aria-pressed', String(locale === activeLocale));
    }

    for (const [mode, btn] of this.cameraButtons) {
      btn.setAttribute('aria-pressed', String(mode === telemetry.cameraMode));
    }

    for (const [level, btn] of this.qualityButtons) {
      btn.setAttribute('aria-pressed', String(level === telemetry.qualityLevel));
    }

    for (const [scale, btn] of this.speedButtons) {
      btn.setAttribute('aria-pressed', String(scale === telemetry.timeScale));
    }

    for (const [phase, btn] of this.timeOfDayButtons) {
      btn.setAttribute('aria-pressed', String(phase === telemetry.dayPhase));
    }

    if (!this.isScrubbingTime) {
      this.timeOfDaySliderEl.value = telemetry.dayProgress.toFixed(3);
    }

    if (
      document.activeElement !== this.weatherSelectEl &&
      this.weatherSelectEl.value !== telemetry.weather.mode
    ) {
      this.weatherSelectEl.value = telemetry.weather.mode;
    }

    this.updateMuteButton();
    this.updateToggleStates();

    const seasonText = this.i18n.t('season.yearFormat', {
      year: telemetry.season.yearNumber,
      season: this.i18n.t(`season.${telemetry.season.season}`),
    });
    const dayPhaseText = this.i18n.t(`dayPhase.${telemetry.dayPhase}`);
    const weatherText = this.i18n.t(`weather.${telemetry.weather.current}`);

    this.climateBadgeEl.dataset.season = telemetry.season.season;
    this.climateBadgeEl.dataset.dayPhase = telemetry.dayPhase;
    this.climateBadgeEl.dataset.weather = telemetry.weather.current;
    this.seasonStatusEl.textContent = seasonText;
    this.dayPhaseStatusEl.textContent = dayPhaseText;
    this.weatherStatusEl.textContent = weatherText;

    this.pauseBtn.setAttribute('aria-pressed', String(!telemetry.paused));
    this.pauseIconPathEl.setAttribute(
      'd',
      telemetry.paused ? PLAY_ICON_PATH : PAUSE_ICON_PATH,
    );
    this.pauseTextEl.textContent = this.i18n.t(
      telemetry.paused ? 'time.play' : 'time.pause',
    );
    this.statusPillEl.dataset.paused = String(telemetry.paused);
    this.statusPillEl.textContent = this.i18n.t(
      telemetry.paused ? 'time.pausedStatus' : 'time.runningStatus',
    );

    this.simTimeValueEl.textContent = formatSimulationDayTime(
      this.i18n,
      telemetry.simTimeSeconds,
      telemetry.dayProgress,
    );

    const hintKey = resolveHintKey(
      telemetry.cameraMode,
      telemetry.isTouchDevice,
    );
    this.controlHintEl.textContent = this.i18n.t(hintKey);

    const ds = telemetry.disasterStats;

    if (this.debugVisible) {
      this.debugFpsValEl.textContent = String(telemetry.fps);
      this.debugDrawCallsValEl.textContent = String(telemetry.renderStats.drawCalls);
      this.debugTrianglesValEl.textContent =
        telemetry.renderStats.triangles.toLocaleString(activeLocale);
      this.debugGeometriesValEl.textContent = String(
        telemetry.renderStats.geometries,
      );
      this.debugTexturesValEl.textContent = String(telemetry.renderStats.textures);
      this.debugQualityValEl.textContent = this.i18n.t(
        `quality.${telemetry.qualityLevel}`,
      );
      this.debugSimTimeValEl.textContent = this.i18n.t('debug.simTimeSeconds', {
        seconds: telemetry.simTimeSeconds.toFixed(1),
      });
      this.debugDayPhaseValEl.textContent = dayPhaseText;
      this.debugWeatherValEl.textContent = weatherText;
      this.debugSeasonValEl.textContent = seasonText;
      this.debugWaterLevelValEl.textContent = this.i18n.t(
        'debug.waterLevelMeters',
        {
          meters: telemetry.waterLevel.toFixed(2),
        },
      );
      this.debugSunlightValEl.textContent = this.i18n.t('debug.percent', {
        value: Math.round(telemetry.sunlightLevel * 100),
      });
      this.debugCameraModeValEl.textContent = this.i18n.t(
        `camera.${telemetry.cameraMode}`,
      );
      this.debugPositionValEl.textContent = this.i18n.t('debug.positionFormat', {
        x: telemetry.cameraPosition.x.toFixed(1),
        y: telemetry.cameraPosition.y.toFixed(1),
        z: telemetry.cameraPosition.z.toFixed(1),
      });
      this.debugFloraTotalValEl.textContent =
        telemetry.floraStats.totalActive.toLocaleString(activeLocale);
      this.debugFloraVisibleValEl.textContent =
        telemetry.floraStats.visibleInstances.toLocaleString(activeLocale);
      this.debugFloraStagesValEl.textContent = this.i18n.t(
        'debug.floraStageFormat',
        {
          mature: telemetry.floraStats.mature,
          saplings: telemetry.floraStats.saplings,
          old: telemetry.floraStats.old,
          seeds: telemetry.floraStats.seeds,
          dead: telemetry.floraStats.dead,
        },
      );
      this.debugFaunaTotalValEl.textContent =
        telemetry.faunaStats.totalActive.toLocaleString(activeLocale);
      this.debugFaunaVisibleValEl.textContent =
        telemetry.faunaVisibleCount.toLocaleString(activeLocale);
      this.debugFaunaActivityValEl.textContent = this.i18n.t(
        'debug.faunaActivityFormat',
        {
          grazes: telemetry.faunaStats.grazesCompleted,
          drinks: telemetry.faunaStats.drinksCompleted,
          hunts: telemetry.faunaStats.huntsCompleted,
          births: telemetry.faunaStats.births,
        },
      );

      if (ds.meteorPhase !== 'idle') {
        this.debugDisasterValEl.textContent = this.i18n.t('disaster.meteor');
      } else if (ds.wildfireActive) {
        this.debugDisasterValEl.textContent = this.i18n.t('debug.wildfireCells', {
          burning: ds.burningCells,
          burned: ds.burnedCells,
        });
      } else if (ds.volcanoActive) {
        this.debugDisasterValEl.textContent = `${this.i18n.t('disaster.volcano')} ${this.i18n.t('debug.percent', { value: Math.round(ds.volcanoIntensity * 100) })}`;
      } else {
        this.debugDisasterValEl.textContent = this.i18n.t('disaster.none');
      }
    }

    const meteorAllowed = telemetry.meteorAllowed;
    this.disasterMeteorBtn.disabled = !meteorAllowed;
    this.disasterMeteorBtn.title = meteorAllowed
      ? this.i18n.t('disaster.meteor')
      : this.i18n.t('disaster.meteorCretaceousOnly');
    this.disasterMeteorNoteEl.hidden = meteorAllowed;

    this.disasterRandomBtn.setAttribute(
      'aria-pressed',
      String(ds.randomEventsEnabled),
    );
    this.disasterRandomStateEl.textContent = this.i18n.t(
      ds.randomEventsEnabled ? 'disaster.on' : 'disaster.off',
    );
    this.disasterShakeBtn.setAttribute(
      'aria-pressed',
      String(ds.cameraShakeEnabled),
    );
    this.disasterShakeStateEl.textContent = this.i18n.t(
      ds.cameraShakeEnabled ? 'disaster.on' : 'disaster.off',
    );

    const showResetBanner = ds.meteorResetAvailable;
    let activeBannerKey: string | null = null;
    let activeBannerKind: string = '';
    if (!showResetBanner) {
      if (ds.meteorPhase === 'approach') {
        activeBannerKey = 'disaster.banner.meteorApproach';
        activeBannerKind = 'meteor';
      } else if (
        ds.meteorPhase === 'impact' ||
        ds.meteorPhase === 'shockwave'
      ) {
        activeBannerKey = 'disaster.banner.meteorImpact';
        activeBannerKind = 'meteor';
      } else if (ds.meteorPhase === 'aftermath') {
        activeBannerKey = 'disaster.banner.meteorAftermath';
        activeBannerKind = 'meteor';
      } else if (ds.activeDisaster === 'wildfire' || ds.wildfireActive) {
        activeBannerKey = 'disaster.banner.wildfire';
        activeBannerKind = 'wildfire';
      } else if (ds.activeDisaster === 'volcano' || ds.volcanoActive) {
        activeBannerKey = 'disaster.banner.volcano';
        activeBannerKind = 'volcano';
      }
    }

    const showActiveBanner = activeBannerKey !== null;
    this.activeDisasterBannerEl.hidden = !showActiveBanner;
    this.resetBannerEl.hidden = !showResetBanner;
    this.bannerStackEl.hidden = !showActiveBanner && !showResetBanner;

    if (showActiveBanner && activeBannerKey) {
      this.activeDisasterBannerEl.dataset.disaster = activeBannerKind;
      this.activeDisasterTextEl.textContent = this.i18n.t(activeBannerKey);
      if (
        activeBannerKind === 'wildfire' &&
        ds.wildfireActive &&
        ds.burningCells > 0
      ) {
        this.activeDisasterDetailEl.hidden = false;
        this.activeDisasterDetailEl.textContent = this.i18n.t(
          'debug.wildfireCells',
          {
            burning: ds.burningCells,
            burned: ds.burnedCells,
          },
        );
      } else {
        this.activeDisasterDetailEl.hidden = true;
      }
    }

    const isFollowMode = telemetry.cameraMode === 'follow';
    this.followPanelEl.hidden = !isFollowMode;
    if (isFollowMode) {
      const target = telemetry.followTarget;
      const hasTarget = target !== null;
      this.followBodyEl.hidden = !hasTarget;
      this.followEmptyEl.hidden = hasTarget;
      if (target) {
        this.followSpeciesEl.textContent = this.i18n.t(
          `species.fauna.${target.speciesId}.name`,
        );
        this.followSpeciesEl.title = this.i18n.t(
          `species.fauna.${target.speciesId}.description`,
        );
        this.followAgeBadgeEl.textContent = this.i18n.t(
          `ageStage.${target.ageStage}`,
        );
        this.followStateBadgeEl.textContent = this.i18n.t(
          target.activityKey,
        );
        this.followStateBadgeEl.dataset.state = target.state;

        updateFollowBar(
          this.followHungerFillEl,
          this.followHungerValEl,
          target.hunger,
          true,
          this.i18n,
        );
        updateFollowBar(
          this.followThirstFillEl,
          this.followThirstValEl,
          target.thirst,
          true,
          this.i18n,
        );
        updateFollowBar(
          this.followEnergyFillEl,
          this.followEnergyValEl,
          target.energy,
          false,
          this.i18n,
        );
        updateFollowBar(this.stressBar.fill, this.stressBar.value, target.stress, true, this.i18n);
        updateFollowBar(
          this.followHealthFillEl,
          this.followHealthValEl,
          target.health,
          false,
          this.i18n,
        );
      }
    }
  }
}

function resolveHintKey(mode: CameraMode, isTouch: boolean): string {
  if (mode === 'drone') {
    return isTouch ? 'hints.droneTouch' : 'hints.droneDesktop';
  }
  if (mode === 'follow') {
    return isTouch ? 'hint.followTouch' : 'hint.followDesktop';
  }
  return isTouch ? 'hints.firstPersonTouch' : 'hints.firstPersonDesktop';
}

function createFollowBarRow(metric: string): {
  row: HTMLDivElement;
  label: HTMLSpanElement;
  value: HTMLSpanElement;
  fill: HTMLDivElement;
} {
  const row = document.createElement('div');
  row.className = 'follow-bar-row';
  row.dataset.metric = metric;

  const label = document.createElement('span');
  label.className = 'follow-bar-label';

  const track = document.createElement('div');
  track.className = 'follow-bar-track';

  const fill = document.createElement('div');
  fill.className = 'follow-bar-fill';
  track.appendChild(fill);

  const value = document.createElement('span');
  value.className = 'follow-bar-value';

  row.append(label, track, value);
  return { row, label, value, fill };
}

function updateFollowBar(
  fillEl: HTMLDivElement,
  valueEl: HTMLSpanElement,
  rawValue: number,
  highIsUrgent: boolean,
  i18n: I18n,
): void {
  const clamped = Math.max(0, Math.min(1, rawValue));
  const percent = Math.round(clamped * 100);
  fillEl.style.width = `${percent}%`;
  valueEl.textContent = i18n.t('debug.percent', { value: percent });

  if (highIsUrgent) {
    fillEl.dataset.tone =
      clamped >= 0.7 ? 'alert' : clamped >= 0.4 ? 'warn' : 'ok';
  } else {
    fillEl.dataset.tone =
      clamped <= 0.3 ? 'alert' : clamped <= 0.6 ? 'warn' : 'ok';
  }
}

function createDebugRow(): { dt: HTMLElement; dd: HTMLElement } {
  const dt = document.createElement('dt');
  const dd = document.createElement('dd');
  return { dt, dd };
}

function createSvgIcon(pathData: string): SVGSVGElement {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('hud-icon');

  const path = document.createElementNS(svgNS, 'path');
  path.setAttribute('d', pathData);
  svg.appendChild(path);
  return svg;
}

function formatSimulationDayTime(
  i18n: I18n,
  simTimeSeconds: number,
  dayProgress: number,
): string {
  const dayDurationSeconds = SimulationClock.DAY_DURATION_SECONDS;
  const initialMorningOffset = dayDurationSeconds * SimulationClock.FOREST_START;
  const day =
    Math.floor((simTimeSeconds + initialMorningOffset) / dayDurationSeconds) + 1;
  const totalMinutes = Math.floor(dayProgress * 24 * 60) % (24 * 60);
  const hours = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
  const minutes = String(totalMinutes % 60).padStart(2, '0');

  return i18n.t('time.dayFormat', {
    day,
    time: `${hours}:${minutes}`,
  });
}
