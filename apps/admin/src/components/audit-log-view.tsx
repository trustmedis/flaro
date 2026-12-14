import { useUser } from '@clerk/clerk-react';
import { ScrollIcon } from '@phosphor-icons/react/dist/ssr';
import { useState } from 'react';
import {
  Card,
  CardDescription,
  CardHeader,
  CardPanel,
  CardTitle,
} from '@/siteplane/components/card';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/siteplane/components/empty-state';
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationNext,
  PaginationPrevious,
  PaginationStatus,
} from '@/siteplane/components/pagination';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/siteplane/components/table';
import type { AuditEntry } from '../api';

const PAGE_SIZE = 10;

// `clerk:<userId>` actors resolve to the signed-in user's name/email when it
// matches; anything else (other users, ADMIN_SECRET) renders as recorded.
function ActorLabel({ actor }: { actor: string }) {
  const { user } = useUser();
  const clerkId = actor.startsWith('clerk:') ? actor.slice(6) : null;
  const label =
    clerkId !== null && user?.id === clerkId
      ? (user.fullName ?? user.primaryEmailAddress?.emailAddress ?? clerkId)
      : actor;
  return (
    <span className="text-xs" title={actor}>
      {label}
    </span>
  );
}

interface AuditLogViewProps {
  audit: Array<AuditEntry>;
}

export function AuditLogView({ audit }: AuditLogViewProps) {
  const [page, setPage] = useState(1);
  const totalPages = Math.max(1, Math.ceil(audit.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageRows = audit.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Audit log</CardTitle>
          <CardDescription>
            Administrative actions recorded by the hub, newest first.
          </CardDescription>
        </div>
      </CardHeader>
      <CardPanel className="overflow-clip rounded-b-[inherit] p-0">
        <Table aria-label="Audit log">
          <TableHeader>
            <TableHead id="time" isRowHeader>
              Time
            </TableHead>
            <TableHead id="actor">Actor</TableHead>
            <TableHead id="action">Action</TableHead>
            <TableHead id="application">Application</TableHead>
          </TableHeader>
          <TableBody
            renderEmptyState={() => (
              <Empty className="px-6 py-12">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <ScrollIcon aria-hidden="true" />
                  </EmptyMedia>
                  <EmptyTitle>No audit entries</EmptyTitle>
                  <EmptyDescription>
                    Actions on applications and credentials show up here.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          >
            {pageRows.map((entry) => (
              <TableRow
                id={String(entry.id)}
                key={entry.id}
                textValue={`${entry.actor} ${entry.action}`}
              >
                <TableCell>
                  <span className="text-xs">{new Date(entry.timestamp).toLocaleString()}</span>
                </TableCell>
                <TableCell>
                  <ActorLabel actor={entry.actor} />
                </TableCell>
                <TableCell>{entry.action}</TableCell>
                <TableCell>
                  <span className="font-mono text-xs">{entry.applicationId}</span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {audit.length > PAGE_SIZE ? (
          <div className="border-border border-t px-4 py-2">
            <Pagination className="mx-0 w-full justify-between" variant="ghost">
              <PaginationStatus page={currentPage} total={totalPages} />
              <PaginationContent>
                <PaginationItem>
                  <PaginationPrevious
                    disabled={currentPage <= 1}
                    onClick={() => setPage(currentPage - 1)}
                  />
                </PaginationItem>
                <PaginationItem>
                  <PaginationNext
                    disabled={currentPage >= totalPages}
                    onClick={() => setPage(currentPage + 1)}
                  />
                </PaginationItem>
              </PaginationContent>
            </Pagination>
          </div>
        ) : null}
      </CardPanel>
    </Card>
  );
}
