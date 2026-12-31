// VPS 增量同步页面
const vpsEsc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const vpsMaskHost = (h) => {
    const s = String(h || '').trim();
    const parts = s.split('.');
    if (parts.length === 4) return `${parts[0]}.*.*.${parts[3]}`;
    if (s.length <= 4) return '****';
    return s.slice(0, 2) + '****' + s.slice(-2);
};

async function renderVpsSyncPage() {
    const view = document.getElementById('view');
    view.innerHTML = `<div class="text-gray-400 py-12 text-center">加载 VPS 同步状态中...</div>`;

    let info = {};
    try {
        const res = await fetch('/api/vpssync/info', { cache: 'no-store' });
        info = await res.json();
    } catch (e) {
        view.innerHTML = `<div class="bg-red-50 text-red-600 p-6 rounded-xl">读取同步配置失败: ${vpsEsc(e.message)}</div>`;
        return;
    }

    if (!info.configured) {
        view.innerHTML = `
        <div class="max-w-3xl mx-auto space-y-5">
            <h1 class="text-2xl font-bold text-gray-800 flex items-center gap-2"><span>☁️</span><span>VPS 同步</span></h1>
            <div class="bg-amber-50 border border-amber-200 rounded-xl p-6 text-amber-900 space-y-3">
                <div class="font-semibold text-base">这台电脑还没有配置 VPS 连接（未找到 sync.json）</div>
                <p class="text-sm text-amber-800">每台新电脑只需在终端里做一次首次配置（输入 IP 和一次 SSH 密码），之后就能在网页上直接点 Push / Pull：</p>
                <pre class="bg-gray-900 text-gray-100 rounded-lg p-3 text-xs overflow-x-auto">cd ${vpsEsc(info.base_dir || '')}
.\\vpssync.exe setup</pre>
                <p class="text-xs text-amber-700">配置完成后刷新本页面即可。</p>
            </div>
        </div>`;
        return;
    }

    const excludes = Array.isArray(info.exclude) ? info.exclude : [];
    const aaaExcluded = excludes.includes('aaa/') || excludes.includes('aaa');

    const maskedHost = vpsMaskHost(info.host);
    const maskLog = (txt) => info.host ? String(txt || '').split(info.host).join(maskedHost) : String(txt || '');

    view.innerHTML = `
    <div class="max-w-4xl mx-auto space-y-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
                <h1 class="text-2xl font-bold text-gray-800 flex items-center gap-2"><span>☁️</span><span>VPS 同步</span></h1>
                <p class="text-xs text-gray-400 mt-1">离开电脑前点「上传」，到另一台电脑先点「拉取」</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                <button id="vpsCheckBtn" class="px-3.5 py-2 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-sm text-gray-700 font-medium transition cursor-pointer">🔄 检查状态</button>
                <button id="vpsPushBtn" class="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-medium transition cursor-pointer shadow-sm">📤 上传到 VPS (Push)</button>
                <button id="vpsPullBtn" class="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-sm font-medium transition cursor-pointer shadow-sm">📥 从 VPS 拉取 (Pull)</button>
            </div>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div class="bg-white rounded-xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">VPS 服务器</div>
                <div class="text-sm font-semibold text-gray-800 mt-1 font-mono">${vpsEsc(info.user || 'root')}@${vpsEsc(maskedHost)}:${info.port || 22}</div>
                <div class="text-xs text-gray-400 mt-1">目录: <span class="font-mono">${vpsEsc(info.remote_dir || 'homeserver-sync')}</span></div>
            </div>
            <div class="bg-white rounded-xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">本机同步版本</div>
                <div class="text-lg font-bold text-gray-800 mt-1" id="vpsLocalGen">第 ${info.last_generation || 0} 版</div>
                <div class="text-xs text-gray-400 mt-1" id="vpsLocalMeta">${info.last_action ? `${vpsEsc(info.last_action)} · ${vpsEsc(info.last_at || '')}` : '本机尚未同步过'}</div>
            </div>
            <div class="bg-white rounded-xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">排除规则</div>
                <div class="text-sm font-medium text-gray-700 mt-1">${aaaExcluded ? '🔐 已跳过「啊啊啊」模块' : '🔐 包含「啊啊啊」模块'}</div>
                <div class="text-xs text-gray-400 mt-1">已自动跳过视频、模型、缩略图及临时目录</div>
            </div>
        </div>

        <div id="vpsBanner" class="hidden rounded-xl p-4 text-sm font-medium border"></div>

        <!-- 定时自动拉取设置 -->
        <div class="bg-white rounded-xl border border-gray-100 p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div class="flex items-center gap-2.5 flex-wrap text-xs">
                <span class="font-semibold text-gray-800 text-sm">⏰ 定时自动拉取</span>
                <label class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-gray-50 border border-gray-200 cursor-pointer text-gray-700">
                    <input id="vpsAutoEnabled" type="checkbox" ${(info.auto_pull && info.auto_pull.enabled !== false) ? 'checked' : ''} class="accent-sky-600" />
                    <span>启用</span>
                </label>
                <input id="vpsAutoTime" type="time" value="${vpsEsc((info.auto_pull && info.auto_pull.time) || '08:00')}" class="px-2.5 py-1 rounded-lg border border-gray-200 bg-white text-gray-700 font-mono" />
                <label class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-gray-50 border border-gray-200 cursor-pointer text-gray-700">
                    <input id="vpsAutoWorkdays" type="checkbox" ${(info.auto_pull && info.auto_pull.workdays_only === false) ? '' : 'checked'} class="accent-sky-600" />
                    <span>仅工作日（周一至周五）</span>
                </label>
                ${info.auto_pull && info.auto_pull.last_run_at ? `<span class="text-gray-400">上次自动拉取：${vpsEsc(info.auto_pull.last_run_at)}</span>` : ''}
            </div>
            <div class="flex items-center gap-2">
                <span id="vpsAutoMsg" class="text-xs text-emerald-600 hidden"></span>
                <button id="vpsAutoSaveBtn" type="button" class="px-3 py-1.5 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-200 text-xs font-medium cursor-pointer transition">保存定时</button>
            </div>
        </div>

        <div class="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
            <div class="px-4 py-2.5 bg-gray-50 border-b border-gray-100 flex items-center justify-between">
                <span class="text-xs font-medium text-gray-600" id="vpsLogTitle">运行日志</span>
                <span class="text-[11px] text-gray-400" id="vpsLogTime">${info.last_pull_log_at ? '上次拉取: ' + vpsEsc(info.last_pull_log_at) : ''}</span>
            </div>
            <pre id="vpsLogOut" class="p-4 text-xs font-mono bg-gray-950 text-gray-100 overflow-x-auto whitespace-pre-wrap leading-relaxed min-h-[220px] max-h-[520px] overflow-y-auto">${info.last_pull_log ? vpsEsc(maskLog(info.last_pull_log)) : '点击右上角「检查状态」查看本机与 VPS 的差异。'}</pre>
        </div>
    </div>`;

    const checkBtn = document.getElementById('vpsCheckBtn');
    const pushBtn = document.getElementById('vpsPushBtn');
    const pullBtn = document.getElementById('vpsPullBtn');
    const banner = document.getElementById('vpsBanner');
    const logOut = document.getElementById('vpsLogOut');
    const logTitle = document.getElementById('vpsLogTitle');
    const logTime = document.getElementById('vpsLogTime');

    document.getElementById('vpsAutoSaveBtn')?.addEventListener('click', async () => {
        const enabled = !!document.getElementById('vpsAutoEnabled')?.checked;
        const time = document.getElementById('vpsAutoTime')?.value || '08:00';
        const workdays_only = !!document.getElementById('vpsAutoWorkdays')?.checked;
        const msgEl = document.getElementById('vpsAutoMsg');
        try {
            const res = await fetch('/api/vpssync/auto-pull', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ enabled, time, workdays_only }),
            });
            if (!res.ok) throw new Error('保存失败');
            if (msgEl) {
                msgEl.textContent = '已保存';
                msgEl.classList.remove('hidden');
                setTimeout(() => msgEl.classList.add('hidden'), 2000);
            }
        } catch (e) {
            alert(e.message || '保存失败');
        }
    });

    function setBusy(busy, text) {
        [checkBtn, pushBtn, pullBtn].forEach(b => {
            b.disabled = busy;
            b.classList.toggle('opacity-50', busy);
            b.classList.toggle('cursor-not-allowed', busy);
        });
        if (busy && text) {
            banner.className = 'rounded-xl p-4 text-sm font-medium border bg-blue-50 border-blue-200 text-blue-800';
            banner.textContent = text;
            banner.classList.remove('hidden');
        }
    }

    function showBanner(type, html) {
        const cls = {
            ok: 'bg-emerald-50 border-emerald-200 text-emerald-800',
            warn: 'bg-amber-50 border-amber-200 text-amber-900',
            err: 'bg-red-50 border-red-200 text-red-700',
        }[type] || 'bg-gray-50 border-gray-200 text-gray-700';
        banner.className = 'rounded-xl p-4 text-sm font-medium border ' + cls;
        banner.innerHTML = html;
        banner.classList.remove('hidden');
    }

    function updateLocalCard(newInfo) {
        if (!newInfo) return;
        const g = document.getElementById('vpsLocalGen');
        const m = document.getElementById('vpsLocalMeta');
        if (g) g.textContent = `第 ${newInfo.last_generation || 0} 版`;
        if (m) m.textContent = newInfo.last_action ? `${newInfo.last_action} · ${newInfo.last_at || ''}` : '本机尚未同步过';
    }

    async function runCheck() {
        setBusy(true, '⏳ 正在连接 VPS 并比对本地文件（首次扫描可能需要十几秒）...');
        logTitle.textContent = '状态检查日志';
        try {
            const res = await fetch('/api/vpssync/check', { method: 'POST' });
            const data = await res.json();
            logOut.textContent = maskLog(data.output || data.error || '(无输出)');
            logTime.textContent = new Date().toLocaleTimeString();
            if (data.ok) {
                showBanner('ok', '✅ 状态检查完成');
                updateLocalCard(data.info);
            } else {
                showBanner('err', '❌ 检查失败: ' + vpsEsc(data.error || '未知错误'));
            }
        } catch (e) {
            showBanner('err', '❌ 请求失败: ' + vpsEsc(e.message));
        } finally {
            setBusy(false);
        }
    }

    async function runPush(force = false) {
        if (force && !confirm('确定要用本机数据强制覆盖 VPS 上的更新版本吗？')) return;
        setBusy(true, '📤 正在生成数据库快照并增量上传到 VPS...');
        logTitle.textContent = force ? '强制上传日志' : '上传日志';
        try {
            const url = force ? '/api/vpssync/push?force=1' : '/api/vpssync/push';
            const res = await fetch(url, { method: 'POST' });
            const data = await res.json();
            logOut.textContent = maskLog(data.output || data.error || '(无输出)');
            logTime.textContent = new Date().toLocaleTimeString();
            if (data.ok) {
                showBanner('ok', '✅ 上传成功！');
                updateLocalCard(data.info);
            } else if ((data.output || '').includes('--force')) {
                showBanner('warn', '⚠️ VPS 上有更新的版本，上传已取消以避免覆盖。<button id="vpsForcePushBtn" class="ml-3 px-2.5 py-1 rounded bg-amber-600 text-white text-xs hover:bg-amber-700 cursor-pointer">强制覆盖上传</button>');
                const fb = document.getElementById('vpsForcePushBtn');
                if (fb) fb.onclick = () => runPush(true);
            } else {
                showBanner('err', '❌ 上传失败: ' + vpsEsc(data.error || '未知错误'));
            }
        } catch (e) {
            showBanner('err', '❌ 请求失败: ' + vpsEsc(e.message));
        } finally {
            setBusy(false);
        }
    }

    async function runPull() {
        if (!confirm('拉取会短暂关闭并重启 HomeServer 服务（约 5~15 秒），确定现在拉取吗？')) return;
        setBusy(true, '📥 正在停止服务并从 VPS 拉取数据，完成后会自动重启并刷新页面...');
        logTitle.textContent = '拉取日志';
        try {
            const res = await fetch('/api/vpssync/pull', { method: 'POST' });
            const data = await res.json();
            if (!data.ok) {
                showBanner('err', '❌ 启动拉取失败: ' + vpsEsc(data.error || '未知错误'));
                setBusy(false);
                return;
            }
            // 等待服务重启并恢复 /api/health
            await new Promise(r => setTimeout(r, 3500));
            for (let i = 0; i < 120; i++) {
                try {
                    const hr = await fetch('/api/health', { cache: 'no-store' });
                    if (hr.ok) {
                        await renderVpsSyncPage();
                        return;
                    }
                } catch (_) {}
                await new Promise(r => setTimeout(r, 1500));
            }
            showBanner('warn', '⚠️ 等待服务重启超时，请手动刷新网页或检查后台窗口。');
            setBusy(false);
        } catch (e) {
            showBanner('err', '❌ 请求失败: ' + vpsEsc(e.message));
            setBusy(false);
        }
    }

    checkBtn.onclick = runCheck;
    pushBtn.onclick = () => runPush(false);
    pullBtn.onclick = runPull;
}
