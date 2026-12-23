import { baseKey, collKey } from './normalize.js';

/**
 * Curated built-in PlayStation multi-game bundle / collection catalog.
 * Automatically resolves well-known bundles without requiring users to edit collections.csv!
 * Users can still add or customize bundles visually in the Review & Fix UI.
 */
const BUILTIN_COLLECTIONS_RAW: Record<string, string[]> = {
  'Yakuza Remastered Collection': ['Yakuza 3', 'Yakuza 4', 'Yakuza 5'],
  'Resident Evil Triple Pack': ['Resident Evil 4', 'Resident Evil 5', 'Resident Evil 6'],
  'Raccoon City Edition': ['Resident Evil 2', 'Resident Evil 3', 'Resident Evil Resistance'],
  'BioShock: The Collection': ['BioShock', 'BioShock 2', 'BioShock Infinite'],
  'Batman: Arkham Collection': ['Batman: Arkham Asylum', 'Batman: Arkham City', 'Batman: Arkham Knight'],
  'Batman: Return to Arkham': ['Batman: Arkham Asylum', 'Batman: Arkham City'],
  'Borderlands: The Handsome Collection': ['Borderlands 2', 'Borderlands: The Pre-Sequel'],
  'Borderlands Legendary Collection': ['Borderlands', 'Borderlands 2', 'Borderlands: The Pre-Sequel'],
  'Uncharted: The Nathan Drake Collection': [
    "Uncharted: Drake's Fortune",
    'Uncharted 2: Among Thieves',
    "Uncharted 3: Drake's Deception",
  ],
  'Uncharted: Legacy of Thieves Collection': [
    "Uncharted 4: A Thief's End",
    'Uncharted: The Lost Legacy',
  ],
  'Metro Saga Bundle': ['Metro 2033 Redux', 'Metro: Last Light Redux', 'Metro Exodus'],
  'Metro Redux': ['Metro 2033 Redux', 'Metro: Last Light Redux'],
  'Spyro Reignited Trilogy': ['Spyro the Dragon', 'Spyro 2: Ripto\'s Rage', 'Spyro: Year of the Dragon'],
  'Crash Bandicoot N. Sane Trilogy': [
    'Crash Bandicoot',
    'Crash Bandicoot 2: Cortex Strikes Back',
    'Crash Bandicoot: Warped',
  ],
  'Mafia: Trilogy': ['Mafia: Definitive Edition', 'Mafia II: Definitive Edition', 'Mafia III: Definitive Edition'],
  'Devil May Cry HD Collection': ['Devil May Cry', 'Devil May Cry 2', 'Devil May Cry 3'],
  'Dishonored: The Complete Collection': ['Dishonored', 'Dishonored 2', 'Dishonored: Death of the Outsider'],
  'Wolfenstein: Alt History Collection': [
    'Wolfenstein: The New Order',
    'Wolfenstein: The Old Blood',
    'Wolfenstein II: The New Colossus',
    'Wolfenstein: Youngblood',
  ],
  'Crysis Remastered Trilogy': ['Crysis Remastered', 'Crysis 2 Remastered', 'Crysis 3 Remastered'],
  'Tomb Raider: Definitive Survivor Trilogy': [
    'Tomb Raider',
    'Rise of the Tomb Raider',
    'Shadow of the Tomb Raider',
  ],
  'Dark Souls Trilogy': ['Dark Souls', 'Dark Souls II', 'Dark Souls III'],
  'Life is Strange Remastered Collection': ['Life is Strange', 'Life is Strange: Before the Storm'],
  'Nioh Collection': ['Nioh', 'Nioh 2'],
  'Marvel\'s Spider-Man: Miles Morales Ultimate Edition': [
    "Marvel's Spider-Man: Miles Morales",
    "Marvel's Spider-Man Remastered",
  ],
  'NARUTO SHIPPUDEN: Ultimate Ninja STORM Legacy': [
    'NARUTO SHIPPUDEN: Ultimate Ninja STORM TRILOGY',
    'NARUTO SHIPPUDEN: Ultimate Ninja STORM 4 ROAD TO BORUTO',
  ],
};

export function getBuiltinCollections(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [k, comps] of Object.entries(BUILTIN_COLLECTIONS_RAW)) {
    out[collKey(k)] = comps.map((c) => baseKey(c));
  }
  return out;
}
