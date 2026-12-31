// ========== 🏘️ 租房时间线（基于木木记账住房标签聚合 + 手动修正 + 一键更新） ==========
(function () {
    const esc = (s) => String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const fmtMoney = (v) => {
        const n = Number(v) || 0;
        return n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    };

    const rtState = {
        nodes: [],
        lastSyncAt: '',
        descOrder: true, // 默认最新居住在前，可切换
    };

    function calcDurationInfo(startStr, endStr, isCurrent) {
        if (!startStr) return { text: '', months: 0 };
        const s = new Date(startStr + 'T00:00:00');
        const e = isCurrent && !endStr ? new Date() : new Date((endStr || startStr) + 'T00:00:00');
        if (isNaN(s.getTime()) || isNaN(e.getTime())) return { text: '', months: 0 };
        const days = Math.max(1, Math.round((e - s) / 86400000) + 1);
        const months = Math.max(1, Math.round((days / 30.4375) * 10) / 10);
        if (days < 45) return { text: `${days} 天`, months: Math.max(1, days / 30.4375) };
        const wholeM = Math.floor(days / 30.4375);
        const yr = Math.floor(wholeM / 12);
        const mo = wholeM % 12;
        let label = '';
        if (yr > 0 && mo > 0) label = `${yr} 年 ${mo} 个月`;
        else if (yr > 0) label = `${yr} 年`;
        else label = `${Math.max(1, wholeM)} 个月`;
        return { text: label, months };
    }

    function nodeTotal(n) {
        return (Number(n.rent_amount) || 0)
            + (Number(n.elec_amount) || 0)
            + (Number(n.water_amount) || 0)
            + (Number(n.gas_amount) || 0)
            + (Number(n.net_amount) || 0)
            + (Number(n.other_amount) || 0);
    }

    function renderExpensePills(n, months) {
        const items = [
            { label: '🏠 房租', val: n.rent_amount, showAvg: false, cls: 'bg-indigo-50 text-indigo-700 border-indigo-200/80' },
            { label: '⚡ 电费', val: n.elec_amount, showAvg: true, cls: 'bg-amber-50 text-amber-700 border-amber-200/80' },
            { label: '💧 水费', val: n.water_amount, showAvg: true, cls: 'bg-sky-50 text-sky-700 border-sky-200/80' },
            { label: '🔥 燃气费', val: n.gas_amount, showAvg: true, cls: 'bg-orange-50 text-orange-700 border-orange-200/80' },
            { label: '🌐 宽带', val: n.net_amount, showAvg: false, cls: 'bg-violet-50 text-violet-700 border-violet-200/80' },
            { label: '📦 其他', val: n.other_amount, showAvg: false, cls: 'bg-slate-50 text-slate-700 border-slate-200/80' },
        ].filter(it => (Number(it.val) || 0) > 0);

        if (items.length === 0) {
            return `<div class="text-xs text-gray-400">暂无费用明细</div>`;
        }
        return `
            <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                ${items.map(it => `
                    <div class="rounded-xl border px-3 py-2 ${it.cls}">
                        <div class="text-[11px] opacity-80">${it.label}</div>
                        <div class="text-sm font-bold mt-0.5 font-mono">¥${fmtMoney(it.val)}</div>
                        ${it.showAvg && months > 0 ? `<div class="text-[10px] opacity-70 font-mono mt-0.5">月均 ¥${fmtMoney(Number(it.val) / months)}</div>` : ''}
                    </div>
                `).join('')}
            </div>
        `;
    }

    function renderView() {
        const view = document.getElementById('view');
        if (!view) return;

        const sorted = [...rtState.nodes].sort((a, b) => {
            const cmp = String(a.start_date || '').localeCompare(String(b.start_date || ''));
            return rtState.descOrder ? -cmp : cmp;
        });

        let sumRent = 0, sumUtil = 0, sumAll = 0;
        let earliestStart = '';
        let longestName = '', longestDays = 0;
        const now = new Date();
        sorted.forEach(n => {
            const r = Number(n.rent_amount) || 0;
            const tot = nodeTotal(n);
            sumRent += r;
            sumUtil += (tot - r);
            sumAll += tot;
            if (n.start_date) {
                if (!earliestStart || n.start_date < earliestStart) {
                    earliestStart = n.start_date;
                }
                const ns = new Date(n.start_date + 'T00:00:00');
                const ne = n.is_current && !n.end_date ? now : new Date((n.end_date || n.start_date) + 'T00:00:00');
                if (!isNaN(ns.getTime()) && !isNaN(ne.getTime())) {
                    const nd = Math.max(1, Math.round((ne - ns) / 86400000) + 1);
                    if (nd > longestDays) {
                        longestDays = nd;
                        longestName = n.name || '';
                    }
                }
            }
        });

        const fmtDays = (d) => {
            if (d < 45) return `${d} 天`;
            const m = Math.floor(d / 30.4375);
            const y = Math.floor(m / 12);
            const rem = m % 12;
            if (y > 0 && rem > 0) return `${y} 年 ${rem} 个月`;
            if (y > 0) return `${y} 年`;
            return `${Math.max(1, m)} 个月`;
        };

        let spanText = '';
        let avgMoveText = '';
        if (earliestStart) {
            const s = new Date(earliestStart + 'T00:00:00');
            if (!isNaN(s.getTime())) {
                const totalDays = Math.max(1, Math.round((now - s) / 86400000) + 1);
                spanText = fmtDays(totalDays);
                if (sorted.length > 1) {
                    avgMoveText = fmtDays(Math.round(totalDays / sorted.length));
                }
            }
        }
        const longestText = longestDays > 0 ? fmtDays(longestDays) : '';

        view.innerHTML = `
            <div class="mb-6 flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h1 class="text-2xl font-bold text-gray-800">🏘️ 租房时间线</h1>
                    <p class="text-gray-400 text-sm mt-1">从木木记账「住房」标签自动聚合各小区居住时间与房租水电燃气开销${rtState.lastSyncAt ? ` · 上次更新 ${esc(rtState.lastSyncAt)}` : ''}</p>
                </div>
                <div class="flex items-center gap-2 flex-wrap">
                    <button id="rtSortBtn" type="button" class="px-3 py-2 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 text-gray-600 text-xs font-medium transition">
                        ${rtState.descOrder ? '↕ 最新在前' : '↕ 最早在前'}
                    </button>
                    <button id="rtAddBtn" type="button" class="px-3.5 py-2 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 text-gray-700 text-xs font-medium transition">
                        ＋ 手动新增
                    </button>
                    <button id="rtSyncBtn" type="button" class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-sm transition">
                        🔄 更新数据
                    </button>
                </div>
            </div>

            <!-- 汇总卡片 -->
            <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
                <div class="bg-white rounded-xl border border-gray-100 p-4">
                    <div class="text-xs text-gray-400">居住过小区</div>
                    <div class="text-2xl font-bold text-gray-800 mt-1">${sorted.length} <span class="text-sm font-normal text-gray-400">处</span></div>
                    ${earliestStart ? `
                    <div class="text-[11px] text-gray-500 mt-1.5 space-y-0.5">
                        <div>${esc(earliestStart)} 至今 · 共 ${esc(spanText)}</div>
                        ${avgMoveText ? `<div class="text-gray-400">平均约 ${esc(avgMoveText)} 搬一次家</div>` : ''}
                        ${longestName ? `<div class="text-gray-500">住最久：${esc(longestName)}（${esc(longestText)}）</div>` : ''}
                    </div>` : ''}
                </div>
                <div class="bg-white rounded-xl border border-gray-100 p-4">
                    <div class="text-xs text-gray-400">累计房租</div>
                    <div class="text-2xl font-bold text-indigo-600 mt-1 font-mono">¥${fmtMoney(sumRent)}</div>
                </div>
                <div class="bg-white rounded-xl border border-gray-100 p-4">
                    <div class="text-xs text-gray-400">水电燃气宽带等</div>
                    <div class="text-2xl font-bold text-amber-600 mt-1 font-mono">¥${fmtMoney(sumUtil)}</div>
                </div>
                <div class="bg-white rounded-xl border border-gray-100 p-4">
                    <div class="text-xs text-gray-400">累计租房总支出</div>
                    <div class="text-2xl font-bold text-rose-500 mt-1 font-mono">¥${fmtMoney(sumAll)}</div>
                </div>
            </div>

            ${sorted.length === 0 ? `
                <div class="bg-white rounded-2xl border border-gray-100 p-12 text-center text-gray-400 space-y-3">
                    <div>暂无租房时间线数据</div>
                    <div class="text-xs">请先确保「木木记账」已同步，再点击右上角「🔄 更新数据」或「＋ 手动新增」</div>
                </div>
            ` : `
                <div class="relative pl-6 sm:pl-8 space-y-6 before:content-[''] before:absolute before:left-2.5 sm:before:left-3.5 before:top-3 before:bottom-3 before:w-0.5 before:bg-slate-200">
                    ${sorted.map(n => {
                        const dur = calcDurationInfo(n.start_date, n.end_date, n.is_current);
                        const tot = nodeTotal(n);
                        const monthly = dur.months > 0 ? tot / dur.months : 0;
                        const isManualOnly = String(n.tag || '').startsWith('manual_');
                        return `
                        <div class="relative">
                            <span class="absolute -left-6 sm:-left-8 top-5 w-5 h-5 rounded-full border-4 border-white shadow-sm ${n.is_current ? 'bg-emerald-500 ring-4 ring-emerald-100' : 'bg-sky-500'}"></span>
                            <div class="bg-white rounded-2xl border ${n.is_current ? 'border-emerald-200 shadow-sm' : 'border-gray-100'} p-5 space-y-4">
                                <div class="flex items-start justify-between gap-3 flex-wrap">
                                    <div>
                                        <div class="flex items-center gap-2 flex-wrap">
                                            <h3 class="text-lg font-bold text-gray-800">${esc(n.name)}</h3>
                                            ${n.is_current ? `<span class="text-[11px] px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">当前居住</span>` : ''}
                                            ${n.manual_override ? `<span class="text-[11px] px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">已手动微调</span>` : ''}
                                        </div>
                                        <div class="text-xs text-gray-500 mt-1 flex items-center gap-2 flex-wrap">
                                            <span class="font-mono font-medium text-gray-700">${esc(n.start_date || '?')} ~ ${esc(n.end_date || (n.is_current ? '至今' : '?'))}</span>
                                            ${dur.text ? `<span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600">约 ${esc(dur.text)}</span>` : ''}
                                            ${n.record_count > 0 ? `<span class="text-gray-400">· ${n.record_count} 笔账单</span>` : ''}
                                        </div>
                                    </div>
                                    <div class="text-right">
                                        <div class="text-xs text-gray-400">本处合计</div>
                                        <div class="text-xl font-bold text-gray-800 font-mono">¥${fmtMoney(tot)}</div>
                                        ${monthly > 0 ? `<div class="text-[11px] text-gray-400 font-mono">月均 ¥${fmtMoney(monthly)}</div>` : ''}
                                    </div>
                                </div>

                                ${renderExpensePills(n, dur.months)}

                                <div class="pt-2 border-t border-gray-100 flex items-center justify-between gap-2 flex-wrap text-xs">
                                    <div class="text-gray-500 truncate max-w-xl">${n.note ? `📝 ${esc(n.note)}` : '<span class="text-gray-300">暂无备注</span>'}</div>
                                    <div class="flex items-center gap-2 shrink-0">
                                        ${!isManualOnly ? `<button type="button" data-rt-bills="${esc(n.tag)}" data-rt-name="${esc(n.name)}" class="px-2.5 py-1 rounded-lg border border-gray-200 hover:bg-gray-50 text-gray-600">📋 账单明细</button>` : ''}
                                        <button type="button" data-rt-edit="${n.id}" class="px-2.5 py-1 rounded-lg border border-sky-200 bg-sky-50 hover:bg-sky-100 text-sky-700 font-medium">✏️ 编辑</button>
                                    </div>
                                </div>
                            </div>
                        </div>`;
                    }).join('')}
                </div>
            `}
        `;

        bindEvents();
    }

    async function showBillsModal(tag, name) {
        const res = await api('GET', `/api/rent-timeline/records?tag=${encodeURIComponent(tag)}`).catch(() => ({ records: [] }));
        const list = res.records || [];
        const overlay = document.createElement('div');
        overlay.className = 'fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4';
        overlay.innerHTML = `
            <div class="bg-white rounded-2xl border border-gray-200 shadow-xl w-full max-w-2xl max-h-[82vh] flex flex-col">
                <div class="flex items-center justify-between px-5 py-4 border-b border-gray-100">
                    <h3 class="font-bold text-gray-800">📋 ${esc(name)} · 木木记账原始账单（${list.length} 笔）</h3>
                    <button type="button" data-close="1" class="text-gray-400 hover:text-gray-700 text-xl font-bold">×</button>
                </div>
                <div class="p-5 overflow-y-auto flex-1 space-y-2 text-xs">
                    ${list.length === 0 ? '<div class="text-gray-400 text-center py-8">暂无明细</div>' : list.map(r => `
                        <div class="flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-slate-50 border border-slate-200/70">
                            <div class="flex items-center gap-2.5 min-w-0">
                                <span class="font-mono text-gray-500 shrink-0">${esc(r.date_str)}</span>
                                <span class="px-2 py-0.5 rounded bg-white border border-gray-200 text-gray-700 shrink-0">${esc(r.sub_cat_name || '住房')}</span>
                                <span class="text-gray-500 truncate">${esc(r.remark || '')}</span>
                            </div>
                            <span class="font-mono font-semibold text-gray-800 shrink-0">¥${fmtMoney(r.amount)}</span>
                        </div>
                    `).join('')}
                </div>
            </div>
        `;
        document.body.appendChild(overlay);
        overlay.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => overlay.remove()));
        overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
    }

    function openEditModal(node) {
        const isNew = !node;
        const n = node || {
            name: '',
            start_date: '',
            end_date: '',
            is_current: false,
            rent_amount: 0,
            elec_amount: 0,
            water_amount: 0,
            gas_amount: 0,
            net_amount: 0,
            other_amount: 0,
            note: '',
            tag: '',
        };
        const isSyncedTag = !isNew && !String(n.tag || '').startsWith('manual_');

        const overlay = document.createElement('div');
        overlay.className = 'fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4';
        overlay.innerHTML = `
            <div class="bg-white rounded-2xl border border-gray-200 shadow-xl w-full max-w-lg p-5 space-y-4">
                <div class="flex items-center justify-between">
                    <h3 class="font-bold text-gray-800">${isNew ? '＋ 新增租房节点' : `✏️ 编辑 · ${esc(n.name)}`}</h3>
                    <button type="button" data-close="1" class="text-gray-400 hover:text-gray-700 text-xl font-bold">×</button>
                </div>

                <form data-rt-form="1" class="space-y-3 text-xs">
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div class="sm:col-span-2">
                            <label class="block text-gray-600 mb-1">小区 / 名称</label>
                            <input name="name" value="${esc(n.name)}" required class="w-full px-3 py-2 rounded-xl border border-gray-200" />
                        </div>
                        <div>
                            <label class="block text-gray-600 mb-1">开始日期</label>
                            <input type="date" name="start_date" value="${esc(n.start_date)}" class="w-full px-3 py-2 rounded-xl border border-gray-200" />
                        </div>
                        <div>
                            <label class="block text-gray-600 mb-1">结束日期</label>
                            <input type="date" name="end_date" value="${esc(n.end_date)}" class="w-full px-3 py-2 rounded-xl border border-gray-200" />
                        </div>
                    </div>

                    <label class="inline-flex items-center gap-2 text-gray-700 cursor-pointer">
                        <input type="checkbox" name="is_current" ${n.is_current ? 'checked' : ''} class="rounded" />
                        <span>当前居住在这里</span>
                    </label>

                    <div class="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                        <div>
                            <label class="block text-gray-500 mb-1">🏠 房租 (元)</label>
                            <input type="number" step="0.01" name="rent_amount" value="${Number(n.rent_amount) || 0}" class="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 font-mono" />
                        </div>
                        <div>
                            <label class="block text-gray-500 mb-1">⚡ 电费 (元)</label>
                            <input type="number" step="0.01" name="elec_amount" value="${Number(n.elec_amount) || 0}" class="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 font-mono" />
                        </div>
                        <div>
                            <label class="block text-gray-500 mb-1">💧 水费 (元)</label>
                            <input type="number" step="0.01" name="water_amount" value="${Number(n.water_amount) || 0}" class="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 font-mono" />
                        </div>
                        <div>
                            <label class="block text-gray-500 mb-1">🔥 燃气费 (0则隐藏)</label>
                            <input type="number" step="0.01" name="gas_amount" value="${Number(n.gas_amount) || 0}" class="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 font-mono" />
                        </div>
                        <div>
                            <label class="block text-gray-500 mb-1">🌐 宽带 (0则隐藏)</label>
                            <input type="number" step="0.01" name="net_amount" value="${Number(n.net_amount) || 0}" class="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 font-mono" />
                        </div>
                        <div>
                            <label class="block text-gray-500 mb-1">📦 其他 (0则隐藏)</label>
                            <input type="number" step="0.01" name="other_amount" value="${Number(n.other_amount) || 0}" class="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 font-mono" />
                        </div>
                    </div>

                    <div>
                        <label class="block text-gray-600 mb-1">备注</label>
                        <input name="note" value="${esc(n.note)}" placeholder="如：合租/整租、房东信息、押金说明等" class="w-full px-3 py-2 rounded-xl border border-gray-200" />
                    </div>

                    <div class="flex items-center justify-between gap-2 pt-2 border-t border-gray-100 flex-wrap">
                        <div class="flex items-center gap-2">
                            ${!isNew ? `<button type="button" data-rt-del="1" class="px-3 py-2 rounded-xl text-rose-600 hover:bg-rose-50 border border-rose-200">删除/隐藏</button>` : ''}
                            ${isSyncedTag ? `<button type="button" data-rt-resync="1" class="px-3 py-2 rounded-xl text-emerald-700 hover:bg-emerald-50 border border-emerald-200">恢复木木自动拉取</button>` : ''}
                        </div>
                        <div class="flex items-center gap-2 ml-auto">
                            <button type="button" data-close="1" class="px-3 py-2 rounded-xl border border-gray-200 text-gray-600 hover:bg-gray-50">取消</button>
                            <button type="submit" class="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-semibold">保存</button>
                        </div>
                    </div>
                </form>
            </div>
        `;
        document.body.appendChild(overlay);
        overlay.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => overlay.remove()));
        overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });

        const form = overlay.querySelector('[data-rt-form]');
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const fd = new FormData(form);
            const payload = {
                name: fd.get('name'),
                start_date: fd.get('start_date'),
                end_date: fd.get('end_date'),
                is_current: !!fd.get('is_current'),
                rent_amount: Number(fd.get('rent_amount')) || 0,
                elec_amount: Number(fd.get('elec_amount')) || 0,
                water_amount: Number(fd.get('water_amount')) || 0,
                gas_amount: Number(fd.get('gas_amount')) || 0,
                net_amount: Number(fd.get('net_amount')) || 0,
                other_amount: Number(fd.get('other_amount')) || 0,
                note: fd.get('note'),
            };
            const url = isNew ? '/api/rent-timeline/nodes' : `/api/rent-timeline/nodes/${n.id}`;
            const method = isNew ? 'POST' : 'PUT';
            const res = await api(method, url, payload).catch(err => { alert(err.message || '保存失败'); return null; });
            if (!res) return;
            rtState.nodes = res.nodes || [];
            overlay.remove();
            renderView();
        });

        overlay.querySelector('[data-rt-del]')?.addEventListener('click', async () => {
            if (!confirm(`确定删除/隐藏「${n.name}」吗？`)) return;
            const res = await api('DELETE', `/api/rent-timeline/nodes/${n.id}`).catch(() => null);
            if (!res) return;
            rtState.nodes = res.nodes || [];
            overlay.remove();
            renderView();
        });

        overlay.querySelector('[data-rt-resync]')?.addEventListener('click', async () => {
            const res = await api('PUT', `/api/rent-timeline/nodes/${n.id}`, { action: 'resync' }).catch(() => null);
            if (!res) return;
            rtState.nodes = res.nodes || [];
            overlay.remove();
            renderView();
        });
    }

    function bindEvents() {
        document.getElementById('rtSortBtn')?.addEventListener('click', () => {
            rtState.descOrder = !rtState.descOrder;
            renderView();
        });
        document.getElementById('rtAddBtn')?.addEventListener('click', () => openEditModal(null));
        document.getElementById('rtSyncBtn')?.addEventListener('click', async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            btn.textContent = '⏳ 拉取中...';
            try {
                const res = await api('POST', '/api/rent-timeline/sync', { force: false });
                rtState.nodes = res.nodes || [];
                rtState.lastSyncAt = res.last_sync_at || '';
                renderView();
            } catch (err) {
                alert(err.message || '更新失败');
                btn.disabled = false;
                btn.textContent = '🔄 更新数据';
            }
        });
        document.querySelectorAll('[data-rt-edit]').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = Number(btn.getAttribute('data-rt-edit'));
                const node = rtState.nodes.find(x => x.id === id);
                if (node) openEditModal(node);
            });
        });
        document.querySelectorAll('[data-rt-bills]').forEach(btn => {
            btn.addEventListener('click', () => {
                showBillsModal(btn.getAttribute('data-rt-bills'), btn.getAttribute('data-rt-name'));
            });
        });
    }

    window.renderRentTimelinePage = async function () {
        const view = document.getElementById('view');
        if (view) view.innerHTML = '<div class="text-gray-400 py-20 text-center">加载租房时间线...</div>';
        const data = await api('GET', '/api/rent-timeline').catch(() => ({ nodes: [], last_sync_at: '' }));
        rtState.nodes = data.nodes || [];
        rtState.lastSyncAt = data.last_sync_at || '';
        renderView();
    };
})();
