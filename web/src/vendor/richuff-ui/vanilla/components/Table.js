import { cn } from '../../core/dom.js';
import { cycleSortState, isColumnSortable, sortTableRows } from '../../core/tableSort.js';
const SVG_NS = 'http://www.w3.org/2000/svg';
function createSortIcon(dir) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 10 14');
    svg.setAttribute('width', '7');
    svg.setAttribute('height', '10');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.6');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    const up = document.createElementNS(SVG_NS, 'path');
    up.setAttribute('class', 'th-sort__up');
    up.setAttribute('d', 'M2 5.5 5 2.5l3 3');
    const down = document.createElementNS(SVG_NS, 'path');
    down.setAttribute('class', 'th-sort__down');
    down.setAttribute('d', 'M2 8.5 5 11.5l3-3');
    svg.appendChild(up);
    svg.appendChild(down);
    const wrap = svg;
    if (dir)
        wrap.dataset.dir = dir;
    return wrap;
}
export function createTable({ columns, data, striped = false, emptyText = '暂无数据', className = '', defaultSort = null, sortState, onSortChange, }) {
    let currentData = data;
    let currentSort = sortState !== undefined
        ? (sortState ?? { key: '', dir: '' })
        : (defaultSort ?? { key: '', dir: '' });
    const wrap = document.createElement('div');
    wrap.className = cn('rui-table-wrap', className);
    const table = document.createElement('table');
    table.className = cn('rui-table', striped ? 'rui-table--striped' : '');
    const thead = document.createElement('thead');
    const tbody = document.createElement('tbody');
    table.appendChild(thead);
    table.appendChild(tbody);
    wrap.appendChild(table);
    const renderHead = () => {
        thead.innerHTML = '';
        const headRow = document.createElement('tr');
        for (const col of columns) {
            const th = document.createElement('th');
            const canSort = isColumnSortable(col);
            const active = Boolean(canSort && currentSort.key === col.key && currentSort.dir);
            const dir = active ? currentSort.dir : '';
            th.className = cn(col.align === 'right' ? 'is-num' : '', col.align === 'center' ? 'is-center' : '', canSort ? 'is-sortable' : '', active ? 'is-sorted' : '');
            if (col.width)
                th.style.width = col.width;
            if (col.align)
                th.style.textAlign = col.align;
            if (active)
                th.setAttribute('aria-sort', dir === 'asc' ? 'ascending' : 'descending');
            if (canSort) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'th-btn';
                btn.title = dir === '' ? '点击按此列升序' : dir === 'asc' ? '点击改为降序' : '点击恢复默认顺序';
                const lbl = document.createElement('span');
                lbl.className = 'th-label';
                lbl.textContent = col.title;
                const iconWrap = document.createElement('i');
                iconWrap.className = cn('th-sort', dir ? `is-${dir}` : '');
                iconWrap.setAttribute('aria-hidden', 'true');
                iconWrap.appendChild(createSortIcon(dir));
                btn.appendChild(lbl);
                btn.appendChild(iconWrap);
                btn.addEventListener('click', () => {
                    const next = cycleSortState(currentSort, col.key);
                    onSortChange?.(next);
                    if (sortState === undefined) {
                        currentSort = next;
                        renderHead();
                        renderBody();
                    }
                });
                th.appendChild(btn);
            }
            else {
                const lbl = document.createElement('span');
                lbl.className = 'th-label';
                lbl.textContent = col.title;
                th.appendChild(lbl);
            }
            headRow.appendChild(th);
        }
        thead.appendChild(headRow);
    };
    const renderBody = () => {
        tbody.innerHTML = '';
        const rows = sortTableRows(currentData, columns, currentSort);
        if (rows.length === 0) {
            const tr = document.createElement('tr');
            const td = document.createElement('td');
            td.colSpan = Math.max(1, columns.length);
            td.className = 'rui-table__empty';
            td.textContent = emptyText;
            tr.appendChild(td);
            tbody.appendChild(tr);
            return;
        }
        for (const row of rows) {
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
    };
    renderHead();
    renderBody();
    return {
        el: wrap,
        setData: (nextData) => {
            currentData = nextData;
            renderBody();
        },
        setSort: (nextSort) => {
            currentSort = nextSort ?? { key: '', dir: '' };
            renderHead();
            renderBody();
        },
        destroy: () => wrap.remove(),
    };
}
//# sourceMappingURL=Table.js.map