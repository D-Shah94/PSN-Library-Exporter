import type { TrophyEntry } from '@psnlx/core/lite';
import { STORAGE_KEYS, storageGet, storageSet } from '../shared/browserApi.js';

/**
 * Optional 1-click PSNProfiles trophy sync: reads visible rows directly from #gamesTable
 * on the user's open psnprofiles.com page — zero HTML saving or Python needed!
 */
export async function syncPsnpPageTrophies(): Promise<{ count: number; platinums: number }> {
  const rows = document.querySelectorAll('#gamesTable tr');
  const captured: TrophyEntry[] = [];

  rows.forEach((tr) => {
    const a = tr.querySelector('a.title');
    if (!a) return;
    const label = (a.textContent ?? '').trim();
    if (!label || /^show \d+ more/i.test(label)) return;
    const pg = tr.querySelector('.progress-bar span');
    const m = pg ? /[\d.]+/.exec(pg.textContent ?? '') : null;
    const platinum =
      tr.querySelector('img.platinum-18.earned, .icon-sprite.platinum-18.earned') !== null;
    captured.push({
      label,
      progress: m ? Number.parseFloat(m[0]!) : null,
      platinum,
    });
  });

  if (captured.length === 0) return { count: 0, platinums: 0 };

  const existing = await storageGet<TrophyEntry[]>(STORAGE_KEYS.trophies, []);
  const byLabel = new Map(existing.map((t) => [t.label.toLowerCase(), t]));
  for (const t of captured) {
    const key = t.label.toLowerCase();
    const prev = byLabel.get(key);
    if (!prev || (t.progress ?? -1) > (prev.progress ?? -1) || (t.platinum && !prev.platinum)) {
      byLabel.set(key, t);
    }
  }

  await storageSet(STORAGE_KEYS.trophies, [...byLabel.values()]);
  return {
    count: captured.length,
    platinums: captured.filter((c) => c.platinum).length,
  };
}
