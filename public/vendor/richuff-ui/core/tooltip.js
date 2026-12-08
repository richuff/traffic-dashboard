import { getZoom } from './dom.js';
/**
 * Initialize a global or scoped light-glass floating tooltip controller.
 * Automatically intercepts native [title] attributes to prevent OS/browser black popups.
 */
export function initTooltip({ root = typeof document !== 'undefined' ? document : null, delay = 180, quickDelay = 40, selector = '[title], [data-tooltip]', } = {}) {
    if (!root || typeof document === 'undefined') {
        return { destroy() { } };
    }
    const tip = document.createElement('div');
    tip.className = 'rui-tooltip';
    tip.setAttribute('role', 'tooltip');
    document.body.appendChild(tip);
    let activeTarget = null;
    let showTimer = null;
    const hideTip = () => {
        if (showTimer !== null) {
            clearTimeout(showTimer);
            showTimer = null;
        }
        activeTarget = null;
        tip.classList.remove('rui-tooltip-visible');
    };
    const positionAndShow = (el, text) => {
        if (!text || !document.contains(el))
            return;
        tip.textContent = text;
        tip.classList.remove('rui-tooltip-bottom');
        tip.style.left = '0px';
        tip.style.top = '0px';
        const zoom = getZoom();
        const rect = el.getBoundingClientRect();
        const tipRect = tip.getBoundingClientRect();
        const vw = window.innerWidth / zoom;
        const vh = window.innerHeight / zoom;
        const gap = 8;
        let left = rect.left / zoom + rect.width / zoom / 2 - tipRect.width / zoom / 2;
        left = Math.max(10, Math.min(left, vw - tipRect.width / zoom - 10));
        let top = rect.top / zoom - tipRect.height / zoom - gap;
        let isBottom = false;
        if (top < 8) {
            top = rect.bottom / zoom + gap;
            isBottom = true;
            if (top + tipRect.height / zoom > vh - 8) {
                top = Math.max(8, vh - tipRect.height / zoom - 8);
            }
        }
        tip.style.left = `${Math.round(left)}px`;
        tip.style.top = `${Math.round(top)}px`;
        if (isBottom)
            tip.classList.add('rui-tooltip-bottom');
        tip.classList.add('rui-tooltip-visible');
    };
    const extractTooltip = (el) => {
        const rawTitle = el.getAttribute('title');
        if (rawTitle !== null) {
            const trimmed = rawTitle.trim();
            if (trimmed) {
                el.setAttribute('data-tooltip', trimmed);
            }
            else {
                el.removeAttribute('data-tooltip');
            }
            el.removeAttribute('title');
        }
        return (el.getAttribute('data-tooltip') ?? '').trim();
    };
    const onEnter = (e) => {
        const eventTarget = e.target;
        if (!(eventTarget instanceof Element)) {
            if (activeTarget)
                hideTip();
            return;
        }
        const target = eventTarget.closest(selector);
        if (!target) {
            if (activeTarget)
                hideTip();
            return;
        }
        const text = extractTooltip(target);
        if (!text) {
            hideTip();
            return;
        }
        if (activeTarget === target && tip.classList.contains('rui-tooltip-visible'))
            return;
        if (showTimer !== null)
            clearTimeout(showTimer);
        activeTarget = target;
        const wait = tip.classList.contains('rui-tooltip-visible') ? quickDelay : delay;
        showTimer = setTimeout(() => {
            if (activeTarget === target)
                positionAndShow(target, text);
        }, wait);
    };
    const onLeave = (e) => {
        if (!activeTarget)
            return;
        const mouseEvent = e;
        const related = mouseEvent.relatedTarget;
        if (related instanceof Node && activeTarget.contains(related))
            return;
        hideTip();
    };
    const onKeyDown = (e) => {
        if (e.key === 'Escape')
            hideTip();
    };
    root.addEventListener('mouseover', onEnter, true);
    root.addEventListener('mouseout', onLeave, true);
    root.addEventListener('mousedown', hideTip, true);
    root.addEventListener('scroll', hideTip, true);
    root.addEventListener('keydown', onKeyDown, true);
    return {
        destroy() {
            hideTip();
            root.removeEventListener('mouseover', onEnter, true);
            root.removeEventListener('mouseout', onLeave, true);
            root.removeEventListener('mousedown', hideTip, true);
            root.removeEventListener('scroll', hideTip, true);
            root.removeEventListener('keydown', onKeyDown, true);
            tip.remove();
        },
    };
}
//# sourceMappingURL=tooltip.js.map