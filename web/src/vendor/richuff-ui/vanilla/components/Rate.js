import { cn, createSvgElement } from '../../core/dom.js';
export function createRate({ value = 0, count = 5, allowClear = true, disabled = false, className = '', onChange, } = {}) {
    let current = Math.max(0, Math.min(count, value));
    let hoverIndex = 0;
    const root = document.createElement('div');
    root.className = cn('rui-rate', className);
    root.setAttribute('role', 'radiogroup');
    const buttons = [];
    const sync = () => {
        const activeCount = hoverIndex || current;
        buttons.forEach((btn, idx) => {
            btn.classList.toggle('is-active', idx + 1 <= activeCount);
        });
    };
    for (let i = 1; i <= count; i += 1) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'rui-rate__star';
        btn.disabled = Boolean(disabled);
        btn.setAttribute('aria-label', `${i} 星`);
        btn.appendChild(createSvgElement('star', { size: 18 }));
        btn.addEventListener('mouseenter', () => {
            if (disabled)
                return;
            hoverIndex = i;
            sync();
        });
        btn.addEventListener('click', () => {
            if (disabled)
                return;
            current = allowClear && current === i ? 0 : i;
            sync();
            onChange?.(current);
        });
        buttons.push(btn);
        root.appendChild(btn);
    }
    root.addEventListener('mouseleave', () => {
        hoverIndex = 0;
        sync();
    });
    sync();
    return {
        el: root,
        getValue: () => current,
        setValue: (v) => {
            current = Math.max(0, Math.min(count, v));
            sync();
        },
        destroy: () => root.remove(),
    };
}
//# sourceMappingURL=Rate.js.map