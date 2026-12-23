import type { ItemType } from './types.js';
import { str } from './redact.js';

const APP_NAMES = new Set([
  'youtube',
  'bbciplayer',
  'mediaplayer',
  'netflix',
  'plex',
  'primevideo',
  'amazonprimevideo',
  'spotify',
  'twitch',
  'ign',
  'itvx',
  'itv',
  'disney',
  'disneyplus',
  'crunchyroll',
  'appletv',
  'nowtv',
  'now',
  'channel4',
  'all4',
  'funimationnow',
  'vudu',
  'hulu',
  'peacock',
  'btsport',
  'tntsports',
  'skysports',
  'skygo',
  'skyticket',
  'eurosport',
  'dazn',
  'espn',
  'beinsports',
  'hayu',
  'rakutentv',
  'paramountplus',
  'my5',
  'uktvplay',
  'stvplayer',
  'redbulltv',
  'musicunlimited',
  'videounlimited',
  'internetbrowser',
  'twitter',
  'facebook',
  'tunein',
  'deezer',
  'vevo',
  'wwenetwork',
  'nflgamepass',
  'nhl',
  'mlbtv',
  'playstationvue',
  'playstationstore',
  'playstationtv',
  'livefromplaystation',
  'amazonmusic',
  'applemusic',
  'youtubetv',
  'kodi',
  'emby',
  'vimeo',
  'dailymotion',
]);

const BROADCASTERS =
  /^\s*(bt|sky|tnt|espn|eurosport|dazn|bein|fox|nbc|cbs|itv|bbc|stv|cnn|abc|nfl|nba|wwe|ufc|mlb|nhl|sport|red bull|amazon|apple|disney)\b/;

export function classifyLibrary(name: string): ItemType {
  const n = str(name).toLowerCase();
  const flat = n.replace(/[^a-z0-9]+/g, '');
  if (APP_NAMES.has(flat)) return 'App';

  const words = n.match(/[a-z0-9+]+/g) ?? [];
  if (
    words.length <= 3 &&
    /\b(tv|iplayer|radio|streaming|player|browser)\b/.test(n) &&
    !/\b(game|simulator|manager|tycoon|quest)\b/.test(n)
  ) {
    return 'App';
  }
  if (
    words.length <= 3 &&
    /\b(sport|sports|news|network|play|go|now|plus)\b/.test(n) &&
    BROADCASTERS.test(n)
  ) {
    return 'App';
  }
  if (/\b(original |digital )?(game )?soundtrack\b|\bost\b/.test(n)) return 'Soundtrack';
  if (/\bdynamic theme\b|\btheme (pack|bundle)\b|\btheme$/.test(n)) return 'Theme';
  if (
    /\bavatars?\b.*\b(pack|bundle|set|collection)\b|\b(pack|bundle|set)\b.*\bavatars?\b/.test(n)
  ) {
    return 'Avatar';
  }
  if (/\b(demo|trial|teaser)\b|\b(open |closed )?beta( test)?\b|\bplaytest\b/.test(n)) return 'Demo';
  if (/companion app|\bapp$/.test(n)) return 'App';
  if (/season pass|expansion pass|\bdlc\b|add-on|\bupgrade\b/.test(n)) return 'Add-on';
  if (/wrap-?up|art ?book|digital art|the art of|comic books?|bonus content/.test(n)) return 'Extra';
  return 'Game';
}

export function classifyTxName(name: string): string {
  const n = str(name).toLowerCase();
  if (
    /playstation ?plus|ps ?plus (essential|extra|premium|deluxe)|ps ?now|\bsubscription\b|membership/.test(
      n,
    ) &&
    !/\bpack\b|\bavatar/.test(n)
  ) {
    return 'Subscription';
  }
  if (/wallet|top-?up|funds/.test(n)) return 'Wallet top-up';
  const t = classifyLibrary(name);
  if (t !== 'Game') return t;
  if (
    /\b\d[\d,.]*\s*(?:currency|credits|coins|gems|points|v-?bucks)\b|\b(?:in-game|currency|booster|starter|ticket|outfit|skin|pack)\b|\b(?:add-?on|unlock|cosmetic|weapon|character)\s+bundle\b/.test(
      n,
    )
  ) {
    return 'In-game item / pack';
  }
  if (/season pass|expansion|episode|chapter|\bdlc\b/.test(n)) return 'Add-on';
  return '';
}
