/**
 * Screen Wake Lock helper: prevents phones (e.g. Firefox for Android) and laptops
 * from dimming/sleeping during multi-minute library or order history scans.
 */
interface WakeLockSentinelLike {
  release(): Promise<void>;
}

export class ScanWakeLock {
  private sentinel: WakeLockSentinelLike | null = null;

  async acquire(): Promise<boolean> {
    try {
      const nav = navigator as Navigator & {
        wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> };
      };
      if (!nav.wakeLock || document.hidden) return false;
      this.sentinel = await nav.wakeLock.request('screen');
      return true;
    } catch {
      return false;
    }
  }

  async release(): Promise<void> {
    if (!this.sentinel) return;
    try {
      await this.sentinel.release();
    } catch {
      // Ignore release errors when already released by browser
    } finally {
      this.sentinel = null;
    }
  }
}
