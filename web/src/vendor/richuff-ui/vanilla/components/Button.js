import { cn, createSvgElement } from '../../core/dom.js';
export function createButton({ label = '', variant = 'primary', size = 'md', icon = '', loading = false, disabled = false, tooltip = '', className = '', type = 'button', onClick, } = {}) {
    const btn = document.createElement('button');
    btn.type = type;
    btn.className = cn('rui-btn', `rui-btn--${variant}`, `rui-btn--${size}`, className);
    btn.disabled = Boolean(disabled || loading);
    if (tooltip)
        btn.setAttribute('data-tooltip', tooltip);
    let currentLabel = label;
    let currentLoading = loading;
    const renderInner = (isLoading, text, iconName) => {
        btn.innerHTML = '';
        if (isLoading) {
            btn.appendChild(createSvgElement('loader-circle', { spin: true, size: 14 }));
        }
        else if (iconName) {
            btn.appendChild(createSvgElement(iconName, { size: 14 }));
        }
        if (text) {
            const span = document.createElement('span');
            span.textContent = text;
            btn.appendChild(span);
        }
    };
    renderInner(currentLoading, currentLabel, icon);
    if (onClick)
        btn.addEventListener('click', onClick);
    return {
        el: btn,
        setLoading(nextLoading, nextLabel = currentLabel) {
            currentLoading = nextLoading;
            currentLabel = nextLabel;
            btn.disabled = Boolean(disabled || nextLoading);
            renderInner(nextLoading, nextLabel, icon);
        },
        setLabel(nextLabel) {
            currentLabel = nextLabel;
            renderInner(currentLoading, nextLabel, icon);
        },
        destroy() {
            if (onClick)
                btn.removeEventListener('click', onClick);
            btn.remove();
        },
    };
}
//# sourceMappingURL=Button.js.map