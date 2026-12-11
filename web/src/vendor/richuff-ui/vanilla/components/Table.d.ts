import type { TableColumnItem, TableRowData, TableSortState } from '../../types/index.js';
export interface CreateTableOptions {
    columns: readonly TableColumnItem[];
    data: readonly TableRowData[];
    striped?: boolean;
    emptyText?: string;
    className?: string;
    defaultSort?: TableSortState | null;
    sortState?: TableSortState | null;
    onSortChange?: (next: TableSortState) => void;
}
export interface TableInstance {
    el: HTMLDivElement;
    setData: (nextData: readonly TableRowData[]) => void;
    setSort: (nextSort: TableSortState | null) => void;
    destroy: () => void;
}
export declare function createTable({ columns, data, striped, emptyText, className, defaultSort, sortState, onSortChange, }: CreateTableOptions): TableInstance;
//# sourceMappingURL=Table.d.ts.map