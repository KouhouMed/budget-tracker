import * as RadixToast from '@radix-ui/react-toast';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { cn } from './cn';

export type ToastTone = 'info' | 'success' | 'warning' | 'error';

export interface ToastAction {
  label: string;
  onClick(): void;
  /** Screen-reader text for the alternate, non-toast route to the same action. */
  altText?: string;
}

export interface ToastOptions {
  title: ReactNode;
  description?: ReactNode;
  tone?: ToastTone;
  /** Milliseconds. Errors default to staying until dismissed. */
  duration?: number;
  /**
   * A single follow-up action — in practice always "Undo". Destructive
   * operations are cheap to offer back because deletes are soft: undoing one is
   * a re-save, not a resurrection.
   */
  action?: ToastAction;
}

interface ToastRecord extends ToastOptions {
  id: number;
}

interface ToastApi {
  toast(options: ToastOptions): void;
  success(title: ReactNode, description?: ReactNode): void;
  error(title: ReactNode, description?: ReactNode): void;
  /** Confirm a destructive action and offer it back, for as long as it is offered. */
  undoable(title: ReactNode, description: ReactNode, undo: () => void): void;
}

const ToastContext = createContext<ToastApi | null>(null);

const ICONS: Record<ToastTone, typeof Info> = {
  info: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  error: XCircle,
};

const TONE_CLASSES: Record<ToastTone, string> = {
  info: 'text-accent',
  success: 'text-positive',
  warning: 'text-warning',
  error: 'text-negative',
};

let nextId = 1;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastRecord[]>([]);

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((t) => t.id !== id));
  }, []);

  const api = useMemo<ToastApi>(() => {
    const toast = (options: ToastOptions): void => {
      setToasts((current) => [...current, { ...options, id: nextId++ }]);
    };
    return {
      toast,
      success: (title, description) => toast({ title, description, tone: 'success' }),
      // An error the user did not see is an error that will be reported twice,
      // so errors stay until dismissed.
      error: (title, description) => toast({ title, description, tone: 'error', duration: Infinity }),
      undoable: (title, description, undo) =>
        toast({
          title,
          description,
          tone: 'success',
          // Long enough to read the sentence and reach for the button.
          duration: 10_000,
          action: { label: 'Undo', onClick: undo, altText: 'Undo the last change' },
        }),
    };
  }, []);

  return (
    <ToastContext.Provider value={api}>
      <RadixToast.Provider swipeDirection="right" duration={5000}>
        {children}

        {toasts.map((t) => {
          const tone = t.tone ?? 'info';
          const Icon = ICONS[tone];
          return (
            <RadixToast.Root
              key={t.id}
              duration={t.duration ?? (tone === 'error' ? Infinity : 5000)}
              onOpenChange={(open) => {
                if (!open) dismiss(t.id);
              }}
              className={cn(
                'flex items-start gap-3 rounded-[calc(var(--radius-card)+2px)] border border-border',
                'bg-surface p-4 shadow-[var(--shadow-card)]',
                'data-[state=open]:animate-in data-[state=open]:slide-in-from-right-4',
                'data-[state=closed]:animate-out data-[state=closed]:fade-out-0',
                'data-[swipe=end]:animate-out',
              )}
            >
              <Icon className={cn('mt-0.5 size-4 shrink-0', TONE_CLASSES[tone])} aria-hidden />

              <div className="min-w-0 flex-1">
                <RadixToast.Title className="text-sm font-medium text-text">{t.title}</RadixToast.Title>
                {t.description ? (
                  <RadixToast.Description className="mt-0.5 text-sm break-words text-muted">
                    {t.description}
                  </RadixToast.Description>
                ) : null}
              </div>

              {t.action ? (
                <RadixToast.Action
                  asChild
                  altText={t.action.altText ?? t.action.label}
                  onClick={t.action.onClick}
                >
                  <button
                    type="button"
                    className={cn(
                      'shrink-0 rounded-md border border-border-strong px-2.5 py-1',
                      'text-xs font-medium text-text transition-colors hover:bg-surface-2',
                    )}
                  >
                    {t.action.label}
                  </button>
                </RadixToast.Action>
              ) : null}

              <RadixToast.Close
                aria-label="Dismiss"
                className="rounded-md p-1 text-muted transition-colors hover:bg-surface-2 hover:text-text"
              >
                <X className="size-3.5" />
              </RadixToast.Close>
            </RadixToast.Root>
          );
        })}

        <RadixToast.Viewport
          className={cn(
            'fixed right-0 bottom-0 z-100 flex w-full max-w-sm flex-col gap-2 p-4 outline-none',
            // Clear of the mobile bottom nav.
            'pb-[calc(1rem+env(safe-area-inset-bottom)+4rem)] md:pb-4',
          )}
        />
      </RadixToast.Provider>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const api = useContext(ToastContext);
  if (!api) throw new Error('useToast must be used inside a <ToastProvider>');
  return api;
}
