import { cn, createSvgElement } from '../../core/dom.js';
export function createTag({ label, variant = 'neutral', closable = false, className = '', onClose, }) {
    const el = document.createElement('span');
    el.className = cn('rui-tag', `rui-tag--${variant}`, className);
    const txt = document.createElement('span');
    txt.textContent = label;
    el.appendChild(txt);
    if (closable) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'rui-tag__close';
        btn.setAttribute('aria-label', '关闭标签');
        btn.appendChild(createSvgElement('x', { size: 12 }));
        btn.addEventListener('click', () => {
            onClose?.();
            el.remove();
        });
        el.appendChild(btn);
    }
    return { el, destroy: () => el.remove() };
}
//# sourceMappingURL=Tag.js.map