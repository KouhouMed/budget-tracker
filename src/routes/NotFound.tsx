import { Link } from 'react-router';
import { Compass } from 'lucide-react';
import { Button, EmptyState, PageHeader } from '@/ui';

export function NotFound() {
  return (
    <>
      <PageHeader title="Not found" />
      <EmptyState
        icon={<Compass />}
        title="There is nothing at this address"
        description="The link may be stale, or the screen may not be built yet."
        action={
          <Button asChild>
            <Link to="/">Back to the dashboard</Link>
          </Button>
        }
      />
    </>
  );
}
