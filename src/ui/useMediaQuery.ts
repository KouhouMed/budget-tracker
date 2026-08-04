import { useEffect, useState } from 'react';

/**
 * Track a CSS media query from JS.
 *
 * Only for cases where the *structure* differs between breakpoints — a
 * virtualised table cannot render eight columns on a phone and hide five of
 * them with CSS, because the row height and the grid template have to change
 * too. Anything that is purely visual stays in Tailwind.
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia(query).matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const list = window.matchMedia(query);
    const onChange = (event: MediaQueryListEvent): void => setMatches(event.matches);
    setMatches(list.matches);
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, [query]);

  return matches;
}

/** Tailwind's `md` breakpoint, the point where the sidebar and wide tables appear. */
export function useIsCompact(): boolean {
  return !useMediaQuery('(min-width: 768px)');
}

/** True when the user asked the OS to minimise motion. */
export function usePrefersReducedMotion(): boolean {
  return useMediaQuery('(prefers-reduced-motion: reduce)');
}
