import { cn } from '../../core/dom.js';
export function createSlider({ value = 50, min = 0, max = 100, step = 1, showValue = true, disabled = false, className = '', onChange, } = {}) {
    let current = Math.min(max, Math.max(min, value));
    const root = document.createElement('div');
    root.className = cn('rui-slider', className);
    const input = document.createElement('input');
    input.type = 'range';
    input.className = 'rui-slider__input';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.disabled = Boolean(disabled);
    const valEl = document.createElement('span');
    valEl.className = 'rui-slider__value';
    const sync = () => {
        input.value = String(current);
        const pct = max === min ? 0 : ((current - min) / (max - min)) * 100;
        input.style.background = `linear-gradient(to right, var(--rui-brand-primary) ${pct}%, #e2e8f0 ${pct}%)`;
        valEl.textContent = String(current);
    };
    input.addEventListener('input', () => {
        current = Number(input.value);
        sync();
        onChange?.(current);
    });
    root.appendChild(input);
    if (showValue)
        root.appendChild(valEl);
    sync();
    return {
        el: root,
        getValue: () => current,
        setValue: (v) => {
            current = Math.min(max, Math.max(min, v));
            sync();
        },
        destroy: () => root.remove(),
    };
}
//# sourceMappingURL=Slider.js.map