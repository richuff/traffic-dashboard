import type { TableColumnItem, TableRowData, TableSortState } from '../types/index.js';
export declare function isColumnSortable(col: TableColumnItem): boolean;
export declare function getCellSortValue(col: TableColumnItem, row: TableRowData, idx: number): string | number | boolean | null | undefined;
export declare function compareSortValues(a: string | number | boolean | null | undefined, b: string | number | boolean | null | undefined): number;
export declare function sortTableRows<T extends TableRowData>(rows: readonly T[], columns: readonly TableColumnItem[], sort: TableSortState | null | undefined): readonly T[];
export declare function cycleSortState(current: TableSortState | null | undefined, key: string): TableSortState;
//# sourceMappingURL=tableSort.d.ts.map