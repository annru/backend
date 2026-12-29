// ========== 🔋 手机电池低电量提醒面板（微信消息桥推送 + 早高峰声音/语音/弹窗提醒） ==========
(function () {
    const esc = (s) => String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const SOUND_KEY = 'wx_battery_sound_enabled';
    const ACK_DATE_KEY = 'wx_battery_ack_date';
    const REPEAT_INTERVAL_MS = 10 * 60 * 1000; // 未充电时每 10 分钟重复提醒一次

    const batState = {
        data: null,
        soundEnabled: localStorage.getItem(SOUND_KEY) !== '0',
        snoozeUntil: 0,
        lastAlertAt: 0,
        wasAlerting: false,
        pollTimer: null,
    };

    function todayKey() {
        const d = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }

    function isAckedToday() {
        return localStorage.getItem(ACK_DATE_KEY) === todayKey();
    }

    function setAckedToday() {
        localStorage.setItem(ACK_DATE_KEY, todayKey());
    }

    function clearAckedToday() {
        localStorage.removeItem(ACK_DATE_KEY);
    }

    function relTime(ms) {
        if (!ms) return '从未上报';
        const diff = Math.max(0, Math.floor((Date.now() - ms) / 1000));
        if (diff < 60) return '刚刚';
        if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
        if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
        const d = new Date(ms);
        const pad = (n) => String(n).padStart(2, '0');
        return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    function pluggedLabel(plugged) {
        switch (plugged) {
            case 'ac': return '电源适配器';
            case 'usb': return 'USB 充电';
            case 'wireless': return '无线充电';
            default: return '充电中';
        }
    }

    function playBatteryAlertChime(urgent = true) {
        if (!batState.soundEnabled) return;
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return;
            const ctx = new Ctx();
            // 清脆三连音（与公交提醒双音区分）
            const notes = urgent ? [987.77, 1318.51, 987.77, 1318.51] : [659.25, 987.77];
            notes.forEach((freq, idx) => {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = 'triangle';
                osc.frequency.value = freq;
                const t0 = ctx.currentTime + idx * 0.16;
                gain.gain.setValueAtTime(0.001, t0);
                gain.gain.exponentialRampToValueAtTime(0.24, t0 + 0.02);
                gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.14);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start(t0);
                osc.stop(t0 + 0.15);
            });
            setTimeout(() => { try { ctx.close(); } catch (_) {} }, 1000);
        } catch (_) {}
    }

    function speakBatteryText(text) {
        if (!batState.soundEnabled || !('speechSynthesis' in window)) return;
        try {
            const u = new SpeechSynthesisUtterance(text);
            u.lang = 'zh-CN';
            u.rate = 1.05;
            window.speechSynthesis.speak(u);
        } catch (_) {}
    }

    function notifyBatteryDesktop(title, body) {
        if (!('Notification' in window)) return;
        if (Notification.permission === 'granted') {
            try {
                const n = new Notification(title, { body, tag: 'wx-battery-low' });
                n.onclick = () => {
                    window.focus();
                    location.hash = '#/home';
                    n.close();
                };
            } catch (_) {}
        }
    }

    function triggerLowBatteryAlert(bat, force = false) {
        const now = Date.now();
        if (!force) {
            if (isAckedToday()) return;
            if (now < batState.snoozeUntil) return;
            if (now - batState.lastAlertAt < REPEAT_INTERVAL_MS) return;
        }
        batState.lastAlertAt = now;
        const level = bat && bat.level >= 0 ? bat.level : 20;
        const threshold = bat?.config?.threshold || 30;
        playBatteryAlertChime(true);
        speakBatteryText(`注意，手机电量仅剩百分之${level}，低于百分之${threshold}，请出门前抓紧充电`);
        notifyBatteryDesktop(
            `🪫 手机电量仅剩 ${level}%，请尽快充电！`,
            `${bat?.device || '手机'} 未在充电，出门前记得补电（阈值 ${threshold}%）`
        );
        fetch('/api/wechat/flash', { method: 'POST' }).catch(() => {});
    }

    function evaluateAlert(bat) {
        if (!bat) return;
        // 一旦开始充电或电量恢复，清除提醒状态
        if (bat.charging || (bat.level >= 0 && bat.level >= (bat.config?.threshold || 30))) {
            batState.wasAlerting = false;
            batState.snoozeUntil = 0;
            return;
        }
        if (bat.alert_active) {
            batState.wasAlerting = true;
            triggerLowBatteryAlert(bat, false);
        } else {
            batState.wasAlerting = false;
        }
    }

    // ========== 紧凑电量徽章（常驻显示在微信卡片/微信页顶栏，点击打开设置与测试） ==========
    window.renderBatteryMiniPill = function (bat) {
        const b = bat || batState.data;
        if (!b || b.level < 0) {
            return `<button type="button" data-battery-open-cfg class="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-500 border border-gray-200 transition cursor-pointer" title="点击配置早高峰低电量提醒">🔋 电量未同步</button>`;
        }
        const threshold = b.config?.threshold || 30;
        const isLow = b.level < threshold && !b.charging;
        const cls = b.is_stale
            ? 'bg-gray-100 text-gray-500 border-gray-200 hover:bg-gray-200'
            : b.charging
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                : isLow
                    ? 'bg-rose-50 text-rose-700 border-rose-300 hover:bg-rose-100 font-semibold'
                    : 'bg-sky-50 text-sky-700 border-sky-200 hover:bg-sky-100';
        const icon = b.charging ? '⚡' : (isLow ? '🪫' : '🔋');
        const suffix = b.is_stale ? ' · 离线' : (b.charging ? ' 充电中' : '');
        const tip = `手机电量 ${b.level}%${b.charging ? '（' + pluggedLabel(b.plugged) + '）' : '（未充电）'} · 更新于 ${relTime(b.updated_at)} · 点击设置低电量提醒`;
        return `<button type="button" data-battery-open-cfg class="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full border transition cursor-pointer ${cls}" title="${esc(tip)}">${icon} ${b.level}%${suffix}</button>`;
    };

    // ========== 仪表盘早高峰低电量提醒横幅卡片 ==========
    window.renderBatteryDashboardCard = function (bat) {
        const b = bat || batState.data;
        if (!b || !b.config || !b.config.enabled || !b.in_watch_window) return '';

        const cfg = b.config;
        // 若仅在家里提醒且当前为公司配置，则完全隐藏早高峰横幅
        if (cfg.home_only !== false && b.profile === 'company') return '';

        const threshold = cfg.threshold || 30;
        const acked = isAckedToday();
        const snoozed = Date.now() < batState.snoozeUntil;

        // 1. 低电量未充电 → 强提醒卡片
        if (b.alert_active) {
            const pct = Math.max(0, Math.min(100, b.level));
            const ringCls = (!acked && !snoozed)
                ? 'bg-rose-50 border-rose-500 ring-2 ring-rose-300 shadow-md'
                : 'bg-amber-50/70 border-amber-300 shadow-sm';
            return `
            <div class="rounded-2xl border p-5 transition-all ${ringCls}">
                <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <div class="flex flex-wrap items-center gap-2">
                        <span class="text-base font-bold text-rose-700">🪫 手机低电量充电提醒</span>
                        <span class="px-2 py-0.5 rounded-full text-[11px] font-medium bg-white/90 text-rose-700 border border-rose-200">${esc(b.device || '手机')} · ${esc(relTime(b.updated_at))}</span>
                    </div>
                    <div class="flex flex-wrap items-center gap-1.5">
                        <button type="button" id="batSoundBtn" class="px-2.5 py-1 rounded-lg text-xs border ${batState.soundEnabled ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-white border-gray-200 text-gray-500'} cursor-pointer">
                            ${batState.soundEnabled ? '🔔 声音已开' : '🔕 已静音'}
                        </button>
                        <button type="button" id="batCfgBtn" class="px-2.5 py-1 rounded-lg text-xs border border-gray-200 bg-white text-gray-600 hover:bg-gray-50 cursor-pointer">⚙️ 设置</button>
                    </div>
                </div>

                <div class="px-4 py-3 rounded-xl bg-rose-600 text-white flex flex-wrap items-center justify-between gap-3">
                    <div class="flex items-center gap-3">
                        <div class="text-3xl font-extrabold leading-none">${pct}%</div>
                        <div>
                            <div class="font-bold text-sm">⚡ 出门前请马上给手机充电！</div>
                            <div class="text-xs text-rose-100 mt-0.5">当前电量低于阈值 ${threshold}% 且未接通电源（插上充电器后会自动解除提醒）</div>
                        </div>
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0">
                        ${acked
                            ? `<button type="button" id="batUnackBtn" class="px-3 py-1.5 rounded-lg bg-white/20 hover:bg-white/30 text-white text-xs font-medium cursor-pointer">已今日静默 · 恢复</button>`
                            : `<button type="button" id="batSnoozeBtn" class="px-2.5 py-1.5 rounded-lg bg-white/20 hover:bg-white/30 text-white text-xs font-medium cursor-pointer">${snoozed ? '已延后提醒' : '10分后再提醒'}</button>
                               <button type="button" id="batAckBtn" class="px-3 py-1.5 rounded-lg bg-white text-rose-700 hover:bg-rose-50 text-xs font-bold cursor-pointer">知道了（今日静默）</button>`
                        }
                    </div>
                </div>

                <div class="mt-3 flex items-center gap-3">
                    <div class="flex-1 h-2.5 bg-rose-200/70 rounded-full overflow-hidden">
                        <div class="h-full bg-rose-600 rounded-full transition-all" style="width:${pct}%"></div>
                    </div>
                    <div class="text-xs text-gray-500 shrink-0">监控：${cfg.workdays_only ? '工作日 ' : '每天 '}${esc(cfg.watch_start)}~${esc(cfg.watch_end)}（&lt;${threshold}%）</div>
                </div>
            </div>`;
        }

        // 2. 低于阈值但已插上充电器 → 绿色安心条
        if (!b.is_stale && b.level >= 0 && b.level < threshold && b.charging) {
            const pct = Math.max(0, Math.min(100, b.level));
            return `
            <div class="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4 shadow-sm transition-all">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex items-center gap-2.5">
                        <span class="text-xl">⚡</span>
                        <div>
                            <div class="text-sm font-bold text-emerald-800">手机正在充电中 · 当前 ${pct}%（${esc(pluggedLabel(b.plugged))}）</div>
                            <div class="text-xs text-emerald-700/80 mt-0.5">已接通电源，低电量报警自动解除 · 建议充至 50% 以上再出门（${esc(relTime(b.updated_at))}）</div>
                        </div>
                    </div>
                    <button type="button" id="batCfgBtn" class="px-2.5 py-1 rounded-lg text-xs border border-emerald-200 bg-white text-emerald-700 hover:bg-emerald-50 cursor-pointer">⚙️ 设置</button>
                </div>
            </div>`;
        }

        // 3. 早高峰长时间未收到手机心跳 → 温和离线提示
        if (b.stale_alert) {
            return `
            <div class="rounded-2xl border border-amber-200 bg-amber-50/60 p-4 shadow-sm transition-all">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex items-center gap-2.5">
                        <span class="text-lg">📵</span>
                        <div>
                            <div class="text-sm font-semibold text-amber-900">早高峰暂未收到手机电量</div>
                            <div class="text-xs text-amber-700/90 mt-0.5">上次同步：${esc(relTime(b.updated_at))}${b.level >= 0 ? `（上次 ${b.level}%）` : ''} · 请确认手机「微信消息桥」已连回家里电脑</div>
                        </div>
                    </div>
                    <div class="flex items-center gap-1.5">
                        <button type="button" id="batRefreshBtn" class="px-2.5 py-1 rounded-lg text-xs border border-amber-200 bg-white text-amber-800 hover:bg-amber-50 cursor-pointer">🔄 刷新</button>
                        <button type="button" id="batCfgBtn" class="px-2.5 py-1 rounded-lg text-xs border border-amber-200 bg-white text-amber-800 hover:bg-amber-50 cursor-pointer">⚙️ 设置</button>
                    </div>
                </div>
            </div>`;
        }

        return '';
    };

    function bindCardEvents(slot) {
        if (!slot) return;
        slot.querySelector('#batSoundBtn')?.addEventListener('click', () => {
            batState.soundEnabled = !batState.soundEnabled;
            localStorage.setItem(SOUND_KEY, batState.soundEnabled ? '1' : '0');
            if (batState.soundEnabled) {
                playBatteryAlertChime(false);
                if ('Notification' in window && Notification.permission === 'default') {
                    Notification.requestPermission().catch(() => {});
                }
            }
            refreshBatterySlot();
        });
        slot.querySelector('#batCfgBtn')?.addEventListener('click', () => {
            window.openBatterySettingsModal();
        });
        slot.querySelector('#batRefreshBtn')?.addEventListener('click', () => {
            pollBatteryStatus();
        });
        slot.querySelector('#batAckBtn')?.addEventListener('click', () => {
            setAckedToday();
            refreshBatterySlot();
        });
        slot.querySelector('#batUnackBtn')?.addEventListener('click', () => {
            clearAckedToday();
            batState.lastAlertAt = 0;
            refreshBatterySlot();
        });
        slot.querySelector('#batSnoozeBtn')?.addEventListener('click', () => {
            batState.snoozeUntil = Date.now() + 10 * 60 * 1000;
            refreshBatterySlot();
        });
    }

    function refreshBatterySlot() {
        const slot = document.getElementById('dashboard-battery-slot');
        if (slot) {
            slot.innerHTML = window.renderBatteryDashboardCard(batState.data);
            bindCardEvents(slot);
        }
        // 同步刷新页面上所有微型电量徽章
        document.querySelectorAll('[data-battery-pill-host]').forEach((host) => {
            host.innerHTML = window.renderBatteryMiniPill(batState.data);
            host.querySelector('[data-battery-open-cfg]')?.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                window.openBatterySettingsModal();
            });
        });
    }

    window.bindDashboardBatteryEvents = function (slot) {
        bindCardEvents(slot);
    };

    // ========== ⚙️ 电池提醒设置与测试弹窗 ==========
    window.openBatterySettingsModal = async function () {
        const root = document.getElementById('modalRoot');
        if (!root) return;
        let b = batState.data;
        try {
            b = await api('GET', '/api/wechat/battery');
            batState.data = b;
        } catch (_) {}
        const cfg = b?.config || {
            enabled: true, threshold: 30, watch_start: '07:00', watch_end: '09:00', workdays_only: true, stale_minutes: 15,
        };
        const levelText = (b && b.level >= 0)
            ? `${b.charging ? '⚡ 充电中' : '🔋 未充电'} · ${b.level}%${b.charging ? '（' + pluggedLabel(b.plugged) + '）' : ''}`
            : '尚未收到手机电量（请升级并打开手机端「微信消息桥」）';

        root.innerHTML = `
        <div class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4" id="batCfgBg">
            <div class="bg-white rounded-2xl shadow-xl max-w-md w-full p-5 border border-gray-100 space-y-4">
                <div class="flex items-center justify-between">
                    <h3 class="text-base font-bold text-gray-800">🔋 手机低电量充电提醒</h3>
                    <button type="button" id="batCfgClose" class="text-gray-400 hover:text-gray-600 text-xl leading-none cursor-pointer">&times;</button>
                </div>

                <div class="p-3.5 rounded-xl bg-gray-50 border border-gray-100 space-y-1">
                    <div class="text-sm font-semibold text-gray-800">${esc(levelText)}</div>
                    <div class="text-xs text-gray-500">设备：${esc(b?.device || '未连接')} · 上次更新：${esc(relTime(b?.updated_at))}</div>
                    <div class="text-[11px] text-emerald-700 pt-1">💡 保存后的阈值与时段会在下次心跳自动同步到手机端「微信消息桥」（支持静音穿透响铃）。</div>
                </div>

                <div class="grid grid-cols-2 gap-3 text-xs">
                    <div class="col-span-2 flex items-center justify-between p-2.5 rounded-lg bg-gray-50 border border-gray-100">
                        <span class="font-medium text-gray-700">启用早高峰低电量提醒</span>
                        <input id="batCfgEnabled" type="checkbox" ${cfg.enabled ? 'checked' : ''} class="w-4 h-4 accent-emerald-600 cursor-pointer">
                    </div>
                    <div>
                        <label class="text-gray-500">低电量阈值（%）</label>
                        <input id="batCfgThreshold" type="number" min="5" max="95" value="${cfg.threshold}" class="w-full mt-1 px-2.5 py-1.5 border rounded-lg">
                    </div>
                    <div>
                        <label class="text-gray-500">离线提醒超时（分钟）</label>
                        <input id="batCfgStale" type="number" min="3" max="240" value="${cfg.stale_minutes || 15}" class="w-full mt-1 px-2.5 py-1.5 border rounded-lg">
                    </div>
                    <div>
                        <label class="text-gray-500">监控开始</label>
                        <input id="batCfgStart" type="time" value="${esc(cfg.watch_start)}" class="w-full mt-1 px-2.5 py-1.5 border rounded-lg">
                    </div>
                    <div>
                        <label class="text-gray-500">监控结束</label>
                        <input id="batCfgEnd" type="time" value="${esc(cfg.watch_end)}" class="w-full mt-1 px-2.5 py-1.5 border rounded-lg">
                    </div>
                    <div class="col-span-2 flex flex-wrap items-center justify-between gap-2 pt-1">
                        <label class="inline-flex items-center gap-1.5 cursor-pointer">
                            <input id="batCfgWorkdays" type="checkbox" ${cfg.workdays_only ? 'checked' : ''} class="accent-emerald-600">
                            <span class="text-gray-700">仅工作日（周一至周五）</span>
                        </label>
                        <label class="inline-flex items-center gap-1.5 cursor-pointer">
                            <input id="batCfgHomeOnly" type="checkbox" ${cfg.home_only !== false ? 'checked' : ''} class="accent-emerald-600">
                            <span class="text-gray-700">仅在家里提醒（公司静默）</span>
                        </label>
                        <label class="inline-flex items-center gap-1.5 cursor-pointer">
                            <input id="batCfgSound" type="checkbox" ${batState.soundEnabled ? 'checked' : ''} class="accent-emerald-600">
                            <span class="text-gray-700">网页声音与语音播报</span>
                        </label>
                    </div>
                </div>

                <div class="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-gray-100">
                    <button type="button" id="batCfgTest" class="px-3 py-1.5 text-xs border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 rounded-lg font-medium cursor-pointer">🔊 测试提醒</button>
                    <div class="flex items-center gap-2">
                        <button type="button" id="batCfgCancel" class="px-3.5 py-1.5 text-xs text-gray-600 hover:bg-gray-100 rounded-lg cursor-pointer">取消</button>
                        <button type="button" id="batCfgSave" class="px-4 py-1.5 text-xs bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-medium cursor-pointer">保存设置</button>
                    </div>
                </div>
            </div>
        </div>`;

        const close = () => { root.innerHTML = ''; };
        document.getElementById('batCfgClose').onclick = close;
        document.getElementById('batCfgCancel').onclick = close;
        document.getElementById('batCfgBg').onclick = (e) => { if (e.target.id === 'batCfgBg') close(); };
        document.getElementById('batCfgTest').onclick = async () => {
            if ('Notification' in window && Notification.permission === 'default') {
                await Notification.requestPermission().catch(() => {});
            }
            const mockLevel = (b && b.level >= 0) ? Math.min(b.level, 18) : 16;
            const prevSound = batState.soundEnabled;
            batState.soundEnabled = true;
            triggerLowBatteryAlert({
                level: mockLevel,
                device: b?.device || '三星 S24',
                config: { threshold: Number(document.getElementById('batCfgThreshold').value) || 30 },
            }, true);
            batState.soundEnabled = prevSound;
        };
        document.getElementById('batCfgSave').onclick = async () => {
            batState.soundEnabled = document.getElementById('batCfgSound').checked;
            localStorage.setItem(SOUND_KEY, batState.soundEnabled ? '1' : '0');
            const payload = {
                enabled: document.getElementById('batCfgEnabled').checked,
                threshold: Number(document.getElementById('batCfgThreshold').value) || 30,
                watch_start: document.getElementById('batCfgStart').value || '07:00',
                watch_end: document.getElementById('batCfgEnd').value || '09:00',
                workdays_only: document.getElementById('batCfgWorkdays').checked,
                home_only: document.getElementById('batCfgHomeOnly').checked,
                stale_minutes: Number(document.getElementById('batCfgStale').value) || 15,
            };
            try {
                const updated = await api('PUT', '/api/wechat/battery/config', payload);
                batState.data = updated;
                clearAckedToday();
                close();
                evaluateAlert(updated);
                refreshBatterySlot();
            } catch (e) {
                alert('保存失败：' + (e.message || e));
            }
        };
    };

    window.onWeChatBatteryUpdate = function (bat) {
        if (!bat) return;
        batState.data = bat;
        evaluateAlert(bat);
        refreshBatterySlot();
    };

    async function pollBatteryStatus() {
        if (typeof isRouteHidden === 'function' && isRouteHidden('wechat', '')) return;
        try {
            const bat = await api('GET', '/api/wechat/battery');
            batState.data = bat;
            evaluateAlert(bat);
            refreshBatterySlot();
        } catch (_) {}
    }

    window.startBatteryLive = function () {
        if (batState.pollTimer) return;
        pollBatteryStatus();
        batState.pollTimer = setInterval(pollBatteryStatus, 30000);
    };
})();
