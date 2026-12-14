import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/ssr';
import { Badge, BadgeDot } from '@/siteplane/components/badge';
import { Button } from '@/siteplane/components/button';

interface LiveRefreshHeaderProps {
  onRefresh: () => void;
  refreshing: boolean;
  updatedAt: string | undefined;
}

export function LiveRefreshHeader({ onRefresh, refreshing, updatedAt }: LiveRefreshHeaderProps) {
  return (
    <div className="flex items-center gap-3">
      <Badge variant="success">
        <BadgeDot />
        Live
      </Badge>
      <span className="text-muted-foreground text-sm">
        {updatedAt ? `Updated ${new Date(updatedAt).toLocaleString()}` : 'Connecting…'}
      </span>
      <Button
        className="ms-auto"
        loading={refreshing}
        onClick={onRefresh}
        size="xs"
        variant="ghost"
      >
        <ArrowClockwiseIcon aria-hidden="true" />
        Refresh
      </Button>
    </div>
  );
}
