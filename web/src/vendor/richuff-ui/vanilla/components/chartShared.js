import { cn } from '../../core/dom.js';
import { formatCompactNumber, formatPercent } from '../../core/chart.js';
const SVG_NS = 'http://www.w3.org/2000/svg';
export function createChartRoot(className, variant) {
    const root = document.createElement('div');
    root.className = cn('rui-chart', `rui-chart--${variant}`, className);
    return root;
}
export function createChartSvg(width, height, ariaLabel) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('class', 'rui-chart__svg');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', ariaLabel);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    return svg;
}
export function svgNode(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) {
        node.setAttribute(key, String(value));
    }
    return node;
}
export function createChartLegend(entries, variant) {
    const legend = document.createElement('div');
    legend.className = cn('rui-chart__legend', variant === 'pie' ? 'rui-chart__legend--pie' : '');
    for (const entry of entries) {
        const item = document.createElement('div');
        item.className = 'rui-chart__legend-item';
        item.setAttribute('data-rui-chart-item', entry.label);
        item.setAttribute('data-rui-chart-label', entry.label);
        const swatch = document.createElement('span');
        swatch.className = 'rui-chart__swatch';
        swatch.style.background = entry.color;
        item.appendChild(swatch);
        if (variant === 'pie') {
            item.setAttribute('data-rui-chart-value', entry.value ?? '');
            item.setAttribute('data-rui-chart-meta', entry.percent ?? '');
            const main = document.createElement('span');
            main.className = 'rui-chart__legend-main';
            const row = document.createElement('span');
            row.className = 'rui-chart__legend-row';
            const label = document.createElement('span');
            label.className = 'rui-chart__legend-label';
            label.textContent = entry.label;
            row.appendChild(label);
            const percent = document.createElement('em');
            percent.className = 'rui-chart__legend-percent';
            percent.textContent = entry.percent ?? '';
            row.appendChild(percent);
            main.appendChild(row);
            const value = document.createElement('em');
            value.className = 'rui-chart__legend-value';
            value.textContent = entry.value ?? '';
            main.appendChild(value);
            item.appendChild(main);
        }
        else {
            const label = document.createElement('span');
            label.className = 'rui-chart__legend-label';
            label.textContent = entry.label;
            item.appendChild(label);
        }
        legend.appendChild(item);
    }
    return legend;
}
export function createChartEmpty() {
    const empty = document.createElement('div');
    empty.className = 'rui-chart__empty';
    empty.textContent = '暂无图表数据';
    return empty;
}
export function renderCartesianSvg(geometry, labels, kind, ariaLabel, showGrid = true, gradientId = 'rui-chart') {
    const svg = createChartSvg(geometry.width, geometry.height, ariaLabel);
    const defs = svgNode('defs');
    geometry.series.forEach((item, index) => {
        const gradient = svgNode('linearGradient', {
            id: `${gradientId}-${index}`,
            x1: 0,
            y1: 0,
            x2: 0,
            y2: 1,
        });
        gradient.appendChild(svgNode('stop', {
            offset: '0%',
            'stop-color': item.color,
            'stop-opacity': kind === 'bar' ? 0.95 : 0.22,
        }));
        gradient.appendChild(svgNode('stop', {
            offset: '100%',
            'stop-color': item.color,
            'stop-opacity': kind === 'bar' ? 0.72 : 0.01,
        }));
        defs.appendChild(gradient);
    });
    svg.appendChild(defs);
    for (const tick of geometry.ticks) {
        if (showGrid || tick.value === 0) {
            svg.appendChild(svgNode('line', {
                class: tick.value === 0 ? 'rui-chart__axis-line' : 'rui-chart__grid-line',
                x1: geometry.plot.left,
                x2: geometry.plot.right,
                y1: tick.y,
                y2: tick.y,
            }));
        }
        const tickLabel = svgNode('text', {
            class: 'rui-chart__axis-label',
            x: geometry.plot.left - 10,
            y: tick.y,
            'text-anchor': 'end',
            'dominant-baseline': 'middle',
        });
        tickLabel.textContent = tick.label;
        svg.appendChild(tickLabel);
    }
    for (const item of geometry.xLabels) {
        const label = svgNode('text', {
            class: 'rui-chart__x-label',
            x: item.x,
            y: geometry.height - 12,
            'text-anchor': 'middle',
        });
        label.textContent = item.label;
        svg.appendChild(label);
    }
    geometry.series.forEach((item, seriesIndex) => {
        const group = svgNode('g', {
            class: 'rui-chart__series',
            'data-rui-chart-item': item.name,
            'data-rui-chart-label': item.name,
        });
        if (kind === 'line') {
            if (item.areaPath) {
                group.appendChild(svgNode('path', {
                    class: 'rui-chart__area',
                    d: item.areaPath,
                    fill: `url(#${gradientId}-${seriesIndex})`,
                }));
            }
            if (item.linePath) {
                group.appendChild(svgNode('path', {
                    class: 'rui-chart__line',
                    d: item.linePath,
                    stroke: item.color,
                }));
            }
            item.points.forEach((point, index) => {
                group.appendChild(svgNode('circle', {
                    class: 'rui-chart__point',
                    cx: point.x,
                    cy: point.y,
                    r: 3.4,
                    stroke: item.color,
                    'data-tooltip': `${item.name} · ${labels[index] ?? ''}: ${formatCompactNumber(point.value)}`,
                }));
            });
        }
        else {
            item.bars.forEach((bar, index) => {
                group.appendChild(svgNode('rect', {
                    class: 'rui-chart__bar',
                    x: bar.x,
                    y: bar.y,
                    width: bar.width,
                    height: bar.height,
                    rx: bar.radius,
                    fill: `url(#${gradientId}-${seriesIndex})`,
                    'data-tooltip': `${item.name} · ${labels[index] ?? ''}: ${formatCompactNumber(bar.value)}`,
                }));
            });
        }
        svg.appendChild(group);
    });
    return svg;
}
export function renderPieSvg(geometry, ariaLabel, { centerLabel = '', centerValue = '' } = {}) {
    const svg = createChartSvg(geometry.width, geometry.height, ariaLabel);
    if (geometry.innerRadius > 0) {
        svg.appendChild(svgNode('circle', {
            class: 'rui-chart__track',
            cx: geometry.cx,
            cy: geometry.cy,
            r: (geometry.radius + geometry.innerRadius) / 2,
            'stroke-width': geometry.radius - geometry.innerRadius,
        }));
    }
    for (const slice of geometry.slices) {
        svg.appendChild(svgNode('path', {
            class: 'rui-chart__slice',
            d: slice.path,
            fill: slice.color,
            'fill-rule': 'evenodd',
            stroke: geometry.innerRadius > 0 ? slice.color : '#ffffff',
            'stroke-width': geometry.innerRadius > 0 ? 0 : 2,
            'data-rui-chart-item': slice.name,
            'data-rui-chart-value': formatCompactNumber(slice.value),
            'data-rui-chart-meta': formatPercent(slice.percent),
            'data-rui-chart-label': slice.name,
            'data-tooltip': `${slice.name}: ${formatCompactNumber(slice.value)} (${formatPercent(slice.percent)})`,
        }));
    }
    if (geometry.innerRadius > 0) {
        const value = svgNode('text', {
            class: 'rui-chart__donut-value',
            x: geometry.cx,
            y: geometry.cy - 8,
            'text-anchor': 'middle',
            'dominant-baseline': 'middle',
            'data-rui-chart-center': 'value',
            'data-rui-chart-default': centerValue,
        });
        value.textContent = centerValue;
        svg.appendChild(value);
        const label = svgNode('text', {
            class: 'rui-chart__donut-label',
            x: geometry.cx,
            y: geometry.cy + 14,
            'text-anchor': 'middle',
            'dominant-baseline': 'middle',
            'data-rui-chart-center': 'label',
            'data-rui-chart-default': centerLabel,
        });
        label.textContent = centerLabel;
        svg.appendChild(label);
    }
    return svg;
}
//# sourceMappingURL=chartShared.js.map