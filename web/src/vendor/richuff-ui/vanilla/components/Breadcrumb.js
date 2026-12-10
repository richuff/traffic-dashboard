import { cn, createSvgElement } from '../../core/dom.js';
export function createBreadcrumb({ items, separator = '/', className = '', onSelect, }) {
    const nav = document.createElement('nav');
    nav.setAttribute('aria-label', 'Breadcrumb');
    nav.className = cn('rui-breadcrumb', className);
    items.forEach((item, idx) => {
        const isLast = idx === items.length - 1;
        const node = document.createElement(isLast ? 'span' : 'a');
        if (node instanceof HTMLAnchorElement) {
            node.href = item.href ?? 'javascript:void(0)';
            node.addEventListener('click', (e) => {
                if (!item.href)
                    e.preventDefault();
                onSelect?.(item, idx);
            });
        }
        node.className = cn('rui-breadcrumb__item', isLast ? 'is-current' : '');
        if (item.icon)
            node.appendChild(createSvgElement(item.icon, { size: 13 }));
        const txt = document.createElement('span');
        txt.textContent = item.label;
        node.appendChild(txt);
        nav.appendChild(node);
        if (!isLast) {
            const sep = document.createElement('span');
            sep.className = 'rui-breadcrumb__sep';
            sep.textContent = separator;
            nav.appendChild(sep);
        }
    });
    return { el: nav, destroy: () => nav.remove() };
}
//# sourceMappingURL=Breadcrumb.js.map