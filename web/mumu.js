// ========== 📒 其他 -> 木木记账深度分析模块 ==========
// 只读同步本机木木记账电脑版「日常生活」账本到独立快照库 storage/mumu.db；
// 支持手动点击同步 / 上传 .mutongji.db 兜底导入、总览与跨年对比、一二级分类下钻、
// 标签消费榜、全年日历热力图、工作日/周末对比、大额 Top 榜、关键词明细检索、
// 物品资产日均成本与会员到期管理，以及尊重 hidden_modules 规则的「啊啊啊」快捷入口。

const __mumuState = {
    tab: 'overview',          // 'overview' | 'categories' | 'records' | 'assets' | 'accounts'
    scope: 'year',            // 'year' | 'month' | 'all'
    year: String(new Date().getFullYear()),
    month: `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`,
    selectedCat: '',          // 分类 Tab 当前展开的大类
    tagSearch: '',            // 标签 Tab 搜索词
    // 明细搜索筛选条件
    recFilter: {
        year: String(new Date().getFullYear()),
        month: '',
        date: '',
        income: '2',
        cat: '',
        sub_cat: '',
        tag: '',
        q: '',
        min_amount: '',
        max_amount: '',
        include_no_stats: false,
        sort: 'time_desc',
        page: 1,
    },
    // 资产筛选条件
    assetGroup: 'all',        // 'all' | 'digital' | 'item' | 'subscription'
    assetSort: 'cost_desc',   // 'cost_desc' | 'daily_asc' | 'daily_desc' | 'date_desc'
    assetSearch: '',
    masked: typeof finLoadPrivacyMasked === 'function' ? finLoadPrivacyMasked() : false,
    charts: [],
    lastData: null,
    lastAssets: null,
    resizeHandler: null,
};

function escMumu(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function mumuFmtYuan(v, showSign = false) {
    if (__mumuState.masked) return '****';
    const n = Number(v || 0);
    if (!isFinite(n) || Math.abs(n) < 0.005) return '¥0';
    const abs = Math.abs(n);
    const str = abs.toLocaleString('zh-CN', {
        minimumFractionDigits: abs % 1 === 0 ? 0 : 2,
        maximumFractionDigits: 2,
    });
    if (n < 0) return `-¥${str}`;
    return showSign ? `+¥${str}` : `¥${str}`;
}

function mumuFmtPct(v) {
    if (__mumuState.masked) return '**%';
    const n = Number(v || 0);
    return `${(isFinite(n) ? n : 0).toFixed(1)}%`;
}

function mumuFmtTime(ms) {
    if (!ms) return '尚未同步';
    const d = new Date(ms);
    if (isNaN(d.getTime())) return '';
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function mumuDisposeCharts() {
    __mumuState.charts.forEach(c => { try { c.dispose(); } catch (_) {} });
    __mumuState.charts = [];
}

function mumuToast(msg, type = 'success') {
    const el = document.createElement('div');
    const cls = type === 'error' ? 'bg-rose-600 text-white' : type === 'info' ? 'bg-gray-800 text-white' : 'bg-emerald-600 text-white';
    el.className = `fixed bottom-6 right-6 z-[70] px-4 py-2.5 rounded-xl shadow-lg text-sm font-medium transition-opacity duration-300 ${cls}`;
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; }, 2600);
    setTimeout(() => { el.remove(); }, 3000);
}

function mumuCanShowAaaShortcut() {
    if (typeof isRouteHidden === 'function') {
        return !isRouteHidden('other', 'aaa');
    }
    return false;
}

function mumuCanShowFinanceShortcut() {
    if (typeof isRouteHidden === 'function') {
        return !isRouteHidden('other', 'finance');
    }
    return true;
}

// 跳转到明细 Tab 并带入指定筛选条件
function mumuJumpToRecords(overrides = {}) {
    __mumuState.recFilter = {
        year: __mumuState.scope === 'year' ? __mumuState.year : (__mumuState.scope === 'all' ? 'all' : __mumuState.month.slice(0, 4)),
        month: __mumuState.scope === 'month' ? __mumuState.month : '',
        date: '',
        income: '2',
        cat: '',
        sub_cat: '',
        tag: '',
        q: '',
        min_amount: '',
        max_amount: '',
        include_no_stats: false,
        sort: 'time_desc',
        page: 1,
        ...overrides,
    };
    __mumuState.tab = 'records';
    renderMumuPage();
}

// ========== 主页面渲染 ==========
async function renderMumuPage() {
    mumuDisposeCharts();
    if (typeof finLoadPrivacyMasked === 'function') {
        __mumuState.masked = finLoadPrivacyMasked();
    }
    const view = $('#view');

    const params = new URLSearchParams({
        scope: __mumuState.scope,
        year: __mumuState.year,
        month: __mumuState.month,
    });
    const data = await api('GET', `/api/mumu/analytics?${params.toString()}`);
    __mumuState.lastData = data;
    __mumuState.year = data.selected_year || __mumuState.year;
    __mumuState.month = data.selected_month || __mumuState.month;

    const st = data.status || {};
    const years = data.available_years || [];
    const showAaa = mumuCanShowAaaShortcut();
    const showFin = mumuCanShowFinanceShortcut();

    // 同步按钮逻辑
    const syncBadge = st.has_new_local_changes
        ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-700 text-[11px] font-medium"><span class="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse"></span>木木本地有新账单</span>`
        : '';

    view.innerHTML = `
    <div class="space-y-5">
        <!-- 顶部标题与操作栏 -->
        <div class="flex flex-wrap items-start justify-between gap-4">
            <div>
                <div class="flex flex-wrap items-center gap-2.5">
                    <h1 class="text-2xl font-bold text-gray-800 flex items-center gap-2">📒 木木记账</h1>
                    <button id="mumuPrivacyBtn" type="button"
                        title="${__mumuState.masked ? '当前已隐藏金额，点击恢复显示' : '点击隐藏金额（与收支统计共用隐私状态）'}"
                        class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border text-xs font-medium transition shadow-sm ${__mumuState.masked ? 'bg-amber-50 border-amber-200 text-amber-700 hover:bg-amber-100' : 'bg-white border-gray-200 text-gray-500 hover:border-emerald-300 hover:text-emerald-600'}">
                        <span>${__mumuState.masked ? '🙈 已隐藏金额' : '👁️ 显示金额'}</span>
                    </button>
                    ${syncBadge}
                </div>
                <p class="text-xs text-gray-400 mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>账本：<b class="text-gray-600">${escMumu(st.book_name || '日常生活')}</b></span>
                    ${st.synced ? `
                    <span>已同步 <b class="text-gray-600 font-mono">${st.record_count || 0}</b> 笔账单 · <b class="text-gray-600 font-mono">${st.asset_count || 0}</b> 件资产</span>
                    ${st.first_date ? `<span>跨度 <b class="text-gray-600 font-mono">${escMumu(st.first_date)}</b> ~ <b class="text-gray-600 font-mono">${escMumu(st.last_date)}</b></span>` : ''}
                    <span>上次更新：<b class="text-gray-600">${escMumu(mumuFmtTime(st.last_sync_at))}</b></span>
                    ` : `<span>尚未同步本地数据（仅只读导入「日常生活」账本，不修改木木原库）</span>`}
                </p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                ${showFin ? `
                <a href="#/other/finance" class="px-3 py-2 rounded-xl bg-white border border-gray-200 hover:border-emerald-300 hover:text-emerald-700 text-gray-600 text-sm font-medium transition shadow-sm flex items-center gap-1.5">
                    <span>💰</span><span>收支统计</span>
                </a>` : ''}
                ${showAaa ? `
                <a href="#/other/aaa" title="进入独立加密账单模块（遵循 hidden_modules 隐藏规则）" class="px-3 py-2 rounded-xl bg-white border border-gray-200 hover:border-indigo-300 hover:text-indigo-700 text-gray-600 text-sm font-medium transition shadow-sm flex items-center gap-1.5">
                    <span>🔐</span><span>啊啊啊</span>
                </a>` : ''}
                <label class="px-3 py-2 rounded-xl bg-white border border-gray-200 hover:border-emerald-300 hover:text-emerald-700 text-gray-700 text-sm font-medium transition shadow-sm flex items-center gap-1.5 cursor-pointer" title="跨电脑使用：手动选择 .mutongji.db 导入">
                    <span>📁</span><span>上传 DB</span>
                    <input id="mumuUploadInput" type="file" accept=".db,.sqlite,.sqlite3" class="hidden">
                </label>
                <button id="mumuSyncBtn" type="button" class="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-semibold transition shadow-sm flex items-center gap-1.5 disabled:opacity-60">
                    <span id="mumuSyncIcon">🔄</span><span id="mumuSyncText">更新木木数据</span>
                </button>
            </div>
        </div>

        ${!st.synced ? renderMumuEmptyGuide(st) : `
        <!-- 导航 Tab + 作用域切换 -->
        <div class="bg-white rounded-2xl border border-gray-100 px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-sm">
            <div class="inline-flex flex-wrap bg-gray-100 p-1 rounded-xl gap-0.5">
                ${[
                    ['overview', '📊 总览与趋势'],
                    ['categories', '🍰 分类与标签'],
                    ['records', '🔍 消费明细'],
                    ['assets', '📦 物品资产'],
                    ['accounts', '💳 账户概览'],
                ].map(([k, label]) => `
                    <button data-mumu-tab="${k}" class="px-3.5 py-1.5 rounded-lg text-sm font-medium transition ${__mumuState.tab === k ? 'bg-white text-emerald-600 shadow-sm' : 'text-gray-500 hover:text-gray-800'}">${label}</button>
                `).join('')}
            </div>

            ${(__mumuState.tab === 'overview' || __mumuState.tab === 'categories') ? `
            <div class="flex flex-wrap items-center gap-2">
                <div class="inline-flex bg-gray-100 p-0.5 rounded-lg text-xs">
                    ${[['year', '按年'], ['month', '按月'], ['all', '全部多年']].map(([sc, lb]) => `
                        <button data-mumu-scope="${sc}" class="px-2.5 py-1 rounded-md font-medium transition ${__mumuState.scope === sc ? 'bg-white text-emerald-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}">${lb}</button>
                    `).join('')}
                </div>
                ${__mumuState.scope === 'year' ? `
                <select id="mumuYearSelect" class="px-3 py-1.5 rounded-xl border border-gray-200 bg-white text-sm font-medium text-gray-700 focus:outline-none focus:border-emerald-400">
                    ${years.map(y => `<option value="${escMumu(y)}" ${y === __mumuState.year ? 'selected' : ''}>${escMumu(y)} 年</option>`).join('')}
                </select>
                ` : __mumuState.scope === 'month' ? `
                <input id="mumuMonthInput" type="month" value="${escMumu(__mumuState.month)}" class="px-3 py-1 rounded-xl border border-gray-200 bg-white text-sm font-medium text-gray-700 focus:outline-none focus:border-emerald-400">
                ` : `
                <span class="text-xs text-gray-400 px-2">覆盖全部 ${years.length} 个年份</span>
                `}
            </div>
            ` : ''}
        </div>

        <div id="mumuTabContent"></div>
        `}
    </div>`;

    // 绑定通用顶部事件
    $('#mumuPrivacyBtn').onclick = () => {
        __mumuState.masked = !__mumuState.masked;
        if (typeof finSavePrivacyMasked === 'function') finSavePrivacyMasked(__mumuState.masked);
        renderMumuPage();
    };

    const doLocalSync = async () => {
        const btn = $('#mumuSyncBtn');
        const txt = $('#mumuSyncText');
        const btn2 = $('#mumuEmptySyncBtn');
        if (btn) btn.disabled = true;
        if (btn2) btn2.disabled = true;
        if (txt) txt.textContent = '同步中...';
        try {
            const res = await api('POST', '/api/mumu/sync');
            mumuToast(`✅ 同步成功：共 ${res.record_count} 笔账单（新增 ${res.added_count} 笔）、${res.asset_count} 件资产`);
            await renderMumuPage();
        } catch (err) {
            mumuToast('❌ 同步失败：' + (err.message || err), 'error');
            if (btn) btn.disabled = false;
            if (btn2) btn2.disabled = false;
            if (txt) txt.textContent = '更新木木数据';
        }
    };

    $('#mumuSyncBtn').onclick = doLocalSync;
    const emptyBtn = $('#mumuEmptySyncBtn');
    if (emptyBtn) emptyBtn.onclick = doLocalSync;

    const uploadInput = $('#mumuUploadInput');
    if (uploadInput) {
        uploadInput.onchange = async () => {
            const f = uploadInput.files && uploadInput.files[0];
            if (!f) return;
            const fd = new FormData();
            fd.append('file', f);
            mumuToast('正在导入数据库...', 'info');
            try {
                const resp = await fetch('/api/mumu/import', { method: 'POST', body: fd });
                const j = await resp.json();
                if (!resp.ok) throw new Error(j.error || '导入失败');
                mumuToast(`✅ 导入成功：共 ${j.record_count} 笔账单、${j.asset_count} 件资产`);
                await renderMumuPage();
            } catch (err) {
                mumuToast('❌ 导入失败：' + (err.message || err), 'error');
            } finally {
                uploadInput.value = '';
            }
        };
    }

    if (!st.synced) return;

    $$('[data-mumu-tab]').forEach(btn => {
        btn.onclick = () => {
            __mumuState.tab = btn.dataset.mumuTab;
            renderMumuPage();
        };
    });
    $$('[data-mumu-scope]').forEach(btn => {
        btn.onclick = () => {
            __mumuState.scope = btn.dataset.mumuScope;
            renderMumuPage();
        };
    });
    const yearSel = $('#mumuYearSelect');
    if (yearSel) {
        yearSel.onchange = () => {
            __mumuState.year = yearSel.value;
            renderMumuPage();
        };
    }
    const monthInp = $('#mumuMonthInput');
    if (monthInp) {
        monthInp.onchange = () => {
            if (monthInp.value) {
                __mumuState.month = monthInp.value;
                __mumuState.year = monthInp.value.slice(0, 4);
                renderMumuPage();
            }
        };
    }

    if (__mumuState.resizeHandler) {
        window.removeEventListener('resize', __mumuState.resizeHandler);
    }
    __mumuState.resizeHandler = () => {
        __mumuState.charts.forEach(c => { try { c.resize(); } catch (_) {} });
    };
    window.addEventListener('resize', __mumuState.resizeHandler);

    const contentEl = $('#mumuTabContent');
    if (__mumuState.tab === 'overview') {
        renderMumuOverviewTab(contentEl, data);
    } else if (__mumuState.tab === 'categories') {
        renderMumuCategoriesTab(contentEl, data);
    } else if (__mumuState.tab === 'records') {
        await renderMumuRecordsTab(contentEl, data);
    } else if (__mumuState.tab === 'assets') {
        await renderMumuAssetsTab(contentEl);
    } else if (__mumuState.tab === 'accounts') {
        renderMumuAccountsTab(contentEl, data);
    }
}

function renderMumuEmptyGuide(st) {
    return `
    <div class="bg-white rounded-2xl border border-gray-100 p-10 text-center max-w-2xl mx-auto shadow-sm">
        <div class="text-5xl mb-3">📒</div>
        <h2 class="text-xl font-bold text-gray-800">开始同步你的木木记账数据</h2>
        <p class="text-sm text-gray-500 mt-2 leading-relaxed">
            系统会以<b>只读快照</b>方式导入木木电脑版中的「日常生活」账本（自动排除隐私账本与不计入统计项，自动扣减退款），生成多年消费趋势、分类下钻、标签统计、消费热力图与物品日均成本分析。
        </p>
        <div class="mt-4 text-xs text-gray-400 bg-gray-50 rounded-xl px-4 py-2.5 font-mono break-all">
            本机探测路径：${escMumu(st.source_path || '未检测到默认路径')}
            ${st.source_exists ? '<span class="ml-2 text-emerald-600 font-sans font-semibold">✓ 已找到</span>' : '<span class="ml-2 text-amber-600 font-sans font-semibold">未找到，可使用上方「上传 DB」</span>'}
        </div>
        ${st.source_exists ? `
        <button id="mumuEmptySyncBtn" type="button" class="mt-6 px-6 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white font-semibold shadow-sm transition">
            🚀 一键从本机木木记账同步数据
        </button>` : ''}
    </div>`;
}

// ========== Tab 1: 📊 总览与趋势（KPI + 趋势 + 跨年对比 + 日历热力图 + 周内习惯 + 大额 Top） ==========
function renderMumuOverviewTab(container, data) {
    const k = data.kpis || {};
    const scopeLabel = data.scope === 'month' ? data.selected_month : (data.scope === 'all' ? '全部年份' : `${data.selected_year} 年`);
    const topExp = data.top_expenses || [];
    const yearlyCmp = data.yearly_compare || [];
    const maxExp = k.max_expense;

    container.innerHTML = `
    <div class="space-y-5">
        <!-- 5 张核心 KPI 卡 -->
        <div class="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400 flex items-center justify-between">
                    <span>净支出（${escMumu(scopeLabel)}）</span><span>💸</span>
                </div>
                <div class="text-2xl font-bold font-mono text-rose-600 mt-1.5">${mumuFmtYuan(k.net_expense)}</div>
                <div class="text-[11px] text-gray-400 mt-1.5">
                    共 <b class="text-gray-600">${k.expense_count || 0}</b> 笔${k.refund_total > 0 ? ` · 已扣退款 ${mumuFmtYuan(k.refund_total)}` : ''}
                </div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400 flex items-center justify-between">
                    <span>净收入 / 结余</span><span>💰</span>
                </div>
                <div class="text-2xl font-bold font-mono text-emerald-600 mt-1.5">${mumuFmtYuan(k.net_income)}</div>
                <div class="text-[11px] text-gray-400 mt-1.5">
                    结余 <b class="font-mono ${(k.net_balance || 0) >= 0 ? 'text-emerald-600' : 'text-rose-600'}">${mumuFmtYuan(k.net_balance, true)}</b> · ${k.income_count || 0} 笔
                </div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400 flex items-center justify-between">
                    <span>日均消费</span><span>📆</span>
                </div>
                <div class="text-2xl font-bold font-mono text-gray-800 mt-1.5">${mumuFmtYuan(k.daily_avg)}</div>
                <div class="text-[11px] text-gray-400 mt-1.5">
                    有消费日均 ${mumuFmtYuan(k.active_daily_avg)} · 零消费 <b class="text-emerald-600">${k.zero_spend_days || 0}</b> 天
                </div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm cursor-pointer hover:border-rose-200 transition" id="mumuMaxExpCard">
                <div class="text-xs text-gray-400 flex items-center justify-between">
                    <span>最大单笔支出</span><span>🔥</span>
                </div>
                <div class="text-2xl font-bold font-mono text-amber-600 mt-1.5">${maxExp ? mumuFmtYuan(maxExp.net_amount) : '¥0'}</div>
                <div class="text-[11px] text-gray-400 mt-1.5 truncate" title="${maxExp ? escMumu((maxExp.cat_name || '') + ' ' + (maxExp.remark || '')) : ''}">
                    ${maxExp ? `${escMumu(maxExp.date_str)} · ${escMumu(maxExp.sub_cat_name || maxExp.cat_name)}${maxExp.remark ? ' · ' + escMumu(maxExp.remark) : ''}` : '暂无支出'}
                </div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400 flex items-center justify-between">
                    <span>工作日 vs 周末日均</span><span>⚖️</span>
                </div>
                <div class="flex items-baseline gap-2 mt-1.5">
                    <span class="text-lg font-bold font-mono text-sky-600">${mumuFmtYuan(data.workday_avg)}</span>
                    <span class="text-xs text-gray-300">/</span>
                    <span class="text-lg font-bold font-mono text-violet-600">${mumuFmtYuan(data.weekend_avg)}</span>
                </div>
                <div class="text-[11px] text-gray-400 mt-1.5">
                    活跃记账 <b class="text-gray-600">${k.active_days || 0}</b> / ${k.total_days || 0} 天
                </div>
            </div>
        </div>

        <!-- 主趋势图 + 支出大类 Top 速览 -->
        <div class="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <div class="xl:col-span-2 bg-white rounded-2xl border border-gray-100 p-5 shadow-sm">
                <div class="flex items-center justify-between mb-3">
                    <div>
                        <h3 class="font-bold text-gray-800">📈 ${escMumu(scopeLabel)}收支趋势</h3>
                        <p class="text-xs text-gray-400 mt-0.5">点击柱子可直接下钻查看该时段明细</p>
                    </div>
                </div>
                <div id="mumuTrendChart" class="w-full h-72"></div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-5 shadow-sm">
                <div class="flex items-center justify-between mb-3">
                    <h3 class="font-bold text-gray-800">🍰 支出构成 Top</h3>
                    <button id="mumuGoCatTab" type="button" class="text-xs text-emerald-600 hover:underline">展开二级下钻 →</button>
                </div>
                <div id="mumuMiniPieChart" class="w-full h-72"></div>
            </div>
        </div>

        <!-- 全年消费日历热力图 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-5 shadow-sm">
            <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
                <div>
                    <h3 class="font-bold text-gray-800">🗓️ ${escMumu(data.calendar_year)} 年消费日历热力图</h3>
                    <p class="text-xs text-gray-400 mt-0.5">颜色越深代表当天净支出越高 · 点击任意日期查看当天全部账单</p>
                </div>
                <span class="text-xs text-gray-400">有消费天数：<b class="text-gray-700">${(data.calendar_daily || []).length}</b> 天</span>
            </div>
            <div id="mumuCalendarChart" class="w-full h-52"></div>
        </div>

        <!-- 跨年多曲线对比 + 周内消费习惯 -->
        <div class="grid grid-cols-1 xl:grid-cols-3 gap-4">
            <div class="xl:col-span-2 bg-white rounded-2xl border border-gray-100 p-5 shadow-sm">
                <div class="flex items-center justify-between mb-3">
                    <div>
                        <h3 class="font-bold text-gray-800">📅 多年月度支出同比对比</h3>
                        <p class="text-xs text-gray-400 mt-0.5">叠加最近 4 年每月净支出曲线，直观看多年消费水平变化</p>
                    </div>
                </div>
                <div id="mumuYearlyCompareChart" class="w-full h-72"></div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-5 shadow-sm">
                <div class="mb-3">
                    <h3 class="font-bold text-gray-800">📊 周一至周日消费习惯</h3>
                    <p class="text-xs text-gray-400 mt-0.5">各星期有消费日的平均支出额</p>
                </div>
                <div id="mumuWeekdayChart" class="w-full h-72"></div>
            </div>
        </div>

        <!-- 大额消费 Top 20 + 历年汇总表 -->
        <div class="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <div class="bg-white rounded-2xl border border-gray-100 p-5 shadow-sm">
                <div class="flex items-center justify-between mb-3">
                    <h3 class="font-bold text-gray-800">🔥 大额支出 Top ${Math.min(topExp.length, 15)}（${escMumu(scopeLabel)}）</h3>
                    <button id="mumuGoBigExp" type="button" class="text-xs text-emerald-600 hover:underline">按金额查看全部 →</button>
                </div>
                ${topExp.length === 0 ? '<div class="text-center text-gray-400 py-10 text-sm">暂无支出记录</div>' : `
                <div class="divide-y divide-gray-50 max-h-[420px] overflow-y-auto pr-1">
                    ${topExp.slice(0, 15).map((r, idx) => `
                    <div class="py-2.5 flex items-center justify-between gap-3 hover:bg-gray-50/70 px-2 rounded-lg transition">
                        <div class="flex items-center gap-2.5 min-w-0">
                            <span class="w-5 h-5 rounded-full text-[11px] font-bold flex items-center justify-center shrink-0 ${idx < 3 ? 'bg-rose-100 text-rose-600' : 'bg-gray-100 text-gray-500'}">${idx + 1}</span>
                            <div class="min-w-0">
                                <div class="text-sm font-medium text-gray-800 truncate">
                                    ${escMumu(r.cat_name)}${r.sub_cat_name ? ` <span class="text-gray-400 font-normal">/ ${escMumu(r.sub_cat_name)}</span>` : ''}
                                    ${r.remark ? `<span class="text-xs text-gray-500 font-normal ml-1.5">${escMumu(r.remark)}</span>` : ''}
                                </div>
                                <div class="text-[11px] text-gray-400 flex flex-wrap items-center gap-1.5 mt-0.5">
                                    <span class="font-mono">${escMumu(r.date_str)}</span>
                                    ${(r.tags || []).map(t => `<span class="px-1.5 py-0.2 rounded bg-emerald-50 text-emerald-600">#${escMumu(t)}</span>`).join('')}
                                </div>
                            </div>
                        </div>
                        <div class="text-right shrink-0">
                            <div class="font-mono font-bold text-rose-600 text-sm">${mumuFmtYuan(r.net_amount)}</div>
                            ${r.refund_amount > 0 ? `<div class="text-[10px] text-gray-400 font-mono">原 ${mumuFmtYuan(r.amount)}</div>` : ''}
                        </div>
                    </div>`).join('')}
                </div>`}
            </div>

            <div class="bg-white rounded-2xl border border-gray-100 p-5 shadow-sm">
                <div class="flex items-center justify-between mb-3">
                    <h3 class="font-bold text-gray-800">🗂️ 历年消费汇总（共 ${yearlyCmp.length} 年）</h3>
                    <span class="text-xs text-gray-400">点击年份切换该年总览</span>
                </div>
                <div class="overflow-x-auto max-h-[420px] overflow-y-auto">
                    <table class="w-full text-sm">
                        <thead class="text-xs text-gray-400 border-b border-gray-100 sticky top-0 bg-white">
                            <tr>
                                <th class="py-2 text-left font-medium">年份</th>
                                <th class="py-2 text-right font-medium">笔数</th>
                                <th class="py-2 text-right font-medium">净支出</th>
                                <th class="py-2 text-right font-medium">月均支出</th>
                                <th class="py-2 text-right font-medium">净收入</th>
                            </tr>
                        </thead>
                        <tbody class="divide-y divide-gray-50">
                            ${yearlyCmp.map(y => `
                            <tr data-mumu-pick-year="${escMumu(y.year)}" class="hover:bg-emerald-50/50 cursor-pointer transition ${y.year === __mumuState.year && __mumuState.scope === 'year' ? 'bg-emerald-50/60 font-semibold' : ''}">
                                <td class="py-2.5 font-mono text-gray-800">${escMumu(y.year)} 年</td>
                                <td class="py-2.5 text-right font-mono text-gray-500">${y.expense_count}</td>
                                <td class="py-2.5 text-right font-mono text-rose-600">${mumuFmtYuan(y.total_expense)}</td>
                                <td class="py-2.5 text-right font-mono text-gray-600">${mumuFmtYuan(y.monthly_avg)}</td>
                                <td class="py-2.5 text-right font-mono text-emerald-600">${mumuFmtYuan(y.total_income)}</td>
                            </tr>`).join('')}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    </div>`;

    $('#mumuGoCatTab').onclick = () => { __mumuState.tab = 'categories'; renderMumuPage(); };
    $('#mumuGoBigExp').onclick = () => mumuJumpToRecords({ sort: 'amount_desc' });
    if (maxExp) {
        $('#mumuMaxExpCard').onclick = () => mumuJumpToRecords({ date: maxExp.date_str, income: '2' });
    }
    $$('[data-mumu-pick-year]').forEach(tr => {
        tr.onclick = () => {
            __mumuState.scope = 'year';
            __mumuState.year = tr.dataset.mumuPickYear;
            renderMumuPage();
        };
    });

    // 渲染 ECharts 图表
    initMumuOverviewCharts(data);
}

function initMumuOverviewCharts(data) {
    if (typeof echarts === 'undefined') return;
    const masked = __mumuState.masked;

    // 1. 主趋势图
    const trendEl = $('#mumuTrendChart');
    if (trendEl) {
        const c = echarts.init(trendEl);
        __mumuState.charts.push(c);
        const trend = data.trend || [];
        c.setOption({
            tooltip: {
                trigger: 'axis',
                formatter: params => {
                    if (masked) return `${params[0]?.axisValue || ''}<br/>金额已隐藏`;
                    return params.map(p => `${p.marker}${p.seriesName}：<b>¥${Number(p.value || 0).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}</b>`).join('<br/>');
                },
            },
            legend: { top: 0, right: 0, data: ['净支出', '净收入'] },
            grid: { left: 56, right: 20, top: 34, bottom: 28 },
            xAxis: { type: 'category', data: trend.map(t => t.label), axisLine: { lineStyle: { color: '#e5e7eb' } }, axisLabel: { color: '#6b7280', fontSize: 11 } },
            yAxis: { type: 'value', splitLine: { lineStyle: { color: '#f3f4f6' } }, axisLabel: { color: '#9ca3af', formatter: v => masked ? '***' : (v >= 10000 ? (v / 10000).toFixed(1) + 'w' : v) } },
            series: [
                { name: '净支出', type: 'bar', data: trend.map(t => t.expense), barMaxWidth: 26, itemStyle: { color: '#f43f5e', borderRadius: [6, 6, 0, 0] } },
                { name: '净收入', type: 'line', smooth: true, data: trend.map(t => t.income), itemStyle: { color: '#10b981' }, lineStyle: { width: 2.5 } },
            ],
        });
        c.on('click', p => {
            const pt = trend[p.dataIndex];
            if (!pt || !pt.key) return;
            if (data.scope === 'year') mumuJumpToRecords({ year: data.selected_year, month: pt.key, income: '2' });
            else if (data.scope === 'month') mumuJumpToRecords({ date: pt.key, income: '2' });
            else mumuJumpToRecords({ year: pt.key, month: '', income: '2' });
        });
    }

    // 2. 迷你支出分类环形图
    const pieEl = $('#mumuMiniPieChart');
    if (pieEl) {
        const c = echarts.init(pieEl);
        __mumuState.charts.push(c);
        const cats = data.categories || [];
        const top = cats.slice(0, 8);
        const restAmt = cats.slice(8).reduce((s, x) => s + (x.amount || 0), 0);
        const pieData = top.map(x => ({ name: x.name, value: x.amount }));
        if (restAmt > 0.01) pieData.push({ name: '其他分类', value: Math.round(restAmt * 100) / 100 });
        c.setOption({
            tooltip: {
                trigger: 'item',
                formatter: p => masked ? `${p.name}：**** (${p.percent}%)` : `${p.name}：<b>¥${Number(p.value).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}</b> (${p.percent}%)`,
            },
            legend: { bottom: 0, type: 'scroll', textStyle: { fontSize: 11, color: '#6b7280' } },
            series: [{
                type: 'pie', radius: ['44%', '70%'], center: ['50%', '43%'],
                itemStyle: { borderRadius: 6, borderColor: '#fff', borderWidth: 2 },
                label: { show: false },
                data: pieData,
            }],
        });
        c.on('click', p => {
            if (p.name && p.name !== '其他分类') {
                __mumuState.selectedCat = p.name;
                __mumuState.tab = 'categories';
                renderMumuPage();
            }
        });
    }

    // 3. 全年日历热力图
    const calEl = $('#mumuCalendarChart');
    if (calEl) {
        const c = echarts.init(calEl);
        __mumuState.charts.push(c);
        const daily = data.calendar_daily || [];
        const vals = daily.map(d => d.amount).filter(v => v > 0).sort((a, b) => a - b);
        const p90 = vals.length ? vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.92))] : 500;
        const maxVisual = Math.max(100, Math.round(p90));
        c.setOption({
            tooltip: {
                formatter: p => {
                    const [dt, amt, cnt] = p.value || [];
                    if (!dt) return '';
                    return `${dt}<br/>净支出：<b>${masked ? '****' : '¥' + Number(amt || 0).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}</b>（${cnt || 0} 笔）`;
                },
            },
            visualMap: {
                min: 0, max: maxVisual, show: true, orient: 'horizontal', left: 'center', bottom: 0,
                inRange: { color: ['#ecfdf5', '#a7f3d0', '#34d399', '#f59e0b', '#f43f5e'] },
                textStyle: { fontSize: 11, color: '#9ca3af' },
                formatter: v => masked ? '***' : `¥${Math.round(v)}`,
            },
            calendar: {
                top: 24, left: 36, right: 16, bottom: 38,
                range: data.calendar_year || __mumuState.year,
                cellSize: ['auto', 15],
                itemStyle: { borderWidth: 2, borderColor: '#fff', borderRadius: 3 },
                splitLine: { lineStyle: { color: '#e5e7eb', width: 1 } },
                yearLabel: { show: false },
                dayLabel: { nameMap: 'cn', color: '#9ca3af', fontSize: 10 },
                monthLabel: { nameMap: 'cn', color: '#6b7280', fontSize: 11 },
            },
            series: [{
                type: 'heatmap',
                coordinateSystem: 'calendar',
                data: daily.map(d => [d.date, d.amount, d.count]),
            }],
        });
        c.on('click', p => {
            const dt = p.value && p.value[0];
            if (dt) mumuJumpToRecords({ date: dt, income: '2' });
        });
    }

    // 4. 多年月度曲线同比对比（取最近 4 年）
    const cmpEl = $('#mumuYearlyCompareChart');
    if (cmpEl) {
        const c = echarts.init(cmpEl);
        __mumuState.charts.push(c);
        const recentYears = (data.yearly_compare || []).slice(0, 4);
        const palette = ['#f43f5e', '#3b82f6', '#10b981', '#f59e0b'];
        c.setOption({
            tooltip: {
                trigger: 'axis',
                formatter: params => {
                    if (masked) return `${params[0]?.axisValue || ''}<br/>金额已隐藏`;
                    return `${params[0]?.axisValue || ''}<br/>` + params.map(p => `${p.marker}${p.seriesName}：<b>¥${Number(p.value || 0).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}</b>`).join('<br/>');
                },
            },
            legend: { top: 0, right: 0 },
            grid: { left: 56, right: 20, top: 34, bottom: 26 },
            xAxis: { type: 'category', data: Array.from({ length: 12 }, (_, i) => `${i + 1}月`), axisLine: { lineStyle: { color: '#e5e7eb' } }, axisLabel: { color: '#6b7280', fontSize: 11 } },
            yAxis: { type: 'value', splitLine: { lineStyle: { color: '#f3f4f6' } }, axisLabel: { color: '#9ca3af', formatter: v => masked ? '***' : (v >= 10000 ? (v / 10000).toFixed(1) + 'w' : v) } },
            series: recentYears.map((y, idx) => ({
                name: `${y.year}年`,
                type: 'line',
                smooth: true,
                data: y.months,
                itemStyle: { color: palette[idx % palette.length] },
                lineStyle: { width: idx === 0 ? 3 : 2, type: idx === 0 ? 'solid' : 'dashed' },
            })),
        });
    }

    // 5. 周内消费习惯柱图
    const wdEl = $('#mumuWeekdayChart');
    if (wdEl) {
        const c = echarts.init(wdEl);
        __mumuState.charts.push(c);
        const wds = data.weekday_stats || [];
        c.setOption({
            tooltip: {
                trigger: 'axis',
                formatter: params => {
                    const idx = params[0]?.dataIndex;
                    const item = wds[idx];
                    if (!item) return '';
                    return masked
                        ? `${item.label}<br/>日均：**** · 共 ${item.count} 笔`
                        : `${item.label}<br/>日均：<b>¥${item.avg}</b><br/>累计：¥${item.total.toLocaleString('zh-CN')}（${item.count} 笔 / ${item.day_count} 天）`;
                },
            },
            grid: { left: 48, right: 16, top: 20, bottom: 26 },
            xAxis: { type: 'category', data: wds.map(w => w.label), axisLine: { lineStyle: { color: '#e5e7eb' } }, axisLabel: { color: '#6b7280', fontSize: 11 } },
            yAxis: { type: 'value', splitLine: { lineStyle: { color: '#f3f4f6' } }, axisLabel: { color: '#9ca3af', formatter: v => masked ? '***' : v } },
            series: [{
                type: 'bar', barMaxWidth: 26,
                data: wds.map(w => ({
                    value: w.avg,
                    itemStyle: { color: w.weekday >= 6 ? '#8b5cf6' : '#0ea5e9', borderRadius: [6, 6, 0, 0] },
                })),
            }],
        });
    }
}

// ========== Tab 2: 🍰 一二级分类下钻 + 🏷️ 标签专题统计 ==========
function renderMumuCategoriesTab(container, data) {
    const cats = data.categories || [];
    const incCats = data.income_categories || [];
    const allTags = data.tags || [];
    if (!__mumuState.selectedCat && cats.length > 0) {
        __mumuState.selectedCat = cats[0].name;
    }
    const curCat = cats.find(c => c.name === __mumuState.selectedCat) || cats[0] || null;
    const tagQ = (__mumuState.tagSearch || '').trim().toLowerCase();
    const filteredTags = tagQ ? allTags.filter(t => t.tag.toLowerCase().includes(tagQ)) : allTags;

    container.innerHTML = `
    <div class="space-y-5">
        <div class="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <!-- 左：一级分类列表 -->
            <div class="xl:col-span-5 bg-white rounded-2xl border border-gray-100 p-5 shadow-sm">
                <div class="flex items-center justify-between mb-3">
                    <h3 class="font-bold text-gray-800">🍰 支出大类排行（${cats.length} 类）</h3>
                    <span class="text-xs text-gray-400">点击大类展开二级分类</span>
                </div>
                ${cats.length === 0 ? '<div class="text-center text-gray-400 py-12 text-sm">当前时间范围无支出</div>' : `
                <div class="space-y-2 max-h-[540px] overflow-y-auto pr-1">
                    ${cats.map(c => {
                        const active = curCat && curCat.name === c.name;
                        return `
                        <div data-mumu-cat="${escMumu(c.name)}" class="p-3 rounded-xl border cursor-pointer transition ${active ? 'bg-emerald-50/70 border-emerald-300 shadow-sm' : 'bg-white border-gray-100 hover:bg-gray-50'}">
                            <div class="flex items-center justify-between gap-2 text-sm">
                                <div class="font-semibold text-gray-800 flex items-center gap-2">
                                    <span>${escMumu(c.name)}</span>
                                    <span class="text-[11px] font-normal text-gray-400">${c.count} 笔</span>
                                </div>
                                <div class="font-mono font-bold text-rose-600">
                                    ${mumuFmtYuan(c.amount)} <span class="text-xs font-normal text-gray-400 ml-1">${mumuFmtPct(c.percent)}</span>
                                </div>
                            </div>
                            <div class="w-full h-1.5 bg-gray-100 rounded-full overflow-hidden mt-2">
                                <div class="h-full rounded-full ${active ? 'bg-emerald-500' : 'bg-rose-400'}" style="width:${Math.min(100, Math.max(2, c.percent))}%"></div>
                            </div>
                        </div>`;
                    }).join('')}
                </div>`}
            </div>

            <!-- 右：二级分类下钻详情 -->
            <div class="xl:col-span-7 bg-white rounded-2xl border border-gray-100 p-5 shadow-sm flex flex-col">
                ${curCat ? `
                <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-gray-100">
                    <div>
                        <h3 class="font-bold text-gray-800 text-lg">📂 ${escMumu(curCat.name)} · 二级子类拆解</h3>
                        <p class="text-xs text-gray-400 mt-0.5">共 ${curCat.count} 笔 · 合计 <b class="text-rose-600 font-mono">${mumuFmtYuan(curCat.amount)}</b>（占总支出 ${mumuFmtPct(curCat.percent)}）</p>
                    </div>
                    <button id="mumuViewCatRecs" type="button" class="px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-semibold transition">
                        查看该大类全部明细 →
                    </button>
                </div>
                <div id="mumuSubCatChart" class="w-full h-60 mt-3"></div>
                <div class="mt-3 space-y-2 max-h-64 overflow-y-auto pr-1">
                    ${(curCat.subcategories || []).map(sc => `
                    <div data-mumu-subcat="${escMumu(sc.name)}" class="flex items-center justify-between gap-3 px-3 py-2 rounded-xl hover:bg-emerald-50/60 border border-gray-50 cursor-pointer transition">
                        <div class="min-w-0 flex-1">
                            <div class="flex items-center justify-between text-sm">
                                <span class="font-medium text-gray-700">${escMumu(sc.name)} <span class="text-xs text-gray-400 font-normal ml-1">${sc.count} 笔</span></span>
                                <span class="font-mono font-semibold text-gray-800">${mumuFmtYuan(sc.amount)} <span class="text-xs text-gray-400 font-normal ml-1">${mumuFmtPct(sc.percent)}</span></span>
                            </div>
                            <div class="w-full h-1.5 bg-gray-100 rounded-full overflow-hidden mt-1.5">
                                <div class="h-full bg-emerald-400 rounded-full" style="width:${Math.min(100, Math.max(2, sc.percent))}%"></div>
                            </div>
                        </div>
                        <span class="text-xs text-gray-300">›</span>
                    </div>`).join('')}
                </div>
                ` : '<div class="text-center text-gray-400 py-16 text-sm">暂无分类数据</div>'}
            </div>
        </div>

        <!-- 标签专题统计 + 收入来源 -->
        <div class="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <div class="xl:col-span-8 bg-white rounded-2xl border border-gray-100 p-5 shadow-sm">
                <div class="flex flex-wrap items-center justify-between gap-3 mb-3">
                    <div>
                        <h3 class="font-bold text-gray-800">🏷️ 标签专题消费榜（${allTags.length} 个标签）</h3>
                        <p class="text-xs text-gray-400 mt-0.5">点击任意标签直接查看该专题下的全部流水明细</p>
                    </div>
                    <input id="mumuTagSearchInput" type="text" value="${escMumu(__mumuState.tagSearch)}" placeholder="筛选标签名..." class="px-3 py-1.5 rounded-xl border border-gray-200 text-xs w-44 focus:outline-none focus:border-emerald-400">
                </div>
                ${filteredTags.length === 0 ? '<div class="text-center text-gray-400 py-10 text-sm">没有匹配的标签</div>' : `
                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-[420px] overflow-y-auto pr-1">
                    ${filteredTags.slice(0, 60).map(t => `
                    <div data-mumu-tag="${escMumu(t.tag)}" class="p-3 rounded-xl border border-gray-100 hover:border-emerald-300 hover:bg-emerald-50/40 cursor-pointer transition">
                        <div class="flex items-center justify-between gap-2">
                            <span class="text-sm font-semibold text-gray-800 truncate">#${escMumu(t.tag)}</span>
                            <span class="font-mono text-sm font-bold text-rose-600 shrink-0">${mumuFmtYuan(t.amount)}</span>
                        </div>
                        <div class="text-[11px] text-gray-400 mt-1 flex items-center justify-between">
                            <span>${t.count} 笔 · 笔均 ${mumuFmtYuan(t.avg)}</span>
                            <span>${mumuFmtPct(t.percent)}</span>
                        </div>
                    </div>`).join('')}
                </div>`}
            </div>

            <div class="xl:col-span-4 bg-white rounded-2xl border border-gray-100 p-5 shadow-sm">
                <h3 class="font-bold text-gray-800 mb-3">💰 收入分类构成（${incCats.length} 类）</h3>
                ${incCats.length === 0 ? '<div class="text-center text-gray-400 py-10 text-sm">当前范围无收入记录</div>' : `
                <div class="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                    ${incCats.map(c => `
                    <div data-mumu-inc-cat="${escMumu(c.name)}" class="p-3 rounded-xl border border-gray-100 hover:border-emerald-200 hover:bg-emerald-50/40 cursor-pointer transition">
                        <div class="flex items-center justify-between text-sm">
                            <span class="font-medium text-gray-800">${escMumu(c.name)} <span class="text-xs text-gray-400 font-normal">${c.count} 笔</span></span>
                            <span class="font-mono font-bold text-emerald-600">${mumuFmtYuan(c.amount)}</span>
                        </div>
                        <div class="w-full h-1.5 bg-gray-100 rounded-full overflow-hidden mt-1.5">
                            <div class="h-full bg-emerald-500 rounded-full" style="width:${Math.min(100, Math.max(2, c.percent))}%"></div>
                        </div>
                    </div>`).join('')}
                </div>`}
            </div>
        </div>
    </div>`;

    $$('[data-mumu-cat]').forEach(el => {
        el.onclick = () => {
            __mumuState.selectedCat = el.dataset.mumuCat;
            renderMumuCategoriesTab(container, data);
        };
    });
    if (curCat) {
        $('#mumuViewCatRecs').onclick = () => mumuJumpToRecords({ cat: curCat.name, income: '2' });
        $$('[data-mumu-subcat]').forEach(el => {
            el.onclick = () => mumuJumpToRecords({ cat: curCat.name, sub_cat: el.dataset.mumuSubcat, income: '2' });
        });
        if (typeof echarts !== 'undefined' && $('#mumuSubCatChart')) {
            const c = echarts.init($('#mumuSubCatChart'));
            __mumuState.charts.push(c);
            const subs = (curCat.subcategories || []).slice(0, 10);
            c.setOption({
                tooltip: {
                    trigger: 'item',
                    formatter: p => __mumuState.masked ? `${p.name}：**** (${p.percent}%)` : `${p.name}：<b>¥${Number(p.value).toLocaleString('zh-CN', { maximumFractionDigits: 2 })}</b> (${p.percent}%)`,
                },
                legend: { right: 4, top: 'middle', orient: 'vertical', type: 'scroll', textStyle: { fontSize: 11, color: '#6b7280' } },
                series: [{
                    type: 'pie', radius: ['42%', '74%'], center: ['36%', '50%'],
                    itemStyle: { borderRadius: 6, borderColor: '#fff', borderWidth: 2 },
                    label: { show: false },
                    data: subs.map(s => ({ name: s.name, value: s.amount })),
                }],
            });
        }
    }

    const tagInp = $('#mumuTagSearchInput');
    if (tagInp) {
        tagInp.oninput = () => {
            __mumuState.tagSearch = tagInp.value;
            renderMumuCategoriesTab(container, data);
            const nextInp = $('#mumuTagSearchInput');
            if (nextInp) { nextInp.focus(); nextInp.setSelectionRange(nextInp.value.length, nextInp.value.length); }
        };
    }
    $$('[data-mumu-tag]').forEach(el => {
        el.onclick = () => mumuJumpToRecords({ tag: el.dataset.mumuTag, income: '2' });
    });
    $$('[data-mumu-inc-cat]').forEach(el => {
        el.onclick = () => mumuJumpToRecords({ cat: el.dataset.mumuIncCat, income: '1' });
    });
}

// ========== Tab 3: 🔍 全量明细与关键词消费搜索 ==========
async function renderMumuRecordsTab(container, data) {
    const f = __mumuState.recFilter;
    const years = data.available_years || [];
    const cats = (data.categories || []).map(c => c.name);

    const qs = new URLSearchParams();
    if (f.date) qs.set('date', f.date);
    else if (f.month) qs.set('month', f.month);
    else if (f.year) qs.set('year', f.year);
    if (f.income) qs.set('income', f.income);
    if (f.cat) qs.set('cat', f.cat);
    if (f.sub_cat) qs.set('sub_cat', f.sub_cat);
    if (f.tag) qs.set('tag', f.tag);
    if (f.q) qs.set('q', f.q);
    if (f.min_amount) qs.set('min_amount', f.min_amount);
    if (f.max_amount) qs.set('max_amount', f.max_amount);
    if (f.include_no_stats) qs.set('include_no_stats', '1');
    qs.set('sort', f.sort || 'time_desc');
    qs.set('page', String(f.page || 1));
    qs.set('page_size', '50');

    const res = await api('GET', `/api/mumu/records?${qs.toString()}`);
    const items = res.items || [];
    const incBadge = inc => ({
        1: '<span class="px-2 py-0.5 rounded-full text-[11px] bg-emerald-50 text-emerald-700 font-medium">收入</span>',
        2: '<span class="px-2 py-0.5 rounded-full text-[11px] bg-rose-50 text-rose-600 font-medium">支出</span>',
        3: '<span class="px-2 py-0.5 rounded-full text-[11px] bg-sky-50 text-sky-600 font-medium">转账</span>',
        4: '<span class="px-2 py-0.5 rounded-full text-[11px] bg-amber-50 text-amber-700 font-medium">借贷</span>',
    }[inc] || '');

    const activeChips = [];
    if (f.date) activeChips.push(['日期: ' + f.date, () => { f.date = ''; }]);
    if (f.cat) activeChips.push(['大类: ' + f.cat, () => { f.cat = ''; f.sub_cat = ''; }]);
    if (f.sub_cat) activeChips.push(['子类: ' + f.sub_cat, () => { f.sub_cat = ''; }]);
    if (f.tag) activeChips.push(['标签: #' + f.tag, () => { f.tag = ''; }]);

    container.innerHTML = `
    <div class="space-y-4">
        <!-- 筛选条 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm space-y-3">
            <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                <input id="mrQuery" type="text" value="${escMumu(f.q)}" placeholder="🔍 搜备注/分类/标签/商家..." class="col-span-2 px-3 py-2 rounded-xl border border-gray-200 text-sm focus:outline-none focus:border-emerald-400">
                <select id="mrYear" class="px-3 py-2 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:border-emerald-400">
                    <option value="all" ${f.year === 'all' ? 'selected' : ''}>全部年份</option>
                    ${years.map(y => `<option value="${escMumu(y)}" ${f.year === y ? 'selected' : ''}>${escMumu(y)} 年</option>`).join('')}
                </select>
                <input id="mrMonth" type="month" value="${escMumu(f.month)}" title="按月筛选（清空则按年）" class="px-3 py-2 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:border-emerald-400">
                <select id="mrIncome" class="px-3 py-2 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:border-emerald-400">
                    <option value="2" ${f.income === '2' ? 'selected' : ''}>仅支出</option>
                    <option value="1" ${f.income === '1' ? 'selected' : ''}>仅收入</option>
                    <option value="all" ${f.income === 'all' ? 'selected' : ''}>全部收支</option>
                    <option value="3" ${f.income === '3' ? 'selected' : ''}>转账</option>
                    <option value="4" ${f.income === '4' ? 'selected' : ''}>借贷/调整</option>
                </select>
                <select id="mrSort" class="px-3 py-2 rounded-xl border border-gray-200 text-sm bg-white focus:outline-none focus:border-emerald-400">
                    <option value="time_desc" ${f.sort === 'time_desc' ? 'selected' : ''}>时间：新 → 旧</option>
                    <option value="time_asc" ${f.sort === 'time_asc' ? 'selected' : ''}>时间：旧 → 新</option>
                    <option value="amount_desc" ${f.sort === 'amount_desc' ? 'selected' : ''}>金额：高 → 低</option>
                    <option value="amount_asc" ${f.sort === 'amount_asc' ? 'selected' : ''}>金额：低 → 高</option>
                </select>
            </div>
            <div class="flex flex-wrap items-center gap-2.5">
                <input id="mrMinAmt" type="number" step="0.01" value="${escMumu(f.min_amount)}" placeholder="最低金额" class="w-28 px-3 py-1.5 rounded-xl border border-gray-200 text-xs font-mono focus:outline-none focus:border-emerald-400">
                <span class="text-gray-300">-</span>
                <input id="mrMaxAmt" type="number" step="0.01" value="${escMumu(f.max_amount)}" placeholder="最高金额" class="w-28 px-3 py-1.5 rounded-xl border border-gray-200 text-xs font-mono focus:outline-none focus:border-emerald-400">
                <label class="inline-flex items-center gap-1.5 text-xs text-gray-500 cursor-pointer ml-1">
                    <input id="mrIncludeNoStats" type="checkbox" ${f.include_no_stats ? 'checked' : ''} class="rounded border-gray-300 text-emerald-600">
                    <span>含不计入统计</span>
                </label>
                <div class="ml-auto flex items-center gap-2">
                    <button id="mrResetBtn" type="button" class="px-3 py-1.5 rounded-xl border border-gray-200 text-xs text-gray-500 hover:bg-gray-50">重置</button>
                    <button id="mrSearchBtn" type="button" class="px-4 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-semibold">筛选查询</button>
                </div>
            </div>
            ${activeChips.length ? `
            <div class="flex flex-wrap items-center gap-2 pt-1">
                <span class="text-xs text-gray-400">当前钻取：</span>
                ${activeChips.map(([label], idx) => `
                    <button data-mr-clear-chip="${idx}" class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-medium hover:bg-emerald-100">
                        <span>${escMumu(label)}</span><span>✕</span>
                    </button>
                `).join('')}
            </div>` : ''}
        </div>

        <!-- 实时筛选结果汇总条 -->
        <div class="bg-gradient-to-r from-emerald-50 to-teal-50 rounded-2xl border border-emerald-100 px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-sm">
            <div class="flex flex-wrap items-center gap-x-5 gap-y-1">
                <span class="text-gray-600">命中 <b class="font-mono text-gray-900">${res.total_count || 0}</b> 笔</span>
                <span class="text-gray-600">净支出 <b class="font-mono text-rose-600">${mumuFmtYuan(res.total_expense)}</b></span>
                ${res.total_income > 0 ? `<span class="text-gray-600">收入 <b class="font-mono text-emerald-600">${mumuFmtYuan(res.total_income)}</b></span>` : ''}
                ${res.total_refund > 0 ? `<span class="text-gray-500 text-xs">已扣退款 ${mumuFmtYuan(res.total_refund)}</span>` : ''}
            </div>
            <span class="text-xs text-gray-400">第 ${res.page || 1} / ${Math.max(1, res.total_pages || 1)} 页</span>
        </div>

        <!-- 明细列表 -->
        <div class="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
            ${items.length === 0 ? '<div class="text-center text-gray-400 py-16 text-sm">没有符合条件的账单记录</div>' : `
            <div class="overflow-x-auto">
                <table class="w-full text-sm">
                    <thead class="bg-gray-50/80 text-xs text-gray-500 border-b border-gray-100">
                        <tr>
                            <th class="px-4 py-3 text-left font-medium">日期</th>
                            <th class="px-3 py-3 text-left font-medium">类型</th>
                            <th class="px-3 py-3 text-left font-medium">分类</th>
                            <th class="px-3 py-3 text-left font-medium">备注 & 标签</th>
                            <th class="px-3 py-3 text-left font-medium">账户</th>
                            <th class="px-4 py-3 text-right font-medium">净金额</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-gray-50">
                        ${items.map(r => `
                        <tr class="hover:bg-gray-50/70 transition">
                            <td class="px-4 py-2.5 font-mono text-xs text-gray-500 whitespace-nowrap">${escMumu(r.date_str)}</td>
                            <td class="px-3 py-2.5 whitespace-nowrap">${incBadge(r.income)}</td>
                            <td class="px-3 py-2.5 whitespace-nowrap">
                                <span class="font-medium text-gray-800">${escMumu(r.cat_name)}</span>
                                ${r.sub_cat_name ? `<span class="text-xs text-gray-400 ml-1">/ ${escMumu(r.sub_cat_name)}</span>` : ''}
                            </td>
                            <td class="px-3 py-2.5 max-w-md">
                                <div class="text-gray-700 truncate" title="${escMumu(r.remark)}">${escMumu(r.remark) || '<span class="text-gray-300">-</span>'}</div>
                                ${r.tags && r.tags.length ? `<div class="flex flex-wrap gap-1 mt-1">${r.tags.map(t => `<button data-mr-pick-tag="${escMumu(t)}" class="px-1.5 py-0.2 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-[11px]">#${escMumu(t)}</button>`).join('')}</div>` : ''}
                            </td>
                            <td class="px-3 py-2.5 text-xs text-gray-500 whitespace-nowrap">${escMumu(r.account_name || '-')}${r.to_account_name ? ` → ${escMumu(r.to_account_name)}` : ''}</td>
                            <td class="px-4 py-2.5 text-right font-mono font-semibold whitespace-nowrap ${r.income === 1 ? 'text-emerald-600' : r.income === 2 ? 'text-rose-600' : 'text-gray-600'}">
                                ${r.income === 1 ? '+' : r.income === 2 ? '-' : ''}${mumuFmtYuan(r.net_amount)}
                                ${r.refund_amount > 0 ? `<div class="text-[10px] font-normal text-gray-400">原 ${mumuFmtYuan(r.amount)} 退 ${mumuFmtYuan(r.refund_amount)}</div>` : ''}
                                ${r.no_statistics ? `<div class="text-[10px] font-normal text-amber-600">不计统计</div>` : ''}
                            </td>
                        </tr>`).join('')}
                    </tbody>
                </table>
            </div>`}
            ${(res.total_pages || 1) > 1 ? `
            <div class="px-4 py-3 border-t border-gray-100 flex items-center justify-between text-xs text-gray-500">
                <button id="mrPrevPage" ${res.page <= 1 ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg border border-gray-200 hover:bg-gray-50 disabled:opacity-40">← 上一页</button>
                <span>第 ${res.page} / ${res.total_pages} 页（共 ${res.total_count} 笔）</span>
                <button id="mrNextPage" ${res.page >= res.total_pages ? 'disabled' : ''} class="px-3 py-1.5 rounded-lg border border-gray-200 hover:bg-gray-50 disabled:opacity-40">下一页 →</button>
            </div>` : ''}
        </div>
    </div>`;

    const applyFilter = (resetPage = true) => {
        f.q = ($('#mrQuery')?.value || '').trim();
        f.year = $('#mrYear')?.value || 'all';
        f.month = $('#mrMonth')?.value || '';
        if (f.month) { f.year = f.month.slice(0, 4); f.date = ''; }
        f.income = $('#mrIncome')?.value || '2';
        f.sort = $('#mrSort')?.value || 'time_desc';
        f.min_amount = ($('#mrMinAmt')?.value || '').trim();
        f.max_amount = ($('#mrMaxAmt')?.value || '').trim();
        f.include_no_stats = !!$('#mrIncludeNoStats')?.checked;
        if (resetPage) f.page = 1;
        renderMumuRecordsTab(container, data);
    };

    $('#mrSearchBtn').onclick = () => applyFilter(true);
    $('#mrQuery').onkeydown = e => { if (e.key === 'Enter') applyFilter(true); };
    $('#mrYear').onchange = () => { f.month = ''; f.date = ''; applyFilter(true); };
    $('#mrMonth').onchange = () => applyFilter(true);
    $('#mrIncome').onchange = () => applyFilter(true);
    $('#mrSort').onchange = () => applyFilter(true);
    $('#mrIncludeNoStats').onchange = () => applyFilter(true);
    $('#mrResetBtn').onclick = () => {
        __mumuState.recFilter = {
            year: 'all', month: '', date: '', income: '2', cat: '', sub_cat: '', tag: '',
            q: '', min_amount: '', max_amount: '', include_no_stats: false, sort: 'time_desc', page: 1,
        };
        renderMumuRecordsTab(container, data);
    };
    $$('[data-mr-clear-chip]').forEach(btn => {
        btn.onclick = () => {
            const idx = Number(btn.dataset.mrClearChip);
            if (activeChips[idx]) activeChips[idx][1]();
            f.page = 1;
            renderMumuRecordsTab(container, data);
        };
    });
    $$('[data-mr-pick-tag]').forEach(btn => {
        btn.onclick = () => {
            f.tag = btn.dataset.mrPickTag;
            f.page = 1;
            renderMumuRecordsTab(container, data);
        };
    });
    const prevBtn = $('#mrPrevPage');
    const nextBtn = $('#mrNextPage');
    if (prevBtn) prevBtn.onclick = () => { f.page = Math.max(1, (f.page || 1) - 1); renderMumuRecordsTab(container, data); };
    if (nextBtn) nextBtn.onclick = () => { f.page = (f.page || 1) + 1; renderMumuRecordsTab(container, data); };
}

// ========== Tab 4: 📦 物品资产日均成本 & 会员订阅 ==========
async function renderMumuAssetsTab(container) {
    const res = await api('GET', '/api/mumu/assets');
    __mumuState.lastAssets = res;
    const allItems = res.items || [];

    const q = (__mumuState.assetSearch || '').trim().toLowerCase();
    let list = allItems.filter(a => {
        if (__mumuState.assetGroup !== 'all' && a.group_type !== __mumuState.assetGroup) return false;
        if (q && !(a.name || '').toLowerCase().includes(q) && !(a.category || '').toLowerCase().includes(q) && !(a.subcategory || '').toLowerCase().includes(q) && !(a.channel || '').toLowerCase().includes(q)) return false;
        return true;
    });

    list.sort((a, b) => {
        if (__mumuState.assetSort === 'daily_asc') return (a.daily_cost || 9e9) - (b.daily_cost || 9e9);
        if (__mumuState.assetSort === 'daily_desc') return (b.daily_cost || 0) - (a.daily_cost || 0);
        if (__mumuState.assetSort === 'date_desc') return (b.purchase_ms || 0) - (a.purchase_ms || 0);
        return (b.effective_cost || 0) - (a.effective_cost || 0);
    });

    container.innerHTML = `
    <div class="space-y-4">
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">在用实物总投入</div>
                <div class="text-2xl font-bold font-mono text-gray-800 mt-1">${mumuFmtYuan(res.total_value)}</div>
                <div class="text-[11px] text-gray-400 mt-1">数码 ${res.digital_count || 0} 件 · 物品 ${res.item_count || 0} 件</div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">全部实物合计日均成本</div>
                <div class="text-2xl font-bold font-mono text-emerald-600 mt-1">${mumuFmtYuan(res.total_daily_cost)}<span class="text-xs font-normal text-gray-400">/天</span></div>
                <div class="text-[11px] text-gray-400 mt-1">用得越久，日均成本越低</div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">会员订阅记录</div>
                <div class="text-2xl font-bold font-mono text-indigo-600 mt-1">${res.sub_count || 0} <span class="text-xs font-normal text-gray-400">项</span></div>
                <div class="text-[11px] text-gray-400 mt-1">自动跟踪到期剩余天数</div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">最大投入分类</div>
                <div class="text-xl font-bold text-gray-800 mt-1 truncate">${res.by_category && res.by_category[0] ? escMumu(res.by_category[0].name) : '-'}</div>
                <div class="text-[11px] text-gray-400 mt-1">${res.by_category && res.by_category[0] ? `${mumuFmtYuan(res.by_category[0].amount)}（${mumuFmtPct(res.by_category[0].percent)}）` : ''}</div>
            </div>
        </div>

        <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div class="inline-flex bg-gray-100 p-1 rounded-xl text-xs">
                ${[['all', `全部 (${allItems.length})`], ['digital', `📱 数码 (${res.digital_count || 0})`], ['item', `🎒 实物 (${res.item_count || 0})`], ['subscription', `🎫 会员 (${res.sub_count || 0})`]].map(([k, lb]) => `
                    <button data-ma-group="${k}" class="px-3 py-1.5 rounded-lg font-medium transition ${__mumuState.assetGroup === k ? 'bg-white text-emerald-600 shadow-sm' : 'text-gray-500 hover:text-gray-800'}">${lb}</button>
                `).join('')}
            </div>
            <div class="flex flex-wrap items-center gap-2">
                <input id="maSearch" type="text" value="${escMumu(__mumuState.assetSearch)}" placeholder="搜索物品/分类/渠道..." class="px-3 py-1.5 rounded-xl border border-gray-200 text-xs w-44 focus:outline-none focus:border-emerald-400">
                <select id="maSort" class="px-3 py-1.5 rounded-xl border border-gray-200 text-xs bg-white focus:outline-none focus:border-emerald-400">
                    <option value="cost_desc" ${__mumuState.assetSort === 'cost_desc' ? 'selected' : ''}>总投入：高 → 低</option>
                    <option value="daily_asc" ${__mumuState.assetSort === 'daily_asc' ? 'selected' : ''}>日均成本：低 → 高（最值）</option>
                    <option value="daily_desc" ${__mumuState.assetSort === 'daily_desc' ? 'selected' : ''}>日均成本：高 → 低</option>
                    <option value="date_desc" ${__mumuState.assetSort === 'date_desc' ? 'selected' : ''}>购入日期：新 → 旧</option>
                </select>
            </div>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
            ${list.length === 0 ? '<div class="col-span-full text-center text-gray-400 py-14 text-sm bg-white rounded-2xl border border-gray-100">暂无匹配资产</div>' : list.map(a => {
                const isSub = a.group_type === 'subscription';
                let subBadge = '';
                if (isSub && a.days_left != null) {
                    if (a.days_left < 0) subBadge = `<span class="px-2 py-0.5 rounded-full text-[11px] bg-gray-100 text-gray-500">已过期 ${Math.abs(a.days_left)} 天</span>`;
                    else if (a.days_left <= 30) subBadge = `<span class="px-2 py-0.5 rounded-full text-[11px] bg-amber-100 text-amber-700 font-semibold">剩余 ${a.days_left} 天</span>`;
                    else subBadge = `<span class="px-2 py-0.5 rounded-full text-[11px] bg-emerald-50 text-emerald-700">剩余 ${a.days_left} 天</span>`;
                }
                const cfEntries = a.custom_fields ? Object.entries(a.custom_fields) : [];
                return `
                <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm hover:shadow-md transition flex flex-col justify-between gap-2.5">
                    <div>
                        <div class="flex items-start justify-between gap-2">
                            <div class="min-w-0">
                                <div class="font-bold text-gray-800 truncate" title="${escMumu(a.name)}">${isSub ? '🎫 ' : a.group_type === 'digital' ? '📱 ' : '🎒 '}${escMumu(a.name)}</div>
                                <div class="text-[11px] text-gray-400 mt-0.5 flex flex-wrap items-center gap-1.5">
                                    <span class="px-1.5 py-0.2 rounded bg-gray-100 text-gray-600">${escMumu(a.category)}</span>
                                    ${a.subcategory ? `<span>${escMumu(a.subcategory)}</span>` : ''}
                                    ${a.channel ? `<span>· ${escMumu(a.channel)}</span>` : ''}
                                </div>
                            </div>
                            ${isSub ? subBadge : `<div class="text-right shrink-0"><div class="font-mono font-bold text-emerald-600 text-sm">${mumuFmtYuan(a.daily_cost)}<span class="text-[10px] font-normal text-gray-400">/天</span></div></div>`}
                        </div>
                        ${cfEntries.length ? `<div class="flex flex-wrap gap-1.5 mt-2">${cfEntries.map(([k, v]) => `<span class="text-[11px] px-2 py-0.5 rounded-md bg-gray-50 text-gray-500">${escMumu(k)}: ${escMumu(v)}</span>`).join('')}</div>` : ''}
                        ${a.remark ? `<div class="text-xs text-gray-400 mt-1.5 truncate" title="${escMumu(a.remark)}">📝 ${escMumu(a.remark)}</div>` : ''}
                    </div>
                    <div class="pt-2.5 border-t border-gray-50 flex items-center justify-between text-xs text-gray-500">
                        <span>${a.purchase_date ? `购于 ${escMumu(a.purchase_date)}` : ''}${!isSub && a.used_days ? ` · 已用 <b>${a.used_days}</b> 天` : ''}${isSub && a.end_date ? `到期 ${escMumu(a.end_date)}` : ''}</span>
                        ${a.effective_cost > 0 ? `<span class="font-mono font-semibold text-gray-800">${mumuFmtYuan(a.effective_cost)}</span>` : ''}
                    </div>
                </div>`;
            }).join('')}
        </div>
    </div>`;

    $$('[data-ma-group]').forEach(btn => {
        btn.onclick = () => { __mumuState.assetGroup = btn.dataset.maGroup; renderMumuAssetsTab(container); };
    });
    $('#maSort').onchange = () => { __mumuState.assetSort = $('#maSort').value; renderMumuAssetsTab(container); };
    const sInp = $('#maSearch');
    sInp.oninput = () => {
        __mumuState.assetSearch = sInp.value;
        renderMumuAssetsTab(container);
        const nxt = $('#maSearch');
        if (nxt) { nxt.focus(); nxt.setSelectionRange(nxt.value.length, nxt.value.length); }
    };
}

// ========== Tab 5: 💳 账户概览 ==========
function renderMumuAccountsTab(container, data) {
    const accounts = data.accounts || [];
    const totalReckon = accounts.filter(a => a.reckon).reduce((s, a) => s + (a.amount || 0), 0);
    const totalAll = accounts.reduce((s, a) => s + (a.amount || 0), 0);

    container.innerHTML = `
    <div class="space-y-4">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">计入总资产账户合计</div>
                <div class="text-2xl font-bold font-mono text-emerald-600 mt-1">${mumuFmtYuan(totalReckon)}</div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">全部账户合计（含不计入总资产）</div>
                <div class="text-2xl font-bold font-mono text-gray-800 mt-1">${mumuFmtYuan(totalAll)}</div>
            </div>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            ${accounts.map(a => `
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="flex items-center justify-between gap-2">
                    <span class="font-semibold text-gray-800 truncate">${escMumu(a.name)}</span>
                    <span class="text-[10px] px-2 py-0.5 rounded-full ${a.reckon ? 'bg-emerald-50 text-emerald-700' : 'bg-gray-100 text-gray-500'}">${a.reckon ? '计入资产' : '不计入'}</span>
                </div>
                <div class="text-xl font-bold font-mono mt-2 ${a.amount < 0 ? 'text-rose-600' : 'text-gray-900'}">${mumuFmtYuan(a.amount)}</div>
            </div>`).join('')}
        </div>
    </div>`;
}
