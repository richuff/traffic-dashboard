import { cn } from '../../core/dom.js';
export function createInput({ value = '', placeholder = '', disabled = false, textarea = false, rows = 3, type = 'text', className = '', onInput, onChange, } = {}) {
    const el = document.createElement(textarea ? 'textarea' : 'input');
    el.className = cn(textarea ? 'rui-textarea' : 'rui-input', className);
    if (el instanceof HTMLInputElement) {
        el.type = type;
    }
    else {
        el.rows = rows;
    }
    el.value = value;
    el.placeholder = placeholder;
    el.disabled = Boolean(disabled);
    if (onInput)
        el.addEventListener('input', (e) => onInput(el.value, e));
    if (onChange)
        el.addEventListener('change', (e) => onChange(el.value, e));
    return {
        el,
        getValue: () => el.value,
        setValue: (v) => {
            el.value = v;
        },
        destroy: () => el.remove(),
    };
}
//# sourceMappingURL=Input.js.map