// ========== 🚌 公交实时提醒面板（仪表盘天气上方 + 10分钟/5分钟声音与选项卡变红提醒） ==========
(function () {
    const esc = (s) => String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const ORIGINAL_TITLE = document.title || '人生系统';
    const FAVICON_RED = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="30" fill="#ef4444"/><text x="32" y="42" font-size="30" text-anchor="middle" fill="#fff" font-family="sans-serif">🚌</text></svg>');
    const FAVICON_AMBER = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="30" fill="#f59e0b"/><text x="32" y="42" font-size="30" text-anchor="middle" fill="#fff" font-family="sans-serif">🚌</text></svg>');
    const FAVICON_NORMAL = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="30" fill="#10b981"/><text x="32" y="42" font-size="30" text-anchor="middle" fill="#fff" font-family="sans-serif">🧭</text></svg>');

    const busState = {
        data: null,
        soundEnabled: localStorage.getItem('bus_sound_enabled') !== '0',
        ackedKey: '',       // e.g. "leave:08:23" or "prepare:08:23"
        firedAlerts: {},    // prevent duplicate sound for same arrival+level
        flashTick: false,
        flashTimer: null,
        pollTimer: null,
    };

    function setFavicon(href) {
        let link = document.querySelector('link[rel="icon"]');
        if (!link) {
            link = document.createElement('link');
            link.rel = 'icon';
            document.head.appendChild(link);
        }
        link.href = href;
    }

    function playChime(urgent = false) {
        if (!busState.soundEnabled) return;
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return;
            const ctx = new Ctx();
            const notes = urgent ? [880, 1174.66, 880, 1174.66] : [659.25, 880];
            notes.forEach((freq, idx) => {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = urgent ? 'triangle' : 'sine';
                osc.frequency.value = freq;
                const t0 = ctx.currentTime + idx * 0.18;
                gain.gain.setValueAtTime(0.001, t0);
                gain.gain.exponentialRampToValueAtTime(0.25, t0 + 0.02);
                gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.16);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start(t0);
                osc.stop(t0 + 0.17);
            });
        } catch (_) {}
    }

    function speakText(text) {
        if (!busState.soundEnabled || !('speechSynthesis' in window)) return;
        try {
            window.speechSynthesis.cancel();
            const u = new SpeechSynthesisUtterance(text);
            u.lang = 'zh-CN';
            u.rate = 1.05;
            window.speechSynthesis.speak(u);
        } catch (_) {}
    }

    function notifyDesktop(title, body) {
        if (!('Notification' in window)) return;
        if (Notification.permission === 'granted') {
            try { new Notification(title, { body }); } catch (_) {}
        }
    }

    function updateTabAlert(st) {
        const level = st?.alert_level || 'none';
        const arr = st?.next1_arrival || '';
        const alertKey = `${level}:${arr}`;

        if (level === 'none' || busState.ackedKey === alertKey) {
            if (busState.flashTimer) {
                clearInterval(busState.flashTimer);
                busState.flashTimer = null;
            }
            document.title = ORIGINAL_TITLE;
            setFavicon(FAVICON_NORMAL);
            return;
        }

        const n1 = st.next1_min;
        const line = st.config?.line || '706路';
        const msg = level === 'leave'
            ? `🔴【${n1}分钟·立即下楼】${line}`
            : `🟠【${n1}分钟·准备出发】${line}`;

        setFavicon(level === 'leave' ? FAVICON_RED : FAVICON_AMBER);
        if (!busState.flashTimer) {
            busState.flashTimer = setInterval(() => {
                busState.flashTick = !busState.flashTick;
                document.title = busState.flashTick ? msg : `⚠️ ${line} 即将到站`;
            }, 900);
        }
        document.title = msg;

        if (!busState.firedAlerts[alertKey]) {
            busState.firedAlerts[alertKey] = true;
            playChime(level === 'leave');
            const speech = level === 'leave'
                ? `${line}还有${n1}分钟到站，请立即下楼到站台`
                : `${line}还有${n1}分钟到站，请做好准备`;
            speakText(speech);
            notifyDesktop(msg, `${st.config?.station || ''} · 预计 ${arr} 到站`);
        }
    }

    function fmtReportTime(ms) {
        if (!ms) return '未上报';
        const d = new Date(ms);
        const pad = n => String(n).padStart(2, '0');
        return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }

    window.renderBusDashboardCard = function (st) {
        if (!st || !st.in_watch_window) return '';
        const cfg = st.config || {};
        const level = st.alert_level || 'none';
        const alertKey = `${level}:${st.next1_arrival || ''}`;
        const isAlerting = level !== 'none' && busState.ackedKey !== alertKey;

        const cardCls = isAlerting && level === 'leave'
            ? 'bg-rose-50/95 border-rose-500 ring-2 ring-rose-300 shadow-md backdrop-blur-md'
            : isAlerting && level === 'prepare'
                ? 'bg-amber-50/95 border-amber-400 ring-2 ring-amber-200 shadow-md backdrop-blur-md'
                : 'bg-gradient-to-br from-teal-50/80 via-white/90 to-emerald-50/60 border-teal-200/70 shadow-sm backdrop-blur-md';

        const srcBadge = st.source === 'live'
            ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">🟢 实时公交 · ${fmtReportTime(st.reported_at)}</span>`
            : st.source === 'phone'
                ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">🟢 手机实时 · ${fmtReportTime(st.reported_at)}</span>`
                : st.source === 'manual'
                    ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-medium bg-sky-50 text-sky-700 border border-sky-200">🔵 手动校准 · ${fmtReportTime(st.reported_at)}</span>`
                    : `<span class="px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-50 text-amber-700 border border-amber-200">🟡 时刻表推算（约${cfg.interval_min || 15}分/班）</span>`;

        const n1Text = st.next1_min != null ? (st.next1_min <= 0 ? '即将进站' : `${st.next1_min} 分钟`) : '暂无';
        const n2Text = st.next2_min != null ? (st.next2_min <= 0 ? '即将进站' : `${st.next2_min} 分钟`) : '暂无';
        const dirText = st.resolved_end || cfg.direction || '九亭汽车站';

        // 优先使用完整的实时在途班次列表（最多展示 6 班），无 live_buses 时回退为 2 班卡片
        const displayBuses = (Array.isArray(st.live_buses) && st.live_buses.length > 0)
            ? st.live_buses.slice(0, 6).map((b, idx) => ({
                label: idx === 0 ? '最近一班' : `第 ${idx + 1} 班`,
                minText: (b.is_arriving || b.minutes <= 0) ? '即将进站' : `${b.minutes} 分钟`,
                arrival: b.arrival || '',
                meta: [b.stops != null ? `${b.stops} 站` : '', b.dist_text || ''].filter(Boolean).join(' · '),
                isFirst: idx === 0,
            }))
            : [
                {
                    label: '最近一班车',
                    minText: n1Text,
                    arrival: st.next1_arrival || '',
                    meta: [st.next1_stops != null ? `${st.next1_stops} 站` : '', st.next1_dist || ''].filter(Boolean).join(' · '),
                    isFirst: true,
                },
                {
                    label: '下一班车',
                    minText: n2Text,
                    arrival: st.next2_arrival || '',
                    meta: [st.next2_stops != null ? `${st.next2_stops} 站` : '', st.next2_dist || ''].filter(Boolean).join(' · '),
                    isFirst: false,
                },
            ];

        const gridColsCls = displayBuses.length >= 4
            ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
            : displayBuses.length === 3
                ? 'grid-cols-1 sm:grid-cols-3'
                : 'grid-cols-1 sm:grid-cols-2';

        const cardsHtml = displayBuses.map((b) => {
            const boxCls = b.isFirst
                ? (isAlerting && level === 'leave'
                    ? 'bg-white border border-rose-200'
                    : 'bg-emerald-50/60 border border-emerald-100')
                : 'bg-gray-50 border border-gray-100';
            const metaCls = b.isFirst ? 'text-emerald-700 font-medium' : 'text-gray-600';
            const numCls = b.isFirst
                ? (isAlerting && level === 'leave' ? 'text-2xl font-extrabold text-rose-600' : 'text-2xl font-extrabold text-emerald-700')
                : 'text-xl font-bold text-gray-700';
            return `
                <div class="rounded-xl p-3.5 ${boxCls}">
                    <div class="text-xs text-gray-500 flex items-center justify-between gap-2">
                        <span>${esc(b.label)}</span>
                        <span class="${metaCls}">${esc(b.meta)}</span>
                    </div>
                    <div class="mt-1 flex items-baseline gap-2">
                        <span class="${numCls}">${esc(b.minText)}</span>
                        ${b.arrival ? `<span class="text-xs ${b.isFirst ? 'text-gray-500' : 'text-gray-400'}">预计 ${esc(b.arrival)}</span>` : ''}
                    </div>
                </div>`;
        }).join('');

        return `
        <div class="rounded-3xl border p-5 transition-all ${cardCls}">
            <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div class="flex flex-wrap items-center gap-2">
                    <span class="text-base font-bold text-gray-800">🚌 ${esc(cfg.line || '上海 706路')}</span>
                    <span class="text-xs text-gray-500">往 ${esc(dirText)} · <span class="font-medium text-gray-700">${esc(cfg.station || '九杜路涞坊路（北）')}</span></span>
                    ${srcBadge}
                </div>
                <div class="flex items-center gap-1.5">
                    <button type="button" id="busRefreshBtn" class="px-2.5 py-1 rounded-lg text-xs border border-gray-200 bg-white text-gray-600 hover:bg-gray-50 cursor-pointer" title="立即刷新最新公交状态">🔄 刷新</button>
                    <button type="button" id="busSoundBtn" class="px-2.5 py-1 rounded-lg text-xs border ${busState.soundEnabled ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-gray-50 border-gray-200 text-gray-500'} cursor-pointer" title="点击启用或关闭声音与语音播报">
                        ${busState.soundEnabled ? '🔔 声音已开' : '🔕 已静音'}
                    </button>
                    <button type="button" id="busTestBtn" class="px-2.5 py-1 rounded-lg text-xs border border-gray-200 bg-white text-gray-600 hover:bg-gray-50 cursor-pointer">测试提醒</button>
                    <button type="button" id="busCfgBtn" class="px-2.5 py-1 rounded-lg text-xs border border-gray-200 bg-white text-gray-600 hover:bg-gray-50 cursor-pointer">⚙️ 设置</button>
                </div>
            </div>

            ${isAlerting ? `
            <div class="mb-3 px-4 py-2.5 rounded-xl flex flex-wrap items-center justify-between gap-2 ${level === 'leave' ? 'bg-rose-600 text-white' : 'bg-amber-500 text-white'}">
                <div class="font-bold text-sm flex items-center gap-2">
                    <span>${level === 'leave' ? '🚨 立即下楼到站台！' : '⏰ 做好出发准备！'}</span>
                    <span>最近一班 ${n1Text} 后到站（预计 ${esc(st.next1_arrival)}）</span>
                </div>
                <button type="button" id="busAckBtn" class="px-3 py-1 rounded-lg bg-white/95 text-gray-800 text-xs font-bold hover:bg-white cursor-pointer">知道了（消音消红）</button>
            </div>` : ''}

            <div class="grid ${gridColsCls} gap-3">
                ${cardsHtml}
            </div>

            <div class="mt-3 pt-2.5 border-t border-gray-100/80 flex flex-wrap items-center justify-between gap-2 text-xs text-gray-400">
                <div class="flex flex-wrap items-center gap-1.5">
                    <span>快速校准：</span>
                    ${[5, 8, 10, 12, 15].map(m => `<button type="button" data-bus-cal="${m}" class="px-2 py-0.5 rounded bg-gray-100 hover:bg-emerald-50 text-gray-600 hover:text-emerald-700 cursor-pointer">${m}分</button>`).join('')}
                    <button type="button" id="busCalCustomBtn" class="px-2 py-0.5 rounded bg-gray-100 hover:bg-emerald-50 text-gray-600 hover:text-emerald-700 cursor-pointer">自定义</button>
                </div>
                <div>监控：${cfg.workdays_only ? '工作日 ' : '每天 '}${esc(cfg.watch_start || '07:00')}~${esc(cfg.watch_end || '09:00')}（${cfg.warn_prepare_min || 10}分/ ${cfg.warn_leave_min || 5}分提醒）</div>
            </div>
        </div>`;
    };

    function openBusConfigModal(cfg) {
        const root = document.getElementById('modalRoot');
        if (!root) return;
        root.innerHTML = `
        <div class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4" id="busCfgBg">
            <div class="bg-white rounded-2xl shadow-xl max-w-md w-full p-5 border border-gray-100 space-y-3">
                <div class="flex items-center justify-between">
                    <h3 class="text-base font-bold text-gray-800">⚙️ 公交监控设置</h3>
                    <button type="button" id="busCfgClose" class="text-gray-400 hover:text-gray-600 text-xl leading-none cursor-pointer">&times;</button>
                </div>
                <div class="grid grid-cols-2 gap-3 text-xs">
                    <div><label class="text-gray-500">线路</label><input id="bcLine" value="${esc(cfg.line)}" class="w-full mt-1 px-2.5 py-1.5 border rounded-lg"></div>
                    <div><label class="text-gray-500">方向</label><input id="bcDir" value="${esc(cfg.direction)}" class="w-full mt-1 px-2.5 py-1.5 border rounded-lg"></div>
                    <div class="col-span-2"><label class="text-gray-500">上车站点</label><input id="bcStation" value="${esc(cfg.station)}" class="w-full mt-1 px-2.5 py-1.5 border rounded-lg"></div>
                    <div><label class="text-gray-500">监控开始</label><input id="bcStart" type="time" value="${esc(cfg.watch_start)}" class="w-full mt-1 px-2.5 py-1.5 border rounded-lg"></div>
                    <div><label class="text-gray-500">监控结束</label><input id="bcEnd" type="time" value="${esc(cfg.watch_end)}" class="w-full mt-1 px-2.5 py-1.5 border rounded-lg"></div>
                    <div><label class="text-gray-500">准备提醒（分钟）</label><input id="bcPrep" type="number" value="${cfg.warn_prepare_min}" class="w-full mt-1 px-2.5 py-1.5 border rounded-lg"></div>
                    <div><label class="text-gray-500">立即下楼（分钟）</label><input id="bcLeave" type="number" value="${cfg.warn_leave_min}" class="w-full mt-1 px-2.5 py-1.5 border rounded-lg"></div>
                    <div><label class="text-gray-500">兜底发车间隔（分）</label><input id="bcInterval" type="number" value="${cfg.interval_min}" class="w-full mt-1 px-2.5 py-1.5 border rounded-lg"></div>
                    <div class="flex items-end pb-1.5"><label class="inline-flex items-center gap-1.5 cursor-pointer"><input id="bcWorkdays" type="checkbox" ${cfg.workdays_only ? 'checked' : ''} class="accent-emerald-600"><span>仅工作日提醒</span></label></div>
                </div>
                <div class="flex justify-end gap-2 pt-3 border-t border-gray-100">
                    <button type="button" id="bcCancel" class="px-4 py-1.5 text-xs text-gray-600 hover:bg-gray-100 rounded-lg cursor-pointer">取消</button>
                    <button type="button" id="bcSave" class="px-4 py-1.5 text-xs bg-emerald-600 text-white rounded-lg font-medium cursor-pointer">保存</button>
                </div>
            </div>
        </div>`;
        const close = () => { root.innerHTML = ''; };
        document.getElementById('busCfgClose').onclick = close;
        document.getElementById('bcCancel').onclick = close;
        document.getElementById('busCfgBg').onclick = (e) => { if (e.target.id === 'busCfgBg') close(); };
        document.getElementById('bcSave').onclick = async () => {
            const payload = {
                line: document.getElementById('bcLine').value.trim(),
                direction: document.getElementById('bcDir').value.trim(),
                station: document.getElementById('bcStation').value.trim(),
                watch_start: document.getElementById('bcStart').value,
                watch_end: document.getElementById('bcEnd').value,
                warn_prepare_min: Number(document.getElementById('bcPrep').value) || 10,
                warn_leave_min: Number(document.getElementById('bcLeave').value) || 5,
                interval_min: Number(document.getElementById('bcInterval').value) || 15,
                workdays_only: document.getElementById('bcWorkdays').checked,
                first_bus: cfg.first_bus || '06:00',
                last_bus: cfg.last_bus || '22:30',
            };
            const st = await api('PUT', '/api/bus/config', payload);
            busState.data = st;
            close();
            refreshBusSlot();
        };
    }

    function bindEvents(slot) {
        if (!slot) return;
        slot.querySelector('#busRefreshBtn')?.addEventListener('click', async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            btn.textContent = '⏳ 刷新中';
            await pollBusStatus(true);
            if (document.body.contains(btn)) {
                btn.disabled = false;
                btn.textContent = '🔄 刷新';
            }
        });
        slot.querySelector('#busSoundBtn')?.addEventListener('click', () => {
            busState.soundEnabled = !busState.soundEnabled;
            localStorage.setItem('bus_sound_enabled', busState.soundEnabled ? '1' : '0');
            if (busState.soundEnabled) {
                playChime(false);
                if ('Notification' in window && Notification.permission === 'default') {
                    Notification.requestPermission().catch(() => {});
                }
            }
            refreshBusSlot();
        });
        slot.querySelector('#busTestBtn')?.addEventListener('click', () => {
            playChime(true);
            speakText(`${busState.data?.config?.line || '706路'}还有5分钟到站，请立即下楼到站台`);
            setFavicon(FAVICON_RED);
            document.title = '🔴【测试提醒】706路 - 人生系统';
            setTimeout(() => updateTabAlert(busState.data), 3000);
        });
        slot.querySelector('#busCfgBtn')?.addEventListener('click', () => {
            if (busState.data?.config) openBusConfigModal(busState.data.config);
        });
        slot.querySelector('#busAckBtn')?.addEventListener('click', () => {
            const st = busState.data;
            if (st) busState.ackedKey = `${st.alert_level}:${st.next1_arrival || ''}`;
            updateTabAlert(st);
            refreshBusSlot();
        });
        slot.querySelectorAll('[data-bus-cal]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const m = Number(btn.dataset.busCal);
                const interval = busState.data?.config?.interval_min || 15;
                const st = await api('POST', '/api/bus/report', {
                    next1_min: m,
                    next2_min: m + interval,
                    source: 'manual',
                });
                busState.ackedKey = '';
                busState.data = st;
                updateTabAlert(st);
                refreshBusSlot();
            });
        });
        slot.querySelector('#busCalCustomBtn')?.addEventListener('click', async () => {
            const raw = prompt('请输入最近一班车还有几分钟到站（如 7）：');
            if (raw == null) return;
            const m = parseInt(raw, 10);
            if (isNaN(m) || m < 0) return;
            const interval = busState.data?.config?.interval_min || 15;
            const st = await api('POST', '/api/bus/report', {
                next1_min: m,
                next2_min: m + interval,
                source: 'manual',
            });
            busState.ackedKey = '';
            busState.data = st;
            updateTabAlert(st);
            refreshBusSlot();
        });
    }

    function refreshBusSlot() {
        const slot = document.getElementById('dashboard-bus-slot');
        if (!slot || !busState.data) return;
        slot.innerHTML = window.renderBusDashboardCard(busState.data);
        bindEvents(slot);
    }

    window.bindDashboardBusEvents = function (slot) {
        bindEvents(slot);
        if (busState.data) updateTabAlert(busState.data);
    };

    function isClientInWatchWindow() {
        const cfg = busState.data?.config;
        const workdaysOnly = cfg ? !!cfg.workdays_only : true;
        const start = (cfg && cfg.watch_start) || '07:00';
        const end = (cfg && cfg.watch_end) || '09:00';
        const now = new Date();
        if (workdaysOnly) {
            const d = now.getDay();
            if (d === 0 || d === 6) return false;
        }
        const pad = n => String(n).padStart(2, '0');
        const hhmm = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
        return hhmm >= start && hhmm <= end;
    }

    async function pollBusStatus(force = false) {
        if (!force && !isClientInWatchWindow()) {
            updateTabAlert(null);
            const slot = document.getElementById('dashboard-bus-slot');
            if (slot && slot.innerHTML !== '') slot.innerHTML = '';
            return;
        }
        try {
            const url = force ? '/api/bus/status?refresh=1' : '/api/bus/status';
            const st = await api('GET', url);
            busState.data = st;
            updateTabAlert(st.in_watch_window ? st : null);
            refreshBusSlot();
        } catch (_) {}
    }

    window.startBusLive = function () {
        if (busState.pollTimer) return;
        pollBusStatus(true);
        busState.pollTimer = setInterval(() => pollBusStatus(false), 15000);
    };
})();
