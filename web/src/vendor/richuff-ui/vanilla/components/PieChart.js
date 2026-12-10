import { buildPieGeometry, formatCompactNumber, formatPercent } from '../../core/chart.js';
import { bindChartInteraction } from '../../core/chartInteraction.js';
import { createChartEmpty, createChartLegend, createChartRoot, renderPieSvg, } from './chartShared.js';
export function createPieChart({ data, width = height, height = 280, donut = false, innerRadius = 0.62, showLegend = true, showPercent = true, centerLabel = '', centerValue = '', ariaLabel = '饼图', className = '', }) {
    const root = createChartRoot(className, 'pie');
    if (data.length === 0) {
        root.appendChild(createChartEmpty());
        return { el: root, destroy: () => root.remove() };
    }
    const geometry = buildPieGeometry(data, { width, height, donut, innerRadius });
    const canvas = document.createElement('div');
    canvas.className = 'rui-chart__canvas';
    canvas.appendChild(renderPieSvg(geometry, ariaLabel, { centerLabel, centerValue }));
    root.appendChild(canvas);
    if (showLegend) {
        root.appendChild(createChartLegend(geometry.slices.map((slice) => ({
            label: slice.name,
            color: slice.color,
            value: formatCompactNumber(slice.value),
            percent: showPercent ? formatPercent(slice.percent) : '',
        })), 'pie'));
    }
    const unbind = bindChartInteraction(root);
    return {
        el: root,
        destroy: () => {
            unbind();
            root.remove();
        },
    };
}
//# sourceMappingURL=PieChart.js.map