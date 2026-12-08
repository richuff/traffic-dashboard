import { cn, computePopperPosition, createSvgElement } from '../../core/dom.js';
export function createPopconfirm({ trigger, title, confirmText = '确定', cancelText = '取消', className = '', onConfirm, onCancel, }) {
    let panelEl = null;
    const root = document.createElement('div');
    root.className = cn('rui-popconfirm', className);
    root.appendChild(trigger);
    const onDocClick = (e) => {
        const t = e.target;
        if (t instanceof Node && (root.contains(t) || (panelEl && panelEl.contains(t))))
            return;
        close();
    };
    const close = () => {
        if (!panelEl)
            return;
        panelEl.remove();
        panelEl = null;
        document.removeEventListener('mousedown', onDocClick);
    };
    const open = () => {
        if (panelEl)
            return;
        panelEl = document.createElement('div');
        panelEl.className = 'rui-popconfirm-panel';
        const head = document.createElement('div');
        head.className = 'rui-popconfirm-panel__head';
        const warnIcon = createSvgElement('triangle-alert', { size: 15 });
        warnIcon.style.color = '#f59e0b';
        const titleSpan = document.createElement('span');
        titleSpan.textContent = title;
        head.append(warnIcon, titleSpan);
        const actions = document.createElement('div');
        actions.className = 'rui-popconfirm-panel__actions';
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'rui-btn rui-btn--secondary rui-btn--sm';
        cancelBtn.textContent = cancelText;
        cancelBtn.addEventListener('click', () => {
            close();
            onCancel?.();
        });
        const okBtn = document.createElement('button');
        okBtn.type = 'button';
        okBtn.className = 'rui-btn rui-btn--primary rui-btn--sm';
        okBtn.textContent = confirmText;
        okBtn.addEventListener('click', () => {
            close();
            onConfirm?.();
        });
        actions.append(cancelBtn, okBtn);
        panelEl.append(head, actions);
        document.body.appendChild(panelEl);
        const pos = computePopperPosition(trigger, { minWidth: 248, maxPopperHeight: 140 });
        panelEl.style.left = `${pos.left}px`;
        panelEl.style.top = `${pos.top}px`;
        panelEl.style.transform = pos.dropUp ? 'translateY(-100%)' : 'none';
        document.addEventListener('mousedown', onDocClick);
    };
    trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        if (panelEl)
            close();
        else
            open();
    });
    return {
        el: root,
        close,
        destroy: () => {
            close();
            root.remove();
        },
    };
}
//# sourceMappingURL=Popconfirm.js.map