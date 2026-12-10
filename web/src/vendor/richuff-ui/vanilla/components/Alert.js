import { cn, createSvgElement } from '../../core/dom.js';
const ALERT_ICONS = {
    info: 'info',
    success: 'circle-check',
    warning: 'triangle-alert',
    error: 'circle-alert',
};
export function createAlert({ title, description = '', type = 'info', closable = false, className = '', onClose, }) {
    const el = document.createElement('div');
    el.setAttribute('role', 'alert');
    el.className = cn('rui-alert', `rui-alert--${type}`, className);
    el.appendChild(createSvgElement(ALERT_ICONS[type], { size: 16 }));
    const body = document.createElement('div');
    body.className = 'rui-alert__body';
    const titleEl = document.createElement('div');
    titleEl.className = 'rui-alert__title';
    titleEl.textContent = title;
    body.appendChild(titleEl);
    if (description) {
        const descEl = document.createElement('div');
        descEl.className = 'rui-alert__desc';
        descEl.textContent = description;
        body.appendChild(descEl);
    }
    el.appendChild(body);
    if (closable) {
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'rui-btn rui-btn--ghost rui-btn--sm';
        closeBtn.style.padding = '3px';
        closeBtn.setAttribute('aria-label', '关闭提示');
        closeBtn.appendChild(createSvgElement('x', { size: 14 }));
        closeBtn.addEventListener('click', () => {
            onClose?.();
            el.remove();
        });
        el.appendChild(closeBtn);
    }
    return { el, destroy: () => el.remove() };
}
//# sourceMappingURL=Alert.js.map