import {
  ArrowLeftRight,
  CalendarClock,
  LayoutDashboard,
  PiggyBank,
  Settings,
  Target,
  Wallet,
  WalletCards,
  BarChart3,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Shown in the mobile bottom bar (which only fits five). */
  primary: boolean;
}

export const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, primary: true },
  { to: '/accounts', label: 'Accounts', icon: Wallet, primary: true },
  { to: '/transactions', label: 'Transactions', icon: ArrowLeftRight, primary: true },
  { to: '/reports', label: 'Reports', icon: BarChart3, primary: true },
  { to: '/budgets', label: 'Budgets', icon: PiggyBank, primary: false },
  { to: '/envelopes', label: 'Envelopes', icon: WalletCards, primary: false },
  { to: '/goals', label: 'Goals', icon: Target, primary: false },
  { to: '/scheduled', label: 'Scheduled', icon: CalendarClock, primary: false },
  { to: '/settings', label: 'Settings', icon: Settings, primary: true },
];
