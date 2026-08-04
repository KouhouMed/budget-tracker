import * as RadixDialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn';

export const Sheet = RadixDialog.Root;
export const SheetTrigger = RadixDialog.Trigger;
export const SheetClose = RadixDialog.Close;

export interface SheetContentProps {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  className?: string;
  /** Wider panel for the split editor, which needs a full row of fields. */
  size?: 'md' | 'lg';
}

/**
 * A bottom sheet on a phone, a centred dialog on a laptop — one component so a
 * form is never written twice.
 *
 * The panel is the *same* markup at both sizes; only its position and the
 * corner radii change, which keeps focus order, escape handling and ARIA
 * identical everywhere.
 */
export function SheetContent({
  title,
  description,
  children,
  footer,
  className,
  size = 'md',
}: SheetContentProps) {
  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay
        className={cn(
          'fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px]',
          'data-[state=open]:animate-in data-[state=open]:fade-in-0',
          'data-[state=closed]:animate-out data-[state=closed]:fade-out-0',
        )}
      />
      <RadixDialog.Content
        className={cn(
          'fixed z-50 flex flex-col border border-border bg-surface shadow-[var(--shadow-card)]',
          'focus:outline-none',
          // Phone: anchored to the bottom edge, thumb-reachable, never taller
          // than the viewport minus the status bar.
          'inset-x-0 bottom-0 max-h-[92dvh] rounded-t-2xl',
          'pb-[env(safe-area-inset-bottom)]',
          // Laptop: a centred panel.
          'md:inset-x-auto md:bottom-auto md:top-1/2 md:left-1/2 md:max-h-[calc(100dvh-4rem)]',
          'md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-[calc(var(--radius-card)+4px)]',
          'md:w-[calc(100vw-4rem)]',
          size === 'lg' ? 'md:max-w-3xl' : 'md:max-w-lg',
          'data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom-4',
          'md:data-[state=open]:slide-in-from-bottom-0 md:data-[state=open]:fade-in-0',
          className,
        )}
      >
        {/* Grab affordance — only meaningful on the phone layout. */}
        <div className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-border-strong md:hidden" aria-hidden />

        <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-3.5 md:py-4">
          <div className="min-w-0">
            <RadixDialog.Title className="text-base font-semibold tracking-tight text-text">
              {title}
            </RadixDialog.Title>
            {description ? (
              <RadixDialog.Description className="mt-1 text-sm text-muted">
                {description}
              </RadixDialog.Description>
            ) : null}
          </div>
          <RadixDialog.Close
            aria-label="Close"
            className="-mr-1 rounded-md p-1.5 text-muted transition-colors hover:bg-surface-2 hover:text-text"
          >
            <X className="size-4" />
          </RadixDialog.Close>
        </div>

        {children ? (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">{children}</div>
        ) : null}

        {footer ? (
          <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
            {footer}
          </div>
        ) : null}
      </RadixDialog.Content>
    </RadixDialog.Portal>
  );
}
