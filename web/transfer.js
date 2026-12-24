// VPS 文件中转站（独立于日常数据同步）
const transferEsc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const transferMaskHost = (h) => {
    const s = String(h || '').trim();
    const parts = s.split('.');
    if (parts.length === 4) return `${parts[0]}.*.*.${parts[3]}`;
    if (s.length <= 4) return '****';
    return s.slice(0, 2) + '****' + s.slice(-2);
};

function transferFmtSize(bytes) {
    const b = Number(bytes || 0);
    if (!Number.isFinite(b) || b <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let v = b;
    while (v >= 1024 && i < units.length - 1) {
        v /= 1024;
        i++;
    }
    return (i === 0 ? Math.round(v) : v.toFixed(v >= 100 ? 1 : 2)) + ' ' + units[i];
}

function transferFmtTime(sec) {
    if (!sec) return '-';
    const d = new Date(sec * 1000);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function transferRelTime(sec) {
    if (!sec) return '';
    const diff = Math.floor(Date.now() / 1000) - sec;
    if (diff < 60) return '刚刚';
    if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
    if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
    if (diff < 86400 * 30) return `${Math.floor(diff / 86400)} 天前`;
    return '';
}

function transferFileIcon(name) {
    const ext = String(name || '').split('.').pop().toLowerCase();
    if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'zst'].includes(ext)) return '🗜️';
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'heic', 'ico'].includes(ext)) return '🖼️';
    if (['mp4', 'mov', 'mkv', 'avi', 'webm', 'flv', 'm4v'].includes(ext)) return '🎬';
    if (['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a'].includes(ext)) return '🎵';
    if (['pdf'].includes(ext)) return '📕';
    if (['xls', 'xlsx', 'csv', 'ods'].includes(ext)) return '📊';
    if (['doc', 'docx', 'rtf', 'odt', 'md', 'txt', 'log'].includes(ext)) return '📝';
    if (['ppt', 'pptx', 'key'].includes(ext)) return '📽️';
    if (['exe', 'msi', 'bat', 'cmd', 'sh', 'dmg', 'apk', 'deb', 'rpm'].includes(ext)) return '⚙️';
    if (['json', 'xml', 'yaml', 'yml', 'sql', 'db', 'sqlite', 'go', 'js', 'ts', 'py', 'html', 'css'].includes(ext)) return '💻';
    return '📄';
}

// 保持跨刷新的上传队列状态（如果在页面内）
const _transferState = {
    data: null,
    search: '',
    sortBy: 'mtime_desc',
    selected: new Set(),
    tasks: [], // { id, file, name, size, note, status: 'queued'|'uploading'|'done'|'error'|'canceled', loaded, speed, error, finalName, xhr }
    uploading: false,
    taskSeq: 1,
    cleanupFns: [],
};

function _cleanupTransferListeners() {
    while (_transferState.cleanupFns.length) {
        const fn = _transferState.cleanupFns.pop();
        try { fn(); } catch (_) {}
    }
}

async function renderTransferPage() {
    _cleanupTransferListeners();
    const view = document.getElementById('view');
    view.innerHTML = `<div class="text-gray-400 py-16 text-center">正在连接 VPS 中转目录...</div>`;

    let data = {};
    try {
        const res = await fetch('/api/transfer/list', { cache: 'no-store' });
        data = await res.json();
    } catch (e) {
        view.innerHTML = `<div class="max-w-3xl mx-auto bg-red-50 border border-red-200 text-red-700 p-6 rounded-xl">读取文件中转站失败: ${transferEsc(e.message)}</div>`;
        return;
    }

    if (!data.configured) {
        view.innerHTML = `
        <div class="max-w-3xl mx-auto space-y-5">
            <h1 class="text-2xl font-bold text-gray-800 flex items-center gap-2"><span>📤</span><span>文件中转</span></h1>
            <div class="bg-amber-50 border border-amber-200 rounded-xl p-6 text-amber-900 space-y-3">
                <div class="font-semibold text-base">这台电脑还没有配置 VPS 连接（未找到 sync.json）</div>
                <p class="text-sm text-amber-800">文件中转站直接复用 VPS 同步的 SSH 免密通道，配置一次即可使用：</p>
                <pre class="bg-gray-900 text-gray-100 rounded-lg p-3 text-xs overflow-x-auto">cd ${transferEsc(data.base_dir || '')}
.\\vpssync.exe setup</pre>
                <p class="text-xs text-amber-700">配置完成后刷新本页面即可拖拽上传、下载文件。</p>
            </div>
        </div>`;
        return;
    }

    _transferState.data = data;
    _transferState.selected.clear();
    _mountTransferLayout(view, data);
}

function _mountTransferLayout(view, data) {
    const maskedHost = transferMaskHost(data.host);
    const hasErr = !!data.error;

    view.innerHTML = `
    <div class="max-w-5xl mx-auto space-y-5">
        <!-- 顶部标题栏 -->
        <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
                <h1 class="text-2xl font-bold text-gray-800 flex items-center gap-2">
                    <span>📤</span><span>文件中转</span>
                    <span class="text-xs font-normal px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">与日常数据同步完全隔离</span>
                </h1>
                <p class="text-xs text-gray-400 mt-1">公司与家里电脑互传临时文件：拖拽或选择上传，另一端直接下载，用完一键清理</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                <button id="tfRefreshBtn" class="px-3.5 py-2 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-sm text-gray-700 font-medium transition cursor-pointer">🔄 刷新列表</button>
                <button id="tfClearAllBtn" class="hidden px-3.5 py-2 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-sm text-rose-600 font-medium transition cursor-pointer">🗑️ 清空中转站</button>
            </div>
        </div>

        <!-- 顶部状态卡片 -->
        <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div class="bg-white rounded-xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">VPS 独立中转目录</div>
                <div class="text-sm font-semibold text-gray-800 mt-1 font-mono">${transferEsc(data.user || 'root')}@${transferEsc(maskedHost)}:${data.port || 22}</div>
                <div class="text-xs text-gray-500 mt-1 flex items-center gap-1.5 flex-wrap">
                    <span>目录:</span>
                    <span class="font-mono text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">${transferEsc(data.transfer_dir || 'homeserver-transfer')}</span>
                </div>
            </div>
            <div class="bg-white rounded-xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">当前中转文件</div>
                <div class="text-lg font-bold text-gray-800 mt-1" id="tfStatCount">-</div>
                <div class="text-xs text-gray-400 mt-1" id="tfStatSize">不占用本地 storage，也不触发同步</div>
            </div>
            <div class="bg-white rounded-xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">VPS 磁盘可用空间</div>
                <div class="text-lg font-bold text-gray-800 mt-1" id="tfDiskAvail">-</div>
                <div class="mt-2">
                    <div class="w-full h-1.5 bg-gray-100 rounded-full overflow-hidden">
                        <div id="tfDiskBar" class="h-full bg-emerald-500 rounded-full transition-all" style="width:0%"></div>
                    </div>
                    <div class="text-[11px] text-gray-400 mt-1" id="tfDiskMeta">连接中...</div>
                </div>
            </div>
        </div>

        <!-- 提示横幅 -->
        <div id="tfBanner" class="${hasErr ? '' : 'hidden'} rounded-xl p-4 text-sm font-medium border bg-red-50 border-red-200 text-red-700">
            ${hasErr ? '❌ 连接 VPS 失败: ' + transferEsc(data.error) : ''}
        </div>

        <!-- 拖拽 / 弹框选择上传区 -->
        <div class="bg-white rounded-xl border border-gray-100 shadow-sm p-5 space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="text-sm font-semibold text-gray-700">上传文件到中转站</div>
                <div class="flex items-center gap-2 flex-1 sm:flex-initial sm:w-80">
                    <input id="tfNoteInput" type="text" maxlength="200" placeholder="可选备注（如：发给家里电脑 / 报销表格）"
                        class="w-full px-3 py-1.5 text-xs rounded-lg border border-gray-200 focus:outline-none focus:border-emerald-400 bg-gray-50 focus:bg-white transition">
                </div>
            </div>

            <div id="tfDropZone"
                class="border-2 border-dashed border-gray-300 hover:border-emerald-400 hover:bg-emerald-50/30 rounded-xl p-8 text-center transition-all cursor-pointer select-none">
                <input id="tfFileInput" type="file" multiple class="hidden">
                <div class="text-4xl mb-2">📂</div>
                <div class="text-sm font-semibold text-gray-700">将文件拖拽到这里，或点击选择文件上传</div>
                <div class="text-xs text-gray-400 mt-1.5">支持一次选择/拖入多个文件 · 支持 Ctrl+V 粘贴文件 · 流式直传 VPS（同名自动编号不覆盖）</div>
                <div class="mt-4">
                    <button type="button" id="tfPickBtn"
                        class="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-medium shadow-sm transition cursor-pointer">
                        ➕ 选择文件
                    </button>
                </div>
            </div>

            <!-- 上传进度队列 -->
            <div id="tfQueueWrap" class="hidden space-y-2 pt-2 border-t border-gray-100">
                <div class="flex items-center justify-between text-xs text-gray-500">
                    <span class="font-medium">传输任务</span>
                    <button id="tfClearDoneBtn" class="text-gray-400 hover:text-gray-600 cursor-pointer">清除已完成</button>
                </div>
                <div id="tfQueueList" class="space-y-2"></div>
            </div>
        </div>

        <!-- 文件列表区 -->
        <div class="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
            <div class="px-4 py-3 bg-gray-50/80 border-b border-gray-100 flex flex-wrap items-center justify-between gap-3">
                <div class="flex items-center gap-3">
                    <label class="inline-flex items-center gap-2 text-xs text-gray-600 cursor-pointer select-none">
                        <input id="tfCheckAll" type="checkbox" class="rounded border-gray-300 text-emerald-600 focus:ring-emerald-500">
                        <span>全选</span>
                    </label>
                    <button id="tfBatchDelBtn" class="hidden px-2.5 py-1 rounded-md bg-rose-50 hover:bg-rose-100 text-rose-600 text-xs font-medium border border-rose-200 cursor-pointer transition">
                        🗑️ 删除已选 (<span id="tfBatchCount">0</span>)
                    </button>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                    <input id="tfSearchInput" type="text" placeholder="搜索文件名、备注、来源电脑..."
                        value="${transferEsc(_transferState.search)}"
                        class="px-3 py-1.5 text-xs rounded-lg border border-gray-200 bg-white focus:outline-none focus:border-emerald-400 w-52">
                    <select id="tfSortSelect" class="px-2.5 py-1.5 text-xs rounded-lg border border-gray-200 bg-white text-gray-600 focus:outline-none focus:border-emerald-400">
                        <option value="mtime_desc" ${_transferState.sortBy === 'mtime_desc' ? 'selected' : ''}>按上传时间（最新）</option>
                        <option value="mtime_asc" ${_transferState.sortBy === 'mtime_asc' ? 'selected' : ''}>按上传时间（最早）</option>
                        <option value="size_desc" ${_transferState.sortBy === 'size_desc' ? 'selected' : ''}>按大小（从大到小）</option>
                        <option value="name_asc" ${_transferState.sortBy === 'name_asc' ? 'selected' : ''}>按文件名（A → Z）</option>
                    </select>
                </div>
            </div>
            <div id="tfFileList"></div>
        </div>
    </div>`;

    const dropZone = document.getElementById('tfDropZone');
    const fileInput = document.getElementById('tfFileInput');
    const pickBtn = document.getElementById('tfPickBtn');
    const refreshBtn = document.getElementById('tfRefreshBtn');
    const clearAllBtn = document.getElementById('tfClearAllBtn');
    const searchInput = document.getElementById('tfSearchInput');
    const sortSelect = document.getElementById('tfSortSelect');
    const checkAll = document.getElementById('tfCheckAll');
    const batchDelBtn = document.getElementById('tfBatchDelBtn');
    const clearDoneBtn = document.getElementById('tfClearDoneBtn');

    pickBtn.onclick = (e) => {
        e.stopPropagation();
        fileInput.click();
    };
    dropZone.onclick = () => fileInput.click();

    fileInput.onchange = () => {
        if (fileInput.files && fileInput.files.length) {
            _enqueueTransferFiles(Array.from(fileInput.files));
            fileInput.value = '';
        }
    };

    // 拖拽交互
    let dragDepth = 0;
    const setDragActive = (active) => {
        dropZone.classList.toggle('border-emerald-500', active);
        dropZone.classList.toggle('bg-emerald-50/70', active);
        dropZone.classList.toggle('scale-[1.005]', active);
    };
    dropZone.addEventListener('dragenter', (e) => {
        e.preventDefault();
        dragDepth++;
        setDragActive(true);
    });
    dropZone.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        setDragActive(true);
    });
    dropZone.addEventListener('dragleave', (e) => {
        e.preventDefault();
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) setDragActive(false);
    });
    dropZone.addEventListener('drop', (e) => {
        e.preventDefault();
        dragDepth = 0;
        setDragActive(false);
        const files = e.dataTransfer && e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
        if (files.length) _enqueueTransferFiles(files);
    });

    // 防止在页面其他空白区域误拖文件导致浏览器直接打开文件离开页面
    const preventWinDrag = (e) => {
        if (!document.getElementById('tfDropZone')) return;
        e.preventDefault();
    };
    const onWinPaste = (e) => {
        if (!document.getElementById('tfDropZone')) return;
        const active = document.activeElement;
        if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return;
        const items = e.clipboardData && e.clipboardData.files ? Array.from(e.clipboardData.files) : [];
        if (items.length) {
            e.preventDefault();
            _enqueueTransferFiles(items);
        }
    };
    const onHashChange = () => {
        if (!location.hash.startsWith('#/transfer')) {
            _cleanupTransferListeners();
        }
    };
    window.addEventListener('dragover', preventWinDrag);
    window.addEventListener('drop', preventWinDrag);
    window.addEventListener('paste', onWinPaste);
    window.addEventListener('hashchange', onHashChange);
    _transferState.cleanupFns.push(() => {
        window.removeEventListener('dragover', preventWinDrag);
        window.removeEventListener('drop', preventWinDrag);
        window.removeEventListener('paste', onWinPaste);
        window.removeEventListener('hashchange', onHashChange);
    });

    refreshBtn.onclick = () => _refreshTransferList(true);
    clearAllBtn.onclick = () => _clearAllTransferFiles();
    batchDelBtn.onclick = () => _deleteSelectedTransferFiles();
    clearDoneBtn.onclick = () => {
        _transferState.tasks = _transferState.tasks.filter(t => t.status === 'queued' || t.status === 'uploading');
        _renderTransferQueue();
    };

    searchInput.oninput = () => {
        _transferState.search = searchInput.value;
        _renderTransferFiles();
    };
    sortSelect.onchange = () => {
        _transferState.sortBy = sortSelect.value;
        _renderTransferFiles();
    };
    checkAll.onchange = () => {
        const visible = _getFilteredTransferFiles();
        if (checkAll.checked) {
            visible.forEach(f => _transferState.selected.add(f.name));
        } else {
            visible.forEach(f => _transferState.selected.delete(f.name));
        }
        _renderTransferFiles();
    };

    _renderTransferSummary();
    _renderTransferFiles();
    _renderTransferQueue();
}

function _showTransferBanner(type, text) {
    const el = document.getElementById('tfBanner');
    if (!el) return;
    if (!text) {
        el.classList.add('hidden');
        return;
    }
    const cls = {
        ok: 'bg-emerald-50 border-emerald-200 text-emerald-800',
        warn: 'bg-amber-50 border-amber-200 text-amber-900',
        err: 'bg-red-50 border-red-200 text-red-700',
        info: 'bg-blue-50 border-blue-200 text-blue-800',
    }[type] || 'bg-gray-50 border-gray-200 text-gray-700';
    el.className = 'rounded-xl p-3.5 text-sm font-medium border ' + cls;
    el.textContent = text;
    el.classList.remove('hidden');
}

function _renderTransferSummary() {
    const data = _transferState.data || {};
    const files = Array.isArray(data.files) ? data.files : [];
    const totalSize = files.reduce((acc, f) => acc + (Number(f.size) || 0), 0);

    const countEl = document.getElementById('tfStatCount');
    const sizeEl = document.getElementById('tfStatSize');
    const clearAllBtn = document.getElementById('tfClearAllBtn');
    if (countEl) countEl.textContent = `${files.length} 个文件`;
    if (sizeEl) sizeEl.textContent = files.length ? `中转占用 ${transferFmtSize(totalSize)} · 不参与日常同步` : '当前为空 · 拖拽文件即可开始中转';
    if (clearAllBtn) clearAllBtn.classList.toggle('hidden', files.length === 0);

    const disk = data.disk;
    const availEl = document.getElementById('tfDiskAvail');
    const barEl = document.getElementById('tfDiskBar');
    const metaEl = document.getElementById('tfDiskMeta');
    if (disk && disk.total_bytes > 0) {
        const pct = Math.min(100, Math.round((disk.used_bytes / disk.total_bytes) * 100));
        if (availEl) availEl.textContent = transferFmtSize(disk.avail_bytes);
        if (barEl) {
            barEl.style.width = pct + '%';
            barEl.className = 'h-full rounded-full transition-all ' + (pct >= 90 ? 'bg-rose-500' : pct >= 75 ? 'bg-amber-500' : 'bg-emerald-500');
        }
        if (metaEl) metaEl.textContent = `已用 ${transferFmtSize(disk.used_bytes)} / 总计 ${transferFmtSize(disk.total_bytes)} (${pct}%)`;
    } else {
        if (availEl) availEl.textContent = '-';
        if (metaEl) metaEl.textContent = '未能读取磁盘信息';
    }
}

function _getFilteredTransferFiles() {
    const data = _transferState.data || {};
    let list = Array.isArray(data.files) ? [...data.files] : [];
    const q = _transferState.search.trim().toLowerCase();
    if (q) {
        list = list.filter(f =>
            String(f.name || '').toLowerCase().includes(q) ||
            String(f.note || '').toLowerCase().includes(q) ||
            String(f.uploader || '').toLowerCase().includes(q)
        );
    }
    const sortBy = _transferState.sortBy;
    list.sort((a, b) => {
        if (sortBy === 'mtime_asc') return (a.mtime || 0) - (b.mtime || 0);
        if (sortBy === 'size_desc') return (b.size || 0) - (a.size || 0);
        if (sortBy === 'name_asc') return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN');
        return (b.mtime || 0) - (a.mtime || 0);
    });
    return list;
}

function _renderTransferFiles() {
    const wrap = document.getElementById('tfFileList');
    if (!wrap) return;
    const files = _getFilteredTransferFiles();
    const allFiles = (_transferState.data && Array.isArray(_transferState.data.files)) ? _transferState.data.files : [];

    // 同步批量删除按钮和全选状态
    const existingNames = new Set(allFiles.map(f => f.name));
    for (const n of Array.from(_transferState.selected)) {
        if (!existingNames.has(n)) _transferState.selected.delete(n);
    }
    const batchDelBtn = document.getElementById('tfBatchDelBtn');
    const batchCount = document.getElementById('tfBatchCount');
    if (batchDelBtn && batchCount) {
        batchCount.textContent = String(_transferState.selected.size);
        batchDelBtn.classList.toggle('hidden', _transferState.selected.size === 0);
    }
    const checkAll = document.getElementById('tfCheckAll');
    if (checkAll) {
        checkAll.checked = files.length > 0 && files.every(f => _transferState.selected.has(f.name));
    }

    if (allFiles.length === 0) {
        wrap.innerHTML = `
        <div class="py-14 px-6 text-center text-gray-400">
            <div class="text-3xl mb-2">📭</div>
            <div class="text-sm font-medium text-gray-500">中转站暂时没有文件</div>
            <div class="text-xs mt-1">在上方拖入或选择文件上传后，在公司/家里另一台电脑打开本页即可直接下载</div>
        </div>`;
        return;
    }

    if (files.length === 0) {
        wrap.innerHTML = `<div class="py-10 text-center text-sm text-gray-400">没有匹配「${transferEsc(_transferState.search)}」的文件</div>`;
        return;
    }

    wrap.innerHTML = `<div class="divide-y divide-gray-100">` + files.map((f, idx) => {
        const checked = _transferState.selected.has(f.name) ? 'checked' : '';
        const dlUrl = '/api/transfer/download?name=' + encodeURIComponent(f.name);
        const rel = transferRelTime(f.mtime);
        return `
        <div class="px-4 py-3.5 hover:bg-gray-50/80 transition flex flex-wrap sm:flex-nowrap items-center gap-3">
            <input type="checkbox" class="tf-row-check rounded border-gray-300 text-emerald-600 focus:ring-emerald-500 shrink-0" data-idx="${idx}" ${checked}>
            <div class="text-2xl shrink-0 leading-none">${transferFileIcon(f.name)}</div>
            <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2 flex-wrap">
                    <span class="text-sm font-medium text-gray-800 break-all">${transferEsc(f.name)}</span>
                    ${f.uploader ? `<span class="text-[11px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-500">💻 ${transferEsc(f.uploader)}</span>` : ''}
                </div>
                <div class="flex items-center gap-3 text-xs text-gray-400 mt-1 flex-wrap">
                    <span>${transferFmtSize(f.size)}</span>
                    <span>·</span>
                    <span title="${transferEsc(transferFmtTime(f.mtime))}">${transferEsc(transferFmtTime(f.mtime))}${rel ? ` (${rel})` : ''}</span>
                    ${f.note ? `<span>·</span><span class="text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">📝 ${transferEsc(f.note)}</span>` : ''}
                </div>
            </div>
            <div class="flex items-center gap-2 shrink-0 ml-auto">
                <a href="${dlUrl}" download="${transferEsc(f.name)}"
                    class="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-medium shadow-sm transition inline-flex items-center gap-1">
                    <span>📥</span><span>下载</span>
                </a>
                <button type="button" class="tf-del-btn px-2.5 py-1.5 rounded-lg border border-gray-200 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 text-gray-500 text-xs font-medium transition cursor-pointer" data-idx="${idx}">
                    🗑️ 删除
                </button>
            </div>
        </div>`;
    }).join('') + `</div>`;

    wrap.querySelectorAll('.tf-row-check').forEach(cb => {
        cb.onchange = () => {
            const f = files[Number(cb.dataset.idx)];
            if (!f) return;
            if (cb.checked) _transferState.selected.add(f.name);
            else _transferState.selected.delete(f.name);
            _renderTransferFiles();
        };
    });

    wrap.querySelectorAll('.tf-del-btn').forEach(btn => {
        btn.onclick = async () => {
            const f = files[Number(btn.dataset.idx)];
            if (!f) return;
            if (!confirm(`确定从 VPS 中转站删除「${f.name}」吗？`)) return;
            await _deleteTransferNames([f.name]);
        };
    });
}

async function _refreshTransferList(showFeedback = false) {
    const btn = document.getElementById('tfRefreshBtn');
    if (btn) {
        btn.disabled = true;
        btn.textContent = '⏳ 刷新中...';
    }
    try {
        const res = await fetch('/api/transfer/list', { cache: 'no-store' });
        const data = await res.json();
        _transferState.data = data;
        if (data.error) {
            _showTransferBanner('err', '❌ 连接 VPS 失败: ' + data.error);
        } else if (showFeedback) {
            _showTransferBanner('ok', `✅ 已刷新，当前共有 ${data.total_count || 0} 个中转文件`);
        }
        _renderTransferSummary();
        _renderTransferFiles();
    } catch (e) {
        _showTransferBanner('err', '❌ 刷新失败: ' + e.message);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = '🔄 刷新列表';
        }
    }
}

function _enqueueTransferFiles(files) {
    const noteEl = document.getElementById('tfNoteInput');
    const note = noteEl ? noteEl.value.trim() : '';
    for (const file of files) {
        _transferState.tasks.unshift({
            id: _transferState.taskSeq++,
            file,
            name: file.name || '未命名文件',
            size: file.size || 0,
            note,
            status: 'queued',
            loaded: 0,
            speed: 0,
            error: '',
            finalName: '',
            xhr: null,
        });
    }
    if (noteEl && files.length) noteEl.value = '';
    _renderTransferQueue();
    _processTransferQueue();
}

function _renderTransferQueue() {
    const wrap = document.getElementById('tfQueueWrap');
    const list = document.getElementById('tfQueueList');
    if (!wrap || !list) return;
    if (_transferState.tasks.length === 0) {
        wrap.classList.add('hidden');
        return;
    }
    wrap.classList.remove('hidden');

    list.innerHTML = _transferState.tasks.map(t => {
        const pct = t.size > 0 ? Math.min(100, Math.round((t.loaded / t.size) * 100)) : (t.status === 'done' ? 100 : 0);
        let badge = '';
        let barCls = 'bg-emerald-500';
        if (t.status === 'queued') {
            badge = `<span class="text-[11px] text-gray-500">排队中</span>`;
            barCls = 'bg-gray-300';
        } else if (t.status === 'uploading') {
            const spd = t.speed > 0 ? ` · ${transferFmtSize(t.speed)}/s` : '';
            badge = `<span class="text-[11px] text-sky-600 font-medium">${pct}%${spd}</span>`;
            barCls = 'bg-sky-500';
        } else if (t.status === 'done') {
            const renameHint = t.finalName && t.finalName !== t.name ? ` → ${transferEsc(t.finalName)}` : '';
            badge = `<span class="text-[11px] text-emerald-600 font-medium">✅ 已上传${renameHint}</span>`;
        } else if (t.status === 'canceled') {
            badge = `<span class="text-[11px] text-amber-600">已取消</span>`;
            barCls = 'bg-amber-400';
        } else {
            badge = `<span class="text-[11px] text-rose-600">❌ ${transferEsc(t.error || '上传失败')}</span>`;
            barCls = 'bg-rose-500';
        }
        const canCancel = t.status === 'uploading' || t.status === 'queued';
        return `
        <div class="rounded-lg border border-gray-100 bg-gray-50/70 px-3 py-2.5 space-y-1.5">
            <div class="flex items-center justify-between gap-2 text-xs">
                <div class="font-medium text-gray-700 truncate">${transferFileIcon(t.name)} ${transferEsc(t.name)} <span class="text-gray-400 font-normal">(${transferFmtSize(t.size)})</span></div>
                <div class="flex items-center gap-2 shrink-0">
                    ${badge}
                    ${canCancel ? `<button type="button" class="tf-cancel-task text-[11px] text-gray-400 hover:text-rose-600 cursor-pointer" data-tid="${t.id}">取消</button>` : ''}
                </div>
            </div>
            <div class="w-full h-1.5 bg-gray-200 rounded-full overflow-hidden">
                <div class="h-full ${barCls} rounded-full transition-all duration-150" style="width:${pct}%"></div>
            </div>
        </div>`;
    }).join('');

    list.querySelectorAll('.tf-cancel-task').forEach(btn => {
        btn.onclick = () => {
            const id = Number(btn.dataset.tid);
            const t = _transferState.tasks.find(x => x.id === id);
            if (!t) return;
            if (t.status === 'queued') {
                t.status = 'canceled';
                _renderTransferQueue();
            } else if (t.status === 'uploading' && t.xhr) {
                t.status = 'canceled';
                t.xhr.abort();
                _renderTransferQueue();
            }
        };
    });
}

async function _processTransferQueue() {
    if (_transferState.uploading) return;
    _transferState.uploading = true;
    try {
        while (true) {
            // 按先进先出顺序（tasks 是 unshift 放前面的，取最后一个 queued）
            const queued = _transferState.tasks.filter(t => t.status === 'queued');
            const task = queued[queued.length - 1];
            if (!task) break;
            await _uploadSingleTransferTask(task);
        }
    } finally {
        _transferState.uploading = false;
    }
}

function _uploadSingleTransferTask(task) {
    return new Promise((resolve) => {
        task.status = 'uploading';
        task.loaded = 0;
        task.speed = 0;
        _renderTransferQueue();

        const xhr = new XMLHttpRequest();
        task.xhr = xhr;

        let url = `/api/transfer/upload?name=${encodeURIComponent(task.name)}&size=${encodeURIComponent(String(task.size))}`;
        if (task.note) url += `&note=${encodeURIComponent(task.note)}`;

        let lastTime = Date.now();
        let lastLoaded = 0;
        let lastRender = 0;

        xhr.upload.onprogress = (e) => {
            if (!e.lengthComputable) return;
            task.loaded = e.loaded;
            const now = Date.now();
            const dt = (now - lastTime) / 1000;
            if (dt >= 0.4) {
                task.speed = (e.loaded - lastLoaded) / dt;
                lastTime = now;
                lastLoaded = e.loaded;
            }
            if (now - lastRender >= 180 || e.loaded === e.total) {
                lastRender = now;
                _renderTransferQueue();
            }
        };

        xhr.onload = async () => {
            task.xhr = null;
            let resp = {};
            try { resp = JSON.parse(xhr.responseText || '{}'); } catch (_) {}
            if (xhr.status >= 200 && xhr.status < 300 && resp.ok) {
                task.status = 'done';
                task.loaded = task.size;
                task.finalName = resp.name || task.name;
                _renderTransferQueue();
                await _refreshTransferList(false);
                _showTransferBanner('ok', `✅ 已上传「${task.finalName}」到 VPS 中转站，另一台电脑刷新即可下载`);
            } else if (task.status !== 'canceled') {
                task.status = 'error';
                task.error = resp.error || `HTTP ${xhr.status}`;
                _renderTransferQueue();
                _showTransferBanner('err', `❌ 上传「${task.name}」失败: ${task.error}`);
            }
            resolve();
        };

        xhr.onerror = () => {
            task.xhr = null;
            if (task.status !== 'canceled') {
                task.status = 'error';
                task.error = '网络连接中断';
                _renderTransferQueue();
            }
            resolve();
        };

        xhr.onabort = () => {
            task.xhr = null;
            task.status = 'canceled';
            _renderTransferQueue();
            resolve();
        };

        xhr.open('POST', url, true);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');
        xhr.send(task.file);
    });
}

async function _deleteTransferNames(names) {
    if (!names || !names.length) return;
    _showTransferBanner('info', `⏳ 正在从 VPS 删除 ${names.length} 个文件...`);
    try {
        const res = await fetch('/api/transfer/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ names }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
            _showTransferBanner('err', '❌ 删除失败: ' + (data.error || `HTTP ${res.status}`));
            return;
        }
        names.forEach(n => _transferState.selected.delete(n));
        await _refreshTransferList(false);
        _showTransferBanner('ok', `✅ 已删除 ${names.length} 个文件`);
    } catch (e) {
        _showTransferBanner('err', '❌ 删除失败: ' + e.message);
    }
}

async function _deleteSelectedTransferFiles() {
    const names = Array.from(_transferState.selected);
    if (!names.length) return;
    if (!confirm(`确定删除选中的 ${names.length} 个中转文件吗？`)) return;
    await _deleteTransferNames(names);
}

async function _clearAllTransferFiles() {
    const count = (_transferState.data && Array.isArray(_transferState.data.files)) ? _transferState.data.files.length : 0;
    if (!count) return;
    if (!confirm(`确定清空 VPS 中转站里的全部 ${count} 个文件吗？此操作不影响日常同步数据。`)) return;
    _showTransferBanner('info', '⏳ 正在清空 VPS 中转站...');
    try {
        const res = await fetch('/api/transfer/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ all: true }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
            _showTransferBanner('err', '❌ 清空失败: ' + (data.error || `HTTP ${res.status}`));
            return;
        }
        _transferState.selected.clear();
        await _refreshTransferList(false);
        _showTransferBanner('ok', '✅ 中转站已清空');
    } catch (e) {
        _showTransferBanner('err', '❌ 清空失败: ' + e.message);
    }
}
