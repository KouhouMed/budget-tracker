/**
 * The one place the install prompt appears outside Settings.
 *
 * Rules it follows, in order of how annoying breaking them would be:
 *
 * - It never appears unless the **browser** decided the app is installable.
 * - It never appears in an already-installed window.
 * - Dismissing it hides it for a month, and the dismissal is persisted, so a
 *   reload does not bring it straight back.
 * - It is a bar at the bottom of the content, not a modal: it can be ignored
 *   without being interacted with, which is what "non-nagging" means.
 */

import { useEffect, useState } from 'react';
import { Download, X } from 'lucide-react';

import { PREF_KEYS, useUiPref } from '@/ui/prefs';
import { Button } from '@/ui/Button';
import { installAvailable, isSnoozed, isStandalone, onInstallAvailability, promptInstall } from './install';

export function InstallPrompt() {
  const [available, setAvailable] = useState(installAvailable());
  const [dismissedAt, setDismissedAt] = useUiPref<string | null>(
    PREF_KEYS.installPromptDismissedAt,
    null,
  );

  useEffect(() => onInstallAvailability(setAvailable), []);

  if (!available || isStandalone() || isSnoozed(dismissedAt)) return null;

  return (
    <div
      role="region"
      aria-label="Install this app"
      className="fixed inset-x-3 bottom-20 z-20 mx-auto flex max-w-md items-center gap-3 rounded-[var(--radius-card)] border border-border bg-surface p-3 shadow-[var(--bt-shadow)] md:bottom-4 md:end-4 md:start-auto md:mx-0"
    >
      <Download className="size-4 shrink-0 text-accent" aria-hidden />
      <p className="min-w-0 flex-1 text-sm">
        Install Budget Tracker for offline use and its own window.
      </p>
      <Button
        size="sm"
        onClick={() => {
          void promptInstall().then((outcome) => {
            if (outcome !== 'accepted') setDismissedAt(new Date().toISOString());
          });
        }}
      >
        Install
      </Button>
      <button
        type="button"
        aria-label="Dismiss the install prompt for a month"
        onClick={() => setDismissedAt(new Date().toISOString())}
        className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-2 hover:text-text"
      >
        <X className="size-4" aria-hidden />
      </button>
    </div>
  );
}
