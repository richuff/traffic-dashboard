import { createSvgElement } from '../../core/dom.js';
export function createModal({ title = '', content = null, footer = null, closeOnBackdrop = true, onClose, } = {}) {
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
        if (onClose)
            onClose();
    };
    const open = () => {
        if (backdrop || typeof document === 'undefined')
            return;
        backdrop = document.createElement('div');
        backdrop.className = 'rui-modal-backdrop';
        if (closeOnBackdrop) {
            backdrop.addEventListener('mousedown', (e) => {
                if (e.target === backdrop)
                    close();
            });
        }
        const panel = document.createElement('div');
        panel.className = 'rui-modal';
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-modal', 'true');
        const header = document.createElement('div');
        header.className = 'rui-modal__header';
        const h = document.createElement('h3');
        h.className = 'rui-modal__title';
        h.textContent = title;
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'rui-btn rui-btn--ghost rui-btn--sm';
        closeBtn.style.padding = '5px';
        closeBtn.setAttribute('aria-label', '关闭弹窗');
        closeBtn.appendChild(createSvgElement('x', { size: 15 }));
        closeBtn.addEventListener('click', close);
        header.appendChild(h);
        header.appendChild(closeBtn);
        panel.appendChild(header);
        const body = document.createElement('div');
        body.className = 'rui-modal__body';
        if (typeof content === 'string')
            body.textContent = content;
        else if (content)
            body.appendChild(content);
        panel.appendChild(body);
        if (footer) {
            const foot = document.createElement('div');
            foot.className = 'rui-modal__footer';
            foot.appendChild(footer);
            panel.appendChild(foot);
        }
        backdrop.appendChild(panel);
        document.body.appendChild(backdrop);
        document.addEventListener('keydown', onKey);
    };
    return { open, close, destroy: close };
}
//# sourceMappingURL=Modal.js.map