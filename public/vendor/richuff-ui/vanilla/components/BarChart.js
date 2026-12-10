import { buildCartesianGeometry, nextChartId, resolveChartColor } from '../../core/chart.js';
import { bindChartInteraction } from '../../core/chartInteraction.js';
import { createChartEmpty, createChartLegend, createChartRoot, renderCartesianSvg, } from './chartShared.js';
export function createBarChart({ labels, series, width = 640, height = 280, showLegend = true, showGrid = true, yTicks = 4, ariaLabel = '柱状图', className = '', }) {
    const root = createChartRoot(className, 'bar');
    if (labels.length === 0 || series.length === 0) {
        root.appendChild(createChartEmpty());
        return { el: root, destroy: () => root.remove() };
    }
    if (showLegend) {
        root.appendChild(createChartLegend(series.map((item, index) => ({
            label: item.name,
            color: resolveChartColor(index, item.color),
        })), 'bar'));
    }
    const geometry = buildCartesianGeometry(labels, series, {
        mode: 'bar',
        width,
        height,
        yTicks,
    });
    const canvas = document.createElement('div');
    canvas.className = 'rui-chart__canvas';
    canvas.appendChild(renderCartesianSvg(geometry, labels, 'bar', ariaLabel, showGrid, nextChartId('rui-bar')));
    root.appendChild(canvas);
    const unbind = bindChartInteraction(root);
    return {
        el: root,
        destroy: () => {
            unbind();
            root.remove();
        },
    };
}
//# sourceMappingURL=BarChart.js.map