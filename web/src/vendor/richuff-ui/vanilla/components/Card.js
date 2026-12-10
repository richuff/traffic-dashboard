import { cn } from '../../core/dom.js';
export function createCard({ title = '', headerExtra = null, content = null, variant = 'default', interactive = false, className = '', } = {}) {
    const card = document.createElement('div');
    const variantClass = variant === 'soft' ? 'rui-card--soft' : variant === 'recessed' ? 'rui-card--recessed' : '';
    card.className = cn('rui-card', variantClass, interactive ? 'rui-card--interactive' : '', className);
    if (title || headerExtra) {
        const header = document.createElement('div');
        header.className = 'rui-card__header';
        if (title) {
            const h = document.createElement('h3');
            h.className = 'rui-card__title';
            h.textContent = title;
            header.appendChild(h);
        }
        if (headerExtra)
            header.appendChild(headerExtra);
        card.appendChild(header);
    }
    const body = document.createElement('div');
    body.className = 'rui-card__body';
    if (typeof content === 'string') {
        body.textContent = content;
    }
    else if (content) {
        body.appendChild(content);
    }
    card.appendChild(body);
    return {
        el: card,
        bodyEl: body,
        destroy: () => card.remove(),
    };
}
//# sourceMappingURL=Card.js.map