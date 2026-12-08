import { cn } from '../../core/dom.js';
export function createBadge({ label = '', variant = 'neutral', dotStatus = '', className = '', } = {}) {
    const badge = document.createElement('span');
    badge.className = cn('rui-badge', `rui-badge--${variant}`, className);
    if (dotStatus) {
        const dot = document.createElement('span');
        dot.className = cn('rui-status-dot', `rui-status-dot--${dotStatus}`);
        badge.appendChild(dot);
    }
    const txt = document.createElement('span');
    txt.textContent = label;
    badge.appendChild(txt);
    return {
        el: badge,
        setLabel: (next) => {
            txt.textContent = next;
        },
        destroy: () => badge.remove(),
    };
}
//# sourceMappingURL=Badge.js.map