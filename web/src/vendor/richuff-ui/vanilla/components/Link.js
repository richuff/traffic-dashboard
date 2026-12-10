import { cn, createSvgElement } from '../../core/dom.js';
export function createLink({ label, href = '#', target, variant = 'primary', underline = true, disabled = false, icon = '', className = '', onClick, }) {
    const el = document.createElement('a');
    el.href = disabled ? 'javascript:void(0)' : href;
    if (target)
        el.target = target;
    el.className = cn('rui-link', `rui-link--${variant}`, underline ? 'is-underline' : '', disabled ? 'is-disabled' : '', className);
    if (icon)
        el.appendChild(createSvgElement(icon, { size: 14 }));
    const span = document.createElement('span');
    span.textContent = label;
    el.appendChild(span);
    if (onClick && !disabled)
        el.addEventListener('click', onClick);
    return { el, destroy: () => el.remove() };
}
//# sourceMappingURL=Link.js.map