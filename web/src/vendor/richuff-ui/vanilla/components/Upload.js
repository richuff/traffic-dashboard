import { cn, createSvgElement } from '../../core/dom.js';
export function createUpload({ accept = '', multiple = true, hint = '点击或拖拽文件到此区域上传', disabled = false, files = [], className = '', onChange, } = {}) {
    let fileList = [...files];
    const root = document.createElement('div');
    root.className = cn('rui-upload', className);
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.disabled = Boolean(disabled);
    input.style.display = 'none';
    const zone = document.createElement('div');
    zone.className = cn('rui-upload__zone', disabled ? 'is-disabled' : '');
    zone.appendChild(createSvgElement('cloud-upload', { size: 22 }));
    const title = document.createElement('div');
    title.style.fontSize = '13px';
    title.style.fontWeight = '600';
    title.textContent = '选择文件上传';
    const hintEl = document.createElement('div');
    hintEl.className = 'rui-upload__hint';
    hintEl.textContent = hint;
    zone.append(title, hintEl);
    const listEl = document.createElement('div');
    listEl.className = 'rui-upload__list';
    const renderList = () => {
        listEl.innerHTML = '';
        for (const item of fileList) {
            const row = document.createElement('div');
            row.className = 'rui-upload__item';
            const left = document.createElement('span');
            left.textContent = `${item.name} (${Math.max(1, Math.round(item.size / 1024))} KB)`;
            const rmBtn = document.createElement('button');
            rmBtn.type = 'button';
            rmBtn.className = 'rui-btn rui-btn--ghost rui-btn--sm';
            rmBtn.style.padding = '3px';
            rmBtn.appendChild(createSvgElement('x', { size: 13 }));
            rmBtn.addEventListener('click', () => {
                fileList = fileList.filter((f) => f.id !== item.id);
                renderList();
                onChange?.([...fileList]);
            });
            row.append(left, rmBtn);
            listEl.appendChild(row);
        }
    };
    const addFiles = (incoming) => {
        if (!incoming || disabled)
            return;
        const mapped = Array.from(incoming).map((f, idx) => ({
            id: `${Date.now()}_${idx}_${f.name}`,
            name: f.name,
            size: f.size,
            type: f.type,
        }));
        fileList = multiple ? [...fileList, ...mapped] : mapped.slice(0, 1);
        renderList();
        onChange?.([...fileList]);
    };
    zone.addEventListener('click', () => {
        if (!disabled)
            input.click();
    });
    zone.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (!disabled)
            zone.classList.add('is-dragover');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('is-dragover'));
    zone.addEventListener('drop', (e) => {
        e.preventDefault();
        zone.classList.remove('is-dragover');
        addFiles(e.dataTransfer?.files ?? null);
    });
    input.addEventListener('change', () => {
        addFiles(input.files);
        input.value = '';
    });
    root.append(input, zone, listEl);
    renderList();
    return {
        el: root,
        getFiles: () => [...fileList],
        destroy: () => root.remove(),
    };
}
//# sourceMappingURL=Upload.js.map