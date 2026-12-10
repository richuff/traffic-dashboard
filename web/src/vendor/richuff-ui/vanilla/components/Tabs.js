import { cn, createSvgElement } from '../../core/dom.js';
export function createTabs({ items = [], value = '', className = '', onChange, } = {}) {
    const firstItem = items[0];
    let current = value || (firstItem ? (typeof firstItem === 'string' ? firstItem : firstItem.value) : '');
    const root = document.createElement('div');
    root.className = cn('rui-tabs', className);
    root.setAttribute('role', 'tablist');
    const buttons = new Map();
    const updateActive = () => {
        for (const [val, btn] of buttons.entries()) {
            const active = val === current;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-selected', String(active));
        }
    };
    for (const item of items) {
        const val = typeof item === 'string' ? item : item.value;
        const label = typeof item === 'string' ? item : item.label;
        const icon = typeof item === 'string' ? undefined : item.icon;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.role = 'tab';
        btn.className = cn('rui-tab', val === current ? 'is-active' : '');
        btn.setAttribute('aria-selected', String(val === current));
        if (icon)
            btn.appendChild(createSvgElement(icon, { size: 13 }));
        const span = document.createElement('span');
        span.textContent = label;
        btn.appendChild(span);
        btn.addEventListener('click', () => {
            if (current === val)
                return;
            current = val;
            updateActive();
            if (onChange)
                onChange(val);
        });
        buttons.set(val, btn);
        root.appendChild(btn);
    }
    return {
        el: root,
        getValue: () => current,
        setValue: (v) => {
            current = v;
            updateActive();
        },
        destroy: () => root.remove(),
    };
}
//# sourceMappingURL=Tabs.js.map