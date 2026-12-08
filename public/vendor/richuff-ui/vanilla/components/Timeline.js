import { cn } from '../../core/dom.js';
export function createTimeline({ items, className = '' }) {
    const root = document.createElement('div');
    root.className = cn('rui-timeline', className);
    for (const item of items) {
        const row = document.createElement('div');
        row.className = 'rui-timeline__item';
        const rail = document.createElement('div');
        rail.className = 'rui-timeline__rail';
        const dot = document.createElement('span');
        dot.className = cn('rui-status-dot', `rui-status-dot--${item.status ?? 'live'}`);
        const line = document.createElement('span');
        line.className = 'rui-timeline__line';
        rail.append(dot, line);
        const content = document.createElement('div');
        content.className = 'rui-timeline__content';
        const title = document.createElement('div');
        title.className = 'rui-timeline__title';
        title.textContent = item.title;
        content.appendChild(title);
        if (item.description) {
            const desc = document.createElement('div');
            desc.className = 'rui-timeline__desc';
            desc.textContent = item.description;
            content.appendChild(desc);
        }
        const time = document.createElement('div');
        time.className = 'rui-timeline__time';
        time.textContent = item.timestamp;
        content.appendChild(time);
        row.append(rail, content);
        root.appendChild(row);
    }
    return { el: root, destroy: () => root.remove() };
}
//# sourceMappingURL=Timeline.js.map