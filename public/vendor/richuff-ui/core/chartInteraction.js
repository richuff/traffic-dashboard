/**
 * Framework-agnostic hover interaction for Rui charts.
 * Highlights matching series/slices/legend entries and swaps donut center text.
 */
export function bindChartInteraction(root) {
    let active = null;
    const resolveItem = (target) => {
        if (!(target instanceof Element))
            return null;
        const item = target.closest('[data-rui-chart-item]');
        if (!item || !root.contains(item))
            return null;
        return item;
    };
    const restoreCenter = () => {
        root.querySelectorAll('[data-rui-chart-center]').forEach((node) => {
            const fallback = node.getAttribute('data-rui-chart-default') ?? '';
            if (node.textContent !== fallback)
                node.textContent = fallback;
        });
    };
    const setActive = (item) => {
        const key = item?.getAttribute('data-rui-chart-item') ?? null;
        if (key === active)
            return;
        active = key;
        root.classList.toggle('is-hovering', Boolean(key));
        root.querySelectorAll('[data-rui-chart-item]').forEach((node) => {
            const match = Boolean(key) && node.getAttribute('data-rui-chart-item') === key;
            node.classList.toggle('is-active', match);
        });
        if (!key || !item) {
            restoreCenter();
            return;
        }
        const valueNode = root.querySelector('[data-rui-chart-center="value"]');
        const labelNode = root.querySelector('[data-rui-chart-center="label"]');
        const value = item.getAttribute('data-rui-chart-value');
        const meta = item.getAttribute('data-rui-chart-meta');
        if (valueNode && value)
            valueNode.textContent = value;
        if (labelNode && meta)
            labelNode.textContent = meta;
    };
    const onOver = (event) => {
        const item = resolveItem(event.target);
        if (item)
            setActive(item);
    };
    const onOut = (event) => {
        const item = resolveItem(event.target);
        if (!item)
            return;
        const related = event.relatedTarget;
        if (related instanceof Node) {
            if (item.contains(related))
                return;
            if (resolveItem(related))
                return;
        }
        setActive(null);
    };
    const onLeave = () => setActive(null);
    root.addEventListener('mouseover', onOver);
    root.addEventListener('mouseout', onOut);
    root.addEventListener('mouseleave', onLeave);
    return () => {
        root.removeEventListener('mouseover', onOver);
        root.removeEventListener('mouseout', onOut);
        root.removeEventListener('mouseleave', onLeave);
    };
}
//# sourceMappingURL=chartInteraction.js.map