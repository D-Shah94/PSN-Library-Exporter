import {
  extApi,
  STORAGE_KEYS,
  storageGet,
  type LiveScanStatus,
  type PanelToContentMessage,
} from '../shared/browserApi.js';

async function sendToActiveTab(msg: PanelToContentMessage): Promise<{ ok: boolean; response?: unknown }> {
  try {
    const [tab] = await extApi.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return { ok: false };
    const response = await extApi.tabs.sendMessage(tab.id, msg);
    return { ok: true, response };
  } catch {
    return { ok: false };
  }
}

async function refreshActiveTabContext(): Promise<void> {
  const ctxEl = document.getElementById('context-bar');
  const step1Card = document.getElementById('step-lib-card');
  const step2Card = document.getElementById('step-tx-card');
  if (!ctxEl) return;
  try {
    const [tab] = await extApi.tabs.query({ active: true, currentWindow: true });
    const url = tab?.url ?? '';
    step1Card?.classList.remove('active-page');
    step2Card?.classList.remove('active-page');
    if (url.startsWith('https://library.playstation.com/')) {
      step1Card?.classList.add('active-page');
      ctxEl.textContent = '✓ You are on PlayStation Library — tap Quick Sync or Full Scan below (or use the floating pill on the page).';
    } else if (url.startsWith('https://store.playstation.com/') || url.startsWith('https://checkout.playstation.com/')) {
      step2Card?.classList.add('active-page');
      ctxEl.textContent = '✓ On PlayStation Store — open Profile Icon → Transaction History, then tap Quick Sync or Full History.';
    } else {
      ctxEl.textContent = 'Step 1: Open Purchased Library · Step 2: Capture Prices · Step 3: Export Excel.';
    }
  } catch {
    // Ignore tabs query errors on restricted pages
  }
}

async function refreshSummary(): Promise<void> {
  const libMap = await storageGet<Record<string, unknown>>(STORAGE_KEYS.lib, {});
  const txMap = await storageGet<Record<string, unknown>>(STORAGE_KEYS.tx, {});
  const trophies = await storageGet<unknown[]>(STORAGE_KEYS.trophies, []);
  const status = await storageGet<LiveScanStatus | null>(STORAGE_KEYS.scanStatus, null);

  const libN = Object.keys(libMap).length;
  const txN = Object.keys(txMap).length;
  const trN = Array.isArray(trophies) ? trophies.length : 0;

  const step1Badge = document.getElementById('step1-badge');
  if (step1Badge) {
    step1Badge.textContent = libN > 0 ? `✓ ${libN} captured` : 'Not scanned';
    step1Badge.classList.toggle('done', libN > 0);
  }
  const step2Badge = document.getElementById('step2-badge');
  if (step2Badge) {
    step2Badge.textContent = txN > 0 ? `✓ ${txN} orders` : 'Optional';
    step2Badge.classList.toggle('done', txN > 0);
  }

  const summaryEl = document.getElementById('summary-line');
  if (summaryEl) {
    summaryEl.textContent = `${libN} library titles · ${txN} orders${trN ? ` · ${trN} trophy lists` : ''} stored locally.`;
  }

  const liveBox = document.getElementById('live-box');
  const liveTitle = document.getElementById('live-title');
  const liveMsg = document.getElementById('live-msg');
  const liveBar = document.getElementById('live-bar');

  const pauseBtn = document.getElementById('btn-pause');
  const stopBtn = document.getElementById('btn-stop');
  const recentDone =
    Boolean(
      status &&
        !status.running &&
        status.message &&
        status.message !== 'Idle' &&
        Date.now() - status.updatedAt < 10 * 60 * 1000,
    );

  if (liveBox && (status?.running || recentDone)) {
    liveBox.hidden = false;
    if (liveTitle) {
      liveTitle.textContent = status!.running
        ? status!.accountLabel
          ? `Scanning ${status!.accountLabel}`
          : 'Scanning PlayStation…'
        : `Last Scan${status!.accountLabel ? ` · ${status!.accountLabel}` : ''}`;
    }
    if (liveMsg) liveMsg.textContent = status!.message;
    if (liveBar) {
      liveBar.style.width =
        status!.progress !== null ? `${Math.round(status!.progress * 100)}%` : status!.running ? '30%' : '100%';
    }
    if (pauseBtn) pauseBtn.hidden = !status!.running;
    if (stopBtn) stopBtn.hidden = !status!.running;
  } else if (liveBox) {
    liveBox.hidden = true;
  }
  void refreshActiveTabContext();
}

function setExtraMsg(text: string) {
  const el = document.getElementById('extra-msg');
  if (el) el.textContent = text;
}

document.getElementById('btn-open-lib')?.addEventListener('click', async () => {
  await extApi.runtime.sendMessage({ type: 'PSNLX_OPEN_LIBRARY' });
});

document.getElementById('btn-lib-quick')?.addEventListener('click', async () => {
  const res = await sendToActiveTab({ type: 'PSNLX_START_LIB', quick: true });
  if (!res.ok) {
    await extApi.runtime.sendMessage({ type: 'PSNLX_OPEN_LIBRARY' });
    setExtraMsg('Opened PlayStation Purchased Library — tap Quick Sync again once tiles load.');
  }
});

document.getElementById('btn-lib-full')?.addEventListener('click', async () => {
  const res = await sendToActiveTab({ type: 'PSNLX_START_LIB', quick: false });
  if (!res.ok) {
    await extApi.runtime.sendMessage({ type: 'PSNLX_OPEN_LIBRARY' });
    setExtraMsg('Opened PlayStation Purchased Library — tap Full Scan again once tiles load.');
  }
});

document.getElementById('btn-open-store')?.addEventListener('click', async () => {
  await extApi.runtime.sendMessage({ type: 'PSNLX_OPEN_STORE' });
});

document.getElementById('btn-tx-quick')?.addEventListener('click', async () => {
  const res = await sendToActiveTab({ type: 'PSNLX_START_TX', quick: true, expandPaid: true });
  if (!res.ok) {
    setExtraMsg('Open PlayStation Store → Profile icon → Transaction History first so the drawer is visible.');
  }
});

document.getElementById('btn-tx-full')?.addEventListener('click', async () => {
  const res = await sendToActiveTab({ type: 'PSNLX_START_TX', quick: false, expandPaid: true });
  if (!res.ok) {
    setExtraMsg('Open PlayStation Store → Profile icon → Transaction History first so the drawer is visible.');
  }
});

document.getElementById('btn-pause')?.addEventListener('click', async () => {
  await sendToActiveTab({ type: 'PSNLX_PAUSE_TOGGLE' });
});

document.getElementById('btn-stop')?.addEventListener('click', async () => {
  await sendToActiveTab({ type: 'PSNLX_STOP' });
});

document.getElementById('btn-open-dash')?.addEventListener('click', async () => {
  await extApi.runtime.sendMessage({ type: 'PSNLX_OPEN_DASHBOARD' });
});

// Called synchronously in the click user gesture (never after an await!)
document.getElementById('btn-enable-psnp')?.addEventListener('click', () => {
  if (!extApi.permissions?.request) {
    setExtraMsg('Optional host permissions are not supported in this browser.');
    return;
  }
  void (async () => {
    try {
      const granted = await extApi.permissions.request({
        permissions: ['scripting'],
        origins: ['https://psnprofiles.com/*'],
      });
      if (granted) {
        await extApi.runtime.sendMessage({ type: 'PSNLX_REGISTER_PSNP_SCRIPT' });
        setExtraMsg('Enabled! Visit your public psnprofiles.com profile page and tap Sync Trophies.');
      } else {
        setExtraMsg('Permission not granted — you can still drag-and-drop a saved PSNProfiles HTML file in the Dashboard.');
      }
    } catch (err) {
      setExtraMsg(`Could not request permission: ${err instanceof Error ? err.message : String(err)}`);
    }
  })();
});

document.getElementById('btn-diag')?.addEventListener('click', async () => {
  const res = await sendToActiveTab({ type: 'PSNLX_DIAGNOSTIC' });
  const diag = (res.response as { diagnostic?: string } | undefined)?.diagnostic;
  if (!diag) {
    setExtraMsg('Switch to a PlayStation Library or Order History tab to copy a layout diagnostic.');
    return;
  }
  await navigator.clipboard.writeText(diag);
  setExtraMsg('Copied PII-free DOM layout diagnostic to clipboard.');
});

extApi.storage.onChanged.addListener((_changes, area) => {
  if (area === 'local') void refreshSummary();
});

void refreshSummary();
