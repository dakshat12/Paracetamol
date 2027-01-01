import { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Bell,
  Globe,
  HelpCircle,
  LogOut,
  Menu,
  PhoneCall,
  Search,
  User,
  Volume2,
  X,
} from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { LANGUAGE_OPTIONS, useAppSettings } from '../../context/AppSettingsContext';
import { useAuth } from '../../context/AuthContext';
import { useDemoFamily } from '../../context/DemoFamilyContext';
import { BrandLogo } from '../brand/BrandLogo';

interface UtilityBarProps {
  showBrand?: boolean;
  variant?: 'app' | 'landing';
  onOpenSearch?: () => void;
  notificationUnreadCount?: number;
  onToggleNotificationCenter?: () => void;
}

export function UtilityBar({
  showBrand = false,
  variant = 'app',
  onOpenSearch,
  notificationUnreadCount = 0,
  onToggleNotificationCenter,
}: UtilityBarProps) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { language, openLanguage, openHelp, openEmergency } = useAppSettings();
  const { user, role, isDoctorDemo, signOut } = useAuth();
  const { isSignedInMode } = useDemoFamily();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const menuDialogRef = useRef<HTMLDivElement | null>(null);
  const closingFromNavRef = useRef(false);

  // Close mobile menu sheet automatically when route changes
  useEffect(() => {
    if (menuOpen) {
      closingFromNavRef.current = true;
      setMenuOpen(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  const currentLang =
    LANGUAGE_OPTIONS.find((item) => item.code === language) ?? LANGUAGE_OPTIONS[0];

  const isPatientAppShell = variant === 'app' && Boolean(onOpenSearch);
  const isDoctor = role === 'doctor';
  const appHomeTo = isDoctor ? '/doctor' : '/app';
  const showSignOut =
    variant === 'app' && ((isSignedInMode && Boolean(user)) || (isDoctor && (Boolean(user) || isDoctorDemo)));

  useEffect(() => {
    if (!menuOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      const firstFocusable = menuDialogRef.current?.querySelector<HTMLElement>(
        'a[href], button:not([disabled])',
      );
      firstFocusable?.focus();
    }, 20);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMenuOpen(false);
        return;
      }
      if (event.key === 'Tab' && menuDialogRef.current) {
        const focusables = Array.from(
          menuDialogRef.current.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled])',
          ),
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (event.shiftKey) {
          if (!active || active === first || !menuDialogRef.current.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !menuDialogRef.current.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
      if (closingFromNavRef.current) {
        closingFromNavRef.current = false;
      } else {
        menuTriggerRef.current?.focus();
      }
    };
  }, [menuOpen]);

  // Floating frosted bar (0.75 opacity, blur 16px, saturate 1.2, 1px hairline border).
  // Reverts cleanly to solid surface when backdrop-filter is unsupported, under
  // prefers-reduced-transparency, or in high-contrast mode.
  const headerWrapClass =
    variant === 'landing'
      ? 'sticky top-0 z-30 px-2 pb-1.5 pt-2 sm:px-6 md:-mb-[88px] md:pb-0 md:pt-5 print:hidden'
      : 'sticky top-0 z-30 px-2 pt-2 sm:px-6 md:pt-3 print:hidden';

  const barSurfaceClass =
    variant === 'landing'
      ? 'frosted-floating-nav max-w-6xl min-h-[64px] rounded-[24px] px-3.5 py-2 sm:rounded-full sm:px-5'
      : 'frosted-floating-nav max-w-[1144px] min-h-[60px] rounded-[22px] px-3 py-1.5 sm:rounded-full sm:px-4';

  const quietBtnClass =
    'inline-flex min-h-[48px] items-center gap-1.5 whitespace-nowrap rounded-[12px] px-3 type-caption font-bold text-ink transition-colors hover:bg-card/85 no-underline';

  const emergencyBtnClass =
    'inline-flex min-h-[48px] items-center gap-2 whitespace-nowrap rounded-full border border-border-subtle bg-card px-4 type-caption font-semibold text-ink transition-colors hover:border-danger-fg/40 hover:bg-danger-bg/40';

  const mobileSheetItemClass =
    'flex min-h-[48px] w-full items-center gap-3 rounded-[14px] px-4 py-2.5 text-left type-body font-semibold text-ink no-underline transition-colors hover:bg-subtle';

  const triggerListen = () => {
    setMenuOpen(false);
    const listenBtn = document.querySelector<HTMLButtonElement>(
      'button[aria-label*="Listen"], button[aria-label*="Read"]',
    );
    if (listenBtn) {
      listenBtn.click();
    }
  };

  return (
    <header className={headerWrapClass}>
      {/* Phone slim single-row header (~56px tall, <= 64px) — hidden at >= 768px */}
      <div className="frosted-floating-nav mx-auto flex h-[56px] w-full items-center justify-between gap-1 rounded-full px-2 sm:px-2.5 md:hidden">
        <Link
          to={isPatientAppShell ? appHomeTo : '/'}
          aria-label={isPatientAppShell ? 'Paracetamol Home' : 'Paracetamol'}
          className="inline-flex min-h-[44px] min-w-0 items-center gap-1.5 rounded-full px-1 no-underline overflow-hidden"
        >
          <BrandLogo size="sm" showWordmark={false} />
          <span className="font-display text-[20px] font-semibold tracking-[-0.02em] text-ink truncate">
            Paracetamol
          </span>
        </Link>

        <div
          className="flex shrink-0 items-center gap-1"
          role="toolbar"
          aria-label="Mobile quick controls"
        >
          {isPatientAppShell && onToggleNotificationCenter && (
            <button
              type="button"
              onClick={onToggleNotificationCenter}
              aria-label={
                notificationUnreadCount > 0
                  ? `Notifications (${notificationUnreadCount} due)`
                  : 'Notifications'
              }
              className="relative inline-flex h-[44px] min-w-[44px] items-center justify-center rounded-full border border-border-subtle bg-card px-2 text-ink hover:bg-subtle"
            >
              <Bell className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              {notificationUnreadCount > 0 && (
                <span className="absolute -right-0.5 -top-0.5 inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-danger-fg px-1 text-[11px] font-bold text-white">
                  {notificationUnreadCount > 9 ? '9+' : notificationUnreadCount}
                </span>
              )}
              <span className="sr-only">Notifications</span>
            </button>
          )}

          <button
            type="button"
            onClick={openLanguage}
            aria-label={`Language (${currentLang.nativeLabel})`}
            className="inline-flex h-[44px] min-w-[44px] items-center justify-center rounded-full border border-border-subtle bg-card px-2 text-ink hover:bg-subtle"
          >
            <Globe className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <span className="sr-only">Language</span>
          </button>

          <button
            ref={menuTriggerRef}
            type="button"
            onClick={() => setMenuOpen(true)}
            aria-label="Menu"
            aria-haspopup="dialog"
            aria-expanded={menuOpen}
            aria-controls="mobile-header-menu-sheet"
            className="inline-flex h-[44px] min-w-[44px] items-center justify-center rounded-full border border-border-subtle bg-card px-2 text-ink hover:bg-subtle"
          >
            <Menu className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <span className="sr-only">Menu</span>
          </button>

          <button
            type="button"
            onClick={openEmergency}
            aria-label="Emergency"
            className="inline-flex h-[44px] items-center gap-1.5 whitespace-nowrap rounded-full border border-border-subtle bg-card px-2.5 sm:px-3 text-[13px] font-semibold text-ink hover:border-danger-fg/40 hover:bg-danger-bg/40"
          >
            <PhoneCall className="h-4 w-4 shrink-0 text-danger-fg" aria-hidden="true" />
            <span className="inline sm:hidden">112</span>
            <span className="hidden sm:inline">Emergency</span>
          </button>
        </div>
      </div>

      {/* Desktop / tablet floating bar (>= 768px) — unchanged */}
      <div
        className={`mx-auto hidden w-full flex-wrap items-center justify-between gap-2 md:flex ${barSurfaceClass}`}
      >
        {showBrand ? (
          <Link
            to="/"
            className="inline-flex min-h-[48px] items-center rounded-[12px] px-1.5 no-underline"
          >
            <BrandLogo />
          </Link>
        ) : (
          <Link
            to={isPatientAppShell ? appHomeTo : '/'}
            aria-label={isPatientAppShell ? 'Paracetamol Home' : 'Paracetamol'}
            className="inline-flex min-h-[48px] items-center rounded-[12px] px-1.5 no-underline md:hidden"
          >
            <BrandLogo size="sm" />
          </Link>
        )}

        <div
          className="flex flex-wrap items-center gap-1"
          role="toolbar"
          aria-label="Quick help and safety controls"
        >
          {isPatientAppShell && (
            <Link to="/" className={quietBtnClass}>
              <ArrowUpRight className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              <span>Landing page</span>
            </Link>
          )}

          {isPatientAppShell && onOpenSearch && (
            <button
              type="button"
              onClick={onOpenSearch}
              aria-keyshortcuts="Control+K Meta+K /"
              className={quietBtnClass}
            >
              <Search className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              <span>Search</span>
            </button>
          )}

          {isPatientAppShell && onToggleNotificationCenter && (
            <button
              type="button"
              onClick={onToggleNotificationCenter}
              aria-label={
                notificationUnreadCount > 0
                  ? `Notifications (${notificationUnreadCount} due)`
                  : 'Notifications'
              }
              className={`${quietBtnClass} relative`}
            >
              <Bell className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              <span>Alerts</span>
              {notificationUnreadCount > 0 && (
                <span className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-danger-fg px-1.5 text-[11px] font-bold text-white">
                  {notificationUnreadCount > 9 ? '9+' : notificationUnreadCount}
                </span>
              )}
            </button>
          )}

          <button type="button" onClick={openLanguage} className={quietBtnClass}>
            <Globe className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <span>{currentLang.code === 'en' ? 'Language' : currentLang.nativeLabel}</span>
          </button>

          <button type="button" onClick={openHelp} className={quietBtnClass}>
            <HelpCircle className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <span>Help</span>
          </button>

          <button type="button" onClick={openEmergency} className={emergencyBtnClass}>
            <PhoneCall className="h-4 w-4 shrink-0 text-danger-fg" aria-hidden="true" />
            <span>Emergency</span>
          </button>

          {isPatientAppShell &&
            (isDoctor ? (
              <Link to="/doctor/profile" className={quietBtnClass}>
                <User className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                <span>Profile</span>
              </Link>
            ) : (
              <Link to="/app/profile" className={quietBtnClass}>
                <User className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                <span>Profile</span>
              </Link>
            ))}

          {showSignOut && (
            <button
              type="button"
              onClick={() => {
                void signOut().then(() => navigate('/', { replace: true }));
              }}
              className={quietBtnClass}
            >
              <LogOut className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              <span>{isDoctorDemo ? 'Exit demo' : 'Sign out'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Focus-trapped mobile menu sheet (< 768px) */}
      {menuOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end bg-ink/45 p-0 md:hidden print:hidden"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setMenuOpen(false);
            }
          }}
        >
          <div
            id="mobile-header-menu-sheet"
            ref={menuDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="mobile-menu-title"
            className="w-full space-y-2 rounded-t-[28px] border border-border-subtle bg-card p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-[0_-12px_40px_rgba(11,79,92,0.22)]"
          >
            <div className="flex items-center justify-between border-b border-border-subtle pb-3">
              <h2 id="mobile-menu-title" className="type-heading text-ink">
                Menu
              </h2>
              <button
                type="button"
                onClick={() => setMenuOpen(false)}
                aria-label="Close menu"
                className="inline-flex h-[44px] min-w-[44px] items-center justify-center rounded-full border border-border-subtle bg-subtle px-3 text-ink hover:bg-card"
              >
                <X className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="sr-only">Close</span>
              </button>
            </div>

            <nav aria-label="Menu options" className="space-y-1 pt-1">
              {isPatientAppShell && onOpenSearch && (
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenSearch();
                  }}
                  className={mobileSheetItemClass}
                >
                  <Search className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                  <span>Search</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  openHelp();
                }}
                className={mobileSheetItemClass}
              >
                <HelpCircle className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                <span>Help</span>
              </button>

              <button type="button" onClick={triggerListen} className={mobileSheetItemClass}>
                <Volume2 className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                <span>Listen</span>
              </button>

              {isPatientAppShell && (
                <Link
                  to={isDoctor ? '/doctor/profile' : '/app/profile'}
                  onClick={() => {
                    closingFromNavRef.current = true;
                    setMenuOpen(false);
                  }}
                  className={mobileSheetItemClass}
                >
                  <User className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                  <span>Profile</span>
                </Link>
              )}

              <Link
                to="/"
                onClick={() => {
                  closingFromNavRef.current = true;
                  setMenuOpen(false);
                }}
                className={mobileSheetItemClass}
              >
                <ArrowUpRight className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                <span>Landing page</span>
              </Link>

              {showSignOut && (
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    void signOut().then(() => navigate('/', { replace: true }));
                  }}
                  className={mobileSheetItemClass}
                >
                  <LogOut className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
                  <span>{isDoctorDemo ? 'Exit demo' : 'Sign out'}</span>
                </button>
              )}
            </nav>
          </div>
        </div>
      )}
    </header>
  );
}
