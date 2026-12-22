/**
 * Centralized, i18n-safe DOM selectors for PlayStation Library, Order History, and PSNProfiles.
 * Keeping all selectors in one file allows rapid auto-updates if Sony tweaks their layout.
 */

export const LIB_SELECTORS = {
  tile: '[data-qa="collection-game-list-product"]',
  link: 'a[data-qa="collection-game-list-product#store-link"]',
  title: '[data-qa="collection-game-list-product#title"]',
  platform: '[data-qa="collection-game-list-product#platform-tags"] span',
  service: '[data-qa="collection-game-list-product#service-upsell"]',
  image: '[data-qa="collection-game-list-product#game-art#image#image"]',
  paginationNav: 'nav[data-qa="pagination"]',
  next: 'button[data-qa="pagination#next"]',
  prev: 'button[data-qa="pagination#previous"]',
  page1: 'button[data-qa="pagination#page1"]',
  pageBtns: 'nav[data-qa="pagination"] ol button[value]',
  currentPage: 'nav[data-qa="pagination"] button[aria-current="page"]',
  headerOnlineId: '[data-qa$="user-profile-details#playerName2"] .psw-player-name-text',
} as const;

export const TX_SELECTORS = {
  screenCards: '.transaction-history-screen-cards',
  card: '.transaction-history-card',
  fields: '.transaction-history-card-details-field',
  idEl: '.transaction-history-card-content-details',
  wrap: '.transaction-history-workstream-wrapper',
  expandBtn: 'button.transaction-history-card-content-button',
  endBanner: '.transaction-history-no-more-transactions, [data-qa*="no-more"]',
  errorBanner: '[role="alert"], .error-screen, [data-qa*="error"]',
} as const;

/**
 * Multilingual end-of-history & error patterns (complementing structural DOM checks).
 */
export const I18N_PATTERNS = {
  // Matches "(1-24 of 412)", "(1-24 de 412)", "(1-24 sur 412)", "(1-24 von 412)", "(412件中 1-24)", etc.
  reportedTotal: [
    /(?:of|de|sur|von|di|van|av|z)\s+([\d.,\s]+)\)/i,
    /\/\s*([\d.,]+)\)?$/,
    /\(\s*[\d.,]+\s*[-–]\s*[\d.,]+\s*[^\d)]+?([\d.,]+)\s*\)/,
  ],
  noMoreTx:
    /no more transactions|no hay m[aá]s transacciones|aucune autre transaction|keine weiteren transaktionen|nessun'altra transazione|sem mais transa[cç][oõ]es|daha fazla i[sş]lem yok|これ以上の取引はありません/i,
  siteError:
    /something went wrong|algo sali[oó] mal|une erreur s'est produite|etwas ist schiefgelaufen|qualcosa [eè] andato storto|bir [sş]eyler ters gitti|エラーが発生しました/i,
  loadMoreBtn: /^(show|load|view)\s+more$|^(ver|mostrar|cargar)\s+m[aá]s$|^(voir|charger)\s+plus$|^mehr\s+anzeigen$/i,
  walletFunding: /^(wallet\s*funding|funds?\s*added|a[nñ]adir\s*fondos|approvisionnement|guthaben|c[uü]zdan)/i,
} as const;

/**
 * Generates a 100% PII-free DOM structure diagnostic (tag names + data-qa + class prefixes only)
 * so users can safely report PlayStation UI changes without exposing game names or personal info.
 */
export function buildSafeLayoutDiagnostic(): string {
  const qaEls = [...document.querySelectorAll('[data-qa]')].slice(0, 60);
  const qaList = [...new Set(qaEls.map((el) => `${el.tagName.toLowerCase()}[data-qa="${el.getAttribute('data-qa')}"]`))];
  const txClasses = [...document.querySelectorAll('[class*="transaction-history"]')]
    .slice(0, 40)
    .map((el) => `${el.tagName.toLowerCase()}.${[...el.classList].filter((c) => c.includes('transaction')).join('.')}`);
  return JSON.stringify(
    {
      host: location.hostname,
      path: location.pathname.split('/').slice(0, 3).join('/'),
      lang: document.documentElement.lang || '',
      hasNextData: Boolean(document.getElementById('__NEXT_DATA__')),
      tileCount: document.querySelectorAll(LIB_SELECTORS.tile).length,
      txCardCount: document.querySelectorAll(TX_SELECTORS.card).length,
      dataQaSample: qaList.slice(0, 35),
      txClassSample: [...new Set(txClasses)].slice(0, 20),
    },
    null,
    2,
  );
}
