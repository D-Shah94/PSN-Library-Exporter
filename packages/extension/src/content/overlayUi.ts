/**
 * Shadow-DOM isolated floating HUD:
 * - On desktop (>=640px): sleek compact card with pointer-event dragging (works on touch + mouse).
 * - On mobile (<640px, e.g. Firefox for Android): unobtrusive pill that expands into a thumb-friendly
 *   bottom sheet with 44px touch targets and safe-area padding.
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
}): OverlayHud {
  const host = document.createElement('div');
  host.setAttribute('data-psnlx', '1');
  host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;inset:auto;';
  const shadow = host.attachShadow({ mode: 'open' });

  const isMobile = () => window.innerWidth < 640;
  let collapsed = Boolean(options.startCollapsedOnMobile && isMobile());

  const style = document.createElement('style');
  style.textContent = `
    :host {
      all: initial;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    }
    * { box-sizing: border-box; }
    .pill {
      position: fixed;
      right: 12px;
      bottom: max(12px, env(safe-area-inset-bottom, 0px));
      display: none;
      align-items: center;
      gap: 8px;
      background: #0b1e3a;
      color: #fff;
      border: 1px solid #2e5389;
      border-radius: 999px;
      padding: 10px 16px;
      min-height: 44px;
      font-size: 13px;
      font-weight: 700;
      box-shadow: 0 6px 22px rgba(0,0,0,0.45);
      cursor: pointer;
      touch-action: manipulation;
    }
    .pill.show { display: inline-flex; }
    .card {
      position: fixed;
      right: 14px;
      bottom: 14px;
      width: 318px;
      max-width: calc(100vw - 24px);
      background: #0b1e3a;
      color: #f0f6ff;
      border: 1px solid #2a4d82;
      border-radius: 14px;
      box-shadow: 0 10px 34px rgba(0,0,0,0.48);
      overflow: hidden;
      font-size: 13px;
      line-height: 1.4;
      user-select: none;
    }
    .card.hidden { display: none; }
    .hd {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 10px 12px;
      background: #08162c;
      border-bottom: 1px solid #234272;
      cursor: grab;
      touch-action: none;
    }
    .hd:active { cursor: grabbing; }
    .hd-title { font-weight: 700; font-size: 13px; }
    .hd-sub { font-size: 11px; color: #8fb4e8; }
    .icon-btn {
      background: transparent;
      border: 1px solid #2b4c7e;
      color: #d7e8ff;
      border-radius: 8px;
      min-width: 34px;
      min-height: 34px;
      cursor: pointer;
      font-size: 15px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .bd { padding: 10px 12px 12px; display: flex; flex-direction: column; gap: 8px; }
    .ident { font-weight: 700; color: #8ad0ff; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .bar { display: none; height: 5px; background: #1e3860; border-radius: 999px; overflow: hidden; }
    .bar.show { display: block; }
    .bar-fill { height: 100%; width: 0%; background: #3898ff; transition: width 0.25s ease; }
    .status { font-size: 12.5px; color: #fff; word-break: break-word; }
    .sub { font-size: 11.5px; color: #9db8df; word-break: break-word; }
    .btns { display: flex; flex-wrap: wrap; gap: 6px; }
    .btn {
      flex: 1 1 auto;
      min-height: 36px;
      padding: 6px 10px;
      border-radius: 8px;
      border: 1px solid #355a92;
      background: #17335c;
      color: #fff;
      font-weight: 600;
      font-size: 12.5px;
      cursor: pointer;
      touch-action: manipulation;
    }
    .btn:hover { filter: brightness(1.12); }
    .btn.primary { background: #1a8f50; border-color: #20a75e; }
    .btn.warn { background: #c47a0e; border-color: #de8f1a; }
    .btn.danger { background: #b83227; border-color: #d64034; }

    @media (max-width: 639px) {
      .card {
        left: 0 !important;
        right: 0 !important;
        top: auto !important;
        bottom: 0 !important;
        width: 100vw;
        max-width: 100vw;
        border-radius: 16px 16px 0 0;
        border-inline: 0;
        border-bottom: 0;
        padding-bottom: max(10px, env(safe-area-inset-bottom, 0px));
      }
      .hd { cursor: default; }
      .btn, .icon-btn { min-height: 44px; font-size: 14px; }
    }
  `;

  const pill = document.createElement('button');
  pill.type = 'button';
  pill.className = 'pill';
  pill.textContent = `PSNLX · ${options.title}`;

  const card = document.createElement('section');
  card.className = 'card';
  card.setAttribute('aria-label', options.title);
  card.innerHTML = `
    <div class="hd">
      <div>
        <div class="hd-title">${options.title}</div>
        ${options.subtitle ? `<div class="hd-sub">${options.subtitle}</div>` : ''}
      </div>
      <button type="button" class="icon-btn" id="min-btn" aria-label="Minimize panel">–</button>
    </div>
    <div class="bd">
      <div class="ident" id="ident">Detecting account…</div>
      <div class="bar" id="bar"><div class="bar-fill" id="bar-fill"></div></div>
      <div class="status" id="status">Ready.</div>
      <div class="sub" id="sub"></div>
      <div class="btns" id="btns"></div>
    </div>
  `;

  shadow.append(style, pill, card);

  // Stop click/pointer propagation into PlayStation's underlying React handlers
  for (const ev of ['mousedown', 'mouseup', 'click', 'pointerdown', 'pointerup', 'touchstart']) {
    host.addEventListener(ev, (e) => e.stopPropagation());
  }

  const btnsWrap = shadow.getElementById('btns')!;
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

  const syncCollapsed = () => {
    card.classList.toggle('hidden', collapsed);
    pill.classList.toggle('show', collapsed);
  };
  syncCollapsed();

  shadow.getElementById('min-btn')?.addEventListener('click', () => {
    collapsed = true;
    syncCollapsed();
  });
  pill.addEventListener('click', () => {
    collapsed = false;
    syncCollapsed();
  });

  // Pointer-event drag on desktop (works on touch + stylus + mouse!)
  const hd = card.querySelector('.hd') as HTMLElement;
  let drag: { id: number; dx: number; dy: number } | null = null;
  hd.addEventListener('pointerdown', (e) => {
    if (isMobile() || (e.target as HTMLElement).closest('button')) return;
    const rect = card.getBoundingClientRect();
    card.style.right = 'auto';
    card.style.bottom = 'auto';
    card.style.left = `${rect.left}px`;
    card.style.top = `${rect.top}px`;
    drag = { id: e.pointerId, dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    hd.setPointerCapture(e.pointerId);
  });
  hd.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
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

  const identEl = shadow.getElementById('ident')!;
  const statusEl = shadow.getElementById('status')!;
  const subEl = shadow.getElementById('sub')!;
  const barEl = shadow.getElementById('bar')!;
  const barFillEl = shadow.getElementById('bar-fill')!;

  return {
    setIdentity(text: string) {
      identEl.textContent = text;
    },
    setStatus(text: string) {
      statusEl.textContent = text;
      pill.textContent = collapsed ? `PSNLX · ${text.slice(0, 28)}` : `PSNLX · ${options.title}`;
    },
    setSub(text: string) {
      subEl.textContent = text;
      subEl.style.display = text ? 'block' : 'none';
    },
    setProgress(fraction: number | null) {
      if (fraction === null) {
        barEl.classList.remove('show');
        return;
      }
      const pct = Math.max(0, Math.min(100, Math.round(fraction * 100)));
      barEl.classList.add('show');
      barFillEl.style.width = `${pct}%`;
      if (collapsed) pill.textContent = `PSNLX · ${pct}%`;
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
