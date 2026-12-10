import { cn } from '../../core/dom.js';
export function createSwitch({ checked = false, label = '', disabled = false, className = '', onChange, } = {}) {
    let state = Boolean(checked);
    const root = document.createElement('label');
    root.className = cn('rui-switch', disabled ? 'rui-switch--disabled' : '', className);
    const track = document.createElement('button');
    track.type = 'button';
    track.setAttribute('role', 'switch');
    track.setAttribute('aria-checked', String(state));
    track.disabled = Boolean(disabled);
    track.className = cn('rui-switch__track', state ? 'is-checked' : '');
    const thumb = document.createElement('span');
    thumb.className = 'rui-switch__thumb';
    track.appendChild(thumb);
    root.appendChild(track);
    if (label) {
        const labelEl = document.createElement('span');
        labelEl.textContent = label;
        root.appendChild(labelEl);
    }
    const setChecked = (next, emit = false) => {
        state = Boolean(next);
        track.setAttribute('aria-checked', String(state));
        track.classList.toggle('is-checked', state);
        if (emit && onChange)
            onChange(state);
    };
    track.addEventListener('click', () => {
        if (!disabled)
            setChecked(!state, true);
    });
    return {
        el: root,
        isChecked: () => state,
        setChecked: (v) => setChecked(v, false),
        destroy: () => root.remove(),
    };
}
//# sourceMappingURL=Switch.js.map