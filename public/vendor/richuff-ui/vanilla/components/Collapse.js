import { cn, createSvgElement } from '../../core/dom.js';
export function createCollapse({ items, activeKeys = [], accordion = false, className = '', onChange, }) {
    let openSet = new Set(activeKeys);
    const root = document.createElement('div');
    root.className = cn('rui-collapse', className);
    const render = () => {
        root.innerHTML = '';
        for (const item of items) {
            const isOpen = openSet.has(item.key);
            const wrap = document.createElement('div');
            wrap.className = cn('rui-collapse__item', isOpen ? 'is-open' : '');
            const head = document.createElement('button');
            head.type = 'button';
            head.className = 'rui-collapse__header';
            head.disabled = Boolean(item.disabled);
            const title = document.createElement('span');
            title.textContent = item.title;
            const chev = createSvgElement('chevron-down', { size: 15, className: 'rui-collapse__chevron' });
            head.append(title, chev);
            head.addEventListener('click', () => {
                if (item.disabled)
                    return;
                if (isOpen)
                    openSet.delete(item.key);
                else {
                    if (accordion)
                        openSet = new Set([item.key]);
                    else
                        openSet.add(item.key);
                }
                render();
                onChange?.(Array.from(openSet));
            });
            wrap.appendChild(head);
            if (isOpen) {
                const body = document.createElement('div');
                body.className = 'rui-collapse__body';
                body.textContent = item.content;
                wrap.appendChild(body);
            }
            root.appendChild(wrap);
        }
    };
    render();
    return { el: root, destroy: () => root.remove() };
}
//# sourceMappingURL=Collapse.js.map