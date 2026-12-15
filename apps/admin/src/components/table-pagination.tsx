import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationNext,
  PaginationPrevious,
  PaginationStatus,
} from '@/siteplane/components/pagination';

interface TablePaginationProps {
  onPageChange: (page: number) => void;
  page: number;
  totalPages: number;
}

export function TablePagination({ onPageChange, page, totalPages }: TablePaginationProps) {
  return (
    <div className="border-border border-t px-4 py-2">
      <Pagination className="mx-0 w-full justify-between" variant="ghost">
        <PaginationStatus page={page} total={totalPages} />
        <PaginationContent>
          <PaginationItem>
            <PaginationPrevious disabled={page <= 1} onClick={() => onPageChange(page - 1)} />
          </PaginationItem>
          <PaginationItem>
            <PaginationNext disabled={page >= totalPages} onClick={() => onPageChange(page + 1)} />
          </PaginationItem>
        </PaginationContent>
      </Pagination>
    </div>
  );
}
