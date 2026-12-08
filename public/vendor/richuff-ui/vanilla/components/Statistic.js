import { cn } from '../../core/dom.js';
export function createStatistic({ label, value, prefix = '', suffix = '', trend = '', trendDirection = 'neutral', className = '', }) {
    const root = document.createElement('div');
    root.className = cn('rui-statistic', className);
    const lbl = document.createElement('div');
    lbl.className = 'rui-statistic__label';
    lbl.textContent = label;
    root.appendChild(lbl);
    const row = document.createElement('div');
    row.className = 'rui-statistic__row';
    if (prefix) {
        const pre = document.createElement('span');
        pre.className = 'rui-statistic__affix';
        pre.textContent = prefix;
        row.appendChild(pre);
    }
    const val = document.createElement('span');
    val.className = 'rui-statistic__value';
    val.textContent = String(value);
    row.appendChild(val);
    if (suffix) {
        const suf = document.createElement('span');
        suf.className = 'rui-statistic__affix';
        suf.textContent = suffix;
        row.appendChild(suf);
    }
    root.appendChild(row);
    if (trend) {
        const tr = document.createElement('div');
        tr.className = cn('rui-statistic__trend', `rui-statistic__trend--${trendDirection}`);
        tr.textContent = trend;
        root.appendChild(tr);
    }
    return { el: root, destroy: () => root.remove() };
}
//# sourceMappingURL=Statistic.js.map