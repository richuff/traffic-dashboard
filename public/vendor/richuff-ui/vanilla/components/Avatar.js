import { cn, createSvgElement } from '../../core/dom.js';
export function createAvatar({ src = '', alt = '', text = '', icon = '', size = 'md', shape = 'circle', className = '', } = {}) {
    const el = document.createElement('span');
    el.className = cn('rui-avatar', `rui-avatar--${size}`, `rui-avatar--${shape}`, className);
    if (src) {
        const img = document.createElement('img');
        img.src = src;
        img.alt = alt || text;
        el.appendChild(img);
    }
    else if (icon) {
        el.appendChild(createSvgElement(icon, { size: size === 'sm' ? 14 : size === 'lg' ? 22 : 17 }));
    }
    else {
        el.textContent = (text || 'RU').slice(0, 2).toUpperCase();
    }
    return { el, destroy: () => el.remove() };
}
//# sourceMappingURL=Avatar.js.map