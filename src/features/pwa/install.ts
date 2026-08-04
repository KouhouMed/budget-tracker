/**
 * Install-prompt handling.
 *
 * Chrome fires `beforeinstallprompt` when it decides the app is installable and
 * lets the page defer it. Deferring is the point: the browser's own moment is
 * arbitrary, and a modal on first load asking to install an app the user has
 * not used yet is the reason people dismiss install prompts reflexively.
 *
 * **Non-nagging is a rule here, not a preference.** A dismissal is remembered
 * for {@link SNOOZE_DAYS} days, and there is exactly one place the prompt can
 * appear. If the browser never fires the event — Safari never does — nothing
 * shows at all rather than a fake "add to home screen" banner.
 *
 * The listener is registered at module load because the event fires early,
 * often before React has mounted, and it is not replayed.
 */

export const SNOOZE_DAYS = 30;

/** The event Chrome fires. Not in `lib.dom`, so it is described here. */
export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

let deferred: BeforeInstallPromptEvent | null = null;
const listeners = new Set<(available: boolean) => void>();

function announce(): void {
  for (const listener of listeners) listener(deferred !== null);
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    // Without this the browser shows its own mini-infobar and the deferred
    // prompt is never usable.
    event.preventDefault();
    deferred = event as BeforeInstallPromptEvent;
    announce();
  });

  window.addEventListener('appinstalled', () => {
    deferred = null;
    announce();
  });
}

/** Is there a prompt waiting to be shown? */
export function installAvailable(): boolean {
  return deferred !== null;
}

/** Subscribe to availability. Returns an unsubscribe. */
export function onInstallAvailability(listener: (available: boolean) => void): () => void {
  listeners.add(listener);
  listener(deferred !== null);
  return () => listeners.delete(listener);
}

/**
 * Show the browser's prompt.
 *
 * The event can only be used once; whatever the user chooses, it is discarded
 * afterwards, because calling `prompt()` twice throws.
 */
export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const event = deferred;
  if (!event) return 'unavailable';
  deferred = null;
  announce();
  try {
    await event.prompt();
    const { outcome } = await event.userChoice;
    return outcome;
  } catch {
    return 'dismissed';
  }
}

/** Already running as an installed app? Then there is nothing to offer. */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const iosStandalone = (navigator as { standalone?: boolean }).standalone === true;
  return iosStandalone || window.matchMedia('(display-mode: standalone)').matches;
}

/** Has the user dismissed the prompt recently enough that it should stay away? */
export function isSnoozed(dismissedAt: string | null, now: Date = new Date()): boolean {
  if (!dismissedAt) return false;
  const at = Date.parse(dismissedAt);
  if (!Number.isFinite(at)) return false;
  return now.getTime() - at < SNOOZE_DAYS * 86_400_000;
}
