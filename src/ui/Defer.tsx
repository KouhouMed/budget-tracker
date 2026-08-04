import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Render `children` only once the placeholder is near the viewport.
 *
 * Pairs with `React.lazy`: the chunk is not even requested until the user is
 * about to see it. That is what keeps a heavy dependency — the charting
 * library — out of the landing route's real cost on a phone, where the charts
 * are two screens down.
 *
 * Falls back to rendering immediately where `IntersectionObserver` is missing:
 * degrading to "loads a bit early" is fine, degrading to "never renders" is not.
 */
export function Defer({
  children,
  fallback,
  /** How far ahead of the viewport to start loading. */
  rootMargin = '400px',
  className,
}: {
  children: ReactNode;
  fallback?: ReactNode;
  rootMargin?: string;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(
    () => typeof IntersectionObserver === 'undefined',
  );

  useEffect(() => {
    if (visible) return;
    const node = ref.current;
    if (!node) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible, rootMargin]);

  return (
    <div ref={ref} className={className}>
      {visible ? children : fallback}
    </div>
  );
}
