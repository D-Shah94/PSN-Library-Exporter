import { acctLabel } from '@psnlx/core/lite';
import {
  extApi,
  STORAGE_KEYS,
  storageGet,
  type PanelToContentMessage,
  type StoredScanSummary,
} from '../shared/browserApi.js';
import { buildSafeLayoutDiagnostic, TX_SELECTORS } from '../shared/selectors.js';
import { createOverlayHud } from './overlayUi.js';
import { LibraryScraper, readOwnIdentity, rememberIdentity } from './libraryScraper.js';
import { TransactionScraper } from './txScraper.js';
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

if (location.hostname === 'library.playstation.com' && !inFrame) {
  let scraper: LibraryScraper;

  const hud = createOverlayHud({
    title: 'PSNLX Library',
    subtitle: 'Local-first · Zero passwords',
    startCollapsedOnMobile: true,
    buttons: [
      {
        id: 'quick',
        label: '⚡ Quick Sync',
        variant: 'primary',
        title: 'Grab newly added games in seconds',
        onClick: () => void scraper.run({ quick: true }),
      },
      {
        id: 'full',
        label: '▶ Full Scan',
        variant: 'secondary',
        title: 'Scan every page (resumes from checkpoint)',
        onClick: () => void scraper.run({ quick: false }),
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
    const id = readOwnIdentity();
    if (id.account) {
      await rememberIdentity(id);
      hud.setIdentity(acctLabel(id.region, id.account));
      const scans = await storageGet<Record<string, StoredScanSummary>>(STORAGE_KEYS.scans, {});
      const tx = scans[`tx|${id.region}|${id.account}|`];
      hud.setSub(
        tx
          ? `Orders: ${tx.rows} captured${tx.complete ? ' ✓' : ' (partial)'}`
          : 'Orders: open Profile → Order History to capture prices',
      );
    }
  };
  void refreshBanner();
  setInterval(() => void refreshBanner(), 3000);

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
      void scraper.run({ quick: msg.quick });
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
} else if (location.hostname === 'checkout.playstation.com') {
  if (!inFrame) {
    // Share top-level identity cleanly into extension storage
    setInterval(() => {
      const id = readOwnIdentity();
      if (id.account) void rememberIdentity(id);
    }, 2500);
  }

  const boot = setInterval(() => {
    if (
      !document.querySelector(TX_SELECTORS.screenCards) &&
      !document.querySelector(TX_SELECTORS.card)
    ) {
      return;
    }
    clearInterval(boot);

    let txScraper: TransactionScraper;
    const hud = createOverlayHud({
      title: 'PSNLX Orders',
      subtitle: 'PII-redacted · Local-only',
      startCollapsedOnMobile: false,
      buttons: [
        {
          id: 'quick',
          label: '⚡ Quick Sync',
          variant: 'primary',
          title: 'Capture new orders until catching up to previous scan',
          onClick: () => void txScraper.run({ quick: true, expandPaid: true }),
        },
        {
          id: 'full',
          label: '▶ Full History',
          variant: 'secondary',
          title: 'Scroll entire history and read itemized prices',
          onClick: () => void txScraper.run({ quick: false, expandPaid: true }),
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

    window.addEventListener('beforeunload', (e) => {
      if (txScraper.running) {
        e.preventDefault();
        e.returnValue = '';
      }
    });

    extApi.runtime.onMessage.addListener((msg: PanelToContentMessage, _sender, sendResponse) => {
      if (!msg || typeof msg !== 'object') return false;
      if (msg.type === 'PSNLX_PING') {
        sendResponse({ page: 'orders', running: txScraper.running });
        return false;
      }
      if (msg.type === 'PSNLX_DIAGNOSTIC') {
        sendResponse({ diagnostic: buildSafeLayoutDiagnostic() });
        return false;
      }
      if (msg.type === 'PSNLX_START_TX') {
        hud.setCollapsed(false);
        void txScraper.run({ quick: msg.quick, expandPaid: msg.expandPaid });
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
  }, 1000);
} else if (location.hostname === 'psnprofiles.com' && !inFrame) {
  if (document.querySelector('#gamesTable')) {
    const hud = createOverlayHud({
      title: 'PSNLX Trophies',
      subtitle: 'Optional 1-click trophy sync',
      startCollapsedOnMobile: true,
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
