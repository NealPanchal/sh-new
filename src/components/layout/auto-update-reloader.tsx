'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { getPendingSyncChallanIds } from '@/lib/firebase-service';

const CLIENT_BUILD_ID = process.env.NEXT_PUBLIC_BUILD_ID || '';
const CHECK_INTERVAL_MS = 3 * 60 * 1000;
const MIN_FOCUS_GAP_MS = 45 * 1000;
const RELOAD_COOLDOWN_KEY = 'showhouse_auto_reload_at';
const RELOAD_COOLDOWN_MS = 20 * 1000;

/**
 * Silently checks static /version.json (0 serverless cost) and automatically
 * reloads stale open employee tabs onto the newest deployment as soon as it is
 * safe (never interrupting active form creation/editing or pending offline syncs).
 */
export function AutoUpdateReloader() {
  const pathname = usePathname();
  const pendingUpdateRef = useRef(false);
  const lastCheckAtRef = useRef(0);
  const reloadingRef = useRef(false);

  const isBusyOnFormOrPendingSync = (): boolean => {
    if (typeof window === 'undefined') return true;
    try {
      if (getPendingSyncChallanIds().length > 0) return true;
    } catch {}
    const curPath = window.location.pathname || pathname || '';
    if (/\/(new|edit)$/.test(curPath)) return true;
    if (document.querySelector('.modal-overlay')) return true;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return false;
  };

  const triggerSafeReload = () => {
    if (typeof window === 'undefined' || reloadingRef.current) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (isBusyOnFormOrPendingSync()) {
      pendingUpdateRef.current = true;
      return;
    }
    try {
      const last = Number(sessionStorage.getItem(RELOAD_COOLDOWN_KEY) || '0');
      if (last && Date.now() - last < RELOAD_COOLDOWN_MS) return;
      sessionStorage.setItem(RELOAD_COOLDOWN_KEY, String(Date.now()));
    } catch {}
    reloadingRef.current = true;
    window.location.reload();
  };

  const checkForNewVersion = async (force = false) => {
    if (typeof window === 'undefined' || !CLIENT_BUILD_ID || CLIENT_BUILD_ID === 'dev' || CLIENT_BUILD_ID === 'local') return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    const now = Date.now();
    if (!force && now - lastCheckAtRef.current < MIN_FOCUS_GAP_MS) return;
    lastCheckAtRef.current = now;

    if (pendingUpdateRef.current) {
      triggerSafeReload();
      return;
    }

    try {
      const res = await fetch(`/version.json?_t=${now}`, { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      const liveBuildId = data?.buildId ? String(data.buildId) : '';
      if (liveBuildId && liveBuildId !== CLIENT_BUILD_ID) {
        pendingUpdateRef.current = true;
        triggerSafeReload();
      }
    } catch {}
  };

  useEffect(() => {
    if (pendingUpdateRef.current) {
      triggerSafeReload();
    } else {
      checkForNewVersion(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const initialTimer = setTimeout(() => {
      checkForNewVersion(true);
    }, 8000);

    const intervalId = setInterval(() => {
      checkForNewVersion(true);
    }, CHECK_INTERVAL_MS);

    const handleWakeup = () => {
      if (document.visibilityState === 'visible') {
        checkForNewVersion(false);
      }
    };

    const handleChunkOrActionMismatch = (ev: ErrorEvent | PromiseRejectionEvent) => {
      const msg =
        (ev as ErrorEvent)?.message ||
        String((ev as PromiseRejectionEvent)?.reason?.message || (ev as PromiseRejectionEvent)?.reason || '');
      if (/ChunkLoadError|Loading chunk \d+ failed|Failed to fetch dynamically imported module|Failed to find Server Action/i.test(msg)) {
        pendingUpdateRef.current = true;
        const curPath = window.location.pathname || '';
        if (!/\/(new|edit)$/.test(curPath)) {
          triggerSafeReload();
        }
      }
    };

    window.addEventListener('focus', handleWakeup);
    document.addEventListener('visibilitychange', handleWakeup);
    window.addEventListener('error', handleChunkOrActionMismatch);
    window.addEventListener('unhandledrejection', handleChunkOrActionMismatch);

    return () => {
      clearTimeout(initialTimer);
      clearInterval(intervalId);
      window.removeEventListener('focus', handleWakeup);
      document.removeEventListener('visibilitychange', handleWakeup);
      window.removeEventListener('error', handleChunkOrActionMismatch);
      window.removeEventListener('unhandledrejection', handleChunkOrActionMismatch);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return null;
}
