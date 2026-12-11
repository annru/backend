// ============ 网球视频专题 ============
// 注：fmtSize 复用 app.js 已有的 const fmtSize
function fmtDuration(ms) {
    if (!ms) return '-';
    const s = Math.floor(ms/1000);
    const h = Math.floor(s/3600), m = Math.floor((s%3600)/60), sec = s%60;
    if (h) return h + 'h' + String(m).padStart(2,'0') + 'm';
    return m + 'm' + String(sec).padStart(2,'0') + 's';
}

async function renderTennisVideos() {
    const view = $('#view');
    view.innerHTML = '<div class="text-gray-400 py-20 text-center">加载中...</div>';
    try {
        const list = await api('GET', '/api/tennis/video-library');
        const sorted = [...list].sort((a,b) => (b.match_date||0) - (a.match_date||0));

        const cards = sorted.map(v => {
            const date = v.match_date ? new Date(v.match_date) : null;
            const dateStr = date ? date.toLocaleDateString('zh-CN') : '\u2014';
            const hasCut = v.cut_path && v.cut_path.length > 0;
            let stateBadge = '';
            if (v.latest_job_state === 'processing') {
                stateBadge = '<span class="inline-flex items-center gap-1 text-xs text-blue-600 bg-blue-50 px-2 py-0.5 rounded-full">处理中 ' + (v.latest_job_progress||0) + '%</span>';
            } else if (v.latest_job_state === 'error') {
                stateBadge = '<span class="text-xs text-red-600 bg-red-50 px-2 py-0.5 rounded-full">失败</span>';
            } else if (hasCut) {
                const cutPct = v.original_duration && v.cut_duration ? Math.round((1 - v.cut_duration/v.original_duration)*100) : 0;
                stateBadge = '<span class="text-xs text-green-600 bg-green-50 px-2 py-0.5 rounded-full">已剪辑 剪掉'+cutPct+'%</span>';
            } else {
                stateBadge = '<span class="text-xs text-gray-400">未剪辑</span>';
            }
            return '<div class="bg-white rounded-xl border border-gray-100 shadow-sm p-4 hover:shadow-md transition cursor-pointer" data-vclick="' + v.id + '">' +
                '<div class="flex items-start gap-3">' +
                    '<div class="w-12 h-12 bg-gradient-to-br from-blue-400 to-indigo-500 rounded-lg flex items-center justify-center text-white text-2xl shrink-0">▶</div>' +
                    '<div class="flex-1 min-w-0">' +
                        '<div class="font-semibold text-gray-800 truncate">' + escTopic(v.title) + '</div>' +
                        '<div class="text-xs text-gray-500 mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5">' +
                            '<span>📅 ' + dateStr + '</span>' +
                            (v.partner ? '<span>🧑 ' + escTopic(v.partner) + '</span>' : '') +
                            (v.court ? '<span>📍 ' + escTopic(v.court) + '</span>' : '') +
                        '</div>' +
                        '<div class="text-xs text-gray-400 mt-0.5">' +
                            fmtSize(v.original_size) + ' · ' + fmtDuration(v.original_duration) +
                            (hasCut ? ' → ' + fmtDuration(v.cut_duration) : '') +
                        '</div>' +
                        '<div class="mt-2">' + stateBadge + '</div>' +
                    '</div>' +
                '</div>' +
            '</div>';
        }).join('');

        view.innerHTML = '<div class="flex items-center justify-between mb-4">' +
            '<h1 class="text-2xl font-bold">🎬 网球视频</h1>' +
            '<button id="tv_add" class="inline-flex items-center gap-1.5 px-4 py-2 text-sm bg-blue-500 text-white rounded-lg hover:bg-blue-600 transition shadow-sm">' +
                '<span class="text-base leading-none">➕</span> 新建' +
            '</button>' +
        '</div>' +
        '<div class="text-sm text-gray-400 mb-4">共 ' + sorted.length + ' 条 · 只存路径不复制文件，剪辑后输出到服务器</div>' +
        (sorted.length === 0 ? '<div class="text-center text-gray-400 py-20">暂无视频，点右上角 ➕ 新建</div>' :
            '<div class="columns-1 md:columns-2 gap-3">' + cards + '</div>');

        $('#tv_add').onclick = function() { showTennisVideoEditor(null); };
        $$('[data-vclick]').forEach(function(el) {
            el.onclick = function() { location.hash = '#/topic/tennis-videos/' + el.dataset.vclick; };
        });
    } catch(err) {
        view.innerHTML = '<div class="text-center text-red-400 py-20">加载失败: ' + (err && err.message ? err.message : err) + '</div>';
    }
}

function showTennisVideoEditor(v) {
    const isEdit = !!v;
    const root = $('#modalRoot');
    root.innerHTML = '<div class="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4" data-vm>' +
        '<div class="bg-white rounded-2xl shadow-2xl w-[520px] max-w-[94vw] p-5" onclick="event.stopPropagation()">' +
            '<h3 class="font-bold text-lg mb-4">' + (isEdit ? '编辑' : '🎬 新建网球视频') + '</h3>' +
            '<div class="space-y-3">' +
                '<div><label class="text-xs text-gray-500 mb-1 block">标题 *</label>' +
                    '<input id="ve_title" value="' + escTopic(v && v.title ? v.title : '') + '" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" placeholder="例如：2026-12-09 启梦 vs 我身边有风"></div>' +
                '<div class="grid grid-cols-2 gap-3">' +
                    '<div><label class="text-xs text-gray-500 mb-1 block">日期 *</label>' +
                        '<input id="ve_date" type="date" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" value="' + (v && v.match_date ? new Date(v.match_date).toISOString().slice(0,10) : '') + '"></div>' +
                    '<div><label class="text-xs text-gray-500 mb-1 block">球友（可选）</label>' +
                        '<input id="ve_partner" value="' + escTopic(v && v.partner ? v.partner : '') + '" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" placeholder="对手名字"></div>' +
                '</div>' +
                '<div><label class="text-xs text-gray-500 mb-1 block">场地（可选）</label>' +
                    '<input id="ve_court" value="' + escTopic(v && v.court ? v.court : '') + '" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" placeholder="场地名称"></div>' +
                '<div><label class="text-xs text-gray-500 mb-1 block">视频文件路径 *</label>' +
                    '<input id="ve_path" value="' + escTopic(v && v.original_path ? v.original_path : '') + '" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm font-mono text-xs focus:outline-none focus:ring-2 focus:ring-blue-200" placeholder="E:\\视频\\2026\\12\\match.mp4">' +
                    '<div class="text-[11px] text-gray-400 mt-1">💡 只存路径，不复制文件。请确认服务器能访问到此路径</div></div>' +
                '<div><label class="text-xs text-gray-500 mb-1 block">备注（可选）</label>' +
                    '<textarea id="ve_notes" rows="2" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-200">' + escTopic(v && v.notes ? v.notes : '') + '</textarea></div>' +
            '</div>' +
            '<div class="flex justify-end gap-2 mt-5">' +
                '<button id="ve_cancel" class="px-4 py-2 text-sm border border-gray-200 rounded-lg hover:bg-gray-50">取消</button>' +
                '<button id="ve_save" class="px-4 py-2 text-sm bg-blue-500 text-white rounded-lg hover:bg-blue-600">' + (isEdit ? '保存' : '创建') + '</button>' +
            '</div>' +
        '</div>' +
    '</div>';
    const close = function() { root.innerHTML = ''; };
    const backdrop = root.querySelector('[data-vm]');
    if (backdrop) backdrop.onclick = function(e) { if (e.target === backdrop) close(); };
    $('#ve_cancel').onclick = close;
    $('#ve_save').onclick = async function() {
        const title = $('#ve_title').value.trim();
        const path = $('#ve_path').value.trim();
        if (!title || !path) { alert('标题和路径不能为空'); return; }
        const dateStr = $('#ve_date').value;
        const matchDate = dateStr ? new Date(dateStr + 'T00:00:00').getTime() : 0;
        const body = {
            title: title, match_date: matchDate,
            partner: $('#ve_partner').value.trim(),
            court: $('#ve_court').value.trim(),
            original_path: path,
            notes: $('#ve_notes').value,
        };
        try {
            if (isEdit) {
                await api('PUT', '/api/tennis/video-library/' + v.id, body);
            } else {
                await api('POST', '/api/tennis/video-library', body);
            }
            close();
            renderTennisVideos();
        } catch(err) {
            alert('保存失败: ' + (err && err.message ? err.message : err));
        }
    };
}

async function renderTennisVideoDetail(id) {
    const view = $('#view');
    view.innerHTML = '<div class="text-gray-400 py-20 text-center">加载中...</div>';
    try {
        const d = await api('GET', '/api/tennis/video-library/' + id);
        const v = d.video;
        const date = v.match_date ? new Date(v.match_date) : null;
        const dateStr = date ? date.toLocaleDateString('zh-CN') : '\u2014';
        const hasCut = v.cut_path && v.cut_path.length > 0;
        const jobs = d.jobs || [];
        const processing = jobs.find(function(j) { return j.state === 'processing' || j.state === 'pending'; });

        const urlEncode = function(s) { return s ? s.replace(/\\\\/g,'/').replace(/^\//,'') : ''; };

        view.innerHTML = '<div class="max-w-4xl mx-auto p-4">' +
            '<div class="flex items-center gap-2 mb-4">' +
                '<a href="#/topic/tennis-videos" class="text-blue-500 hover:underline text-sm">← 返回列表</a>' +
            '</div>' +
            '<div class="bg-white rounded-xl shadow-sm border border-gray-100 p-5">' +
                '<h1 class="text-xl font-bold text-gray-800">' + escTopic(v.title) + '</h1>' +
                '<div class="text-sm text-gray-500 mt-1 flex flex-wrap gap-x-3 gap-y-0.5">' +
                    '<span>📅 ' + dateStr + '</span>' +
                    (v.partner ? '<span>🧑 ' + escTopic(v.partner) + '</span>' : '') +
                    (v.court ? '<span>📍 ' + escTopic(v.court) + '</span>' : '') +
                '</div>' +
                '<div class="text-xs text-gray-400 mt-1">原始：' + fmtSize(v.original_size) + ' · ' + fmtDuration(v.original_duration) + '</div>' +
                (v.notes ? '<div class="text-sm text-gray-600 mt-3 p-3 bg-gray-50 rounded-lg">' + escTopic(v.notes) + '</div>' : '') +

                '<hr class="my-4 border-gray-100">' +

                '<h3 class="font-semibold text-gray-700 mb-3">🎬 原始视频</h3>' +
                '<video controls class="w-full rounded-lg bg-black" preload="metadata" src="/api/tennis/video-library/' + v.id + '/play"></video>' +
                '<div class="text-[11px] text-gray-400 mt-1">路径：<span class="font-mono">' + escTopic(v.original_path) + '</span></div>' +

                '<hr class="my-4 border-gray-100">' +

                '<div class="flex items-center justify-between mb-3">' +
                    '<h3 class="font-semibold text-gray-700">🔪 智能剪辑</h3>' +
                    (processing ? '<span class="text-blue-600 text-sm">🔄 处理中...</span>' :
                        '<button id="tv_cut" class="px-4 py-2 text-sm bg-indigo-500 text-white rounded-lg hover:bg-indigo-600 transition">🚀 开始智能剪辑</button>') +
                '</div>' +

                (processing ? '<div class="bg-blue-50 rounded-lg p-4 border border-blue-100">' +
                    '<div class="text-sm text-blue-700 font-medium">' + (processing.step || '处理中...') + '</div>' +
                    '<div class="mt-2 h-2 bg-blue-200 rounded-full overflow-hidden">' +
                        '<div class="h-full bg-blue-500 transition-all" style="width: ' + (processing.progress||0) + '%"></div>' +
                    '</div>' +
                    '<div class="text-xs text-blue-500 mt-1">' + (processing.progress||0) + '%</div>' +
                '</div>' : '') +

                (hasCut ? '<div class="bg-green-50 rounded-lg p-4 border border-green-100 mt-3">' +
                    '<div class="flex items-center justify-between mb-2">' +
                        '<div class="font-semibold text-green-700">✅ 剪辑后视频</div>' +
                        '<div class="text-xs text-green-600">原 ' + fmtDuration(v.original_duration) + ' → ' + fmtDuration(v.cut_duration) +
                            '（剪掉' + (v.original_duration ? Math.round((1-v.cut_duration/v.original_duration)*100) : 0) + '%）</div>' +
                    '</div>' +
                    '<video controls class="w-full rounded-lg" src="/api/media/stored/' + urlEncode(v.cut_path) + '"></video>' +
                    '<div class="mt-2 flex gap-2">' +
                        '<button id="tv_redocut" class="px-3 py-1.5 text-xs border border-gray-200 rounded-lg hover:bg-gray-50">🔁 重新剪辑</button>' +
                    '</div>' +
                '</div>' : '') +

                ((!processing && !hasCut) ? '<div class="bg-gray-50 rounded-lg p-4 text-center text-gray-400 text-sm border border-dashed border-gray-200">剪辑后视频将显示在这里</div>' : '') +

                '<hr class="my-4 border-gray-100">' +
                '<h3 class="font-semibold text-gray-700 mb-2">📁 原始文件</h3>' +
                '<div class="text-xs text-gray-400 font-mono bg-gray-50 p-2 rounded break-all">' + escTopic(v.original_path) + '</div>' +
                '<div class="text-[11px] text-gray-400 mt-1">💡 此文件不复制，剪辑时直接读取</div>' +

                '<div class="mt-4 flex gap-2 text-sm">' +
                    '<button id="tv_edit" class="px-3 py-1.5 border border-gray-200 rounded-lg hover:bg-gray-50">✏️ 编辑</button>' +
                    '<button id="tv_delete" class="px-3 py-1.5 border border-red-200 text-red-500 rounded-lg hover:bg-red-50">🗑️ 删除</button>' +
                '</div>' +
            '</div>' +
        '</div>';

        $('#tv_edit')?.addEventListener('click', function() { showTennisVideoEditor(v); });
        $('#tv_delete')?.addEventListener('click', async function() {
            if (!confirm('确定删除？只删记录，视频文件不会被删')) return;
            await api('DELETE', '/api/tennis/video-library/' + id);
            location.hash = '#/topic/tennis-videos';
        });
        $('#tv_cut')?.addEventListener('click', function() { showSmartCutDialog(id); });
        $('#tv_redocut')?.addEventListener('click', function() { showSmartCutDialog(id); });

        if (processing) {
            const poller = setInterval(async function() {
                try {
                    const d2 = await api('GET', '/api/tennis/video-library/' + id);
                    const latest = d2.jobs && d2.jobs[0];
                    if (!latest || latest.state !== 'processing') {
                        clearInterval(poller);
                        renderTennisVideoDetail(id);
                    } else {
                        const bar = document.querySelector('.bg-blue-500');
                        if (bar) bar.style.width = (latest.progress||0) + '%';
                    }
                } catch(e) { clearInterval(poller); }
            }, 2000);
        }
    } catch(err) {
        view.innerHTML = '<div class="text-center text-red-400 py-20">加载失败: ' + (err && err.message ? err.message : err) + '</div>';
    }
}

function showSmartCutDialog(videoId) {
    const root = $('#modalRoot');
    root.innerHTML = '<div class="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4" data-sc>' +
        '<div class="bg-white rounded-2xl shadow-2xl w-[440px] max-w-[94vw] p-5" onclick="event.stopPropagation()">' +
            '<h3 class="font-bold text-lg mb-4">🔪 智能剪辑参数</h3>' +
            '<div class="text-xs text-gray-400 mb-3">自动剪掉静音+静止的片段（休息/喝水/捡球）</div>' +
            '<div class="space-y-3">' +
                '<div><label class="text-xs text-gray-500 mb-1 block">最短保留片段（秒）</label>' +
                    '<input id="sc_minkeep" type="number" min="1" max="60" value="5" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-200">' +
                    '<div class="text-[11px] text-gray-400 mt-1">连续打球时间不足此值也留着，别急着剪</div></div>' +
                '<div><label class="text-xs text-gray-500 mb-1 block">静音阈值 (dB)</label>' +
                    '<input id="sc_db" type="number" value="-30" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-200">' +
                    '<div class="text-[11px] text-gray-400 mt-1">值越低越严格（-40 = 几乎完全静音才算静音）</div></div>' +
                '<div><label class="text-xs text-gray-500 mb-1 block">静音时长阈值（秒）</label>' +
                    '<input id="sc_mindur" type="number" min="3" max="120" value="15" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-200">' +
                    '<div class="text-[11px] text-gray-400 mt-1">连续静音超过此值才剪（捡球/换边一般 5-10 秒）</div></div>' +
                '<label class="flex items-center gap-2 text-sm text-gray-700">' +
                    '<input id="sc_motion" type="checkbox" checked class="rounded"> 启用运动检测（同时检测画面静止，交叉验证更准）</label>' +
            '</div>' +
            '<div class="flex justify-end gap-2 mt-5">' +
                '<button id="sc_cancel" class="px-4 py-2 text-sm border border-gray-200 rounded-lg hover:bg-gray-50">取消</button>' +
                '<button id="sc_ok" class="px-4 py-2 text-sm bg-indigo-500 text-white rounded-lg hover:bg-indigo-600">🚀 开始剪辑</button>' +
            '</div>' +
        '</div>' +
    '</div>';
    const close = function() { root.innerHTML = ''; };
    const backdrop = root.querySelector('[data-sc]');
    if (backdrop) backdrop.onclick = function(e) { if (e.target === backdrop) close(); };
    $('#sc_cancel').onclick = close;
    $('#sc_ok').onclick = async function() {
        const body = {
            min_keep_sec: parseInt($('#sc_minkeep').value),
            silence_threshold_db: parseInt($('#sc_db').value),
            silence_min_sec: parseInt($('#sc_mindur').value),
            use_motion: $('#sc_motion').checked,
        };
        try {
            await api('POST', '/api/tennis/video-library/' + videoId + '/smart-cut', body);
            close();
            renderTennisVideoDetail(videoId);
        } catch(err) {
            alert('启动剪辑失败: ' + (err && err.message ? err.message : err));
        }
    };
}
