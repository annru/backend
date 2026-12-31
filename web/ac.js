// ========== ❄️ 空调伴侣局域网控制面板（仅在家里显示，可在 config.json hidden_modules 中隐藏） ==========
(function () {
    const esc = (s) => String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const MODES = [
        { id: 0, label: '制冷', icon: '❄️' },
        { id: 1, label: '制热', icon: '☀️' },
        { id: 2, label: '自动', icon: '🔄' },
        { id: 3, label: '送风', icon: '🌀' },
        { id: 4, label: '除湿', icon: '💧' },
    ];

    const FANS = [
        { id: 0, label: '自动' },
        { id: 1, label: '低风' },
        { id: 2, label: '中风' },
        { id: 3, label: '高风' },
    ];

    const AUTO_REFRESH_MS = 12000;

    const acState = {
        data: null,
        showAddTimer: false,
        busy: false,
        reloading: false,
        modalOpen: false,
        qrTimer: null,
        refreshTimer: null,
        activeSlot: null,
    };

    function formatRemaining(triggerAtMs) {
        const diffSec = Math.max(0, Math.floor((Number(triggerAtMs) - Date.now()) / 1000));
        if (diffSec < 60) return `${diffSec}秒后`;
        const mins = Math.ceil(diffSec / 60);
        if (mins < 60) return `${mins}分钟后`;
        const h = Math.floor(mins / 60);
        const m = mins % 60;
        return m > 0 ? `${h}小时${m}分后` : `${h}小时后`;
    }

    function renderTimerItem(t) {
        const actionText = t.action === 'on' ? '开启' : '关闭';
        const badgeCls = t.action === 'on'
            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
            : 'bg-slate-100 text-slate-600 border-slate-200';
        let timeLabel = '';
        if (t.kind === 'countdown') {
            timeLabel = formatRemaining(t.trigger_at);
        } else {
            const hh = String(t.hour ?? 0).padStart(2, '0');
            const mm = String(t.minute ?? 0).padStart(2, '0');
            timeLabel = `${hh}:${mm}${t.workdays_only ? ' 工作日' : ' 每天'}`;
        }
        return `
            <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200/80 text-xs">
                <div class="flex items-center gap-2 min-w-0">
                    <span class="px-1.5 py-0.5 rounded border text-[11px] font-medium ${badgeCls}">${actionText}</span>
                    <span class="font-medium text-slate-700 truncate">${esc(t.name || timeLabel)}</span>
                    <span class="text-slate-400 shrink-0">${esc(timeLabel)}</span>
                </div>
                <button type="button" data-ac-del-timer="${t.id}" class="text-slate-400 hover:text-rose-600 px-1 font-bold" title="删除定时">×</button>
            </div>
        `;
    }

    function renderCloudTimerItem(t) {
        const actionMap = {
            on: { text: '开启', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
            off: { text: '关闭', cls: 'bg-slate-100 text-slate-600 border-slate-200' },
            both: { text: '开关', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
        };
        const act = actionMap[t.action] || actionMap.off;
        let timeText = t.time_label || '';
        if (t.kind === 'countdown' && t.trigger_at && Number(t.trigger_at) > Date.now()) {
            timeText = `${formatRemaining(t.trigger_at)} · ${timeText}`;
        }
        const dimmed = t.enabled ? '' : 'opacity-60';
        const statusBadge = t.enabled
            ? '<span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0">已开启</span>'
            : '<span class="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 border border-slate-200 shrink-0">已停用</span>';
        return `
            <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-sky-50/40 border border-sky-200/70 text-xs ${dimmed}">
                <div class="flex items-center gap-2 min-w-0">
                    <span class="px-1.5 py-0.5 rounded border text-[11px] font-medium shrink-0 ${act.cls}">${act.text}</span>
                    <span class="font-medium text-slate-700 truncate">${esc(t.name || timeText)}</span>
                    <span class="text-slate-500 shrink-0">${esc(timeText)}</span>
                </div>
                ${statusBadge}
            </div>
        `;
    }

    function renderCloudTimersSection(cloud) {
        const c = cloud || {};
        const list = Array.isArray(c.timers) ? c.timers : [];
        let body = '';
        if (!c.connected) {
            body = `
                <div class="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                    <span>扫码绑定小米账号后可同步显示手机端定时</span>
                    <button type="button" data-ac-open-cfg="qr" class="px-2 py-0.5 rounded-md bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 font-medium shrink-0">扫码绑定</button>
                </div>
            `;
        } else if (!c.has_did) {
            body = `
                <div class="flex items-center justify-between gap-2 text-[11px] text-amber-700">
                    <span>缺少设备 DID，重新扫码即可自动补全</span>
                    <button type="button" data-ac-open-cfg="qr" class="px-2 py-0.5 rounded-md bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 font-medium shrink-0">扫码补全</button>
                </div>
            `;
        } else if (c.expired) {
            body = `
                <div class="flex items-center justify-between gap-2 text-[11px] text-amber-700 bg-amber-50 border border-amber-200/80 rounded-lg px-2.5 py-1.5">
                    <span>${esc(c.error || '米家登录态已过期，请重新扫码同步')}</span>
                    <button type="button" data-ac-open-cfg="qr" class="text-sky-700 hover:underline font-medium shrink-0">重新扫码</button>
                </div>
            `;
        } else if (c.error) {
            body = `<div class="text-[11px] text-rose-600 bg-rose-50 border border-rose-200/80 rounded-lg px-2.5 py-1.5">${esc(c.error)}</div>`;
        } else if (list.length > 0) {
            body = `<div class="space-y-1.5">${list.map(renderCloudTimerItem).join('')}</div>`;
        } else {
            body = `<div class="text-[11px] text-slate-400">米家 App 暂无定时任务</div>`;
        }

        const refreshBtn = (c.connected && c.has_did)
            ? `<button type="button" data-ac-refresh-cloud="1" class="px-1.5 py-0.5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 text-[11px]" title="立即同步米家定时">↻</button>`
            : '';

        return `
            <div class="pt-2 border-t border-slate-100 space-y-2">
                <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-1.5">
                        <span class="text-xs font-medium text-slate-600">📱 米家定时</span>
                        <span class="text-[10px] px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200">只读</span>
                    </div>
                    ${refreshBtn}
                </div>
                ${body}
            </div>
        `;
    }

    window.renderACDashboardCard = function (acData) {
        if (acData) acState.data = acData;
        const d = acState.data || { config: {}, state: {}, timers: [], cloud: {} };
        const cfg = d.config || {};
        const st = d.state || {};
        const timers = Array.isArray(d.timers) ? d.timers : [];
        const cloud = d.cloud || {};
        const name = cfg.name || '客厅空调';

        if (!st.configured) {
            return `
                <div class="relative overflow-hidden bg-gradient-to-br from-cyan-50/80 via-white/90 to-sky-50/70 backdrop-blur-md rounded-3xl border border-cyan-200/70 p-4 shadow-sm h-full flex flex-col">
                    <div class="pointer-events-none absolute -top-8 -right-8 w-28 h-28 rounded-full bg-cyan-300/20 blur-2xl"></div>
                    <div class="relative z-10 flex-1 flex flex-col justify-between">
                    <div class="flex items-center justify-between mb-2">
                        <div class="flex items-center gap-2">
                            <span class="text-lg">❄️</span>
                            <h3 class="font-semibold text-slate-800 text-sm">${esc(name)} · 空调伴侣</h3>
                        </div>
                        <span class="text-[11px] px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">未配置</span>
                    </div>
                    <p class="text-xs text-slate-500 mb-3">仅在家庭局域网内通过 miIO 协议直连控制空调伴侣2，支持开关、调温、模式与定时。</p>
                    <button type="button" data-ac-open-cfg="1" class="w-full py-2 px-3 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-medium transition">
                        ⚙️ 配置 IP / Token 或小米扫码获取
                    </button>
                    </div>
                </div>
            `;
        }

        const isOn = !!st.power;
        const temp = st.temp >= 16 && st.temp <= 30 ? st.temp : 26;
        const mode = Number.isInteger(st.mode) ? st.mode : 0;
        const fan = Number.isInteger(st.fan) ? st.fan : 0;
        const onlineBadge = st.online
            ? `<span class="text-[11px] px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">局域网在线</span>`
            : `<span class="text-[11px] px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200" title="${esc(st.error || '离线')}">离线</span>`;

        const powerBadge = st.power_w > 0
            ? `<span class="text-[11px] px-2 py-0.5 rounded-full bg-sky-50 text-sky-700 border border-sky-200">⚡ ${st.power_w}W</span>`
            : '';

        return `
            <div class="relative overflow-hidden bg-gradient-to-br from-cyan-50/80 via-white/90 to-sky-50/70 backdrop-blur-md rounded-3xl border border-cyan-200/70 p-4 shadow-sm h-full flex flex-col gap-3">
                <div class="pointer-events-none absolute -top-10 -right-10 w-32 h-32 rounded-full bg-cyan-300/25 blur-2xl"></div>
                <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-2 min-w-0">
                        <span class="text-lg">❄️</span>
                        <h3 class="font-semibold text-slate-800 text-sm truncate">${esc(name)}</h3>
                        ${onlineBadge}
                        ${powerBadge}
                    </div>
                    <div class="flex items-center gap-1 shrink-0">
                        <button type="button" data-ac-refresh="1" class="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 text-xs" title="刷新状态">↻</button>
                        <button type="button" data-ac-open-cfg="1" class="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 text-xs" title="设备配置">⚙️</button>
                    </div>
                </div>

                ${st.error && !st.online ? `<div class="text-[11px] text-rose-600 bg-rose-50 border border-rose-200/80 rounded-lg px-2.5 py-1.5">${esc(st.error)}</div>` : ''}

                <div class="flex items-center justify-between gap-3 bg-slate-50 rounded-xl p-3 border border-slate-200/70">
                    <button type="button" data-ac-power="${isOn ? '0' : '1'}"
                        class="px-3.5 py-2 rounded-xl text-xs font-semibold transition flex items-center gap-1.5 ${isOn ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm' : 'bg-slate-200 hover:bg-slate-300 text-slate-700'}">
                        <span>⏻</span>
                        <span>${isOn ? '运行中 · 点击关闭' : '已关机 · 点击开启'}</span>
                    </button>

                    <div class="flex items-center gap-2">
                        <button type="button" data-ac-temp="${Math.max(16, temp - 1)}" class="w-8 h-8 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 font-bold text-sm">−</button>
                        <div class="text-center min-w-[48px]">
                            <div class="text-xl font-bold text-slate-800 leading-none">${temp}°C</div>
                        </div>
                        <button type="button" data-ac-temp="${Math.min(30, temp + 1)}" class="w-8 h-8 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 font-bold text-sm">+</button>
                    </div>
                </div>

                <div class="space-y-2">
                    <div class="flex items-center gap-1.5 flex-wrap">
                        <span class="text-[11px] text-slate-400 mr-1">模式</span>
                        ${MODES.map(m => `
                            <button type="button" data-ac-mode="${m.id}"
                                class="px-2 py-1 rounded-lg text-[11px] font-medium border transition ${mode === m.id ? 'bg-sky-600 text-white border-sky-600' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}">
                                ${m.icon} ${m.label}
                            </button>
                        `).join('')}
                    </div>
                    <div class="flex items-center gap-1.5 flex-wrap">
                        <span class="text-[11px] text-slate-400 mr-1">风速</span>
                        ${FANS.map(f => `
                            <button type="button" data-ac-fan="${f.id}"
                                class="px-2 py-1 rounded-lg text-[11px] font-medium border transition ${fan === f.id ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}">
                                ${f.label}
                            </button>
                        `).join('')}
                    </div>
                </div>

                ${renderCloudTimersSection(cloud)}

                <div class="mt-auto pt-2 border-t border-slate-100 space-y-2">
                    <div class="flex items-center justify-between gap-2 flex-wrap">
                        <span class="text-xs font-medium text-slate-600">⏰ 本机定时</span>
                        <div class="flex items-center gap-1 flex-wrap">
                            <button type="button" data-ac-countdown="30" class="px-2 py-0.5 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px]">30分后关</button>
                            <button type="button" data-ac-countdown="60" class="px-2 py-0.5 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px]">1小时后关</button>
                            <button type="button" data-ac-countdown="120" class="px-2 py-0.5 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px]">2小时后关</button>
                            <button type="button" data-ac-toggle-timer-form="1" class="px-2 py-0.5 rounded-md bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-200 text-[11px]">+ 定时</button>
                        </div>
                    </div>

                    ${acState.showAddTimer ? `
                        <form data-ac-timer-form="1" class="p-2.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-xs">
                            <div class="flex items-center gap-2 flex-wrap">
                                <input type="time" name="time" value="23:00" required class="px-2 py-1 rounded-lg border border-slate-200 bg-white text-slate-700" />
                                <select name="action" class="px-2 py-1 rounded-lg border border-slate-200 bg-white text-slate-700">
                                    <option value="off">关闭空调</option>
                                    <option value="on">开启空调</option>
                                </select>
                                <label class="flex items-center gap-1 text-slate-600 cursor-pointer">
                                    <input type="checkbox" name="workdays_only" class="rounded" />
                                    <span>仅工作日</span>
                                </label>
                                <button type="submit" class="ml-auto px-3 py-1 rounded-lg bg-sky-600 hover:bg-sky-700 text-white font-medium">保存</button>
                            </div>
                        </form>
                    ` : ''}

                    ${timers.length > 0 ? `<div class="space-y-1.5">${timers.map(renderTimerItem).join('')}</div>` : `<div class="text-[11px] text-slate-400">暂无定时任务</div>`}
                </div>
            </div>
        `;
    };

    function stopAutoRefresh() {
        if (acState.refreshTimer) {
            clearInterval(acState.refreshTimer);
            acState.refreshTimer = null;
        }
    }

    function canAutoRefresh(slot) {
        if (!slot || !slot.isConnected) return false;
        if (document.visibilityState !== 'visible') return false;
        if (acState.busy || acState.reloading || acState.modalOpen || acState.showAddTimer) return false;
        return !!(acState.data && acState.data.state && acState.data.state.configured);
    }

    function ensureAutoRefresh(slot) {
        acState.activeSlot = slot || null;
        stopAutoRefresh();
        if (!slot || !slot.isConnected) return;
        acState.refreshTimer = setInterval(() => {
            const cur = acState.activeSlot;
            if (!cur || !cur.isConnected) {
                stopAutoRefresh();
                return;
            }
            if (canAutoRefresh(cur)) {
                reloadACStatus(cur, { silent: true });
            }
        }, AUTO_REFRESH_MS);
    }

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
            const cur = acState.activeSlot;
            if (canAutoRefresh(cur)) {
                reloadACStatus(cur, { silent: true });
            }
        }
    });

    async function reloadACStatus(slot, { silent = false, refreshCloud = false } = {}) {
        if (acState.reloading) return;
        acState.reloading = true;
        try {
            const url = refreshCloud ? '/api/ac/status?refresh_cloud=1' : '/api/ac/status';
            const resp = await fetch(url);
            if (!resp.ok) return;
            const data = await resp.json();
            acState.data = data;
            if (slot && slot.isConnected && (!silent || (!acState.showAddTimer && !acState.modalOpen))) {
                slot.innerHTML = window.renderACDashboardCard(data);
                window.bindDashboardACEvents(slot);
            }
        } catch (_) {
        } finally {
            acState.reloading = false;
        }
    }

    async function sendControl(slot, payload) {
        if (acState.busy) return;
        acState.busy = true;
        try {
            const resp = await fetch('/api/ac/control', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) {
                alert(data.error || '控制失败');
            }
            await reloadACStatus(slot);
        } finally {
            acState.busy = false;
        }
    }

    function openConfigModal(slot, { autoStartQR = false } = {}) {
        acState.modalOpen = true;
        const cfg = (acState.data && acState.data.config) || {};
        const cloud = (acState.data && acState.data.cloud) || {};
        let needReloadOnClose = false;
        const overlay = document.createElement('div');
        overlay.className = 'fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4';
        overlay.innerHTML = `
            <div class="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-md p-5 space-y-4">
                <div class="flex items-center justify-between">
                    <h3 class="font-semibold text-slate-800 text-base">❄️ 空调伴侣2 局域网配置</h3>
                    <button type="button" data-close="1" class="text-slate-400 hover:text-slate-700 text-lg font-bold">×</button>
                </div>

                <form data-cfg-form="1" class="space-y-3 text-xs">
                    <div>
                        <label class="block text-slate-600 mb-1">设备名称</label>
                        <input name="name" value="${esc(cfg.name || '客厅空调')}" class="w-full px-3 py-2 rounded-xl border border-slate-200 focus:outline-none focus:border-sky-500" />
                    </div>
                    <div>
                        <label class="block text-slate-600 mb-1">局域网 IP</label>
                        <input name="ip" value="${esc(cfg.ip || '')}" placeholder="例如 192.168.1.50" required class="w-full px-3 py-2 rounded-xl border border-slate-200 focus:outline-none focus:border-sky-500" />
                    </div>
                    <div>
                        <label class="block text-slate-600 mb-1">32位设备 Token（留空则保留原 Token）</label>
                        <input name="token" value="${esc(cfg.token || '')}" placeholder="32位十六进制字符串" class="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono focus:outline-none focus:border-sky-500" />
                    </div>
                    <div class="grid grid-cols-2 gap-2">
                        <div>
                            <label class="block text-slate-600 mb-1">设备型号</label>
                            <input name="model" value="${esc(cfg.model || 'lumi.acpartner.mcn02')}" class="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono focus:outline-none focus:border-sky-500" />
                        </div>
                        <div>
                            <label class="block text-slate-600 mb-1">设备 DID（同步米家定时）</label>
                            <input name="did" value="${esc(cfg.did || '')}" placeholder="扫码自动填入" class="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono focus:outline-none focus:border-sky-500" />
                        </div>
                    </div>
                    <div class="flex items-center justify-end gap-2 pt-1">
                        <button type="button" data-close="1" class="px-3 py-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50">取消</button>
                        <button type="submit" class="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-medium">保存并测试连接</button>
                    </div>
                </form>

                <div class="pt-3 border-t border-slate-100 space-y-2">
                    <div class="flex items-center justify-between gap-2">
                        <span class="text-xs font-medium text-slate-700">米家 App 扫码（提取 Token & 同步定时）</span>
                        <div class="flex items-center gap-1.5 shrink-0">
                            ${cloud.connected ? `<button type="button" data-micloud-unbind="1" class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-rose-50 text-slate-600 hover:text-rose-600 border border-slate-200 text-xs">解绑</button>` : ''}
                            <button type="button" data-qr-start="1" class="px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 text-xs font-medium">${cloud.connected ? '重新扫码' : '生成二维码'}</button>
                        </div>
                    </div>
                    ${cloud.connected ? `<div class="text-[11px] ${cloud.expired ? 'text-amber-600' : 'text-emerald-700'}">${cloud.expired ? '小米云登录态已过期，请重新扫码' : `已绑定小米账号 (${esc(cloud.user_id || '')}) · 支持米家定时只读同步`}</div>` : ''}
                    <div data-qr-area="1" class="text-xs text-slate-500"></div>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);

        let pollToken = 0;
        const stopQRPoll = () => {
            pollToken += 1;
            if (acState.qrTimer) {
                clearTimeout(acState.qrTimer);
                acState.qrTimer = null;
            }
        };

        const cleanup = () => {
            acState.modalOpen = false;
            stopQRPoll();
            overlay.remove();
            if (needReloadOnClose) {
                reloadACStatus(slot, { refreshCloud: true });
            }
        };

        overlay.querySelectorAll('[data-close]').forEach(btn => btn.addEventListener('click', cleanup));
        overlay.addEventListener('click', (e) => { if (e.target === overlay) cleanup(); });

        const unbindBtn = overlay.querySelector('[data-micloud-unbind]');
        if (unbindBtn) {
            unbindBtn.addEventListener('click', async () => {
                await fetch('/api/ac/micloud/auth', { method: 'DELETE' });
                needReloadOnClose = true;
                cleanup();
            });
        }

        const form = overlay.querySelector('[data-cfg-form]');
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const fd = new FormData(form);
            const resp = await fetch('/api/ac/config', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: fd.get('name'),
                    ip: fd.get('ip'),
                    token: fd.get('token'),
                    model: fd.get('model'),
                    did: fd.get('did'),
                }),
            });
            const res = await resp.json().catch(() => ({}));
            if (!resp.ok) {
                alert(res.error || '保存失败');
                return;
            }
            needReloadOnClose = false;
            cleanup();
            await reloadACStatus(slot, { refreshCloud: true });
        });

        const qrBtn = overlay.querySelector('[data-qr-start]');
        const qrArea = overlay.querySelector('[data-qr-area]');
        qrBtn.addEventListener('click', async () => {
            stopQRPoll();
            const myToken = pollToken;
            qrArea.innerHTML = '正在请求小米登录二维码...';
            const resp = await fetch('/api/ac/micloud/qr', { method: 'POST' });
            const res = await resp.json().catch(() => ({}));
            if (myToken !== pollToken) return;
            if (!resp.ok) {
                qrArea.innerHTML = `<span class="text-rose-600">${esc(res.error || '获取二维码失败')}</span>`;
                return;
            }
            qrArea.innerHTML = `
                <div class="flex flex-col items-center gap-2 py-2">
                    <img src="${esc(res.qr_url)}" alt="小米登录二维码" class="w-40 h-40 rounded-lg border border-slate-200" />
                    <span class="text-[11px] text-slate-500">请使用米家 App 扫一扫确认登录，等待自动拉取设备...</span>
                </div>
            `;

            const pollOnce = async () => {
                if (myToken !== pollToken) return;
                try {
                    const pr = await fetch(`/api/ac/micloud/poll?session_id=${encodeURIComponent(res.session_id)}`);
                    const pd = await pr.json().catch(() => ({}));
                    if (myToken !== pollToken) return;
                    if (pd.status === 'waiting') {
                        acState.qrTimer = setTimeout(pollOnce, 1000);
                        return;
                    }
                    stopQRPoll();
                    if (pd.status === 'ok' && Array.isArray(pd.devices)) {
                        needReloadOnClose = true;
                        if (pd.auto_bound_did) {
                            form.querySelector('[name="did"]').value = pd.auto_bound_did;
                        }
                        const withIP = pd.devices.filter(d => d.localip && d.token);
                        const list = withIP.length > 0 ? withIP : pd.devices.filter(d => d.token);
                        const boundTip = pd.auto_bound_did
                            ? `<div class="mb-2 text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5">✅ 已绑定小米账号并匹配设备 DID，关闭弹窗即可查看米家定时。</div>`
                            : `<div class="mb-2 text-[11px] text-sky-700 bg-sky-50 border border-sky-200 rounded-lg px-2.5 py-1.5">✅ 已绑定小米账号，请点下方设备「填入」并保存配置。</div>`;
                        if (list.length === 0) {
                            qrArea.innerHTML = boundTip + '<span class="text-amber-600">未发现带 Token 的设备。</span>';
                            return;
                        }
                        qrArea.innerHTML = boundTip + `
                            <div class="space-y-1.5 max-h-44 overflow-y-auto">
                                ${list.map((dev, idx) => `
                                    <div class="flex items-center justify-between gap-2 p-2 rounded-lg bg-slate-50 border border-slate-200">
                                        <div class="min-w-0">
                                            <div class="font-medium text-slate-700 truncate">${esc(dev.name || dev.model)}</div>
                                            <div class="text-[11px] text-slate-400 font-mono truncate">${esc(dev.localip || '无局域网IP')} · ${esc(dev.model)}</div>
                                        </div>
                                        <button type="button" data-pick-dev="${idx}" class="px-2 py-1 rounded bg-sky-600 text-white text-[11px] shrink-0">填入</button>
                                    </div>
                                `).join('')}
                            </div>
                        `;
                        qrArea.querySelectorAll('[data-pick-dev]').forEach(b => {
                            b.addEventListener('click', () => {
                                const dev = list[Number(b.getAttribute('data-pick-dev'))];
                                if (!dev) return;
                                form.querySelector('[name="name"]').value = dev.name || '客厅空调';
                                if (dev.localip) form.querySelector('[name="ip"]').value = dev.localip;
                                form.querySelector('[name="token"]').value = dev.token || '';
                                form.querySelector('[name="model"]').value = dev.model || 'lumi.acpartner.mcn02';
                                form.querySelector('[name="did"]').value = dev.did || '';
                            });
                        });
                    } else {
                        qrArea.innerHTML = `<span class="text-rose-600">${esc(pd.error || '拉取设备失败')}</span>`;
                    }
                } catch (_) {
                    if (myToken === pollToken) {
                        acState.qrTimer = setTimeout(pollOnce, 2000);
                    }
                }
            };
            acState.qrTimer = setTimeout(pollOnce, 1200);
        });

        if (autoStartQR) {
            qrBtn.click();
        }
    }

    window.bindDashboardACEvents = function (slot) {
        if (!slot) return;
        ensureAutoRefresh(slot);

        slot.querySelector('[data-ac-refresh]')?.addEventListener('click', () => reloadACStatus(slot, { refreshCloud: true }));
        slot.querySelector('[data-ac-refresh-cloud]')?.addEventListener('click', () => reloadACStatus(slot, { refreshCloud: true }));
        slot.querySelectorAll('[data-ac-open-cfg]').forEach(btn => {
            btn.addEventListener('click', () => {
                const mode = btn.getAttribute('data-ac-open-cfg');
                openConfigModal(slot, { autoStartQR: mode === 'qr' });
            });
        });

        slot.querySelector('[data-ac-power]')?.addEventListener('click', (e) => {
            const on = e.currentTarget.getAttribute('data-ac-power') === '1';
            sendControl(slot, { power: on });
        });

        slot.querySelectorAll('[data-ac-temp]').forEach(btn => {
            btn.addEventListener('click', () => {
                sendControl(slot, { temp: Number(btn.getAttribute('data-ac-temp')) });
            });
        });

        slot.querySelectorAll('[data-ac-mode]').forEach(btn => {
            btn.addEventListener('click', () => {
                sendControl(slot, { mode: Number(btn.getAttribute('data-ac-mode')) });
            });
        });

        slot.querySelectorAll('[data-ac-fan]').forEach(btn => {
            btn.addEventListener('click', () => {
                sendControl(slot, { fan: Number(btn.getAttribute('data-ac-fan')) });
            });
        });

        slot.querySelectorAll('[data-ac-countdown]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const minutes = Number(btn.getAttribute('data-ac-countdown'));
                await fetch('/api/ac/timers', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ kind: 'countdown', action: 'off', minutes }),
                });
                await reloadACStatus(slot);
            });
        });

        slot.querySelector('[data-ac-toggle-timer-form]')?.addEventListener('click', () => {
            acState.showAddTimer = !acState.showAddTimer;
            slot.innerHTML = window.renderACDashboardCard(acState.data);
            window.bindDashboardACEvents(slot);
        });

        slot.querySelector('[data-ac-timer-form]')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            const [hh, mm] = String(fd.get('time') || '23:00').split(':').map(Number);
            await fetch('/api/ac/timers', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    kind: 'schedule',
                    action: fd.get('action') || 'off',
                    hour: hh || 0,
                    minute: mm || 0,
                    workdays_only: !!fd.get('workdays_only'),
                }),
            });
            acState.showAddTimer = false;
            await reloadACStatus(slot);
        });

        slot.querySelectorAll('[data-ac-del-timer]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = btn.getAttribute('data-ac-del-timer');
                await fetch(`/api/ac/timers/${id}`, { method: 'DELETE' });
                await reloadACStatus(slot);
            });
        });
    };
})();
