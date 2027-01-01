import { useEffect, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { Bell, Check, Clock, Video, X } from 'lucide-react';
import { SidebarNav } from './SidebarNav';
import { BottomTabBar } from './BottomTabBar';
import { UtilityBar } from './UtilityBar';
import { UtilitySheets } from './UtilitySheets';
import { CommandSearchOverlay } from './CommandSearchOverlay';
import { GuestSampleBanner } from './GuestSampleBanner';
import { OfflineBanner } from './OfflineBanner';
import { SessionStatusBanner } from './SessionStatusBanner';
import { PageListenBar } from './PageListenBar';
import { SiteFooter } from './SiteFooter';
import { useAppSettings } from '../../context/AppSettingsContext';
import { useReminders } from '../../hooks/useReminders';

export function AppShell() {
  const { pathname } = useLocation();
  const { announcement } = useAppSettings();
  const [searchOpen, setSearchOpen] = useState(false);
  const [notifCenterOpen, setNotifCenterOpen] = useState(false);

  useEffect(() => {
    setSearchOpen(false);
    setNotifCenterOpen(false);
  }, [pathname]);
  const {
    activeReminders,
    notificationCenterItems,
    unreadCount,
    markAllRead,
    dismissReminder,
    handleTakeDose,
    handleSnoozeDose,
    handleTakeDoseById,
    handleSnoozeDoseById,
    handleJoinVisit,
  } = useReminders();

  // Open local search overlay with Ctrl+K / Cmd+K or "/" (when not typing in a field)
  useEffect(() => {
    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isEditable =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        Boolean(target?.isContentEditable);

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen((prev) => !prev);
        return;
      }

      if (event.key === '/' && !isEditable && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        setSearchOpen(true);
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, []);

  return (
    <div className="app-depth-shell flex min-h-dvh text-ink">
      {/* Fixed mid-tone blurred colour blobs behind app content */}
      <div className="app-depth-blobs print:hidden" aria-hidden="true">
        <div className="app-depth-blob-teal" />
        <div className="app-depth-blob-seagreen" />
        <div className="app-depth-blob-blue" />
      </div>

      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-primary focus:px-5 focus:py-3 focus:font-bold focus:text-on-primary"
      >
        Skip to main content
      </a>

      <div className="relative z-10 md:flex">
        <SidebarNav />
      </div>

      <div className="relative z-10 flex min-w-0 flex-1 flex-col">
        <div className="print:hidden">
          <UtilityBar
            variant="app"
            onOpenSearch={() => setSearchOpen(true)}
            notificationUnreadCount={unreadCount}
            onToggleNotificationCenter={() => {
              setNotifCenterOpen((prev) => {
                const next = !prev;
                if (next) markAllRead();
                return next;
              });
            }}
          />
          {notifCenterOpen && (
            <section
              role="region"
              aria-label="Notification center"
              className="mx-auto mt-2 w-full max-w-[1144px] px-3 sm:px-6"
            >
              <div className="rounded-[24px] border border-border-subtle bg-card p-4 sm:p-5 shadow-[0_12px_32px_rgba(11,79,92,0.16)] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-3">
                  <div className="flex items-center gap-2">
                    <Bell className="h-5 w-5 text-primary" aria-hidden="true" />
                    <h2 className="type-heading text-ink">Notification center</h2>
                  </div>
                  <div className="flex items-center gap-2">
                    <Link
                      to="/app/offline"
                      onClick={() => setNotifCenterOpen(false)}
                      className="inline-flex min-h-[40px] items-center rounded-full border border-border-subtle bg-canvas px-3.5 type-caption font-bold text-primary no-underline hover:bg-subtle"
                    >
                      Reminder settings
                    </Link>
                    <button
                      type="button"
                      onClick={() => setNotifCenterOpen(false)}
                      aria-label="Close notification center"
                      className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-full border border-border-subtle bg-canvas text-ink hover:bg-subtle"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {notificationCenterItems.length === 0 ? (
                  <p className="py-2 type-body text-muted">
                    No doses are due right now. Due reminders always appear here even without
                    browser push permission.
                  </p>
                ) : (
                  <ul className="space-y-2.5">
                    {notificationCenterItems.map((entry) => (
                      <li
                        key={entry.id}
                        className="flex flex-col gap-3 rounded-[18px] border border-border-subtle bg-canvas p-3.5 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0">
                          <p className="type-caption font-bold text-primary">
                            {entry.title} · {entry.timeLabel}
                          </p>
                          <p className="type-body font-bold text-ink">{entry.body}</p>
                        </div>
                        {entry.doseId && (
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleTakeDoseById(entry.doseId!)}
                              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-primary px-4 type-caption font-bold text-on-primary hover:bg-primary-hover"
                            >
                              <Check className="h-4 w-4" aria-hidden="true" />
                              <span>Taken</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSnoozeDoseById(entry.doseId!)}
                              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-border-subtle bg-card px-4 type-caption font-bold text-ink hover:bg-subtle"
                            >
                              <Clock className="h-4 w-4 text-primary" aria-hidden="true" />
                              <span>Snooze 10 min</span>
                            </button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          )}
          <GuestSampleBanner />
          <OfflineBanner />
          <SessionStatusBanner />
          {activeReminders.length > 0 && (
            <div
              role="region"
              aria-label="Active reminders"
              aria-live="polite"
              className="mx-auto w-full max-w-[1144px] space-y-2 px-3 pt-2 sm:px-6"
            >
              {activeReminders.map((reminder) => (
                <div
                  key={reminder.id}
                  className="flex flex-col gap-3 rounded-[20px] border border-primary/40 bg-card p-4 shadow-[0_8px_24px_rgba(11,79,92,0.14)] sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <Bell className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="type-caption font-bold text-primary">{reminder.title}</p>
                      <p className="type-body font-bold text-ink">{reminder.inAppBody}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {reminder.actions.includes('take') && (
                      <button
                        type="button"
                        onClick={() => handleTakeDose(reminder)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-primary px-4 type-caption font-bold text-on-primary hover:bg-primary-hover"
                      >
                        <Check className="h-4 w-4" aria-hidden="true" />
                        <span>I took it</span>
                      </button>
                    )}
                    {reminder.actions.includes('snooze') && (
                      <button
                        type="button"
                        onClick={() => handleSnoozeDose(reminder)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-border-subtle bg-canvas px-4 type-caption font-bold text-ink hover:bg-subtle"
                      >
                        <Clock className="h-4 w-4 text-primary" aria-hidden="true" />
                        <span>Snooze 10 min</span>
                      </button>
                    )}
                    {reminder.actions.includes('join') && reminder.joinUrl && (
                      <button
                        type="button"
                        onClick={() => handleJoinVisit(reminder)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-primary px-4 type-caption font-bold text-on-primary hover:bg-primary-hover"
                      >
                        <Video className="h-4 w-4" aria-hidden="true" />
                        <span>Join</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => dismissReminder(reminder.id)}
                      aria-label="Dismiss reminder"
                      className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-border-subtle bg-canvas px-3 type-caption font-bold text-muted hover:bg-subtle hover:text-ink"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                      <span>Dismiss</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <main
          id="main-content"
          tabIndex={-1}
          className="mx-auto w-full max-w-[1144px] flex-1 px-4 pb-10 pt-5 sm:px-6 md:pb-12 md:pt-8 print:max-w-none print:p-0"
        >
          <PageListenBar />
          <Outlet />
        </main>

        <SiteFooter hasMobileTabBar />
      </div>

      <div className="relative z-20 print:hidden">
        <BottomTabBar />
        <UtilitySheets />
        <CommandSearchOverlay open={searchOpen} onClose={() => setSearchOpen(false)} />
      </div>

      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
    </div>
  );
}
