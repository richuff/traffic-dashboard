import { cn, createSvgElement } from '../../core/dom.js';
export function createDrawer({ title = '', placement = 'right', content = null, footer = null, closeOnBackdrop = true, onClose, } = {}) {
    let backdrop = null;
    const onKey = (e) => {
        if (e.key === 'Escape')
            close();
    };
    const close = () => {
        if (!backdrop)
            return;
        document.removeEventListener('keydown', onKey);
        backdrop.remove();
        backdrop = null;
        onClose?.();
    };
    const open = () => {
        if (backdrop || typeof document === 'undefined')
            return;
        backdrop = document.createElement('div');
        backdrop.className = cn('rui-drawer-backdrop', `rui-drawer-backdrop--${placement}`);
        if (closeOnBackdrop) {
            backdrop.addEventListener('mousedown', (e) => {
                if (e.target === backdrop)
                    close();
            });
        }
        const panel = document.createElement('div');
        panel.className = 'rui-drawer';
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-modal', 'true');
        const head = document.createElement('div');
        head.className = 'rui-drawer__header';
        const h = document.createElement('h3');
        h.className = 'rui-drawer__title';
        h.textContent = title;
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'rui-btn rui-btn--ghost rui-btn--sm';
        closeBtn.style.padding = '5px';
        closeBtn.appendChild(createSvgElement('x', { size: 15 }));
        closeBtn.addEventListener('click', close);
        head.append(h, closeBtn);
        panel.appendChild(head);
        const body = document.createElement('div');
        body.className = 'rui-drawer__body';
        if (typeof content === 'string')
            body.textContent = content;
        else if (content)
            body.appendChild(content);
        panel.appendChild(body);
        if (footer) {
            const foot = document.createElement('div');
            foot.className = 'rui-drawer__footer';
            foot.appendChild(footer);
            panel.appendChild(foot);
        }
        backdrop.appendChild(panel);
        document.body.appendChild(backdrop);
        document.addEventListener('keydown', onKey);
    };
    return { open, close, destroy: close };
}
//# sourceMappingURL=Drawer.js.map