import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';

/**
 * `min-w-0` is load-bearing, not decoration.
 *
 * A card is almost always a flex or grid item, and both give their items an
 * automatic minimum size of `min-content` — so a card holding one long
 * unbroken line grows to fit it and pushes straight through its track. The
 * page then scrolls sideways and the fixed bottom nav no longer spans what you
 * see. It defeats `truncate` inside the card too: the text never has to clip,
 * because the box widened to meet it, so nothing renders an ellipsis.
 *
 * On a block-level card in normal flow this is inert, which is why it belongs
 * here rather than at each call site that happens to remember.
 */
export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'min-w-0 rounded-[calc(var(--radius-card)+2px)] border border-border bg-surface shadow-[var(--shadow-card)]',
        className,
      )}
      {...props}
    />
  );
}

// `title` is omitted from the DOM attributes: here it is the heading content,
// not a tooltip.
export interface CardHeaderProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  title?: ReactNode;
  description?: ReactNode;
  /** Right-aligned slot for buttons or a status pill. */
  actions?: ReactNode;
}

export function CardHeader({ className, title, description, actions, children, ...props }: CardHeaderProps) {
  return (
    <div
      className={cn('flex items-start justify-between gap-4 border-b border-border px-5 py-4', className)}
      {...props}
    >
      <div className="min-w-0">
        {title ? <h2 className="text-sm font-semibold tracking-tight text-text">{title}</h2> : null}
        {description ? <p className="mt-1 text-sm text-muted">{description}</p> : null}
        {children}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function CardBody({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('px-5 py-4', className)} {...props} />;
}

export function CardFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('flex items-center justify-end gap-2 border-t border-border px-5 py-3', className)}
      {...props}
    />
  );
}
