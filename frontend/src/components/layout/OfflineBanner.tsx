import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { WifiOff } from 'lucide-react';
import { useDemoFamily } from '../../context/DemoFamilyContext';
import { useDoseLogs } from '../../context/DoseLogContext';
import {
  NOTIFICATION_PREF_STORAGE_KEY,
  OFFLINE_SNAPSHOT_UPDATED_EVENT,
  buildOfflineSnapshot,
  formatSnapshotTimestamp,
  getBrowserNotificationState,
  readOfflineSnapshot,
  saveOfflineSnapshot,
} from '../../lib/remindersAndOffline';

export function OfflineBanner() {
  const { activeProfile, isSignedInMode } = useDemoFamily();
  const { todayDateKey, getTodayStatesForProfile } = useDoseLogs();

  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [lastUpdatedIso, setLastUpdatedIso] = useState<string | null>(
    () => readOfflineSnapshot()?.updatedAt ?? null,
  );
  const notifiedIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    const onSnapshotUpdated = () => {
      setLastUpdatedIso(readOfflineSnapshot()?.updatedAt ?? null);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener(OFFLINE_SNAPSHOT_UPDATED_EVENT, onSnapshotUpdated);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener(OFFLINE_SNAPSHOT_UPDATED_EVENT, onSnapshotUpdated);
    };
  }, []);

  // Keep the local offline snapshot of today's schedule + emergency card fresh while online
  useEffect(() => {
    if (!isOnline) return;
    const todayStates = getTodayStatesForProfile(activeProfile.id);
    const snapshot = buildOfflineSnapshot({
      profile: activeProfile,
      todayDateKey,
      todayStates,
      isDemo: !isSignedInMode,
    });
    saveOfflineSnapshot(snapshot);
    setLastUpdatedIso(snapshot.updatedAt);
  }, [isOnline, activeProfile, todayDateKey, getTodayStatesForProfile, isSignedInMode]);

  // In-tab dose reminder check (runs once per minute while app tab is open & enabled)
  useEffect(() => {
    const checkDueDoses = () => {
      if (getBrowserNotificationState() !== 'granted') return;
      try {
        if (localStorage.getItem(NOTIFICATION_PREF_STORAGE_KEY) !== 'true') return;
      } catch {
        return;
      }

      const now = new Date();
      const nowMinutes = now.getHours() * 60 + now.getMinutes();
      const todayStates = getTodayStatesForProfile(activeProfile.id);

      for (const state of todayStates) {
        if (state.status !== 'pending' && state.status !== 'snoozed') continue;
        const diff = nowMinutes - state.dose.scheduledMinutes;
        if (diff >= 0 && diff <= 5) {
          const dedupeKey = `${todayDateKey}:${state.dose.id}`;
          if (notifiedIdsRef.current.has(dedupeKey)) continue;
          notifiedIdsRef.current.add(dedupeKey);
          try {
            new Notification(`Time for ${state.dose.medicineName}`, {
              body: `${activeProfile.shortName}: ${state.dose.foodInstruction} (${state.dose.timeLabel})`,
              tag: dedupeKey,
            });
          } catch {
            // Browser blocked constructor in this context
          }
        }
      }
    };

    checkDueDoses();
    const timer = window.setInterval(checkDueDoses, 60_000);
    return () => window.clearInterval(timer);
  }, [activeProfile.id, activeProfile.shortName, getTodayStatesForProfile, todayDateKey]);

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="print:hidden border-b border-caution-fg/35 bg-caution-bg px-3 py-3 text-caution-fg sm:px-6"
    >
      <div className="mx-auto flex w-full max-w-[1144px] flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 type-caption font-bold">
          <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            Offline: last updated at {formatSnapshotTimestamp(lastUpdatedIso)}. Showing saved
            schedule and emergency card only; safety checks cannot run offline.
          </span>
        </p>
        <Link
          to="/app/offline"
          className="inline-flex min-h-[44px] items-center type-caption font-bold text-ink underline"
        >
          View offline snapshot
        </Link>
      </div>
    </div>
  );
}
