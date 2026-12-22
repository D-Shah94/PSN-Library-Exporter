import { describe, expect, it } from 'vitest';
import {
  baseKey,
  cleanOrderDetails,
  classifyLibrary,
  classifyTxName,
  looseKey,
  parseAmount,
  parseDate,
  redactPii,
  safeCellText,
  splitPlatforms,
  weakKeys,
} from '../src/index.js';

describe('normalize & redact', () => {
  it('splits multi-platform strings regardless of slash, plus, or comma delimiters', () => {
    expect(splitPlatforms('PS4/PS5')).toEqual(['PS4', 'PS5']);
    expect(splitPlatforms('PS4 + PS5')).toEqual(['PS4', 'PS5']);
    expect(splitPlatforms('PS4, PS5')).toEqual(['PS4', 'PS5']);
  });

  it('normalizes global currencies including GBP, USD, TRY, EUR, CAD, AUD, JPY, BRL, PLN', () => {
    expect(parseAmount('£49.99')).toEqual(['GBP', 49.99]);
    expect(parseAmount('1.099,00 TL')).toEqual(['TRY', 1099]);
    expect(parseAmount('€19,99')).toEqual(['EUR', 19.99]);
    expect(parseAmount('CA$79.99')).toEqual(['CAD', 79.99]);
    expect(parseAmount('A$89.95')).toEqual(['AUD', 89.95]);
    expect(parseAmount('¥7,980')).toEqual(['JPY', 7980]);
    expect(parseAmount('R$ 299,90')).toEqual(['BRL', 299.9]);
    expect(parseAmount('(£9.99)')).toEqual(['GBP', -9.99]);
  });

  it('parses day-first, month-first, ISO, and long-month Order History dates cleanly', () => {
    expect(parseDate('25/11/2026', true)).toBe('2026-11-25');
    expect(parseDate('11/25/2026', false)).toBe('2026-11-25');
    expect(parseDate('2026-04-12', true)).toBe('2026-04-12');
    expect(parseDate('5 December 2026', true)).toBe('2026-12-05');
  });

  it('strips edition suffixes cleanly while keeping remake distinct', () => {
    expect(baseKey('God of War Ragnarök Digital Deluxe Edition PS4 & PS5')).toBe('godofwarragnarok');
    expect(looseKey('The Last of Us Part II Remastered')).toBe('lastofuspart2');
    expect(looseKey('Resident Evil 4 Remake')).toBe('residentevil4remake');
    expect(weakKeys('EA SPORTS FIFA 23 Standard Edition').has('fifa23')).toBe(true);
    expect(weakKeys('Jotun: Valhalla Edition').has('jotun')).toBe(true);
  });

  it('redacts emails, masked card digits, and ACCOUNT lines', () => {
    const raw = 'ACCOUNT | player@example.com | Payment Method | Mastercard (**** 4242) | DETAILS | Hades | £19.99';
    const cleaned = redactPii(raw);
    expect(cleaned).not.toContain('player@example.com');
    expect(cleaned).not.toContain('4242');
    expect(cleaned).toContain('(****)');

    const domClean = cleanOrderDetails('ACCOUNT\nuser@test.org\nPayment Method\nVisa (**** 1234)\nDETAILS\nReturnal\n£59.99');
    expect(domClean).toMatch(/^Payment Method/);
    expect(domClean).not.toContain('user@test.org');
    expect(domClean).not.toContain('1234');
  });

  it('neutralizes formula injection strings', () => {
    expect(safeCellText('=SUM(A1:A5)')).toBe("'=SUM(A1:A5)");
    expect(safeCellText('Normal Game')).toBe('Normal Game');
  });

  it('classifies games, apps, demos, soundtracks, subscriptions, and wallet top-ups', () => {
    expect(classifyLibrary('YouTube')).toBe('App');
    expect(classifyLibrary('Final Fantasy XVI Demo')).toBe('Demo');
    expect(classifyLibrary('Bloodborne Original Soundtrack')).toBe('Soundtrack');
    expect(classifyLibrary('Elden Ring')).toBe('Game');
    expect(classifyTxName('PlayStation Plus Extra: 12 Month Subscription')).toBe('Subscription');
    expect(classifyTxName('Wallet Funding')).toBe('Wallet top-up');
  });
});
