// ========== 🔐 其他 -> 啊啊啊（加密账单与私密图片/视频模块） ==========
// 后端独立存储于 storage/aaa/，所有账单字段与图片/视频文件在磁盘上均为 AES-256-GCM 密文，
// 仅通过网页端 /api/aaa/* 接口实时解密展示。

const AAA_PRIVACY_KEY = 'homeserver_aaa_privacy_masked';

const __aaaState = {
    viewMode: 'list', // 'list' | 'calendar'
    calYear: null,
    calMonth: null, // 1-12
    calSelectedDate: '', // YYYY-MM-DD
    year: '',
    type: '',
    category: '',
    subCategory: '',
    tag: '',
    q: '',
    hasMedia: false,
    page: 1,
    pageSize: 50,
    showStats: true,
    masked: (() => { try { return localStorage.getItem(AAA_PRIVACY_KEY) === '1'; } catch (_) { return false; } })(),
    data: null,
    chart: null,
    chartResizeObserver: null,
    chartResizeHandler: null,
    // 编辑弹窗中临时上传但尚未保存的媒体 ID，取消弹窗时自动清理
    pendingUploads: [],
};

function aaaTodayStr() {
    const now = new Date();
    const p = n => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

function aaaWeekdayText(ds) {
    const m = String(ds || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return '';
    const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][dt.getDay()] || '';
}

function aaaEnsureCalendarMonth(records) {
    const now = new Date();
    const todayStr = aaaTodayStr();
    if (__aaaState.calYear == null || __aaaState.calMonth == null) {
        const curYm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        const hasCurMonth = (records || []).some(r => String(r.time || '').startsWith(curYm));
        if (hasCurMonth || !(records && records.length)) {
            __aaaState.calYear = now.getFullYear();
            __aaaState.calMonth = now.getMonth() + 1;
            __aaaState.calSelectedDate = todayStr;
        } else {
            // 默认跳到最近一条记录所在的月份，避免刚切月历看到空白页
            const latestDate = String(records[0].time || '').slice(0, 10);
            const m = latestDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
            if (m) {
                __aaaState.calYear = Number(m[1]);
                __aaaState.calMonth = Number(m[2]);
                __aaaState.calSelectedDate = latestDate;
            } else {
                __aaaState.calYear = now.getFullYear();
                __aaaState.calMonth = now.getMonth() + 1;
                __aaaState.calSelectedDate = todayStr;
            }
        }
    }
    if (!__aaaState.calSelectedDate) {
        __aaaState.calSelectedDate = todayStr;
    }
}

function aaaSyncCalendarToYearFilter(records) {
    if (__aaaState.viewMode !== 'calendar' || !__aaaState.year) return;
    const targetYear = Number(__aaaState.year);
    if (!targetYear) return;
    if (__aaaState.calYear === targetYear) return;
    const firstInYear = (records || []).find(r => String(r.time || '').startsWith(__aaaState.year + '-'));
    if (firstInYear) {
        const ds = String(firstInYear.time || '').slice(0, 10);
        const m = ds.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (m) {
            __aaaState.calYear = Number(m[1]);
            __aaaState.calMonth = Number(m[2]);
            __aaaState.calSelectedDate = ds;
            return;
        }
    }
    __aaaState.calYear = targetYear;
    __aaaState.calMonth = 1;
    __aaaState.calSelectedDate = `${targetYear}-01-01`;
}

function escAaa(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function aaaFmtMoney(v, prefix = '') {
    if (__aaaState.masked) return '****';
    const n = Number(v || 0);
    if (!isFinite(n)) return '¥0';
    const abs = Math.abs(n);
    const str = abs.toLocaleString('zh-CN', {
        minimumFractionDigits: abs % 1 === 0 ? 0 : 2,
        maximumFractionDigits: 2,
    });
    return `${prefix}¥${str}`;
}

function aaaFmtNote(s) {
    const t = String(s || '');
    if (!t) return '';
    return __aaaState.masked ? '••••••' : t;
}

function aaaMediaUrl(id) {
    return '/api/aaa/media/' + encodeURIComponent(String(id || ''));
}

function aaaBuildQuery() {
    const p = new URLSearchParams();
    if (__aaaState.year) p.set('year', __aaaState.year);
    if (__aaaState.type) p.set('type', __aaaState.type);
    if (__aaaState.category) p.set('category', __aaaState.category);
    if (__aaaState.subCategory) p.set('sub_category', __aaaState.subCategory);
    if (__aaaState.tag) p.set('tag', __aaaState.tag);
    if (__aaaState.q.trim()) p.set('q', __aaaState.q.trim());
    if (__aaaState.hasMedia) p.set('has_media', '1');
    const qs = p.toString();
    return qs ? '?' + qs : '';
}

function aaaDestroyChart() {
    if (__aaaState.chartResizeObserver) {
        try { __aaaState.chartResizeObserver.disconnect(); } catch (_) {}
        __aaaState.chartResizeObserver = null;
    }
    if (__aaaState.chartResizeHandler) {
        window.removeEventListener('resize', __aaaState.chartResizeHandler);
        __aaaState.chartResizeHandler = null;
    }
    if (__aaaState.chart) {
        try { __aaaState.chart.dispose(); } catch (_) {}
        __aaaState.chart = null;
    }
}

async function renderAaaPage() {
    const view = $('#view');
    if (!__aaaState.data) {
        view.innerHTML = '<div class="text-gray-400 py-20 text-center">🔐 正在解密加载「啊啊啊」账单...</div>';
    }
    try {
        const resp = await api('GET', '/api/aaa/records' + aaaBuildQuery());
        __aaaState.data = resp;
        aaaRenderView();
    } catch (e) {
        console.error('[aaa] load error:', e);
        view.innerHTML = `
        <div class="bg-red-50 text-red-700 py-10 px-6 text-center rounded-2xl m-6 border border-red-200 space-y-3">
            <div class="text-lg font-bold">❌ 「啊啊啊」账单加载失败</div>
            <div class="font-mono text-sm break-all">${escAaa(e && e.message ? e.message : String(e))}</div>
            <div class="text-xs text-red-500">如果是刚拉取代码后首次运行，请确认已重新编译并重启最新版 homeserver.exe</div>
            <div>
                <button type="button" id="aaaRetryLoadBtn" class="px-4 py-2 text-sm rounded-xl bg-red-600 text-white hover:bg-red-700 transition">🔄 重试加载</button>
            </div>
        </div>`;
        const retryBtn = $('#aaaRetryLoadBtn');
        if (retryBtn) retryBtn.onclick = () => renderAaaPage();
    }
}

function aaaRenderView() {
    aaaDestroyChart();
    const view = $('#view');
    const data = __aaaState.data || { records: [], total_count: 0, filtered_count: 0, summary: {}, filters: {}, mumu_files: [] };
    const records = data.records || [];
    const summary = data.summary || {};
    const filters = data.filters || { years: [], categories: [], sub_categories: [], tags: [] };
    const mumuFiles = data.mumu_files || [];

    const totalPages = Math.max(1, Math.ceil(records.length / __aaaState.pageSize));
    if (__aaaState.page > totalPages) __aaaState.page = totalPages;
    const startIdx = (__aaaState.page - 1) * __aaaState.pageSize;
    const pageRecords = records.slice(startIdx, startIdx + __aaaState.pageSize);

    const avgExpense = summary.expense_count > 0 ? (summary.total_expense / summary.expense_count) : 0;
    const hasFilter = Boolean(__aaaState.year || __aaaState.type || __aaaState.category || __aaaState.subCategory || __aaaState.tag || __aaaState.q.trim() || __aaaState.hasMedia);

    const byYear = summary.by_year || [];
    const byCat = summary.by_category || [];
    const byTag = summary.by_tag || [];

    view.innerHTML = `
    <div class="space-y-5">
        <!-- 顶部标题栏 -->
        <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
                <div class="flex items-center gap-2.5 flex-wrap">
                    <h1 class="text-2xl font-bold text-gray-800">🔐 啊啊啊</h1>
                    <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200" title="本模块数据库字段与上传的图片/视频均采用 AES-256-GCM 加密保存，直接访问后端目录无法查看，仅能通过网页解密展示">
                        🛡️ AES-256 全量加密
                    </span>
                </div>
                <p class="text-xs text-gray-400 mt-1">
                    独立加密账单库（storage/aaa/），支持木木账单导入、逐条编辑与加密图片/视频附件 · 共 ${data.total_count || 0} 条记录
                </p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                <div class="inline-flex items-center p-0.5 rounded-xl bg-gray-100 border border-gray-200">
                    <button type="button" id="aaaViewList" class="px-3 py-1.5 text-sm rounded-lg font-medium transition ${__aaaState.viewMode === 'list' ? 'bg-white text-emerald-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'}">
                        📋 列表
                    </button>
                    <button type="button" id="aaaViewCal" class="px-3 py-1.5 text-sm rounded-lg font-medium transition ${__aaaState.viewMode === 'calendar' ? 'bg-white text-emerald-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'}">
                        📅 月历
                    </button>
                </div>
                <button id="aaaBtnMask" class="px-3 py-2 text-sm rounded-xl border ${__aaaState.masked ? 'bg-amber-50 border-amber-200 text-amber-700' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'} transition">
                    ${__aaaState.masked ? '🙈 取消脱敏' : '👁️ 隐私脱敏'}
                </button>
                <button id="aaaBtnImport" class="px-3.5 py-2 text-sm rounded-xl bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 font-medium transition">
                    📥 导入木木账单${mumuFiles.length ? ` (${mumuFiles.length})` : ''}
                </button>
                <a href="/api/aaa/export" class="px-3 py-2 text-sm rounded-xl bg-white border border-gray-200 text-gray-600 hover:bg-gray-50 transition">
                    📤 导出备份
                </a>
                <button id="aaaBtnNew" class="px-4 py-2 text-sm rounded-xl bg-emerald-500 text-white hover:bg-emerald-600 font-medium shadow-sm transition">
                    ➕ 新增账单
                </button>
            </div>
        </div>

        <!-- 若尚未导入数据且发现了木木文件，给一个显眼的一键导入提示 -->
        ${(data.total_count === 0 && mumuFiles.length > 0) ? `
        <div class="bg-indigo-50 border border-indigo-200 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div class="flex items-center gap-3">
                <span class="text-2xl">📂</span>
                <div>
                    <div class="font-semibold text-indigo-900 text-sm">在 backend 同级目录发现木木导出文件：${escAaa(mumuFiles[0].name)}</div>
                    <div class="text-xs text-indigo-600 mt-0.5">点击右侧按钮即可一键加密导入全部账单记录（自动去重）</div>
                </div>
            </div>
            <button id="aaaQuickImportBtn" data-file="${escAaa(mumuFiles[0].name)}" class="px-4 py-2 text-sm rounded-xl bg-indigo-600 text-white hover:bg-indigo-700 font-medium transition">
                ⚡ 一键加密导入
            </button>
        </div>` : ''}

        <!-- 核心指标卡片 -->
        <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">累计支出${hasFilter ? '（已筛选）' : ''}</div>
                <div class="text-2xl font-bold text-rose-600 mt-1">${aaaFmtMoney(summary.total_expense, '-')}</div>
                <div class="text-xs text-gray-400 mt-1">${summary.expense_count || 0} 笔支出 · 均笔 ${aaaFmtMoney(avgExpense)} · 累计优惠 ${aaaFmtMoney(summary.total_discount)}</div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">净支出</div>
                <div class="text-2xl font-bold text-gray-800 mt-1">${aaaFmtMoney(summary.net_expense)}</div>
                <div class="text-xs text-gray-400 mt-1">当前展示 ${records.length} / ${data.total_count || 0} 条</div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">加密媒体附件</div>
                <div class="text-2xl font-bold text-indigo-600 mt-1">${summary.media_count || 0} <span class="text-sm font-normal text-gray-400">个</span></div>
                <div class="text-xs text-gray-400 mt-1">图片/视频均以 .vault 密文落盘</div>
            </div>
        </div>

        <!-- 统计概览（仅列表视图展示，月历视图下直接突出日历） -->
        ${(__aaaState.viewMode === 'list' && records.length > 0) ? `
        <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
            <div class="flex items-center justify-between mb-3">
                <div class="font-semibold text-gray-700 text-sm">📊 账单统计概览</div>
                <button id="aaaToggleStats" class="text-xs text-gray-400 hover:text-gray-600">${__aaaState.showStats ? '收起 ▴' : '展开 ▾'}</button>
            </div>
            ${__aaaState.showStats ? `
            <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div class="lg:col-span-6 min-w-0">
                    <div class="text-xs text-gray-400 mb-1">年度支出趋势（点击柱子按年份筛选）</div>
                    <div id="aaaYearChart" class="w-full overflow-hidden" style="height: 210px;"></div>
                </div>
                <div class="lg:col-span-3 min-w-0">
                    <div class="text-xs text-gray-400 mb-2">按分类统计</div>
                    <div class="space-y-1.5 max-h-[195px] overflow-y-auto pr-1">
                        ${byCat.map(b => `
                        <div class="flex items-center justify-between text-xs bg-gray-50 hover:bg-gray-100 rounded-lg px-2.5 py-1.5">
                            <span class="text-gray-700 font-medium truncate">${escAaa(b.key)} <span class="text-gray-400 font-normal">(${b.count})</span></span>
                            <span class="text-rose-600 font-semibold shrink-0 ml-2">${aaaFmtMoney(b.expense)}</span>
                        </div>`).join('')}
                    </div>
                </div>
                <div class="lg:col-span-3 min-w-0">
                    <div class="text-xs text-gray-400 mb-2">按标签统计（点击筛选）</div>
                    <div class="space-y-1.5 max-h-[195px] overflow-y-auto pr-1">
                        ${byTag.length ? byTag.map(b => `
                        <button type="button" data-aaa-tag="${escAaa(b.key)}" class="w-full flex items-center justify-between text-xs ${__aaaState.tag === b.key ? 'bg-emerald-50 ring-1 ring-emerald-300' : 'bg-gray-50 hover:bg-gray-100'} rounded-lg px-2.5 py-1.5 transition text-left">
                            <span class="text-gray-700 font-medium truncate">#${escAaa(b.key)} <span class="text-gray-400 font-normal">(${b.count})</span></span>
                            <span class="text-rose-600 font-semibold shrink-0 ml-2">${aaaFmtMoney(b.expense)}</span>
                        </button>`).join('') : '<div class="text-xs text-gray-400 py-4 text-center">暂无标签</div>'}
                    </div>
                </div>
            </div>` : ''}
        </div>` : ''}

        <!-- 筛选条 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
            <div class="flex flex-wrap items-center gap-2.5">
                <select id="aaaFilterYear" class="px-3 py-1.5 text-sm border border-gray-200 rounded-xl bg-white">
                    <option value="">全部年份</option>
                    ${(filters.years || []).map(y => `<option value="${escAaa(y)}" ${__aaaState.year === y ? 'selected' : ''}>${escAaa(y)} 年</option>`).join('')}
                </select>
                <select id="aaaFilterType" class="px-3 py-1.5 text-sm border border-gray-200 rounded-xl bg-white">
                    <option value="">全部类型</option>
                    <option value="支出" ${__aaaState.type === '支出' ? 'selected' : ''}>支出</option>
                    <option value="收入" ${__aaaState.type === '收入' ? 'selected' : ''}>收入</option>
                </select>
                <select id="aaaFilterCat" class="px-3 py-1.5 text-sm border border-gray-200 rounded-xl bg-white">
                    <option value="">全部分类</option>
                    ${(filters.categories || []).map(c => `<option value="${escAaa(c)}" ${__aaaState.category === c ? 'selected' : ''}>${escAaa(c)}</option>`).join('')}
                </select>
                <select id="aaaFilterSubCat" class="px-3 py-1.5 text-sm border border-gray-200 rounded-xl bg-white">
                    <option value="">全部二级分类</option>
                    ${(filters.sub_categories || []).map(c => `<option value="${escAaa(c)}" ${__aaaState.subCategory === c ? 'selected' : ''}>${escAaa(c)}</option>`).join('')}
                </select>
                <select id="aaaFilterTag" class="px-3 py-1.5 text-sm border border-gray-200 rounded-xl bg-white">
                    <option value="">全部标签</option>
                    ${(filters.tags || []).map(t => `<option value="${escAaa(t)}" ${__aaaState.tag === t ? 'selected' : ''}>#${escAaa(t)}</option>`).join('')}
                </select>
                <label class="inline-flex items-center gap-1.5 text-sm text-gray-600 px-2 cursor-pointer select-none">
                    <input id="aaaFilterHasMedia" type="checkbox" class="rounded text-emerald-500" ${__aaaState.hasMedia ? 'checked' : ''}>
                    <span>仅看含图片/视频</span>
                </label>
                <div class="flex-1 min-w-[200px] flex items-center gap-1.5">
                    <input id="aaaFilterQ" type="text" value="${escAaa(__aaaState.q)}" placeholder="搜索备注、分类、标签、时间..." class="w-full px-3 py-1.5 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200">
                    <button id="aaaBtnSearch" class="px-3 py-1.5 text-sm rounded-xl bg-gray-800 text-white hover:bg-gray-700 shrink-0">搜索</button>
                    ${hasFilter ? `<button id="aaaBtnReset" class="px-3 py-1.5 text-sm rounded-xl bg-gray-100 text-gray-600 hover:bg-gray-200 shrink-0">重置</button>` : ''}
                </div>
            </div>
        </div>

        ${__aaaState.viewMode === 'calendar' ? aaaRenderCalendarSection(records, data) : `
        <!-- 账单列表 -->
        <div class="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
            ${pageRecords.length === 0 ? `
            <div class="py-16 text-center text-gray-400">
                <div class="text-4xl mb-2">🔐</div>
                <div class="text-sm">${data.total_count === 0 ? '还没有账单记录，点击右上角「导入木木账单」或「新增账单」' : '当前筛选条件下没有匹配的记录'}</div>
            </div>` : `
            <div class="overflow-x-auto">
                <table class="w-full text-sm">
                    <thead class="bg-gray-50 text-gray-500 text-xs uppercase border-b border-gray-100">
                        <tr>
                            <th class="text-left px-4 py-3 font-medium whitespace-nowrap">时间</th>
                            <th class="text-left px-4 py-3 font-medium whitespace-nowrap">分类</th>
                            <th class="text-right px-4 py-3 font-medium whitespace-nowrap">金额</th>
                            <th class="text-left px-4 py-3 font-medium">备注</th>
                            <th class="text-left px-4 py-3 font-medium whitespace-nowrap">标签</th>
                            <th class="text-left px-4 py-3 font-medium whitespace-nowrap">加密附件</th>
                            <th class="text-right px-4 py-3 font-medium whitespace-nowrap">操作</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-gray-100">
                        ${pageRecords.map(r => aaaRenderRow(r)).join('')}
                    </tbody>
                </table>
            </div>
            <!-- 分页栏 -->
            <div class="px-4 py-3 bg-gray-50/70 border-t border-gray-100 flex flex-wrap items-center justify-between gap-2 text-xs text-gray-500">
                <div>第 ${startIdx + 1}-${Math.min(startIdx + pageRecords.length, records.length)} 条，共 ${records.length} 条</div>
                <div class="flex items-center gap-1.5">
                    <button id="aaaPagePrev" class="px-2.5 py-1 rounded-lg border bg-white hover:bg-gray-50 disabled:opacity-40" ${__aaaState.page <= 1 ? 'disabled' : ''}>上一页</button>
                    <span class="px-2">${__aaaState.page} / ${totalPages}</span>
                    <button id="aaaPageNext" class="px-2.5 py-1 rounded-lg border bg-white hover:bg-gray-50 disabled:opacity-40" ${__aaaState.page >= totalPages ? 'disabled' : ''}>下一页</button>
                </div>
            </div>`}
        </div>`}
    </div>`;

    aaaBindEvents(byYear);
}

// ========== 月历视图渲染 ==========

function aaaRenderCalendarSection(records, data) {
    aaaEnsureCalendarMonth(records);
    aaaSyncCalendarToYearFilter(records);

    const y = __aaaState.calYear;
    const m = __aaaState.calMonth; // 1-12
    const ym = `${y}-${String(m).padStart(2, '0')}`;
    const todayStr = aaaTodayStr();

    // 按日期 YYYY-MM-DD 分组
    const byDate = {};
    (records || []).forEach(r => {
        const ds = String(r.time || '').slice(0, 10);
        if (!ds) return;
        if (!byDate[ds]) byDate[ds] = [];
        byDate[ds].push(r);
    });

    const firstDay = new Date(y, m - 1, 1).getDay(); // 0=Sun..6=Sat
    const startOffset = (firstDay + 6) % 7; // Mon=0..Sun=6
    const daysInMonth = new Date(y, m, 0).getDate();

    // 若当前选中日期不在本月，默认选本月有记录的最近一天（否则今天或 1 号）
    if (!__aaaState.calSelectedDate.startsWith(ym + '-')) {
        const monthDates = Object.keys(byDate).filter(d => d.startsWith(ym + '-')).sort().reverse();
        if (monthDates.length) {
            __aaaState.calSelectedDate = monthDates[0];
        } else if (todayStr.startsWith(ym + '-')) {
            __aaaState.calSelectedDate = todayStr;
        } else {
            __aaaState.calSelectedDate = `${ym}-01`;
        }
    }

    const monthRecords = (records || []).filter(r => String(r.time || '').startsWith(ym + '-'));
    let monthExpense = 0;
    let monthIncome = 0;
    const monthDaySet = new Set();
    monthRecords.forEach(r => {
        monthDaySet.add(String(r.time || '').slice(0, 10));
        if (r.type === '收入') monthIncome += Number(r.amount || 0);
        else monthExpense += Number(r.amount || 0);
    });

    // 最近一条有记录的年月（用于当月为空时的快捷跳转）
    const latestRecDate = (records && records.length) ? String(records[0].time || '').slice(0, 10) : '';
    const latestRecYm = latestRecDate.slice(0, 7);

    const cells = [];
    for (let i = 0; i < startOffset; i++) {
        cells.push(`<div class="min-h-[82px] rounded-xl bg-gray-50/40"></div>`);
    }
    for (let d = 1; d <= daysInMonth; d++) {
        const ds = `${ym}-${String(d).padStart(2, '0')}`;
        const list = byDate[ds] || [];
        let dayExp = 0;
        let dayInc = 0;
        let hasMedia = false;
        list.forEach(r => {
            if (r.type === '收入') dayInc += Number(r.amount || 0);
            else dayExp += Number(r.amount || 0);
            if (r.media && r.media.length) hasMedia = true;
        });

        const isToday = ds === todayStr;
        const isSelected = ds === __aaaState.calSelectedDate;
        const hasRec = list.length > 0;

        let cellTone = 'border-gray-100 bg-white hover:bg-gray-50';
        if (isSelected) {
            cellTone = 'border-emerald-400 bg-emerald-50/70 ring-2 ring-emerald-200';
        } else if (hasRec) {
            cellTone = dayExp > 0
                ? 'border-rose-100 bg-rose-50/25 hover:border-rose-300'
                : 'border-emerald-100 bg-emerald-50/25 hover:border-emerald-300';
        }

        cells.push(`
        <button type="button" data-aaa-cal-date="${ds}"
            class="min-h-[82px] p-2 rounded-xl border text-left flex flex-col justify-between transition ${cellTone}">
            <div class="flex items-center justify-between w-full gap-1">
                <span class="text-xs font-semibold ${isToday ? 'px-1.5 py-0.5 rounded-full bg-emerald-500 text-white' : 'text-gray-700'}">${d}</span>
                <div class="flex items-center gap-0.5 shrink-0">
                    ${hasMedia ? '<span class="text-[10px]" title="含加密图片/视频">📎</span>' : ''}
                    ${hasRec ? `<span class="text-[10px] px-1.5 py-0.5 rounded-full ${dayExp > 0 ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'} font-medium">${list.length}</span>` : ''}
                </div>
            </div>
            <div class="w-full space-y-0.5 mt-1">
                ${dayExp > 0 ? `<div class="text-[11px] font-semibold text-rose-600 truncate">${aaaFmtMoney(dayExp, '-')}</div>` : ''}
                ${dayInc > 0 ? `<div class="text-[11px] font-semibold text-emerald-600 truncate">${aaaFmtMoney(dayInc, '+')}</div>` : ''}
                ${(hasRec && dayExp === 0 && dayInc === 0) ? `<div class="text-[10px] text-gray-400 truncate">¥0</div>` : ''}
            </div>
        </button>`);
    }

    const selDate = __aaaState.calSelectedDate;
    const selList = byDate[selDate] || [];
    let selExp = 0;
    let selInc = 0;
    selList.forEach(r => {
        if (r.type === '收入') selInc += Number(r.amount || 0);
        else selExp += Number(r.amount || 0);
    });

    return `
    <div class="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <!-- 左侧月历网格 -->
        <div class="lg:col-span-2 bg-white rounded-2xl border border-gray-100 p-5 shadow-sm">
            <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
                <div>
                    <div class="flex items-center gap-2 flex-wrap">
                        <h2 class="text-lg font-bold text-gray-800">📅 ${y}年${m}月</h2>
                        <span class="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">${monthDaySet.size} 天 · ${monthRecords.length} 笔</span>
                    </div>
                    <div class="text-xs text-gray-500 mt-1 flex flex-wrap items-center gap-3">
                        <span>本月支出 <b class="text-rose-600">${aaaFmtMoney(monthExpense, '-')}</b></span>
                        ${monthIncome > 0 ? `<span>本月收入 <b class="text-emerald-600">${aaaFmtMoney(monthIncome, '+')}</b></span>` : ''}
                    </div>
                </div>
                <div class="flex flex-wrap items-center gap-1.5">
                    <input type="month" id="aaaCalMonthPicker" value="${ym}" class="px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg bg-white text-gray-700">
                    <button type="button" id="aaaCalPrev" class="px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg hover:bg-gray-50">‹ 上月</button>
                    <button type="button" id="aaaCalToday" class="px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg hover:bg-gray-50">本月</button>
                    <button type="button" id="aaaCalNext" class="px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg hover:bg-gray-50">下月 ›</button>
                </div>
            </div>

            ${(monthRecords.length === 0 && latestRecYm && latestRecYm !== ym) ? `
            <div class="mb-3 px-3 py-2 rounded-xl bg-gray-50 border border-gray-100 flex flex-wrap items-center justify-between gap-2 text-xs text-gray-500">
                <span>${y}年${m}月暂无符合当前筛选条件的账单</span>
                <button type="button" id="aaaCalJumpLatest" data-date="${escAaa(latestRecDate)}" class="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 hover:bg-emerald-100 font-medium transition">
                    跳到最近记录 (${escAaa(latestRecYm)}) →
                </button>
            </div>` : ''}

            <div class="grid grid-cols-7 gap-2 mb-2 text-center text-xs font-medium text-gray-400">
                <div>周一</div><div>周二</div><div>周三</div><div>周四</div><div>周五</div><div class="text-amber-500">周六</div><div class="text-amber-500">周日</div>
            </div>
            <div class="grid grid-cols-7 gap-2">
                ${cells.join('')}
            </div>
        </div>

        <!-- 右侧当日明细 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-5 shadow-sm flex flex-col">
            <div class="flex items-center justify-between pb-3 border-b border-gray-100 mb-3 gap-2">
                <div>
                    <div class="font-bold text-gray-800">${escAaa(selDate)} <span class="text-xs font-normal text-gray-400">${escAaa(aaaWeekdayText(selDate))}</span></div>
                    <div class="text-xs text-gray-400 mt-0.5">
                        ${selList.length} 笔${selExp > 0 ? ` · 支出 <span class="text-rose-600 font-medium">${aaaFmtMoney(selExp, '-')}</span>` : ''}${selInc > 0 ? ` · 收入 <span class="text-emerald-600 font-medium">${aaaFmtMoney(selInc, '+')}</span>` : ''}
                    </div>
                </div>
                <button type="button" id="aaaCalAddDay" data-date="${escAaa(selDate)}" class="px-3 py-1.5 text-xs bg-emerald-50 text-emerald-700 hover:bg-emerald-100 rounded-lg font-medium shrink-0 transition">
                    + 记这一天
                </button>
            </div>

            ${selList.length === 0 ? `
            <div class="flex-1 flex flex-col items-center justify-center py-12 text-center">
                <div class="text-4xl mb-2">🗓️</div>
                <div class="text-sm text-gray-500 mb-3">${data.total_count === 0 ? '还没有任何账单记录' : '这一天没有账单记录'}</div>
                <button type="button" id="aaaCalAddDayEmpty" data-date="${escAaa(selDate)}" class="px-4 py-2 text-xs bg-emerald-500 text-white rounded-lg hover:bg-emerald-600 transition">
                    + 补记这一天
                </button>
            </div>` : `
            <div class="space-y-3 overflow-y-auto max-h-[540px] pr-0.5">
                ${selList.map(r => aaaRenderCalendarDayItem(r)).join('')}
            </div>`}
        </div>
    </div>`;
}

function aaaRenderCalendarDayItem(r) {
    const isIncome = r.type === '收入';
    const amtClass = isIncome ? 'text-emerald-600' : (r.amount > 0 ? 'text-rose-600' : 'text-gray-400');
    const prefix = isIncome ? '+' : (r.amount > 0 ? '-' : '');
    const catText = [r.category, r.sub_category].filter(Boolean).join(' / ') || '未分类';
    const timePart = String(r.time || '').slice(11, 16) || '';
    const tags = r.tags || [];
    const media = r.media || [];

    return `
    <div class="p-3 rounded-xl border border-gray-100 hover:border-emerald-200 bg-gray-50/40 hover:bg-white transition space-y-2">
        <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
                <div class="flex items-center gap-1.5 flex-wrap">
                    ${timePart ? `<span class="font-mono text-[11px] text-gray-400">${escAaa(timePart)}</span>` : ''}
                    <span class="inline-flex items-center px-2 py-0.5 rounded-full text-xs ${isIncome ? 'bg-emerald-50 text-emerald-700' : 'bg-gray-100 text-gray-700'}">${escAaa(catText)}</span>
                </div>
            </div>
            <div class="text-right shrink-0">
                <div class="font-semibold text-sm ${amtClass}">${aaaFmtMoney(r.amount, prefix)}</div>
                ${r.discount > 0 ? `<div class="text-[10px] text-amber-600">优惠 ${aaaFmtMoney(r.discount)}</div>` : ''}
            </div>
        </div>
        ${r.note ? `<div class="text-xs text-gray-700 break-words leading-relaxed">${escAaa(aaaFmtNote(r.note))}</div>` : ''}
        ${tags.length ? `
        <div class="flex flex-wrap gap-1">
            ${tags.map(t => `<button type="button" data-aaa-tag="${escAaa(t)}" class="px-2 py-0.5 text-[11px] rounded-full bg-indigo-50 text-indigo-600 hover:bg-indigo-100 transition">#${escAaa(t)}</button>`).join('')}
        </div>` : ''}
        ${media.length ? `
        <div class="flex items-center gap-1.5 flex-wrap pt-0.5">
            ${media.slice(0, 5).map((m, idx) => {
                if (m.kind === 'video') {
                    return `<button type="button" data-aaa-preview-rec="${r.id}" data-aaa-preview-idx="${idx}" title="${escAaa(m.name || '加密视频')}" class="relative w-11 h-11 rounded-lg bg-gray-900 text-white flex items-center justify-center text-xs hover:ring-2 hover:ring-emerald-400 transition overflow-hidden shrink-0">
                        <span>🎬</span>
                        <span class="absolute bottom-0 inset-x-0 bg-black/60 text-[8px] text-center leading-tight">视频</span>
                    </button>`;
                }
                return `<button type="button" data-aaa-preview-rec="${r.id}" data-aaa-preview-idx="${idx}" title="${escAaa(m.name || '加密图片')}" class="w-11 h-11 rounded-lg overflow-hidden border border-gray-200 hover:ring-2 hover:ring-emerald-400 transition shrink-0 bg-gray-50">
                    <img src="${aaaMediaUrl(m.id)}" loading="lazy" class="w-full h-full object-cover ${__aaaState.masked ? 'blur-sm' : ''}">
                </button>`;
            }).join('')}
            ${media.length > 5 ? `<span class="text-[11px] text-gray-400">+${media.length - 5}</span>` : ''}
        </div>` : ''}
        <div class="pt-1.5 border-t border-gray-100 flex items-center justify-between text-[11px]">
            <div class="text-gray-400 truncate">
                ${[r.account_out && ('转出:' + r.account_out), r.account_in && ('转入:' + r.account_in), r.member && ('成员:' + r.member)].filter(Boolean).map(escAaa).join(' · ')}
            </div>
            <div class="shrink-0 flex items-center gap-1">
                <button type="button" data-aaa-edit="${r.id}" class="px-2 py-0.5 rounded text-blue-600 hover:bg-blue-50 transition">编辑</button>
                <button type="button" data-aaa-del="${r.id}" class="px-2 py-0.5 rounded text-rose-500 hover:bg-rose-50 transition">删除</button>
            </div>
        </div>
    </div>`;
}

function aaaRenderRow(r) {
    const isIncome = r.type === '收入';
    const amtClass = isIncome ? 'text-emerald-600' : (r.amount > 0 ? 'text-rose-600' : 'text-gray-400');
    const prefix = isIncome ? '+' : (r.amount > 0 ? '-' : '');
    const catText = [r.category, r.sub_category].filter(Boolean).join(' / ') || '未分类';
    const tags = r.tags || [];
    const media = r.media || [];

    const mediaHtml = media.length ? `
        <div class="flex items-center gap-1.5 flex-wrap">
            ${media.slice(0, 4).map((m, idx) => {
                if (m.kind === 'video') {
                    return `<button type="button" data-aaa-preview-rec="${r.id}" data-aaa-preview-idx="${idx}" title="${escAaa(m.name || '加密视频')}" class="relative w-10 h-10 rounded-lg bg-gray-900 text-white flex items-center justify-center text-xs hover:ring-2 hover:ring-emerald-400 transition overflow-hidden shrink-0">
                        <span>🎬</span>
                        <span class="absolute bottom-0 inset-x-0 bg-black/60 text-[8px] text-center leading-tight">视频</span>
                    </button>`;
                }
                return `<button type="button" data-aaa-preview-rec="${r.id}" data-aaa-preview-idx="${idx}" title="${escAaa(m.name || '加密图片')}" class="w-10 h-10 rounded-lg overflow-hidden border border-gray-200 hover:ring-2 hover:ring-emerald-400 transition shrink-0 bg-gray-50">
                    <img src="${aaaMediaUrl(m.id)}" loading="lazy" class="w-full h-full object-cover ${__aaaState.masked ? 'blur-sm' : ''}">
                </button>`;
            }).join('')}
            ${media.length > 4 ? `<span class="text-[11px] text-gray-400">+${media.length - 4}</span>` : ''}
        </div>` : '<span class="text-xs text-gray-300">-</span>';

    return `
    <tr class="hover:bg-gray-50/80 transition">
        <td class="px-4 py-3 text-gray-600 font-mono text-xs whitespace-nowrap">${escAaa(r.time)}</td>
        <td class="px-4 py-3 whitespace-nowrap">
            <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs ${isIncome ? 'bg-emerald-50 text-emerald-700' : 'bg-gray-100 text-gray-700'}">
                ${escAaa(catText)}
            </span>
        </td>
        <td class="px-4 py-3 text-right whitespace-nowrap">
            <div class="font-semibold ${amtClass}">${aaaFmtMoney(r.amount, prefix)}</div>
            ${r.discount > 0 ? `<div class="text-[11px] text-amber-600">优惠 ${aaaFmtMoney(r.discount)}</div>` : ''}
        </td>
        <td class="px-4 py-3 text-gray-700 max-w-md">
            <div class="break-words">${escAaa(aaaFmtNote(r.note)) || '<span class="text-gray-300">-</span>'}</div>
            ${(r.account_out || r.account_in || r.reimburse || r.member) ? `
            <div class="text-[11px] text-gray-400 mt-0.5 space-x-2">
                ${r.account_out ? `<span>转出:${escAaa(r.account_out)}</span>` : ''}
                ${r.account_in ? `<span>转入:${escAaa(r.account_in)}</span>` : ''}
                ${r.reimburse ? `<span>报销:${escAaa(r.reimburse)}</span>` : ''}
                ${r.member ? `<span>成员:${escAaa(r.member)}</span>` : ''}
            </div>` : ''}
        </td>
        <td class="px-4 py-3 whitespace-nowrap">
            ${tags.length ? `<div class="flex flex-wrap gap-1">${tags.map(t => `<button type="button" data-aaa-tag="${escAaa(t)}" class="px-2 py-0.5 text-xs rounded-full bg-indigo-50 text-indigo-600 hover:bg-indigo-100 transition">#${escAaa(t)}</button>`).join('')}</div>` : '<span class="text-xs text-gray-300">-</span>'}
        </td>
        <td class="px-4 py-3">${mediaHtml}</td>
        <td class="px-4 py-3 text-right whitespace-nowrap">
            <button type="button" data-aaa-edit="${r.id}" class="text-xs px-2.5 py-1 rounded-lg text-blue-600 hover:bg-blue-50 transition">编辑</button>
            <button type="button" data-aaa-del="${r.id}" class="text-xs px-2.5 py-1 rounded-lg text-rose-500 hover:bg-rose-50 transition ml-1">删除</button>
        </td>
    </tr>`;
}

function aaaBindEvents(byYear) {
    const viewListBtn = $('#aaaViewList');
    if (viewListBtn) {
        viewListBtn.onclick = () => {
            if (__aaaState.viewMode === 'list') return;
            __aaaState.viewMode = 'list';
            aaaRenderView();
        };
    }
    const viewCalBtn = $('#aaaViewCal');
    if (viewCalBtn) {
        viewCalBtn.onclick = () => {
            if (__aaaState.viewMode === 'calendar') return;
            __aaaState.viewMode = 'calendar';
            aaaRenderView();
        };
    }

    // 月历交互事件
    const navigateCalMonth = (targetY, targetM, targetDate = '') => {
        const dt = new Date(targetY, targetM - 1, 1);
        __aaaState.calYear = dt.getFullYear();
        __aaaState.calMonth = dt.getMonth() + 1;
        __aaaState.calSelectedDate = targetDate || '';
        // 如果当前开启了年份筛选且切到了其他年份，自动取消年份筛选并重新拉取数据，避免看到空月历
        if (__aaaState.year && String(__aaaState.calYear) !== String(__aaaState.year)) {
            __aaaState.year = '';
            __aaaState.page = 1;
            renderAaaPage();
            return;
        }
        aaaRenderView();
    };

    const calPrev = $('#aaaCalPrev');
    if (calPrev) calPrev.onclick = () => navigateCalMonth(__aaaState.calYear, __aaaState.calMonth - 1);
    const calNext = $('#aaaCalNext');
    if (calNext) calNext.onclick = () => navigateCalMonth(__aaaState.calYear, __aaaState.calMonth + 1);
    const calToday = $('#aaaCalToday');
    if (calToday) {
        calToday.onclick = () => {
            const now = new Date();
            navigateCalMonth(now.getFullYear(), now.getMonth() + 1, aaaTodayStr());
        };
    }
    const calPicker = $('#aaaCalMonthPicker');
    if (calPicker) {
        calPicker.onchange = () => {
            const m = String(calPicker.value || '').match(/^(\d{4})-(\d{2})$/);
            if (m) navigateCalMonth(Number(m[1]), Number(m[2]));
        };
    }
    const calJumpLatest = $('#aaaCalJumpLatest');
    if (calJumpLatest) {
        calJumpLatest.onclick = () => {
            const ds = calJumpLatest.dataset.date || '';
            const m = ds.match(/^(\d{4})-(\d{2})-(\d{2})$/);
            if (m) navigateCalMonth(Number(m[1]), Number(m[2]), ds);
        };
    }
    $$('[data-aaa-cal-date]').forEach(btn => {
        btn.onclick = () => {
            __aaaState.calSelectedDate = btn.dataset.aaaCalDate;
            aaaRenderView();
        };
    });
    const bindAddDay = id => {
        const btn = $(id);
        if (btn) btn.onclick = () => openAaaEditorModal(null, btn.dataset.date || '');
    };
    bindAddDay('#aaaCalAddDay');
    bindAddDay('#aaaCalAddDayEmpty');

    const maskBtn = $('#aaaBtnMask');
    if (maskBtn) {
        maskBtn.onclick = () => {
            __aaaState.masked = !__aaaState.masked;
            try { localStorage.setItem(AAA_PRIVACY_KEY, __aaaState.masked ? '1' : '0'); } catch (_) {}
            aaaRenderView();
        };
    }

    const toggleStats = $('#aaaToggleStats');
    if (toggleStats) {
        toggleStats.onclick = () => {
            __aaaState.showStats = !__aaaState.showStats;
            aaaRenderView();
        };
    }

    const newBtn = $('#aaaBtnNew');
    if (newBtn) newBtn.onclick = () => openAaaEditorModal(null);

    const importBtn = $('#aaaBtnImport');
    if (importBtn) importBtn.onclick = () => openAaaImportModal();

    const quickImportBtn = $('#aaaQuickImportBtn');
    if (quickImportBtn) {
        quickImportBtn.onclick = async () => {
            const file = quickImportBtn.dataset.file;
            quickImportBtn.disabled = true;
            quickImportBtn.textContent = '导入中...';
            try {
                const res = await api('POST', '/api/aaa/import-mumu-local', { file });
                alert(`导入完成！\n文件：${res.file}\n共解析：${res.total} 条\n新增加密入库：${res.inserted} 条\n跳过重复：${res.skipped} 条`);
                __aaaState.page = 1;
                await renderAaaPage();
            } catch (e) {
                alert('导入失败：' + e.message);
                quickImportBtn.disabled = false;
                quickImportBtn.textContent = '⚡ 一键加密导入';
            }
        };
    }

    const bindSelect = (id, key) => {
        const el = $(id);
        if (!el) return;
        el.onchange = () => {
            __aaaState[key] = el.value;
            __aaaState.page = 1;
            renderAaaPage();
        };
    };
    bindSelect('#aaaFilterYear', 'year');
    bindSelect('#aaaFilterType', 'type');
    bindSelect('#aaaFilterCat', 'category');
    bindSelect('#aaaFilterSubCat', 'subCategory');
    bindSelect('#aaaFilterTag', 'tag');

    const hasMediaEl = $('#aaaFilterHasMedia');
    if (hasMediaEl) {
        hasMediaEl.onchange = () => {
            __aaaState.hasMedia = hasMediaEl.checked;
            __aaaState.page = 1;
            renderAaaPage();
        };
    }

    const doSearch = () => {
        const qEl = $('#aaaFilterQ');
        __aaaState.q = qEl ? qEl.value : '';
        __aaaState.page = 1;
        renderAaaPage();
    };
    const searchBtn = $('#aaaBtnSearch');
    if (searchBtn) searchBtn.onclick = doSearch;
    const qInput = $('#aaaFilterQ');
    if (qInput) {
        qInput.onkeydown = e => { if (e.key === 'Enter') doSearch(); };
    }

    const resetBtn = $('#aaaBtnReset');
    if (resetBtn) {
        resetBtn.onclick = () => {
            __aaaState.year = '';
            __aaaState.type = '';
            __aaaState.category = '';
            __aaaState.subCategory = '';
            __aaaState.tag = '';
            __aaaState.q = '';
            __aaaState.hasMedia = false;
            __aaaState.page = 1;
            renderAaaPage();
        };
    }

    $$('[data-aaa-tag]').forEach(btn => {
        btn.onclick = () => {
            const t = btn.dataset.aaaTag;
            __aaaState.tag = (__aaaState.tag === t) ? '' : t;
            __aaaState.page = 1;
            renderAaaPage();
        };
    });

    $$('[data-aaa-edit]').forEach(btn => {
        btn.onclick = () => {
            const id = Number(btn.dataset.aaaEdit);
            const rec = ((__aaaState.data && __aaaState.data.records) || []).find(x => x.id === id);
            if (rec) openAaaEditorModal(rec);
        };
    });

    $$('[data-aaa-del]').forEach(btn => {
        btn.onclick = async () => {
            const id = Number(btn.dataset.aaaDel);
            if (!confirm('确定要删除这条账单吗？（关联的加密图片/视频也会一并彻底删除）')) return;
            try {
                await api('DELETE', '/api/aaa/records/' + id);
                await renderAaaPage();
            } catch (e) {
                alert('删除失败：' + e.message);
            }
        };
    });

    $$('[data-aaa-preview-rec]').forEach(btn => {
        btn.onclick = () => {
            const recId = Number(btn.dataset.aaaPreviewRec);
            const idx = Number(btn.dataset.aaaPreviewIdx || 0);
            const rec = ((__aaaState.data && __aaaState.data.records) || []).find(x => x.id === recId);
            if (rec && rec.media && rec.media.length) {
                openAaaMediaLightbox(rec.media, idx);
            }
        };
    });

    const prevBtn = $('#aaaPagePrev');
    if (prevBtn) prevBtn.onclick = () => { __aaaState.page = Math.max(1, __aaaState.page - 1); aaaRenderView(); };
    const nextBtn = $('#aaaPageNext');
    if (nextBtn) nextBtn.onclick = () => { __aaaState.page += 1; aaaRenderView(); };

    // 渲染年度支出柱状图
    const chartEl = $('#aaaYearChart');
    if (chartEl && typeof echarts !== 'undefined' && byYear.length) {
        const sorted = [...byYear].sort((a, b) => a.key.localeCompare(b.key));
        const chart = echarts.init(chartEl);
        __aaaState.chart = chart;
        chart.setOption({
            tooltip: {
                trigger: 'axis',
                formatter: params => {
                    const p = params[0];
                    if (!p) return '';
                    const item = sorted[p.dataIndex];
                    return `${item.key} 年<br/>支出：${aaaFmtMoney(item.expense)}<br/>笔数：${item.count} 笔`;
                },
            },
            grid: { left: 52, right: 16, top: 20, bottom: 26 },
            xAxis: { type: 'category', data: sorted.map(x => x.key), axisLabel: { fontSize: 11 } },
            yAxis: {
                type: 'value',
                axisLabel: {
                    fontSize: 11,
                    formatter: v => __aaaState.masked ? '**' : ('¥' + v),
                },
            },
            series: [{
                type: 'bar',
                barMaxWidth: 32,
                data: sorted.map(x => ({
                    value: x.expense,
                    itemStyle: {
                        color: __aaaState.year === x.key ? '#059669' : '#f43f5e',
                        borderRadius: [6, 6, 0, 0],
                    },
                })),
            }],
        });
        chart.on('click', params => {
            const y = sorted[params.dataIndex] && sorted[params.dataIndex].key;
            if (!y) return;
            __aaaState.year = (__aaaState.year === y) ? '' : y;
            __aaaState.page = 1;
            renderAaaPage();
        });
        const resizeChart = () => {
            if (__aaaState.chart === chart && chartEl.clientWidth > 0) {
                try { chart.resize(); } catch (_) {}
            }
        };
        __aaaState.chartResizeHandler = resizeChart;
        window.addEventListener('resize', resizeChart);
        if (typeof ResizeObserver !== 'undefined') {
            const ro = new ResizeObserver(resizeChart);
            ro.observe(chartEl);
            __aaaState.chartResizeObserver = ro;
        }
        requestAnimationFrame(resizeChart);
        setTimeout(resizeChart, 80);
    }
}

// ========== 新增 / 编辑账单弹窗（含加密图片/视频上传） ==========

function aaaToDatetimeLocal(str, defaultDate = '') {
    if (!str) {
        const now = new Date();
        const p = n => String(n).padStart(2, '0');
        const datePart = /^\d{4}-\d{2}-\d{2}$/.test(defaultDate)
            ? defaultDate
            : `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
        return `${datePart}T${p(now.getHours())}:${p(now.getMinutes())}`;
    }
    const m = String(str).match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
    if (m) return `${m[1]}T${m[2]}`;
    return str;
}

function aaaFromDatetimeLocal(val) {
    return String(val || '').replace('T', ' ').slice(0, 16);
}

function openAaaEditorModal(rec, defaultDate = '') {
    const isEdit = Boolean(rec && rec.id);
    const filters = (__aaaState.data && __aaaState.data.filters) || { categories: [], sub_categories: [], tags: [] };
    const mediaList = rec && Array.isArray(rec.media) ? rec.media.map(m => ({ ...m })) : [];
    __aaaState.pendingUploads = [];

    const root = $('#modalRoot');
    root.innerHTML = `
    <div id="aaaModalBackdrop" class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4 overflow-y-auto">
        <div class="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[92vh] flex flex-col overflow-hidden">
            <div class="px-5 py-4 border-b border-gray-100 flex items-center justify-between shrink-0">
                <div>
                    <h3 class="font-bold text-gray-800 text-lg">${isEdit ? '✏️ 编辑账单 #' + rec.id : '➕ 新增账单'}</h3>
                    <div class="text-xs text-emerald-600 mt-0.5">🛡️ 所有文字与上传的图片/视频均以 AES-256 加密保存</div>
                </div>
                <button type="button" id="aaaModalClose" class="w-8 h-8 rounded-full hover:bg-gray-100 text-gray-500 text-lg flex items-center justify-center">×</button>
            </div>
            <div class="p-5 overflow-y-auto space-y-4 text-sm">
                <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">时间</label>
                        <input id="aaaEdTime" type="datetime-local" value="${escAaa(aaaToDatetimeLocal(rec && rec.time, defaultDate))}" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">收支类型</label>
                        <select id="aaaEdType" class="w-full px-3 py-2 border border-gray-200 rounded-xl bg-white">
                            <option value="支出" ${!rec || rec.type !== '收入' ? 'selected' : ''}>支出</option>
                            <option value="收入" ${rec && rec.type === '收入' ? 'selected' : ''}>收入</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">金额（元）</label>
                        <input id="aaaEdAmount" type="number" step="0.01" min="0" value="${rec ? Number(rec.amount || 0) : ''}" placeholder="0.00" class="w-full px-3 py-2 border border-gray-200 rounded-xl font-semibold">
                    </div>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">分类</label>
                        <input id="aaaEdCat" list="aaaCatList" value="${escAaa(rec ? rec.category : '娱乐')}" placeholder="如 娱乐" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                        <datalist id="aaaCatList">${(filters.categories || []).map(c => `<option value="${escAaa(c)}">`).join('')}</datalist>
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">二级分类</label>
                        <input id="aaaEdSubCat" list="aaaSubCatList" value="${escAaa(rec ? rec.sub_category : '')}" placeholder="如 聚会、足疗" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                        <datalist id="aaaSubCatList">${(filters.sub_categories || []).map(c => `<option value="${escAaa(c)}">`).join('')}</datalist>
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">优惠（元）</label>
                        <input id="aaaEdDiscount" type="number" step="0.01" min="0" value="${rec && rec.discount ? Number(rec.discount) : ''}" placeholder="0" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                    </div>
                </div>

                <div>
                    <label class="block text-xs text-gray-500 mb-1">备注</label>
                    <textarea id="aaaEdNote" rows="3" placeholder="记录细节备注..." class="w-full px-3 py-2 border border-gray-200 rounded-xl">${escAaa(rec ? rec.note : '')}</textarea>
                </div>

                <div>
                    <label class="block text-xs text-gray-500 mb-1">标签（逗号分隔，无需写 #）</label>
                    <input id="aaaEdTags" value="${escAaa(rec && rec.tags ? rec.tags.join(', ') : '')}" placeholder="如 1992, 汇丽花园" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                    ${(filters.tags || []).length ? `
                    <div class="flex flex-wrap gap-1.5 mt-2">
                        ${filters.tags.map(t => `<button type="button" data-aaa-pick-tag="${escAaa(t)}" class="px-2 py-0.5 text-xs rounded-full bg-gray-100 hover:bg-indigo-100 text-gray-600 hover:text-indigo-700 transition">+ #${escAaa(t)}</button>`).join('')}
                    </div>` : ''}
                </div>

                <details class="bg-gray-50 rounded-xl p-3 border border-gray-100">
                    <summary class="text-xs text-gray-500 cursor-pointer select-none">更多字段（账本 / 账户 / 报销 / 成员）</summary>
                    <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mt-3">
                        <div>
                            <label class="block text-[11px] text-gray-400 mb-1">账本</label>
                            <input id="aaaEdLedger" value="${escAaa(rec && rec.ledger ? rec.ledger : '啊啊啊')}" class="w-full px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg bg-white">
                        </div>
                        <div>
                            <label class="block text-[11px] text-gray-400 mb-1">转出账户</label>
                            <input id="aaaEdAccOut" value="${escAaa(rec ? rec.account_out : '')}" class="w-full px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg bg-white">
                        </div>
                        <div>
                            <label class="block text-[11px] text-gray-400 mb-1">转入账户</label>
                            <input id="aaaEdAccIn" value="${escAaa(rec ? rec.account_in : '')}" class="w-full px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg bg-white">
                        </div>
                        <div>
                            <label class="block text-[11px] text-gray-400 mb-1">报销 / 成员</label>
                            <div class="flex gap-1">
                                <input id="aaaEdReimburse" value="${escAaa(rec ? rec.reimburse : '')}" placeholder="报销" class="w-1/2 px-2 py-1.5 text-xs border border-gray-200 rounded-lg bg-white">
                                <input id="aaaEdMember" value="${escAaa(rec ? rec.member : '')}" placeholder="成员" class="w-1/2 px-2 py-1.5 text-xs border border-gray-200 rounded-lg bg-white">
                            </div>
                        </div>
                    </div>
                </details>

                <!-- 加密图片/视频附件区 -->
                <div class="border border-emerald-100 bg-emerald-50/30 rounded-xl p-3.5">
                    <div class="flex items-center justify-between gap-2 mb-2.5">
                        <div>
                            <div class="text-xs font-semibold text-gray-700">🔐 加密图片 / 视频附件</div>
                            <div class="text-[11px] text-gray-400">上传后自动加密为 .vault 文件，从磁盘目录直接打开无法查看</div>
                        </div>
                        <label class="px-3 py-1.5 text-xs rounded-xl bg-emerald-500 text-white hover:bg-emerald-600 cursor-pointer font-medium transition shrink-0">
                            <span>📤 上传图片 / 视频</span>
                            <input id="aaaMediaInput" type="file" accept="image/*,video/*" multiple class="hidden">
                        </label>
                    </div>
                    <div id="aaaUploadStatus" class="text-xs text-emerald-700 mb-2 hidden"></div>
                    <div id="aaaEdMediaGrid" class="grid grid-cols-3 sm:grid-cols-5 gap-2"></div>
                </div>
            </div>
            <div class="px-5 py-3.5 border-t border-gray-100 bg-gray-50 flex items-center justify-end gap-2 shrink-0">
                <button type="button" id="aaaModalCancel" class="px-4 py-2 text-sm rounded-xl border border-gray-200 bg-white text-gray-600 hover:bg-gray-100">取消</button>
                <button type="button" id="aaaModalSave" class="px-5 py-2 text-sm rounded-xl bg-emerald-500 text-white hover:bg-emerald-600 font-medium shadow-sm">保存（加密落盘）</button>
            </div>
        </div>
    </div>`;

    const renderMediaGrid = () => {
        const grid = $('#aaaEdMediaGrid');
        if (!grid) return;
        if (!mediaList.length) {
            grid.innerHTML = '<div class="col-span-full text-xs text-gray-400 text-center py-4">暂无图片或视频附件</div>';
            return;
        }
        grid.innerHTML = mediaList.map((m, idx) => `
        <div class="relative group rounded-xl overflow-hidden border border-gray-200 bg-white aspect-square">
            ${m.kind === 'video' ? `
            <div data-aaa-ed-preview="${idx}" class="w-full h-full bg-gray-900 text-white flex flex-col items-center justify-center p-2 cursor-pointer">
                <div class="text-2xl">🎬</div>
                <div class="text-[10px] text-gray-300 truncate w-full text-center mt-1">${escAaa(m.name || '视频')}</div>
                <div class="text-[9px] text-gray-400">${fmtSize(m.size || 0)}</div>
            </div>` : `
            <img src="${aaaMediaUrl(m.id)}" data-aaa-ed-preview="${idx}" class="w-full h-full object-cover cursor-pointer" loading="lazy">`}
            <button type="button" data-aaa-ed-del-media="${idx}" title="移除附件" class="absolute top-1 right-1 w-5 h-5 rounded-full bg-rose-500 text-white text-xs flex items-center justify-center shadow opacity-90 hover:opacity-100">×</button>
            <span class="absolute left-1 bottom-1 px-1 py-0.5 rounded bg-black/55 text-white text-[9px]">🔐</span>
        </div>`).join('');

        $$('[data-aaa-ed-preview]', grid).forEach(el => {
            el.onclick = () => openAaaMediaLightbox(mediaList, Number(el.dataset.aaaEdPreview || 0));
        });
        $$('[data-aaa-ed-del-media]', grid).forEach(btn => {
            btn.onclick = () => {
                const idx = Number(btn.dataset.aaaEdDelMedia);
                const removed = mediaList.splice(idx, 1)[0];
                // 如果是本次弹窗刚上传还未保存的，直接删除服务端临时密文
                if (removed && __aaaState.pendingUploads.includes(removed.id)) {
                    __aaaState.pendingUploads = __aaaState.pendingUploads.filter(x => x !== removed.id);
                    fetch('/api/aaa/media/' + encodeURIComponent(removed.id), { method: 'DELETE' }).catch(() => {});
                }
                renderMediaGrid();
            };
        });
    };
    renderMediaGrid();

    // 标签快捷填充
    $$('[data-aaa-pick-tag]', root).forEach(btn => {
        btn.onclick = () => {
            const t = btn.dataset.aaaPickTag;
            const input = $('#aaaEdTags');
            const cur = String(input.value || '').split(/[,，]/).map(s => s.trim().replace(/^#+/, '')).filter(Boolean);
            if (!cur.includes(t)) cur.push(t);
            input.value = cur.join(', ');
        };
    });

    // 上传加密图片/视频
    const mediaInput = $('#aaaMediaInput');
    if (mediaInput) {
        mediaInput.onchange = async () => {
            const files = [...(mediaInput.files || [])];
            if (!files.length) return;
            const statusEl = $('#aaaUploadStatus');
            statusEl.classList.remove('hidden');
            statusEl.textContent = `🔐 正在加密上传 ${files.length} 个文件...`;
            try {
                for (let i = 0; i < files.length; i++) {
                    statusEl.textContent = `🔐 正在加密上传 (${i + 1}/${files.length})：${files[i].name}`;
                    const fd = new FormData();
                    fd.append('file', files[i]);
                    const resp = await fetch('/api/aaa/media/upload', { method: 'POST', body: fd });
                    const data = await resp.json().catch(() => ({}));
                    if (!resp.ok) throw new Error(data.error || ('HTTP ' + resp.status));
                    (data.items || []).forEach(item => {
                        mediaList.push(item);
                        __aaaState.pendingUploads.push(item.id);
                    });
                    renderMediaGrid();
                }
                statusEl.textContent = `✅ 已加密上传 ${files.length} 个文件（点击保存生效）`;
            } catch (e) {
                statusEl.textContent = '❌ 上传失败：' + e.message;
            } finally {
                mediaInput.value = '';
            }
        };
    }

    const closeModal = async (cleanupPending = true) => {
        if (cleanupPending && __aaaState.pendingUploads.length) {
            const ids = [...__aaaState.pendingUploads];
            __aaaState.pendingUploads = [];
            ids.forEach(id => fetch('/api/aaa/media/' + encodeURIComponent(id), { method: 'DELETE' }).catch(() => {}));
        }
        root.innerHTML = '';
    };

    $('#aaaModalClose').onclick = () => closeModal(true);
    $('#aaaModalCancel').onclick = () => closeModal(true);

    $('#aaaModalSave').onclick = async () => {
        const saveBtn = $('#aaaModalSave');
        saveBtn.disabled = true;
        saveBtn.textContent = '加密保存中...';
        try {
            const rawTags = String($('#aaaEdTags').value || '')
                .split(/[,，、;；]/)
                .map(s => s.trim().replace(/^#+/, '').trim())
                .filter(Boolean);
            const payload = {
                time: aaaFromDatetimeLocal($('#aaaEdTime').value),
                type: $('#aaaEdType').value,
                amount: parseFloat($('#aaaEdAmount').value || '0') || 0,
                discount: parseFloat($('#aaaEdDiscount').value || '0') || 0,
                category: $('#aaaEdCat').value.trim(),
                sub_category: $('#aaaEdSubCat').value.trim(),
                note: $('#aaaEdNote').value.trim(),
                tags: rawTags,
                ledger: $('#aaaEdLedger').value.trim() || '啊啊啊',
                account_out: $('#aaaEdAccOut').value.trim(),
                account_in: $('#aaaEdAccIn').value.trim(),
                reimburse: $('#aaaEdReimburse').value.trim(),
                member: $('#aaaEdMember').value.trim(),
                media: mediaList,
            };
            if (isEdit) {
                await api('PUT', '/api/aaa/records/' + rec.id, payload);
            } else {
                await api('POST', '/api/aaa/records', payload);
            }
            __aaaState.pendingUploads = [];
            await closeModal(false);
            await renderAaaPage();
        } catch (e) {
            alert('保存失败：' + e.message);
            saveBtn.disabled = false;
            saveBtn.textContent = '保存（加密落盘）';
        }
    };
}

// ========== 木木账单导入弹窗 ==========

async function openAaaImportModal() {
    const root = $('#modalRoot');
    let fileResp = { dir: '', files: [] };
    try {
        fileResp = await api('GET', '/api/aaa/mumu-files');
    } catch (_) {}
    const files = fileResp.files || [];

    root.innerHTML = `
    <div class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4">
        <div class="bg-white rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden">
            <div class="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
                <h3 class="font-bold text-gray-800 text-lg">📥 导入木木记账文件</h3>
                <button type="button" id="aaaImpClose" class="w-8 h-8 rounded-full hover:bg-gray-100 text-gray-500 text-lg flex items-center justify-center">×</button>
            </div>
            <div class="p-5 space-y-5 text-sm">
                <!-- 方式一：backend 同级目录扫描 -->
                <div>
                    <div class="font-semibold text-gray-700 mb-1">方式一：从 backend 同级目录直接导入（mumu 开头文件）</div>
                    <div class="text-xs text-gray-400 mb-2.5">扫描目录：<code>${escAaa(fileResp.dir || '(未检测到)')}</code></div>
                    ${files.length ? `
                    <div class="space-y-2">
                        ${files.map(f => `
                        <div class="flex items-center justify-between gap-2 p-3 rounded-xl border border-indigo-100 bg-indigo-50/50">
                            <div class="min-w-0">
                                <div class="font-medium text-indigo-900 truncate">📄 ${escAaa(f.name)}</div>
                                <div class="text-xs text-gray-500 mt-0.5">${fmtSize(f.size)} · 修改于 ${escAaa(f.mod_time)}</div>
                            </div>
                            <button type="button" data-aaa-imp-local="${escAaa(f.name)}" class="px-3.5 py-1.5 text-xs rounded-xl bg-indigo-600 text-white hover:bg-indigo-700 font-medium shrink-0 transition">
                                加密导入
                            </button>
                        </div>`).join('')}
                    </div>` : '<div class="text-xs text-gray-400 bg-gray-50 rounded-xl p-3 text-center">同级目录未找到 mumu 开头的 .xlsx / .csv 文件</div>'}
                </div>

                <!-- 方式二：手动上传文件 -->
                <div class="border-t border-gray-100 pt-4">
                    <div class="font-semibold text-gray-700 mb-1">方式二：手动选择木木导出文件（.xlsx / .csv）</div>
                    <div class="text-xs text-gray-400 mb-2.5">导入时自动按加密指纹去重，重复导入不会产生重复账单</div>
                    <div class="flex items-center gap-2">
                        <input id="aaaImpFile" type="file" accept=".xlsx,.csv" class="flex-1 text-xs border border-gray-200 rounded-xl p-2 bg-gray-50">
                        <button type="button" id="aaaImpUploadBtn" class="px-4 py-2 text-xs rounded-xl bg-emerald-500 text-white hover:bg-emerald-600 font-medium shrink-0">上传导入</button>
                    </div>
                </div>

                <div id="aaaImpResult" class="hidden rounded-xl p-3 text-xs"></div>
            </div>
        </div>
    </div>`;

    const showResult = (ok, msg) => {
        const el = $('#aaaImpResult');
        el.classList.remove('hidden');
        el.className = `rounded-xl p-3 text-xs ${ok ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-rose-50 text-rose-700 border border-rose-200'}`;
        el.innerHTML = msg;
    };

    $('#aaaImpClose').onclick = () => { root.innerHTML = ''; };

    $$('[data-aaa-imp-local]', root).forEach(btn => {
        btn.onclick = async () => {
            const file = btn.dataset.aaaImpLocal;
            btn.disabled = true;
            btn.textContent = '导入中...';
            try {
                const res = await api('POST', '/api/aaa/import-mumu-local', { file });
                showResult(true, `✅ 导入成功：<b>${escAaa(res.file)}</b><br/>共解析 ${res.total} 条 · 新增加密入库 <b>${res.inserted}</b> 条 · 跳过重复 ${res.skipped} 条`);
                __aaaState.page = 1;
                await renderAaaPage();
            } catch (e) {
                showResult(false, '❌ 导入失败：' + escAaa(e.message));
            } finally {
                btn.disabled = false;
                btn.textContent = '加密导入';
            }
        };
    });

    $('#aaaImpUploadBtn').onclick = async () => {
        const input = $('#aaaImpFile');
        const f = input && input.files && input.files[0];
        if (!f) return alert('请先选择一个木木导出文件');
        const btn = $('#aaaImpUploadBtn');
        btn.disabled = true;
        btn.textContent = '导入中...';
        try {
            const fd = new FormData();
            fd.append('file', f);
            const resp = await fetch('/api/aaa/import-mumu-upload', { method: 'POST', body: fd });
            const res = await resp.json().catch(() => ({}));
            if (!resp.ok) throw new Error(res.error || ('HTTP ' + resp.status));
            showResult(true, `✅ 导入成功：<b>${escAaa(res.file)}</b><br/>共解析 ${res.total} 条 · 新增加密入库 <b>${res.inserted}</b> 条 · 跳过重复 ${res.skipped} 条`);
            __aaaState.page = 1;
            await renderAaaPage();
        } catch (e) {
            showResult(false, '❌ 导入失败：' + escAaa(e.message));
        } finally {
            btn.disabled = false;
            btn.textContent = '上传导入';
        }
    };
}

// ========== 加密图片 / 视频预览灯箱 ==========

function openAaaMediaLightbox(mediaList, startIdx = 0) {
    if (!mediaList || !mediaList.length) return;
    let idx = Math.max(0, Math.min(startIdx, mediaList.length - 1));
    const overlay = document.createElement('div');
    overlay.id = 'aaaLightboxOverlay';
    overlay.className = 'fixed inset-0 z-[60] bg-black/90 flex flex-col items-center justify-center p-4';

    const render = () => {
        const m = mediaList[idx];
        const url = aaaMediaUrl(m.id);
        overlay.innerHTML = `
        <div class="absolute top-4 left-4 right-4 flex items-center justify-between text-white text-xs">
            <div class="flex items-center gap-2">
                <span class="px-2 py-0.5 rounded bg-emerald-500/80">🔐 实时解密预览</span>
                <span class="text-gray-300">${escAaa(m.name || m.id)} (${fmtSize(m.size || 0)})</span>
                <span class="text-gray-400">${idx + 1} / ${mediaList.length}</span>
            </div>
            <button type="button" id="aaaLbClose" class="w-9 h-9 rounded-full bg-white/15 hover:bg-white/25 text-white text-xl flex items-center justify-center">×</button>
        </div>
        <div class="relative max-w-[92vw] max-h-[82vh] flex items-center justify-center">
            ${m.kind === 'video' ? `
            <video src="${url}" controls autoplay playsinline class="max-w-[90vw] max-h-[80vh] rounded-xl bg-black shadow-2xl"></video>` : `
            <img src="${url}" class="max-w-[90vw] max-h-[80vh] object-contain rounded-xl shadow-2xl">`}
        </div>
        ${mediaList.length > 1 ? `
        <button type="button" id="aaaLbPrev" class="fixed left-4 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-white/15 hover:bg-white/30 text-white text-2xl flex items-center justify-center">‹</button>
        <button type="button" id="aaaLbNext" class="fixed right-4 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-white/15 hover:bg-white/30 text-white text-2xl flex items-center justify-center">›</button>` : ''}`;

        overlay.querySelector('#aaaLbClose').onclick = close;
        const prev = overlay.querySelector('#aaaLbPrev');
        const next = overlay.querySelector('#aaaLbNext');
        if (prev) prev.onclick = e => { e.stopPropagation(); idx = (idx - 1 + mediaList.length) % mediaList.length; render(); };
        if (next) next.onclick = e => { e.stopPropagation(); idx = (idx + 1) % mediaList.length; render(); };
    };

    const onKey = e => {
        if (e.key === 'Escape') close();
        else if (e.key === 'ArrowLeft' && mediaList.length > 1) { idx = (idx - 1 + mediaList.length) % mediaList.length; render(); }
        else if (e.key === 'ArrowRight' && mediaList.length > 1) { idx = (idx + 1) % mediaList.length; render(); }
    };
    const close = () => {
        document.removeEventListener('keydown', onKey);
        overlay.remove();
    };
    overlay.onclick = e => { if (e.target === overlay) close(); };
    document.addEventListener('keydown', onKey);
    document.body.appendChild(overlay);
    render();
}
