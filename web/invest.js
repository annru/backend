// ========== 📈 投资与建议模块（东方财富交割单导入 + 持仓盈亏 + 复盘建议） ==========
const invEsc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const invFmt = (n, digits = 2) => {
    const v = Number(n || 0);
    return v.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
};

const invPnLCls = (n) => {
    const v = Number(n || 0);
    if (v > 0) return 'text-rose-600';   // A股习惯：红涨
    if (v < 0) return 'text-emerald-600'; // 绿跌
    return 'text-gray-500';
};

const invSign = (n) => (Number(n || 0) > 0 ? '+' : '') + invFmt(n);

function renderInvestTabs(active) {
    const tabs = [
        { key: 'live', href: '#/invest', label: '📡 实时行情' },
        { key: 'portfolio', href: '#/invest/portfolio', label: '📈 持仓与盈亏' },
        { key: 'trades', href: '#/invest/trades', label: '📋 买卖流水' },
        { key: 'import', href: '#/invest/import', label: '📥 导入交割单' },
        { key: 'advice', href: '#/invest/advice', label: '💡 诊断与建议' },
    ];
    return `
    <div class="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div>
            <h1 class="text-2xl font-bold text-gray-800 flex items-center gap-2"><span>📈</span><span>投资与建议</span></h1>
            <p class="text-xs text-gray-400 mt-0.5">东方财富交割单自动去重导入 · 实时行情估值 · 持仓诊断与复盘建议</p>
        </div>
        <div class="inline-flex bg-gray-100 p-1 rounded-xl gap-1 flex-wrap">
            ${tabs.map(t => `<a href="${t.href}" class="px-3.5 py-1.5 rounded-lg text-xs font-medium transition ${active === t.key ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-800'}">${t.label}</a>`).join('')}
        </div>
    </div>`;
}

let invAutoTimer = null;
let invNewsTimer = null;
let invAutoEnabled = localStorage.getItem('inv_auto_quote') !== '0';

function stopInvestAutoRefresh() {
    if (invAutoTimer) { clearInterval(invAutoTimer); invAutoTimer = null; }
    if (invNewsTimer) { clearInterval(invNewsTimer); invNewsTimer = null; }
}

// 0. 实时行情 + 自选关注 + 行业资讯推送
async function renderInvestLivePage() {
    stopInvestAutoRefresh();
    const view = document.getElementById('view');
    view.innerHTML = `${renderInvestTabs('live')}<div class="text-gray-400 py-16 text-center">加载实时行情与行业资讯中...</div>`;

    let watchItems = [];
    try {
        const res = await fetch('/api/invest/watchlist');
        const d = await res.json();
        watchItems = d.items || [];
    } catch (e) {
        view.innerHTML = `${renderInvestTabs('live')}<div class="bg-red-50 text-red-600 p-6 rounded-xl">加载失败: ${invEsc(e.message)}</div>`;
        return;
    }

    let selectedKw = '';

    view.innerHTML = `
    <div class="space-y-5">
        ${renderInvestTabs('live')}

        <!-- 添加自选 & 控制条 -->
        <div class="bg-white rounded-xl border border-gray-100 p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div class="flex flex-wrap items-center gap-2">
                <input id="invWatchCode" type="text" placeholder="股票/ETF代码（如 600519）" class="px-3 py-1.5 border border-gray-200 rounded-lg text-xs w-44">
                <input id="invWatchSector" type="text" placeholder="行业/关注词（可选，如 半导体）" class="px-3 py-1.5 border border-gray-200 rounded-lg text-xs w-48">
                <button id="invWatchAddBtn" class="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium cursor-pointer">+ 添加关注</button>
            </div>
            <div class="flex items-center gap-2 flex-wrap">
                <span id="invLiveUpdateLbl" class="text-[11px] text-gray-400"></span>
                <button id="invOverlayBtn" class="px-3 py-1.5 rounded-lg border border-gray-200 text-xs text-gray-600 hover:bg-gray-50 cursor-pointer transition">🪟 桌面悬浮：关闭</button>
                <button id="invLiveAutoBtn" class="px-3 py-1.5 rounded-lg border text-xs cursor-pointer transition"></button>
                <button id="invLiveRefreshBtn" class="px-3 py-1.5 rounded-lg border border-gray-200 text-xs text-gray-600 hover:bg-gray-50 cursor-pointer">🔄 刷新</button>
            </div>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <!-- 左侧：实时行情列表 -->
            <div class="lg:col-span-7 bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
                <div class="px-5 py-3 border-b border-gray-100 flex items-center justify-between">
                    <span class="font-semibold text-gray-800 text-sm">📡 持仓与自选实时行情</span>
                    <span class="text-[11px] text-gray-400">点击任意行可筛选右侧相关资讯</span>
                </div>
                <div class="overflow-x-auto">
                    <table class="w-full text-xs text-left">
                        <thead class="bg-gray-50 text-gray-500">
                            <tr>
                                <th class="px-4 py-2.5">标的 / 行业</th>
                                <th class="px-4 py-2.5 text-right">实时价</th>
                                <th class="px-4 py-2.5 text-right">涨跌幅</th>
                                <th class="px-4 py-2.5 text-right">今日盈亏</th>
                                <th class="px-4 py-2.5 text-right">时间 / 操作</th>
                            </tr>
                        </thead>
                        <tbody id="invLiveTableBody" class="divide-y divide-gray-100"></tbody>
                    </table>
                </div>
            </div>

            <!-- 右侧：实时行业与个股资讯 -->
            <div class="lg:col-span-5 bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden flex flex-col">
                <div class="px-5 py-3 border-b border-gray-100 space-y-2">
                    <div class="flex items-center justify-between">
                        <span class="font-semibold text-gray-800 text-sm">📰 实时行业与个股资讯</span>
                        <button id="invNewsRefreshBtn" class="text-xs text-sky-600 hover:underline cursor-pointer">刷新资讯</button>
                    </div>
                    <div id="invNewsChips" class="flex flex-wrap gap-1.5"></div>
                </div>
                <div id="invNewsList" class="divide-y divide-gray-100 max-h-[560px] overflow-y-auto flex-1">
                    <div class="p-6 text-center text-xs text-gray-400">正在拉取相关行业资讯...</div>
                </div>
            </div>
        </div>
    </div>`;

    function renderWatchTable(items) {
        const tbody = document.getElementById('invLiveTableBody');
        if (!tbody) return;
        if (items.length === 0) {
            tbody.innerHTML = `<tr><td colspan="5" class="px-4 py-10 text-center text-gray-400">暂无持仓或自选股票，请在上方输入代码添加关注，或先导入交割单。</td></tr>`;
            return;
        }
        tbody.innerHTML = items.map(it => `
        <tr data-watch-kw="${invEsc(it.sector && it.sector !== 'ETF基金' ? it.sector : (it.name || it.code))}" class="hover:bg-gray-50/80 cursor-pointer">
            <td class="px-4 py-3">
                <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="font-semibold text-gray-800">${invEsc(it.name || it.code)}</span>
                    <span class="text-[11px] text-gray-400 font-mono">${invEsc(it.code)}</span>
                    ${it.is_holding ? '<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[10px] font-medium">持仓</span>' : '<span class="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 text-[10px]">自选</span>'}
                </div>
                <div class="text-[11px] text-gray-400 mt-0.5">
                    ${it.sector ? `<span class="px-1.5 py-0.2 rounded bg-gray-100 text-gray-600">${invEsc(it.sector)}</span>` : '<span>未标行业</span>'}
                    ${it.is_holding ? `<span class="ml-2">持 ${invFmt(it.holding_shares, 0)} 股 · 成本 ${invFmt(it.avg_cost, 3)}</span>` : ''}
                </div>
            </td>
            <td class="px-4 py-3 text-right font-mono font-bold text-sm ${invPnLCls(it.change_pct)}">${it.current_price > 0 ? invFmt(it.current_price, 3) : '--'}</td>
            <td class="px-4 py-3 text-right font-mono font-semibold ${invPnLCls(it.change_pct)}">${it.quote_live ? invSign(it.change_pct) + '%' : '--'}</td>
            <td class="px-4 py-3 text-right font-mono ${it.is_holding ? invPnLCls(it.today_pnl) : 'text-gray-300'}">${it.is_holding ? invSign(it.today_pnl) : '-'}</td>
            <td class="px-4 py-3 text-right">
                <div class="text-[11px] text-gray-400 font-mono">${invEsc(it.quote_time || '')}</div>
                ${it.is_watched ? `<button data-rm-watch="${invEsc(it.code)}" class="text-[11px] text-red-500 hover:underline cursor-pointer">移除</button>` : ''}
            </td>
        </tr>`).join('');

        tbody.querySelectorAll('tr[data-watch-kw]').forEach(tr => {
            tr.onclick = (e) => {
                if (e.target.closest('[data-rm-watch]')) return;
                selectedKw = tr.dataset.watchKw || '';
                loadNews();
            };
        });
        tbody.querySelectorAll('[data-rm-watch]').forEach(btn => {
            btn.onclick = async (e) => {
                e.stopPropagation();
                await fetch(`/api/invest/watchlist/${encodeURIComponent(btn.dataset.rmWatch)}`, { method: 'DELETE' });
                await refreshWatchOnly();
            };
        });
    }

    function renderChips(items) {
        const box = document.getElementById('invNewsChips');
        if (!box) return;
        const kws = [];
        items.forEach(it => {
            if (it.sector && it.sector !== 'ETF基金' && !kws.includes(it.sector)) kws.push(it.sector);
            const nm = it.name || it.code;
            if (nm && !kws.includes(nm)) kws.push(nm);
        });
        box.innerHTML = `<button data-news-kw="" class="chip text-[11px] ${selectedKw === '' ? 'chip-active' : 'chip-normal'}">全部相关</button>` +
            kws.slice(0, 8).map(k => `<button data-news-kw="${invEsc(k)}" class="chip text-[11px] ${selectedKw === k ? 'chip-active' : 'chip-normal'}">${invEsc(k)}</button>`).join('');
        box.querySelectorAll('[data-news-kw]').forEach(b => {
            b.onclick = () => {
                selectedKw = b.dataset.newsKw;
                renderChips(watchItems);
                loadNews();
            };
        });
    }

    async function loadNews() {
        const listEl = document.getElementById('invNewsList');
        if (!listEl) return;
        try {
            const url = selectedKw ? `/api/invest/news?q=${encodeURIComponent(selectedKw)}` : '/api/invest/news';
            const r = await fetch(url);
            const d = await r.json();
            const news = d.items || [];
            renderChips(watchItems);
            if (news.length === 0) {
                listEl.innerHTML = `<div class="p-8 text-center text-xs text-gray-400">暂无相关行业资讯</div>`;
                return;
            }
            listEl.innerHTML = news.map(n => `
            <a href="${invEsc(n.url)}" target="_blank" rel="noopener" class="block p-4 hover:bg-gray-50 transition space-y-1">
                <div class="text-xs font-semibold text-gray-800 leading-snug hover:text-sky-700">${invEsc(n.title)}</div>
                ${n.summary ? `<div class="text-[11px] text-gray-500 line-clamp-2">${invEsc(n.summary)}</div>` : ''}
                <div class="flex items-center gap-2 text-[10px] text-gray-400 pt-0.5">
                    <span class="px-1.5 py-0.2 rounded bg-sky-50 text-sky-700">${invEsc(n.keyword)}</span>
                    <span>${invEsc(n.date)}</span>
                </div>
            </a>`).join('');
        } catch (_) {
            listEl.innerHTML = `<div class="p-6 text-center text-xs text-red-400">拉取资讯失败</div>`;
        }
    }

    async function refreshWatchOnly() {
        const hash = location.hash.replace(/^#/, '');
        if (hash && hash !== '/invest' && !hash.startsWith('/invest?')) {
            stopInvestAutoRefresh();
            return;
        }
        if (document.hidden) return;
        try {
            const r = await fetch('/api/invest/watchlist', { cache: 'no-store' });
            if (!r.ok) return;
            const d = await r.json();
            watchItems = d.items || [];
            renderWatchTable(watchItems);
            const lbl = document.getElementById('invLiveUpdateLbl');
            if (lbl) lbl.textContent = '更新于 ' + new Date().toLocaleTimeString();
        } catch (_) {}
    }

    renderWatchTable(watchItems);
    renderChips(watchItems);
    loadNews();

    const autoBtn = document.getElementById('invLiveAutoBtn');
    const overlayBtn = document.getElementById('invOverlayBtn');
    const syncOverlayBtn = (active, supported = true) => {
        if (!overlayBtn) return;
        if (!supported) {
            overlayBtn.style.display = 'none';
            return;
        }
        overlayBtn.textContent = active ? '🪟 桌面悬浮：显示' : '🪟 桌面悬浮：关闭';
        overlayBtn.className = `px-3 py-1.5 rounded-lg border text-xs cursor-pointer transition ${active ? 'bg-sky-50 border-sky-200 text-sky-700 font-medium' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'}`;
    };
    fetch('/api/invest/overlay').then(r => r.json()).then(d => syncOverlayBtn(!!d.active, d.supported !== false)).catch(() => {});
    if (overlayBtn) {
        overlayBtn.onclick = async () => {
            overlayBtn.disabled = true;
            try {
                const r = await fetch('/api/invest/overlay', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ action: 'toggle' }),
                });
                const d = await r.json();
                syncOverlayBtn(!!d.active, d.supported !== false);
            } catch (_) {}
            overlayBtn.disabled = false;
        };
    }

    const syncAuto = () => {
        if (!autoBtn) return;
        autoBtn.textContent = invAutoEnabled ? '⚡ 自动刷新：开 (5s)' : '⏸ 自动刷新：关';
        autoBtn.className = `px-3 py-1.5 rounded-lg border text-xs cursor-pointer transition ${invAutoEnabled ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-white border-gray-200 text-gray-500'}`;
    };
    syncAuto();
    if (invAutoEnabled) {
        invAutoTimer = setInterval(refreshWatchOnly, 5000);
        invNewsTimer = setInterval(() => { if (!document.hidden) loadNews(); }, 60000);
    }
    autoBtn.onclick = () => {
        invAutoEnabled = !invAutoEnabled;
        localStorage.setItem('inv_auto_quote', invAutoEnabled ? '1' : '0');
        syncAuto();
        stopInvestAutoRefresh();
        if (invAutoEnabled) {
            refreshWatchOnly();
            invAutoTimer = setInterval(refreshWatchOnly, 5000);
            invNewsTimer = setInterval(() => { if (!document.hidden) loadNews(); }, 60000);
        }
    };
    document.getElementById('invLiveRefreshBtn').onclick = () => { refreshWatchOnly(); loadNews(); };
    document.getElementById('invNewsRefreshBtn').onclick = loadNews;

    const addWatch = async () => {
        const codeEl = document.getElementById('invWatchCode');
        const secEl = document.getElementById('invWatchSector');
        const code = codeEl.value.trim();
        const sector = secEl.value.trim();
        if (!code) return alert('请输入股票或 ETF 代码');
        const r = await fetch('/api/invest/watchlist', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code, sector }),
        });
        const d = await r.json();
        if (!r.ok || d.error) return alert(d.error || '添加失败');
        codeEl.value = '';
        secEl.value = '';
        await refreshWatchOnly();
        await loadNews();
    };
    document.getElementById('invWatchAddBtn').onclick = addWatch;
    document.getElementById('invWatchCode').onkeydown = (e) => { if (e.key === 'Enter') addWatch(); };
}

function renderInvestSummaryCards(sum) {
    return `
    <div class="bg-white rounded-xl border border-gray-100 p-4 shadow-sm">
        <div class="text-xs text-gray-400">当前持仓市值</div>
        <div class="text-xl font-bold text-gray-800 mt-1">¥${invFmt(sum.total_market_value)}</div>
        <div class="text-[11px] text-gray-400 mt-1">持仓成本 ¥${invFmt(sum.total_cost_basis)} · ${sum.holding_count || 0} 只</div>
    </div>
    <div class="bg-white rounded-xl border border-gray-100 p-4 shadow-sm">
        <div class="text-xs text-gray-400">今日盈亏（实时）</div>
        <div class="text-xl font-bold mt-1 ${invPnLCls(sum.total_today_pnl)}">${invSign(sum.total_today_pnl)}</div>
        <div class="text-[11px] text-gray-400 mt-1">按昨收价实时估算</div>
    </div>
    <div class="bg-white rounded-xl border border-gray-100 p-4 shadow-sm">
        <div class="text-xs text-gray-400">当前浮动盈亏</div>
        <div class="text-xl font-bold mt-1 ${invPnLCls(sum.total_unrealized_pnl)}">${invSign(sum.total_unrealized_pnl)}</div>
        <div class="text-[11px] text-gray-400 mt-1">${sum.total_cost_basis > 0 ? invSign(sum.total_unrealized_pnl * 100 / sum.total_cost_basis) + '%' : '暂无持仓'}</div>
    </div>
    <div class="bg-white rounded-xl border border-gray-100 p-4 shadow-sm">
        <div class="text-xs text-gray-400">已实现盈亏</div>
        <div class="text-xl font-bold mt-1 ${invPnLCls(sum.total_realized_pnl)}">${invSign(sum.total_realized_pnl)}</div>
        <div class="text-[11px] text-gray-400 mt-1">卖出胜率 ${invFmt(sum.win_rate_pct, 1)}% (${sum.win_sells || 0}/${sum.total_sells || 0})</div>
    </div>
    <div class="bg-white rounded-xl border border-gray-100 p-4 shadow-sm">
        <div class="text-xs text-gray-400">累计总盈亏 / 税费</div>
        <div class="text-xl font-bold mt-1 ${invPnLCls(sum.total_pnl)}">${invSign(sum.total_pnl)}</div>
        <div class="text-[11px] text-gray-400 mt-1">税费 ¥${invFmt(sum.total_fees)} · ${sum.trade_count || 0} 笔</div>
    </div>`;
}

function renderInvestHoldingsRows(holdings) {
    if (holdings.length === 0) {
        return `<tr><td colspan="9" class="px-4 py-6 text-center text-gray-400">当前无持仓</td></tr>`;
    }
    return holdings.map(p => `
    <tr class="hover:bg-gray-50/70">
        <td class="px-4 py-2.5">
            <div class="font-semibold text-gray-800">${invEsc(p.name || p.code)}</div>
            <div class="text-[11px] text-gray-400 font-mono">${invEsc(p.market)}.${invEsc(p.code)}</div>
        </td>
        <td class="px-4 py-2.5 text-right font-mono">${invFmt(p.holding_shares, 0)}</td>
        <td class="px-4 py-2.5 text-right font-mono">${invFmt(p.avg_cost, 3)}</td>
        <td class="px-4 py-2.5 text-right font-mono">
            <div class="font-semibold text-gray-800">${invFmt(p.current_price, 3)} ${p.quote_live ? '<span class="text-[10px] text-emerald-500" title="实时行情">●</span>' : ''}</div>
            <div class="text-[11px] ${invPnLCls(p.change_pct)}">${p.quote_live ? invSign(p.change_pct) + '%' : '参考价'} ${p.quote_time ? '<span class="text-gray-300">' + invEsc(p.quote_time) + '</span>' : ''}</div>
        </td>
        <td class="px-4 py-2.5 text-right font-mono ${invPnLCls(p.today_pnl)}">${invSign(p.today_pnl)}</td>
        <td class="px-4 py-2.5 text-right font-mono">
            <div>¥${invFmt(p.market_value)}</div>
            <div class="text-[11px] text-gray-400">${invFmt(p.weight_pct, 1)}%</div>
        </td>
        <td class="px-4 py-2.5 text-right font-mono font-semibold ${invPnLCls(p.unrealized_pnl)}">
            <div>${invSign(p.unrealized_pnl)}</div>
            <div class="text-[11px]">${invSign(p.unrealized_pct)}%</div>
        </td>
        <td class="px-4 py-2.5 text-right font-mono ${invPnLCls(p.total_pnl)}">${invSign(p.total_pnl)}</td>
        <td class="px-4 py-2.5 text-right">
            <a href="#/invest/trades?code=${encodeURIComponent(p.code)}" class="text-sky-600 hover:underline">流水 (${p.trade_count})</a>
        </td>
    </tr>`).join('');
}

// 1. 持仓与盈亏首页
async function renderInvestPortfolioPage() {
    stopInvestAutoRefresh();
    const view = document.getElementById('view');
    view.innerHTML = `${renderInvestTabs('portfolio')}<div class="text-gray-400 py-16 text-center">加载持仓与实时行情中...</div>`;

    let data;
    try {
        const res = await fetch('/api/invest/portfolio');
        data = await res.json();
    } catch (e) {
        view.innerHTML = `${renderInvestTabs('portfolio')}<div class="bg-red-50 text-red-600 p-6 rounded-xl">加载失败: ${invEsc(e.message)}</div>`;
        return;
    }

    const sum = data.summary || {};
    const positions = data.positions || [];
    const monthly = data.monthly || [];
    const holdings = positions.filter(p => p.holding_shares > 0);
    const closed = positions.filter(p => p.holding_shares <= 0);

    view.innerHTML = `
    <div class="space-y-5">
        ${renderInvestTabs('portfolio')}

        <!-- 汇总卡片 -->
        <div id="invSummaryCards" class="grid grid-cols-2 lg:grid-cols-5 gap-4">
            ${renderInvestSummaryCards(sum)}
        </div>

        ${positions.length === 0 ? `
        <div class="bg-white rounded-2xl border border-dashed border-gray-200 p-12 text-center space-y-3">
            <div class="text-3xl">📥</div>
            <div class="text-base font-semibold text-gray-700">还没有股票交易记录</div>
            <p class="text-xs text-gray-400 max-w-md mx-auto">从东方财富 PC 客户端导出「交割单 / 历史成交」（.xls / .csv / .txt），拖进「导入交割单」即可自动汇总持仓与盈亏。</p>
            <a href="#/invest/import" class="inline-block px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium">立即导入交割单</a>
        </div>` : `
        <!-- 图表区 -->
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div class="bg-white rounded-xl border border-gray-100 p-4 shadow-sm">
                <div class="text-sm font-semibold text-gray-700 mb-2">📊 持仓市值分布</div>
                <div id="invChartPie" style="height:260px;"></div>
            </div>
            <div class="bg-white rounded-xl border border-gray-100 p-4 shadow-sm">
                <div class="text-sm font-semibold text-gray-700 mb-2">📅 月度买卖金额与已实现盈亏</div>
                <div id="invChartMonthly" style="height:260px;"></div>
            </div>
        </div>

        <!-- 当前持仓明细 -->
        <div class="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
            <div class="px-5 py-3 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2">
                    <span class="font-semibold text-gray-800 text-sm">📌 当前持仓 (${holdings.length})</span>
                    <span id="invQuoteTimeLabel" class="text-[11px] text-gray-400"></span>
                </div>
                <div class="flex items-center gap-2">
                    <button id="invAutoRefreshBtn" class="px-3 py-1 rounded-lg border text-xs cursor-pointer transition"></button>
                    <button id="invRefreshQuoteBtn" class="px-3 py-1 rounded-lg border border-gray-200 text-xs text-gray-600 hover:bg-gray-50 cursor-pointer">🔄 刷新行情</button>
                </div>
            </div>
            <div class="overflow-x-auto">
                <table class="w-full text-xs text-left">
                    <thead class="bg-gray-50 text-gray-500">
                        <tr>
                            <th class="px-4 py-2.5">股票 / ETF</th>
                            <th class="px-4 py-2.5 text-right">持仓股数</th>
                            <th class="px-4 py-2.5 text-right">摊薄成本</th>
                            <th class="px-4 py-2.5 text-right">实时净值 / 涨跌</th>
                            <th class="px-4 py-2.5 text-right">今日盈亏</th>
                            <th class="px-4 py-2.5 text-right">市值 (占比)</th>
                            <th class="px-4 py-2.5 text-right">浮动盈亏</th>
                            <th class="px-4 py-2.5 text-right">累计盈亏</th>
                            <th class="px-4 py-2.5 text-right">操作</th>
                        </tr>
                    </thead>
                    <tbody id="invHoldingsBody" class="divide-y divide-gray-100">
                        ${renderInvestHoldingsRows(holdings)}
                    </tbody>
                </table>
            </div>
        </div>

        ${closed.length > 0 ? `
        <div class="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
            <div class="px-5 py-3 border-b border-gray-100 font-semibold text-gray-700 text-sm">🏁 已清仓标的 (${closed.length})</div>
            <div class="overflow-x-auto">
                <table class="w-full text-xs text-left">
                    <thead class="bg-gray-50 text-gray-500">
                        <tr>
                            <th class="px-4 py-2.5">股票</th>
                            <th class="px-4 py-2.5 text-right">累计买入</th>
                            <th class="px-4 py-2.5 text-right">累计卖出</th>
                            <th class="px-4 py-2.5 text-right">手续费</th>
                            <th class="px-4 py-2.5 text-right">已实现盈亏</th>
                            <th class="px-4 py-2.5 text-right">最后交易</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-gray-100">
                        ${closed.map(p => `
                        <tr class="hover:bg-gray-50/70">
                            <td class="px-4 py-2.5 font-medium text-gray-800">${invEsc(p.name || p.code)} <span class="text-gray-400 font-mono">${invEsc(p.code)}</span></td>
                            <td class="px-4 py-2.5 text-right font-mono">¥${invFmt(p.total_buy_amount)}</td>
                            <td class="px-4 py-2.5 text-right font-mono">¥${invFmt(p.total_sell_amount)}</td>
                            <td class="px-4 py-2.5 text-right font-mono text-gray-500">¥${invFmt(p.total_fees)}</td>
                            <td class="px-4 py-2.5 text-right font-mono font-semibold ${invPnLCls(p.realized_pnl)}">${invSign(p.realized_pnl)}</td>
                            <td class="px-4 py-2.5 text-right text-gray-400">${invEsc(p.last_trade_date)}</td>
                        </tr>`).join('')}
                    </tbody>
                </table>
            </div>
        </div>` : ''}
        `}
    </div>`;

    async function silentRefreshQuotes() {
        const hash = location.hash.replace(/^#/, '');
        if (!hash.startsWith('/invest/portfolio')) {
            stopInvestAutoRefresh();
            return;
        }
        if (document.hidden) return;
        try {
            const r = await fetch('/api/invest/portfolio', { cache: 'no-store' });
            if (!r.ok) return;
            const d = await r.json();
            const cards = document.getElementById('invSummaryCards');
            const tbody = document.getElementById('invHoldingsBody');
            const lbl = document.getElementById('invQuoteTimeLabel');
            if (!cards || !tbody) {
                stopInvestAutoRefresh();
                return;
            }
            cards.innerHTML = renderInvestSummaryCards(d.summary || {});
            tbody.innerHTML = renderInvestHoldingsRows((d.positions || []).filter(p => p.holding_shares > 0));
            if (lbl) lbl.textContent = '更新于 ' + new Date().toLocaleTimeString();
        } catch (_) {}
    }

    const autoBtn = document.getElementById('invAutoRefreshBtn');
    function syncAutoBtn() {
        if (!autoBtn) return;
        autoBtn.textContent = invAutoEnabled ? '⚡ 自动刷新：开 (5s)' : '⏸ 自动刷新：关';
        autoBtn.className = `px-3 py-1 rounded-lg border text-xs cursor-pointer transition ${invAutoEnabled ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-white border-gray-200 text-gray-500'}`;
    }
    syncAutoBtn();
    if (invAutoEnabled && holdings.length > 0) {
        invAutoTimer = setInterval(silentRefreshQuotes, 5000);
    }
    if (autoBtn) {
        autoBtn.onclick = () => {
            invAutoEnabled = !invAutoEnabled;
            localStorage.setItem('inv_auto_quote', invAutoEnabled ? '1' : '0');
            syncAutoBtn();
            stopInvestAutoRefresh();
            if (invAutoEnabled && holdings.length > 0) {
                silentRefreshQuotes();
                invAutoTimer = setInterval(silentRefreshQuotes, 5000);
            }
        };
    }
    const rb = document.getElementById('invRefreshQuoteBtn');
    if (rb) rb.onclick = () => silentRefreshQuotes();

    if (typeof echarts !== 'undefined' && positions.length > 0) {
        const pieEl = document.getElementById('invChartPie');
        if (pieEl) {
            const c1 = echarts.init(pieEl);
            c1.setOption({
                tooltip: { trigger: 'item', formatter: '{b}: ¥{c} ({d}%)' },
                series: [{
                    type: 'pie',
                    radius: ['42%', '70%'],
                    data: holdings.length > 0
                        ? holdings.map(p => ({ name: `${p.name || p.code}`, value: p.market_value }))
                        : [{ name: '当前空仓', value: 1 }],
                }],
            });
            window.addEventListener('resize', () => c1.resize());
        }
        const mEl = document.getElementById('invChartMonthly');
        if (mEl) {
            const c2 = echarts.init(mEl);
            c2.setOption({
                tooltip: { trigger: 'axis' },
                legend: { data: ['买入', '卖出', '已实现盈亏'], top: 0, textStyle: { fontSize: 11 } },
                grid: { left: 55, right: 20, top: 34, bottom: 26 },
                xAxis: { type: 'category', data: monthly.map(m => m.month) },
                yAxis: { type: 'value' },
                series: [
                    { name: '买入', type: 'bar', data: monthly.map(m => m.buy), itemStyle: { color: '#94a3b8' } },
                    { name: '卖出', type: 'bar', data: monthly.map(m => m.sell), itemStyle: { color: '#38bdf8' } },
                    { name: '已实现盈亏', type: 'line', data: monthly.map(m => m.realized), itemStyle: { color: '#e11d48' } },
                ],
            });
            window.addEventListener('resize', () => c2.resize());
        }
    }
}

// 2. 买卖流水页
async function renderInvestTradesPage() {
    const view = document.getElementById('view');
    const hashQ = location.hash.split('?')[1] || '';
    const params = new URLSearchParams(hashQ);
    const initCode = params.get('code') || '';

    view.innerHTML = `
    <div class="space-y-4">
        ${renderInvestTabs('trades')}
        <div class="bg-white rounded-xl border border-gray-100 p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div class="flex flex-wrap items-center gap-2">
                <input id="invSearchQ" type="text" value="${invEsc(initCode)}" placeholder="搜股票代码 / 名称 / 备注" class="px-3 py-1.5 border border-gray-200 rounded-lg text-xs w-52">
                <select id="invFilterSide" class="px-3 py-1.5 border border-gray-200 rounded-lg text-xs bg-white">
                    <option value="all">全部方向</option>
                    <option value="buy">买入</option>
                    <option value="sell">卖出</option>
                    <option value="dividend">分红派息</option>
                </select>
                <button id="invSearchBtn" class="px-3 py-1.5 rounded-lg bg-gray-800 text-white text-xs cursor-pointer">查询</button>
            </div>
            <button id="invAddManualBtn" class="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium cursor-pointer">+ 手动补录一笔</button>
        </div>
        <div class="bg-white rounded-xl border border-gray-100 shadow-sm overflow-x-auto">
            <table class="w-full text-xs text-left">
                <thead class="bg-gray-50 text-gray-500">
                    <tr>
                        <th class="px-4 py-2.5">日期时间</th>
                        <th class="px-4 py-2.5">股票</th>
                        <th class="px-4 py-2.5">方向</th>
                        <th class="px-4 py-2.5 text-right">成交价</th>
                        <th class="px-4 py-2.5 text-right">数量</th>
                        <th class="px-4 py-2.5 text-right">成交金额</th>
                        <th class="px-4 py-2.5 text-right">税费</th>
                        <th class="px-4 py-2.5 text-right">发生金额</th>
                        <th class="px-4 py-2.5">来源</th>
                        <th class="px-4 py-2.5 text-right">操作</th>
                    </tr>
                </thead>
                <tbody id="invTradesBody" class="divide-y divide-gray-100">
                    <tr><td colspan="10" class="px-4 py-8 text-center text-gray-400">加载中...</td></tr>
                </tbody>
            </table>
        </div>
    </div>`;

    async function loadTrades() {
        const q = document.getElementById('invSearchQ').value.trim();
        const side = document.getElementById('invFilterSide').value;
        const res = await fetch(`/api/invest/trades?q=${encodeURIComponent(q)}&side=${encodeURIComponent(side)}`);
        const data = await res.json();
        const list = data.trades || [];
        const tbody = document.getElementById('invTradesBody');
        if (list.length === 0) {
            tbody.innerHTML = `<tr><td colspan="10" class="px-4 py-10 text-center text-gray-400">暂无符合条件的流水</td></tr>`;
            return;
        }
        const sideBadge = (s) => ({
            buy: '<span class="px-2 py-0.5 rounded bg-rose-50 text-rose-700 font-medium">买入</span>',
            sell: '<span class="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 font-medium">卖出</span>',
            dividend: '<span class="px-2 py-0.5 rounded bg-amber-50 text-amber-700 font-medium">分红</span>',
        }[s] || `<span class="px-2 py-0.5 rounded bg-gray-100 text-gray-600">${invEsc(s)}</span>`);

        tbody.innerHTML = list.map(t => `
        <tr class="hover:bg-gray-50/70">
            <td class="px-4 py-2.5 font-mono text-gray-600">${invEsc(t.trade_date)} <span class="text-gray-400">${invEsc(t.trade_time)}</span></td>
            <td class="px-4 py-2.5"><span class="font-semibold text-gray-800">${invEsc(t.name || t.code)}</span> <span class="text-gray-400 font-mono">${invEsc(t.code)}</span></td>
            <td class="px-4 py-2.5">${sideBadge(t.side)}</td>
            <td class="px-4 py-2.5 text-right font-mono">${invFmt(t.price, 3)}</td>
            <td class="px-4 py-2.5 text-right font-mono">${invFmt(t.shares, 0)}</td>
            <td class="px-4 py-2.5 text-right font-mono">¥${invFmt(t.amount)}</td>
            <td class="px-4 py-2.5 text-right font-mono text-gray-500">¥${invFmt(t.total_fee)}</td>
            <td class="px-4 py-2.5 text-right font-mono ${invPnLCls(t.net_amount)}">${invSign(t.net_amount)}</td>
            <td class="px-4 py-2.5 text-gray-400">${t.source === 'eastmoney' ? '东财导入' : '手动'}</td>
            <td class="px-4 py-2.5 text-right"><button data-del-id="${t.id}" class="text-red-500 hover:underline cursor-pointer">删除</button></td>
        </tr>`).join('');

        tbody.querySelectorAll('[data-del-id]').forEach(btn => {
            btn.onclick = async () => {
                if (!confirm('确定删除这条成交记录？')) return;
                await fetch(`/api/invest/trades/${btn.dataset.delId}`, { method: 'DELETE' });
                loadTrades();
            };
        });
    }

    document.getElementById('invSearchBtn').onclick = loadTrades;
    document.getElementById('invFilterSide').onchange = loadTrades;
    document.getElementById('invSearchQ').onkeydown = (e) => { if (e.key === 'Enter') loadTrades(); };
    document.getElementById('invAddManualBtn').onclick = () => openManualTradeModal(loadTrades);
    await loadTrades();
}

function openManualTradeModal(onSaved) {
    const root = document.getElementById('modalRoot');
    const today = new Date().toISOString().slice(0, 10);
    root.innerHTML = `
    <div class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4">
        <div class="bg-white rounded-2xl shadow-xl max-w-md w-full p-5 space-y-4">
            <div class="flex items-center justify-between">
                <h3 class="font-bold text-gray-800">手动补录一笔交易</h3>
                <button id="mClose" class="text-gray-400 hover:text-gray-700 cursor-pointer">✕</button>
            </div>
            <div class="grid grid-cols-2 gap-3 text-xs">
                <label class="block">日期<input id="mDate" type="date" value="${today}" class="mt-1 w-full px-3 py-2 border rounded-lg"></label>
                <label class="block">方向<select id="mSide" class="mt-1 w-full px-3 py-2 border rounded-lg bg-white"><option value="buy">买入</option><option value="sell">卖出</option><option value="dividend">分红</option></select></label>
                <label class="block">股票代码<input id="mCode" type="text" placeholder="如 600519" class="mt-1 w-full px-3 py-2 border rounded-lg"></label>
                <label class="block">股票名称<input id="mName" type="text" placeholder="如 贵州茅台" class="mt-1 w-full px-3 py-2 border rounded-lg"></label>
                <label class="block">成交价<input id="mPrice" type="number" step="0.001" class="mt-1 w-full px-3 py-2 border rounded-lg"></label>
                <label class="block">股数<input id="mShares" type="number" step="100" class="mt-1 w-full px-3 py-2 border rounded-lg"></label>
                <label class="block">佣金<input id="mComm" type="number" step="0.01" value="5" class="mt-1 w-full px-3 py-2 border rounded-lg"></label>
                <label class="block">印花税+过户费<input id="mTax" type="number" step="0.01" value="0" class="mt-1 w-full px-3 py-2 border rounded-lg"></label>
            </div>
            <div class="flex justify-end gap-2">
                <button id="mCancel" class="px-4 py-2 rounded-lg border text-xs cursor-pointer">取消</button>
                <button id="mSave" class="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-medium cursor-pointer">保存</button>
            </div>
        </div>
    </div>`;
    const close = () => { root.innerHTML = ''; };
    root.querySelector('#mClose').onclick = close;
    root.querySelector('#mCancel').onclick = close;
    root.querySelector('#mSave').onclick = async () => {
        const body = {
            trade_date: root.querySelector('#mDate').value,
            side: root.querySelector('#mSide').value,
            code: root.querySelector('#mCode').value.trim(),
            name: root.querySelector('#mName').value.trim(),
            price: Number(root.querySelector('#mPrice').value) || 0,
            shares: Number(root.querySelector('#mShares').value) || 0,
            commission: Number(root.querySelector('#mComm').value) || 0,
            stamp_tax: Number(root.querySelector('#mTax').value) || 0,
        };
        const res = await fetch('/api/invest/trades', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const d = await res.json();
        if (!res.ok || d.error) return alert(d.error || '保存失败');
        close();
        if (onSaved) onSaved();
    };
}

// 3. 导入东方财富交割单页
async function renderInvestImportPage() {
    const view = document.getElementById('view');
    view.innerHTML = `
    <div class="max-w-4xl mx-auto space-y-5">
        ${renderInvestTabs('import')}
        <div class="bg-sky-50/70 border border-sky-200 rounded-xl p-4 text-xs text-sky-900 space-y-1.5">
            <div class="font-bold text-sm">📌 如何从东方财富导出交割单 / 历史成交？</div>
            <div>1. 打开东方财富 PC 客户端 → 登录交易 → 点击左侧 <b>「查询 → 交割单」</b>（或「历史成交」），选择日期范围；</div>
            <div>2. 点击右上角 <b>「导出」</b>（支持 <code>.xls</code> / <code>.csv</code> / <code>.txt</code>，自动兼容 GBK 与 UTF-8 编码）；</div>
            <div>3. 把文件拖入下方虚线框，系统会自动预览并按「成交编号 + 日期 + 价格」<b>去重</b>，重复导入不会多算。</div>
        </div>

        <div id="invDropZone" class="bg-white border-2 border-dashed border-gray-300 hover:border-emerald-400 rounded-2xl p-10 text-center transition cursor-pointer">
            <input id="invFileInput" type="file" accept=".xls,.xlsx,.csv,.txt" class="hidden">
            <div class="text-4xl mb-2">📂</div>
            <div class="text-sm font-semibold text-gray-700">点击选择或拖拽东方财富交割单文件到这里</div>
            <div class="text-xs text-gray-400 mt-1">支持 .xls / .csv / .txt（最大 20MB）</div>
        </div>

        <div id="invImportResult"></div>
    </div>`;

    const drop = document.getElementById('invDropZone');
    const inp = document.getElementById('invFileInput');
    const out = document.getElementById('invImportResult');
    let pendingFile = null;

    async function handleFile(file) {
        if (!file) return;
        pendingFile = file;
        out.innerHTML = `<div class="text-xs text-gray-500 py-4 text-center">正在解析 ${invEsc(file.name)} ...</div>`;
        const fd = new FormData();
        fd.append('file', file);
        const res = await fetch('/api/invest/import?preview=1', { method: 'POST', body: fd });
        const data = await res.json();
        if (!res.ok || !data.ok) {
            out.innerHTML = `<div class="bg-red-50 border border-red-200 text-red-700 p-4 rounded-xl text-xs">❌ 解析失败：${invEsc(data.error || '未知错误')}</div>`;
            return;
        }
        const items = data.items || [];
        out.innerHTML = `
        <div class="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
            <div class="px-5 py-3 bg-gray-50 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
                <div class="text-xs text-gray-700">文件 <b>${invEsc(file.name)}</b>：共 ${data.total_rows} 行，识别有效成交 <b class="text-emerald-600">${data.parsed_rows}</b> 笔（跳过银证转账/空行 ${data.skipped} 行）</div>
                <button id="invConfirmImportBtn" class="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium cursor-pointer">✅ 确认导入（自动去重）</button>
            </div>
            <div class="overflow-x-auto max-h-96 overflow-y-auto">
                <table class="w-full text-xs text-left">
                    <thead class="bg-gray-50 text-gray-500 sticky top-0">
                        <tr><th class="px-3 py-2">日期</th><th class="px-3 py-2">代码</th><th class="px-3 py-2">名称</th><th class="px-3 py-2">方向</th><th class="px-3 py-2 text-right">价格</th><th class="px-3 py-2 text-right">数量</th><th class="px-3 py-2 text-right">税费</th><th class="px-3 py-2 text-right">发生金额</th></tr>
                    </thead>
                    <tbody class="divide-y divide-gray-100">
                        ${items.map(t => `<tr>
                            <td class="px-3 py-2 font-mono">${invEsc(t.trade_date)}</td>
                            <td class="px-3 py-2 font-mono">${invEsc(t.code)}</td>
                            <td class="px-3 py-2">${invEsc(t.name)}</td>
                            <td class="px-3 py-2">${t.side === 'buy' ? '买入' : t.side === 'sell' ? '卖出' : '分红'}</td>
                            <td class="px-3 py-2 text-right font-mono">${invFmt(t.price, 3)}</td>
                            <td class="px-3 py-2 text-right font-mono">${invFmt(t.shares, 0)}</td>
                            <td class="px-3 py-2 text-right font-mono">${invFmt(t.total_fee)}</td>
                            <td class="px-3 py-2 text-right font-mono ${invPnLCls(t.net_amount)}">${invSign(t.net_amount)}</td>
                        </tr>`).join('')}
                    </tbody>
                </table>
            </div>
        </div>`;

        document.getElementById('invConfirmImportBtn').onclick = async () => {
            const fd2 = new FormData();
            fd2.append('file', pendingFile);
            const r2 = await fetch('/api/invest/import', { method: 'POST', body: fd2 });
            const d2 = await r2.json();
            if (!r2.ok || !d2.ok) return alert(d2.error || '导入失败');
            out.innerHTML = `<div class="bg-emerald-50 border border-emerald-200 text-emerald-800 p-5 rounded-xl text-sm flex flex-wrap items-center justify-between gap-3">
                <div>✅ 导入完成！新增 <b>${d2.inserted}</b> 笔，自动去重跳过 <b>${d2.duplicated}</b> 笔。</div>
                <a href="#/invest" class="px-4 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium">查看持仓与盈亏 →</a>
            </div>`;
        };
    }

    drop.onclick = () => inp.click();
    inp.onchange = () => handleFile(inp.files[0]);
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('border-emerald-500', 'bg-emerald-50/40'); };
    drop.ondragleave = () => drop.classList.remove('border-emerald-500', 'bg-emerald-50/40');
    drop.ondrop = (e) => {
        e.preventDefault();
        drop.classList.remove('border-emerald-500', 'bg-emerald-50/40');
        handleFile(e.dataTransfer.files[0]);
    };
}

// 4. 诊断与建议页
async function renderInvestAdvicePage() {
    const view = document.getElementById('view');
    view.innerHTML = `${renderInvestTabs('advice')}<div class="text-gray-400 py-16 text-center">加载诊断记录...</div>`;

    const res = await fetch('/api/invest/advice');
    const data = await res.json();
    const items = data.items || [];
    const aiEnabled = !!data.ai_enabled;

    view.innerHTML = `
    <div class="max-w-4xl mx-auto space-y-5">
        ${renderInvestTabs('advice')}
        <div class="bg-white rounded-xl border border-gray-100 p-5 shadow-sm space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <div class="text-sm font-bold text-gray-800">生成持仓体检与操作建议</div>
                    <div class="text-xs text-gray-400 mt-0.5">基于你的真实持仓集中度、胜率、回撤与交易费用自动诊断${aiEnabled ? '，支持调用 AI 生成深度复盘' : ''}</div>
                </div>
                <div class="flex items-center gap-2">
                    <button id="invRuleAdviceBtn" class="px-3.5 py-2 rounded-lg border border-gray-200 hover:bg-gray-50 text-xs font-medium cursor-pointer">📊 快速量化体检</button>
                    ${aiEnabled ? `<button id="invAiAdviceBtn" class="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium cursor-pointer shadow-sm">✨ AI 深度复盘建议</button>` : ''}
                </div>
            </div>
            <input id="invAdviceFocus" type="text" placeholder="可选：输入你想重点咨询的问题（如：最近频繁追高怎么办？某只票是否仓位过重？）" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs">
        </div>

        <div id="invAdviceList" class="space-y-4">
            ${items.length === 0 ? `<div class="text-center text-xs text-gray-400 py-12">暂无历史诊断记录，点击上方按钮即可生成</div>` : items.map(a => `
            <div class="bg-white rounded-xl border border-gray-100 p-5 shadow-sm space-y-2">
                <div class="flex items-center justify-between">
                    <div class="font-bold text-sm text-gray-800">${invEsc(a.title)}</div>
                    <button data-del-adv="${a.id}" class="text-xs text-gray-400 hover:text-red-500 cursor-pointer">删除</button>
                </div>
                <pre class="text-xs text-gray-700 whitespace-pre-wrap leading-relaxed font-sans">${invEsc(a.content)}</pre>
            </div>`).join('')}
        </div>
    </div>`;

    async function genAdvice(useAI) {
        const focus = document.getElementById('invAdviceFocus').value.trim();
        const btn = document.getElementById(useAI ? 'invAiAdviceBtn' : 'invRuleAdviceBtn');
        if (btn) { btn.disabled = true; btn.textContent = '生成中...'; }
        try {
            const r = await fetch('/api/invest/advice', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ use_ai: useAI, focus }),
            });
            const d = await r.json();
            if (!r.ok || !d.ok) return alert(d.error || '生成失败');
            await renderInvestAdvicePage();
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    document.getElementById('invRuleAdviceBtn').onclick = () => genAdvice(false);
    const aiBtn = document.getElementById('invAiAdviceBtn');
    if (aiBtn) aiBtn.onclick = () => genAdvice(true);
    document.querySelectorAll('[data-del-adv]').forEach(b => {
        b.onclick = async () => {
            await fetch(`/api/invest/advice/${b.dataset.delAdv}`, { method: 'DELETE' });
            renderInvestAdvicePage();
        };
    });
}
