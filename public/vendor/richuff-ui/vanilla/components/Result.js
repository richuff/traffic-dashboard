import { cn, createSvgElement } from '../../core/dom.js';
const RESULT_ICONS = {
    success: 'circle-check',
    info: 'info',
    warning: 'triangle-alert',
    error: 'circle-x',
};
export function createResult({ status = 'success', title, subtitle = '', extra = null, className = '', }) {
    const root = document.createElement('div');
    root.className = cn('rui-result', `rui-result--${status}`, className);
    const badge = document.createElement('div');
    badge.className = 'rui-result__badge';
    badge.appendChild(createSvgElement(RESULT_ICONS[status], { size: 24 }));
    root.appendChild(badge);
    const h = document.createElement('h3');
    h.className = 'rui-result__title';
    h.textContent = title;
    root.appendChild(h);
    if (subtitle) {
        const p = document.createElement('p');
        p.className = 'rui-result__subtitle';
        p.textContent = subtitle;
        root.appendChild(p);
    }
    if (extra) {
        const wrap = document.createElement('div');
        wrap.className = 'rui-result__extra';
        wrap.appendChild(extra);
        root.appendChild(wrap);
    }
    return { el: root, destroy: () => root.remove() };
}
//# sourceMappingURL=Result.js.map