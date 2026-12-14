import { cn, computePopperPosition, createSvgElement, normalizeSelectOptions } from '../../core/dom.js';
export function createSelect({ options = [], value = '', placeholder = '请选择...', searchPlaceholder = '快速过滤...', searchable = 'auto', fullWidth = false, disabled = false, className = '', onChange, } = {}) {
    let items = normalizeSelectOptions(options);
    let currentValue = value;
    let isOpen = false;
    let query = '';
    let popperEl = null;
    const root = document.createElement('div');
    root.className = cn('rui-select', fullWidth ? 'rui-select--full' : '', className);
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'rui-select__trigger';
    trigger.disabled = Boolean(disabled);
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    const valueSpan = document.createElement('span');
    valueSpan.className = 'rui-select__value';
    const chevron = createSvgElement('chevron-down', { className: 'rui-select__chevron', size: 14 });
    trigger.appendChild(valueSpan);
    trigger.appendChild(chevron);
    root.appendChild(trigger);
    const syncTriggerLabel = () => {
        const selected = items.find((i) => i.value === currentValue) ?? null;
        valueSpan.textContent = selected ? selected.label : placeholder;
        valueSpan.classList.toggle('is-placeholder', !selected);
        trigger.setAttribute('data-tooltip', selected ? selected.label : '');
    };
    const positionPopper = () => {
        if (!popperEl)
            return;
        const coords = computePopperPosition(trigger, { fullWidth });
        popperEl.style.left = `${coords.left}px`;
        popperEl.style.top = `${coords.top}px`;
        popperEl.style.width = `${coords.width}px`;
        popperEl.classList.toggle('is-drop-up', coords.dropUp);
        popperEl.style.transform = coords.dropUp ? 'translateY(-100%)' : 'none';
        popperEl.style.transformOrigin = coords.dropUp ? 'bottom center' : 'top center';
    };
    const onDocPointer = (e) => {
        const target = e.target;
        if (!(target instanceof Node))
            return;
        if (root.contains(target) || (popperEl && popperEl.contains(target)))
            return;
        close();
    };
    const onDocKey = (e) => {
        if (e.key === 'Escape')
            close();
    };
    const onViewportChange = (e) => {
        if (popperEl && e.target instanceof Node && popperEl.contains(e.target))
            return;
        positionPopper();
    };
    const close = () => {
        if (!isOpen)
            return;
        isOpen = false;
        query = '';
        trigger.classList.remove('is-open');
        trigger.setAttribute('aria-expanded', 'false');
        if (popperEl) {
            popperEl.remove();
            popperEl = null;
        }
        document.removeEventListener('mousedown', onDocPointer);
        document.removeEventListener('keydown', onDocKey);
        window.removeEventListener('scroll', onViewportChange, true);
        window.removeEventListener('resize', onViewportChange);
    };
    const renderList = (listEl) => {
        listEl.innerHTML = '';
        const q = query.trim().toLowerCase();
        const filtered = q
            ? items.filter((i) => i.label.toLowerCase().includes(q) ||
                i.value.toLowerCase().includes(q) ||
                Boolean(i.group && i.group.toLowerCase().includes(q)))
            : items;
        if (!filtered.length) {
            const empty = document.createElement('div');
            empty.className = 'rui-select-popper__empty';
            empty.textContent = '未找到匹配项';
            listEl.appendChild(empty);
            return;
        }
        let lastGroup = null;
        for (const item of filtered) {
            if (item.group && item.group !== lastGroup) {
                const grp = document.createElement('div');
                grp.className = 'rui-select-popper__group';
                grp.textContent = item.group;
                listEl.appendChild(grp);
                lastGroup = item.group;
            }
            const selected = item.value === currentValue;
            const row = document.createElement('div');
            row.role = 'option';
            row.setAttribute('aria-selected', String(selected));
            row.className = cn('rui-select-popper__item', selected ? 'is-selected' : '', item.disabled ? 'is-disabled' : '');
            const lbl = document.createElement('span');
            lbl.textContent = item.label;
            lbl.style.overflow = 'hidden';
            lbl.style.textOverflow = 'ellipsis';
            lbl.style.whiteSpace = 'nowrap';
            row.appendChild(lbl);
            if (selected) {
                const chk = createSvgElement('check', { size: 13 });
                chk.style.color = 'var(--rui-brand-primary)';
                row.appendChild(chk);
            }
            row.addEventListener('click', (e) => {
                e.stopPropagation();
                if (item.disabled)
                    return;
                currentValue = item.value;
                syncTriggerLabel();
                close();
                if (onChange)
                    onChange(item.value, item);
            });
            listEl.appendChild(row);
        }
    };
    const open = () => {
        if (isOpen || disabled)
            return;
        isOpen = true;
        trigger.classList.add('is-open');
        trigger.setAttribute('aria-expanded', 'true');
        popperEl = document.createElement('div');
        popperEl.className = 'rui-select-popper';
        popperEl.setAttribute('role', 'listbox');
        const listEl = document.createElement('div');
        listEl.className = 'rui-select-popper__list';
        const showSearch = searchable === true || (searchable === 'auto' && items.length > 6);
        if (showSearch) {
            const searchWrap = document.createElement('div');
            searchWrap.className = 'rui-select-popper__search';
            const searchInput = document.createElement('input');
            searchInput.type = 'text';
            searchInput.className = 'rui-input';
            searchInput.style.padding = '6px 10px';
            searchInput.style.fontSize = '12px';
            searchInput.placeholder = searchPlaceholder;
            searchInput.addEventListener('input', () => {
                query = searchInput.value;
                renderList(listEl);
            });
            searchInput.addEventListener('click', (e) => e.stopPropagation());
            searchWrap.appendChild(searchInput);
            popperEl.appendChild(searchWrap);
            setTimeout(() => searchInput.focus(), 10);
        }
        renderList(listEl);
        popperEl.appendChild(listEl);
        document.body.appendChild(popperEl);
        positionPopper();
        document.addEventListener('mousedown', onDocPointer);
        document.addEventListener('keydown', onDocKey);
        window.addEventListener('scroll', onViewportChange, true);
        window.addEventListener('resize', onViewportChange);
    };
    trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        if (isOpen)
            close();
        else
            open();
    });
    syncTriggerLabel();
    return {
        el: root,
        getValue: () => currentValue,
        setValue(nextVal) {
            currentValue = nextVal;
            syncTriggerLabel();
        },
        setOptions(nextOptions) {
            items = normalizeSelectOptions(nextOptions);
            syncTriggerLabel();
        },
        open,
        close,
        destroy() {
            close();
            root.remove();
        },
    };
}
//# sourceMappingURL=Select.js.map