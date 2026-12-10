import { cn } from '../../core/dom.js';
export function createTable({ columns, data, striped = false, emptyText = '暂无数据', className = '', }) {
    const wrap = document.createElement('div');
    wrap.className = cn('rui-table-wrap', className);
    const table = document.createElement('table');
    table.className = cn('rui-table', striped ? 'rui-table--striped' : '');
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const col of columns) {
        const th = document.createElement('th');
        th.textContent = col.title;
        if (col.width)
            th.style.width = col.width;
        if (col.align)
            th.style.textAlign = col.align;
        headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    table.appendChild(thead);
    const tbody = document.createElement('tbody');
    if (data.length === 0) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = Math.max(1, columns.length);
        td.className = 'rui-table__empty';
        td.textContent = emptyText;
        tr.appendChild(td);
        tbody.appendChild(tr);
    }
    else {
        for (const row of data) {
            const tr = document.createElement('tr');
            for (const col of columns) {
                const td = document.createElement('td');
                if (col.align)
                    td.style.textAlign = col.align;
                const val = row[col.key];
                td.textContent = val == null ? '—' : String(val);
                tr.appendChild(td);
            }
            tbody.appendChild(tr);
        }
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    return { el: wrap, destroy: () => wrap.remove() };
}
//# sourceMappingURL=Table.js.map