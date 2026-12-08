import { cn, createSvgElement } from '../../core/dom.js';
export function createSteps({ items, current = 0, className = '' }) {
    const root = document.createElement('div');
    root.className = cn('rui-steps', className);
    items.forEach((item, idx) => {
        const status = item.status ?? (idx < current ? 'finish' : idx === current ? 'process' : 'wait');
        const step = document.createElement('div');
        step.className = cn('rui-step', `rui-step--${status}`);
        const icon = document.createElement('span');
        icon.className = 'rui-step__icon';
        if (status === 'finish')
            icon.appendChild(createSvgElement('check', { size: 13 }));
        else if (status === 'error')
            icon.appendChild(createSvgElement('x', { size: 13 }));
        else
            icon.textContent = String(idx + 1);
        const body = document.createElement('div');
        const title = document.createElement('div');
        title.className = 'rui-step__title';
        title.textContent = item.title;
        body.appendChild(title);
        if (item.description) {
            const desc = document.createElement('div');
            desc.className = 'rui-step__desc';
            desc.textContent = item.description;
            body.appendChild(desc);
        }
        step.append(icon, body);
        root.appendChild(step);
    });
    return { el: root, destroy: () => root.remove() };
}
//# sourceMappingURL=Steps.js.map