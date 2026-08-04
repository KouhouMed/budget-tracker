/**
 * Join class names, dropping falsy values.
 *
 * Deliberately not `clsx` + `tailwind-merge`: the components here own their
 * class strings and take a `className` that is appended last, so later
 * declarations win without needing conflict resolution.
 */
export type ClassValue = string | number | null | undefined | false | ClassValue[];

export function cn(...values: ClassValue[]): string {
  const out: string[] = [];

  const walk = (value: ClassValue): void => {
    if (!value && value !== 0) return;
    if (Array.isArray(value)) {
      for (const v of value) walk(v);
      return;
    }
    out.push(String(value));
  };

  for (const value of values) walk(value);
  return out.join(' ');
}
