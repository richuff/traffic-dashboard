export function isColumnSortable(col) {
    if (col.sortable === false)
        return false;
    return Boolean(col.sortable === true ||
        typeof col.sortValue === 'function' ||
        typeof col.sortBy === 'string' ||
        Array.isArray(col.sortBy));
}
export function getCellSortValue(col, row, idx) {
    if (typeof col.sortValue === 'function')
        return col.sortValue(row, idx);
    if (Array.isArray(col.sortBy)) {
        for (const k of col.sortBy) {
            const v = row[k];
            if (v != null && v !== '')
                return v;
        }
        return undefined;
    }
    if (typeof col.sortBy === 'string')
        return row[col.sortBy];
    return row[col.key];
}
function isEmptySortValue(v) {
    return v == null || v === '' || (typeof v === 'number' && Number.isNaN(v));
}
export function compareSortValues(a, b) {
    const na = typeof a === 'number' ? a : Number(a);
    const nb = typeof b === 'number' ? b : Number(b);
    if (!Number.isNaN(na) && !Number.isNaN(nb) && String(a).trim() !== '' && String(b).trim() !== '') {
        return na - nb;
    }
    return String(a).localeCompare(String(b), 'zh-Hans-CN', { numeric: true, sensitivity: 'base' });
}
export function sortTableRows(rows, columns, sort) {
    if (!rows.length || !sort || !sort.key || !sort.dir)
        return rows;
    const col = columns.find((c) => c.key === sort.key);
    if (!col || !isColumnSortable(col))
        return rows;
    const sign = sort.dir === 'desc' ? -1 : 1;
    return rows
        .map((row, idx) => ({ row, idx, v: getCellSortValue(col, row, idx) }))
        .sort((x, y) => {
        const xe = isEmptySortValue(x.v);
        const ye = isEmptySortValue(y.v);
        if (xe && ye)
            return x.idx - y.idx;
        if (xe)
            return 1;
        if (ye)
            return -1;
        const c = compareSortValues(x.v, y.v);
        return c === 0 ? x.idx - y.idx : c * sign;
    })
        .map((x) => x.row);
}
export function cycleSortState(current, key) {
    if (!current || current.key !== key || !current.dir)
        return { key, dir: 'asc' };
    if (current.dir === 'asc')
        return { key, dir: 'desc' };
    return { key: '', dir: '' };
}
//# sourceMappingURL=tableSort.js.map