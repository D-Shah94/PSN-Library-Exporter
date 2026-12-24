/**
 * Shadow-DOM isolated floating HUD optimized for Firefox for Android & Desktop:
 * - Mobile (<640px): bottom-left pill (clear of right-aligned prices & scrollbars) with
 *   vertical touch-drag, expanding into a scrollable bottom sheet with swipe-down minimize,
 *   44px touch targets, and safe-area padding.
 * - Desktop (>=640px): sleek compact card with pointer-event dragging.
 */

export interface HudButtonSpec {
  id: string;
  label: string;
  variant?: 'primary' | 'secondary' | 'danger' | 'warn';
  title?: string;
  onClick: () => void;
}

export interface OverlayHud {
  setIdentity(text: string): void;
  setRegion(region: string, note?: string): void;
  setStatus(text: string): void;
  setSub(text: string): void;
  setProgress(fraction: number | null): void;
  setCollapsed(collapsed: boolean): void;
  setButtonLabel(id: string, label: string): void;
  destroy(): void;
}

export function createOverlayHud(options: {
  title: string;
  subtitle?: string;
  buttons: HudButtonSpec[];
  startCollapsedOnMobile?: boolean;
  onHeaderDashboard?: () => void;
  regionPicker?: {
    regions: readonly string[];
    onChange: (region: string) => void;
  };
}): OverlayHud {
  const host = document.createElement('div');
  host.setAttribute('data-psnlx', '1');
  host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;inset:auto;';
  const shadow = host.attachShadow({ mode: 'open' });

  const isMobile = () => window.innerWidth < 640;
  let collapsed = Boolean(options.startCollapsedOnMobile && isMobile());
  let lastProgress: number | null = null;
  let lastStatus = 'Ready.';

  const style = document.createElement('style');
  style.textContent = `
    :host {
      all: initial;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    }
    * { box-sizing: border-box; }
    .pill {
      position: fixed;
      left: 12px;
      bottom: max(16px, env(safe-area-inset-bottom, 0px));
      display: none;
      align-items: center;
      gap: 7px;
      background: rgba(11, 30, 58, 0.94);
      color: #fff;
      border: 1px solid #4da3ff;
      border-radius: 999px;
      padding: 9px 15px;
      min-height: 44px;
      max-width: calc(100vw - 24px);
      font-size: 13px;
      font-weight: 700;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.48);
      cursor: pointer;
      touch-action: none;
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
    }
    .pill.show { display: inline-flex; }
    .card {
      position: fixed;
      right: 14px;
      bottom: 14px;
      width: 330px;
      max-width: calc(100vw - 24px);
      max-height: 76dvh;
      display: flex;
      flex-direction: column;
      background: rgba(11, 28, 54, 0.97);
      color: #f0f6ff;
      border: 1px solid #2b5088;
      border-top: 3px solid #4da3ff;
      border-radius: 15px;
      box-shadow: 0 14px 38px rgba(0, 0, 0, 0.56);
      overflow: hidden;
      font-size: 13px;
      line-height: 1.42;
      user-select: none;
      backdrop-filter: blur(10px);
      -webkit-backdrop-filter: blur(10px);
    }
    .card.hidden { display: none; }
    .sheet-handle {
      display: none;
      width: 40px;
      height: 4px;
      border-radius: 999px;
      background: #4b74b0;
      margin: 7px auto 0;
    }
    .hd {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 10px 12px;
      background: rgba(7, 19, 38, 0.92);
      border-bottom: 1px solid #223f6e;
      cursor: grab;
      touch-action: none;
      flex: none;
    }
    .hd:active { cursor: grabbing; }
    .hd-actions { display: flex; align-items: center; gap: 6px; }
    .hd-title { font-weight: 800; font-size: 13.5px; letter-spacing: -0.01em; }
    .hd-sub { font-size: 11px; color: #90b6ec; }
    .icon-btn {
      background: #142c54;
      border: 1px solid #2f5690;
      color: #e4f0ff;
      border-radius: 8px;
      min-width: 34px;
      min-height: 34px;
      padding: 0 8px;
      cursor: pointer;
      font-size: 14px;
      font-weight: 700;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .icon-btn:hover { background: #1d3c6e; }
    .bd {
      padding: 11px 12px 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      overflow-y: auto;
      overscroll-behavior: contain;
    }
    .ident-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
    .ident { font-weight: 700; color: #8ad0ff; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1 1 auto; }
    .region-sel {
      background: #142c54;
      color: #f0f6ff;
      border: 1px solid #3c6ab0;
      border-radius: 7px;
      padding: 3px 7px;
      font-size: 11.5px;
      font-weight: 700;
      min-height: 28px;
      cursor: pointer;
      flex: none;
    }
    .region-note { font-size: 11px; color: #b7d2f7; display: none; margin-top: -4px; }
    .bar { display: none; height: 6px; background: #1c365e; border-radius: 999px; overflow: hidden; }
    .bar.show { display: block; }
    .bar-fill { height: 100%; width: 0%; background: linear-gradient(90deg, #3898ff, #4ade80); transition: width 0.25s ease; }
    .status { font-size: 12.5px; color: #fff; word-break: break-word; }
    .sub { font-size: 11.5px; color: #ffd97d; word-break: break-word; display: none; }
    .btns { display: flex; flex-wrap: wrap; gap: 6px; }
    .btn {
      flex: 1 1 auto;
      min-height: 36px;
      padding: 6px 10px;
      border-radius: 9px;
      border: 1px solid #355a92;
      background: #17335c;
      color: #fff;
      font-weight: 600;
      font-size: 12.5px;
      cursor: pointer;
      touch-action: manipulation;
    }
    .btn:hover { filter: brightness(1.12); }
    .btn.primary { background: #138a4c; border-color: #1ea860; }
    .btn.warn { background: #c47a0e; border-color: #de8f1a; }
    .btn.danger { background: #b83227; border-color: #d64034; }

    @media (max-width: 639px) {
      .sheet-handle { display: block; }
      .card {
        left: 0 !important;
        right: 0 !important;
        top: auto !important;
        bottom: 0 !important;
        width: 100vw;
        max-width: 100vw;
        max-height: 72dvh;
        border-radius: 16px 16px 0 0;
        border-inline: 0;
        border-bottom: 0;
        padding-bottom: max(12px, env(safe-area-inset-bottom, 0px));
      }
      .hd { cursor: default; padding-top: 6px; }
      .btn, .icon-btn { min-height: 44px; font-size: 14px; }
      .icon-btn { min-width: 44px; }
      .region-sel { min-height: 36px; font-size: 13px; padding: 4px 8px; }
    }
  `;

  const shortTitle = options.title.replace(/^PSNLX\s*[·:-]?\s*/i, '').trim() || options.title;
  const pill = document.createElement('button');
  pill.type = 'button';
  pill.className = 'pill';
  pill.textContent = `PSNLX · ${shortTitle} ▲`;

  const card = document.createElement('section');
  card.className = 'card';
  card.setAttribute('aria-label', options.title);

  const sheetHandle = document.createElement('div');
  sheetHandle.className = 'sheet-handle';
  sheetHandle.setAttribute('aria-hidden', 'true');

  const hdEl = document.createElement('div');
  hdEl.className = 'hd';

  const hdTextWrap = document.createElement('div');
  const hdTitle = document.createElement('div');
  hdTitle.className = 'hd-title';
  hdTitle.textContent = options.title;
  hdTextWrap.appendChild(hdTitle);
  if (options.subtitle) {
    const hdSub = document.createElement('div');
    hdSub.className = 'hd-sub';
    hdSub.textContent = options.subtitle;
    hdTextWrap.appendChild(hdSub);
  }

  const hdActions = document.createElement('div');
  hdActions.className = 'hd-actions';
  if (options.onHeaderDashboard) {
    const dashBtn = document.createElement('button');
    dashBtn.type = 'button';
    dashBtn.className = 'icon-btn';
    dashBtn.id = 'hdr-dash';
    dashBtn.title = 'Open PSNLX Dashboard';
    dashBtn.setAttribute('aria-label', 'Open PSNLX Dashboard');
    dashBtn.textContent = '📊';
    hdActions.appendChild(dashBtn);
  }
  const minBtn = document.createElement('button');
  minBtn.type = 'button';
  minBtn.className = 'icon-btn';
  minBtn.id = 'min-btn';
  minBtn.title = 'Minimize';
  minBtn.setAttribute('aria-label', 'Minimize panel');
  minBtn.textContent = '–';
  hdActions.appendChild(minBtn);

  hdEl.append(hdTextWrap, hdActions);

  const bdEl = document.createElement('div');
  bdEl.className = 'bd';

  const identRow = document.createElement('div');
  identRow.className = 'ident-row';
  const identEl = document.createElement('div');
  identEl.className = 'ident';
  identEl.id = 'ident';
  identEl.textContent = 'Detecting account…';
  identRow.appendChild(identEl);

  let regionSel: HTMLSelectElement | null = null;
  if (options.regionPicker) {
    regionSel = document.createElement('select');
    regionSel.className = 'region-sel';
    regionSel.id = 'region-sel';
    regionSel.setAttribute('aria-label', 'Store region');
    regionSel.title = 'Change if this PSN account belongs to a different region';
    for (const r of options.regionPicker.regions) {
      const opt = document.createElement('option');
      opt.value = r;
      opt.textContent = r;
      regionSel.appendChild(opt);
    }
    identRow.appendChild(regionSel);
  }

  const regionNoteEl = document.createElement('div');
  regionNoteEl.className = 'region-note';
  regionNoteEl.id = 'region-note';

  const barEl = document.createElement('div');
  barEl.className = 'bar';
  barEl.id = 'bar';
  const barFillEl = document.createElement('div');
  barFillEl.className = 'bar-fill';
  barFillEl.id = 'bar-fill';
  barEl.appendChild(barFillEl);

  const statusEl = document.createElement('div');
  statusEl.className = 'status';
  statusEl.id = 'status';
  statusEl.textContent = 'Ready.';

  const subEl = document.createElement('div');
  subEl.className = 'sub';
  subEl.id = 'sub';

  const btnsWrap = document.createElement('div');
  btnsWrap.className = 'btns';
  btnsWrap.id = 'btns';

  bdEl.append(identRow, regionNoteEl, barEl, statusEl, subEl, btnsWrap);
  card.append(sheetHandle, hdEl, bdEl);

  shadow.append(style, pill, card);

  // Stop click/pointer propagation into PlayStation's underlying React handlers
  for (const ev of ['mousedown', 'mouseup', 'click', 'pointerdown', 'pointerup', 'touchstart']) {
    host.addEventListener(ev, (e) => e.stopPropagation());
  }

  const btnEls = new Map<string, HTMLButtonElement>();
  for (const spec of options.buttons) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `btn ${spec.variant ?? 'secondary'}`;
    b.textContent = spec.label;
    if (spec.title) b.title = spec.title;
    b.addEventListener('click', spec.onClick);
    btnsWrap.appendChild(b);
    btnEls.set(spec.id, b);
  }

  const updatePillText = () => {
    if (lastProgress !== null && lastProgress >= 1) {
      pill.textContent = 'PSNLX · Done ✓ ▲';
    } else if (lastProgress !== null && lastProgress > 0) {
      pill.textContent = `PSNLX · ${Math.round(lastProgress * 100)}% ▲`;
    } else if (lastStatus && lastStatus !== 'Ready.') {
      pill.textContent = `PSNLX · ${lastStatus.slice(0, 22)}${lastStatus.length > 22 ? '…' : ''} ▲`;
    } else {
      pill.textContent = `PSNLX · ${shortTitle} ▲`;
    }
  };

  const syncCollapsed = () => {
    card.classList.toggle('hidden', collapsed);
    pill.classList.toggle('show', collapsed);
    updatePillText();
  };
  syncCollapsed();

  shadow.getElementById('min-btn')?.addEventListener('click', () => {
    collapsed = true;
    syncCollapsed();
  });
  if (options.onHeaderDashboard) {
    shadow.getElementById('hdr-dash')?.addEventListener('click', options.onHeaderDashboard);
  }

  // Mobile pill vertical drag + tap-to-expand
  let pillDrag: { id: number; startY: number; startBottom: number; moved: boolean } | null = null;
  pill.addEventListener('pointerdown', (e) => {
    const rect = pill.getBoundingClientRect();
    pillDrag = {
      id: e.pointerId,
      startY: e.clientY,
      startBottom: window.innerHeight - rect.bottom,
      moved: false,
    };
    pill.setPointerCapture(e.pointerId);
  });
  pill.addEventListener('pointermove', (e) => {
    if (!pillDrag || e.pointerId !== pillDrag.id) return;
    const dy = pillDrag.startY - e.clientY;
    if (Math.abs(dy) > 8) pillDrag.moved = true;
    if (pillDrag.moved) {
      const nextBottom = Math.max(12, Math.min(window.innerHeight - 64, pillDrag.startBottom + dy));
      pill.style.bottom = `${nextBottom}px`;
    }
  });
  pill.addEventListener('pointerup', (e) => {
    if (!pillDrag || e.pointerId !== pillDrag.id) return;
    const wasTap = !pillDrag.moved;
    pillDrag = null;
    if (wasTap) {
      collapsed = false;
      syncCollapsed();
    }
  });
  pill.addEventListener('pointercancel', () => {
    pillDrag = null;
  });

  // Desktop drag + mobile swipe-down-to-minimize on header
  const hd = card.querySelector('.hd') as HTMLElement;
  let drag: { id: number; dx: number; dy: number; startY: number } | null = null;
  hd.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).closest('button')) return;
    const rect = card.getBoundingClientRect();
    if (!isMobile()) {
      card.style.right = 'auto';
      card.style.bottom = 'auto';
      card.style.left = `${rect.left}px`;
      card.style.top = `${rect.top}px`;
    }
    drag = { id: e.pointerId, dx: e.clientX - rect.left, dy: e.clientY - rect.top, startY: e.clientY };
    hd.setPointerCapture(e.pointerId);
  });
  hd.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (isMobile()) {
      if (e.clientY - drag.startY > 42) {
        drag = null;
        collapsed = true;
        syncCollapsed();
      }
      return;
    }
    const x = Math.max(4, Math.min(window.innerWidth - 80, e.clientX - drag.dx));
    const y = Math.max(4, Math.min(window.innerHeight - 48, e.clientY - drag.dy));
    card.style.left = `${x}px`;
    card.style.top = `${y}px`;
  });
  const endDrag = (e: PointerEvent) => {
    if (drag && e.pointerId === drag.id) drag = null;
  };
  hd.addEventListener('pointerup', endDrag);
  hd.addEventListener('pointercancel', endDrag);

  document.body.appendChild(host);

  if (regionSel && options.regionPicker) {
    const sel = regionSel;
    sel.addEventListener('change', () => {
      options.regionPicker!.onChange(sel.value);
    });
  }

  return {
    setIdentity(text: string) {
      identEl.textContent = text;
    },
    setRegion(region: string, note?: string) {
      if (regionSel && region) {
        if (![...regionSel.options].some((o) => o.value === region)) {
          const opt = document.createElement('option');
          opt.value = region;
          opt.textContent = region;
          regionSel.appendChild(opt);
        }
        regionSel.value = region;
      }
      if (note !== undefined) {
        regionNoteEl.textContent = note;
        regionNoteEl.style.display = note ? 'block' : 'none';
      }
    },
    setStatus(text: string) {
      lastStatus = text;
      statusEl.textContent = text;
      updatePillText();
    },
    setSub(text: string) {
      subEl.textContent = text;
      subEl.style.display = text ? 'block' : 'none';
    },
    setProgress(fraction: number | null) {
      lastProgress = fraction;
      if (fraction === null) {
        barEl.classList.remove('show');
      } else {
        const pct = Math.max(0, Math.min(100, Math.round(fraction * 100)));
        barEl.classList.add('show');
        barFillEl.style.width = `${pct}%`;
      }
      updatePillText();
    },
    setCollapsed(next: boolean) {
      collapsed = next;
      syncCollapsed();
    },
    setButtonLabel(id: string, label: string) {
      const b = btnEls.get(id);
      if (b) b.textContent = label;
    },
    destroy() {
      host.remove();
    },
  };
}
