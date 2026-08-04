/**
 * The shared filter bar.
 *
 * One control set, used by every report (and available to the register), over
 * the one filter model in `domain/filter.ts`. The bar itself holds no filtering
 * logic: it edits a `Filter` and hands it back, and every question about what a
 * filter *means* is answered in the domain layer where it is tested.
 *
 * The chips are the important part. An active filter is only trustworthy if the
 * user can see all of it at once and take any single piece off — a filter you
 * cannot fully see is how a report ends up quietly excluding half the ledger.
 */

import { useMemo, useState } from 'react';
import { Bookmark, BookmarkPlus, Filter as FilterIcon, Pin, Trash2, X } from 'lucide-react';

import {
  cloneFilter,
  validateFilter,
  DATE_PRESETS,
  DATE_PRESET_LABELS,
  EMPTY_FILTER,
  type AmountOp,
  type AmountSign,
  type DatePreset,
  type Filter,
  type FilterChip,
  type SplitCountFilter,
  type TagMode,
  type TextMode,
} from '@/domain/filter';
import { fromDecimalString } from '@/domain/money';
import type { CommodityUnit, ReconcileState } from '@/domain/types';
import {
  Badge,
  Button,
  Checkbox,
  Input,
  Select,
  Sheet,
  SheetContent,
  SheetTrigger,
  cn,
  type ComboboxItem,
} from '@/ui';
import { MultiSelect } from './MultiSelect';
import { useSavedViews } from './savedViews';

export interface FilterBarProps {
  filter: Filter;
  onChange(next: Filter): void;
  chips: readonly FilterChip[];
  /** Accounts and categories to pick from. */
  accountItems: readonly ComboboxItem[];
  categoryItems: readonly ComboboxItem[];
  currencies: readonly string[];
  tags: readonly string[];
  /** Unit the amount inputs are typed in. */
  unit: CommodityUnit;
  /** How many rows survived — shown so an over-narrow filter is obvious. */
  matchCount?: number;
  totalCount?: number;
  className?: string;
}

const RECONCILE_OPTIONS: Array<{ value: ReconcileState; label: string }> = [
  { value: 'n', label: 'Not reconciled' },
  { value: 'c', label: 'Cleared' },
  { value: 'y', label: 'Reconciled' },
  { value: 'f', label: 'Frozen' },
];

export function FilterBar({
  filter,
  onChange,
  chips,
  accountItems,
  categoryItems,
  currencies,
  tags,
  unit,
  matchCount,
  totalCount,
  className,
}: FilterBarProps) {
  const [open, setOpen] = useState(false);
  const [viewName, setViewName] = useState('');
  const saved = useSavedViews();

  const validation = useMemo(() => validateFilter(filter), [filter]);
  const active = chips.length > 0;

  const patch = (next: Partial<Filter>): void => onChange({ ...cloneFilter(filter), ...next });

  return (
    <div className={cn('space-y-2.5', className)}>
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={filter.date.preset}
          onValueChange={(value) =>
            patch({
              date: { ...filter.date, preset: value as DatePreset },
            })
          }
          options={DATE_PRESETS.map((preset) => ({
            value: preset,
            label: DATE_PRESET_LABELS[preset],
          }))}
          className="w-[9.5rem]"
        />

        {filter.date.preset === 'custom' ? (
          <div className="flex items-center gap-1.5">
            <Input
              type="date"
              aria-label="From"
              value={filter.date.from ?? ''}
              onChange={(e) => patch({ date: { ...filter.date, from: e.target.value || null } })}
              className="w-[9.5rem]"
            />
            <span className="text-xs text-faint">to</span>
            <Input
              type="date"
              aria-label="To"
              value={filter.date.to ?? ''}
              onChange={(e) => patch({ date: { ...filter.date, to: e.target.value || null } })}
              className="w-[9.5rem]"
            />
          </div>
        ) : null}

        <Input
          type="search"
          placeholder="Search description, memo, payee"
          aria-label="Search text"
          value={filter.text.query}
          onChange={(e) => patch({ text: { ...filter.text, query: e.target.value } })}
          className="min-w-[13rem] flex-1"
        />

        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger asChild>
            <Button variant="outline" size="sm">
              <FilterIcon className="size-3.5" />
              More filters
              {active ? <Badge tone="accent">{chips.length}</Badge> : null}
            </Button>
          </SheetTrigger>
          <SheetContent title="Filters" description="Every clause applies at once.">
            <div className="space-y-5 pb-4">
              <Field label="Accounts">
                <MultiSelect
                  items={accountItems}
                  value={filter.accounts.ids}
                  onChange={(ids) => patch({ accounts: { ...filter.accounts, ids } })}
                  placeholder="Any account"
                  label="Accounts"
                />
                <Checkbox
                  label="Include sub-accounts"
                  checked={filter.accounts.includeChildren}
                  onChange={(e) =>
                    patch({ accounts: { ...filter.accounts, includeChildren: e.target.checked } })
                  }
                />
              </Field>

              <Field label="Categories">
                <MultiSelect
                  items={categoryItems}
                  value={filter.categories.ids}
                  onChange={(ids) => patch({ categories: { ...filter.categories, ids } })}
                  placeholder="Any category"
                  label="Categories"
                />
                <Checkbox
                  label="Include sub-categories"
                  checked={filter.categories.includeChildren}
                  onChange={(e) =>
                    patch({
                      categories: { ...filter.categories, includeChildren: e.target.checked },
                    })
                  }
                />
              </Field>

              <Field label="Amount">
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    value={filter.amount.op}
                    onValueChange={(value) =>
                      patch({ amount: { ...filter.amount, op: value as AmountOp } })
                    }
                    options={[
                      { value: 'any', label: 'Any amount' },
                      { value: 'gt', label: 'More than' },
                      { value: 'lt', label: 'Less than' },
                      { value: 'between', label: 'Between' },
                    ]}
                    className="w-[8.5rem]"
                  />
                  {filter.amount.op === 'gt' || filter.amount.op === 'between' ? (
                    <AmountInput
                      value={filter.amount.min}
                      unit={unit}
                      label="Minimum amount"
                      onChange={(min) => patch({ amount: { ...filter.amount, min } })}
                    />
                  ) : null}
                  {filter.amount.op === 'lt' || filter.amount.op === 'between' ? (
                    <AmountInput
                      value={filter.amount.max}
                      unit={unit}
                      label="Maximum amount"
                      onChange={(max) => patch({ amount: { ...filter.amount, max } })}
                    />
                  ) : null}
                </div>
                <Select
                  value={filter.amount.sign}
                  onValueChange={(value) =>
                    patch({ amount: { ...filter.amount, sign: value as AmountSign } })
                  }
                  options={[
                    { value: 'any', label: 'Money in or out' },
                    { value: 'positive', label: 'Money in only' },
                    { value: 'negative', label: 'Money out only' },
                  ]}
                />
              </Field>

              <Field label="Text">
                <Select
                  value={filter.text.mode}
                  onValueChange={(value) =>
                    patch({ text: { ...filter.text, mode: value as TextMode } })
                  }
                  options={[
                    { value: 'contains', label: 'Contains' },
                    { value: 'regex', label: 'Regular expression' },
                  ]}
                />
                <div className="flex flex-wrap gap-3">
                  {(['description', 'memo', 'payee'] as const).map((field) => (
                    <Checkbox
                      key={field}
                      label={field}
                      checked={filter.text.fields.includes(field)}
                      onChange={(e) =>
                        patch({
                          text: {
                            ...filter.text,
                            fields: e.target.checked
                              ? [...filter.text.fields, field]
                              : filter.text.fields.filter((f) => f !== field),
                          },
                        })
                      }
                    />
                  ))}
                </div>
                <p className="text-xs text-faint">
                  With none ticked, all three are searched.
                </p>
              </Field>

              <Field label="Tags">
                <Select
                  value={filter.tags.mode}
                  onValueChange={(value) =>
                    patch({ tags: { ...filter.tags, mode: value as TagMode } })
                  }
                  options={[
                    { value: 'any', label: 'Has any of' },
                    { value: 'all', label: 'Has all of' },
                    { value: 'none', label: 'Has none of' },
                  ]}
                />
                <MultiSelect
                  items={tags.map((t) => ({ value: t, label: t }))}
                  value={filter.tags.tags}
                  onChange={(next) => patch({ tags: { ...filter.tags, tags: next } })}
                  placeholder="Any tag"
                  label="Tags"
                />
              </Field>

              <Field label="Currency">
                <MultiSelect
                  items={currencies.map((c) => ({ value: c, label: c }))}
                  value={filter.currencies}
                  onChange={(next) => patch({ currencies: next })}
                  placeholder="Any currency"
                  label="Currencies"
                />
              </Field>

              <Field label="Reconcile state">
                <div className="flex flex-wrap gap-3">
                  {RECONCILE_OPTIONS.map((option) => (
                    <Checkbox
                      key={option.value}
                      label={option.label}
                      checked={filter.reconcile.includes(option.value)}
                      onChange={(e) =>
                        patch({
                          reconcile: e.target.checked
                            ? [...filter.reconcile, option.value]
                            : filter.reconcile.filter((r) => r !== option.value),
                        })
                      }
                    />
                  ))}
                </div>
              </Field>

              <Field label="Splits">
                <Select
                  value={filter.splitCount}
                  onValueChange={(value) => patch({ splitCount: value as SplitCountFilter })}
                  options={[
                    { value: 'any', label: 'Any number of splits' },
                    { value: 'simple', label: 'Two splits only' },
                    { value: 'multi', label: 'Three or more splits' },
                  ]}
                />
              </Field>

              <Field label="Saved views">
                <div className="flex gap-2">
                  <Input
                    placeholder="Name this filter"
                    value={viewName}
                    onChange={(e) => setViewName(e.target.value)}
                    aria-label="Saved view name"
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={viewName.trim() === ''}
                    onClick={() => {
                      saved.save(viewName, filter);
                      setViewName('');
                    }}
                  >
                    <BookmarkPlus className="size-3.5" />
                    Save
                  </Button>
                </div>
                {saved.views.length === 0 ? (
                  <p className="text-xs text-faint">
                    A saved view is a named filter. Pinned ones appear above the bar.
                  </p>
                ) : (
                  <ul className="space-y-1">
                    {saved.views.map((view) => (
                      <li key={view.id} className="flex items-center gap-2 text-sm">
                        <button
                          type="button"
                          className="min-w-0 flex-1 truncate text-left hover:text-accent"
                          onClick={() => {
                            onChange(cloneFilter(view.filter));
                            setOpen(false);
                          }}
                        >
                          {view.name}
                        </button>
                        <button
                          type="button"
                          aria-label={view.pinned ? `Unpin ${view.name}` : `Pin ${view.name}`}
                          onClick={() => saved.togglePin(view.id)}
                          className={cn(
                            'rounded p-1 hover:bg-surface-2',
                            view.pinned ? 'text-accent' : 'text-faint',
                          )}
                        >
                          <Pin className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete ${view.name}`}
                          onClick={() => saved.remove(view.id)}
                          className="rounded p-1 text-faint hover:bg-surface-2 hover:text-negative"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </Field>
            </div>
          </SheetContent>
        </Sheet>

        {active ? (
          <Button variant="ghost" size="sm" onClick={() => onChange(cloneFilter(EMPTY_FILTER))}>
            Clear all
          </Button>
        ) : null}
      </div>

      {saved.pinned.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <Bookmark className="size-3 text-faint" aria-hidden />
          {saved.pinned.map((view) => (
            <button
              key={view.id}
              type="button"
              onClick={() => onChange(cloneFilter(view.filter))}
              className="rounded-full border border-border px-2.5 py-0.5 text-xs text-muted hover:border-accent hover:text-accent"
            >
              {view.name}
            </button>
          ))}
        </div>
      ) : null}

      {active ? (
        <ul className="flex flex-wrap items-center gap-1.5">
          {chips.map((chip) => (
            <li key={chip.id}>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-2 py-0.5 pr-1 pl-2.5 text-xs">
                <span className="text-faint">{chip.label}</span>
                <span className="max-w-[14rem] truncate text-text">{chip.value}</span>
                <button
                  type="button"
                  aria-label={`Remove filter ${chip.label}: ${chip.value}`}
                  onClick={() => onChange(chip.remove)}
                  className="rounded-full p-0.5 text-faint hover:bg-surface hover:text-negative"
                >
                  <X className="size-3" />
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {validation.messages.length > 0 ? (
        <ul className="space-y-0.5">
          {validation.messages.map((message) => (
            <li key={message} className="text-xs text-warning">
              {message} — that part of the filter is not being applied.
            </li>
          ))}
        </ul>
      ) : null}

      {matchCount !== undefined && totalCount !== undefined && active ? (
        <p className="tabular text-xs text-faint">
          {matchCount.toLocaleString()} of {totalCount.toLocaleString()} entries match.
        </p>
      ) : null}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-xs font-medium tracking-wide text-muted uppercase">
        {label}
      </legend>
      {children}
    </fieldset>
  );
}

/**
 * An amount typed in major units, stored in minor.
 *
 * Parsing is deferred until the value is valid: a half-typed "1." must not
 * blank the field or reset the filter under the user's cursor.
 */
function AmountInput({
  value,
  unit,
  label,
  onChange,
}: {
  value: number | null;
  unit: CommodityUnit;
  label: string;
  onChange(next: number | null): void;
}) {
  const [text, setText] = useState(() =>
    value === null ? '' : (value / unit.fraction).toString(),
  );

  return (
    <Input
      inputMode="decimal"
      aria-label={label}
      value={text}
      placeholder="0.00"
      className="w-24"
      onChange={(e) => {
        const next = e.target.value;
        setText(next);
        if (next.trim() === '') {
          onChange(null);
          return;
        }
        try {
          onChange(fromDecimalString(next, unit.fraction));
        } catch {
          // Not a number yet. Leave the stored bound alone rather than
          // clearing it mid-keystroke.
        }
      }}
    />
  );
}
