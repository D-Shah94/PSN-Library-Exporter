import { acctLabel, regionFromUrl } from '@psnlx/core/lite';
import {
  extApi,
  STORAGE_KEYS,
  storageGet,
  type PanelToContentMessage,
  type StoredScanSummary,
} from '../shared/browserApi.js';
import {
  buildSafeLayoutDiagnostic,
  LIB_SELECTORS,
  ORDER_DETAILS_SELECTORS,
  ORDER_HISTORY_SELECTORS,
  TX_SELECTORS,
} from '../shared/selectors.js';
import { createOverlayHud } from './overlayUi.js';
import {
  COMMON_PSN_REGIONS,
  LibraryScraper,
  readOwnIdentity,
  rememberIdentity,
  resolveLibraryIdentity,
  setAccountRegionOverride,
} from './libraryScraper.js';
import { TransactionScraper } from './txScraper.js';
import { captureSingleOrderDetails, OrderHistoryScraper } from './orderHistoryScraper.js';
import { syncPsnpPageTrophies } from './psnpScraper.js';

const inFrame = (() => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
})();

function openDashboard() {
  void extApi.runtime.sendMessage({ type: 'PSNLX_OPEN_DASHBOARD' });
}

function openStore() {
  void extApi.runtime.sendMessage({ type: 'PSNLX_OPEN_STORE' });
}

function readFirstTileRegion(): string {
  const link = document.querySelector(`${LIB_SELECTORS.tile} ${LIB_SELECTORS.link}`);
  const href = link?.getAttribute('href') ?? '';
  return href ? regionFromUrl(href) : '';
}

if (location.hostname === 'library.playstation.com' && !inFrame) {
  let scraper: LibraryScraper;
  let manualRegion = '';
  let lastAccountSeen = '';

  const hud = createOverlayHud({
    title: 'PSNLX Library',
    subtitle: 'Local-first · Zero passwords',
    startCollapsedOnMobile: true,
    onHeaderDashboard: openDashboard,
    regionPicker: {
      regions: COMMON_PSN_REGIONS,
      onChange: (reg) => {
        manualRegion = reg;
        const own = readOwnIdentity();
        void setAccountRegionOverride(own.account, reg).then(() => void refreshBanner());
      },
    },
    buttons: [
      {
        id: 'quick',
        label: '⚡ Quick Sync',
        variant: 'primary',
        title: 'Grab newly added games in seconds',
        onClick: () => void scraper.run({ quick: true, regionOverride: manualRegion || undefined }),
      },
      {
        id: 'full',
        label: '▶ Full Scan',
        variant: 'secondary',
        title: 'Scan every page (resumes from checkpoint)',
        onClick: () => void scraper.run({ quick: false, regionOverride: manualRegion || undefined }),
      },
      {
        id: 'pause',
        label: '⏸',
        variant: 'secondary',
        title: 'Pause / Resume',
        onClick: () => {
          if (!scraper.running) return;
          scraper.paused = !scraper.paused;
          hud.setButtonLabel('pause', scraper.paused ? '▶' : '⏸');
        },
      },
      {
        id: 'stop',
        label: '⏹',
        variant: 'danger',
        title: 'Stop scan (keeps captured games)',
        onClick: () => {
          scraper.stopRequested = true;
          scraper.paused = false;
        },
      },
      {
        id: 'dash',
        label: '📊 Dashboard',
        variant: 'secondary',
        title: 'Open your interactive library & Excel exporter',
        onClick: openDashboard,
      },
    ],
  });

  scraper = new LibraryScraper({
    onStatus: (msg, prog) => {
      hud.setStatus(msg);
      hud.setProgress(prog);
    },
    onIdentity: (label) => hud.setIdentity(label),
  });

  const refreshBanner = async () => {
    const id = await resolveLibraryIdentity(readFirstTileRegion(), manualRegion || undefined);
    if (id.account && id.account !== lastAccountSeen) {
      // Account switched in this tab — clear any prior tab-local manual override
      if (lastAccountSeen) manualRegion = '';
      lastAccountSeen = id.account;
    }
    if (id.region || id.account) {
      if (id.account) await rememberIdentity(id);
      hud.setIdentity(acctLabel(id.region, id.account) || id.region);
      hud.setRegion(
        id.region,
        id.regionSource === 'locale'
          ? 'Region guessed from browser locale — change dropdown if this account is from another country.'
          : '',
      );
      const scans = await storageGet<Record<string, StoredScanSummary>>(STORAGE_KEYS.scans, {});
      const libScan = scans[`lib|${id.region}|${id.account}|recently-purchased`];
      hud.setButtonLabel('quick', libScan && libScan.rows > 0 ? '⚡ Quick Sync' : '▶ Start First Scan');
      const tx = scans[`tx|${id.region}|${id.account}|`];
      hud.setSub(
        tx
          ? `Transactions: ${tx.rows} captured${tx.complete ? ' ✓' : ' (partial)'}`
          : 'Prices: open Profile Menu → Transaction History (not Order History).',
      );
    }
  };
  void refreshBanner();
  setInterval(() => {
    if (!document.hidden) void refreshBanner();
  }, 3000);

  window.addEventListener('beforeunload', (e) => {
    if (scraper.running) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  extApi.runtime.onMessage.addListener((msg: PanelToContentMessage, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return false;
    if (msg.type === 'PSNLX_PING') {
      sendResponse({ page: 'library', running: scraper.running, identity: readOwnIdentity() });
      return false;
    }
    if (msg.type === 'PSNLX_DIAGNOSTIC') {
      sendResponse({ diagnostic: buildSafeLayoutDiagnostic() });
      return false;
    }
    if (msg.type === 'PSNLX_START_LIB') {
      hud.setCollapsed(false);
      void scraper.run({ quick: msg.quick, regionOverride: manualRegion || undefined });
      sendResponse({ started: true });
      return false;
    }
    if (msg.type === 'PSNLX_PAUSE_TOGGLE') {
      scraper.paused = !scraper.paused;
      hud.setButtonLabel('pause', scraper.paused ? '▶' : '⏸');
      sendResponse({ paused: scraper.paused });
      return false;
    }
    if (msg.type === 'PSNLX_STOP') {
      scraper.stopRequested = true;
      scraper.paused = false;
      sendResponse({ stopped: true });
      return false;
    }
    return false;
  });
} else if (location.hostname === 'store.playstation.com' && !inFrame) {
  // Share PSN Online ID & region from PlayStation Store so the Transaction History iframe always sees it!
  // Intentionally ignores PSNLX_START_TX so the embedded checkout.playstation.com iframe receives it.
  const shareStoreIdentity = () => {
    if (document.hidden) return;
    const id = readOwnIdentity();
    if (id.account) void rememberIdentity(id);
  };
  shareStoreIdentity();
  setInterval(shareStoreIdentity, 2500);
} else if (location.hostname === 'checkout.playstation.com') {
  if (!inFrame) {
    setInterval(() => {
      if (document.hidden) return;
      const id = readOwnIdentity();
      if (id.account) void rememberIdentity(id);
    }, 2500);
  }

  let mountedMode: '' | 'tx' | 'order-history' | 'order-details' = '';

  const mountTxDrawer = () => {
    mountedMode = 'tx';
    let txScraper: TransactionScraper;
    let manualRegion = '';

    const hud = createOverlayHud({
      title: 'PSNLX Transactions',
      subtitle: 'PII-redacted · Local-only',
      startCollapsedOnMobile: false,
      onHeaderDashboard: openDashboard,
      regionPicker: {
        regions: COMMON_PSN_REGIONS,
        onChange: (reg) => {
          manualRegion = reg;
          void txScraper.resolveContext(reg).then((ctx) => {
            hud.setIdentity(acctLabel(ctx.region, ctx.account) || ctx.region);
            hud.setRegion(ctx.region, '');
            if (ctx.account) void setAccountRegionOverride(ctx.account, ctx.region);
          });
        },
      },
      buttons: [
        {
          id: 'quick',
          label: '⚡ Quick Sync',
          variant: 'primary',
          title: 'Capture new transactions until catching up to previous scan',
          onClick: () =>
            void txScraper.run({ quick: true, expandPaid: true, regionOverride: manualRegion || undefined }),
        },
        {
          id: 'full',
          label: '▶ Full History',
          variant: 'secondary',
          title: 'Scroll entire history and read itemized prices',
          onClick: () =>
            void txScraper.run({ quick: false, expandPaid: true, regionOverride: manualRegion || undefined }),
        },
        {
          id: 'pause',
          label: '⏸',
          variant: 'secondary',
          onClick: () => {
            if (!txScraper.running) return;
            txScraper.paused = !txScraper.paused;
            hud.setButtonLabel('pause', txScraper.paused ? '▶' : '⏸');
          },
        },
        {
          id: 'stop',
          label: '⏹',
          variant: 'danger',
          onClick: () => {
            txScraper.stopRequested = true;
            txScraper.paused = false;
          },
        },
        {
          id: 'dash',
          label: '📊 Dashboard',
          variant: 'secondary',
          onClick: openDashboard,
        },
      ],
    });

    txScraper = new TransactionScraper({
      onStatus: (msg, prog) => {
        hud.setStatus(msg);
        hud.setProgress(prog);
      },
      onIdentity: (label) => hud.setIdentity(label),
    });

    const refreshTxHud = async () => {
      const ctx = await txScraper.resolveContext(manualRegion || undefined);
      if (ctx.region || ctx.account) {
        hud.setIdentity(acctLabel(ctx.region, ctx.account) || ctx.region);
        hud.setRegion(
          ctx.region,
          ctx.regionSource === 'locale'
            ? 'Region guessed from browser locale — change dropdown if needed.'
            : '',
        );
      }
      const narrow = txScraper.detectNarrowDateFilter();
      hud.setSub(
        narrow
          ? `⚠️ Filter is set to "${narrow}" — tap it above to pick a wider date range for full history.`
          : '',
      );
    };
    void refreshTxHud();
    setInterval(() => {
      if (!document.hidden) void refreshTxHud();
    }, 2500);

    window.addEventListener('beforeunload', (e) => {
      if (txScraper.running) {
        e.preventDefault();
        e.returnValue = '';
      }
    });

    extApi.runtime.onMessage.addListener((msg: PanelToContentMessage, _sender, sendResponse) => {
      if (!msg || typeof msg !== 'object') return false;
      if (msg.type === 'PSNLX_PING') {
        sendResponse({ page: 'transactions', running: txScraper.running });
        return false;
      }
      if (msg.type === 'PSNLX_DIAGNOSTIC') {
        sendResponse({ diagnostic: buildSafeLayoutDiagnostic() });
        return false;
      }
      if (msg.type === 'PSNLX_START_TX') {
        hud.setCollapsed(false);
        void txScraper.run({
          quick: msg.quick,
          expandPaid: msg.expandPaid,
          regionOverride: manualRegion || undefined,
        });
        sendResponse({ started: true });
        return false;
      }
      if (msg.type === 'PSNLX_PAUSE_TOGGLE') {
        txScraper.paused = !txScraper.paused;
        hud.setButtonLabel('pause', txScraper.paused ? '▶' : '⏸');
        sendResponse({ paused: txScraper.paused });
        return false;
      }
      if (msg.type === 'PSNLX_STOP') {
        txScraper.stopRequested = true;
        txScraper.paused = false;
        sendResponse({ stopped: true });
        return false;
      }
      return false;
    });
  };

  const mountOrderHistory = () => {
    mountedMode = 'order-history';
    let orderScraper: OrderHistoryScraper;
    let manualRegion = '';
    const hud = createOverlayHud({
      title: 'PSNLX · Order History',
      subtitle: 'Tip: Transaction History includes prices',
      startCollapsedOnMobile: false,
      onHeaderDashboard: openDashboard,
      regionPicker: {
        regions: COMMON_PSN_REGIONS,
        onChange: (reg) => {
          manualRegion = reg;
          hud.setRegion(reg, '');
        },
      },
      buttons: [
        {
          id: 'open-store',
          label: '🛍 Open Store (Transaction History)',
          variant: 'primary',
          title: 'Open PlayStation Store where Profile Menu → Transaction History shows full prices & wallet top-ups',
          onClick: openStore,
        },
        {
          id: 'scan-orders',
          label: '▶ Scan Order List (No Prices)',
          variant: 'secondary',
          title: 'Capture dates, order IDs, and titles from this page',
          onClick: () => void orderScraper.run({ quick: false, regionOverride: manualRegion || undefined }),
        },
        {
          id: 'stop',
          label: '⏹',
          variant: 'danger',
          onClick: () => {
            orderScraper.stopRequested = true;
            orderScraper.paused = false;
          },
        },
        {
          id: 'dash',
          label: '📊 Dashboard',
          variant: 'secondary',
          onClick: openDashboard,
        },
      ],
    });

    orderScraper = new OrderHistoryScraper({
      onStatus: (msg, prog) => {
        hud.setStatus(msg);
        hud.setProgress(prog);
      },
      onIdentity: (label) => hud.setIdentity(label),
    });

    hud.setIdentity('Order History (Prices hidden by Sony)');
    hud.setStatus(
      'Sony hides prices & wallet top-ups on Order History. For full spending data, open Profile Menu → Transaction History on PlayStation Store.',
    );
    hud.setSub('Or tap "Scan Order List" to capture order numbers & dates anyway.');

    extApi.runtime.onMessage.addListener((msg: PanelToContentMessage, _sender, sendResponse) => {
      if (!msg || typeof msg !== 'object') return false;
      if (msg.type === 'PSNLX_PING') {
        sendResponse({ page: 'order-history', running: orderScraper.running });
        return false;
      }
      if (msg.type === 'PSNLX_DIAGNOSTIC') {
        sendResponse({ diagnostic: buildSafeLayoutDiagnostic() });
        return false;
      }
      if (msg.type === 'PSNLX_START_TX') {
        hud.setCollapsed(false);
        void orderScraper.run({ quick: msg.quick, regionOverride: manualRegion || undefined });
        sendResponse({ started: true });
        return false;
      }
      if (msg.type === 'PSNLX_STOP') {
        orderScraper.stopRequested = true;
        sendResponse({ stopped: true });
        return false;
      }
      return false;
    });
  };

  const mountOrderDetails = () => {
    mountedMode = 'order-details';
    const hud = createOverlayHud({
      title: 'PSNLX · Order Details',
      subtitle: 'Single-order price capture',
      startCollapsedOnMobile: true,
      onHeaderDashboard: openDashboard,
      buttons: [
        {
          id: 'save-order',
          label: '⬇ Save This Order',
          variant: 'primary',
          onClick: async () => {
            const res = await captureSingleOrderDetails();
            hud.setStatus(res.summary);
            if (res.saved) hud.setProgress(1);
          },
        },
        {
          id: 'dash',
          label: '📊 Dashboard',
          variant: 'secondary',
          onClick: openDashboard,
        },
      ],
    });
    hud.setIdentity('Order Details');
    hud.setStatus('Tap "Save This Order" to capture this receipt, or use Transaction History for bulk capture.');

    extApi.runtime.onMessage.addListener((msg: PanelToContentMessage, _sender, sendResponse) => {
      if (msg?.type === 'PSNLX_DIAGNOSTIC') {
        sendResponse({ diagnostic: buildSafeLayoutDiagnostic() });
      }
      return false;
    });
  };

  const boot = setInterval(() => {
    if (mountedMode) {
      clearInterval(boot);
      return;
    }
    if (
      document.querySelector(TX_SELECTORS.screenCards) ||
      document.querySelector(TX_SELECTORS.card)
    ) {
      clearInterval(boot);
      mountTxDrawer();
    } else if (
      document.querySelector(ORDER_HISTORY_SELECTORS.screen) ||
      document.querySelector(ORDER_HISTORY_SELECTORS.card)
    ) {
      clearInterval(boot);
      mountOrderHistory();
    } else if (document.querySelector(ORDER_DETAILS_SELECTORS.screen)) {
      clearInterval(boot);
      mountOrderDetails();
    }
  }, 800);
} else if (location.hostname === 'psnprofiles.com' && !inFrame) {
  if (document.querySelector('#gamesTable')) {
    const hud = createOverlayHud({
      title: 'PSNLX Trophies',
      subtitle: 'Optional 1-click trophy sync',
      startCollapsedOnMobile: true,
      onHeaderDashboard: openDashboard,
      buttons: [
        {
          id: 'sync',
          label: '🏆 Sync Trophies',
          variant: 'primary',
          onClick: async () => {
            hud.setStatus('Reading trophy list on this page…');
            const res = await syncPsnpPageTrophies();
            hud.setStatus(
              res.count > 0
                ? `Synced ${res.count} games (${res.platinums} Platinums) to PSNLX!`
                : 'No games found in #gamesTable. Scroll down to load your full list first.',
            );
          },
        },
        {
          id: 'dash',
          label: '📊 Dashboard',
          variant: 'secondary',
          onClick: openDashboard,
        },
      ],
    });
    hud.setIdentity(location.pathname.replace(/^\//, '') || 'PSNProfiles');
    hud.setStatus('Scroll to the bottom so all games load, then tap Sync Trophies.');
  }
}
