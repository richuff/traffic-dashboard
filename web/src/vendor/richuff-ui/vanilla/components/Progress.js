import { cn } from '../../core/dom.js';
export function createProgress({ percent = 0, status = 'default', showText = true, className = '', } = {}) {
    const root = document.createElement('div');
    root.className = cn('rui-progress', status !== 'default' ? `rui-progress--${status}` : '', className);
    const track = document.createElement('div');
    track.className = 'rui-progress__track';
    const bar = document.createElement('div');
    bar.className = 'rui-progress__bar';
    track.appendChild(bar);
    root.appendChild(track);
    const label = document.createElement('span');
    label.className = 'rui-progress__label';
    if (showText)
        root.appendChild(label);
    const setPercent = (next) => {
        const clamped = Math.max(0, Math.min(100, Math.round(next)));
        bar.style.width = `${clamped}%`;
        label.textContent = `${clamped}%`;
    };
    setPercent(percent);
    return { el: root, setPercent, destroy: () => root.remove() };
}
//# sourceMappingURL=Progress.js.map