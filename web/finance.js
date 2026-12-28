// ========== 💰 其他 -> 收支统计模块（独立网页端模块，支持月度/年度统计、网球陪练自动填充与跨电脑 JSON 导入导出） ==========

const FIN_PRIVACY_STORAGE_KEY = 'homeserver_finance_privacy_masked';

function finLoadPrivacyMasked() {
    try { return localStorage.getItem(FIN_PRIVACY_STORAGE_KEY) === '1'; } catch (_) { return false; }
}

function finSavePrivacyMasked(masked) {
    try { localStorage.setItem(FIN_PRIVACY_STORAGE_KEY, masked ? '1' : '0'); } catch (_) {}
}

const __financeState = {
    tab: 'monthly', // 'monthly' | 'yearly'
    year: String(new Date().getFullYear()),
    yearScrollLeft: 0,
    showEmptyMonths: true,
    masked: finLoadPrivacyMasked(),
    charts: [],
    lastSummary: null,
};

const FIN_SALARY_TAG_PRESETS = ['deayea', '证大爱特', '天地汇', '曼荼罗', '诚锐科技', '龙码科技'];
const FIN_TENNIS_COACH_START_MONTH = '2026-06'; // 2026-06-06 开始第一笔网球陪练收入
const FIN_TENNIS_COACH_START_YEAR = '2026';
const FIN_INVEST_TIANTIAN_START_MONTH = '2019-10'; // 2019年10月起开始天天基金投资
const FIN_INVEST_TIANTIAN_START_YEAR = '2019';
const FIN_INVEST_EASTMONEY_START_YEAR = '2020';    // 2020年起开始东方财富投资

function finIsBeforeMonth(ym, startMonth) {
    return /^\d{4}-\d{2}$/.test(ym || '') && ym < startMonth;
}

function finIsBeforeTennisStartMonth(month) {
    return /^\d{4}-\d{2}$/.test(month || '') && month < FIN_TENNIS_COACH_START_MONTH;
}

function finIsBeforeTennisStartYear(year) {
    return /^\d{4}$/.test(String(year || '')) && String(year) < FIN_TENNIS_COACH_START_YEAR;
}

function finIsBeforeYear(ymOrYear, startYear) {
    const s = String(ymOrYear || '');
    const y = s.length >= 4 ? s.slice(0, 4) : '';
    return /^\d{4}$/.test(y) && y < startYear;
}

function finFmtTennisCell(v, isBeforeStart) {
    const n = Number(v || 0);
    if (isBeforeStart && (!isFinite(n) || Math.abs(n) < 0.005)) {
        return '<span class="text-gray-300 font-normal" title="2026年6月6日起开始网球陪练">-</span>';
    }
    return finFmtYuan(n);
}

function finFmtInvestCell(v, isBeforeStart, tip) {
    const n = Number(v || 0);
    if (isBeforeStart && (!isFinite(n) || Math.abs(n) < 0.005)) {
        return `<span class="text-gray-300 font-normal" title="${escFin(tip)}">-</span>`;
    }
    return finFmtYuan(n, true);
}

function escFin(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function finFmtYuanRaw(v, showSign = false) {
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

function finFmtYuan(v, showSign = false) {
    if (__financeState.masked) return '****';
    return finFmtYuanRaw(v, showSign);
}

function finFmtPct(v) {
    if (__financeState.masked) return '**%';
    const n = Number(v || 0);
    return `${(isFinite(n) ? n : 0).toFixed(1)}%`;
}

function finFmtNote(s) {
    const t = String(s == null ? '' : s);
    if (!t) return '';
    return __financeState.masked ? '••••' : t;
}

function finSignedColor(v, forceRaw = false) {
    if (__financeState.masked && !forceRaw) return 'text-gray-400';
    const n = Number(v || 0);
    if (n > 0.004) return 'text-emerald-600';
    if (n < -0.004) return 'text-rose-600';
    return 'text-gray-400';
}

function finShiftMonth(ym, delta) {
    if (!/^\d{4}-\d{2}$/.test(ym || '')) return '';
    const y = parseInt(ym.slice(0, 4), 10);
    const m = parseInt(ym.slice(5, 7), 10) - 1;
    const d = new Date(y, m + delta, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function finTodayDayNum() {
    return new Date().getDate();
}

function finFmtWan(v) {
    const n = Number(v || 0);
    if (!isFinite(n) || n <= 0) return '';
    if (__financeState.masked) return '****';
    if (n >= 10000) {
        const w = n / 10000;
        const s = Math.abs(w - Math.round(w)) < 1e-6 ? String(Math.round(w)) : String(Number(w.toFixed(2)));
        return `${s}万`;
    }
    return finFmtYuan(n);
}

function finRenderSalaryPayDayLabel(r) {
    const items = Array.isArray(r.salary_items) ? r.salary_items : [];
    const days = [];
    items.forEach(it => {
        const d = parseInt(it?.pay_day || 0, 10);
        if (d > 0 && !days.includes(d)) days.push(d);
    });
    if (days.length > 0) {
        days.sort((a, b) => a - b);
        return `于${days.map(d => `${d}日`).join('、')}发放`;
    }
    if (r.salary_pay_day > 0) return `于${r.salary_pay_day}日发放`;
    return '';
}

function finRenderSalaryCell(r) {
    const tags = Array.isArray(r.salary_tags) ? r.salary_tags.filter(Boolean) : [];
    const items = Array.isArray(r.salary_items) ? r.salary_items.filter(it => (Number(it?.amount) || 0) !== 0) : [];
    const tooltip = items.length > 1
        ? items.map((it, idx) => {
            const p = [`第${idx + 1}笔：${finFmtYuan(it.amount)}`];
            if (it.pay_day > 0) p.push(`${it.pay_day}日`);
            if (it.for_month) p.push(`对应${it.for_month}`);
            if (it.tag) p.push(`#${it.tag}`);
            if (it.note && !__financeState.masked) p.push(it.note);
            return p.join(' · ');
        }).join('\n')
        : '';
    const tagsHtml = tags.length
        ? `<div class="flex flex-wrap justify-end gap-1 mt-0.5">${tags.map(t => `<span class="inline-flex items-center px-1.5 py-0.2 rounded text-[10px] font-medium bg-teal-50 text-teal-700 border border-teal-100">${escFin(t)}</span>`).join('')}</div>`
        : '';
    const multiHtml = items.length > 1
        ? `<div class="text-[10px] text-gray-400 font-mono mt-0.5">${items.map(it => finFmtYuan(it.amount)).join(' + ')}</div>`
        : '';
    return `<div title="${escFin(tooltip)}"><div class="font-mono text-gray-700">${finFmtYuan(r.salary)}</div>${tagsHtml}${multiHtml}</div>`;
}

function finRenderSalaryMonthsCell(r) {
    const items = Array.isArray(r.salary_items) ? r.salary_items : [];
    const months = [];
    items.forEach(it => {
        const fm = (it?.for_month || '').trim();
        if (fm && !months.includes(fm)) months.push(fm);
    });
    if (months.length === 0 && r.salary_for_month) {
        months.push(r.salary_for_month);
    }
    if (months.length === 0) return '<span class="text-gray-300">-</span>';
    return `<div class="flex flex-col items-center gap-0.5">${months.map(fm =>
        `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-mono ${fm !== r.month ? 'bg-blue-50 text-blue-700 border border-blue-100' : 'bg-gray-100 text-gray-600'}" title="对应 ${escFin(fm)} 工资">${escFin(fm)}</span>`
    ).join('')}</div>`;
}

let __finLoanTips = {};
let __finLoanTipSeq = 0;

function finResetLoanTips() {
    __finLoanTips = {};
    __finLoanTipSeq = 0;
    finHideLoanPopover();
}

function finGetLoanPopoverEl() {
    let el = document.getElementById('finLoanPopover');
    if (!el) {
        el = document.createElement('div');
        el.id = 'finLoanPopover';
        el.className = 'fixed z-[80] pointer-events-none hidden transition-opacity duration-150 opacity-0';
        el.style.width = 'max-content';
        el.style.maxWidth = '360px';
        document.body.appendChild(el);
    }
    return el;
}

function finHideLoanPopover() {
    const el = document.getElementById('finLoanPopover');
    if (!el) return;
    el.classList.add('opacity-0', 'hidden');
}

function finShowLoanPopover(anchor, tipId) {
    const html = __finLoanTips[tipId];
    if (!html || !anchor) return;
    const el = finGetLoanPopoverEl();
    el.innerHTML = html;
    el.classList.remove('hidden');
    el.style.left = '0px';
    el.style.top = '0px';

    const rect = anchor.getBoundingClientRect();
    const popRect = el.getBoundingClientRect();
    const margin = 10;
    const vw = window.innerWidth;

    let left = rect.left + rect.width / 2 - popRect.width / 2;
    left = Math.max(margin, Math.min(vw - popRect.width - margin, left));

    let placeBelow = false;
    let top = rect.top - popRect.height - 10;
    if (top < margin) {
        top = rect.bottom + 10;
        placeBelow = true;
    }

    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;

    const arrow = el.querySelector('[data-fin-loan-arrow]');
    if (arrow) {
        const anchorCenterX = rect.left + rect.width / 2;
        const arrowLeft = Math.max(14, Math.min(popRect.width - 14, anchorCenterX - left));
        arrow.style.left = `${Math.round(arrowLeft)}px`;
        if (placeBelow) {
            arrow.classList.remove('-bottom-1.5', 'border-r', 'border-b');
            arrow.classList.add('-top-1.5', 'border-l', 'border-t');
        } else {
            arrow.classList.remove('-top-1.5', 'border-l', 'border-t');
            arrow.classList.add('-bottom-1.5', 'border-r', 'border-b');
        }
    }

    el.classList.remove('opacity-0');
}

function finBindLoanPopovers() {
    $$('[data-fin-loan-tip]').forEach(el => {
        el.onmouseenter = () => finShowLoanPopover(el, el.dataset.finLoanTip);
        el.onmouseleave = () => finHideLoanPopover();
    });
    const mainEl = document.querySelector('main');
    if (mainEl && !mainEl.__finLoanScrollBound) {
        mainEl.addEventListener('scroll', finHideLoanPopover, { passive: true });
        mainEl.__finLoanScrollBound = true;
    }
    if (!window.__finLoanHashBound) {
        window.addEventListener('hashchange', finHideLoanPopover);
        window.__finLoanHashBound = true;
    }
    const tableWrap = document.querySelector('#view .overflow-x-auto');
    if (tableWrap) {
        tableWrap.addEventListener('scroll', finHideLoanPopover, { passive: true });
    }
}

function finRenderBankLoanCell(totalInterest, loanItems, bankName) {
    const items = (loanItems || []).filter(it => it && it.bank === bankName && ((Number(it.balance) || 0) > 0 || (Number(it.principal) || 0) > 0 || (Number(it.interest) || 0) > 0 || (Number(it.repay_day) || 0) > 0 || it.is_prepay));
    if (!items.length) {
        return `<span class="font-mono text-amber-700">${finFmtYuan(totalInterest)}</span>`;
    }
    const tipId = `lt_${++__finLoanTipSeq}`;
    const rowsHtml = items.map((it, idx) => {
        const bal = Number(it.balance) || 0;
        const p = Number(it.principal) || 0;
        const i = Number(it.interest) || 0;
        const day = Number(it.repay_day) || 0;
        const badges = [];
        if (day > 0) badges.push(`<span class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 font-medium">${day}日</span>`);
        else if (items.length > 1) badges.push(`<span class="px-1.5 py-0.5 rounded bg-gray-100 text-gray-500">第${idx + 1}笔</span>`);
        if (it.is_prepay) badges.push(`<span class="px-1.5 py-0.5 rounded bg-violet-50 text-violet-600 font-medium">提前还款</span>`);

        const metrics = [];
        if (bal > 0) metrics.push(`<span class="text-gray-500">余 <b class="font-mono text-gray-800">${escFin(finFmtWan(bal))}</b></span>`);
        if (p > 0) metrics.push(`<span class="text-gray-500">还本 <b class="font-mono text-gray-800">${finFmtYuan(p)}</b></span>`);
        metrics.push(`<span class="text-gray-500">利息 <b class="font-mono text-amber-700">${finFmtYuan(i)}</b></span>`);

        return `
        <div class="flex items-center justify-between gap-3 py-1 ${idx > 0 ? 'border-t border-gray-100' : ''}">
            ${badges.length ? `<div class="flex items-center gap-1 shrink-0">${badges.join('')}</div>` : ''}
            <div class="flex items-center gap-2.5 flex-wrap justify-end">${metrics.join('')}</div>
        </div>`;
    }).join('');

    __finLoanTips[tipId] = `
    <div class="relative bg-white border border-amber-200 rounded-xl shadow-lg px-3.5 py-2.5 text-xs text-gray-700 min-w-[220px]">
        <div class="flex items-center justify-between gap-4 pb-1.5 mb-1 border-b border-amber-100">
            <span class="font-semibold text-gray-800">🏦 ${escFin(bankName)}${items.length > 1 ? `<span class="ml-1 text-[11px] font-normal text-gray-400">(${items.length}笔)</span>` : ''}</span>
            <span class="font-mono font-bold text-amber-700">${finFmtYuan(totalInterest)}</span>
        </div>
        <div>${rowsHtml}</div>
        <span data-fin-loan-arrow class="absolute -bottom-1.5 -translate-x-1/2 w-3 h-3 rotate-45 bg-white border-r border-b border-amber-200"></span>
    </div>`;

    return `<span data-fin-loan-tip="${tipId}" class="inline-flex items-center font-mono text-amber-700 cursor-help border-b border-dashed border-amber-300 hover:text-amber-800 hover:border-amber-500 transition">${finFmtYuan(totalInterest)}</span>`;
}

function finCurrentMonthStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function finDisposeCharts() {
    finHideLoanPopover();
    __financeState.charts.forEach(c => {
        try { c.dispose(); } catch (_) {}
    });
    __financeState.charts = [];
}

function finToast(msg, type = 'success') {
    const el = document.createElement('div');
    const cls = type === 'error'
        ? 'bg-rose-600 text-white'
        : type === 'info'
            ? 'bg-gray-800 text-white'
            : 'bg-emerald-600 text-white';
    el.className = `fixed bottom-6 right-6 z-[70] px-4 py-2.5 rounded-xl shadow-lg text-sm font-medium transition-opacity duration-300 ${cls}`;
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; }, 2400);
    setTimeout(() => { el.remove(); }, 2800);
}

// ========== 主页面渲染 ==========
async function renderFinancePage() {
    finDisposeCharts();
    finResetLoanTips();
    const view = $('#view');
    const summary = await api('GET', `/api/finance/summary?year=${encodeURIComponent(__financeState.year)}`);
    if (summary.auto_synced_tennis) {
        const s = summary.auto_synced_tennis;
        finToast(`🎾 已自动同步 ${s.month} 网球陪练收入：${finFmtYuan(s.old_fee)} → ${finFmtYuan(s.new_fee)}`, 'info');
    }
    __financeState.lastSummary = summary;
    __financeState.year = summary.selected_year || __financeState.year;

    const years = summary.available_years || [__financeState.year];
    const yt = summary.year_totals || {};
    const at = summary.all_time_totals || {};
    const slots = summary.months_in_year || [];
    const yearlyList = summary.yearly_summary || [];

    // 默认快捷录入月份：优先选中当前年份里最新未录入且 <= 当前月的月份，否则当前月
    const defaultAddMonth = (() => {
        const curY = String(new Date().getFullYear());
        const curM = new Date().getMonth() + 1;
        if (__financeState.year === curY) {
            for (let m = curM; m >= 1; m--) {
                const slot = slots[m - 1];
                if (slot && !slot.has_record) return slot.month;
            }
            return finCurrentMonthStr();
        }
        const firstEmpty = slots.find(s => !s.has_record);
        return firstEmpty ? firstEmpty.month : `${__financeState.year}-12`;
    })();

    view.innerHTML = `
    <div class="space-y-5">
        <!-- 顶部标题与操作栏 -->
        <div class="flex flex-wrap items-start justify-between gap-4">
            <div>
                <div class="flex items-center gap-2.5">
                    <h1 class="text-2xl font-bold text-gray-800 flex items-center gap-2">💰 收支统计</h1>
                    <button id="finPrivacyBtn" type="button"
                        title="${__financeState.masked ? '当前已隐藏金额等隐私数据，点击恢复显示' : '点击隐藏金额等隐私数据（自动记忆状态）'}"
                        aria-label="${__financeState.masked ? '显示金额' : '隐藏金额'}"
                        class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border text-xs font-medium transition shadow-sm ${__financeState.masked ? 'bg-amber-50 border-amber-200 text-amber-700 hover:bg-amber-100' : 'bg-white border-gray-200 text-gray-500 hover:border-emerald-300 hover:text-emerald-600'}">
                        ${__financeState.masked ? `
                        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M17.94 17.94A10.94 10.94 0 0 1 12 20c-7 0-11-8-11-8a21.77 21.77 0 0 1 5.06-5.94"/>
                            <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a21.8 21.8 0 0 1-2.16 3.19"/>
                            <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/>
                            <line x1="2" y1="2" x2="22" y2="22"/>
                        </svg>
                        <span>已隐藏金额</span>
                        ` : `
                        <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                            <circle cx="12" cy="12" r="3"/>
                        </svg>
                        `}
                    </button>
                </div>
                <p class="text-sm text-gray-400 mt-1">月度 & 年度个人收支管理 · 网球陪练收入自动关联网球日志 · 独立导入导出</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                ${(typeof isRouteHidden !== 'function' || !isRouteHidden('other', 'mumu')) ? `
                <button id="finMumuSyncBtn" type="button" title="对比并按需同步木木记账月度日常消费" class="px-3.5 py-2 rounded-xl bg-white border border-gray-200 hover:border-emerald-300 hover:text-emerald-700 text-gray-700 text-sm font-medium transition shadow-sm flex items-center gap-1.5">
                    <span>📒</span><span>同步木木消费</span>
                </button>` : ''}
                <button id="finImportBtn" class="px-3.5 py-2 rounded-xl bg-white border border-gray-200 hover:border-emerald-300 hover:text-emerald-700 text-gray-700 text-sm font-medium transition shadow-sm flex items-center gap-1.5">
                    <span>📥</span><span>导入数据</span>
                </button>
                <div class="relative">
                    <button id="finExportBtn" class="px-3.5 py-2 rounded-xl bg-white border border-gray-200 hover:border-emerald-300 hover:text-emerald-700 text-gray-700 text-sm font-medium transition shadow-sm flex items-center gap-1.5">
                        <span>📤</span><span>导出数据</span><span class="text-xs text-gray-400">▾</span>
                    </button>
                    <div id="finExportMenu" class="hidden absolute right-0 mt-1.5 w-56 bg-white rounded-xl shadow-lg border border-gray-100 py-1.5 z-30">
                        <a href="/api/finance/export?format=json" class="flex flex-col px-4 py-2 hover:bg-emerald-50 transition">
                            <span class="text-sm font-medium text-gray-800">📦 导出 JSON 备份</span>
                            <span class="text-[11px] text-gray-400">用于公司 / 家里电脑无损导入同步</span>
                        </a>
                        <a href="/api/finance/export?format=csv" class="flex flex-col px-4 py-2 hover:bg-gray-50 transition border-t border-gray-50">
                            <span class="text-sm font-medium text-gray-800">📊 导出 CSV 表格</span>
                            <span class="text-[11px] text-gray-400">可用 Excel / WPS 直接打开查看</span>
                        </a>
                    </div>
                </div>
                <button id="finAddBtn" class="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-semibold transition shadow-sm flex items-center gap-1.5">
                    <span>＋</span><span>记一月收支</span>
                </button>
            </div>
        </div>

        <!-- 维度切换 & 年份选择（单行横向滑动 + 箭头） -->
        <div class="bg-white rounded-2xl border border-gray-100 px-4 py-3 flex items-center gap-3">
            <div class="inline-flex bg-gray-100 p-1 rounded-xl shrink-0">
                <button data-fin-tab="monthly" class="px-4 py-1.5 rounded-lg text-sm font-medium transition ${__financeState.tab === 'monthly' ? 'bg-white text-emerald-600 shadow-sm' : 'text-gray-500 hover:text-gray-800'}">
                    📅 月度统计
                </button>
                <button data-fin-tab="yearly" class="px-4 py-1.5 rounded-lg text-sm font-medium transition ${__financeState.tab === 'yearly' ? 'bg-white text-emerald-600 shadow-sm' : 'text-gray-500 hover:text-gray-800'}">
                    📊 年度统计
                </button>
            </div>

            ${__financeState.tab === 'monthly' ? `
            <div class="flex-1 min-w-0 flex items-center gap-1.5">
                <span class="text-xs text-gray-400 shrink-0 whitespace-nowrap mr-0.5">年份</span>
                <button id="finYearPrev" type="button" title="向左滑动查看更多年份" class="hidden w-7 h-7 rounded-lg border border-gray-200 bg-white hover:bg-emerald-50 hover:border-emerald-300 hover:text-emerald-600 text-gray-500 text-base leading-none shrink-0 items-center justify-center transition shadow-sm">‹</button>
                <div id="finYearTrack" class="flex-1 min-w-0 flex items-center gap-1.5 overflow-x-auto no-scrollbar scroll-smooth py-0.5">
                    ${years.map(y => `
                        <button data-fin-year="${escFin(y)}" class="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-xl text-sm font-medium transition ${y === __financeState.year ? 'bg-emerald-500 text-white shadow-sm' : 'bg-gray-50 text-gray-600 hover:bg-gray-100'}">${escFin(y)} 年</button>
                    `).join('')}
                </div>
                <button id="finYearNext" type="button" title="向右滑动查看更早年份" class="hidden w-7 h-7 rounded-lg border border-gray-200 bg-white hover:bg-emerald-50 hover:border-emerald-300 hover:text-emerald-600 text-gray-500 text-base leading-none shrink-0 items-center justify-center transition shadow-sm">›</button>
            </div>
            ` : `
            <div class="ml-auto text-xs text-gray-400 whitespace-nowrap">
                共收录 <span class="font-semibold text-gray-700">${yearlyList.length}</span> 个年份 · <span class="font-semibold text-gray-700">${summary.total_records || 0}</span> 个月份
            </div>
            `}
        </div>

        ${__financeState.tab === 'monthly'
            ? renderFinanceMonthlySection(summary, yt, slots)
            : renderFinanceYearlySection(summary, at, yearlyList)}
    </div>`;

    // 绑定通用按钮事件
    $('#finPrivacyBtn').onclick = () => {
        __financeState.masked = !__financeState.masked;
        finSavePrivacyMasked(__financeState.masked);
        renderFinancePage();
    };
    $('#finAddBtn').onclick = () => openFinanceMonthModal(defaultAddMonth);
    $('#finImportBtn').onclick = () => openFinanceImportModal();
    const mumuSyncBtn = $('#finMumuSyncBtn');
    if (mumuSyncBtn) mumuSyncBtn.onclick = () => openFinanceMumuSyncModal(__financeState.year);

    const exportBtn = $('#finExportBtn');
    const exportMenu = $('#finExportMenu');
    exportBtn.onclick = (e) => {
        e.stopPropagation();
        exportMenu.classList.toggle('hidden');
    };
    if (__financeState.docClickHandler) {
        document.removeEventListener('click', __financeState.docClickHandler);
    }
    __financeState.docClickHandler = (e) => {
        if (!exportMenu.contains(e.target) && e.target !== exportBtn) {
            exportMenu.classList.add('hidden');
        }
        const tagWrap = $('#finSalaryTagWrap');
        const tagPop = $('#finSalaryTagPopover');
        const tagBtn = $('#finSalaryTagBtn');
        if (tagWrap && tagPop && !tagWrap.contains(e.target)) {
            tagWrap.dataset.pinned = '0';
            tagPop.classList.add('hidden');
            if (tagBtn) tagBtn.classList.remove('border-teal-300', 'bg-teal-50', 'text-teal-600');
        }
    };
    document.addEventListener('click', __financeState.docClickHandler);
    exportMenu.onclick = () => exportMenu.classList.add('hidden');

    if (__financeState.resizeHandler) {
        window.removeEventListener('resize', __financeState.resizeHandler);
    }
    __financeState.resizeHandler = () => {
        __financeState.charts.forEach(c => { try { c.resize(); } catch (_) {} });
    };
    window.addEventListener('resize', __financeState.resizeHandler);

    $$('[data-fin-tab]').forEach(btn => {
        btn.onclick = () => {
            __financeState.tab = btn.dataset.finTab;
            renderFinancePage();
        };
    });

    if (__financeState.tab === 'monthly') {
        const yearTrack = $('#finYearTrack');
        const yearPrev = $('#finYearPrev');
        const yearNext = $('#finYearNext');
        const updateFinYearArrows = () => {
            if (!yearTrack || !yearPrev || !yearNext) return;
            const maxScroll = Math.max(0, yearTrack.scrollWidth - yearTrack.clientWidth);
            const canLeft = yearTrack.scrollLeft > 4;
            const canRight = yearTrack.scrollLeft < maxScroll - 4;
            yearPrev.classList.toggle('hidden', !canLeft);
            yearPrev.classList.toggle('flex', canLeft);
            yearNext.classList.toggle('hidden', !canRight);
            yearNext.classList.toggle('flex', canRight);
        };
        if (yearTrack) {
            if (__financeState.yearScrollLeft > 0) yearTrack.scrollLeft = __financeState.yearScrollLeft;
            const activeBtn = yearTrack.querySelector(`[data-fin-year="${CSS.escape(__financeState.year)}"]`);
            if (activeBtn) {
                const bl = activeBtn.offsetLeft, br = bl + activeBtn.offsetWidth;
                if (bl < yearTrack.scrollLeft || br > yearTrack.scrollLeft + yearTrack.clientWidth) {
                    activeBtn.scrollIntoView({ inline: 'nearest', block: 'nearest' });
                }
            }
            yearTrack.addEventListener('scroll', () => {
                __financeState.yearScrollLeft = yearTrack.scrollLeft;
                updateFinYearArrows();
            });
            yearTrack.addEventListener('wheel', (e) => {
                if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && yearTrack.scrollWidth > yearTrack.clientWidth) {
                    e.preventDefault();
                    yearTrack.scrollBy({ left: e.deltaY * 1.4, behavior: 'smooth' });
                }
            }, { passive: false });
            if (yearPrev) yearPrev.onclick = () => yearTrack.scrollBy({ left: -Math.max(220, Math.round(yearTrack.clientWidth * 0.7)), behavior: 'smooth' });
            if (yearNext) yearNext.onclick = () => yearTrack.scrollBy({ left: Math.max(220, Math.round(yearTrack.clientWidth * 0.7)), behavior: 'smooth' });
            requestAnimationFrame(updateFinYearArrows);
            if (__financeState.yearResizeHandler) window.removeEventListener('resize', __financeState.yearResizeHandler);
            __financeState.yearResizeHandler = updateFinYearArrows;
            window.addEventListener('resize', __financeState.yearResizeHandler);
        }
        $$('[data-fin-year]').forEach(btn => {
            btn.onclick = () => {
                if (yearTrack) __financeState.yearScrollLeft = yearTrack.scrollLeft;
                __financeState.year = btn.dataset.finYear;
                renderFinancePage();
            };
        });
        const toggleEmpty = $('#finToggleEmpty');
        if (toggleEmpty) {
            toggleEmpty.onchange = () => {
                __financeState.showEmptyMonths = toggleEmpty.checked;
                renderFinancePage();
            };
        }
        const deayeaAuditBtn = $('#finDeayeaAuditBtn');
        if (deayeaAuditBtn) {
            deayeaAuditBtn.onclick = () => openFinanceDeayeaSalaryAuditModal();
        }
        $$('[data-fin-edit]').forEach(btn => {
            btn.onclick = () => openFinanceMonthModal(btn.dataset.finEdit);
        });
        $$('[data-fin-del]').forEach(btn => {
            btn.onclick = async () => {
                const m = btn.dataset.finDel;
                if (!confirm(`确定删除 ${m} 的收支记录吗？删除后无法恢复。`)) return;
                try {
                    await api('DELETE', `/api/finance/records/${encodeURIComponent(m)}`);
                    finToast(`已删除 ${m} 收支记录`, 'info');
                    renderFinancePage();
                } catch (e) {
                    finToast('删除失败：' + e.message, 'error');
                }
            };
        });
        $$('[data-fin-sync-tennis]').forEach(btn => {
            btn.onclick = async () => {
                const m = btn.dataset.finSyncTennis;
                const slot = slots.find(s => s.month === m);
                if (!slot || !slot.record) return;
                const r = slot.record;
                try {
                    await api('PUT', `/api/finance/records/${encodeURIComponent(m)}`, {
                        month: m,
                        salary: r.salary,
                        salary_for_month: r.salary_for_month || '',
                        salary_pay_day: r.salary_pay_day || 0,
                        salary_tags: r.salary_tags || [],
                        salary_items: r.salary_items || [],
                        invest_tiantian: r.invest_tiantian,
                        invest_eastmoney: r.invest_eastmoney,
                        tennis_coach: slot.tennis_log_fee,
                        tennis_coach_override: false,
                        living_expense: r.living_expense,
                        loan_items: r.loan_items || [],
                        loan_spdb: r.loan_spdb || 0,
                        loan_cmb: r.loan_cmb || 0,
                        loan_interest: r.loan_interest,
                        note: r.note || '',
                    });
                    finToast(`已将 ${m} 陪练收入同步为 ${finFmtYuan(slot.tennis_log_fee)}`);
                    renderFinancePage();
                } catch (e) {
                    finToast('同步失败：' + e.message, 'error');
                }
            };
        });
        finBindLoanPopovers();
        initFinanceMonthlyCharts(slots, yt);
    } else {
        $$('[data-fin-open-year]').forEach(btn => {
            btn.onclick = () => {
                __financeState.year = btn.dataset.finOpenYear;
                __financeState.tab = 'monthly';
                renderFinancePage();
            };
        });
        const tagWrap = $('#finSalaryTagWrap');
        const tagBtn = $('#finSalaryTagBtn');
        const tagPop = $('#finSalaryTagPopover');
        if (tagWrap && tagBtn && tagPop) {
            let hideTimer = null;
            const showPop = () => {
                if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
                tagPop.classList.remove('hidden');
            };
            const scheduleHide = () => {
                if (tagWrap.dataset.pinned === '1') return;
                if (hideTimer) clearTimeout(hideTimer);
                hideTimer = setTimeout(() => {
                    if (tagWrap.dataset.pinned !== '1') tagPop.classList.add('hidden');
                }, 120);
            };
            tagWrap.addEventListener('mouseenter', showPop);
            tagWrap.addEventListener('mouseleave', scheduleHide);
            tagBtn.onclick = (e) => {
                e.stopPropagation();
                const willPin = tagWrap.dataset.pinned !== '1';
                tagWrap.dataset.pinned = willPin ? '1' : '0';
                tagBtn.classList.toggle('border-teal-300', willPin);
                tagBtn.classList.toggle('bg-teal-50', willPin);
                tagBtn.classList.toggle('text-teal-600', willPin);
                if (willPin) showPop();
                else tagPop.classList.add('hidden');
            };
            const deayeaTagBtn = $('#finDeayeaTagAuditBtn');
            if (deayeaTagBtn) {
                deayeaTagBtn.onclick = (e) => {
                    e.stopPropagation();
                    tagWrap.dataset.pinned = '0';
                    tagPop.classList.add('hidden');
                    tagBtn.classList.remove('border-teal-300', 'bg-teal-50', 'text-teal-600');
                    openFinanceDeayeaSalaryAuditModal();
                };
            }
        }
        initFinanceYearlyCharts(yearlyList);
    }
}

function renderFinanceMonthlySection(summary, yt, slots) {
    const y = summary.selected_year;
    const recordedCount = yt.recorded_months || 0;
    const displaySlots = __financeState.showEmptyMonths
        ? [...slots].reverse() // 最新月份在前，更符合日常查看习惯
        : [...slots].filter(s => s.has_record).reverse();

    return `
    <!-- 年度 KPI 卡片 -->
    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="flex items-center justify-between text-xs text-gray-400">
                <span>💚 ${escFin(y)} 年总收入</span>
                <span class="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-600 font-medium">已录 ${recordedCount}/12 月</span>
            </div>
            <div class="text-2xl font-bold text-emerald-600 mt-1.5">${finFmtYuan(yt.total_income)}</div>
            <div class="text-xs text-gray-400 mt-2 space-y-0.5">
                <div>工资 ${finFmtYuan(yt.salary)} · 陪练 ${finFmtTennisCell(yt.tennis_coach, finIsBeforeTennisStartYear(y))}</div>
                <div>投资 <span class="${finSignedColor(yt.invest_total)} font-medium">${finFmtInvestCell(yt.invest_total, finIsBeforeYear(y, FIN_INVEST_TIANTIAN_START_YEAR), '2019年起开始投资')}</span>（天天 ${finFmtInvestCell(yt.invest_tiantian, finIsBeforeYear(y, FIN_INVEST_TIANTIAN_START_YEAR), '2019年起开始天天基金投资')} / 东财 ${finFmtInvestCell(yt.invest_eastmoney, finIsBeforeYear(y, FIN_INVEST_EASTMONEY_START_YEAR), '2020年起开始东方财富投资')}）</div>
            </div>
        </div>

        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="text-xs text-gray-400">💸 ${escFin(y)} 年总支出</div>
            <div class="text-2xl font-bold text-rose-600 mt-1.5">${finFmtYuan(yt.total_expense)}</div>
            <div class="text-xs text-gray-400 mt-2 space-y-0.5">
                <div>日常消费 ${finFmtYuan(yt.living_expense)}</div>
                <div>银行贷款利息 <span class="text-amber-600 font-medium">${finFmtYuan(yt.loan_interest)}</span>（浦发 ${finFmtYuan(yt.loan_spdb)} / 招行 ${finFmtYuan(yt.loan_cmb)}）</div>
            </div>
        </div>

        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="flex items-center justify-between text-xs text-gray-400">
                <span>🏦 ${escFin(y)} 年净结余</span>
                <span class="px-2 py-0.5 rounded-full ${__financeState.masked ? 'bg-gray-100 text-gray-400' : ((yt.net_savings || 0) >= 0 ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600')} font-medium">储蓄率 ${finFmtPct(yt.savings_rate)}</span>
            </div>
            <div class="text-2xl font-bold ${finSignedColor(yt.net_savings)} mt-1.5">${finFmtYuan(yt.net_savings, true)}</div>
            <div class="text-xs text-gray-400 mt-2">
                月均净结余 <span class="font-medium ${finSignedColor(yt.avg_monthly_net)}">${finFmtYuan(yt.avg_monthly_net, true)}</span>
            </div>
        </div>

        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="text-xs text-gray-400">📈 ${escFin(y)} 年投资净盈亏</div>
            <div class="text-2xl font-bold ${finSignedColor(yt.invest_total)} mt-1.5">${finFmtInvestCell(yt.invest_total, finIsBeforeYear(y, FIN_INVEST_TIANTIAN_START_YEAR), '2019年起开始投资')}</div>
            <div class="text-xs text-gray-400 mt-2 space-y-0.5">
                <div>天天基金 <span class="font-medium ${finSignedColor(yt.invest_tiantian)}">${finFmtInvestCell(yt.invest_tiantian, finIsBeforeYear(y, FIN_INVEST_TIANTIAN_START_YEAR), '2019年起开始天天基金投资')}</span></div>
                <div>东方财富 <span class="font-medium ${finSignedColor(yt.invest_eastmoney)}">${finFmtInvestCell(yt.invest_eastmoney, finIsBeforeYear(y, FIN_INVEST_EASTMONEY_START_YEAR), '2020年起开始东方财富投资')}</span></div>
            </div>
        </div>
    </div>

    <!-- 图表区 -->
    <div class="bg-white rounded-2xl border border-gray-100 p-5">
        <div class="flex items-center justify-between mb-3">
            <h2 class="text-sm font-bold text-gray-800">📈 ${escFin(y)} 年月度收支与结余趋势</h2>
            <span class="text-xs text-gray-400">点击柱状图中的任意月份可直接录入 / 编辑</span>
        </div>
        <div id="finMonthlyTrendChart" style="height:280px;"></div>
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="flex items-center justify-between mb-3">
                <h2 class="text-sm font-bold text-gray-800">📊 投资账户月度盈亏（天天基金 vs 东方财富）</h2>
                <span class="text-xs text-gray-400">支持正负双向展示</span>
            </div>
            <div id="finInvestChart" style="height:250px;"></div>
        </div>
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="flex items-center justify-between mb-3">
                <h2 class="text-sm font-bold text-gray-800">🧩 ${escFin(y)} 年收支分项构成</h2>
                <span class="text-xs text-gray-400">各收入与支出项金额对比</span>
            </div>
            <div id="finBreakdownChart" style="height:250px;"></div>
        </div>
    </div>

    <!-- 月度明细表 -->
    <div class="bg-white rounded-2xl border border-gray-100 overflow-hidden">
        <div class="px-5 py-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-3">
            <div>
                <h2 class="text-sm font-bold text-gray-800">📋 ${escFin(y)} 年月度明细</h2>
                <p class="text-xs text-gray-400 mt-0.5">支持按月录入、编辑或删除；未录入月份可直接一键补录并自动填充网球陪练收入</p>
            </div>
            <label class="inline-flex items-center gap-2 text-xs text-gray-500 cursor-pointer select-none">
                <input id="finToggleEmpty" type="checkbox" class="rounded text-emerald-500 focus:ring-emerald-400" ${__financeState.showEmptyMonths ? 'checked' : ''}>
                <span>显示全年 12 个月（含未录入）</span>
            </label>
        </div>

        <div class="overflow-x-auto">
            <table class="w-full text-sm text-left border-separate border-spacing-0">
                <thead class="bg-gray-50 text-xs text-gray-500">
                    <tr>
                        <th rowspan="2" class="sticky left-0 z-20 bg-gray-50 w-[1%] px-3 py-2.5 font-semibold whitespace-nowrap align-middle border-b border-gray-100 shadow-[2px_0_6px_-2px_rgba(0,0,0,0.06)]">月份</th>
                        <th colspan="2" class="px-3 pt-2.5 pb-1 font-semibold text-center whitespace-nowrap bg-emerald-50/40 text-emerald-700 border-b border-emerald-100/80">工资收入</th>
                        <th colspan="2" class="px-3 pt-2.5 pb-1 font-semibold text-center whitespace-nowrap bg-indigo-50/50 text-indigo-700 border-b border-indigo-100/80">投资收入</th>
                        <th rowspan="2" class="px-3 py-2.5 font-semibold text-right whitespace-nowrap align-middle border-b border-gray-100">网球陪练</th>
                        <th rowspan="2" class="px-3 py-2.5 font-semibold text-right whitespace-nowrap align-middle bg-emerald-50/40 text-emerald-700 border-b border-gray-100">总收入</th>
                        <th rowspan="2" class="px-3 py-2.5 font-semibold text-right whitespace-nowrap align-middle border-b border-gray-100">日常支出</th>
                        <th colspan="2" class="px-3 pt-2.5 pb-1 font-semibold text-center whitespace-nowrap bg-amber-50/60 text-amber-700 border-b border-amber-100/80">银行贷款利息</th>
                        <th rowspan="2" class="px-3 py-2.5 font-semibold text-right whitespace-nowrap align-middle bg-rose-50/40 text-rose-700 border-b border-gray-100">总支出</th>
                        <th rowspan="2" class="px-3 py-2.5 font-semibold text-right whitespace-nowrap align-middle border-b border-gray-100">月结余</th>
                        <th rowspan="2" class="px-3 py-2.5 font-semibold whitespace-nowrap align-middle border-b border-gray-100">备注</th>
                        <th rowspan="2" class="sticky right-0 z-20 bg-gray-50 px-4 py-2.5 font-semibold text-right whitespace-nowrap align-middle border-b border-gray-100 shadow-[-2px_0_6px_-2px_rgba(0,0,0,0.06)]">操作</th>
                    </tr>
                    <tr class="text-[11px] text-gray-400">
                        <th class="px-3 py-1.5 font-medium text-right whitespace-nowrap bg-emerald-50/20 border-b border-gray-100">金额</th>
                        <th class="px-3 py-1.5 font-medium text-center whitespace-nowrap bg-emerald-50/20 border-b border-gray-100">
                            <span class="inline-flex items-center gap-1">
                                <span>对应年月</span>
                                <button type="button" id="finDeayeaAuditBtn" title="核对 deayea 工资发放进度" aria-label="核对 deayea 工资发放进度"
                                    class="inline-flex items-center justify-center w-4 h-4 rounded-full text-gray-300 hover:text-emerald-600 hover:bg-emerald-100/70 transition cursor-pointer">
                                    <svg class="w-3 h-3" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                        <circle cx="8" cy="8" r="6.5"/>
                                        <path d="M5.4 8.2l1.7 1.7 3.5-3.6"/>
                                    </svg>
                                </button>
                            </span>
                        </th>
                        <th class="px-3 py-1.5 font-medium text-right whitespace-nowrap bg-indigo-50/30 border-b border-gray-100">天天基金</th>
                        <th class="px-3 py-1.5 font-medium text-right whitespace-nowrap bg-indigo-50/30 border-b border-gray-100">东方财富</th>
                        <th class="px-3 py-1.5 font-medium text-right whitespace-nowrap bg-amber-50/30 border-b border-gray-100">浦发银行</th>
                        <th class="px-3 py-1.5 font-medium text-right whitespace-nowrap bg-amber-50/30 border-b border-gray-100">招商银行</th>
                    </tr>
                </thead>
                <tbody class="divide-y divide-gray-100">
                    ${displaySlots.length === 0 ? `
                    <tr>
                        <td colspan="14" class="px-6 py-12 text-center text-gray-400">
                            ${escFin(y)} 年暂未录入任何月度收支记录，点击右上角「＋ 记一月收支」开始记录吧
                        </td>
                    </tr>` : displaySlots.map(slot => {
                        if (!slot.has_record) {
                            const hasTennis = (slot.tennis_log_fee || 0) > 0;
                            return `
                            <tr class="group hover:bg-gray-50 transition text-gray-400">
                                <td class="sticky left-0 z-10 bg-white group-hover:bg-gray-50 px-3 py-3 font-medium text-gray-600 whitespace-nowrap border-b border-gray-100 shadow-[2px_0_6px_-2px_rgba(0,0,0,0.06)]">
                                    <button data-fin-edit="${escFin(slot.month)}" class="hover:text-emerald-600 transition text-left" title="点击录入 ${escFin(slot.month)} 收支">${escFin(slot.month)}</button>
                                </td>
                                <td colspan="4" class="px-3 py-3 text-xs text-gray-300 border-b border-gray-100">未录入</td>
                                <td class="px-3 py-3 text-right whitespace-nowrap border-b border-gray-100">
                                    ${hasTennis ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-amber-50 text-amber-700" title="来自网球日志，录入时将自动填充">🎾 ${finFmtYuan(slot.tennis_log_fee)}</span>` : '<span class="text-gray-300">-</span>'}
                                </td>
                                <td class="px-3 py-3 text-right bg-emerald-50/20 text-gray-300 border-b border-gray-100">-</td>
                                <td colspan="3" class="px-3 py-3 text-right text-gray-300 border-b border-gray-100">-</td>
                                <td class="px-3 py-3 text-right bg-rose-50/20 text-gray-300 border-b border-gray-100">-</td>
                                <td class="px-3 py-3 text-right text-gray-300 border-b border-gray-100">-</td>
                                <td class="px-3 py-3 text-xs text-gray-300 border-b border-gray-100"></td>
                                <td class="sticky right-0 z-10 bg-white group-hover:bg-gray-50 px-4 py-3 text-right whitespace-nowrap border-b border-gray-100 shadow-[-2px_0_6px_-2px_rgba(0,0,0,0.06)]">
                                    <button data-fin-edit="${escFin(slot.month)}" title="录入 ${escFin(slot.month)} 收支" class="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-500 text-emerald-700 hover:text-white text-xs font-medium transition">＋ 录入</button>
                                </td>
                            </tr>`;
                        }
                        const r = slot.record;
                        const tennisDiff = Math.abs((slot.tennis_log_fee || 0) - (r.tennis_coach || 0)) >= 0.01 && (slot.tennis_log_fee || 0) > 0;
                        const payDayText = finRenderSalaryPayDayLabel(r);
                        return `
                        <tr class="group hover:bg-gray-50 transition">
                            <td class="sticky left-0 z-10 bg-white group-hover:bg-gray-50 px-3 py-3 whitespace-nowrap border-b border-gray-100 shadow-[2px_0_6px_-2px_rgba(0,0,0,0.06)]">
                                <button data-fin-edit="${escFin(r.month)}" class="text-left group/m" title="点击编辑 ${escFin(r.month)} 收支">
                                    <div class="font-semibold text-gray-800 group-hover/m:text-emerald-600 transition">${escFin(r.month)}</div>
                                    ${payDayText ? `<div class="text-[11px] text-gray-400 font-normal mt-0.5">${escFin(payDayText)}</div>` : ''}
                                </button>
                            </td>
                            <td class="px-3 py-3 text-right whitespace-nowrap border-b border-gray-100">${finRenderSalaryCell(r)}</td>
                            <td class="px-3 py-3 text-center whitespace-nowrap border-b border-gray-100">${finRenderSalaryMonthsCell(r)}</td>
                            <td class="px-3 py-3 text-right font-mono whitespace-nowrap border-b border-gray-100 ${finSignedColor(r.invest_tiantian)}">${finFmtInvestCell(r.invest_tiantian, finIsBeforeMonth(r.month, FIN_INVEST_TIANTIAN_START_MONTH), '2019年10月起开始天天基金投资')}</td>
                            <td class="px-3 py-3 text-right font-mono whitespace-nowrap border-b border-gray-100 ${finSignedColor(r.invest_eastmoney)}">${finFmtInvestCell(r.invest_eastmoney, finIsBeforeYear(r.month, FIN_INVEST_EASTMONEY_START_YEAR), '2020年起开始东方财富投资')}</td>
                            <td class="px-3 py-3 text-right whitespace-nowrap border-b border-gray-100">
                                <div class="font-mono text-gray-700">${finFmtTennisCell(r.tennis_coach, finIsBeforeTennisStartMonth(r.month))}</div>
                                ${r.tennis_coach_override
                                    ? `<div class="text-[10px] text-amber-600" title="已手动修改（网球日志为 ${finFmtYuan(slot.tennis_log_fee)}）">手动修改</div>`
                                    : (tennisDiff ? `<button data-fin-sync-tennis="${escFin(r.month)}" class="text-[10px] text-blue-600 hover:underline" title="点击同步网球日志最新值">日志 ${finFmtYuan(slot.tennis_log_fee)} ↻</button>` : '')}
                            </td>
                            <td class="px-3 py-3 text-right font-mono font-semibold text-emerald-700 bg-emerald-50/40 whitespace-nowrap border-b border-gray-100">${finFmtYuan(r.total_income)}</td>
                            <td class="px-3 py-3 text-right font-mono text-gray-700 whitespace-nowrap border-b border-gray-100">${finFmtYuan(r.living_expense)}</td>
                            <td class="px-3 py-3 text-right whitespace-nowrap border-b border-gray-100">${finRenderBankLoanCell(r.loan_spdb, r.loan_items, '浦发银行')}</td>
                            <td class="px-3 py-3 text-right whitespace-nowrap border-b border-gray-100">${finRenderBankLoanCell(r.loan_cmb, r.loan_items, '招商银行')}</td>
                            <td class="px-3 py-3 text-right font-mono font-semibold text-rose-700 bg-rose-50/40 whitespace-nowrap border-b border-gray-100">${finFmtYuan(r.total_expense)}</td>
                            <td class="px-3 py-3 text-right font-mono font-bold whitespace-nowrap border-b border-gray-100 ${finSignedColor(r.net_savings)}">${finFmtYuan(r.net_savings, true)}</td>
                            <td class="px-3 py-3 text-xs text-gray-500 max-w-[180px] truncate border-b border-gray-100" title="${escFin(finFmtNote(r.note))}">${escFin(finFmtNote(r.note))}</td>
                            <td class="sticky right-0 z-10 bg-white group-hover:bg-gray-50 px-4 py-3 text-right whitespace-nowrap space-x-1 border-b border-gray-100 shadow-[-2px_0_6px_-2px_rgba(0,0,0,0.06)]">
                                <button data-fin-edit="${escFin(r.month)}" title="编辑 ${escFin(r.month)} 收支" class="px-2.5 py-1 rounded-lg bg-gray-100 hover:bg-emerald-500 hover:text-white text-gray-700 text-xs font-medium transition">编辑</button>
                                <button data-fin-del="${escFin(r.month)}" title="删除 ${escFin(r.month)} 收支" class="px-2 py-1 rounded-lg hover:bg-rose-50 text-gray-400 hover:text-rose-600 text-xs transition">删除</button>
                            </td>
                        </tr>`;
                    }).join('')}
                </tbody>
                ${recordedCount > 0 ? `
                <tfoot class="bg-gray-50 font-semibold text-gray-800">
                    <tr>
                        <td class="sticky left-0 z-10 bg-gray-50 px-3 py-2.5 whitespace-nowrap border-t-2 border-gray-200 shadow-[2px_0_6px_-2px_rgba(0,0,0,0.06)]">
                            <div class="leading-tight">合计</div>
                            <div class="text-[10px] text-gray-400 font-normal">共${recordedCount}月</div>
                        </td>
                        <td class="px-3 py-3 text-right font-mono whitespace-nowrap border-t-2 border-gray-200">${finFmtYuan(yt.salary)}</td>
                        <td class="px-3 py-3 text-center text-gray-300 border-t-2 border-gray-200">-</td>
                        <td class="px-3 py-3 text-right font-mono whitespace-nowrap border-t-2 border-gray-200 ${finSignedColor(yt.invest_tiantian)}">${finFmtInvestCell(yt.invest_tiantian, finIsBeforeYear(y, FIN_INVEST_TIANTIAN_START_YEAR), '2019年起开始天天基金投资')}</td>
                        <td class="px-3 py-3 text-right font-mono whitespace-nowrap border-t-2 border-gray-200 ${finSignedColor(yt.invest_eastmoney)}">${finFmtInvestCell(yt.invest_eastmoney, finIsBeforeYear(y, FIN_INVEST_EASTMONEY_START_YEAR), '2020年起开始东方财富投资')}</td>
                        <td class="px-3 py-3 text-right font-mono whitespace-nowrap border-t-2 border-gray-200">${finFmtTennisCell(yt.tennis_coach, finIsBeforeTennisStartYear(y))}</td>
                        <td class="px-3 py-3 text-right font-mono text-emerald-700 bg-emerald-50/60 whitespace-nowrap border-t-2 border-gray-200">${finFmtYuan(yt.total_income)}</td>
                        <td class="px-3 py-3 text-right font-mono whitespace-nowrap border-t-2 border-gray-200">${finFmtYuan(yt.living_expense)}</td>
                        <td class="px-3 py-3 text-right font-mono text-amber-700 whitespace-nowrap border-t-2 border-gray-200">${finFmtYuan(yt.loan_spdb)}</td>
                        <td class="px-3 py-3 text-right font-mono text-amber-700 whitespace-nowrap border-t-2 border-gray-200">${finFmtYuan(yt.loan_cmb)}</td>
                        <td class="px-3 py-3 text-right font-mono text-rose-700 bg-rose-50/60 whitespace-nowrap border-t-2 border-gray-200">${finFmtYuan(yt.total_expense)}</td>
                        <td class="px-3 py-3 text-right font-mono font-bold whitespace-nowrap border-t-2 border-gray-200 ${finSignedColor(yt.net_savings)}">${finFmtYuan(yt.net_savings, true)}</td>
                        <td class="px-3 py-3 text-right text-xs text-gray-500 whitespace-nowrap border-t-2 border-gray-200">储蓄率 ${finFmtPct(yt.savings_rate)}</td>
                        <td class="sticky right-0 z-10 bg-gray-50 px-4 py-3 border-t-2 border-gray-200 shadow-[-2px_0_6px_-2px_rgba(0,0,0,0.06)]"></td>
                    </tr>
                    <tr class="text-xs text-gray-500 font-normal">
                        <td class="sticky left-0 z-10 bg-gray-50 px-3 py-2 whitespace-nowrap border-t border-gray-100 shadow-[2px_0_6px_-2px_rgba(0,0,0,0.06)]" title="按已录 ${recordedCount} 个月计算月均">月均</td>
                        <td class="px-3 py-2 text-right font-mono whitespace-nowrap border-t border-gray-100">${finFmtYuan((yt.salary || 0) / recordedCount)}</td>
                        <td class="px-3 py-2 text-center text-gray-300 border-t border-gray-100">-</td>
                        <td class="px-3 py-2 text-right font-mono whitespace-nowrap border-t border-gray-100">${finFmtInvestCell((yt.invest_tiantian || 0) / recordedCount, finIsBeforeYear(y, FIN_INVEST_TIANTIAN_START_YEAR), '2019年起开始天天基金投资')}</td>
                        <td class="px-3 py-2 text-right font-mono whitespace-nowrap border-t border-gray-100">${finFmtInvestCell((yt.invest_eastmoney || 0) / recordedCount, finIsBeforeYear(y, FIN_INVEST_EASTMONEY_START_YEAR), '2020年起开始东方财富投资')}</td>
                        <td class="px-3 py-2 text-right font-mono whitespace-nowrap border-t border-gray-100">${finFmtTennisCell((yt.tennis_coach || 0) / recordedCount, finIsBeforeTennisStartYear(y))}</td>
                        <td class="px-3 py-2 text-right font-mono whitespace-nowrap border-t border-gray-100">${finFmtYuan(yt.avg_monthly_income)}</td>
                        <td class="px-3 py-2 text-right font-mono whitespace-nowrap border-t border-gray-100">${finFmtYuan((yt.living_expense || 0) / recordedCount)}</td>
                        <td class="px-3 py-2 text-right font-mono whitespace-nowrap border-t border-gray-100">${finFmtYuan((yt.loan_spdb || 0) / recordedCount)}</td>
                        <td class="px-3 py-2 text-right font-mono whitespace-nowrap border-t border-gray-100">${finFmtYuan((yt.loan_cmb || 0) / recordedCount)}</td>
                        <td class="px-3 py-2 text-right font-mono whitespace-nowrap border-t border-gray-100">${finFmtYuan(yt.avg_monthly_expense)}</td>
                        <td class="px-3 py-2 text-right font-mono whitespace-nowrap border-t border-gray-100 ${finSignedColor(yt.avg_monthly_net)}">${finFmtYuan(yt.avg_monthly_net, true)}</td>
                        <td class="border-t border-gray-100"></td>
                        <td class="sticky right-0 z-10 bg-gray-50 border-t border-gray-100 shadow-[-2px_0_6px_-2px_rgba(0,0,0,0.06)]"></td>
                    </tr>
                </tfoot>` : ''}
            </table>
        </div>
    </div>`;
}

function finRenderSalaryByTagPopover(at) {
    const list = Array.isArray(at?.salary_by_tag) ? at.salary_by_tag.filter(x => Math.abs(Number(x?.amount || 0)) >= 0.005) : [];
    if (list.length === 0) return '';
    const totalSalary = Number(at?.salary || 0);
    return `
    <div id="finSalaryTagWrap" data-pinned="0" class="relative inline-flex items-center">
        <button type="button" id="finSalaryTagBtn"
            title="悬停或点击查看按公司标签细分的工资总额"
            aria-label="查看按公司标签细分工资总额"
            class="w-5 h-5 rounded-full border border-gray-200 bg-gray-50 text-gray-400 hover:border-teal-300 hover:bg-teal-50 hover:text-teal-600 flex items-center justify-center transition focus:outline-none">
            <svg class="w-3.5 h-3.5" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
                <circle cx="10" cy="10" r="8"/>
                <path d="M10 9v5" stroke-linecap="round"/>
                <circle cx="10" cy="6.2" r="0.95" fill="currentColor" stroke="none"/>
            </svg>
        </button>
        <div id="finSalaryTagPopover" class="hidden absolute left-0 top-full pt-2 z-40">
            <div class="w-72 sm:w-80 bg-white rounded-2xl shadow-xl border border-gray-100 p-4">
                <div class="flex items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-gray-100">
                    <span class="text-xs font-bold text-gray-800">🏢 按公司标签细分（工资）</span>
                    <span class="text-[11px] font-mono font-semibold text-emerald-600">${finFmtYuan(totalSalary)}</span>
                </div>
                <div class="space-y-2.5">
                    ${list.map(it => {
                        const isUntagged = !it.tag;
                        const label = isUntagged ? '未标记' : it.tag;
                        const pctNum = totalSalary > 0 ? Math.max(0, Math.min(100, (Number(it.amount || 0) / totalSalary) * 100)) : 0;
                        const pct = finFmtPct(pctNum);
                        const rangeText = it.first_month
                            ? (it.last_month && it.last_month !== it.first_month ? `${it.first_month} ~ ${it.last_month}` : it.first_month)
                            : '';
                        const badgeCls = isUntagged
                            ? 'bg-gray-100 text-gray-500 border border-gray-200/80'
                            : 'bg-teal-50 text-teal-700 border border-teal-100';
                        const barCls = isUntagged ? 'bg-gray-300' : 'bg-teal-400';
                        const isDeayea = !isUntagged && String(it.tag || '').trim().toLowerCase() === 'deayea';
                        return `
                        <div class="space-y-1">
                            <div class="flex items-center justify-between gap-2 text-xs">
                                <span class="inline-flex items-center gap-1.5 min-w-0">
                                    <span class="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium truncate ${badgeCls}">${escFin(label)}</span>
                                    ${isDeayea ? `<button type="button" id="finDeayeaTagAuditBtn" title="查看 deayea 工资发放与欠发核对表" class="text-[10px] text-gray-400 hover:text-emerald-600 hover:underline shrink-0 cursor-pointer">核对</button>` : ''}
                                </span>
                                <span class="font-mono font-semibold text-gray-800 shrink-0">${finFmtYuan(it.amount)}</span>
                            </div>
                            <div class="flex items-center justify-between gap-2 text-[10px] text-gray-400">
                                <span class="font-mono">${escFin(rangeText || '-')}</span>
                                <span class="shrink-0">${it.count || 0}笔 · ${pct}</span>
                            </div>
                            <div class="h-1 bg-gray-100 rounded-full overflow-hidden">
                                <div class="h-full rounded-full ${barCls}" style="width:${__financeState.masked ? '0%' : pctNum.toFixed(2) + '%'}"></div>
                            </div>
                        </div>`;
                    }).join('')}
                </div>
            </div>
        </div>
    </div>`;
}

function renderFinanceYearlySection(summary, at, yearlyList) {
    return `
    <!-- 全周期累计 KPI -->
    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="text-xs text-gray-400">💚 历史累计总收入</div>
            <div class="mt-1.5 flex items-center gap-2">
                <div class="text-2xl font-bold text-emerald-600">${finFmtYuan(at.total_income)}</div>
                ${finRenderSalaryByTagPopover(at)}
            </div>
            <div class="text-xs text-gray-400 mt-2">
                工资 ${finFmtYuan(at.salary)} · 陪练 ${finFmtYuan(at.tennis_coach)}
            </div>
        </div>
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="text-xs text-gray-400">💸 历史累计总支出</div>
            <div class="text-2xl font-bold text-rose-600 mt-1.5">${finFmtYuan(at.total_expense)}</div>
            <div class="text-xs text-gray-400 mt-2">
                日常 ${finFmtYuan(at.living_expense)} · 利息 ${finFmtYuan(at.loan_interest)}（浦发 ${finFmtYuan(at.loan_spdb)} / 招行 ${finFmtYuan(at.loan_cmb)}）
            </div>
        </div>
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="flex items-center justify-between text-xs text-gray-400">
                <span>🏦 历史累计净结余</span>
                <span class="px-2 py-0.5 rounded-full ${__financeState.masked ? 'bg-gray-100 text-gray-400' : 'bg-emerald-50 text-emerald-600'} font-medium">储蓄率 ${finFmtPct(at.savings_rate)}</span>
            </div>
            <div class="text-2xl font-bold ${finSignedColor(at.net_savings)} mt-1.5">${finFmtYuan(at.net_savings, true)}</div>
            <div class="text-xs text-gray-400 mt-2">
                月均结余 ${finFmtYuan(at.avg_monthly_net, true)}（共 ${at.recorded_months || 0} 月）
            </div>
        </div>
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="text-xs text-gray-400">📈 历史累计投资盈亏</div>
            <div class="text-2xl font-bold ${finSignedColor(at.invest_total)} mt-1.5">${finFmtYuan(at.invest_total, true)}</div>
            <div class="text-xs text-gray-400 mt-2">
                天天 ${finFmtYuan(at.invest_tiantian, true)} · 东财 ${finFmtYuan(at.invest_eastmoney, true)}
            </div>
        </div>
    </div>

    ${yearlyList.length === 0 ? `
    <div class="bg-white rounded-2xl border border-gray-100 p-16 text-center text-gray-400">
        暂无历史收支记录，点击右上角「＋ 记一月收支」或「📥 导入数据」开始使用
    </div>` : `
    <!-- 历年对比图表 -->
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <h2 class="text-sm font-bold text-gray-800 mb-3">📊 历年收支与结余对比</h2>
            <div id="finYearlyBarChart" style="height:280px;"></div>
        </div>
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <h2 class="text-sm font-bold text-gray-800 mb-3">🧩 历年各收入/支出构成对比</h2>
            <div id="finYearlySourceChart" style="height:280px;"></div>
        </div>
    </div>

    <!-- 年度汇总明细表 -->
    <div class="bg-white rounded-2xl border border-gray-100 overflow-hidden">
        <div class="px-5 py-4 border-b border-gray-100">
            <h2 class="text-sm font-bold text-gray-800">📋 年度收支汇总表</h2>
            <p class="text-xs text-gray-400 mt-0.5">点击年份可快速跳转查看该年的月度明细</p>
        </div>
        <div class="overflow-x-auto">
            <table class="w-full text-sm text-left border-separate border-spacing-0">
                <thead class="bg-gray-50 text-xs text-gray-500">
                    <tr>
                        <th rowspan="2" class="sticky left-0 z-20 bg-gray-50 px-4 py-2.5 font-semibold whitespace-nowrap align-middle border-b border-gray-100 shadow-[2px_0_6px_-2px_rgba(0,0,0,0.06)]">年份</th>
                        <th rowspan="2" class="px-3 py-2.5 font-semibold text-center whitespace-nowrap align-middle">已录月数</th>
                        <th rowspan="2" class="px-3 py-2.5 font-semibold text-right whitespace-nowrap align-middle">工资收入</th>
                        <th colspan="3" class="px-3 pt-2.5 pb-1 font-semibold text-center whitespace-nowrap bg-indigo-50/50 text-indigo-700 border-b border-indigo-100/80">投资收入</th>
                        <th rowspan="2" class="px-3 py-2.5 font-semibold text-right whitespace-nowrap align-middle">网球陪练</th>
                        <th rowspan="2" class="px-3 py-2.5 font-semibold text-right whitespace-nowrap align-middle bg-emerald-50/40 text-emerald-700">年度收入</th>
                        <th rowspan="2" class="px-3 py-2.5 font-semibold text-right whitespace-nowrap align-middle">日常支出</th>
                        <th colspan="3" class="px-3 pt-2.5 pb-1 font-semibold text-center whitespace-nowrap bg-amber-50/60 text-amber-700 border-b border-amber-100/80">银行贷款利息</th>
                        <th rowspan="2" class="px-3 py-2.5 font-semibold text-right whitespace-nowrap align-middle bg-rose-50/40 text-rose-700">年度支出</th>
                        <th rowspan="2" class="px-3 py-2.5 font-semibold text-right whitespace-nowrap align-middle">年度结余</th>
                        <th rowspan="2" class="px-4 py-2.5 font-semibold text-right whitespace-nowrap align-middle">储蓄率</th>
                    </tr>
                    <tr class="text-[11px] text-gray-400">
                        <th class="px-3 py-1.5 font-medium text-right whitespace-nowrap bg-indigo-50/30">天天基金</th>
                        <th class="px-3 py-1.5 font-medium text-right whitespace-nowrap bg-indigo-50/30">东方财富</th>
                        <th class="px-3 py-1.5 font-medium text-right whitespace-nowrap bg-indigo-50/30 text-indigo-600">合计</th>
                        <th class="px-3 py-1.5 font-medium text-right whitespace-nowrap bg-amber-50/30">浦发银行</th>
                        <th class="px-3 py-1.5 font-medium text-right whitespace-nowrap bg-amber-50/30">招商银行</th>
                        <th class="px-3 py-1.5 font-medium text-right whitespace-nowrap bg-amber-50/30 text-amber-700">合计</th>
                    </tr>
                </thead>
                <tbody class="divide-y divide-gray-100">
                    ${yearlyList.map(y => `
                    <tr class="group hover:bg-gray-50 transition">
                        <td class="sticky left-0 z-10 bg-white group-hover:bg-gray-50 px-4 py-3 whitespace-nowrap border-b border-gray-100 shadow-[2px_0_6px_-2px_rgba(0,0,0,0.06)]">
                            <button data-fin-open-year="${escFin(y.year)}" class="font-bold text-emerald-600 hover:underline">${escFin(y.year)} 年 →</button>
                        </td>
                        <td class="px-3 py-3 text-center text-gray-500 whitespace-nowrap">${y.recorded_months} / 12</td>
                        <td class="px-3 py-3 text-right font-mono text-gray-700 whitespace-nowrap">${finFmtYuan(y.salary)}</td>
                        <td class="px-3 py-3 text-right font-mono whitespace-nowrap ${finSignedColor(y.invest_tiantian)}">${finFmtInvestCell(y.invest_tiantian, finIsBeforeYear(y.year, FIN_INVEST_TIANTIAN_START_YEAR), '2019年起开始天天基金投资')}</td>
                        <td class="px-3 py-3 text-right font-mono whitespace-nowrap ${finSignedColor(y.invest_eastmoney)}">${finFmtInvestCell(y.invest_eastmoney, finIsBeforeYear(y.year, FIN_INVEST_EASTMONEY_START_YEAR), '2020年起开始东方财富投资')}</td>
                        <td class="px-3 py-3 text-right font-mono font-medium whitespace-nowrap ${finSignedColor(y.invest_total)}">${finFmtInvestCell(y.invest_total, finIsBeforeYear(y.year, FIN_INVEST_TIANTIAN_START_YEAR), '2019年起开始投资')}</td>
                        <td class="px-3 py-3 text-right font-mono text-gray-700 whitespace-nowrap">${finFmtTennisCell(y.tennis_coach, finIsBeforeTennisStartYear(y.year))}</td>
                        <td class="px-3 py-3 text-right font-mono font-semibold text-emerald-700 bg-emerald-50/40 whitespace-nowrap">${finFmtYuan(y.total_income)}</td>
                        <td class="px-3 py-3 text-right font-mono text-gray-700 whitespace-nowrap">${finFmtYuan(y.living_expense)}</td>
                        <td class="px-3 py-3 text-right font-mono text-amber-700 whitespace-nowrap">${finFmtYuan(y.loan_spdb)}</td>
                        <td class="px-3 py-3 text-right font-mono text-amber-700 whitespace-nowrap">${finFmtYuan(y.loan_cmb)}</td>
                        <td class="px-3 py-3 text-right font-mono font-medium text-amber-700 whitespace-nowrap">${finFmtYuan(y.loan_interest)}</td>
                        <td class="px-3 py-3 text-right font-mono font-semibold text-rose-700 bg-rose-50/40 whitespace-nowrap">${finFmtYuan(y.total_expense)}</td>
                        <td class="px-3 py-3 text-right font-mono font-bold whitespace-nowrap ${finSignedColor(y.net_savings)}">${finFmtYuan(y.net_savings, true)}</td>
                        <td class="px-4 py-3 text-right font-mono text-gray-600 whitespace-nowrap">${finFmtPct(y.savings_rate)}</td>
                    </tr>`).join('')}
                </tbody>
                <tfoot class="bg-gray-50 border-t-2 border-gray-200 font-semibold text-gray-800">
                    <tr>
                        <td class="sticky left-0 z-10 bg-gray-50 px-4 py-3 whitespace-nowrap border-t-2 border-gray-200 shadow-[2px_0_6px_-2px_rgba(0,0,0,0.06)]">全部累计</td>
                        <td class="px-3 py-3 text-center whitespace-nowrap">${at.recorded_months || 0} 月</td>
                        <td class="px-3 py-3 text-right font-mono whitespace-nowrap">${finFmtYuan(at.salary)}</td>
                        <td class="px-3 py-3 text-right font-mono whitespace-nowrap ${finSignedColor(at.invest_tiantian)}">${finFmtYuan(at.invest_tiantian, true)}</td>
                        <td class="px-3 py-3 text-right font-mono whitespace-nowrap ${finSignedColor(at.invest_eastmoney)}">${finFmtYuan(at.invest_eastmoney, true)}</td>
                        <td class="px-3 py-3 text-right font-mono whitespace-nowrap ${finSignedColor(at.invest_total)}">${finFmtYuan(at.invest_total, true)}</td>
                        <td class="px-3 py-3 text-right font-mono whitespace-nowrap">${finFmtYuan(at.tennis_coach)}</td>
                        <td class="px-3 py-3 text-right font-mono text-emerald-700 bg-emerald-50/60 whitespace-nowrap">${finFmtYuan(at.total_income)}</td>
                        <td class="px-3 py-3 text-right font-mono whitespace-nowrap">${finFmtYuan(at.living_expense)}</td>
                        <td class="px-3 py-3 text-right font-mono text-amber-700 whitespace-nowrap">${finFmtYuan(at.loan_spdb)}</td>
                        <td class="px-3 py-3 text-right font-mono text-amber-700 whitespace-nowrap">${finFmtYuan(at.loan_cmb)}</td>
                        <td class="px-3 py-3 text-right font-mono text-amber-700 whitespace-nowrap">${finFmtYuan(at.loan_interest)}</td>
                        <td class="px-3 py-3 text-right font-mono text-rose-700 bg-rose-50/60 whitespace-nowrap">${finFmtYuan(at.total_expense)}</td>
                        <td class="px-3 py-3 text-right font-mono font-bold whitespace-nowrap ${finSignedColor(at.net_savings)}">${finFmtYuan(at.net_savings, true)}</td>
                        <td class="px-4 py-3 text-right font-mono whitespace-nowrap">${finFmtPct(at.savings_rate)}</td>
                    </tr>
                </tfoot>
            </table>
        </div>
    </div>`}`;
}

// ========== ECharts 渲染：月度视图 ==========
function initFinanceMonthlyCharts(slots, yt) {
    if (typeof echarts === 'undefined') return;
    const labels = slots.map(s => parseInt(s.month.slice(5), 10) + '月');
    const incomes = slots.map(s => s.has_record ? s.record.total_income : 0);
    const expenses = slots.map(s => s.has_record ? s.record.total_expense : 0);
    const nets = slots.map(s => s.has_record ? s.record.net_savings : null);

    // 1. 月度收支与结余趋势
    const trendDom = $('#finMonthlyTrendChart');
    if (trendDom) {
        const chart = echarts.init(trendDom);
        __financeState.charts.push(chart);
        chart.setOption({
            tooltip: {
                trigger: 'axis',
                axisPointer: { type: 'shadow' },
                valueFormatter: v => v == null ? '未录入' : finFmtYuan(v),
            },
            legend: { top: 0, textStyle: { fontSize: 12, color: '#6b7280' } },
            grid: { left: 56, right: 20, top: 38, bottom: 26 },
            xAxis: { type: 'category', data: labels, axisLabel: { fontSize: 11, color: '#6b7280' } },
            yAxis: { type: 'value', axisLabel: { fontSize: 11, color: '#9ca3af', formatter: v => __financeState.masked ? '****' : v }, splitLine: { lineStyle: { color: '#f3f4f6' } } },
            series: [
                { name: '总收入', type: 'bar', data: incomes, barMaxWidth: 20, itemStyle: { color: '#10b981', borderRadius: [4, 4, 0, 0] } },
                { name: '总支出', type: 'bar', data: expenses, barMaxWidth: 20, itemStyle: { color: '#f43f5e', borderRadius: [4, 4, 0, 0] } },
                { name: '月结余', type: 'line', smooth: true, connectNulls: false, data: nets, lineStyle: { color: '#3b82f6', width: 2.5 }, itemStyle: { color: '#3b82f6' } },
            ],
        });
        chart.on('click', (params) => {
            if (typeof params.dataIndex === 'number' && slots[params.dataIndex]) {
                openFinanceMonthModal(slots[params.dataIndex].month);
            }
        });
    }

    // 2. 投资账户月度盈亏对比
    const invDom = $('#finInvestChart');
    if (invDom) {
        const chart = echarts.init(invDom);
        __financeState.charts.push(chart);
        const tt = slots.map(s => s.has_record ? s.record.invest_tiantian : 0);
        const em = slots.map(s => s.has_record ? s.record.invest_eastmoney : 0);
        const tot = slots.map(s => s.has_record ? s.record.invest_total : null);
        chart.setOption({
            tooltip: {
                trigger: 'axis',
                axisPointer: { type: 'shadow' },
                valueFormatter: v => v == null ? '未录入' : finFmtYuan(v, true),
            },
            legend: { top: 0, textStyle: { fontSize: 11, color: '#6b7280' } },
            grid: { left: 56, right: 16, top: 34, bottom: 24 },
            xAxis: { type: 'category', data: labels, axisLabel: { fontSize: 11, color: '#6b7280' } },
            yAxis: { type: 'value', axisLabel: { fontSize: 11, color: '#9ca3af', formatter: v => __financeState.masked ? '****' : v }, splitLine: { lineStyle: { color: '#f3f4f6' } } },
            series: [
                { name: '天天基金', type: 'bar', data: tt, barMaxWidth: 14, itemStyle: { color: '#f59e0b', borderRadius: 3 } },
                { name: '东方财富', type: 'bar', data: em, barMaxWidth: 14, itemStyle: { color: '#6366f1', borderRadius: 3 } },
                { name: '投资合计', type: 'line', smooth: true, data: tot, lineStyle: { color: '#10b981', width: 2 }, itemStyle: { color: '#10b981' } },
            ],
        });
    }

    // 3. 年度收支分项对比（横向条形图，兼容投资负数）
    const bdDom = $('#finBreakdownChart');
    if (bdDom) {
        const chart = echarts.init(bdDom);
        __financeState.charts.push(chart);
        const items = [
            { name: '工资收入', value: yt.salary || 0, color: '#10b981' },
            { name: '天天基金', value: yt.invest_tiantian || 0, color: (yt.invest_tiantian || 0) >= 0 ? '#f59e0b' : '#ef4444' },
            { name: '东方财富', value: yt.invest_eastmoney || 0, color: (yt.invest_eastmoney || 0) >= 0 ? '#6366f1' : '#ef4444' },
            { name: '网球陪练', value: yt.tennis_coach || 0, color: '#06b6d4' },
            { name: '日常消费', value: -(yt.living_expense || 0), color: '#f43f5e' },
            { name: '浦发利息', value: -(yt.loan_spdb || 0), color: '#f59e0b' },
            { name: '招行利息', value: -(yt.loan_cmb || 0), color: '#fb923c' },
        ];
        chart.setOption({
            tooltip: {
                trigger: 'axis',
                axisPointer: { type: 'shadow' },
                formatter: (arr) => {
                    const p = arr[0];
                    if (!p) return '';
                    return `${p.name}：<b>${finFmtYuan(p.value, true)}</b>`;
                },
            },
            grid: { left: 74, right: 24, top: 14, bottom: 24 },
            xAxis: { type: 'value', axisLabel: { fontSize: 11, color: '#9ca3af', formatter: v => __financeState.masked ? '****' : v }, splitLine: { lineStyle: { color: '#f3f4f6' } } },
            yAxis: { type: 'category', inverse: true, data: items.map(x => x.name), axisLabel: { fontSize: 11, color: '#4b5563' } },
            series: [{
                type: 'bar',
                barWidth: 16,
                data: items.map(x => ({ value: x.value, itemStyle: { color: x.color, borderRadius: 4 } })),
            }],
        });
    }
}

// ========== ECharts 渲染：年度视图 ==========
function initFinanceYearlyCharts(yearlyList) {
    if (typeof echarts === 'undefined' || !yearlyList.length) return;
    // 图表按年份升序展示
    const asc = [...yearlyList].reverse();
    const years = asc.map(y => y.year + '年');

    const barDom = $('#finYearlyBarChart');
    if (barDom) {
        const chart = echarts.init(barDom);
        __financeState.charts.push(chart);
        chart.setOption({
            tooltip: {
                trigger: 'axis',
                axisPointer: { type: 'shadow' },
                formatter: (arr) => {
                    if (!arr || !arr.length) return '';
                    const head = `<b>${escFin(arr[0].axisValue)}</b>`;
                    const lines = arr.map(p => {
                        const val = p.seriesName === '储蓄率' ? finFmtPct(p.value) : finFmtYuan(p.value, p.seriesName === '年度结余');
                        return `${p.marker}${p.seriesName}：<b style="float:right;margin-left:14px">${val}</b>`;
                    });
                    return [head, ...lines].join('<br>');
                },
            },
            legend: { top: 0, textStyle: { fontSize: 11, color: '#6b7280' } },
            grid: { left: 58, right: 48, top: 38, bottom: 26 },
            xAxis: { type: 'category', data: years, axisLabel: { fontSize: 11, color: '#6b7280' } },
            yAxis: [
                { type: 'value', axisLabel: { fontSize: 11, color: '#9ca3af', formatter: v => __financeState.masked ? '****' : v }, splitLine: { lineStyle: { color: '#f3f4f6' } } },
                { type: 'value', axisLabel: { fontSize: 11, color: '#9ca3af', formatter: v => __financeState.masked ? '**%' : `${v}%` }, splitLine: { show: false } },
            ],
            series: [
                { name: '年度收入', type: 'bar', data: asc.map(y => y.total_income), barMaxWidth: 22, itemStyle: { color: '#10b981', borderRadius: [4, 4, 0, 0] } },
                { name: '年度支出', type: 'bar', data: asc.map(y => y.total_expense), barMaxWidth: 22, itemStyle: { color: '#f43f5e', borderRadius: [4, 4, 0, 0] } },
                { name: '年度结余', type: 'bar', data: asc.map(y => y.net_savings), barMaxWidth: 22, itemStyle: { color: '#3b82f6', borderRadius: [4, 4, 0, 0] } },
                { name: '储蓄率', type: 'line', yAxisIndex: 1, smooth: true, data: asc.map(y => y.savings_rate), lineStyle: { color: '#f59e0b', width: 2 }, itemStyle: { color: '#f59e0b' } },
            ],
        });
    }

    const srcDom = $('#finYearlySourceChart');
    if (srcDom) {
        const chart = echarts.init(srcDom);
        __financeState.charts.push(chart);
        chart.setOption({
            tooltip: {
                trigger: 'axis',
                axisPointer: { type: 'shadow' },
                valueFormatter: v => finFmtYuan(v),
            },
            legend: { top: 0, textStyle: { fontSize: 11, color: '#6b7280' } },
            grid: { left: 58, right: 18, top: 38, bottom: 26 },
            xAxis: { type: 'category', data: years, axisLabel: { fontSize: 11, color: '#6b7280' } },
            yAxis: { type: 'value', axisLabel: { fontSize: 11, color: '#9ca3af', formatter: v => __financeState.masked ? '****' : v }, splitLine: { lineStyle: { color: '#f3f4f6' } } },
            series: [
                { name: '工资', type: 'bar', data: asc.map(y => y.salary), barMaxWidth: 16, itemStyle: { color: '#10b981', borderRadius: [3, 3, 0, 0] } },
                { name: '投资净盈亏', type: 'bar', data: asc.map(y => y.invest_total), barMaxWidth: 16, itemStyle: { color: '#6366f1', borderRadius: [3, 3, 0, 0] } },
                { name: '网球陪练', type: 'bar', data: asc.map(y => y.tennis_coach), barMaxWidth: 16, itemStyle: { color: '#06b6d4', borderRadius: [3, 3, 0, 0] } },
                { name: '日常消费', type: 'bar', data: asc.map(y => y.living_expense), barMaxWidth: 16, itemStyle: { color: '#f43f5e', borderRadius: [3, 3, 0, 0] } },
                { name: '贷款利息', type: 'bar', data: asc.map(y => y.loan_interest), barMaxWidth: 16, itemStyle: { color: '#f59e0b', borderRadius: [3, 3, 0, 0] } },
            ],
        });
    }
}

// ========== 新增 / 编辑单月收支弹窗 ==========
async function openFinanceMonthModal(initialMonth) {
    const root = $('#modalRoot');
    const close = () => { root.innerHTML = ''; };
    let currentMonth = initialMonth || finCurrentMonthStr();
    let currentTennisFee = 0;
    let isExisting = false;
    let loadedSalaryItems = [];
    let loadedSalaryAmount = 0;

    root.innerHTML = `
    <div id="finModalOverlay" class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4">
        <div class="bg-white rounded-2xl shadow-xl border border-gray-100 w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden">
            <div class="flex items-center justify-between px-6 py-4 border-b border-gray-100 shrink-0">
                <div>
                    <h2 id="finModalTitle" class="text-base font-bold text-gray-800">💰 录入月度收支</h2>
                    <p class="text-xs text-gray-400 mt-0.5">投资账户支持填写负数（亏损）；网球陪练收入自动从网球日志填充，可按需修改</p>
                </div>
                <button id="finModalClose" class="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-400 hover:text-gray-600 text-lg">✕</button>
            </div>

            <form id="finModalForm" class="flex-1 overflow-y-auto px-6 py-5 space-y-5">
                <!-- 月份选择 -->
                <div class="flex flex-wrap items-center justify-between gap-3 bg-gray-50 rounded-xl px-4 py-3">
                    <div class="flex items-center gap-3">
                        <label class="text-sm font-semibold text-gray-700" for="finMonthInput">统计月份</label>
                        <input id="finMonthInput" type="month" value="${escFin(currentMonth)}" required class="px-3 py-1.5 rounded-lg border border-gray-200 bg-white text-sm font-semibold text-gray-800 focus:outline-none focus:border-emerald-400">
                    </div>
                    <span id="finMonthStatusBadge" class="text-xs px-2.5 py-1 rounded-full bg-gray-200 text-gray-600">加载中...</span>
                </div>

                <!-- 收入项 -->
                <div class="space-y-3">
                    <h3 class="text-xs font-bold uppercase tracking-wider text-emerald-600">💚 收入项</h3>

                    <!-- 工资收入主标题 + 金额、当月发放日与对应年月 -->
                    <div class="rounded-xl border border-emerald-100 bg-emerald-50/30 p-3.5 space-y-3">
                        <div class="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-emerald-100/80">
                            <div>
                                <div class="text-sm font-bold text-emerald-800">💼 工资收入</div>
                                <div class="text-[11px] text-gray-400">按实际到账月份记账，发放日只需选择当月几号（将在表格月份下方显示“于X日发放”）</div>
                            </div>
                        </div>
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                            <div>
                                <label class="block text-xs font-medium text-gray-600 mb-1" for="finSalary">工资金额（元）</label>
                                <input id="finSalary" type="number" step="0.01" placeholder="0.00" class="w-full px-3.5 py-2 rounded-xl border border-gray-200 bg-white text-sm font-mono focus:outline-none focus:border-emerald-400">
                            </div>
                            <div>
                                <div class="flex items-center justify-between mb-1">
                                    <label class="text-xs font-medium text-gray-600" for="finSalaryPayDay">发放日（当月几号）</label>
                                    <div class="flex items-center gap-1.5 text-[11px]">
                                        <button type="button" id="finSalDayToday" class="text-emerald-600 hover:underline">今天(${finTodayDayNum()}日)</button>
                                        <button type="button" id="finSalDayClear" class="text-gray-400 hover:text-rose-500">清空</button>
                                    </div>
                                </div>
                                <select id="finSalaryPayDay" class="w-full px-3.5 py-2 rounded-xl border border-gray-200 bg-white text-sm font-mono focus:outline-none focus:border-emerald-400">
                                    <option value="0">未填写</option>
                                    ${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}">${i + 1} 日</option>`).join('')}
                                </select>
                            </div>
                        </div>
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                            <div>
                                <div class="flex items-center justify-between mb-1">
                                    <label class="text-xs font-medium text-gray-600" for="finSalaryForMonth">对应工资年月</label>
                                    <div class="flex items-center gap-2 text-[11px]">
                                        <button type="button" data-fin-sal-shift="-2" class="text-gray-500 hover:text-emerald-600">上上月</button>
                                        <button type="button" data-fin-sal-shift="-1" class="text-emerald-600 hover:underline">上月</button>
                                        <button type="button" data-fin-sal-shift="0" class="text-gray-500 hover:text-emerald-600">本月</button>
                                        <button type="button" id="finSalMonthClear" class="text-gray-400 hover:text-rose-500">清空</button>
                                    </div>
                                </div>
                                <input id="finSalaryForMonth" type="month" class="w-full px-3.5 py-2 rounded-xl border border-gray-200 bg-white text-sm font-mono focus:outline-none focus:border-emerald-400">
                            </div>
                            <div>
                                <div class="flex items-center justify-between mb-1">
                                    <label class="text-xs font-medium text-gray-600" for="finSalaryTags">公司 / 标签（可空）</label>
                                    <button type="button" id="finSalTagsClear" class="text-[11px] text-gray-400 hover:text-rose-500">清空</button>
                                </div>
                                <input id="finSalaryTags" type="text" placeholder="如：deayea（多个用逗号分隔）" class="w-full px-3.5 py-2 rounded-xl border border-gray-200 bg-white text-sm focus:outline-none focus:border-emerald-400">
                                <div class="flex flex-wrap gap-1 mt-1.5">
                                    ${FIN_SALARY_TAG_PRESETS.map(t => `<button type="button" data-fin-sal-tag="${escFin(t)}" class="px-2 py-0.5 rounded-md bg-white border border-emerald-100 hover:border-emerald-400 hover:text-emerald-700 text-[11px] text-gray-500 transition">+ ${escFin(t)}</button>`).join('')}
                                </div>
                            </div>
                        </div>
                        <div id="finSalaryItemsBox" class="hidden rounded-lg bg-white/80 border border-emerald-100 px-3 py-2 text-[11px] text-gray-600 space-y-1"></div>
                    </div>

                    <!-- 网球陪练收入 -->
                    <div class="space-y-2">
                        <div>
                            <div class="flex items-center justify-between mb-1">
                                <label class="text-xs font-medium text-gray-600" for="finTennisCoach">🎾 网球陪练收入（元）</label>
                                <button type="button" id="finRefillTennis" class="text-[11px] text-emerald-600 hover:underline">↻ 填充网球日志</button>
                            </div>
                            <input id="finTennisCoach" type="number" step="0.01" placeholder="0.00" class="w-full px-3.5 py-2 rounded-xl border border-gray-200 text-sm font-mono focus:outline-none focus:border-emerald-400">
                        </div>

                        <!-- 网球日志参考明细提示框 -->
                        <div id="finTennisHintBox" class="rounded-xl bg-amber-50/70 border border-amber-100 px-3.5 py-2.5 text-xs text-amber-800">
                            🎾 正在读取当月网球日志陪练收入...
                        </div>
                    </div>

                    <!-- 投资收入主标题 + 账户副标题细分 -->
                    <div class="rounded-xl border border-indigo-100 bg-indigo-50/30 p-3.5 space-y-3">
                        <div class="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-indigo-100/80">
                            <div>
                                <div class="text-sm font-bold text-indigo-800">📈 投资收入</div>
                                <div class="text-[11px] text-gray-400">按账户分别填写当月盈亏，亏损直接填负数</div>
                            </div>
                            <span id="finInvestSubtotalBadge" class="text-xs px-2.5 py-1 rounded-full bg-white border border-indigo-100 text-gray-600">投资小计：¥0</span>
                        </div>
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                            <div>
                                <label class="block text-xs font-medium text-gray-600 mb-1" for="finInvestTiantian">天天基金（元）</label>
                                <input id="finInvestTiantian" type="number" step="0.01" placeholder="正数盈利 / 负数亏损" class="w-full px-3.5 py-2 rounded-xl border border-gray-200 bg-white text-sm font-mono focus:outline-none focus:border-indigo-400">
                            </div>
                            <div>
                                <label class="block text-xs font-medium text-gray-600 mb-1" for="finInvestEastmoney">东方财富（元）</label>
                                <input id="finInvestEastmoney" type="number" step="0.01" placeholder="正数盈利 / 负数亏损" class="w-full px-3.5 py-2 rounded-xl border border-gray-200 bg-white text-sm font-mono focus:outline-none focus:border-indigo-400">
                            </div>
                        </div>
                    </div>
                </div>

                <!-- 支出项 -->
                <div class="space-y-3 pt-2 border-t border-gray-100">
                    <h3 class="text-xs font-bold uppercase tracking-wider text-rose-600">💸 支出项</h3>
                    <div>
                        <div class="flex items-center justify-between gap-2 mb-1">
                            <label class="block text-xs font-medium text-gray-600" for="finLivingExpense">日常消费支出（记账 App 汇总，元）</label>
                            <span id="finMumuMonthHint" class="hidden text-[11px] text-emerald-700"></span>
                        </div>
                        <input id="finLivingExpense" type="number" step="0.01" min="0" placeholder="0.00" class="w-full px-3.5 py-2 rounded-xl border border-gray-200 text-sm font-mono focus:outline-none focus:border-rose-400">
                    </div>

                    <!-- 银行贷款利息主标题 + 逐笔余额、还本金与利息明细 -->
                    <div class="rounded-xl border border-amber-100 bg-amber-50/35 p-3.5 space-y-3">
                        <div class="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-amber-100/80">
                            <div>
                                <div class="text-sm font-bold text-amber-800">🏦 银行贷款利息支出</div>
                                <div class="text-[11px] text-gray-400">逐笔填写贷款余额、本月还本金与本月利息（仅利息计入总支出）</div>
                            </div>
                            <span id="finLoanSubtotalBadge" class="text-xs px-2.5 py-1 rounded-full bg-white border border-amber-100 text-gray-600">总余额 ¥0 · 利息 ¥0</span>
                        </div>
                        <div id="finLoanHint" class="hidden text-[11px] text-amber-700 bg-white/70 border border-amber-100 rounded-lg px-2.5 py-1.5"></div>

                        <!-- 浦发银行 -->
                        <div class="rounded-xl bg-white/80 border border-amber-100/90 p-3 space-y-2">
                            <div class="flex flex-wrap items-center justify-between gap-2">
                                <div class="flex items-center gap-2">
                                    <span class="text-xs font-bold text-gray-800">浦发银行</span>
                                    <span id="finSpdbSummary" class="text-[11px] text-gray-400 font-mono">余额 ¥0 · 还本 ¥0 · 利息 ¥0</span>
                                </div>
                                <button type="button" data-fin-add-loan="浦发银行" class="text-[11px] text-amber-700 hover:underline font-medium">＋ 添加一笔</button>
                            </div>
                            <div class="grid grid-cols-[22px_1fr_1fr_1fr_76px_58px_24px] gap-2 text-[11px] text-gray-400 px-0.5">
                                <span></span>
                                <span>贷款余额（元）</span>
                                <span>本月还本金（元）</span>
                                <span>本月利息（元）</span>
                                <span>还款日期</span>
                                <span class="text-center">提前还款</span>
                                <span></span>
                            </div>
                            <div id="finLoanRowsSPDB" class="space-y-2"></div>
                        </div>

                        <!-- 招商银行 -->
                        <div class="rounded-xl bg-white/80 border border-amber-100/90 p-3 space-y-2">
                            <div class="flex flex-wrap items-center justify-between gap-2">
                                <div class="flex items-center gap-2">
                                    <span class="text-xs font-bold text-gray-800">招商银行</span>
                                    <span id="finCmbSummary" class="text-[11px] text-gray-400 font-mono">余额 ¥0 · 还本 ¥0 · 利息 ¥0</span>
                                </div>
                                <button type="button" data-fin-add-loan="招商银行" class="text-[11px] text-amber-700 hover:underline font-medium">＋ 添加一笔</button>
                            </div>
                            <div class="grid grid-cols-[22px_1fr_1fr_1fr_76px_58px_24px] gap-2 text-[11px] text-gray-400 px-0.5">
                                <span></span>
                                <span>贷款余额（元）</span>
                                <span>本月还本金（元）</span>
                                <span>本月利息（元）</span>
                                <span>还款日期</span>
                                <span class="text-center">提前还款</span>
                                <span></span>
                            </div>
                            <div id="finLoanRowsCMB" class="space-y-2"></div>
                        </div>
                    </div>
                </div>

                <!-- 备注 -->
                <div class="pt-2 border-t border-gray-100">
                    <label class="block text-xs font-medium text-gray-600 mb-1" for="finNote">📝 备注（可选）</label>
                    <textarea id="finNote" rows="2" placeholder="如：发年终奖、大额旅行消费、市场波动复盘..." class="w-full px-3.5 py-2 rounded-xl border border-gray-200 text-sm focus:outline-none focus:border-emerald-400 resize-none"></textarea>
                </div>

                <!-- 实时试算汇总 -->
                <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 bg-gray-50 rounded-xl p-3.5 border border-gray-100">
                    <div>
                        <div class="text-[11px] text-gray-400">总收入</div>
                        <div id="finPrevIncome" class="text-base font-bold font-mono text-emerald-600">¥0</div>
                    </div>
                    <div>
                        <div class="text-[11px] text-gray-400">总支出</div>
                        <div id="finPrevExpense" class="text-base font-bold font-mono text-rose-600">¥0</div>
                    </div>
                    <div>
                        <div class="text-[11px] text-gray-400">本月结余</div>
                        <div id="finPrevNet" class="text-base font-bold font-mono text-gray-800">¥0</div>
                    </div>
                    <div>
                        <div class="text-[11px] text-gray-400">储蓄率</div>
                        <div id="finPrevRate" class="text-base font-bold font-mono text-gray-700">0.0%</div>
                    </div>
                </div>
            </form>

            <div class="flex items-center justify-end gap-2.5 px-6 py-3.5 border-t border-gray-100 bg-gray-50/50 shrink-0">
                <button type="button" id="finModalCancel" class="px-4 py-2 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 text-gray-600 text-sm font-medium transition">取消</button>
                <button type="submit" form="finModalForm" id="finModalSave" class="px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-semibold transition shadow-sm">保存收支记录</button>
            </div>
        </div>
    </div>`;

    const numVal = (id) => {
        const raw = $(id)?.value;
        const n = parseFloat(raw);
        return isFinite(n) ? n : 0;
    };

    const emptyLoanRow = () => ({ balance: '', principal: '', interest: '', repay_day: 0, is_prepay: false });
    const loanState = {
        '浦发银行': [emptyLoanRow(), emptyLoanRow()],
        '招商银行': [emptyLoanRow(), emptyLoanRow()],
    };

    const collectLoanItems = () => {
        const out = [];
        ['浦发银行', '招商银行'].forEach(bank => {
            (loanState[bank] || []).forEach(row => {
                const b = parseFloat(row.balance);
                const p = parseFloat(row.principal);
                const i = parseFloat(row.interest);
                const balance = isFinite(b) ? b : 0;
                const principal = isFinite(p) ? p : 0;
                const interest = isFinite(i) ? i : 0;
                const repay_day = parseInt(row.repay_day || 0, 10) || 0;
                const is_prepay = !!row.is_prepay;
                if (balance > 0 || principal > 0 || interest > 0 || repay_day > 0 || is_prepay) {
                    out.push({ bank, balance, principal, interest, repay_day, is_prepay });
                }
            });
        });
        return out;
    };

    const bankTotals = (bank) => {
        let balance = 0, principal = 0, interest = 0;
        (loanState[bank] || []).forEach(row => {
            const b = parseFloat(row.balance);
            const p = parseFloat(row.principal);
            const i = parseFloat(row.interest);
            if (isFinite(b)) balance += b;
            if (isFinite(p)) principal += p;
            if (isFinite(i)) interest += i;
        });
        return { balance, principal, interest };
    };

    const dayOptionsHtml = (selected) => {
        const cur = parseInt(selected || 0, 10) || 0;
        let html = `<option value="0"${cur === 0 ? ' selected' : ''}>未选</option>`;
        for (let d = 1; d <= 31; d++) {
            html += `<option value="${d}"${cur === d ? ' selected' : ''}>${d}日</option>`;
        }
        return html;
    };

    const renderLoanRowsForBank = (bank) => {
        const box = bank === '浦发银行' ? $('#finLoanRowsSPDB') : $('#finLoanRowsCMB');
        const rows = loanState[bank] || [];
        box.innerHTML = rows.map((row, idx) => `
            <div class="grid grid-cols-[22px_1fr_1fr_1fr_76px_58px_24px] items-center gap-2">
                <span class="text-[11px] font-mono text-gray-400 text-center">#${idx + 1}</span>
                <input type="number" step="0.01" min="0" data-loan-bank="${bank}" data-loan-idx="${idx}" data-loan-field="balance" value="${row.balance === '' || row.balance == null ? '' : row.balance}" placeholder="如 10000" class="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 bg-white text-xs font-mono focus:outline-none focus:border-amber-400">
                <input type="number" step="0.01" min="0" data-loan-bank="${bank}" data-loan-idx="${idx}" data-loan-field="principal" value="${row.principal === '' || row.principal == null ? '' : row.principal}" placeholder="0.00" class="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 bg-white text-xs font-mono focus:outline-none focus:border-amber-400">
                <input type="number" step="0.01" min="0" data-loan-bank="${bank}" data-loan-idx="${idx}" data-loan-field="interest" value="${row.interest === '' || row.interest == null ? '' : row.interest}" placeholder="0.00" class="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 bg-white text-xs font-mono focus:outline-none focus:border-amber-400">
                <select data-loan-bank="${bank}" data-loan-idx="${idx}" data-loan-field="repay_day" class="w-full px-1.5 py-1.5 rounded-lg border border-gray-200 bg-white text-xs font-mono focus:outline-none focus:border-amber-400">${dayOptionsHtml(row.repay_day)}</select>
                <label class="flex items-center justify-center cursor-pointer select-none" title="是否提前还款">
                    <input type="checkbox" data-loan-bank="${bank}" data-loan-idx="${idx}" data-loan-field="is_prepay" ${row.is_prepay ? 'checked' : ''} class="w-4 h-4 rounded border-gray-300 text-violet-600 focus:ring-violet-400">
                </label>
                <button type="button" data-loan-del-bank="${bank}" data-loan-del-idx="${idx}" class="w-6 h-6 rounded-md text-gray-300 hover:text-rose-500 hover:bg-rose-50 text-xs flex items-center justify-center ${rows.length <= 1 ? 'invisible' : ''}" title="删除该笔">✕</button>
            </div>
        `).join('');

        box.querySelectorAll('input[data-loan-bank], select[data-loan-bank]').forEach(el => {
            const ev = (el.tagName === 'SELECT' || el.type === 'checkbox') ? 'change' : 'input';
            el.addEventListener(ev, () => {
                const b = el.dataset.loanBank;
                const i = parseInt(el.dataset.loanIdx, 10);
                const f = el.dataset.loanField;
                if (loanState[b] && loanState[b][i]) {
                    if (el.type === 'checkbox') loanState[b][i][f] = el.checked;
                    else if (el.tagName === 'SELECT') loanState[b][i][f] = parseInt(el.value || '0', 10) || 0;
                    else loanState[b][i][f] = el.value;
                }
                updateLivePreview();
            });
        });
        box.querySelectorAll('button[data-loan-del-bank]').forEach(btn => {
            btn.onclick = () => {
                const b = btn.dataset.loanDelBank;
                const i = parseInt(btn.dataset.loanDelIdx, 10);
                if (loanState[b] && loanState[b].length > 1) {
                    loanState[b].splice(i, 1);
                    renderLoanRowsForBank(b);
                    updateLivePreview();
                }
            };
        });
    };

    const renderAllLoanRows = () => {
        renderLoanRowsForBank('浦发银行');
        renderLoanRowsForBank('招商银行');
    };

    const updateLivePreview = () => {
        const salary = numVal('#finSalary');
        const tt = numVal('#finInvestTiantian');
        const em = numVal('#finInvestEastmoney');
        const tennis = numVal('#finTennisCoach');
        const living = numVal('#finLivingExpense');
        const spdb = bankTotals('浦发银行');
        const cmb = bankTotals('招商银行');
        const loan = spdb.interest + cmb.interest;
        const totalBalance = spdb.balance + cmb.balance;

        const investTotal = tt + em;
        const totalIncome = salary + investTotal + tennis;
        const totalExpense = living + loan;
        const net = totalIncome - totalExpense;
        const rate = totalIncome > 0 ? (net / totalIncome) * 100 : 0;

        $('#finInvestSubtotalBadge').innerHTML = `投资小计：<span class="font-semibold font-mono ${finSignedColor(investTotal, true)}">${finFmtYuanRaw(investTotal, true)}</span>`;
        $('#finLoanSubtotalBadge').innerHTML = `总余额 <span class="font-semibold font-mono text-gray-700">${finFmtYuanRaw(totalBalance)}</span> · 利息 <span class="font-semibold font-mono text-amber-700">${finFmtYuanRaw(loan)}</span>`;
        $('#finSpdbSummary').textContent = `余额 ${finFmtYuanRaw(spdb.balance)} · 还本 ${finFmtYuanRaw(spdb.principal)} · 利息 ${finFmtYuanRaw(spdb.interest)}`;
        $('#finCmbSummary').textContent = `余额 ${finFmtYuanRaw(cmb.balance)} · 还本 ${finFmtYuanRaw(cmb.principal)} · 利息 ${finFmtYuanRaw(cmb.interest)}`;
        $('#finPrevIncome').textContent = finFmtYuanRaw(totalIncome);
        $('#finPrevExpense').textContent = finFmtYuanRaw(totalExpense);
        $('#finPrevNet').textContent = finFmtYuanRaw(net, true);
        $('#finPrevNet').className = `text-base font-bold font-mono ${finSignedColor(net, true)}`;
        $('#finPrevRate').textContent = `${rate.toFixed(1)}%`;
    };

    const loadMonthContext = async (month) => {
        currentMonth = month;
        const badge = $('#finMonthStatusBadge');
        const hintBox = $('#finTennisHintBox');
        const loanHint = $('#finLoanHint');
        loanHint.classList.add('hidden');
        badge.textContent = '加载中...';
        badge.className = 'text-xs px-2.5 py-1 rounded-full bg-gray-200 text-gray-600';

        const [recRes, tennisRes, allRecsRes, mumuCmpRes] = await Promise.all([
            fetch(`/api/finance/records/${encodeURIComponent(month)}`).then(async r => r.ok ? r.json() : null).catch(() => null),
            api('GET', `/api/finance/tennis-coach?month=${encodeURIComponent(month)}`).catch(() => ({ total_fee: 0, count: 0, items: [] })),
            api('GET', '/api/finance/records').catch(() => ({ records: [] })),
            api('GET', `/api/finance/mumu-compare?month=${encodeURIComponent(month)}`).catch(() => null),
        ]);

        const mumuHintEl = $('#finMumuMonthHint');
        if (mumuHintEl) {
            if (mumuCmpRes && mumuCmpRes.mumu_count > 0) {
                mumuHintEl.innerHTML = `📒 木木净支出 <b class="font-mono">${finFmtYuanRaw(mumuCmpRes.mumu_expense)}</b>（${mumuCmpRes.mumu_count}笔） <button type="button" id="finFillMumuBtn" class="ml-1 px-2 py-0.5 rounded-md bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-semibold">一键填入</button>`;
                mumuHintEl.classList.remove('hidden');
                const fillBtn = $('#finFillMumuBtn');
                if (fillBtn) {
                    fillBtn.onclick = () => {
                        $('#finLivingExpense').value = mumuCmpRes.mumu_expense;
                        updateLivePreview();
                    };
                }
            } else {
                mumuHintEl.classList.add('hidden');
            }
        }

        currentTennisFee = Number(tennisRes?.total_fee || 0);
        const items = tennisRes?.items || [];

        if (items.length > 0) {
            const previewItems = items.slice(0, 6).map(it =>
                `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/80 border border-amber-200/70 text-[11px] text-gray-700">${escFin(it.date.slice(5))} ${escFin(it.partner || '陪练')} <b class="text-emerald-600">${finFmtYuanRaw(it.fee)}</b></span>`
            ).join(' ');
            const more = items.length > 6 ? `<span class="text-[11px] text-amber-600 ml-1">等共 ${items.length} 场</span>` : '';
            hintBox.innerHTML = `
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <span>🎾 <b>${escFin(month)}</b> 网球日志陪练共 <b>${tennisRes.count}</b> 场，合计 <b class="text-emerald-700 font-mono">${finFmtYuanRaw(currentTennisFee)}</b></span>
                    <span class="text-[11px] text-amber-600">${recRes ? (month === finCurrentMonthStr() ? '当月进入页面时自动同步；若手动改过则保留手动值' : '历史月份已固定，如需同步可点上方「填充网球日志」') : '已自动填入，如不一致可直接手动编辑'}</span>
                </div>
                <div class="flex flex-wrap gap-1.5 mt-2">${previewItems}${more}</div>`;
        } else {
            hintBox.innerHTML = `🎾 <b>${escFin(month)}</b> 在网球日志中暂无收费陪练记录（¥0），如有陪练收入可直接手动填写。`;
        }

        const buildBankRows = (savedItems, legacyInterest, templateItems) => {
            if (savedItems && savedItems.length > 0) {
                const mapped = savedItems.map(it => ({
                    balance: it.balance ? String(it.balance) : '',
                    principal: it.principal ? String(it.principal) : '',
                    interest: it.interest ? String(it.interest) : '',
                    repay_day: parseInt(it.repay_day || 0, 10) || 0,
                    is_prepay: !!it.is_prepay,
                }));
                while (mapped.length < 2) mapped.push(emptyLoanRow());
                return mapped;
            }
            if (legacyInterest > 0) {
                return [{ balance: '', principal: '', interest: String(legacyInterest), repay_day: 0, is_prepay: false }, emptyLoanRow()];
            }
            if (templateItems && templateItems.length > 0) {
                const mapped = templateItems.map(it => {
                    const prevBal = Number(it.balance || 0);
                    const prevPaid = Number(it.principal || 0);
                    const nextBal = Math.max(0, Math.round((prevBal - prevPaid) * 100) / 100);
                    return {
                        balance: nextBal > 0 ? String(nextBal) : '',
                        principal: '',
                        interest: '',
                        repay_day: it.is_prepay ? 0 : (parseInt(it.repay_day || 0, 10) || 0),
                        is_prepay: false,
                    };
                });
                while (mapped.length < 2) mapped.push(emptyLoanRow());
                return mapped;
            }
            return [emptyLoanRow(), emptyLoanRow()];
        };

        if (recRes) {
            isExisting = true;
            $('#finModalTitle').textContent = `✏️ 编辑 ${month} 收支记录`;
            badge.textContent = '已有记录（编辑模式）';
            badge.className = 'text-xs px-2.5 py-1 rounded-full bg-blue-50 text-blue-600 font-medium';
            $('#finSalary').value = recRes.salary || '';
            $('#finSalaryForMonth').value = recRes.salary_for_month || '';
            $('#finSalaryPayDay').value = String(recRes.salary_pay_day || 0);
            $('#finSalaryTags').value = (recRes.salary_tags || []).join(', ');
            loadedSalaryItems = Array.isArray(recRes.salary_items) ? recRes.salary_items : [];
            loadedSalaryAmount = Number(recRes.salary || 0);
            const sBox = $('#finSalaryItemsBox');
            if (loadedSalaryItems.length > 1) {
                sBox.innerHTML = `<div class="font-semibold text-emerald-700">📋 本月包含 ${loadedSalaryItems.length} 笔工资明细：</div>` +
                    loadedSalaryItems.map((it, idx) => `<div>• 第${idx + 1}笔：<b class="font-mono">${finFmtYuanRaw(it.amount)}</b>${it.pay_day ? ` · ${it.pay_day}日` : ''}${it.for_month ? ` · 对应 ${escFin(it.for_month)}` : ''}${it.tag ? ` · #${escFin(it.tag)}` : ''}${it.note ? ` · ${escFin(it.note)}` : ''}</div>`).join('');
                sBox.classList.remove('hidden');
            } else {
                sBox.classList.add('hidden');
            }
            $('#finInvestTiantian').value = recRes.invest_tiantian || '';
            $('#finInvestEastmoney').value = recRes.invest_eastmoney || '';
            $('#finTennisCoach').value = recRes.tennis_coach || '';
            $('#finLivingExpense').value = recRes.living_expense || '';
            $('#finNote').value = recRes.note || '';

            const allItems = recRes.loan_items || [];
            loanState['浦发银行'] = buildBankRows(allItems.filter(x => x.bank === '浦发银行'), recRes.loan_spdb || 0, null);
            loanState['招商银行'] = buildBankRows(allItems.filter(x => x.bank === '招商银行'), recRes.loan_cmb || 0, null);
        } else {
            isExisting = false;
            $('#finModalTitle').textContent = `💰 录入 ${month} 收支记录`;
            badge.textContent = '新增月份';
            badge.className = 'text-xs px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-600 font-medium';
            $('#finSalary').value = '';
            $('#finSalaryForMonth').value = '';
            $('#finSalaryPayDay').value = '0';
            $('#finSalaryTags').value = '';
            loadedSalaryItems = [];
            loadedSalaryAmount = 0;
            $('#finSalaryItemsBox').classList.add('hidden');
            $('#finInvestTiantian').value = '';
            $('#finInvestEastmoney').value = '';
            // 新增月份自动填充网球日志陪练收入
            $('#finTennisCoach').value = currentTennisFee > 0 ? currentTennisFee : '';
            $('#finLivingExpense').value = '';
            $('#finNote').value = '';

            // 查找最近一条包含贷款余额的记录，自动扣减上期已还本金并预填余额
            const latestWithLoans = (allRecsRes?.records || []).find(r => Array.isArray(r.loan_items) && r.loan_items.some(it => (it.balance || 0) > 0));
            const tplItems = latestWithLoans ? latestWithLoans.loan_items : [];
            loanState['浦发银行'] = buildBankRows(null, 0, tplItems.filter(x => x.bank === '浦发银行'));
            loanState['招商银行'] = buildBankRows(null, 0, tplItems.filter(x => x.bank === '招商银行'));
            if (latestWithLoans) {
                loanHint.textContent = `💡 已根据 ${latestWithLoans.month} 的贷款余额扣除当月已还本金自动推算余额（如有出入可直接修改）`;
                loanHint.classList.remove('hidden');
            }
        }
        renderAllLoanRows();
        updateLivePreview();
    };

    ['#finSalary', '#finInvestTiantian', '#finInvestEastmoney', '#finTennisCoach', '#finLivingExpense'].forEach(sel => {
        $(sel).addEventListener('input', updateLivePreview);
    });

    $$('[data-fin-add-loan]').forEach(btn => {
        btn.onclick = () => {
            const bank = btn.dataset.finAddLoan;
            if (!loanState[bank]) loanState[bank] = [];
            loanState[bank].push(emptyLoanRow());
            renderLoanRowsForBank(bank);
            updateLivePreview();
        };
    });

    $('#finMonthInput').onchange = (e) => {
        if (e.target.value) loadMonthContext(e.target.value);
    };
    $$('[data-fin-sal-shift]').forEach(btn => {
        btn.onclick = () => {
            const delta = parseInt(btn.dataset.finSalShift, 10);
            const base = $('#finMonthInput').value || currentMonth;
            $('#finSalaryForMonth').value = finShiftMonth(base, delta);
        };
    });
    $('#finSalMonthClear').onclick = () => {
        $('#finSalaryForMonth').value = '';
    };
    $('#finSalTagsClear').onclick = () => {
        $('#finSalaryTags').value = '';
    };
    $$('[data-fin-sal-tag]').forEach(btn => {
        btn.onclick = () => {
            const tag = btn.dataset.finSalTag;
            const cur = ($('#finSalaryTags').value || '').split(/[、,，\s]+/).map(s => s.replace(/^#/, '').trim()).filter(Boolean);
            if (!cur.includes(tag)) cur.push(tag);
            $('#finSalaryTags').value = cur.join(', ');
        };
    });
    $('#finSalDayToday').onclick = () => {
        $('#finSalaryPayDay').value = String(finTodayDayNum());
    };
    $('#finSalDayClear').onclick = () => {
        $('#finSalaryPayDay').value = '0';
    };
    $('#finRefillTennis').onclick = () => {
        $('#finTennisCoach').value = currentTennisFee;
        updateLivePreview();
        finToast(`已填充网球日志陪练收入：${finFmtYuan(currentTennisFee)}`, 'info');
    };
    $('#finModalClose').onclick = close;
    $('#finModalCancel').onclick = close;
    $('#finModalOverlay').onclick = (e) => { if (e.target.id === 'finModalOverlay') close(); };

    $('#finModalForm').onsubmit = async (e) => {
        e.preventDefault();
        const month = $('#finMonthInput').value;
        if (!/^\d{4}-\d{2}$/.test(month)) {
            finToast('请选择正确的月份', 'error');
            return;
        }
        const tennisVal = numVal('#finTennisCoach');
        const override = Math.abs(tennisVal - currentTennisFee) >= 0.01;
        const loanItems = collectLoanItems();
        const spdb = bankTotals('浦发银行');
        const cmb = bankTotals('招商银行');
        const salaryVal = numVal('#finSalary');
        const salaryTags = ($('#finSalaryTags').value || '').split(/[、,，\s]+/).map(s => s.replace(/^#/, '').trim()).filter(Boolean);
        const keepSalaryItems = loadedSalaryItems.length > 1 && Math.abs(salaryVal - loadedSalaryAmount) < 0.01 ? loadedSalaryItems : [];
        const payload = {
            month,
            salary: salaryVal,
            salary_for_month: ($('#finSalaryForMonth').value || '').trim(),
            salary_pay_day: parseInt($('#finSalaryPayDay').value || '0', 10) || 0,
            salary_tags: salaryTags,
            salary_items: keepSalaryItems,
            invest_tiantian: numVal('#finInvestTiantian'),
            invest_eastmoney: numVal('#finInvestEastmoney'),
            tennis_coach: tennisVal,
            tennis_coach_override: override,
            living_expense: numVal('#finLivingExpense'),
            loan_items: loanItems,
            loan_spdb: spdb.interest,
            loan_cmb: cmb.interest,
            loan_interest: spdb.interest + cmb.interest,
            note: $('#finNote').value.trim(),
        };
        const btn = $('#finModalSave');
        btn.disabled = true;
        btn.textContent = '保存中...';
        try {
            await api(isExisting ? 'PUT' : 'POST', isExisting ? `/api/finance/records/${encodeURIComponent(month)}` : '/api/finance/records', payload);
            close();
            __financeState.year = month.slice(0, 4);
            finToast(`已保存 ${month} 收支记录`);
            renderFinancePage();
        } catch (err) {
            finToast('保存失败：' + err.message, 'error');
            btn.disabled = false;
            btn.textContent = '保存收支记录';
        }
    };

    await loadMonthContext(currentMonth);
}

// ========== 导入数据弹窗（支持预览 + 合并 / 完全覆盖） ==========
async function openFinanceImportModal() {
    const root = $('#modalRoot');
    const close = () => { root.innerHTML = ''; };
    const existingRes = await api('GET', '/api/finance/records').catch(() => ({ records: [] }));
    const existingMonths = new Set((existingRes.records || []).map(r => r.month));

    let parsedPayload = null;

    root.innerHTML = `
    <div id="finImportOverlay" class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4">
        <div class="bg-white rounded-2xl shadow-xl border border-gray-100 w-full max-w-lg overflow-hidden">
            <div class="flex items-center justify-between px-6 py-4 border-b border-gray-100">
                <div>
                    <h2 class="text-base font-bold text-gray-800">📥 导入收支数据</h2>
                    <p class="text-xs text-gray-400 mt-0.5">仅影响「收支统计」子功能，不会改动网球/饮食/日记等其他模块</p>
                </div>
                <button id="finImportClose" class="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-400 hover:text-gray-600 text-lg">✕</button>
            </div>

            <div class="p-6 space-y-4">
                <!-- 文件选择区 -->
                <label id="finDropZone" class="block border-2 border-dashed border-gray-200 hover:border-emerald-400 rounded-2xl p-6 text-center cursor-pointer transition bg-gray-50/50">
                    <input id="finImportFile" type="file" accept=".json,application/json" class="hidden">
                    <div class="text-3xl mb-2">📦</div>
                    <div id="finImportFileLabel" class="text-sm font-medium text-gray-700">点击选择或拖拽导出的 JSON 备份文件</div>
                    <div class="text-xs text-gray-400 mt-1">支持本功能导出的 finance_backup_*.json 文件</div>
                </label>

                <!-- 解析预览区 -->
                <div id="finImportPreview" class="hidden rounded-xl border border-emerald-100 bg-emerald-50/50 p-4 text-xs space-y-2"></div>

                <!-- 导入模式选择 -->
                <div class="space-y-2">
                    <div class="text-xs font-semibold text-gray-600">导入方式</div>
                    <label class="flex items-start gap-2.5 p-3 rounded-xl border border-gray-200 cursor-pointer hover:border-emerald-300 transition">
                        <input type="radio" name="finImportMode" value="merge" checked class="mt-0.5 text-emerald-500">
                        <div>
                            <div class="text-sm font-medium text-gray-800">合并导入（推荐）</div>
                            <div class="text-xs text-gray-400">同月份用导入文件更新，保留本机独有的其他月份记录</div>
                        </div>
                    </label>
                    <label class="flex items-start gap-2.5 p-3 rounded-xl border border-gray-200 cursor-pointer hover:border-rose-300 transition">
                        <input type="radio" name="finImportMode" value="replace" class="mt-0.5 text-rose-500">
                        <div>
                            <div class="text-sm font-medium text-gray-800">完全覆盖</div>
                            <div class="text-xs text-gray-400">清空本机所有收支统计记录后，完全替换为导入文件内容（当前本机共 ${existingMonths.size} 条）</div>
                        </div>
                    </label>
                </div>
            </div>

            <div class="flex items-center justify-end gap-2.5 px-6 py-3.5 border-t border-gray-100 bg-gray-50/50">
                <button type="button" id="finImportCancel" class="px-4 py-2 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 text-gray-600 text-sm font-medium transition">取消</button>
                <button type="button" id="finImportConfirm" disabled class="px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 disabled:bg-gray-300 disabled:cursor-not-allowed text-white text-sm font-semibold transition shadow-sm">确认导入</button>
            </div>
        </div>
    </div>`;

    const previewEl = $('#finImportPreview');
    const confirmBtn = $('#finImportConfirm');

    const handleFile = async (file) => {
        if (!file) return;
        $('#finImportFileLabel').textContent = `已选择：${file.name}`;
        try {
            const text = await file.text();
            const doc = JSON.parse(text);
            if (doc.schema && doc.schema !== 'homeserver-finance') {
                throw new Error('该文件不是收支统计备份文件（schema 不匹配）');
            }
            const records = Array.isArray(doc) ? doc : doc.records;
            if (!Array.isArray(records) || records.length === 0) {
                throw new Error('文件中未找到有效的收支记录');
            }
            const validMonths = [];
            let newCnt = 0, updCnt = 0;
            const seen = new Set();
            for (const r of records) {
                if (!r || !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(r.month || '').trim())) {
                    throw new Error(`存在无效的月份字段：${JSON.stringify(r?.month)}`);
                }
                const m = String(r.month).trim();
                if (seen.has(m)) continue;
                seen.add(m);
                validMonths.push(m);
                if (existingMonths.has(m)) updCnt++;
                else newCnt++;
            }
            validMonths.sort();
            parsedPayload = { schema: doc.schema || 'homeserver-finance', records };

            previewEl.className = 'rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 text-xs text-gray-700 space-y-1.5';
            previewEl.innerHTML = `
                <div class="font-semibold text-emerald-700">✅ 备份文件校验通过</div>
                <div>包含月份：<b>${validMonths.length}</b> 条（${escFin(validMonths[0])} ~ ${escFin(validMonths[validMonths.length - 1])}）</div>
                <div>与本机对比：预计新增 <b class="text-emerald-600">${newCnt}</b> 个月 · 更新已有 <b class="text-blue-600">${updCnt}</b> 个月</div>
                ${doc.exported_at ? `<div class="text-gray-400">导出时间：${escFin(doc.exported_at.replace('T', ' ').slice(0, 19))}</div>` : ''}
            `;
            confirmBtn.disabled = false;
        } catch (err) {
            parsedPayload = null;
            confirmBtn.disabled = true;
            previewEl.className = 'rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700';
            previewEl.textContent = '❌ 文件解析失败：' + err.message;
        }
    };

    $('#finImportFile').onchange = (e) => handleFile(e.target.files?.[0]);
    const dz = $('#finDropZone');
    dz.ondragover = (e) => { e.preventDefault(); dz.classList.add('border-emerald-400', 'bg-emerald-50/30'); };
    dz.ondragleave = () => { dz.classList.remove('border-emerald-400', 'bg-emerald-50/30'); };
    dz.ondrop = (e) => {
        e.preventDefault();
        dz.classList.remove('border-emerald-400', 'bg-emerald-50/30');
        handleFile(e.dataTransfer?.files?.[0]);
    };

    $('#finImportClose').onclick = close;
    $('#finImportCancel').onclick = close;
    $('#finImportOverlay').onclick = (e) => { if (e.target.id === 'finImportOverlay') close(); };

    confirmBtn.onclick = async () => {
        if (!parsedPayload) return;
        const mode = $('input[name="finImportMode"]:checked')?.value || 'merge';
        if (mode === 'replace' && existingMonths.size > 0) {
            if (!confirm(`确定使用「完全覆盖」模式吗？本机现有的 ${existingMonths.size} 条收支记录将被清空并替换。`)) return;
        }
        confirmBtn.disabled = true;
        confirmBtn.textContent = '导入中...';
        try {
            const res = await api('POST', '/api/finance/import', {
                mode,
                schema: parsedPayload.schema,
                records: parsedPayload.records,
            });
            close();
            finToast(`导入成功：新增 ${res.inserted} 条，更新 ${res.updated} 条`);
            renderFinancePage();
        } catch (err) {
            finToast('导入失败：' + err.message, 'error');
            confirmBtn.disabled = false;
            confirmBtn.textContent = '确认导入';
        }
    };
}

// ========== 📒 与木木记账月度日常消费联动对照弹窗 ==========
async function openFinanceMumuSyncModal(year) {
    const root = $('#modalRoot');
    const targetYear = String(year || __financeState.year || new Date().getFullYear());
    const curMonth = finCurrentMonthStr();

    const close = () => { root.innerHTML = ''; };

    const loadAndRender = async () => {
        root.innerHTML = `
        <div id="finMumuOverlay" class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4">
            <div class="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[88vh] flex flex-col overflow-hidden">
                <div class="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
                    <div>
                        <h3 class="text-lg font-bold text-gray-800">📒 从木木记账同步 ${escFin(targetYear)} 年日常消费</h3>
                        <p class="text-xs text-gray-400 mt-0.5">只更新「日常消费支出」字段，不改动工资、投资、网球陪练和贷款明细</p>
                    </div>
                    <button id="finMumuClose" type="button" class="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-400 hover:text-gray-700 text-lg">✕</button>
                </div>
                <div id="finMumuBody" class="p-6 overflow-y-auto flex-1 text-center text-gray-400 text-sm">正在比对 ${escFin(targetYear)} 年数据...</div>
            </div>
        </div>`;
        $('#finMumuClose').onclick = close;
        $('#finMumuOverlay').onclick = e => { if (e.target.id === 'finMumuOverlay') close(); };

        let cmp;
        try {
            cmp = await api('GET', `/api/finance/mumu-compare?year=${encodeURIComponent(targetYear)}`);
        } catch (err) {
            $('#finMumuBody').innerHTML = `<div class="text-rose-600 py-6">加载失败：${escFin(err.message || err)}</div>`;
            return;
        }

        const items = (cmp.items || []).filter(it => it.mumu_count > 0 || it.has_finance_record);
        const body = $('#finMumuBody');

        if (!cmp.has_mumu_data) {
            body.innerHTML = `
            <div class="py-8 space-y-3 text-center">
                <div class="text-4xl">📒</div>
                <div class="text-gray-700 font-semibold">${escFin(targetYear)} 年暂无木木记账同步数据</div>
                <div class="text-xs text-gray-400">可先点击下方按钮从本机木木记账同步最新数据，或前往「木木记账」页面导入</div>
                <div class="pt-2 flex items-center justify-center gap-2">
                    <button id="finMumuRefreshNow" type="button" class="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-semibold">🔄 立即同步木木本地数据</button>
                    <a href="#/other/mumu" class="px-4 py-2 rounded-xl border border-gray-200 hover:bg-gray-50 text-gray-600 text-sm font-medium">前往木木记账 →</a>
                </div>
            </div>`;
            const rf = $('#finMumuRefreshNow');
            if (rf) {
                rf.onclick = async () => {
                    rf.disabled = true; rf.textContent = '同步中...';
                    try {
                        await api('POST', '/api/mumu/sync');
                        finToast('✅ 木木数据已同步');
                        loadAndRender();
                    } catch (e) {
                        finToast('❌ 同步失败：' + (e.message || e), 'error');
                        rf.disabled = false; rf.textContent = '🔄 立即同步木木本地数据';
                    }
                };
            }
            return;
        }

        body.className = 'p-5 overflow-y-auto flex-1 space-y-4';
        body.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span class="text-gray-500">默认仅勾选「尚未录入」或「当月有差异」的月份，避免误改历史已核对数据</span>
            <button id="finMumuRefreshLocal" type="button" class="px-2.5 py-1 rounded-lg border border-gray-200 hover:border-emerald-300 text-gray-600 hover:text-emerald-700">🔄 先刷新木木本地库</button>
        </div>
        <div class="border border-gray-100 rounded-xl overflow-hidden">
            <table class="w-full text-sm">
                <thead class="bg-gray-50 text-xs text-gray-500 border-b border-gray-100">
                    <tr>
                        <th class="px-3 py-2.5 text-center w-10"><input id="finMumuCheckAll" type="checkbox" class="rounded border-gray-300 text-emerald-600"></th>
                        <th class="px-3 py-2.5 text-left font-medium">月份</th>
                        <th class="px-3 py-2.5 text-right font-medium">当前收支统计</th>
                        <th class="px-3 py-2.5 text-right font-medium">木木净支出</th>
                        <th class="px-3 py-2.5 text-right font-medium">差额</th>
                    </tr>
                </thead>
                <tbody class="divide-y divide-gray-50">
                    ${items.map(it => {
                        const hasMumu = it.mumu_count > 0;
                        const diffAbs = Math.abs(it.diff || 0);
                        const isSame = hasMumu && it.has_finance_record && diffAbs < 0.01;
                        const defaultChecked = hasMumu && !isSame && (!it.has_finance_record || it.finance_expense === 0 || it.month === curMonth);
                        return `
                        <tr class="${isSame ? 'bg-gray-50/40 text-gray-400' : 'hover:bg-emerald-50/30'}">
                            <td class="px-3 py-2 text-center">
                                <input type="checkbox" data-fin-mumu-month="${escFin(it.month)}" ${!hasMumu || isSame ? 'disabled' : ''} ${defaultChecked ? 'checked' : ''} class="rounded border-gray-300 text-emerald-600 disabled:opacity-30">
                            </td>
                            <td class="px-3 py-2 font-mono text-gray-800">${escFin(it.month)} ${it.month === curMonth ? '<span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 ml-1">当月</span>' : ''}</td>
                            <td class="px-3 py-2 text-right font-mono">${it.has_finance_record ? finFmtYuan(it.finance_expense) : '<span class="text-xs text-gray-300">未录入</span>'}</td>
                            <td class="px-3 py-2 text-right font-mono text-rose-600">${hasMumu ? `${finFmtYuan(it.mumu_expense)} <span class="text-[10px] text-gray-400">(${it.mumu_count}笔)</span>` : '<span class="text-xs text-gray-300">-</span>'}</td>
                            <td class="px-3 py-2 text-right font-mono text-xs ${isSame ? 'text-emerald-600' : (it.diff > 0 ? 'text-rose-500' : 'text-sky-600')}">
                                ${!hasMumu ? '-' : isSame ? '✓ 已一致' : finFmtYuan(it.diff, true)}
                            </td>
                        </tr>`;
                    }).join('')}
                </tbody>
            </table>
        </div>
        <div class="flex items-center justify-end gap-2.5 pt-2">
            <button id="finMumuCancel" type="button" class="px-4 py-2 rounded-xl border border-gray-200 hover:bg-gray-50 text-gray-600 text-sm">取消</button>
            <button id="finMumuApply" type="button" class="px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-semibold shadow-sm">确认同步选中月份</button>
        </div>`;

        $('#finMumuCancel').onclick = close;
        $('#finMumuRefreshLocal').onclick = async () => {
            const btn = $('#finMumuRefreshLocal');
            btn.disabled = true; btn.textContent = '刷新中...';
            try {
                await api('POST', '/api/mumu/sync');
                finToast('✅ 已从木木本地刷新');
                loadAndRender();
            } catch (e) {
                finToast('❌ 刷新失败：' + (e.message || e), 'error');
                btn.disabled = false; btn.textContent = '🔄 先刷新木木本地库';
            }
        };
        const checkAll = $('#finMumuCheckAll');
        const boxes = () => [...body.querySelectorAll('input[data-fin-mumu-month]:not(:disabled)')];
        checkAll.onchange = () => { boxes().forEach(b => { b.checked = checkAll.checked; }); };

        $('#finMumuApply').onclick = async () => {
            const months = boxes().filter(b => b.checked).map(b => b.dataset.finMumuMonth);
            if (!months.length) {
                finToast('请至少勾选一个需要同步的月份', 'info');
                return;
            }
            const applyBtn = $('#finMumuApply');
            applyBtn.disabled = true; applyBtn.textContent = '同步中...';
            try {
                const res = await api('POST', '/api/finance/sync-mumu', { months });
                close();
                finToast(`✅ 已同步 ${res.count || months.length} 个月的日常消费支出`);
                renderFinancePage();
            } catch (e) {
                finToast('❌ 同步失败：' + (e.message || e), 'error');
                applyBtn.disabled = false; applyBtn.textContent = '确认同步选中月份';
            }
        };
    };

    loadAndRender();
}

// ========== 📋 deayea 工资发放核对弹窗（不起眼入口，仅统计 deayea 对应年月发放与欠发情况） ==========
function finMonthDiff(fromYm, toYm) {
    if (!/^\d{4}-\d{2}$/.test(fromYm || '') || !/^\d{4}-\d{2}$/.test(toYm || '')) return 0;
    const fy = parseInt(fromYm.slice(0, 4), 10), fm = parseInt(fromYm.slice(5, 7), 10);
    const ty = parseInt(toYm.slice(0, 4), 10), tm = parseInt(toYm.slice(5, 7), 10);
    return (ty - fy) * 12 + (tm - fm);
}

function finComputeDeayeaSalaryAudit(records) {
    const TARGET_TAG = 'deayea';
    const paidMap = {}; // forMonth -> [{ payMonth, payDay, amount, note }]
    const legacyNoForMonth = []; // 未填对应年月的历史 deayea 记录（如 2021 年正常发薪期）

    (records || []).forEach(r => {
        if (!r || !r.month) return;
        const tags = Array.isArray(r.salary_tags) ? r.salary_tags : [];
        const items = Array.isArray(r.salary_items) ? r.salary_items : [];

        if (items.length > 0) {
            items.forEach(it => {
                const amt = Number(it?.amount || 0);
                if (Math.abs(amt) < 0.005) return;
                const tag = String(it?.tag || '').trim() || (tags.length === 1 ? String(tags[0] || '').trim() : '');
                if (tag.toLowerCase() !== TARGET_TAG) return;
                let fm = String(it?.for_month || '').trim();
                if (!fm && items.length === 1) fm = String(r.salary_for_month || '').trim();
                const entry = {
                    payMonth: r.month,
                    payDay: Number(it?.pay_day || 0),
                    amount: amt,
                    note: String(it?.note || '').trim(),
                };
                if (/^\d{4}-(0[1-9]|1[0-2])$/.test(fm)) {
                    if (!paidMap[fm]) paidMap[fm] = [];
                    paidMap[fm].push(entry);
                } else {
                    legacyNoForMonth.push(entry);
                }
            });
        } else if (Math.abs(Number(r.salary || 0)) >= 0.005) {
            const isTarget = tags.some(t => String(t || '').trim().toLowerCase() === TARGET_TAG);
            if (!isTarget) return;
            const fm = String(r.salary_for_month || '').trim();
            const entry = {
                payMonth: r.month,
                payDay: Number(r.salary_pay_day || 0),
                amount: Number(r.salary || 0),
                note: String(r.note || '').trim(),
            };
            if (/^\d{4}-(0[1-9]|1[0-2])$/.test(fm)) {
                if (!paidMap[fm]) paidMap[fm] = [];
                paidMap[fm].push(entry);
            } else {
                legacyNoForMonth.push(entry);
            }
        }
    });

    Object.keys(paidMap).forEach(fm => {
        paidMap[fm].sort((a, b) => a.payMonth.localeCompare(b.payMonth) || (a.payDay - b.payDay));
    });
    legacyNoForMonth.sort((a, b) => a.payMonth.localeCompare(b.payMonth));

    const paidMonths = Object.keys(paidMap).sort();
    const curMonth = finCurrentMonthStr();
    const dueEndMonth = finShiftMonth(curMonth, -1); // 工资次月发，默认上月为应发截止月
    const startMonth = paidMonths.length > 0 ? paidMonths[0] : `${curMonth.slice(0, 4)}-01`;
    const endMonth = paidMonths.length > 0 && paidMonths[paidMonths.length - 1] > curMonth
        ? paidMonths[paidMonths.length - 1]
        : curMonth;

    const rows = [];
    const byYear = {};
    const paidList = [];
    const unpaidList = [];
    let cur = startMonth;
    let guard = 0;
    while (cur && cur <= endMonth && guard < 300) {
        guard++;
        const year = cur.slice(0, 4);
        const mNum = parseInt(cur.slice(5, 7), 10);
        const payments = paidMap[cur] || [];
        let status = 'unpaid';
        let totalAmount = 0;
        let lastPayMonth = '';
        let delayMonths = 0;

        if (payments.length > 0) {
            status = 'paid';
            totalAmount = Math.round(payments.reduce((s, p) => s + p.amount, 0) * 100) / 100;
            lastPayMonth = payments[payments.length - 1].payMonth;
            delayMonths = finMonthDiff(cur, lastPayMonth);
        } else if (cur === curMonth) {
            status = 'current';
        } else if (cur > curMonth) {
            status = 'future';
        } else {
            status = 'unpaid';
            delayMonths = finMonthDiff(cur, curMonth);
        }

        const row = { forMonth: cur, year, monthNum: mNum, status, payments, totalAmount, lastPayMonth, delayMonths };
        rows.push(row);
        if (!byYear[year]) byYear[year] = { year, months: Array(12).fill(null), paidCount: 0, unpaidCount: 0 };
        byYear[year].months[mNum - 1] = row;
        if (status === 'paid') {
            byYear[year].paidCount++;
            paidList.push(row);
        } else if (status === 'unpaid') {
            byYear[year].unpaidCount++;
            unpaidList.push(row);
        }
        cur = finShiftMonth(cur, 1);
    }

    const years = Object.values(byYear).sort((a, b) => a.year.localeCompare(b.year));

    // 按年份压缩未发月份（如 2023年：7~9月）
    const unpaidSummaryByYear = years.filter(y => y.unpaidCount > 0).map(y => {
        const nums = y.months.filter(m => m && m.status === 'unpaid').map(m => m.monthNum);
        const ranges = [];
        let s = nums[0], prev = nums[0];
        for (let i = 1; i < nums.length; i++) {
            if (nums[i] === prev + 1) {
                prev = nums[i];
            } else {
                ranges.push(s === prev ? `${s}月` : `${s}~${prev}月`);
                s = prev = nums[i];
            }
        }
        if (nums.length > 0) ranges.push(s === prev ? `${s}月` : `${s}~${prev}月`);
        return { year: y.year, count: nums.length, label: ranges.join('、'), months: nums.map(n => `${y.year}-${String(n).padStart(2, '0')}`) };
    });

    // 近 6 个正常发薪月的参考月均（过滤疫情最低工资等异常低值）
    const normalPaid = paidList.filter(p => p.totalAmount >= 10000);
    const recentPaid = normalPaid.slice(-6);
    const refAvgSalary = recentPaid.length > 0
        ? Math.round((recentPaid.reduce((s, p) => s + p.totalAmount, 0) / recentPaid.length) * 100) / 100
        : 0;

    return {
        startMonth,
        dueEndMonth,
        curMonth,
        years,
        rows,
        paidList,
        unpaidList,
        unpaidSummaryByYear,
        legacyNoForMonth,
        refAvgSalary,
        estUnpaidTotal: refAvgSalary > 0 ? Math.round(refAvgSalary * unpaidList.length * 100) / 100 : 0,
    };
}

async function openFinanceDeayeaSalaryAuditModal() {
    const root = $('#modalRoot');
    let activeTab = 'matrix'; // 'matrix' | 'unpaid' | 'paid'
    let audit = null;

    const close = () => {
        window.removeEventListener('keydown', onKey);
        root.innerHTML = '';
    };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);

    root.innerHTML = `
    <div id="finDeayeaOverlay" class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4">
        <div class="bg-white rounded-2xl shadow-2xl w-full max-w-5xl max-h-[88vh] flex flex-col overflow-hidden">
            <div class="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
                <div>
                    <h3 class="text-base font-bold text-gray-800 flex items-center gap-2">
                        <span>📋 deayea 工资发放核对</span>
                        <span class="px-2 py-0.5 rounded-full text-[11px] font-medium bg-teal-50 text-teal-700 border border-teal-100">仅统计 deayea</span>
                    </h3>
                    <p class="text-xs text-gray-400 mt-0.5">按工资收入中的「对应年月」自动核对已发与未发月份</p>
                </div>
                <button id="finDeayeaClose" type="button" class="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-400 hover:text-gray-700 text-lg">✕</button>
            </div>
            <div id="finDeayeaBody" class="p-6 overflow-y-auto flex-1 text-center text-gray-400 text-sm">正在核对全部历史记录...</div>
        </div>
    </div>`;
    $('#finDeayeaClose').onclick = close;
    $('#finDeayeaOverlay').onclick = (e) => { if (e.target.id === 'finDeayeaOverlay') close(); };

    try {
        const res = await api('GET', '/api/finance/records');
        audit = finComputeDeayeaSalaryAudit(res.records || []);
    } catch (err) {
        const b = $('#finDeayeaBody');
        if (b) b.innerHTML = `<div class="text-rose-600 py-8">加载失败：${escFin(err.message || err)}</div>`;
        return;
    }

    const fmtCellTip = (cell) => {
        if (!cell) return '';
        if (cell.status === 'paid') {
            const lines = [`对应年月：${cell.forMonth}`, `实发合计：${finFmtYuan(cell.totalAmount)}`];
            cell.payments.forEach((p, idx) => {
                const prefix = cell.payments.length > 1 ? `第${idx + 1}笔：` : '实发时间：';
                const dayStr = p.payDay > 0 ? `${p.payMonth}-${String(p.payDay).padStart(2, '0')}` : p.payMonth;
                const parts = [`${prefix}${dayStr}`, finFmtYuan(p.amount)];
                if (p.note && !__financeState.masked) parts.push(p.note);
                lines.push(parts.join(' · '));
            });
            lines.push('点击可编辑实发月份记录');
            return lines.join('\n');
        }
        if (cell.status === 'unpaid') return `${cell.forMonth} 工资尚未发放（距今已过 ${cell.delayMonths} 个月）`;
        if (cell.status === 'current') return `${cell.forMonth} 为本月，尚未跨月结算`;
        return '';
    };

    const drawBody = () => {
        const body = $('#finDeayeaBody');
        if (!body) return;
        const totalDue = audit.paidList.length + audit.unpaidList.length;
        const legacyRange = audit.legacyNoForMonth.length > 0
            ? `${audit.legacyNoForMonth[0].payMonth} ~ ${audit.legacyNoForMonth[audit.legacyNoForMonth.length - 1].payMonth} 共 ${audit.legacyNoForMonth.length} 笔`
            : '';

        const matrixHtml = `
        <div class="overflow-x-auto border border-gray-100 rounded-xl">
            <table class="w-full text-xs text-center border-collapse">
                <thead class="bg-gray-50 text-gray-500">
                    <tr>
                        <th class="px-3 py-2.5 font-semibold text-left border-b border-r border-gray-100 whitespace-nowrap">年份</th>
                        ${Array.from({ length: 12 }, (_, i) => `<th class="px-1.5 py-2.5 font-medium border-b border-gray-100 whitespace-nowrap">${i + 1}月</th>`).join('')}
                        <th class="px-3 py-2.5 font-semibold border-b border-l border-gray-100 whitespace-nowrap">未发</th>
                    </tr>
                </thead>
                <tbody class="divide-y divide-gray-100">
                    ${audit.years.map(y => `
                    <tr class="hover:bg-gray-50/40">
                        <td class="px-3 py-2 font-bold text-gray-700 text-left border-r border-gray-100 whitespace-nowrap">${escFin(y.year)}</td>
                        ${y.months.map(cell => {
                            if (!cell) {
                                return `<td class="px-1 py-2 text-gray-200">-</td>`;
                            }
                            if (cell.status === 'paid') {
                                const shortPay = cell.lastPayMonth.slice(2); // e.g. 26-11
                                const subText = cell.payments.length > 1 ? `${cell.payments.length}笔` : `${shortPay}发`;
                                return `
                                <td class="p-1">
                                    <button type="button" data-deayea-open-pay="${escFin(cell.lastPayMonth)}" title="${escFin(fmtCellTip(cell))}"
                                        class="w-full min-w-[54px] py-1.5 px-1 rounded-lg bg-emerald-50/80 hover:bg-emerald-100 border border-emerald-200/70 transition cursor-pointer flex flex-col items-center">
                                        <span class="font-mono font-semibold text-[11px] text-emerald-700 leading-tight">${__financeState.masked ? '已发' : finFmtYuan(cell.totalAmount)}</span>
                                        <span class="text-[9px] text-emerald-600/75 font-mono leading-tight mt-0.5">${escFin(subText)}</span>
                                    </button>
                                </td>`;
                            }
                            if (cell.status === 'unpaid') {
                                return `
                                <td class="p-1">
                                    <div title="${escFin(fmtCellTip(cell))}"
                                        class="w-full min-w-[54px] py-1.5 px-1 rounded-lg bg-rose-50 border border-rose-200/80 flex flex-col items-center">
                                        <span class="font-semibold text-[11px] text-rose-600 leading-tight">未发</span>
                                        <span class="text-[9px] text-rose-400 font-mono leading-tight mt-0.5">距今${cell.delayMonths}月</span>
                                    </div>
                                </td>`;
                            }
                            return `
                            <td class="p-1">
                                <div title="${escFin(fmtCellTip(cell))}"
                                    class="w-full min-w-[54px] py-1.5 px-1 rounded-lg bg-amber-50/60 border border-amber-200/70 flex flex-col items-center">
                                    <span class="font-medium text-[11px] text-amber-600 leading-tight">本月</span>
                                    <span class="text-[9px] text-amber-500/80 leading-tight mt-0.5">待结算</span>
                                </div>
                            </td>`;
                        }).join('')}
                        <td class="px-3 py-2 font-mono font-bold border-l border-gray-100 whitespace-nowrap ${y.unpaidCount > 0 ? 'text-rose-600 bg-rose-50/40' : 'text-emerald-600'}">
                            ${y.unpaidCount > 0 ? `${y.unpaidCount}月` : '已齐'}
                        </td>
                    </tr>`).join('')}
                </tbody>
            </table>
        </div>

        ${audit.unpaidSummaryByYear.length > 0 ? `
        <div class="mt-4 p-3.5 rounded-xl bg-rose-50/50 border border-rose-100 flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2 text-xs text-rose-800">
                <span class="font-semibold">📌 欠发汇总（共 ${audit.unpaidList.length} 个月）：</span>
                ${audit.unpaidSummaryByYear.map(g => `
                    <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white border border-rose-200 text-rose-700 font-medium">
                        <span>${escFin(g.year)}年</span>
                        <span class="font-mono">${escFin(g.label)}</span>
                        <span class="text-[10px] text-rose-400">(${g.count}月)</span>
                    </span>
                `).join('')}
            </div>
            <button type="button" id="finDeayeaCopyUnpaid" class="px-2.5 py-1 rounded-lg bg-white border border-rose-200 hover:bg-rose-100 text-rose-700 text-xs font-medium transition cursor-pointer shrink-0">📋 复制未发清单</button>
        </div>` : `
        <div class="mt-4 p-3.5 rounded-xl bg-emerald-50 border border-emerald-100 text-xs text-emerald-700 font-medium">
            🎉 截至 ${escFin(audit.dueEndMonth)}，所有应发月份工资均已发放完毕！
        </div>`}`;

        const unpaidHtml = audit.unpaidList.length === 0 ? `
        <div class="py-10 text-center text-emerald-600 text-sm font-medium">🎉 暂无未发月份！</div>` : `
        <div class="flex items-center justify-between mb-2.5">
            <span class="text-xs text-gray-500">共 <b class="text-rose-600">${audit.unpaidList.length}</b> 个应发月份未发放（不含当月 ${escFin(audit.curMonth)}）</span>
            <button type="button" id="finDeayeaCopyUnpaid" class="px-2.5 py-1 rounded-lg bg-rose-50 border border-rose-200 hover:bg-rose-100 text-rose-700 text-xs font-medium transition cursor-pointer">📋 复制未发清单</button>
        </div>
        <div class="overflow-x-auto border border-gray-100 rounded-xl">
            <table class="w-full text-xs text-left border-collapse">
                <thead class="bg-gray-50 text-gray-500">
                    <tr>
                        <th class="px-3.5 py-2.5 font-semibold border-b border-gray-100 w-14">序号</th>
                        <th class="px-3.5 py-2.5 font-semibold border-b border-gray-100">未发对应年月</th>
                        <th class="px-3.5 py-2.5 font-semibold border-b border-gray-100">所属年份</th>
                        <th class="px-3.5 py-2.5 font-semibold border-b border-gray-100 text-right">距今已过</th>
                        <th class="px-3.5 py-2.5 font-semibold border-b border-gray-100 text-right">参考月薪</th>
                    </tr>
                </thead>
                <tbody class="divide-y divide-gray-100">
                    ${audit.unpaidList.map((u, idx) => `
                    <tr class="hover:bg-rose-50/30">
                        <td class="px-3.5 py-2 text-gray-400 font-mono">${idx + 1}</td>
                        <td class="px-3.5 py-2 font-mono font-semibold text-rose-600">${escFin(u.forMonth)}</td>
                        <td class="px-3.5 py-2 text-gray-600">${escFin(u.year)} 年</td>
                        <td class="px-3.5 py-2 text-right font-mono text-gray-600">已过 ${u.delayMonths} 个月</td>
                        <td class="px-3.5 py-2 text-right font-mono text-gray-400">${audit.refAvgSalary > 0 ? `≈ ${finFmtYuan(audit.refAvgSalary)}` : '-'}</td>
                    </tr>`).join('')}
                </tbody>
            </table>
        </div>`;

        const paidHtml = `
        <div class="overflow-x-auto border border-gray-100 rounded-xl">
            <table class="w-full text-xs text-left border-collapse">
                <thead class="bg-gray-50 text-gray-500">
                    <tr>
                        <th class="px-3.5 py-2.5 font-semibold border-b border-gray-100">对应年月</th>
                        <th class="px-3.5 py-2.5 font-semibold border-b border-gray-100 text-right">实发总额</th>
                        <th class="px-3.5 py-2.5 font-semibold border-b border-gray-100">实发年月 / 明细</th>
                        <th class="px-3.5 py-2.5 font-semibold border-b border-gray-100 text-right">延迟</th>
                        <th class="px-3.5 py-2.5 font-semibold border-b border-gray-100">备注</th>
                    </tr>
                </thead>
                <tbody class="divide-y divide-gray-100">
                    ${[...audit.paidList].reverse().map(p => {
                        const notes = p.payments.map(x => x.note).filter(Boolean).join('；');
                        return `
                        <tr class="hover:bg-gray-50/70">
                            <td class="px-3.5 py-2 font-mono font-semibold text-gray-800 whitespace-nowrap">${escFin(p.forMonth)}</td>
                            <td class="px-3.5 py-2 font-mono font-semibold text-emerald-700 text-right whitespace-nowrap">${finFmtYuan(p.totalAmount)}</td>
                            <td class="px-3.5 py-2">
                                <div class="flex flex-wrap gap-1">
                                    ${p.payments.map(it => {
                                        const dt = it.payDay > 0 ? `${it.payMonth}-${String(it.payDay).padStart(2, '0')}` : it.payMonth;
                                        return `<button type="button" data-deayea-open-pay="${escFin(it.payMonth)}" title="点击编辑 ${escFin(it.payMonth)} 记录"
                                            class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-mono text-[11px] transition cursor-pointer">
                                            <span>${escFin(dt)}</span>
                                            ${p.payments.length > 1 ? `<span class="text-emerald-600/80">(${finFmtYuan(it.amount)})</span>` : ''}
                                        </button>`;
                                    }).join('')}
                                </div>
                            </td>
                            <td class="px-3.5 py-2 text-right font-mono whitespace-nowrap ${p.delayMonths > 2 ? 'text-amber-600 font-medium' : 'text-gray-400'}">${p.delayMonths > 0 ? `+${p.delayMonths}月` : '当月'}</td>
                            <td class="px-3.5 py-2 text-gray-500 max-w-[220px] truncate" title="${escFin(finFmtNote(notes))}">${escFin(finFmtNote(notes))}</td>
                        </tr>`;
                    }).join('')}
                </tbody>
            </table>
        </div>`;

        body.innerHTML = `
        <div class="text-left space-y-4">
            <!-- 顶部统计卡 -->
            <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div class="p-3.5 rounded-xl bg-gray-50 border border-gray-100">
                    <div class="text-[11px] text-gray-400">核对区间（应发）</div>
                    <div class="text-sm font-bold text-gray-800 font-mono mt-1">${escFin(audit.startMonth)} ~ ${escFin(audit.dueEndMonth)}</div>
                    <div class="text-[11px] text-gray-400 mt-0.5">共 ${totalDue} 个应发月</div>
                </div>
                <div class="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-100">
                    <div class="text-[11px] text-emerald-700/80">已发放月数</div>
                    <div class="text-xl font-bold text-emerald-600 mt-0.5">${audit.paidList.length} <span class="text-xs font-normal">个月</span></div>
                    <div class="text-[11px] text-emerald-600/75 mt-0.5">最近发到 ${escFin(audit.paidList.length ? audit.paidList[audit.paidList.length - 1].forMonth : '-')}</div>
                </div>
                <div class="p-3.5 rounded-xl bg-rose-50/70 border border-rose-100">
                    <div class="text-[11px] text-rose-700/80">尚未发放</div>
                    <div class="text-xl font-bold text-rose-600 mt-0.5">${audit.unpaidList.length} <span class="text-xs font-normal">个月</span></div>
                    <div class="text-[11px] text-rose-500/80 mt-0.5">另 ${escFin(audit.curMonth)} 为本月待结算</div>
                </div>
                <div class="p-3.5 rounded-xl bg-amber-50/60 border border-amber-100">
                    <div class="text-[11px] text-amber-700/80">参考待发估算</div>
                    <div class="text-lg font-bold text-amber-700 font-mono mt-1">${audit.estUnpaidTotal > 0 ? `≈ ${finFmtYuan(audit.estUnpaidTotal)}` : '-'}</div>
                    <div class="text-[11px] text-amber-600/80 mt-0.5">${audit.refAvgSalary > 0 ? `按近6月均 ${finFmtYuan(audit.refAvgSalary)}/月` : '暂无参考均值'}</div>
                </div>
            </div>

            <!-- 视图切换 -->
            <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="inline-flex bg-gray-100 p-0.5 rounded-xl text-xs">
                    <button type="button" data-deayea-tab="matrix" class="px-3 py-1.5 rounded-lg font-medium transition cursor-pointer ${activeTab === 'matrix' ? 'bg-white text-emerald-600 shadow-sm' : 'text-gray-500 hover:text-gray-800'}">📊 年月总览表</button>
                    <button type="button" data-deayea-tab="unpaid" class="px-3 py-1.5 rounded-lg font-medium transition cursor-pointer ${activeTab === 'unpaid' ? 'bg-white text-rose-600 shadow-sm' : 'text-gray-500 hover:text-gray-800'}">❗ 未发清单 (${audit.unpaidList.length})</button>
                    <button type="button" data-deayea-tab="paid" class="px-3 py-1.5 rounded-lg font-medium transition cursor-pointer ${activeTab === 'paid' ? 'bg-white text-emerald-600 shadow-sm' : 'text-gray-500 hover:text-gray-800'}">✅ 已发明细 (${audit.paidList.length})</button>
                </div>
                ${legacyRange ? `<div class="text-[11px] text-gray-400">注：${escFin(legacyRange)} 未填对应年月的早期按月发薪记录已自动忽略</div>` : ''}
            </div>

            ${activeTab === 'matrix' ? matrixHtml : activeTab === 'unpaid' ? unpaidHtml : paidHtml}
        </div>`;

        $$('[data-deayea-tab]').forEach(btn => {
            btn.onclick = () => {
                activeTab = btn.dataset.deayeaTab;
                drawBody();
            };
        });
        $$('[data-deayea-open-pay]').forEach(btn => {
            btn.onclick = () => {
                const pm = btn.dataset.deayeaOpenPay;
                close();
                openFinanceMonthModal(pm);
            };
        });
        const copyBtn = $('#finDeayeaCopyUnpaid');
        if (copyBtn) {
            copyBtn.onclick = async () => {
                const lines = [
                    `deayea 未发工资年月清单（统计区间 ${audit.startMonth} ~ ${audit.dueEndMonth}，共 ${audit.unpaidList.length} 个月）：`,
                    ...audit.unpaidSummaryByYear.map(g => `- ${g.year}年（${g.count}个月）：${g.months.join('、')}`),
                    `（另 ${audit.curMonth} 为本月待结算）`,
                ];
                try {
                    await navigator.clipboard.writeText(lines.join('\n'));
                    finToast('📋 已复制未发工资清单到剪贴板');
                } catch (_) {
                    finToast('复制失败，请手动查看清单', 'error');
                }
            };
        }
    };

    drawBody();
}
