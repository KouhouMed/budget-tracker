import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '@/db/db';
import { ImportPanel } from '@/features/import/ImportPanel';
import { BackupPanel } from '@/features/backup/BackupPanel';
import { SyncPanel } from '@/features/sync/SyncPanel';
import { PlanningProvider } from '@/features/planning/PlanningContext';
import { RulesPanel } from '@/features/rules/RulesPanel';
import { StoragePanel } from '@/features/pwa/StoragePanel';
import {
  Card,
  CardBody,
  CardHeader,
  PageHeader,
  Select,
  useTheme,
  type Theme,
} from '@/ui';

const THEME_OPTIONS = [
  { value: 'system', label: 'Follow system' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export function Settings() {
  const { theme, setTheme } = useTheme();

  const stats = useLiveQuery(async () => {
    const [accounts, transactions, splits, prices, outbox, conflicts, nodeId] = await Promise.all([
      db.accounts.filter((a) => a.deleted_at === null).count(),
      db.transactions.filter((t) => t.deleted_at === null).count(),
      db.splits.filter((s) => s.deleted_at === null).count(),
      db.prices.filter((p) => p.deleted_at === null).count(),
      db.outbox.count(),
      db.conflict_log.count(),
      db.sync_state.get('default').then((r) => r?.node_id ?? null),
    ]);
    return { accounts, transactions, splits, prices, outbox, conflicts, nodeId };
  }, []);

  return (
    <>
      <PageHeader
        title="Settings"
        description="Import your data, turn on sync, and choose how the app looks."
      />

      <div className="space-y-6">
        {/*
          The importer applies rules, and the rules live in the planning tables,
          so both panels share one provider rather than loading the same tables
          twice on the same screen.
        */}
        <PlanningProvider>
          <ImportPanel />
        </PlanningProvider>

        <BackupPanel />
        <SyncPanel />
        <StoragePanel />

        <PlanningProvider>
          <RulesPanel />
        </PlanningProvider>

        <Card>
          <CardHeader title="Appearance" />
          <CardBody className="max-w-xs">
            <Select
              label="Theme"
              value={theme}
              onValueChange={(value) => setTheme(value as Theme)}
              options={THEME_OPTIONS}
              hint="“Follow system” tracks your OS setting as it changes."
            />
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="Local database"
            description="Everything below lives in IndexedDB on this device."
          />
          <CardBody>
            <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-3">
              <Field label="Accounts" value={stats?.accounts} />
              <Field label="Transactions" value={stats?.transactions} />
              <Field label="Splits" value={stats?.splits} />
              <Field label="Prices" value={stats?.prices} />
              <Field label="Outbox" value={stats?.outbox} />
              <Field label="Conflicts" value={stats?.conflicts} />
            </dl>
            {stats?.nodeId ? (
              <p className="mt-4 text-xs text-faint">
                Device id <code className="font-mono">{stats.nodeId}</code> — identifies this device
                in the sync clock.
              </p>
            ) : null}
          </CardBody>
        </Card>
      </div>
    </>
  );
}

function Field({ label, value }: { label: string; value: number | undefined }) {
  return (
    <div>
      <dt className="text-xs font-medium tracking-wide text-muted uppercase">{label}</dt>
      <dd className="tabular mt-1 text-lg font-semibold">{value ?? '—'}</dd>
    </div>
  );
}
