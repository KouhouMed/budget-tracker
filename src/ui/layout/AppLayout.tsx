import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { NavLink, Outlet } from 'react-router';
import { Loader2, Moon, Sun, Monitor, Coins, Search, MoreHorizontal } from 'lucide-react';
import { cn } from '../cn';
import { Sheet, SheetContent, SheetTrigger } from '../Sheet';
import { useTheme, type Theme } from '../theme';
import { useSyncCounters } from '@/sync/useSyncCounters';
import { NAV_ITEMS } from './nav';
import { SyncIndicator } from './SyncIndicator';

/**
 * The palette pulls in the transaction editor (it opens one when you pick a
 * result), which pulls in the pickers and the entry maths. Loading all of that
 * to render a layout nobody has pressed Cmd-K in yet is what puts it in the
 * first-paint bundle; loading it on first open costs a few hundred milliseconds
 * once, off the critical path.
 */
const CommandPalette = lazy(() =>
  import('@/features/search/CommandPalette').then((m) => ({ default: m.CommandPalette })),
);

/**
 * The install bar only ever renders when the browser has offered a prompt, so
 * loading it lazily costs nothing on the overwhelming majority of visits and
 * keeps the PWA plumbing out of the first-paint bundle.
 */
const InstallPrompt = lazy(() =>
  import('@/features/pwa/InstallPrompt').then((m) => ({ default: m.InstallPrompt })),
);

const THEME_CYCLE: Theme[] = ['light', 'dark', 'system'];
const THEME_ICONS = { light: Sun, dark: Moon, system: Monitor } as const;
const THEME_LABELS = { light: 'Light theme', dark: 'Dark theme', system: 'Follow system theme' } as const;

function ThemeToggle({ className }: { className?: string }) {
  const { theme, setTheme } = useTheme();
  const Icon = THEME_ICONS[theme];

  return (
    <button
      type="button"
      onClick={() => setTheme(THEME_CYCLE[(THEME_CYCLE.indexOf(theme) + 1) % THEME_CYCLE.length] as Theme)}
      aria-label={THEME_LABELS[theme]}
      title={THEME_LABELS[theme]}
      className={cn(
        'inline-flex size-8 items-center justify-center rounded-md text-muted',
        'transition-colors hover:bg-surface-2 hover:text-text',
        className,
      )}
    >
      <Icon className="size-4" />
    </button>
  );
}

function SearchTrigger({ onOpen }: { onOpen(): void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        'flex w-full items-center gap-2 rounded-[var(--radius-card)] border border-border',
        'bg-surface-2/60 px-3 py-1.5 text-sm text-faint transition-colors',
        'hover:border-border-strong hover:text-muted',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
      )}
    >
      <Search className="size-3.5 shrink-0" aria-hidden />
      <span className="flex-1 text-left">Search…</span>
      <kbd className="rounded border border-border px-1 py-0.5 text-[0.625rem]">⌘K</kbd>
    </button>
  );
}

/**
 * Sidebar on desktop, bottom bar on mobile.
 *
 * Both render the same route list, so a link can never exist in one and be
 * unreachable in the other.
 */
export function AppLayout() {
  // Keeps "pending" honest even when nothing has triggered a sync.
  useSyncCounters();

  // The shortcut lives here rather than inside the palette, so the palette's
  // chunk is not needed to know that Cmd-K was pressed.
  const [searchOpen, setSearchOpen] = useState(false);
  const openSearch = useCallback(() => setSearchOpen(true), []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const key = event.key.toLowerCase();
      const typing =
        event.target instanceof HTMLElement &&
        (event.target.tagName === 'INPUT' ||
          event.target.tagName === 'TEXTAREA' ||
          event.target.tagName === 'SELECT' ||
          event.target.isContentEditable);

      if ((key === 'k' && (event.metaKey || event.ctrlKey)) || (key === '/' && !typing)) {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div className="flex min-h-dvh flex-col md:flex-row">
      {/* ---------------------------------------------------- desktop sidebar */}
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-border bg-surface md:flex">
        <div className="flex items-center gap-2.5 px-5 py-5">
          <span className="flex size-8 items-center justify-center rounded-lg bg-accent text-accent-fg">
            <Coins className="size-4" />
          </span>
          <span className="text-sm font-semibold tracking-tight">Budget Tracker</span>
        </div>

        <div className="px-3 pb-3">
          <SearchTrigger onOpen={openSearch} />
        </div>

        <nav className="flex-1 space-y-0.5 px-3" aria-label="Main">
          {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-3 rounded-[var(--radius-card)] px-3 py-2 text-sm font-medium transition-colors',
                  isActive ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface-2 hover:text-text',
                )
              }
            >
              <Icon className="size-4 shrink-0" />
              {label}
            </NavLink>
          ))}
        </nav>

        <div className="flex items-center justify-between gap-2 border-t border-border px-4 py-3">
          <SyncIndicator className="min-w-0" />
          <ThemeToggle />
        </div>
      </aside>

      {/* ------------------------------------------------------ mobile header */}
      <header className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-border bg-surface/90 px-4 py-3 backdrop-blur md:hidden">
        <div className="flex items-center gap-2">
          <span className="flex size-7 items-center justify-center rounded-md bg-accent text-accent-fg">
            <Coins className="size-3.5" />
          </span>
          <span className="text-sm font-semibold tracking-tight">Budget Tracker</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Search"
            onClick={openSearch}
            className="inline-flex size-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-text"
          >
            <Search className="size-4" />
          </button>
          <SyncIndicator />
          <ThemeToggle />
        </div>
      </header>

      {/* ---------------------------------------------------------- content */}
      <main className="min-w-0 flex-1">
        {/* Bottom padding clears the mobile nav bar. */}
        <div className="mx-auto w-full max-w-6xl px-4 py-6 pb-24 md:px-8 md:py-10 md:pb-10">
          <Suspense
            fallback={
              <div className="flex min-h-64 items-center justify-center">
                <Loader2 className="size-5 animate-spin text-muted" aria-label="Loading" />
              </div>
            }
          >
            <Outlet />
          </Suspense>
        </div>
      </main>

      {searchOpen ? (
        <Suspense fallback={null}>
          <CommandPalette open onOpenChange={setSearchOpen} />
        </Suspense>
      ) : null}

      <Suspense fallback={null}>
        <InstallPrompt />
      </Suspense>

      {/* ------------------------------------------------- mobile bottom nav */}
      {/*
        Five slots, and more than five destinations. The four most-used routes
        get a slot each and everything else lives behind "More" — a bottom bar
        that silently drops a route is a route that does not exist on a phone.
      */}
      <nav
        aria-label="Main"
        className={cn(
          'fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-border',
          'bg-surface/95 backdrop-blur md:hidden',
          'pb-[env(safe-area-inset-bottom)]',
        )}
      >
        {NAV_ITEMS.filter((item) => item.primary)
          .slice(0, 4)
          .map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                cn(
                  'flex flex-col items-center gap-1 py-2.5 text-[0.6875rem] font-medium transition-colors',
                  isActive ? 'text-accent' : 'text-muted',
                )
              }
            >
              <Icon className="size-5" />
              {label}
            </NavLink>
          ))}

        <Sheet>
          <SheetTrigger asChild>
            <button
              type="button"
              className="flex flex-col items-center gap-1 py-2.5 text-[0.6875rem] font-medium text-muted transition-colors"
            >
              <MoreHorizontal className="size-5" />
              More
            </button>
          </SheetTrigger>
          <SheetContent title="Go to">
            <div className="grid grid-cols-2 gap-2 pb-2">
              {NAV_ITEMS.filter((item) => !item.primary || NAV_ITEMS.filter((i) => i.primary).indexOf(item) >= 4).map(
                ({ to, label, icon: Icon }) => (
                  <NavLink
                    key={to}
                    to={to}
                    className={({ isActive }) =>
                      cn(
                        'flex items-center gap-3 rounded-[var(--radius-card)] px-3 py-3 text-sm font-medium',
                        isActive ? 'bg-accent-soft text-accent' : 'bg-surface-2 text-text',
                      )
                    }
                  >
                    <Icon className="size-4 shrink-0" />
                    {label}
                  </NavLink>
                ),
              )}
            </div>
          </SheetContent>
        </Sheet>
      </nav>
    </div>
  );
}
