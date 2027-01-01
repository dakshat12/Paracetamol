import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

function resetScrollToTop(): void {
  try {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
  } catch {
    window.scrollTo(0, 0);
  }

  document.documentElement.scrollTop = 0;
  document.body.scrollTop = 0;
  if (document.scrollingElement) {
    document.scrollingElement.scrollTop = 0;
  }

  const mainEl = document.getElementById('main-content');
  if (mainEl) {
    mainEl.scrollTop = 0;
    let parent = mainEl.parentElement;
    while (parent) {
      if (parent.scrollTop > 0) {
        parent.scrollTop = 0;
      }
      parent = parent.parentElement;
    }
  }
}

function focusTopOfPage(): void {
  const mainEl = document.getElementById('main-content');
  const heading =
    mainEl?.querySelector<HTMLElement>('h1') ?? document.querySelector<HTMLElement>('h1');
  const target = heading ?? mainEl;
  if (!target) return;

  if (!target.hasAttribute('tabindex')) {
    target.setAttribute('tabindex', '-1');
  }
  target.setAttribute('data-route-focus', 'true');
  target.focus({ preventScroll: true });
}

/**
 * Globally resets scroll position to the top on route pathname changes (instant,
 * respecting prefers-reduced-motion) and moves keyboard/screen-reader focus to
 * the top heading of the new page without triggering a mouse focus outline.
 *
 * Does NOT reset scroll on query-string or in-page state changes, and preserves
 * browser Back/Forward scroll restoration on POP navigations.
 */
export function RouteScrollManager() {
  const { pathname, hash } = useLocation();
  const navigationType = useNavigationType();
  const prevPathnameRef = useRef<string>(pathname);
  const hashRef = useRef<string>(hash);
  const navTypeRef = useRef(navigationType);
  hashRef.current = hash;
  navTypeRef.current = navigationType;

  useLayoutEffect(() => {
    if (prevPathnameRef.current === pathname) {
      return;
    }
    prevPathnameRef.current = pathname;

    // Allow browser Back/Forward to restore previous scroll position
    if (navTypeRef.current === 'POP') {
      return;
    }

    const targetHash = hashRef.current;
    if (!targetHash) {
      resetScrollToTop();
    }

    const rafId = window.requestAnimationFrame(() => {
      if (targetHash) {
        const hashId = targetHash.replace(/^#/, '');
        const hashTarget = hashId ? document.getElementById(hashId) : null;
        if (hashTarget) {
          hashTarget.scrollIntoView({ behavior: 'instant' as ScrollBehavior, block: 'start' });
          if (!hashTarget.hasAttribute('tabindex')) {
            hashTarget.setAttribute('tabindex', '-1');
          }
          hashTarget.setAttribute('data-route-focus', 'true');
          hashTarget.focus({ preventScroll: true });
          return;
        }
      }

      resetScrollToTop();
      focusTopOfPage();
    });

    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [pathname]);

  return null;
}
