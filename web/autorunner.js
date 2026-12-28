// ========== ⏱️ 定时助手（双机操作日志同步 + 跨设备远程指令） ==========
(function () {
    const esc = (s) => String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const state = {
        devices: [],
        logs: [],
        commands: [],
        deviceFilter: '',
        q: '',
        loading: false,
    };

    function fmtTime(ms) {
        if (!ms) return '';
        const d = new Date(ms);
        const p = n => String(n).padStart(2, '0');
        return `${d.getMonth() + 1}-${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    }

    async function loadAll() {
        state.loading = true;
        render();
        try {
            const params = new URLSearchParams();
            if (state.deviceFilter) params.set('device_id', state.deviceFilter);
            if (state.q.trim()) params.set('q', state.q.trim());
            const [logRes, cmdRes] = await Promise.all([
                api('GET', '/api/autorunner/logs?' + params.toString()),
                api('GET', '/api/autorunner/commands'),
            ]);
            state.devices = logRes.devices || [];
            state.logs = logRes.logs || [];
            state.commands = cmdRes.commands || [];
        } finally {
            state.loading = false;
            render();
        }
    }

    function openRemoteCmdModal() {
        const root = document.getElementById('modalRoot');
        root.innerHTML = `
        <div class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4" id="arCmdBg">
            <div class="bg-white rounded-2xl shadow-xl max-w-md w-full p-6 border border-gray-100 space-y-4">
                <div class="flex items-center justify-between">
                    <h3 class="text-base font-bold text-gray-800">🚀 远程让手机执行任务</h3>
                    <button type="button" id="arCmdClose" class="text-gray-400 hover:text-gray-600 text-xl leading-none cursor-pointer">&times;</button>
                </div>
                <div class="space-y-3 text-xs">
                    <div>
                        <label class="text-gray-600 font-medium">目标手机 *</label>
                        <select id="arToDev" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm">
                            ${state.devices.length ? state.devices.map(d => `<option value="${esc(d.device_id)}">${esc(d.device_name || d.device_id)}</option>`).join('') : '<option value="">暂无已注册设备</option>'}
                        </select>
                    </div>
                    <div>
                        <label class="text-gray-600 font-medium">快捷应用</label>
                        <div class="flex flex-wrap gap-1.5 mt-1">
                            <button type="button" data-ar-preset="com.alibaba.android.rimet|钉钉" class="px-2.5 py-1 rounded bg-sky-50 text-sky-700 hover:bg-sky-100 cursor-pointer">钉钉</button>
                            <button type="button" data-ar-preset="com.tencent.mm|微信" class="px-2.5 py-1 rounded bg-emerald-50 text-emerald-700 hover:bg-emerald-100 cursor-pointer">微信</button>
                            <button type="button" data-ar-preset="com.baidu.BaiduMap|百度地图" class="px-2.5 py-1 rounded bg-indigo-50 text-indigo-700 hover:bg-indigo-100 cursor-pointer">百度地图</button>
                        </div>
                    </div>
                    <div class="grid grid-cols-2 gap-2">
                        <div>
                            <label class="text-gray-600 font-medium">目标包名 *</label>
                            <input id="arPkg" value="com.alibaba.android.rimet" class="w-full mt-1 px-2.5 py-1.5 border rounded-lg text-xs">
                        </div>
                        <div>
                            <label class="text-gray-600 font-medium">应用名称</label>
                            <input id="arAppName" value="钉钉" class="w-full mt-1 px-2.5 py-1.5 border rounded-lg text-xs">
                        </div>
                    </div>
                    <div>
                        <label class="text-gray-600 font-medium">目标页面 URI（可选）</label>
                        <input id="arUri" placeholder="如：dingtalk://dingtalkclient/page/link?url=..." class="w-full mt-1 px-2.5 py-1.5 border rounded-lg text-xs">
                    </div>
                    <div>
                        <label class="text-gray-600 font-medium">自动点击文字（可选，需无障碍）</label>
                        <input id="arClick" placeholder="例如：考勤打卡" class="w-full mt-1 px-2.5 py-1.5 border rounded-lg text-xs">
                    </div>
                    <div>
                        <label class="text-gray-600 font-medium">成功停止关键词（可选）</label>
                        <input id="arSuccess" placeholder="例如：打卡成功" class="w-full mt-1 px-2.5 py-1.5 border rounded-lg text-xs">
                    </div>
                </div>
                <div class="flex justify-end gap-2 pt-3 border-t border-gray-100">
                    <button type="button" id="arCmdCancel" class="px-4 py-2 text-xs text-gray-600 hover:bg-gray-100 rounded-lg cursor-pointer">取消</button>
                    <button type="button" id="arCmdSend" class="px-4 py-2 text-xs bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-medium cursor-pointer">发送指令</button>
                </div>
            </div>
        </div>`;
        const close = () => { root.innerHTML = ''; };
        document.getElementById('arCmdClose').onclick = close;
        document.getElementById('arCmdCancel').onclick = close;
        document.getElementById('arCmdBg').onclick = (e) => { if (e.target.id === 'arCmdBg') close(); };
        document.querySelectorAll('[data-ar-preset]').forEach(btn => {
            btn.onclick = () => {
                const [pkg, name] = btn.dataset.arPreset.split('|');
                document.getElementById('arPkg').value = pkg;
                document.getElementById('arAppName').value = name;
            };
        });
        document.getElementById('arCmdSend').onclick = async () => {
            const toDev = document.getElementById('arToDev').value;
            if (!toDev) return alert('暂无目标设备');
            await api('POST', '/api/autorunner/commands', {
                from_device_name: '网页端',
                to_device_id: toDev,
                target_package: document.getElementById('arPkg').value.trim(),
                target_app_name: document.getElementById('arAppName').value.trim(),
                target_uri: document.getElementById('arUri').value.trim(),
                click_keyword: document.getElementById('arClick').value.trim(),
                success_keyword: document.getElementById('arSuccess').value.trim(),
            });
            close();
            await loadAll();
        };
    }

    function render() {
        const view = document.getElementById('view');
        if (!view) return;

        const levelBadge = (lv) => {
            if (lv === 'SUCCESS') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
            if (lv === 'WARN') return 'bg-amber-50 text-amber-700 border-amber-200';
            if (lv === 'ERROR') return 'bg-rose-50 text-rose-700 border-rose-200';
            return 'bg-sky-50 text-sky-700 border-sky-200';
        };

        view.innerHTML = `
        <div class="space-y-4">
            <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-5 flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h1 class="text-xl font-bold text-gray-800 flex items-center gap-2"><span>⏱️</span><span>定时助手</span></h1>
                    <p class="text-xs text-gray-400 mt-1">多手机操作日志云端同步 · 跨设备远程触发执行（独立数据库 storage/autorunner.db）</p>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                    <button type="button" id="arSendCmdBtn" class="px-3.5 py-2 rounded-xl text-xs font-medium bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer">🚀 远程下发指令</button>
                    <button type="button" id="arRefreshBtn" class="px-3.5 py-2 rounded-xl text-xs font-medium border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 cursor-pointer">🔄 刷新</button>
                </div>
            </div>

            <!-- 在线设备与筛选 -->
            <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-4 space-y-3">
                <div class="flex flex-wrap items-center gap-2">
                    <span class="text-xs font-semibold text-gray-400">已连接设备：</span>
                    <button type="button" data-ar-dev="" class="chip ${!state.deviceFilter ? 'chip-active' : 'chip-normal'}">全部设备 (${state.devices.length})</button>
                    ${state.devices.map(d => `
                        <button type="button" data-ar-dev="${esc(d.device_id)}" class="chip ${state.deviceFilter === d.device_id ? 'chip-active' : 'chip-normal'}">
                            📱 ${esc(d.device_name || d.device_id)} <span class="ml-1 text-[10px] opacity-60">${fmtTime(d.last_seen_at)}</span>
                        </button>
                    `).join('')}
                </div>
                <div class="relative">
                    <input id="arSearchInp" type="text" value="${esc(state.q)}" placeholder="搜索任务名或日志内容..." class="w-full pl-8 pr-3 py-1.5 bg-gray-50 border border-gray-200 rounded-lg text-sm focus:bg-white focus:outline-none focus:border-emerald-500">
                    <span class="absolute left-2.5 top-1.5 text-gray-400 text-sm">🔍</span>
                </div>
            </div>

            <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <!-- 操作日志 -->
                <div class="lg:col-span-8 bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
                    <h2 class="font-bold text-gray-800 text-sm mb-3">📜 同步操作日志（${state.logs.length}）</h2>
                    ${state.logs.length === 0 ? `<div class="text-center text-gray-400 py-12 text-sm">暂无同步日志，请在手机端「定时助手」开启云端同步</div>` : `
                    <div class="space-y-2.5 max-h-[65vh] overflow-y-auto pr-1">
                        ${state.logs.map(l => `
                        <div class="p-3 rounded-xl border border-gray-100 hover:bg-gray-50/70 transition">
                            <div class="flex flex-wrap items-center justify-between gap-2 mb-1">
                                <div class="flex items-center gap-2">
                                    <span class="px-2 py-0.5 rounded-full text-[10px] font-bold border ${levelBadge(l.level)}">${esc(l.level)}</span>
                                    <span class="text-xs font-semibold text-gray-800">${esc(l.task_name || '任务')}</span>
                                    <span class="text-[11px] px-2 py-0.5 rounded bg-gray-100 text-gray-600">📱 ${esc(l.device_name || l.device_id)}</span>
                                </div>
                                <span class="text-[11px] text-gray-400">${fmtTime(l.created_at)}</span>
                            </div>
                            <div class="text-sm text-gray-700">${esc(l.message)}</div>
                        </div>`).join('')}
                    </div>`}
                </div>

                <!-- 远程指令记录 -->
                <div class="lg:col-span-4 bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
                    <h2 class="font-bold text-gray-800 text-sm mb-3">📡 远程指令记录（${state.commands.length}）</h2>
                    ${state.commands.length === 0 ? `<div class="text-center text-gray-400 py-12 text-sm">暂无远程指令</div>` : `
                    <div class="space-y-2.5 max-h-[65vh] overflow-y-auto pr-1">
                        ${state.commands.map(c => {
                            const toDev = state.devices.find(d => d.device_id === c.to_device_id);
                            return `
                            <div class="p-3 rounded-xl border border-gray-100 text-xs space-y-1">
                                <div class="flex items-center justify-between">
                                    <span class="font-semibold text-gray-800">${esc(c.from_device_name || '未知')} → ${esc(toDev?.device_name || c.to_device_id)}</span>
                                    <span class="px-2 py-0.5 rounded-full text-[10px] ${c.status === 'done' ? 'bg-emerald-50 text-emerald-700' : c.status === 'failed' ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-700'}">${esc(c.status)}</span>
                                </div>
                                <div class="text-gray-600">应用：${esc(c.target_app_name || c.target_package)}</div>
                                ${c.click_keyword ? `<div class="text-gray-500">点击：${esc(c.click_keyword)}</div>` : ''}
                                ${c.result_msg ? `<div class="text-gray-500">回执：${esc(c.result_msg)}</div>` : ''}
                                <div class="text-[10px] text-gray-400">${fmtTime(c.created_at)}</div>
                            </div>`;
                        }).join('')}
                    </div>`}
                </div>
            </div>
        </div>`;

        document.getElementById('arRefreshBtn')?.addEventListener('click', loadAll);
        document.getElementById('arSendCmdBtn')?.addEventListener('click', openRemoteCmdModal);
        document.querySelectorAll('[data-ar-dev]').forEach(btn => {
            btn.addEventListener('click', () => {
                state.deviceFilter = btn.dataset.arDev || '';
                loadAll();
            });
        });
        let t = null;
        document.getElementById('arSearchInp')?.addEventListener('input', (e) => {
            state.q = e.target.value;
            clearTimeout(t);
            t = setTimeout(loadAll, 250);
        });
    }

    window.renderAutoRunnerPage = async function () {
        await loadAll();
    };
})();
