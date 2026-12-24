import { ERA_ORDER } from '../data/eras/eraRegistry';
import type { EraId, WeatherMode } from '../data/types';

const MAX_SEED_LENGTH = 48;

const WEATHER_MODES: readonly WeatherMode[] = [
  'auto',
  'clear',
  'cloudy',
  'rain',
  'thunderstorm',
  'fog',
];

const ERA_SET: ReadonlySet<string> = new Set<string>(ERA_ORDER);
const WEATHER_SET: ReadonlySet<string> = new Set<string>(WEATHER_MODES);

/**
 * Serializable subset of world parameters encoded in shareable URL query strings.
 */
export interface ShareState {
  era: EraId;
  seed: string;
  weather: WeatherMode;
  time: number;
}

function wrapTime(value: number): number {
  const wrapped = value % 1;
  const normalized = wrapped < 0 ? wrapped + 1 : wrapped;
  return normalized >= 1 ? 0 : normalized;
}

function formatTime(value: number): string {
  const wrapped = Number.isFinite(value) ? wrapTime(value) : 0;
  const formatted = wrapped.toFixed(3);
  return formatted === '1.000' ? '0.000' : formatted;
}

/**
 * Parses shareable world parameters from a URL query string, validating each field
 * independently and falling back per-field to `defaults` on missing or invalid input.
 */
export function parseShareState(search: string, defaults: ShareState): ShareState {
  const params = new URLSearchParams(search);

  const rawEra = params.get('era');
  const era: EraId = rawEra !== null && ERA_SET.has(rawEra) ? (rawEra as EraId) : defaults.era;

  const rawWeather = params.get('weather');
  const weather: WeatherMode =
    rawWeather !== null && WEATHER_SET.has(rawWeather)
      ? (rawWeather as WeatherMode)
      : defaults.weather;

  const rawSeed = params.get('seed');
  const trimmedSeed = rawSeed !== null ? rawSeed.trim() : '';
  const seed =
    trimmedSeed.length > 0 && trimmedSeed.length <= MAX_SEED_LENGTH
      ? trimmedSeed
      : defaults.seed;

  const rawTime = params.get('time');
  let time = defaults.time;
  if (rawTime !== null && rawTime.trim() !== '') {
    const parsedTime = Number(rawTime);
    if (Number.isFinite(parsedTime)) {
      time = wrapTime(parsedTime);
    }
  } else if (Number.isFinite(defaults.time)) {
    time = wrapTime(defaults.time);
  }

  return { era, seed, weather, time };
}

/**
 * Builds a shareable URL from `href` with `era`, `seed`, `weather`, and `time`
 * (formatted to 3 decimal places) set as query parameters and any hash cleared.
 */
export function buildShareUrl(href: string, state: ShareState): string {
  const url = new URL(href);
  url.searchParams.set('era', state.era);
  url.searchParams.set('seed', state.seed);
  url.searchParams.set('weather', state.weather);
  url.searchParams.set('time', formatTime(state.time));
  url.hash = '';
  return url.toString();
}
