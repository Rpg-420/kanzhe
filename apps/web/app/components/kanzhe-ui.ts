'use client';

/** Small shared helpers for the Kanzhe Pro surfaces (digits, clocks, toast). */

const FA = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

export const faDigits = (value: string | number): string =>
  String(value).replace(/\d/g, (d) => FA[Number(d)]!);

/** Persian thousands-separated number, e.g. ۱۲٬۳۴۵ */
export function faCount(n: number): string {
  return faDigits(Math.max(0, Math.round(n)).toLocaleString('en-US')).replace(/,/g, '٬');
}

/** mm:ss with Persian digits, zero padded. */
export function fmtTime(seconds: number): string {
  const s = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${faDigits(String(Math.floor(s / 60)).padStart(2, '0'))}:${faDigits(String(s % 60).padStart(2, '0'))}`;
}

/** «۲ ساعت و ۵ دقیقه» from minutes. */
export function durFa(mins: number): string {
  const total = Math.max(0, Math.round(mins));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (!h) return `${faDigits(m)} دقیقه`;
  return m ? `${faDigits(h)} ساعت و ${faDigits(m)} دقیقه` : `${faDigits(h)} ساعت`;
}

/** Total minutes of a track list (duration is in seconds). */
export function totalMinutes(list: Array<{ duration?: number }>): number {
  return Math.round(list.reduce((sum, t) => sum + (Number(t.duration) || 0), 0) / 60);
}

export function showToast(message: string): void {
  if (typeof document === 'undefined') return;
  let el = document.getElementById('kz-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'kz-toast';
    el.className = 'toast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  el.textContent = message;
  el.classList.add('show');
  const handle = el as HTMLDivElement & { __kzTimer?: number };
  if (handle.__kzTimer) window.clearTimeout(handle.__kzTimer);
  handle.__kzTimer = window.setTimeout(() => el?.classList.remove('show'), 2600);
}

/** Persisted lower-player mode used by the shell and the dock. */
export type PlayerMode = 'pinned' | 'auto';
export const PMODE_KEY = 'jm_web_pmode';
export const PMODE_EVENT = 'jm-pmode-changed';

export function readPlayerMode(): PlayerMode {
  try {
    return localStorage.getItem(PMODE_KEY) === 'auto' ? 'auto' : 'pinned';
  } catch {
    return 'pinned';
  }
}

export function setPlayerMode(mode: PlayerMode): void {
  try { localStorage.setItem(PMODE_KEY, mode); } catch { /* blocked */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(PMODE_EVENT));
}
