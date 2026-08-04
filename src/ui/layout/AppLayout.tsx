import { NavLink, Outlet } from 'react-router';
import { Moon, Sun, Monitor, Coins } from 'lucide-react';
import { cn } from '../cn';
import { useTheme, type Theme } from '../theme';
import { useSyncCounters } from '@/sync/useSyncCounters';
import { NAV_ITEMS } from './nav';
import { SyncIndicator } from './SyncIndicator';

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

/**
 * Sidebar on desktop, bottom bar on mobile.
 *
 * Both render the same route list, so a link can never exist in one and be
 * unreachable in the other.
 */
export function AppLayout() {
  // Keeps "pending" honest even when nothing has triggered a sync.
  useSyncCounters();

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
          <SyncIndicator />
          <ThemeToggle />
        </div>
      </header>

      {/* ---------------------------------------------------------- content */}
      <main className="min-w-0 flex-1">
        {/* Bottom padding clears the mobile nav bar. */}
        <div className="mx-auto w-full max-w-6xl px-4 py-6 pb-24 md:px-8 md:py-10 md:pb-10">
          <Outlet />
        </div>
      </main>

      {/* ------------------------------------------------- mobile bottom nav */}
      <nav
        aria-label="Main"
        className={cn(
          'fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-border',
          'bg-surface/95 backdrop-blur md:hidden',
          'pb-[env(safe-area-inset-bottom)]',
        )}
      >
        {NAV_ITEMS.filter((item) => item.primary).map(({ to, label, icon: Icon }) => (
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
      </nav>
    </div>
  );
}
