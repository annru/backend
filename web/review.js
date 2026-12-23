// ========== ✨ 其他 -> 年度复盘模块（跨全站 8 大模块数据聚合 + 可持续更新复盘 + 版本轨迹 + 个人复盘笔记） ==========

const __reviewState = {
    year: String(new Date().getFullYear()),
    yearScrollLeft: 0,
    charts: [],
    resizeHandler: null,
};

function escRev(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function revFmtYuan(v, showSign = false) {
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

function revSignedColor(v) {
    const n = Number(v || 0);
    if (n > 0.004) return 'text-emerald-600';
    if (n < -0.004) return 'text-rose-600';
    return 'text-gray-500';
}

function revFmtDateTime(ms) {
    if (!ms) return '';
    return fmtTime(ms, 'YYYY-MM-DD HH:mm');
}

function revDisposeCharts() {
    __reviewState.charts.forEach(c => { try { c.dispose(); } catch (_) {} });
    __reviewState.charts = [];
}

function revToast(msg, type = 'success') {
    const el = document.createElement('div');
    const cls = type === 'error'
        ? 'bg-rose-600 text-white'
        : type === 'info'
            ? 'bg-gray-800 text-white'
            : 'bg-emerald-600 text-white';
    el.className = `fixed bottom-6 right-6 z-[70] px-4 py-2.5 rounded-xl shadow-lg text-sm font-medium transition-opacity duration-300 ${cls}`;
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; }, 2500);
    setTimeout(() => { el.remove(); }, 2900);
}

// 轻量 Markdown 渲染（仅用于展示后端生成的结构化复盘报告）
function revRenderMarkdown(md) {
    const lines = String(md || '').split('\n');
    let html = '';
    let inList = false;
    const inline = (s) => escRev(s).replace(/\*\*(.+?)\*\*/g, '<strong class="font-semibold text-gray-900">$1</strong>');
    for (const raw of lines) {
        const line = raw.trimEnd();
        if (line.startsWith('# ')) {
            if (inList) { html += '</ul>'; inList = false; }
            html += `<h2 class="text-lg font-bold text-gray-900 mb-2">${inline(line.slice(2))}</h2>`;
        } else if (line.startsWith('## ')) {
            if (inList) { html += '</ul>'; inList = false; }
            html += `<h3 class="text-sm font-bold text-emerald-700 mt-4 mb-2 flex items-center gap-1.5">${inline(line.slice(3))}</h3>`;
        } else if (line.startsWith('### ')) {
            if (inList) { html += '</ul>'; inList = false; }
            html += `<h4 class="text-xs font-bold text-gray-700 mt-3 mb-1">${inline(line.slice(4))}</h4>`;
        } else if (line.startsWith('> ')) {
            if (inList) { html += '</ul>'; inList = false; }
            html += `<div class="text-xs text-gray-500 bg-gray-50 border-l-2 border-emerald-400 pl-3 py-1 my-1 rounded-r">${inline(line.slice(2))}</div>`;
        } else if (line.startsWith('- ') || /^\d+\.\s+/.test(line)) {
            if (!inList) { html += '<ul class="space-y-1.5 text-sm text-gray-600 leading-relaxed pl-4 list-disc">'; inList = true; }
            const content = line.startsWith('- ') ? line.slice(2) : line.replace(/^\d+\.\s+/, '');
            html += `<li>${inline(content)}</li>`;
        } else if (line.trim() === '') {
            if (inList) { html += '</ul>'; inList = false; }
        } else {
            if (inList) { html += '</ul>'; inList = false; }
            html += `<p class="text-sm text-gray-600 leading-relaxed my-1.5">${inline(line)}</p>`;
        }
    }
    if (inList) html += '</ul>';
    return html;
}

function revTopPills(items, unit, colorCls = 'bg-gray-100 text-gray-700') {
    if (!items || !items.length) return '<span class="text-xs text-gray-300">暂无</span>';
    return `<div class="flex flex-wrap gap-1.5">${items.map(it =>
        `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] ${colorCls}">${escRev(it.name)}<span class="opacity-65 font-mono">${it.count}${escRev(unit)}</span></span>`
    ).join('')}</div>`;
}

// ========== 主页面渲染 ==========
async function renderAnnualReviewPage() {
    revDisposeCharts();
    const view = $('#view');

    const [yearsRes, data] = await Promise.all([
        api('GET', '/api/review/years').catch(() => ({ years: [{ year: __reviewState.year, has_review: false }] })),
        api('GET', `/api/review/${encodeURIComponent(__reviewState.year)}`),
    ]);

    const yearsList = yearsRes?.years || [{ year: __reviewState.year, has_review: data.has_review }];
    const hasReview = !!data.has_review;
    const rev = data.review;
    const snap = hasReview ? rev.snapshot : data.live_snapshot;
    const live = data.live_snapshot;
    const prev = data.prev_snapshot;
    const pendingDiffs = data.pending_diffs || [];
    const hasUpdates = !!data.has_updates;
    const history = data.history || [];
    const aiEnabled = !!data.ai_enabled;

    view.innerHTML = `
    <div class="space-y-5">
        <!-- 顶部标题与主操作栏 -->
        <div class="flex flex-wrap items-start justify-between gap-4">
            <div>
                <h1 class="text-2xl font-bold text-gray-800 flex items-center gap-2">✨ 年度复盘</h1>
                <p class="text-sm text-gray-400 mt-1">聚合收支、网球、饮食、健康、旅行、日记、人际与专题全站数据 · 随时更新复盘且保留手写感悟</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                ${hasReview ? `
                    <a href="/api/review/${encodeURIComponent(data.year)}/export" class="px-3.5 py-2 rounded-xl bg-white border border-gray-200 hover:border-emerald-300 hover:text-emerald-700 text-gray-700 text-sm font-medium transition shadow-sm flex items-center gap-1.5">
                        <span>📤</span><span>导出 Markdown</span>
                    </a>
                    ${aiEnabled ? `
                    <button id="revAIBtn" class="px-3.5 py-2 rounded-xl bg-indigo-50 border border-indigo-200 hover:bg-indigo-500 hover:text-white text-indigo-700 text-sm font-medium transition shadow-sm flex items-center gap-1.5">
                        <span>🤖</span><span>${rev.ai_report ? '重新生成 AI 复盘' : 'AI 深度复盘'}</span>
                    </button>` : ''}
                    <button id="revRefreshBtn" class="px-4 py-2 rounded-xl ${hasUpdates ? 'bg-amber-500 hover:bg-amber-600' : 'bg-emerald-500 hover:bg-emerald-600'} text-white text-sm font-semibold transition shadow-sm flex items-center gap-1.5">
                        <span>🔄</span><span>${hasUpdates ? '更新复盘（有新数据）' : '更新复盘数据'}</span>
                    </button>
                ` : `
                    <button id="revGenerateBtn" class="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-semibold transition shadow-sm flex items-center gap-1.5">
                        <span>✨</span><span>生成 ${escRev(data.year)} 年度复盘</span>
                    </button>
                `}
            </div>
        </div>

        <!-- 年份切换条（单行横向滑动 + 两侧箭头） -->
        <div class="bg-white rounded-2xl border border-gray-100 px-4 py-3 flex items-center gap-3">
            <span class="text-xs text-gray-400 shrink-0 whitespace-nowrap">选择年份</span>
            <div class="flex-1 min-w-0 flex items-center gap-1.5">
                <button id="revYearPrev" type="button" title="向左滑动查看更多年份" class="hidden w-7 h-7 rounded-lg border border-gray-200 bg-white hover:bg-emerald-50 hover:border-emerald-300 hover:text-emerald-600 text-gray-500 text-base leading-none shrink-0 items-center justify-center transition shadow-sm">‹</button>
                <div id="revYearTrack" class="flex-1 min-w-0 flex items-center gap-1.5 overflow-x-auto no-scrollbar scroll-smooth py-0.5">
                    ${yearsList.map(item => {
                        const active = item.year === data.year;
                        return `
                        <button data-rev-year="${escRev(item.year)}" class="shrink-0 whitespace-nowrap px-3 py-1.5 rounded-xl text-sm font-medium transition flex items-center gap-1.5 ${active ? 'bg-emerald-500 text-white shadow-sm' : 'bg-gray-50 text-gray-600 hover:bg-gray-100'}">
                            <span>${escRev(item.year)} 年</span>
                            ${item.has_review ? `<span class="text-[10px] px-1.5 py-0.2 rounded-full ${active ? 'bg-white/25 text-white' : 'bg-emerald-100 text-emerald-700'}">v${item.version}</span>` : ''}
                        </button>`;
                    }).join('')}
                </div>
                <button id="revYearNext" type="button" title="向右滑动查看更早年份" class="hidden w-7 h-7 rounded-lg border border-gray-200 bg-white hover:bg-emerald-50 hover:border-emerald-300 hover:text-emerald-600 text-gray-500 text-base leading-none shrink-0 items-center justify-center transition shadow-sm">›</button>
            </div>
            <div class="text-xs text-gray-400 shrink-0 whitespace-nowrap hidden md:block">
                ${hasReview
                    ? `当前版本 <span class="font-semibold text-gray-700">v${rev.version}</span> · 上次更新 ${escRev(revFmtDateTime(rev.generated_at))}`
                    : `实时扫描：已覆盖 <span class="font-semibold text-gray-700">${live.active_modules}/8</span> 个模块 · 共 <span class="font-semibold text-gray-700">${live.total_data_points}</span> 条记录`}
            </div>
        </div>

        <!-- 数据变动提醒横幅（已有复盘且检测到新数据时显示） -->
        ${hasReview && hasUpdates ? `
        <div class="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div class="space-y-1.5">
                <div class="text-sm font-semibold text-amber-800 flex items-center gap-1.5">
                    <span>🔔</span>
                    <span>检测到 ${escRev(data.year)} 年数据自上次复盘（v${rev.version}）后有更新</span>
                </div>
                <div class="flex flex-wrap gap-1.5">
                    ${pendingDiffs.map(d => `
                        <span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white border border-amber-200 text-xs text-amber-800">
                            ${escRev(d.module)}${escRev(d.label)} <b class="font-mono text-emerald-700">${escRev(d.delta)}</b>
                        </span>
                    `).join('')}
                </div>
            </div>
            <button id="revBannerUpdateBtn" class="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-semibold transition shadow-sm shrink-0">
                🔄 立即更新复盘（保留手写感悟）
            </button>
        </div>` : ''}

        ${!hasReview
            ? renderReviewEmptyHero(data, live)
            : renderReviewContent(data, rev, snap, prev, history)}
    </div>`;

    // 绑定年份切换与单行滑动箭头
    const yearTrack = $('#revYearTrack');
    const yearPrev = $('#revYearPrev');
    const yearNext = $('#revYearNext');
    const updateYearArrows = () => {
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
        if (__reviewState.yearScrollLeft > 0) {
            yearTrack.scrollLeft = __reviewState.yearScrollLeft;
        }
        const activeBtn = yearTrack.querySelector(`[data-rev-year="${CSS.escape(data.year)}"]`);
        if (activeBtn) {
            const btnLeft = activeBtn.offsetLeft;
            const btnRight = btnLeft + activeBtn.offsetWidth;
            if (btnLeft < yearTrack.scrollLeft || btnRight > yearTrack.scrollLeft + yearTrack.clientWidth) {
                activeBtn.scrollIntoView({ inline: 'nearest', block: 'nearest' });
            }
        }
        yearTrack.addEventListener('scroll', () => {
            __reviewState.yearScrollLeft = yearTrack.scrollLeft;
            updateYearArrows();
        });
        yearTrack.addEventListener('wheel', (e) => {
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && yearTrack.scrollWidth > yearTrack.clientWidth) {
                e.preventDefault();
                yearTrack.scrollBy({ left: e.deltaY * 1.4, behavior: 'smooth' });
            }
        }, { passive: false });
        if (yearPrev) {
            yearPrev.onclick = () => {
                yearTrack.scrollBy({ left: -Math.max(220, Math.round(yearTrack.clientWidth * 0.7)), behavior: 'smooth' });
            };
        }
        if (yearNext) {
            yearNext.onclick = () => {
                yearTrack.scrollBy({ left: Math.max(220, Math.round(yearTrack.clientWidth * 0.7)), behavior: 'smooth' });
            };
        }
        requestAnimationFrame(updateYearArrows);
        if (__reviewState.yearResizeHandler) {
            window.removeEventListener('resize', __reviewState.yearResizeHandler);
        }
        __reviewState.yearResizeHandler = updateYearArrows;
        window.addEventListener('resize', __reviewState.yearResizeHandler);
    }

    $$('[data-rev-year]').forEach(btn => {
        btn.onclick = () => {
            if (yearTrack) __reviewState.yearScrollLeft = yearTrack.scrollLeft;
            __reviewState.year = btn.dataset.revYear;
            renderAnnualReviewPage();
        };
    });

    const triggerGenerateOrUpdate = async (btnEl) => {
        const oldText = btnEl ? btnEl.innerHTML : '';
        if (btnEl) { btnEl.disabled = true; btnEl.textContent = hasReview ? '更新中...' : '生成中...'; }
        try {
            const res = await api('POST', `/api/review/${encodeURIComponent(data.year)}/generate`);
            const ver = res?.review?.version || 1;
            const summary = res?.diff_summary || '';
            revToast(hasReview ? `已更新至 v${ver}（${summary}）` : `已生成 ${data.year} 年度复盘（v1）`);
            renderAnnualReviewPage();
        } catch (err) {
            revToast('操作失败：' + err.message, 'error');
            if (btnEl) { btnEl.disabled = false; btnEl.innerHTML = oldText; }
        }
    };

    if ($('#revGenerateBtn')) $('#revGenerateBtn').onclick = () => triggerGenerateOrUpdate($('#revGenerateBtn'));
    if ($('#revHeroGenerateBtn')) $('#revHeroGenerateBtn').onclick = () => triggerGenerateOrUpdate($('#revHeroGenerateBtn'));
    if ($('#revRefreshBtn')) $('#revRefreshBtn').onclick = () => triggerGenerateOrUpdate($('#revRefreshBtn'));
    if ($('#revBannerUpdateBtn')) $('#revBannerUpdateBtn').onclick = () => triggerGenerateOrUpdate($('#revBannerUpdateBtn'));

    if (hasReview) {
        bindReviewInteractiveHandlers(data, rev, snap);
        initReviewCharts(snap);
    }
}

function renderReviewEmptyHero(data, live) {
    const cards = [
        { icon: '💰', name: '收支统计', val: `${live.finance.recorded_months} 个月`, sub: live.finance.recorded_months ? `结余 ${revFmtYuan(live.finance.net_savings, true)}` : '暂无记录' },
        { icon: '🎾', name: '网球日志', val: `${live.tennis.total_sessions} 场`, sub: live.tennis.total_sessions ? `${live.tennis.total_hours} 小时` : '暂无记录' },
        { icon: '🥗', name: '健康饮食', val: `${live.diet.total_records} 餐`, sub: live.diet.active_days ? `覆盖 ${live.diet.active_days} 天` : '暂无记录' },
        { icon: '🏥', name: '健康档案', val: `${live.health.visit_count} 次`, sub: live.health.visit_count ? `费用 ${revFmtYuan(live.health.total_cost)}` : '暂无记录' },
        { icon: '✈️', name: '我的旅行', val: `${live.trip.total_tickets} 张票`, sub: live.trip.total_distance_km ? `${live.trip.total_distance_km} km` : '暂无记录' },
        { icon: '📔', name: '我的日记', val: `${live.diary.total_count} 篇`, sub: live.diary.total_words ? `共 ${live.diary.total_words} 字` : '暂无记录' },
        { icon: '🤝', name: '人际关系', val: `${live.relation.interaction_count} 次`, sub: live.relation.contacted_people ? `${live.relation.contacted_people} 位朋友` : '暂无记录' },
        { icon: '📁', name: '专题影像', val: `${live.topic.total_items} 件`, sub: live.topic.active_topics ? `${live.topic.active_topics} 个专题` : '暂无记录' },
    ];
    return `
    <div class="bg-white rounded-3xl border border-gray-100 p-8 text-center space-y-6">
        <div class="max-w-xl mx-auto space-y-2">
            <div class="text-4xl">🧭</div>
            <h2 class="text-xl font-bold text-gray-800">开启你的 ${escRev(data.year)} 年度全景复盘</h2>
            <p class="text-sm text-gray-400">
                系统已从 8 个模块扫描到 <b>${live.total_data_points}</b> 条 ${escRev(data.year)} 年记录（覆盖 <b>${live.active_modules}/8</b> 个模块）。
                ${data.is_current ? '即使本年尚未结束，也可以先生成初版复盘，后续新增数据后随时点击「更新复盘」同步增量变化，手写感悟不会丢失。' : '点击下方按钮一键生成完整年度数据报告与复盘笔记。'}
            </p>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 max-w-3xl mx-auto text-left">
            ${cards.map(c => `
                <div class="rounded-2xl border border-gray-100 bg-gray-50/70 p-3.5">
                    <div class="text-xs text-gray-400">${c.icon} ${c.name}</div>
                    <div class="text-lg font-bold text-gray-800 mt-1">${c.val}</div>
                    <div class="text-[11px] text-gray-400 mt-0.5 truncate">${c.sub}</div>
                </div>
            `).join('')}
        </div>

        <div>
            <button id="revHeroGenerateBtn" class="px-6 py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-semibold shadow-md transition inline-flex items-center gap-2">
                <span>✨</span><span>一键生成 ${escRev(data.year)} 年度复盘</span>
            </button>
        </div>
    </div>`;
}

function renderReviewContent(data, rev, snap, prev, history) {
    const f = snap.finance;
    const t = snap.tennis;
    const d = snap.diet;
    const h = snap.health;
    const tr = snap.trip;
    const dy = snap.diary;
    const rl = snap.relation;
    const tp = snap.topic;

    const allKeywords = Array.from(new Set([...(rev.user_keywords || []), ...(snap.keywords || [])]));
    const yoyTag = (cur, old, formatter) => {
        if (old == null || old === 0) return '';
        const diff = cur - old;
        if (Math.abs(diff) < 0.01) return `<span class="text-[11px] text-gray-400">持平去年</span>`;
        const cls = diff > 0 ? 'text-emerald-600 bg-emerald-50' : 'text-rose-600 bg-rose-50';
        return `<span class="text-[11px] px-1.5 py-0.5 rounded-full ${cls}">同比 ${formatter(diff)}</span>`;
    };

    return `
    <!-- 年度封面总览卡 -->
    <div class="bg-gradient-to-br from-emerald-600 via-teal-600 to-cyan-700 rounded-3xl p-6 text-white shadow-sm space-y-5">
        <div class="flex flex-wrap items-start justify-between gap-4">
            <div class="space-y-2">
                <div class="flex flex-wrap items-center gap-2">
                    <span class="text-2xl font-extrabold tracking-tight">${escRev(rev.year)} 年度复盘</span>
                    <span class="px-2.5 py-0.5 rounded-full bg-white/20 text-xs font-semibold">第 v${rev.version} 次复盘</span>
                    <span class="px-2.5 py-0.5 rounded-full text-xs font-medium ${rev.status === 'finalized' ? 'bg-amber-300/30 text-amber-100' : 'bg-white/15 text-emerald-50'}">
                        ${rev.status === 'finalized' ? '🔒 已定稿归档' : '🌱 进行中 · 可随时更新'}
                    </span>
                </div>
                <div class="text-xs text-emerald-100">
                    覆盖 ${snap.active_modules} / 8 个模块 · 共 ${snap.total_data_points} 条记录 · 数据刷新于 ${escRev(revFmtDateTime(rev.generated_at))}
                </div>
                ${allKeywords.length ? `
                <div class="flex flex-wrap gap-1.5 pt-1">
                    ${allKeywords.map(k => `<span class="px-2.5 py-0.5 rounded-full bg-white/15 backdrop-blur-sm text-xs font-medium"># ${escRev(k)}</span>`).join('')}
                </div>` : ''}
            </div>
            ${rev.user_score > 0 ? `
            <div class="bg-white/15 backdrop-blur-sm rounded-2xl px-4 py-2.5 text-center shrink-0">
                <div class="text-[11px] text-emerald-100">年度自评分</div>
                <div class="text-2xl font-extrabold leading-tight">${rev.user_score}<span class="text-sm font-normal opacity-75"> / 10</span></div>
            </div>` : ''}
        </div>

        ${rev.user_summary ? `
        <div class="bg-white/10 rounded-2xl px-4 py-3 text-sm text-white/95 leading-relaxed border border-white/15">
            “ ${escRev(rev.user_summary)} ”
        </div>` : ''}

        <!-- 4 大核心 KPI 速览 -->
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div class="bg-white/12 backdrop-blur-sm rounded-2xl p-4 border border-white/10">
                <div class="text-xs text-emerald-100">💰 年度净结余</div>
                <div class="text-xl font-bold font-mono mt-1">${revFmtYuan(f.net_savings, true)}</div>
                <div class="text-[11px] text-emerald-100/80 mt-1">已录 ${f.recorded_months} 月 · 储蓄率 ${(f.savings_rate || 0).toFixed(1)}%</div>
            </div>
            <div class="bg-white/12 backdrop-blur-sm rounded-2xl p-4 border border-white/10">
                <div class="text-xs text-emerald-100">🎾 网球上场</div>
                <div class="text-xl font-bold font-mono mt-1">${t.total_sessions} 场</div>
                <div class="text-[11px] text-emerald-100/80 mt-1">约 ${t.total_hours || 0} 小时 · 陪练 ${revFmtYuan(t.coach_income)}</div>
            </div>
            <div class="bg-white/12 backdrop-blur-sm rounded-2xl p-4 border border-white/10">
                <div class="text-xs text-emerald-100">🥗 饮食 & ✈️ 旅行</div>
                <div class="text-xl font-bold font-mono mt-1">${d.total_records} 餐 · ${Math.round(tr.total_distance_km || 0)} km</div>
                <div class="text-[11px] text-emerald-100/80 mt-1">饮食 ${d.active_days} 天 · 票根 ${tr.total_tickets} 张</div>
            </div>
            <div class="bg-white/12 backdrop-blur-sm rounded-2xl p-4 border border-white/10">
                <div class="text-xs text-emerald-100">📔 日记 & 🤝 人际</div>
                <div class="text-xl font-bold font-mono mt-1">${dy.total_count} 篇 · ${rl.interaction_count} 次</div>
                <div class="text-[11px] text-emerald-100/80 mt-1">日记 ${dy.total_words} 字 · 联系 ${rl.contacted_people} 人</div>
            </div>
        </div>
    </div>

    <!-- 跨模块可视化图表 -->
    <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div class="lg:col-span-2 bg-white rounded-2xl border border-gray-100 p-5">
            <div class="flex items-center justify-between mb-3">
                <h2 class="text-sm font-bold text-gray-800">📊 ${escRev(rev.year)} 全年 12 个月生活节奏</h2>
                <span class="text-xs text-gray-400">饮食 / 网球 / 旅行 / 日记 / 人际 / 影像</span>
            </div>
            <div id="revPulseChart" style="height:260px;"></div>
        </div>
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="flex items-center justify-between mb-3">
                <h2 class="text-sm font-bold text-gray-800">🕸️ 八维生活覆盖雷达</h2>
                <span class="text-xs text-gray-400">活跃模块 ${snap.active_modules}/8</span>
            </div>
            <div id="revRadarChart" style="height:260px;"></div>
        </div>
    </div>

    <!-- 8 大模块全景卡片 -->
    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <!-- 1. 收支财务 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-5 space-y-3">
            <div class="flex items-center justify-between">
                <a href="#/other/finance" class="text-sm font-bold text-gray-800 hover:text-emerald-600 transition">💰 收支与财务 →</a>
                <div class="flex items-center gap-1.5">
                    ${prev && prev.finance.recorded_months > 0 ? yoyTag(f.net_savings, prev.finance.net_savings, v => revFmtYuan(v, true)) : ''}
                    <span class="text-xs text-gray-400">已录 ${f.recorded_months}/12 月</span>
                </div>
            </div>
            ${f.recorded_months === 0 ? `<div class="text-xs text-gray-400 py-4">本年暂无收支统计记录</div>` : `
            <div class="grid grid-cols-3 gap-2.5 bg-gray-50 rounded-xl p-3">
                <div><div class="text-[11px] text-gray-400">总收入</div><div class="font-bold font-mono text-emerald-600">${revFmtYuan(f.total_income)}</div></div>
                <div><div class="text-[11px] text-gray-400">总支出</div><div class="font-bold font-mono text-rose-600">${revFmtYuan(f.total_expense)}</div></div>
                <div><div class="text-[11px] text-gray-400">净结余</div><div class="font-bold font-mono ${revSignedColor(f.net_savings)}">${revFmtYuan(f.net_savings, true)}</div></div>
            </div>
            <div class="text-xs text-gray-600 space-y-1.5">
                <div class="flex justify-between"><span>工资收入 / 网球陪练</span><span class="font-mono">${revFmtYuan(f.salary)} / ${revFmtYuan(f.tennis_coach)}</span></div>
                <div class="flex justify-between"><span>投资净盈亏（天天 / 东财）</span><span class="font-mono ${revSignedColor(f.invest_total)}">${revFmtYuan(f.invest_total, true)}（${revFmtYuan(f.invest_tiantian, true)} / ${revFmtYuan(f.invest_eastmoney, true)}）</span></div>
                <div class="flex justify-between"><span>日常消费 / 贷款利息</span><span class="font-mono">${revFmtYuan(f.living_expense)} / ${revFmtYuan(f.loan_interest)}</span></div>
                ${f.best_net_month ? `<div class="text-[11px] text-gray-400 pt-1">最佳结余月：<b>${escRev(f.best_net_month)}</b>（${revFmtYuan(f.best_net_value, true)}） · 最高支出月：<b>${escRev(f.max_spend_month)}</b>（${revFmtYuan(f.max_spend_value)}）</div>` : ''}
            </div>`}
        </div>

        <!-- 2. 网球运动 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-5 space-y-3">
            <div class="flex items-center justify-between">
                <a href="#/tennis" class="text-sm font-bold text-gray-800 hover:text-emerald-600 transition">🎾 网球运动 →</a>
                <div class="flex items-center gap-1.5">
                    ${prev && prev.tennis.total_sessions > 0 ? yoyTag(t.total_sessions, prev.tennis.total_sessions, v => (v > 0 ? '+' : '') + v + '场') : ''}
                    <span class="text-xs text-gray-400">${t.total_hours || 0} 小时</span>
                </div>
            </div>
            ${t.total_sessions === 0 && t.watch_count === 0 ? `<div class="text-xs text-gray-400 py-4">本年暂无网球记录</div>` : `
            <div class="grid grid-cols-3 gap-2.5 bg-gray-50 rounded-xl p-3">
                <div><div class="text-[11px] text-gray-400">总上场</div><div class="font-bold font-mono text-gray-800">${t.total_sessions} 场</div></div>
                <div><div class="text-[11px] text-gray-400">约球 / 陪练</div><div class="font-bold font-mono text-gray-800">${t.normal_sessions} / ${t.coach_sessions}</div></div>
                <div><div class="text-[11px] text-gray-400">陪练收入</div><div class="font-bold font-mono text-emerald-600">${revFmtYuan(t.coach_income)}</div></div>
            </div>
            <div class="space-y-2 text-xs">
                <div><div class="text-gray-400 mb-1">最常约球友（全年共 ${t.unique_partners} 位）</div>${revTopPills(t.top_partners, '场', 'bg-emerald-50 text-emerald-700')}</div>
                <div><div class="text-gray-400 mb-1">常驻球场（共 ${t.unique_courts} 座）</div>${revTopPills(t.top_courts, '次', 'bg-amber-50 text-amber-700')}</div>
                ${(t.peak_month || t.watch_count > 0) ? `<div class="text-[11px] text-gray-400">最燃月份：<b>${escRev(t.peak_month || '-')}</b>（${t.peak_month_count}场）${t.watch_count ? ` · 现场观赛 ${t.watch_count} 场（${revFmtYuan(t.watch_spend)}）` : ''}${t.video_count ? ` · 专题视频 ${t.video_count} 部` : ''}</div>` : ''}
            </div>`}
        </div>

        <!-- 3. 健康饮食 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-5 space-y-3">
            <div class="flex items-center justify-between">
                <a href="#/diet" class="text-sm font-bold text-gray-800 hover:text-emerald-600 transition">🥗 健康饮食 →</a>
                <span class="text-xs text-gray-400">覆盖 ${d.active_days} 天 · ${d.photo_count} 张照片</span>
            </div>
            ${d.total_records === 0 ? `<div class="text-xs text-gray-400 py-4">本年暂无饮食记录</div>` : `
            <div class="grid grid-cols-4 gap-2 bg-gray-50 rounded-xl p-3 text-center">
                <div><div class="text-[11px] text-gray-400">总餐次</div><div class="font-bold font-mono text-gray-800">${d.total_records}</div></div>
                <div><div class="text-[11px] text-gray-400">在家做</div><div class="font-bold font-mono text-emerald-600">${d.home_cook_count}</div></div>
                <div><div class="text-[11px] text-gray-400">堂食</div><div class="font-bold font-mono text-amber-600">${d.dine_in_count}</div></div>
                <div><div class="text-[11px] text-gray-400">外卖</div><div class="font-bold font-mono text-blue-600">${d.takeout_count}</div></div>
            </div>
            <div class="space-y-2 text-xs">
                <div><div class="text-gray-400 mb-1">年度最常打卡店铺</div>${revTopPills(d.top_shops, '次', 'bg-orange-50 text-orange-700')}</div>
                ${d.top_tags?.length ? `<div><div class="text-gray-400 mb-1">高频饮食标签</div>${revTopPills(d.top_tags, '次', 'bg-gray-100 text-gray-600')}</div>` : ''}
            </div>`}
        </div>

        <!-- 4. 旅行足迹 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-5 space-y-3">
            <div class="flex items-center justify-between">
                <a href="#/trip/stats" class="text-sm font-bold text-gray-800 hover:text-emerald-600 transition">✈️ 我的旅行 →</a>
                <span class="text-xs text-gray-400">${tr.total_tickets} 张票根</span>
            </div>
            ${tr.total_tickets === 0 ? `<div class="text-xs text-gray-400 py-4">本年暂无旅行票务记录</div>` : `
            <div class="grid grid-cols-3 gap-2.5 bg-gray-50 rounded-xl p-3">
                <div><div class="text-[11px] text-gray-400">出行总里程</div><div class="font-bold font-mono text-blue-600">${Math.round(tr.total_distance_km || 0)} km</div></div>
                <div><div class="text-[11px] text-gray-400">旅行花费</div><div class="font-bold font-mono text-gray-800">${revFmtYuan(tr.total_spending)}</div></div>
                <div><div class="text-[11px] text-gray-400">住宿 / 门票</div><div class="font-bold font-mono text-gray-800">${tr.hotel_nights}晚 / ${tr.event_tickets}场</div></div>
            </div>
            <div class="space-y-2 text-xs">
                ${tr.longest_trip ? `<div class="text-gray-600">最远单程：<b>${escRev(tr.longest_trip)}</b>（${Math.round(tr.longest_km)} km）</div>` : ''}
                <div><div class="text-gray-400 mb-1">高频目的地</div>${revTopPills(tr.top_destinations, '次', 'bg-sky-50 text-sky-700')}</div>
            </div>`}
        </div>

        <!-- 5. 我的日记 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-5 space-y-3">
            <div class="flex items-center justify-between">
                <a href="#/diary" class="text-sm font-bold text-gray-800 hover:text-emerald-600 transition">📔 我的日记 →</a>
                <span class="text-xs text-gray-400">收藏 ${dy.favorite_count} 篇</span>
            </div>
            ${dy.total_count === 0 ? `<div class="text-xs text-gray-400 py-4">本年暂无日记记录</div>` : `
            <div class="grid grid-cols-3 gap-2.5 bg-gray-50 rounded-xl p-3">
                <div><div class="text-[11px] text-gray-400">日记篇数</div><div class="font-bold font-mono text-gray-800">${dy.total_count} 篇</div></div>
                <div><div class="text-[11px] text-gray-400">总字数</div><div class="font-bold font-mono text-emerald-600">${dy.total_words.toLocaleString('zh-CN')}</div></div>
                <div><div class="text-[11px] text-gray-400">篇均字数</div><div class="font-bold font-mono text-gray-800">${dy.avg_words}</div></div>
            </div>
            <div class="space-y-2 text-xs">
                ${dy.top_moods?.length ? `<div><div class="text-gray-400 mb-1">年度心情分布</div>${revTopPills(dy.top_moods, '次', 'bg-violet-50 text-violet-700')}</div>` : ''}
                ${dy.starred_titles?.length ? `<div class="text-[11px] text-gray-500">⭐ 收藏：${dy.starred_titles.map(escRev).join(' · ')}</div>` : ''}
            </div>`}
        </div>

        <!-- 6. 人际关系 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-5 space-y-3">
            <div class="flex items-center justify-between">
                <a href="#/relation" class="text-sm font-bold text-gray-800 hover:text-emerald-600 transition">🤝 人际关系 →</a>
                <span class="text-xs text-gray-400">新结识 ${rl.new_people_met} 人</span>
            </div>
            ${rl.interaction_count === 0 && rl.new_people_met === 0 ? `<div class="text-xs text-gray-400 py-4">本年暂无来往互动记录</div>` : `
            <div class="grid grid-cols-3 gap-2.5 bg-gray-50 rounded-xl p-3">
                <div><div class="text-[11px] text-gray-400">来往互动</div><div class="font-bold font-mono text-gray-800">${rl.interaction_count} 次</div></div>
                <div><div class="text-[11px] text-gray-400">联系人数</div><div class="font-bold font-mono text-emerald-600">${rl.contacted_people} 人</div></div>
                <div><div class="text-[11px] text-gray-400">亲密度变动</div><div class="font-bold font-mono ${revSignedColor(rl.net_intimacy_delta)}">${rl.net_intimacy_delta > 0 ? '+' : ''}${rl.net_intimacy_delta}</div></div>
            </div>
            <div class="space-y-2 text-xs">
                <div><div class="text-gray-400 mb-1">最常联系</div>${revTopPills(rl.top_people, '次', 'bg-pink-50 text-pink-700')}</div>
                ${rl.by_kind?.length ? `<div><div class="text-gray-400 mb-1">互动方式</div>${revTopPills(rl.by_kind, '次', 'bg-gray-100 text-gray-600')}</div>` : ''}
            </div>`}
        </div>

        <!-- 7. 健康档案 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-5 space-y-3">
            <div class="flex items-center justify-between">
                <a href="#/emr/stats" class="text-sm font-bold text-gray-800 hover:text-emerald-600 transition">🏥 健康档案 →</a>
                <span class="text-xs text-gray-400">${h.visit_count} 次就诊/体检</span>
            </div>
            ${h.visit_count === 0 ? `<div class="text-xs text-gray-400 py-4">本年暂无就诊或体检记录</div>` : `
            <div class="grid grid-cols-3 gap-2.5 bg-gray-50 rounded-xl p-3">
                <div><div class="text-[11px] text-gray-400">医疗总费</div><div class="font-bold font-mono text-gray-800">${revFmtYuan(h.total_cost)}</div></div>
                <div><div class="text-[11px] text-gray-400">自费金额</div><div class="font-bold font-mono text-rose-600">${revFmtYuan(h.self_paid)}</div></div>
                <div><div class="text-[11px] text-gray-400">医保报销</div><div class="font-bold font-mono text-emerald-600">${revFmtYuan(h.insurance_paid)}</div></div>
            </div>
            ${h.recent_titles?.length ? `<div class="text-xs text-gray-600 space-y-1">${h.recent_titles.map(t => `<div class="truncate">• ${escRev(t)}</div>`).join('')}</div>` : ''}`}
        </div>

        <!-- 8. 专题影像 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-5 space-y-3">
            <div class="flex items-center justify-between">
                <a href="#/topic" class="text-sm font-bold text-gray-800 hover:text-emerald-600 transition">📁 专题影像 →</a>
                <span class="text-xs text-gray-400">${tp.active_topics} 个活跃专题</span>
            </div>
            ${tp.total_items === 0 ? `<div class="text-xs text-gray-400 py-4">本年暂无新增专题影像</div>` : `
            <div class="grid grid-cols-3 gap-2.5 bg-gray-50 rounded-xl p-3">
                <div><div class="text-[11px] text-gray-400">作品总数</div><div class="font-bold font-mono text-gray-800">${tp.total_items} 件</div></div>
                <div><div class="text-[11px] text-gray-400">照片</div><div class="font-bold font-mono text-indigo-600">${tp.image_count} 张</div></div>
                <div><div class="text-[11px] text-gray-400">视频</div><div class="font-bold font-mono text-amber-600">${tp.video_count} 个</div></div>
            </div>
            <div><div class="text-xs text-gray-400 mb-1">活跃专题</div>${revTopPills(tp.top_topics, '件', 'bg-indigo-50 text-indigo-700')}</div>`}
        </div>
    </div>

    <!-- 我的个人复盘笔记（随时编辑，更新数据时绝不覆盖） -->
    <div class="bg-white rounded-2xl border border-gray-100 p-6 space-y-5">
        <div class="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-gray-100">
            <div>
                <h2 class="text-base font-bold text-gray-800">✍️ 我的 ${escRev(rev.year)} 个人复盘笔记</h2>
                <p class="text-xs text-gray-400 mt-0.5">手写内容独立保存，后续点击「更新复盘数据」时绝不会被覆盖</p>
            </div>
            <div class="flex items-center gap-2">
                <select id="revStatusSelect" class="px-3 py-1.5 rounded-xl border border-gray-200 text-xs text-gray-700 bg-white focus:outline-none focus:border-emerald-400">
                    <option value="in_progress" ${rev.status !== 'finalized' ? 'selected' : ''}>🌱 进行中（持续更新）</option>
                    <option value="finalized" ${rev.status === 'finalized' ? 'selected' : ''}>🔒 已定稿归档</option>
                </select>
                <button id="revSaveNotesBtn" class="px-4 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-semibold transition shadow-sm">
                    💾 保存笔记
                </button>
            </div>
        </div>

        <!-- 自评分 & 关键词 -->
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div>
                <div class="text-xs font-medium text-gray-600 mb-2">年度自评分（1～10 分）</div>
                <div id="revScoreBar" class="flex flex-wrap gap-1.5">
                    ${Array.from({ length: 10 }, (_, idx) => {
                        const n = idx + 1;
                        const active = rev.user_score === n;
                        return `<button type="button" data-rev-score="${n}" class="w-8 h-8 rounded-lg text-xs font-bold transition ${active ? 'bg-emerald-500 text-white shadow-sm' : 'bg-gray-100 text-gray-600 hover:bg-emerald-50 hover:text-emerald-700'}">${n}</button>`;
                    }).join('')}
                    <button type="button" data-rev-score="0" class="px-2.5 h-8 rounded-lg text-xs text-gray-400 hover:bg-gray-100 transition">清除</button>
                </div>
            </div>
            <div>
                <label class="block text-xs font-medium text-gray-600 mb-2" for="revKeywordsInput">我的年度关键词（逗号或空格分隔）</label>
                <input id="revKeywordsInput" type="text" value="${escRev((rev.user_keywords || []).join('，'))}" placeholder="如：自律，网球，稳健，突破" class="w-full px-3.5 py-2 rounded-xl border border-gray-200 text-sm focus:outline-none focus:border-emerald-400">
            </div>
        </div>

        <div>
            <label class="block text-xs font-medium text-gray-600 mb-1.5" for="revSummaryInput">🌟 年度一句话 / 核心感悟</label>
            <input id="revSummaryInput" type="text" value="${escRev(rev.user_summary || '')}" placeholder="用一句话概括这一年..." class="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:border-emerald-400">
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div>
                <label class="block text-xs font-medium text-gray-600 mb-1.5" for="revHighlightsInput">🏆 今年最骄傲的高光时刻</label>
                <textarea id="revHighlightsInput" rows="5" placeholder="1. ...\n2. ...\n3. ..." class="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:border-emerald-400 resize-y">${escRev(rev.user_highlights || '')}</textarea>
            </div>
            <div>
                <label class="block text-xs font-medium text-gray-600 mb-1.5" for="revLessonsInput">🪞 遗憾、反思与改进点</label>
                <textarea id="revLessonsInput" rows="5" placeholder="投资纪律、作息、时间管理、人际维系..." class="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:border-emerald-400 resize-y">${escRev(rev.user_lessons || '')}</textarea>
            </div>
            <div>
                <label class="block text-xs font-medium text-gray-600 mb-1.5" for="revNextGoalsInput">🎯 下一年的核心目标与计划</label>
                <textarea id="revNextGoalsInput" rows="5" placeholder="明年最想实现的 3 件事..." class="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:border-emerald-400 resize-y">${escRev(rev.user_next_goals || '')}</textarea>
            </div>
        </div>
    </div>

    <!-- 自动生成的完整数据复盘报告 -->
    <div class="bg-white rounded-2xl border border-gray-100 p-6 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-gray-100">
            <div>
                <h2 class="text-base font-bold text-gray-800">📑 系统自动复盘报告（v${rev.version}）</h2>
                <p class="text-xs text-gray-400 mt-0.5">基于全部 8 个模块自动生成的结构化文字总结，点击右上角「更新复盘数据」可同步最新内容</p>
            </div>
            <button id="revCopyReportBtn" class="px-3 py-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-medium transition">📋 复制 Markdown</button>
        </div>
        <div class="prose max-w-none">${revRenderMarkdown(rev.auto_report)}</div>
    </div>

    ${rev.ai_report ? `
    <div class="bg-gradient-to-br from-indigo-50/60 to-white rounded-2xl border border-indigo-100 p-6 space-y-3">
        <div class="flex items-center justify-between pb-2 border-b border-indigo-100">
            <h2 class="text-base font-bold text-indigo-800">🤖 AI 深度复盘评述</h2>
            <span class="text-xs text-indigo-400">基于全模块数据生成</span>
        </div>
        <div class="prose max-w-none">${revRenderMarkdown(rev.ai_report)}</div>
    </div>` : ''}

    <!-- 复盘更新轨迹（历史版本记录） -->
    ${history.length ? `
    <div class="bg-white rounded-2xl border border-gray-100 p-5 space-y-3">
        <div class="flex items-center justify-between">
            <h2 class="text-sm font-bold text-gray-800">🕒 复盘更新轨迹（共 ${history.length} 次）</h2>
            <span class="text-xs text-gray-400">记录每次更新复盘时各模块的数据增量</span>
        </div>
        <div class="space-y-2">
            ${history.map((h, idx) => `
            <div class="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl ${idx === 0 ? 'bg-emerald-50/60 border border-emerald-100' : 'bg-gray-50/70 border border-gray-100'} text-xs">
                <div class="flex items-center gap-2.5">
                    <span class="px-2 py-0.5 rounded-full font-mono font-bold ${idx === 0 ? 'bg-emerald-500 text-white' : 'bg-gray-200 text-gray-600'}">v${h.version}</span>
                    <span class="text-gray-700 font-medium">${escRev(h.diff_summary || '更新复盘')}</span>
                </div>
                <div class="text-gray-400 font-mono">
                    总记录 ${h.data_points} 条 · ${escRev(revFmtDateTime(h.generated_at))}
                </div>
            </div>`).join('')}
        </div>
    </div>` : ''}`;
}

function bindReviewInteractiveHandlers(data, rev) {
    let selectedScore = Number(rev.user_score || 0);

    const refreshScoreUI = () => {
        $$('[data-rev-score]').forEach(btn => {
            const n = parseInt(btn.dataset.revScore, 10);
            if (n === 0) return;
            const active = n === selectedScore;
            btn.className = `w-8 h-8 rounded-lg text-xs font-bold transition ${active ? 'bg-emerald-500 text-white shadow-sm' : 'bg-gray-100 text-gray-600 hover:bg-emerald-50 hover:text-emerald-700'}`;
        });
    };

    $$('[data-rev-score]').forEach(btn => {
        btn.onclick = () => {
            selectedScore = parseInt(btn.dataset.revScore, 10) || 0;
            refreshScoreUI();
        };
    });

    const saveNotes = async () => {
        const btn = $('#revSaveNotesBtn');
        const old = btn.textContent;
        btn.disabled = true;
        btn.textContent = '保存中...';
        const rawKw = ($('#revKeywordsInput')?.value || '').trim();
        const keywords = rawKw ? rawKw.split(/[、,，\s]+/).map(s => s.trim()).filter(Boolean) : [];
        try {
            await api('PUT', `/api/review/${encodeURIComponent(data.year)}/notes`, {
                status: $('#revStatusSelect')?.value || rev.status,
                user_score: selectedScore,
                user_keywords: keywords,
                user_summary: $('#revSummaryInput')?.value || '',
                user_highlights: $('#revHighlightsInput')?.value || '',
                user_lessons: $('#revLessonsInput')?.value || '',
                user_next_goals: $('#revNextGoalsInput')?.value || '',
            });
            revToast('个人复盘笔记已保存');
            renderAnnualReviewPage();
        } catch (err) {
            revToast('保存失败：' + err.message, 'error');
            btn.disabled = false;
            btn.textContent = old;
        }
    };

    $('#revSaveNotesBtn').onclick = saveNotes;

    $('#revCopyReportBtn').onclick = async () => {
        try {
            await navigator.clipboard.writeText(rev.auto_report || '');
            revToast('已复制复盘报告 Markdown');
        } catch (_) {
            revToast('复制失败，请使用右上角「导出 Markdown」', 'error');
        }
    };

    if ($('#revAIBtn')) {
        $('#revAIBtn').onclick = async () => {
            const btn = $('#revAIBtn');
            const old = btn.innerHTML;
            btn.disabled = true;
            btn.textContent = '🤖 AI 生成中...';
            try {
                await api('POST', `/api/review/${encodeURIComponent(data.year)}/ai`);
                revToast('AI 深度复盘已生成');
                renderAnnualReviewPage();
            } catch (err) {
                revToast('AI 生成失败：' + err.message, 'error');
                btn.disabled = false;
                btn.innerHTML = old;
            }
        };
    }
}

function initReviewCharts(snap) {
    if (typeof echarts === 'undefined') return;
    const pulse = snap.monthly_activity || [];
    const labels = pulse.map((_, idx) => `${idx + 1}月`);

    const pulseDom = $('#revPulseChart');
    if (pulseDom) {
        const chart = echarts.init(pulseDom);
        __reviewState.charts.push(chart);
        chart.setOption({
            tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
            legend: { top: 0, textStyle: { fontSize: 11, color: '#6b7280' } },
            grid: { left: 38, right: 16, top: 34, bottom: 24 },
            xAxis: { type: 'category', data: labels, axisLabel: { fontSize: 11, color: '#6b7280' } },
            yAxis: { type: 'value', minInterval: 1, axisLabel: { fontSize: 11, color: '#9ca3af' }, splitLine: { lineStyle: { color: '#f3f4f6' } } },
            series: [
                { name: '饮食', type: 'bar', stack: 'act', data: pulse.map(p => p.diet_count), itemStyle: { color: '#f97316' } },
                { name: '网球', type: 'bar', stack: 'act', data: pulse.map(p => p.tennis_count), itemStyle: { color: '#10b981' } },
                { name: '旅行', type: 'bar', stack: 'act', data: pulse.map(p => p.trip_count), itemStyle: { color: '#3b82f6' } },
                { name: '日记', type: 'bar', stack: 'act', data: pulse.map(p => p.diary_count), itemStyle: { color: '#8b5cf6' } },
                { name: '人际', type: 'bar', stack: 'act', data: pulse.map(p => p.relation_count), itemStyle: { color: '#ec4899' } },
                { name: '影像', type: 'bar', stack: 'act', data: pulse.map(p => p.topic_count), itemStyle: { color: '#6366f1' } },
            ],
        });
    }

    const radarDom = $('#revRadarChart');
    if (radarDom) {
        const chart = echarts.init(radarDom);
        __reviewState.charts.push(chart);
        const norm = (val, ref) => Math.min(100, Math.round((Number(val || 0) / ref) * 100));
        const values = [
            norm(snap.finance.recorded_months, 12),
            norm(snap.tennis.total_sessions, 60),
            norm(snap.diet.total_records, 180),
            norm(snap.health.visit_count, 4),
            norm(snap.trip.total_tickets, 15),
            norm(snap.diary.total_count, 40),
            norm(snap.relation.interaction_count, 40),
            norm(snap.topic.total_items, 40),
        ];
        chart.setOption({
            tooltip: {},
            radar: {
                radius: '64%',
                indicator: [
                    { name: '收支', max: 100 },
                    { name: '网球', max: 100 },
                    { name: '饮食', max: 100 },
                    { name: '健康', max: 100 },
                    { name: '旅行', max: 100 },
                    { name: '日记', max: 100 },
                    { name: '人际', max: 100 },
                    { name: '影像', max: 100 },
                ],
                axisName: { fontSize: 11, color: '#6b7280' },
            },
            series: [{
                type: 'radar',
                data: [{
                    value: values,
                    name: `${snap.year} 活跃度`,
                    areaStyle: { color: 'rgba(16,185,129,0.22)' },
                    lineStyle: { color: '#10b981', width: 2 },
                    itemStyle: { color: '#10b981' },
                }],
            }],
        });
    }

    if (__reviewState.resizeHandler) {
        window.removeEventListener('resize', __reviewState.resizeHandler);
    }
    __reviewState.resizeHandler = () => {
        __reviewState.charts.forEach(c => { try { c.resize(); } catch (_) {} });
    };
    window.addEventListener('resize', __reviewState.resizeHandler);
}

// ========== 📰 其他 -> 周期简报（周报 / 月报，支持 Antigravity 定时自动写入与手动浏览） ==========

const __briefingState = {
    kind: 'all',
    selectedId: null,
};

function briefingKindMeta(kind) {
    if (kind === 'monthly') return { label: '月报', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200' };
    if (kind === 'custom') return { label: '专题简报', cls: 'bg-amber-50 text-amber-700 border-amber-200' };
    return { label: '周报', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' };
}

function renderBriefingMarkdown(md) {
    const lines = String(md || '').split('\n');
    let html = '';
    let inList = false;
    let inTable = false;
    let tableRows = [];

    const flushList = () => {
        if (inList) { html += '</ul>'; inList = false; }
    };
    const inline = (s) => escRev(s)
        .replace(/`([^`]+)`/g, '<code class="px-1.5 py-0.5 rounded bg-gray-100 text-gray-800 text-xs font-mono">$1</code>')
        .replace(/\*\*(.+?)\*\*/g, '<strong class="font-semibold text-gray-900">$1</strong>');

    const flushTable = () => {
        if (!inTable || !tableRows.length) { inTable = false; tableRows = []; return; }
        const valid = tableRows.filter(r => !/^\|?[\s:\-|]+\|?$/.test(r.trim()));
        if (!valid.length) { inTable = false; tableRows = []; return; }
        const parseCells = (r) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
        const head = parseCells(valid[0]);
        const body = valid.slice(1).map(parseCells);
        html += `<div class="overflow-x-auto my-3"><table class="w-full text-xs border-collapse border border-gray-200 rounded-lg overflow-hidden">
            <thead class="bg-gray-50"><tr>${head.map(c => `<th class="px-3 py-2 text-left font-semibold text-gray-700 border-b border-gray-200">${inline(c)}</th>`).join('')}</tr></thead>
            <tbody>${body.map(row => `<tr class="border-b border-gray-100 last:border-b-0">${row.map(c => `<td class="px-3 py-2 text-gray-600">${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody>
        </table></div>`;
        inTable = false;
        tableRows = [];
    };

    for (const raw of lines) {
        const line = raw.trimEnd();
        if (line.trim().startsWith('|') && line.trim().includes('|')) {
            flushList();
            inTable = true;
            tableRows.push(line);
            continue;
        } else if (inTable) {
            flushTable();
        }

        if (line.trim() === '---' || line.trim() === '***') {
            flushList();
            html += '<hr class="my-4 border-gray-100">';
        } else if (line.startsWith('# ')) {
            flushList();
            html += `<h2 class="text-lg font-bold text-gray-900 mb-2">${inline(line.slice(2))}</h2>`;
        } else if (line.startsWith('## ')) {
            flushList();
            html += `<h3 class="text-sm font-bold text-emerald-700 mt-5 mb-2 flex items-center gap-1.5">${inline(line.slice(3))}</h3>`;
        } else if (line.startsWith('### ')) {
            flushList();
            html += `<h4 class="text-xs font-bold text-gray-800 mt-3 mb-1.5">${inline(line.slice(4))}</h4>`;
        } else if (line.startsWith('> ')) {
            flushList();
            html += `<div class="text-xs text-gray-600 bg-gray-50 border-l-2 border-emerald-400 pl-3 py-1.5 my-2 rounded-r">${inline(line.slice(2))}</div>`;
        } else if (line.trimStart().startsWith('- ') || /^\s*\d+\.\s+/.test(line)) {
            if (!inList) { html += '<ul class="space-y-1.5 text-sm text-gray-700 leading-relaxed pl-5 list-disc my-2">'; inList = true; }
            const trimmed = line.trimStart();
            const content = trimmed.startsWith('- ') ? trimmed.slice(2) : trimmed.replace(/^\d+\.\s+/, '');
            html += `<li>${inline(content)}</li>`;
        } else if (line.trim() === '') {
            flushList();
        } else {
            flushList();
            html += `<p class="text-sm text-gray-700 leading-relaxed my-1.5">${inline(line)}</p>`;
        }
    }
    flushList();
    flushTable();
    return html;
}

function renderBriefingMetricPills(metrics) {
    if (!metrics || typeof metrics !== 'object') return '';
    const entries = Object.entries(metrics).filter(([, v]) => v !== null && v !== undefined && v !== '');
    if (!entries.length) return '';
    return `<div class="flex flex-wrap gap-1.5 mt-2">${entries.slice(0, 6).map(([k, v]) =>
        `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] bg-gray-100 text-gray-600">${escRev(k)}: <strong class="ml-0.5 text-gray-800">${escRev(v)}</strong></span>`
    ).join('')}</div>`;
}

async function renderBriefingsPage() {
    revDisposeCharts();
    const view = $('#view');
    const q = __briefingState.kind && __briefingState.kind !== 'all'
        ? `?kind=${encodeURIComponent(__briefingState.kind)}`
        : '';
    const res = await api('GET', `/api/review/briefings${q}`).catch(() => ({ briefings: [] }));
    const list = res?.briefings || [];

    if (!__briefingState.selectedId || !list.some(x => x.id === __briefingState.selectedId)) {
        __briefingState.selectedId = list.length ? list[0].id : null;
    }
    const active = list.find(x => x.id === __briefingState.selectedId) || null;

    const tabs = [
        { k: 'all', label: '全部' },
        { k: 'weekly', label: '📅 周报' },
        { k: 'monthly', label: '🗓️ 月报' },
    ];

    view.innerHTML = `
    <div class="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
            <h1 class="text-2xl font-bold text-gray-800">📰 周期简报</h1>
            <p class="text-gray-400 text-sm mt-1">由 Antigravity 通过 life-system MCP 定期生成并自动归档的人生周报 / 月报</p>
        </div>
        <div class="flex items-center gap-2">
            <div class="inline-flex bg-gray-100 p-1 rounded-xl gap-1">
                ${tabs.map(t => `
                    <button data-bkind="${t.k}" class="px-3 py-1.5 rounded-lg text-xs font-medium transition ${__briefingState.kind === t.k ? 'bg-white text-emerald-700 shadow-sm' : 'text-gray-500 hover:text-gray-700'}">${t.label}</button>
                `).join('')}
            </div>
            <button id="briefingNewBtn" class="px-3.5 py-2 text-xs font-medium bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl transition">＋ 手动新建</button>
        </div>
    </div>

    ${list.length === 0 ? `
    <div class="bg-white rounded-2xl border border-gray-100 p-14 text-center">
        <div class="text-4xl mb-3">📰</div>
        <div class="text-gray-700 font-medium">还没有周期简报</div>
        <div class="text-xs text-gray-400 mt-1.5">在 Antigravity 中运行定时任务或直接说「帮我生成本周简报并保存到人生系统」即可自动归档到这里</div>
    </div>` : `
    <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div class="lg:col-span-4 space-y-2.5">
            ${list.map(it => {
                const km = briefingKindMeta(it.kind);
                const isSel = active && active.id === it.id;
                return `
                <div data-bid="${it.id}" class="briefing-card p-4 rounded-2xl border cursor-pointer transition ${isSel ? 'bg-emerald-50/50 border-emerald-300 shadow-sm' : 'bg-white border-gray-100 hover:border-gray-200 hover:shadow-sm'}">
                    <div class="flex items-center justify-between gap-2 mb-1.5">
                        <div class="flex items-center gap-1.5">
                            <span class="text-[11px] px-2 py-0.5 rounded-full border font-medium ${km.cls}">${km.label}</span>
                            <span class="text-xs font-mono text-gray-400">${escRev(it.period_key)}</span>
                        </div>
                        <span class="text-[11px] text-gray-400">${escRev(it.start_date)} ~ ${escRev(it.end_date)}</span>
                    </div>
                    <div class="text-sm font-semibold text-gray-800 line-clamp-1">${escRev(it.title)}</div>
                    ${it.summary ? `<div class="text-xs text-gray-500 mt-1 line-clamp-2">${escRev(it.summary)}</div>` : ''}
                    ${renderBriefingMetricPills(it.metrics)}
                </div>`;
            }).join('')}
        </div>

        <div class="lg:col-span-8">
            ${active ? (() => {
                const km = briefingKindMeta(active.kind);
                return `
                <div class="bg-white rounded-2xl border border-gray-100 p-6 shadow-sm">
                    <div class="flex flex-wrap items-start justify-between gap-3 pb-4 mb-4 border-b border-gray-100">
                        <div>
                            <div class="flex items-center gap-2 mb-1.5">
                                <span class="text-xs px-2.5 py-0.5 rounded-full border font-medium ${km.cls}">${km.label}</span>
                                <span class="text-xs font-mono text-gray-400">${escRev(active.period_key)}</span>
                                <span class="text-xs text-gray-400">· ${escRev(active.start_date)} 至 ${escRev(active.end_date)}</span>
                            </div>
                            <h2 class="text-xl font-bold text-gray-900">${escRev(active.title)}</h2>
                            <div class="text-[11px] text-gray-400 mt-1">来源：${escRev(active.source || 'antigravity')} · 更新于 ${revFmtDateTime(active.updated_at)}</div>
                        </div>
                        <div class="flex items-center gap-1.5">
                            <button id="briefingCopyBtn" class="px-3 py-1.5 text-xs bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg transition">📋 复制 MD</button>
                            <button id="briefingExportBtn" class="px-3 py-1.5 text-xs bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg transition">⬇️ 导出</button>
                            <button id="briefingDelBtn" class="px-3 py-1.5 text-xs bg-rose-50 hover:bg-rose-100 text-rose-600 rounded-lg transition">🗑️ 删除</button>
                        </div>
                    </div>
                    ${active.summary ? `<div class="mb-4 p-3.5 rounded-xl bg-emerald-50/60 border border-emerald-100 text-sm text-emerald-900">${escRev(active.summary)}</div>` : ''}
                    ${renderBriefingMetricPills(active.metrics)}
                    <div class="mt-4">${renderBriefingMarkdown(active.content_md)}</div>
                </div>`;
            })() : ''}
        </div>
    </div>`}`;

    $$('[data-bkind]').forEach(btn => {
        btn.onclick = () => {
            __briefingState.kind = btn.dataset.bkind;
            renderBriefingsPage();
        };
    });
    $$('.briefing-card').forEach(card => {
        card.onclick = () => {
            __briefingState.selectedId = Number(card.dataset.bid);
            renderBriefingsPage();
        };
    });
    if (active) {
        $('#briefingCopyBtn')?.addEventListener('click', async () => {
            try {
                await navigator.clipboard.writeText(active.content_md || '');
                revToast('已复制 Markdown 内容');
            } catch (_) { revToast('复制失败', 'error'); }
        });
        $('#briefingExportBtn')?.addEventListener('click', () => {
            const blob = new Blob([active.content_md || ''], { type: 'text/markdown;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `briefing-${active.period_key || active.id}.md`;
            a.click();
            URL.revokeObjectURL(url);
        });
        $('#briefingDelBtn')?.addEventListener('click', async () => {
            if (!confirm(`确定删除「${active.title}」吗？`)) return;
            await api('DELETE', `/api/review/briefings/${active.id}`);
            revToast('已删除');
            __briefingState.selectedId = null;
            renderBriefingsPage();
        });
    }
    $('#briefingNewBtn')?.addEventListener('click', () => openBriefingModal());
}

function openBriefingModal() {
    const root = $('#modalRoot');
    const today = new Date().toISOString().slice(0, 10);
    const weekAgo = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
    root.innerHTML = `
    <div id="_bfm" class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4">
        <div class="bg-white rounded-2xl shadow-xl w-full max-w-xl p-6 max-h-[90vh] overflow-y-auto">
            <div class="flex items-center justify-between mb-4">
                <h3 class="text-base font-bold text-gray-800">📰 新建周期简报</h3>
                <button id="bfmClose" class="text-gray-400 hover:text-gray-600 text-lg">✕</button>
            </div>
            <div class="space-y-3 text-sm">
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">类型</label>
                        <select id="bfmKind" class="w-full px-3 py-2 border border-gray-200 rounded-lg">
                            <option value="weekly">周报</option>
                            <option value="monthly">月报</option>
                            <option value="custom">专题简报</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">周期标识（留空自动生成）</label>
                        <input id="bfmKey" type="text" placeholder="如 2026-W52 或 2026-12" class="w-full px-3 py-2 border border-gray-200 rounded-lg">
                    </div>
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">开始日期</label>
                        <input id="bfmStart" type="date" value="${weekAgo}" class="w-full px-3 py-2 border border-gray-200 rounded-lg">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">结束日期</label>
                        <input id="bfmEnd" type="date" value="${today}" class="w-full px-3 py-2 border border-gray-200 rounded-lg">
                    </div>
                </div>
                <div>
                    <label class="block text-xs text-gray-500 mb-1">标题 *</label>
                    <input id="bfmTitle" type="text" placeholder="如：2026 第 52 周人生简报" class="w-full px-3 py-2 border border-gray-200 rounded-lg">
                </div>
                <div>
                    <label class="block text-xs text-gray-500 mb-1">一句话摘要（选填）</label>
                    <input id="bfmSummary" type="text" placeholder="本周打球 4 场，高蛋白饮食稳定..." class="w-full px-3 py-2 border border-gray-200 rounded-lg">
                </div>
                <div>
                    <label class="block text-xs text-gray-500 mb-1">正文（支持 Markdown）*</label>
                    <textarea id="bfmContent" rows="8" placeholder="## 🎾 网球\n- ..." class="w-full px-3 py-2 border border-gray-200 rounded-lg font-mono text-xs"></textarea>
                </div>
            </div>
            <div class="flex justify-end gap-2 mt-5">
                <button id="bfmCancel" class="px-4 py-2 text-xs text-gray-500 hover:bg-gray-100 rounded-lg">取消</button>
                <button id="bfmSave" class="px-4 py-2 text-xs bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-medium">保存</button>
            </div>
        </div>
    </div>`;
    const close = () => { root.innerHTML = ''; };
    $('#bfmClose').onclick = close;
    $('#bfmCancel').onclick = close;
    $('#_bfm').onclick = (e) => { if (e.target.id === '_bfm') close(); };
    $('#bfmSave').onclick = async () => {
        const title = $('#bfmTitle').value.trim();
        const content_md = $('#bfmContent').value.trim();
        if (!title || !content_md) { revToast('请填写标题和正文', 'error'); return; }
        try {
            const res = await api('POST', '/api/review/briefings', {
                kind: $('#bfmKind').value,
                period_key: $('#bfmKey').value.trim(),
                start_date: $('#bfmStart').value,
                end_date: $('#bfmEnd').value,
                title,
                summary: $('#bfmSummary').value.trim(),
                content_md,
                source: 'manual',
            });
            close();
            __briefingState.selectedId = res?.briefing?.id || null;
            revToast('简报已保存');
            renderBriefingsPage();
        } catch (err) {
            revToast('保存失败：' + (err.message || err), 'error');
        }
    };
}
