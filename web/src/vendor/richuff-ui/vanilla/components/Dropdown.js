import { cn, computePopperPosition, createSvgElement } from '../../core/dom.js';
export function createDropdown({ trigger, items, className = '', onSelect, }) {
    let menuEl = null;
    const root = document.createElement('div');
    root.className = cn('rui-dropdown', className);
    root.appendChild(trigger);
    const onDocClick = (e) => {
        const t = e.target;
        if (t instanceof Node && (root.contains(t) || (menuEl && menuEl.contains(t))))
            return;
        close();
    };
    const onKey = (e) => {
        if (e.key === 'Escape')
            close();
    };
    const close = () => {
        if (!menuEl)
            return;
        menuEl.remove();
        menuEl = null;
        document.removeEventListener('mousedown', onDocClick);
        document.removeEventListener('keydown', onKey);
    };
    const open = () => {
        if (menuEl)
            return;
        menuEl = document.createElement('div');
        menuEl.className = 'rui-dropdown-menu';
        menuEl.setAttribute('role', 'menu');
        for (const item of items) {
            if (item.divided) {
                const div = document.createElement('div');
                div.className = 'rui-dropdown-menu__divider';
                menuEl.appendChild(div);
            }
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.disabled = Boolean(item.disabled);
            btn.className = cn('rui-dropdown-menu__item', item.danger ? 'is-danger' : '');
            if (item.icon)
                btn.appendChild(createSvgElement(item.icon, { size: 14 }));
            const span = document.createElement('span');
            span.textContent = item.label;
            btn.appendChild(span);
            btn.addEventListener('click', () => {
                if (item.disabled)
                    return;
                close();
                onSelect?.(item.key, item);
            });
            menuEl.appendChild(btn);
        }
        document.body.appendChild(menuEl);
        const pos = computePopperPosition(trigger, { minWidth: 168 });
        menuEl.style.left = `${pos.left}px`;
        menuEl.style.top = `${pos.top}px`;
        menuEl.style.transform = pos.dropUp ? 'translateY(-100%)' : 'none';
        document.addEventListener('mousedown', onDocClick);
        document.addEventListener('keydown', onKey);
    };
    trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        if (menuEl)
            close();
        else
            open();
    });
    return {
        el: root,
        close,
        destroy: () => {
            close();
            root.remove();
        },
    };
}
//# sourceMappingURL=Dropdown.js.map