import { LUCIDE_ICONS, resolveIconName } from '../icons/lucideRegistry.js';
export function cn(...parts) {
    return parts.filter((p) => Boolean(p)).join(' ');
}
export function getZoom() {
    if (typeof document === 'undefined' || typeof getComputedStyle === 'undefined')
        return 1;
    const raw = getComputedStyle(document.documentElement).getPropertyValue('zoom');
    const z = parseFloat(raw);
    return Number.isFinite(z) && z > 0 ? z : 1;
}
export function computePopperPosition(triggerEl, { minWidth = 210, fullWidth = false, maxPopperHeight = 240, gap = 6 } = {}) {
    const rect = triggerEl.getBoundingClientRect();
    const zoom = getZoom();
    const viewW = window.innerWidth / zoom;
    const viewH = window.innerHeight / zoom;
    const leftRaw = rect.left / zoom;
    const topRaw = rect.top / zoom;
    const bottomRaw = rect.bottom / zoom;
    const triggerWidth = rect.width / zoom;
    const width = Math.min(viewW - 16, Math.max(triggerWidth, fullWidth ? triggerWidth : minWidth));
    const spaceBelow = viewH - bottomRaw;
    const dropUp = spaceBelow < maxPopperHeight + gap && topRaw > spaceBelow;
    const left = Math.max(8, Math.min(leftRaw, viewW - width - 8));
    return {
        top: dropUp ? topRaw - gap : bottomRaw + gap,
        left,
        width,
        dropUp,
    };
}
export function normalizeSelectOptions(options = []) {
    return options.map((opt) => {
        if (typeof opt === 'string' || typeof opt === 'number') {
            return { value: String(opt), label: String(opt), disabled: false, group: null };
        }
        return {
            value: opt.value ?? '',
            label: opt.label ?? opt.value ?? '',
            disabled: Boolean(opt.disabled),
            group: opt.group ?? null,
        };
    });
}
export function createSvgElement(name, { className = '', size = '1.08em', strokeWidth = 1.75, title = '', spin = false } = {}) {
    const svgNS = 'http://www.w3.org/2000/svg';
    const iconKey = resolveIconName(name);
    const nodes = LUCIDE_ICONS[iconKey] ?? [];
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('xmlns', svgNS);
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', String(strokeWidth));
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('class', cn('rui-icon', spin ? 'rui-spin' : '', className));
    if (!title) {
        svg.setAttribute('aria-hidden', 'true');
    }
    else {
        const titleEl = document.createElementNS(svgNS, 'title');
        titleEl.textContent = title;
        svg.appendChild(titleEl);
    }
    for (const [tag, attrs] of nodes) {
        const child = document.createElementNS(svgNS, tag);
        for (const [k, v] of Object.entries(attrs)) {
            child.setAttribute(k, String(v));
        }
        svg.appendChild(child);
    }
    return svg;
}
//# sourceMappingURL=dom.js.map