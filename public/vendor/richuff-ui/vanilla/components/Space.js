import { cn } from '../../core/dom.js';
export function createSpace({ direction = 'horizontal', size = 'md', wrap = true, align = 'center', children = [], className = '', } = {}) {
    const el = document.createElement('div');
    el.className = cn('rui-space', direction === 'vertical' ? 'rui-space--vertical' : '', wrap ? 'rui-space--wrap' : '', `rui-space--${size}`, `rui-space--align-${align}`, className);
    for (const child of children)
        el.appendChild(child);
    return { el, destroy: () => el.remove() };
}
//# sourceMappingURL=Space.js.map