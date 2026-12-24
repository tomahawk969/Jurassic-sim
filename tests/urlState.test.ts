import { describe, expect, it } from 'vitest';
import { buildShareUrl, parseShareState, type ShareState } from '../src/core/urlState';

const DEFAULTS: ShareState = {
  era: 'jurassic',
  seed: 'jurassic-valley-001',
  weather: 'auto',
  time: 0.296,
};

describe('urlState', () => {
  it('parses valid query parameters and trims seed', () => {
    const parsed = parseShareState(
      '?era=cretaceous&seed=%20meteor-ridge-7%20&weather=thunderstorm&time=0.625',
      DEFAULTS,
    );
    expect(parsed).toEqual({
      era: 'cretaceous',
      seed: 'meteor-ridge-7',
      weather: 'thunderstorm',
      time: 0.625,
    });
  });

  it('falls back per-field when values are invalid or missing', () => {
    const tooLongSeed = 'a'.repeat(49);
    expect(
      parseShareState(
        `?era=permian&seed=${tooLongSeed}&weather=snow&time=not-a-number`,
        DEFAULTS,
      ),
    ).toEqual(DEFAULTS);

    expect(
      parseShareState('?era=triassic&seed=%20%20&weather=fog&time=', DEFAULTS),
    ).toEqual({
      era: 'triassic',
      seed: DEFAULTS.seed,
      weather: 'fog',
      time: DEFAULTS.time,
    });

    expect(parseShareState('?time=Infinity', DEFAULTS).time).toBe(DEFAULTS.time);
    expect(parseShareState('?seed=' + 'b'.repeat(48), DEFAULTS).seed).toBe(
      'b'.repeat(48),
    );
  });

  it('wraps finite time values into [0, 1)', () => {
    expect(parseShareState('?time=1.2', DEFAULTS).time).toBeCloseTo(0.2, 10);
    expect(parseShareState('?time=-0.25', DEFAULTS).time).toBeCloseTo(0.75, 10);
    expect(parseShareState('?time=1.0', DEFAULTS).time).toBe(0);
  });

  it('buildShareUrl round-trips state with 3-decimal time and drops the hash', () => {
    const state: ShareState = {
      era: 'triassic',
      seed: 'dawn-basin-42',
      weather: 'rain',
      time: 0.5126,
    };
    const built = buildShareUrl('https://example.com/sim/?foo=bar#models', state);
    const parsedUrl = new URL(built);
    expect(parsedUrl.hash).toBe('');
    expect(parsedUrl.searchParams.get('era')).toBe('triassic');
    expect(parsedUrl.searchParams.get('seed')).toBe('dawn-basin-42');
    expect(parsedUrl.searchParams.get('weather')).toBe('rain');
    expect(parsedUrl.searchParams.get('time')).toBe('0.513');
    expect(parsedUrl.searchParams.get('foo')).toBe('bar');

    expect(parseShareState(parsedUrl.search, DEFAULTS)).toEqual({
      ...state,
      time: 0.513,
    });

    const wrappedHigh = new URL(
      buildShareUrl('https://example.com/', { ...state, time: 0.9999 }),
    );
    expect(wrappedHigh.searchParams.get('time')).toBe('0.000');

    const wrappedNeg = new URL(
      buildShareUrl('https://example.com/', { ...state, time: -0.25 }),
    );
    expect(wrappedNeg.searchParams.get('time')).toBe('0.750');
  });
});
