import { cn, createSvgElement } from '../../core/dom.js';
export function createInputNumber({ value = 0, min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY, step = 1, disabled = false, className = '', onChange, } = {}) {
    let current = Math.min(max, Math.max(min, value));
    const root = document.createElement('div');
    root.className = cn('rui-input-number', disabled ? 'is-disabled' : '', className);
    const decBtn = document.createElement('button');
    decBtn.type = 'button';
    decBtn.className = 'rui-input-number__btn';
    decBtn.setAttribute('aria-label', '减少');
    decBtn.appendChild(createSvgElement('minus', { size: 13 }));
    const input = document.createElement('input');
    input.type = 'text';
    input.inputMode = 'decimal';
    input.className = 'rui-input-number__input';
    input.disabled = Boolean(disabled);
    const incBtn = document.createElement('button');
    incBtn.type = 'button';
    incBtn.className = 'rui-input-number__btn';
    incBtn.setAttribute('aria-label', '增加');
    incBtn.appendChild(createSvgElement('plus', { size: 13 }));
    const sync = (emit = false) => {
        input.value = String(current);
        decBtn.disabled = Boolean(disabled || current <= min);
        incBtn.disabled = Boolean(disabled || current >= max);
        if (emit)
            onChange?.(current);
    };
    const commit = (raw, emit) => {
        const clamped = Math.min(max, Math.max(min, raw));
        if (clamped !== current) {
            current = clamped;
            sync(emit);
        }
        else {
            sync(false);
        }
    };
    decBtn.addEventListener('click', () => commit(Number((current - step).toFixed(6)), true));
    incBtn.addEventListener('click', () => commit(Number((current + step).toFixed(6)), true));
    input.addEventListener('change', () => {
        const parsed = Number(input.value);
        if (Number.isFinite(parsed))
            commit(parsed, true);
        else
            sync(false);
    });
    root.append(decBtn, input, incBtn);
    sync(false);
    return {
        el: root,
        getValue: () => current,
        setValue: (v) => commit(v, false),
        destroy: () => root.remove(),
    };
}
//# sourceMappingURL=InputNumber.js.map