/**
 * The icon and colour vocabulary an account can be tagged with.
 *
 * A fixed, explicitly imported set rather than a dynamic lookup into
 * `lucide-react`: importing the whole icon library by name would pull every
 * icon into the bundle to satisfy a field most accounts leave empty.
 */

import {
  Banknote,
  Bike,
  Book,
  Briefcase,
  Building2,
  Bus,
  Car,
  CircleDollarSign,
  Coffee,
  CreditCard,
  Dumbbell,
  Gift,
  GraduationCap,
  HeartPulse,
  Home,
  Landmark,
  Laptop,
  PiggyBank,
  Plane,
  Receipt,
  ShoppingCart,
  Smartphone,
  Utensils,
  Wallet,
  Wrench,
  Zap,
  type LucideIcon,
} from 'lucide-react';

export const ACCOUNT_ICONS: Record<string, LucideIcon> = {
  wallet: Wallet,
  banknote: Banknote,
  landmark: Landmark,
  'piggy-bank': PiggyBank,
  'credit-card': CreditCard,
  'circle-dollar-sign': CircleDollarSign,
  receipt: Receipt,
  home: Home,
  'building-2': Building2,
  utensils: Utensils,
  'shopping-cart': ShoppingCart,
  coffee: Coffee,
  car: Car,
  bus: Bus,
  bike: Bike,
  plane: Plane,
  'heart-pulse': HeartPulse,
  dumbbell: Dumbbell,
  'graduation-cap': GraduationCap,
  book: Book,
  gift: Gift,
  briefcase: Briefcase,
  laptop: Laptop,
  smartphone: Smartphone,
  wrench: Wrench,
  zap: Zap,
};

export const ACCOUNT_ICON_NAMES = Object.keys(ACCOUNT_ICONS);

export function accountIcon(name: string | null): LucideIcon | null {
  if (!name) return null;
  return ACCOUNT_ICONS[name] ?? null;
}

/**
 * Accent colours, as CSS colour values.
 *
 * Deliberately desaturated: an account colour is a wayfinding aid in a dense
 * table, not a highlighter. The semantic green/red stay reserved for money
 * moving in and out.
 */
export const ACCOUNT_COLORS: readonly string[] = [
  'oklch(62% 0.16 268)',
  'oklch(64% 0.15 200)',
  'oklch(64% 0.14 165)',
  'oklch(68% 0.15 140)',
  'oklch(74% 0.14 95)',
  'oklch(70% 0.15 60)',
  'oklch(64% 0.17 30)',
  'oklch(62% 0.17 350)',
  'oklch(62% 0.16 310)',
  'oklch(58% 0.02 260)',
];
