import { cn, createSvgElement } from './dom.js';
let containerEl = null;
function ensureContainer() {
    if (typeof document === 'undefined')
        return null;
    if (containerEl && document.body.contains(containerEl))
        return containerEl;
    containerEl = document.createElement('div');
    containerEl.className = 'rui-toast-container';
    containerEl.setAttribute('aria-live', 'polite');
    document.body.appendChild(containerEl);
    return containerEl;
}
const ICON_BY_TYPE = {
    success: { name: 'circle-check', color: '#10b981' },
    error: { name: 'circle-alert', color: '#f43f5e' },
    warning: { name: 'triangle-alert', color: '#f59e0b' },
    info: { name: 'info', color: '#4f46e5' },
};
function show(message, typeOrOptions = 'success') {
    const opts = typeof typeOrOptions === 'string'
        ? { type: typeOrOptions }
        : typeOrOptions;
    const type = opts.type && opts.type in ICON_BY_TYPE ? opts.type : 'info';
    const duration = opts.duration ?? 3200;
    const container = ensureContainer();
    if (!container)
        return () => { };
    const el = document.createElement('div');
    el.className = cn('rui-toast', `rui-toast--${type}`);
    el.setAttribute('role', 'status');
    const bar = document.createElement('span');
    bar.className = 'rui-toast__bar';
    el.appendChild(bar);
    const iconMeta = ICON_BY_TYPE[type];
    const icon = createSvgElement(iconMeta.name, { size: 16 });
    icon.style.color = iconMeta.color;
    el.appendChild(icon);
    const msgSpan = document.createElement('span');
    msgSpan.className = 'rui-toast__msg';
    msgSpan.textContent = message;
    el.appendChild(msgSpan);
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'rui-btn rui-btn--ghost rui-btn--sm';
    closeBtn.style.padding = '4px';
    closeBtn.setAttribute('aria-label', '关闭通知');
    closeBtn.appendChild(createSvgElement('x', { size: 14 }));
    el.appendChild(closeBtn);
    let timer = null;
    const dismiss = () => {
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
        el.remove();
    };
    closeBtn.addEventListener('click', dismiss);
    container.appendChild(el);
    if (duration > 0) {
        timer = setTimeout(dismiss, duration);
    }
    return dismiss;
}
export const toast = {
    show,
    success: (msg, duration) => show(msg, { type: 'success', duration }),
    error: (msg, duration) => show(msg, { type: 'error', duration }),
    warning: (msg, duration) => show(msg, { type: 'warning', duration }),
    info: (msg, duration) => show(msg, { type: 'info', duration }),
    clear: () => {
        if (containerEl) {
            containerEl.innerHTML = '';
        }
    },
};
//# sourceMappingURL=toast.js.map