export const CHART_COLORS = [
    '#4f46e5',
    '#10b981',
    '#f59e0b',
    '#e11d48',
    '#0ea5e9',
    '#8b5cf6',
    '#14b8a6',
    '#f97316',
];
export function resolveChartColor(index, explicit) {
    if (explicit)
        return explicit;
    const count = CHART_COLORS.length;
    return CHART_COLORS[((index % count) + count) % count] ?? '#4f46e5';
}
export function formatCompactNumber(value) {
    const abs = Math.abs(value);
    const trim = (n) => {
        const rounded = Math.round(n * 10) / 10;
        return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
    };
    if (abs >= 1_000_000_000)
        return `${trim(value / 1_000_000_000)}B`;
    if (abs >= 1_000_000)
        return `${trim(value / 1_000_000)}M`;
    if (abs >= 1_000)
        return `${trim(value / 1_000)}k`;
    return trim(value);
}
export function formatPercent(ratio) {
    const pct = Math.round(ratio * 1000) / 10;
    return `${Number.isInteger(pct) ? pct.toFixed(0) : pct.toFixed(1)}%`;
}
let chartUid = 0;
export function nextChartId(prefix = 'rui-chart') {
    chartUid += 1;
    return `${prefix}-${chartUid}`;
}
function niceStep(span, count) {
    const rough = span / Math.max(1, count);
    const power = Math.pow(10, Math.floor(Math.log10(rough)));
    const normalized = rough / power;
    const nice = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10;
    return nice * power;
}
export function niceScale(minValue, maxValue, count = 4) {
    let min = Math.min(0, minValue);
    let max = Math.max(0, maxValue);
    if (min === max) {
        if (max === 0) {
            max = 1;
        }
        else {
            min *= 1.1;
            max *= 1.1;
        }
    }
    const step = niceStep(max - min, count);
    const niceMin = Math.floor(min / step) * step;
    const niceMax = Math.ceil(max / step) * step;
    const ticks = [];
    const total = Math.round((niceMax - niceMin) / step);
    for (let i = 0; i <= total; i += 1) {
        ticks.push(Number((niceMin + i * step).toFixed(10)));
    }
    return { min: niceMin, max: niceMax, step, ticks };
}
const PAD_TOP = 16;
const PAD_RIGHT = 18;
const PAD_BOTTOM = 30;
const PAD_LEFT = 54;
function straightPath(points) {
    if (points.length === 0)
        return '';
    return points
        .map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x.toFixed(2)} ${point.y.toFixed(2)}`)
        .join(' ');
}
function smoothPath(points) {
    const n = points.length;
    if (n === 0)
        return '';
    const first = points[0];
    if (!first)
        return '';
    if (n === 1)
        return `M ${first.x.toFixed(2)} ${first.y.toFixed(2)}`;
    if (n === 2) {
        const second = points[1];
        if (!second)
            return `M ${first.x.toFixed(2)} ${first.y.toFixed(2)}`;
        return `M ${first.x.toFixed(2)} ${first.y.toFixed(2)} L ${second.x.toFixed(2)} ${second.y.toFixed(2)}`;
    }
    // Fritsch-Carlson 单调三次样条：保持曲线平滑同时避免在 0 基线或极值处向下/向上过冲
    const dx = [];
    const slopes = [];
    for (let i = 0; i < n - 1; i += 1) {
        const p1 = points[i];
        const p2 = points[i + 1];
        if (!p1 || !p2) {
            dx.push(0);
            slopes.push(0);
            continue;
        }
        const h = p2.x - p1.x;
        dx.push(h);
        slopes.push(h !== 0 ? (p2.y - p1.y) / h : 0);
    }
    const tangents = new Array(n).fill(0);
    tangents[0] = slopes[0] ?? 0;
    tangents[n - 1] = slopes[n - 2] ?? 0;
    for (let i = 1; i < n - 1; i += 1) {
        const sPrev = slopes[i - 1] ?? 0;
        const sNext = slopes[i] ?? 0;
        if (sPrev === 0 || sNext === 0 || sPrev * sNext <= 0) {
            tangents[i] = 0;
        }
        else {
            const hPrev = dx[i - 1] ?? 1;
            const hNext = dx[i] ?? 1;
            const w1 = hPrev + 2 * hNext;
            const w2 = 2 * hPrev + hNext;
            tangents[i] = (w1 + w2) / (w1 / sPrev + w2 / sNext);
        }
    }
    const firstSlope = slopes[0] ?? 0;
    const t0 = tangents[0] ?? 0;
    if (firstSlope === 0) {
        tangents[0] = 0;
    }
    else if (Math.abs(t0) > 3 * Math.abs(firstSlope)) {
        tangents[0] = 3 * firstSlope;
    }
    const lastSlope = slopes[n - 2] ?? 0;
    const tLast = tangents[n - 1] ?? 0;
    if (lastSlope === 0) {
        tangents[n - 1] = 0;
    }
    else if (Math.abs(tLast) > 3 * Math.abs(lastSlope)) {
        tangents[n - 1] = 3 * lastSlope;
    }
    let path = `M ${first.x.toFixed(2)} ${first.y.toFixed(2)}`;
    for (let i = 0; i < n - 1; i += 1) {
        const p1 = points[i];
        const p2 = points[i + 1];
        if (!p1 || !p2)
            continue;
        const h = dx[i] ?? 0;
        const m1 = tangents[i] ?? 0;
        const m2 = tangents[i + 1] ?? 0;
        const cp1x = p1.x + h / 3;
        const cp1y = p1.y + (m1 * h) / 3;
        const cp2x = p2.x - h / 3;
        const cp2y = p2.y - (m2 * h) / 3;
        path += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
    }
    return path;
}
function buildAreaPath(linePath, points, baselineY) {
    const first = points[0];
    const last = points[points.length - 1];
    if (!linePath || !first || !last)
        return '';
    return `${linePath} L ${last.x.toFixed(2)} ${baselineY.toFixed(2)} L ${first.x.toFixed(2)} ${baselineY.toFixed(2)} Z`;
}
export function buildCartesianGeometry(labels, series, options = {}) {
    const width = options.width ?? 640;
    const height = options.height ?? 280;
    const mode = options.mode ?? 'line';
    const plot = {
        left: PAD_LEFT,
        top: PAD_TOP,
        right: width - PAD_RIGHT,
        bottom: height - PAD_BOTTOM,
        width: width - PAD_LEFT - PAD_RIGHT,
        height: height - PAD_TOP - PAD_BOTTOM,
    };
    const labelCount = Math.max(1, labels.length);
    const band = plot.width / labelCount;
    const values = series.flatMap((item) => item.values);
    const scale = niceScale(values.length > 0 ? Math.min(...values) : 0, values.length > 0 ? Math.max(...values) : 1, options.yTicks ?? 4);
    const domain = scale.max - scale.min || 1;
    const scaleY = (value) => plot.top + ((scale.max - value) / domain) * plot.height;
    const baselineY = Math.min(plot.bottom, Math.max(plot.top, scaleY(0)));
    const formatter = options.formatValue ?? formatCompactNumber;
    const ticks = scale.ticks.map((value) => ({
        value,
        y: scaleY(value),
        label: formatter(value),
    }));
    const pointXs = labels.map((_, index) => mode === 'bar'
        ? plot.left + (index + 0.5) * band
        : labels.length <= 1
            ? plot.left + plot.width / 2
            : plot.left + (index / (labels.length - 1)) * plot.width);
    // Reserve space for the final tick. Keep all data points available for hover.
    const xLabels = [];
    const ticksX = labels.map((label, index) => {
        const length = Array.from(label).reduce((n, ch) => n + (ch.charCodeAt(0) > 255 ? 13 : 8), 0);
        const x = pointXs[index] ?? plot.left;
        const left = Math.max(plot.left, Math.min(x - length / 2, plot.right - length));
        return { index, label, left, right: left + length };
    });
    const lastTick = ticksX[ticksX.length - 1];
    let nextLeft = plot.left;
    for (const tick of ticksX) {
        if (tick.left < nextLeft || tick.right > plot.right)
            continue;
        if (lastTick && tick !== lastTick && tick.right + 10 > lastTick.left)
            continue;
        xLabels.push({ index: tick.index, label: tick.label, x: (tick.left + tick.right) / 2, anchor: 'middle' });
        nextLeft = tick.right + 10;
    }
    const seriesCount = Math.max(1, series.length);
    const groupWidth = band * 0.64;
    const gap = Math.min(3, groupWidth / (seriesCount * 4));
    const barWidth = (groupWidth - (seriesCount - 1) * gap) / seriesCount;
    const barRadius = Math.min(6, barWidth / 2);
    const geometrySeries = series.map((item, seriesIndex) => {
        const color = resolveChartColor(seriesIndex, item.color);
        const points = labels.map((_, index) => {
            const value = item.values[index] ?? 0;
            return {
                value,
                x: pointXs[index] ?? plot.left,
                y: scaleY(value),
            };
        });
        const linePath = options.smooth === false ? straightPath(points) : smoothPath(points);
        const bars = mode === 'bar'
            ? labels.map((_, index) => {
                const value = item.values[index] ?? 0;
                const valueY = scaleY(value);
                const x = plot.left +
                    index * band +
                    (band - groupWidth) / 2 +
                    seriesIndex * (barWidth + gap);
                return {
                    value,
                    x,
                    y: Math.min(valueY, baselineY),
                    width: barWidth,
                    height: Math.max(0, Math.abs(baselineY - valueY)),
                    radius: barRadius,
                };
            })
            : [];
        return {
            name: item.name,
            color,
            values: item.values,
            points,
            linePath,
            areaPath: options.area === false ? '' : buildAreaPath(linePath, points, baselineY),
            bars,
        };
    });
    return { width, height, plot, ticks, xLabels, series: geometrySeries, baselineY, band, barWidth };
}
function polar(cx, cy, radius, angle) {
    return {
        x: cx + radius * Math.sin(angle),
        y: cy - radius * Math.cos(angle),
    };
}
function buildSlicePath(cx, cy, radius, innerRadius, startAngle, endAngle) {
    const delta = endAngle - startAngle;
    const largeArc = delta > Math.PI ? 1 : 0;
    const outerStart = polar(cx, cy, radius, startAngle);
    const outerEnd = polar(cx, cy, radius, endAngle);
    if (innerRadius <= 0) {
        return `M ${cx.toFixed(2)} ${cy.toFixed(2)} L ${outerStart.x.toFixed(2)} ${outerStart.y.toFixed(2)} A ${radius.toFixed(2)} ${radius.toFixed(2)} 0 ${largeArc} 1 ${outerEnd.x.toFixed(2)} ${outerEnd.y.toFixed(2)} Z`;
    }
    const innerStart = polar(cx, cy, innerRadius, endAngle);
    const innerEnd = polar(cx, cy, innerRadius, startAngle);
    return `M ${outerStart.x.toFixed(2)} ${outerStart.y.toFixed(2)} A ${radius.toFixed(2)} ${radius.toFixed(2)} 0 ${largeArc} 1 ${outerEnd.x.toFixed(2)} ${outerEnd.y.toFixed(2)} L ${innerStart.x.toFixed(2)} ${innerStart.y.toFixed(2)} A ${innerRadius.toFixed(2)} ${innerRadius.toFixed(2)} 0 ${largeArc} 0 ${innerEnd.x.toFixed(2)} ${innerEnd.y.toFixed(2)} Z`;
}
function buildFullSlicePath(cx, cy, radius, innerRadius) {
    const outer = `M ${cx.toFixed(2)} ${(cy - radius).toFixed(2)} A ${radius.toFixed(2)} ${radius.toFixed(2)} 0 1 1 ${cx.toFixed(2)} ${(cy + radius).toFixed(2)} A ${radius.toFixed(2)} ${radius.toFixed(2)} 0 1 1 ${cx.toFixed(2)} ${(cy - radius).toFixed(2)} Z`;
    if (innerRadius <= 0)
        return outer;
    const inner = `M ${cx.toFixed(2)} ${(cy - innerRadius).toFixed(2)} A ${innerRadius.toFixed(2)} ${innerRadius.toFixed(2)} 0 1 0 ${cx.toFixed(2)} ${(cy + innerRadius).toFixed(2)} A ${innerRadius.toFixed(2)} ${innerRadius.toFixed(2)} 0 1 0 ${cx.toFixed(2)} ${(cy - innerRadius).toFixed(2)} Z`;
    return `${outer} ${inner}`;
}
export function buildPieGeometry(data, options = {}) {
    const width = options.width ?? 640;
    const height = options.height ?? 280;
    const cx = width / 2;
    const cy = height / 2;
    const radius = Math.max(0, Math.min(width, height) / 2 - 10);
    const donut = options.donut ?? false;
    const ratio = Math.min(0.92, Math.max(0.1, options.innerRadius ?? 0.62));
    const innerRadius = donut ? radius * ratio : 0;
    const positive = data.filter((item) => item.value > 0);
    const total = positive.reduce((sum, item) => sum + item.value, 0);
    if (total <= 0) {
        return { width, height, cx, cy, radius, innerRadius, total: 0, slices: [] };
    }
    const padAngle = positive.length > 1 ? Math.min(0.05, Math.max(0, options.padAngle ?? 0.014)) : 0;
    let cursor = 0;
    const slices = positive.map((item, index) => {
        const percent = item.value / total;
        const sweep = percent * Math.PI * 2;
        const startAngle = cursor + padAngle / 2;
        const endAngle = cursor + sweep - padAngle / 2;
        cursor += sweep;
        return {
            name: item.name,
            value: item.value,
            color: resolveChartColor(index, item.color),
            percent,
            path: positive.length === 1
                ? buildFullSlicePath(cx, cy, radius, innerRadius)
                : buildSlicePath(cx, cy, radius, innerRadius, startAngle, endAngle),
        };
    });
    return { width, height, cx, cy, radius, innerRadius, total, slices };
}
//# sourceMappingURL=chart.js.map