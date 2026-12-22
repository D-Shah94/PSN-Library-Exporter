import { extApi, STORAGE_KEYS, type LiveScanStatus, type PanelToBgMessage } from '../shared/browserApi.js';

const LIBRARY_URL = 'https://library.playstation.com/recently-purchased';
const STORE_URL = 'https://store.playstation.com/';
const ORDERS_URL = 'https://www.playstation.com/acct/management/';

/**
 * Configure Chrome Side Panel behavior (no-op on Firefox where popup + sidebar_action handle it).
 * Note: property name MUST be `openPanelOnActionClick`.
 */
async function configureSidePanel(): Promise<void> {
  try {
    if (extApi.sidePanel?.setPanelBehavior) {
      await extApi.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    }
  } catch (err) {
    console.warn('[PSNLX] sidePanel.setPanelBehavior skipped:', err);
  }
}

async function registerPsnpIfGranted(): Promise<void> {
  try {
    if (!extApi.permissions?.contains || !extApi.scripting?.registerContentScripts) return;
    const granted = await extApi.permissions.contains({ origins: ['https://psnprofiles.com/*'] });
    if (!granted) return;
    const existing = await extApi.scripting.getRegisteredContentScripts({ ids: ['psnlx-psnp'] });
    if (existing.length === 0) {
      await extApi.scripting.registerContentScripts([
        {
          id: 'psnlx-psnp',
          matches: ['https://psnprofiles.com/*'],
          js: ['content.js'],
          runAt: 'document_idle',
        },
      ]);
    }
  } catch {
    // Non-fatal if scripting API is unavailable in target browser
  }
}

extApi.runtime.onInstalled.addListener(() => {
  void configureSidePanel();
  void registerPsnpIfGranted();
});

extApi.runtime.onStartup?.addListener(() => {
  void configureSidePanel();
  void registerPsnpIfGranted();
});

async function openOrFocusTab(targetPrefix: string, openUrl: string): Promise<chrome.tabs.Tab | undefined> {
  const tabs = await extApi.tabs.query({});
  const match = tabs.find((t) => typeof t.url === 'string' && t.url.startsWith(targetPrefix));
  if (match?.id !== undefined) {
    await extApi.tabs.update(match.id, { active: true });
    if (match.windowId !== undefined && extApi.windows?.update) {
      await extApi.windows.update(match.windowId, { focused: true }).catch(() => {});
    }
    return match;
  }
  return await extApi.tabs.create({ url: openUrl, active: true });
}

// Keep badge in sync with live scan status persisted in storage (no ephemeral global state!)
extApi.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !(STORAGE_KEYS.scanStatus in changes)) return;
  const status = changes[STORAGE_KEYS.scanStatus]?.newValue as LiveScanStatus | undefined;
  if (!extApi.action?.setBadgeText) return;
  if (status?.running) {
    const pct = status.progress !== null ? `${Math.round(status.progress * 100)}%` : '…';
    void extApi.action.setBadgeText({ text: status.paused ? 'II' : pct });
    void extApi.action.setBadgeBackgroundColor({ color: status.paused ? '#d68910' : '#0057d9' });
  } else {
    void extApi.action.setBadgeText({ text: '' });
  }
});

extApi.runtime.onMessage.addListener((message: PanelToBgMessage, _sender, sendResponse) => {
  if (!message || typeof message !== 'object' || !('type' in message)) return false;

  if (
    message.type !== 'PSNLX_OPEN_LIBRARY' &&
    message.type !== 'PSNLX_OPEN_STORE' &&
    message.type !== 'PSNLX_OPEN_ORDERS' &&
    message.type !== 'PSNLX_OPEN_DASHBOARD' &&
    message.type !== 'PSNLX_REGISTER_PSNP_SCRIPT'
  ) {
    return false;
  }

  (async () => {
    try {
      if (message.type === 'PSNLX_OPEN_LIBRARY') {
        const tab = await openOrFocusTab('https://library.playstation.com/', LIBRARY_URL);
        sendResponse({ ok: true, tabId: tab?.id });
      } else if (message.type === 'PSNLX_OPEN_STORE') {
        const tab = await openOrFocusTab('https://store.playstation.com/', STORE_URL);
        sendResponse({ ok: true, tabId: tab?.id });
      } else if (message.type === 'PSNLX_OPEN_ORDERS') {
        const tab = await openOrFocusTab('https://store.playstation.com/', STORE_URL);
        sendResponse({ ok: true, tabId: tab?.id, ordersUrl: ORDERS_URL });
      } else if (message.type === 'PSNLX_OPEN_DASHBOARD') {
        const dashUrl = extApi.runtime.getURL('dashboard/index.html');
        const tab = await openOrFocusTab(dashUrl, dashUrl);
        sendResponse({ ok: true, tabId: tab?.id });
      } else if (message.type === 'PSNLX_REGISTER_PSNP_SCRIPT') {
        await registerPsnpIfGranted();
        sendResponse({ ok: true });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  })();

  return true;
});
