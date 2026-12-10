import { cn } from '../../core/dom.js';
export function createRadioGroup({ options, value = '', direction = 'horizontal', disabled = false, className = '', onChange, }) {
    let current = value;
    const root = document.createElement('div');
    root.setAttribute('role', 'radiogroup');
    root.className = cn('rui-radio-group', direction === 'vertical' ? 'rui-radio-group--vertical' : '', className);
    const circles = new Map();
    const sync = () => {
        for (const [val, btn] of circles.entries()) {
            const active = val === current;
            btn.setAttribute('aria-checked', String(active));
            btn.classList.toggle('is-checked', active);
        }
    };
    for (const opt of options) {
        const isDisabled = Boolean(disabled || opt.disabled);
        const label = document.createElement('label');
        label.className = cn('rui-radio', isDisabled ? 'is-disabled' : '');
        const circle = document.createElement('button');
        circle.type = 'button';
        circle.setAttribute('role', 'radio');
        circle.disabled = isDisabled;
        circle.className = 'rui-radio__circle';
        const dot = document.createElement('span');
        dot.className = 'rui-radio__dot';
        circle.appendChild(dot);
        circle.addEventListener('click', () => {
            if (isDisabled || current === opt.value)
                return;
            current = opt.value;
            sync();
            onChange?.(current);
        });
        const txt = document.createElement('span');
        txt.textContent = opt.label;
        label.append(circle, txt);
        root.appendChild(label);
        circles.set(opt.value, circle);
    }
    sync();
    return {
        el: root,
        getValue: () => current,
        setValue: (v) => {
            current = v;
            sync();
        },
        destroy: () => root.remove(),
    };
}
//# sourceMappingURL=Radio.js.map