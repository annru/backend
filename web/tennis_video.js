// ============================================================================
// 专题管理 · 网球视频分析与 Court Kinetics 生物力学动作工作台
// 功能：
//   1. 原视频本地路径加载（不拷贝大文件）+ 声学击球与运动回合热力时间轴
//   2. 智能剪辑有效回合（去捡球/去休息，支持自定义区间与 H.264 帧精准输出）
//   3. 精华高光自动提炼 + 手动自定义切片（独立可逐帧慢放 H.264 短片）
//   4. Court Kinetics 动作生物力学工作台：
//      - 逐帧回放 + MediaPipe 33关键点发光骨架 + 挥拍轨迹 + 触球定格 HUD
//      - 发力动力链 5 阶段拆解画布（屈膝准备→引拍蓄力→蹬伸转体→触球→随挥收拍）
//      - 生物力学角度/速度时序曲线 + 3D 球场飞行模拟复盘
//      - 双引擎专业教练诊断（内置本地生物力学专家引擎 + 可选多模态 AI 视觉教练）：
//        五维评分雷达、亮点、按 P0/P1/P2 分级的具体不足（点击直达问题帧）、改进建议与训练处方
// ============================================================================

function fmtDuration(ms) {
    if (!ms && ms !== 0) return '-';
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    if (h) return h + 'h' + String(m).padStart(2, '0') + 'm';
    return m + 'm' + String(sec).padStart(2, '0') + 's';
}

function fmtSecClock(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const m = Math.floor(s / 60);
    const rem = s - m * 60;
    return String(m).padStart(2, '0') + ':' + (rem < 10 ? '0' : '') + rem.toFixed(1);
}

function tvUrlEncode(s) {
    return s ? String(s).replace(/\\/g, '/').replace(/^\//, '') : '';
}

const TENNIS_PLAYABLE_CODECS = ['h264', 'vp8', 'vp9', 'av1', 'theora'];
function tennisCodecPlayable(codec) {
    return !codec || TENNIS_PLAYABLE_CODECS.indexOf(String(codec).toLowerCase()) >= 0;
}

const SHOT_TYPE_LABELS = {
    auto: '自动识别',
    forehand: '正手击球 (FH)',
    backhand_2h: '双手反拍 (2HBH)',
    backhand_1h: '单手反拍 (1HBH)',
    serve: '发球 (Serve)',
    volley: '网前截击 (Volley)',
    smash: '高压扣杀 (Smash)',
};

// ============ 1. 网球视频列表页 ============

async function renderTennisVideos() {
    const view = $('#view');
    view.innerHTML = '<div class="text-gray-400 py-20 text-center">加载中...</div>';
    try {
        const list = await api('GET', '/api/tennis/video-library');
        const sorted = [...list].sort((a, b) => (b.match_date || 0) - (a.match_date || 0));

        const cards = sorted.map(v => {
            const date = v.match_date ? new Date(v.match_date) : null;
            const dateStr = date ? date.toLocaleDateString('zh-CN') : '\u2014';
            const hasCut = v.cut_path && v.cut_path.length > 0;
            const cutPct = (hasCut && v.original_duration && v.cut_duration)
                ? Math.max(0, Math.round((1 - v.cut_duration / v.original_duration) * 100)) : 0;
            const srcName = v.original_path ? v.original_path.split(/[\\/]/).pop() : '';

            let stateBadge = '';
            if (v.latest_job_state === 'processing' || v.latest_job_state === 'pending') {
                stateBadge = '<span class="inline-flex items-center gap-1 text-[11px] text-cyan-700 bg-cyan-50 px-2 py-0.5 rounded-full shrink-0">🔄 处理中 ' + (v.latest_job_progress || 0) + '%</span>';
            } else if (v.latest_job_state === 'error') {
                stateBadge = '<span class="text-[11px] text-red-600 bg-red-50 px-2 py-0.5 rounded-full shrink-0">⚠️ 失败</span>';
            } else if (hasCut) {
                stateBadge = '<span class="text-[11px] text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full shrink-0">✅ 已剪辑</span>';
            } else {
                stateBadge = '<span class="text-[11px] text-gray-400 bg-gray-100 px-2 py-0.5 rounded-full shrink-0">未处理</span>';
            }

            let rightCol;
            if (hasCut || v.highlights_count) {
                rightCol = '<div class="w-px bg-gray-100 my-3 shrink-0"></div>' +
                    '<div class="w-[40%] sm:w-[36%] p-4 min-w-0 bg-gradient-to-br from-slate-50 to-emerald-50/40 rounded-r-xl flex flex-col justify-center">' +
                        (hasCut
                            ? '<div class="text-[11px] font-semibold text-emerald-700 tracking-wide">🔪 有效回合剪辑 · 精简 ' + cutPct + '%</div>' +
                              '<div class="text-xs text-gray-600 mt-1 font-medium">' + fmtDuration(v.original_duration) + ' → ' + fmtDuration(v.cut_duration) + '</div>' +
                              '<div class="text-[11px] text-gray-400 mt-0.5">' + fmtSize(v.cut_size) + '</div>'
                            : '<div class="text-xs text-gray-400">尚未剪辑有效视频</div>') +
                        (v.highlights_count
                            ? '<div class="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-cyan-800 bg-cyan-50 border border-cyan-100 px-2 py-0.5 rounded-md w-fit">🧬 ' + v.highlights_count + ' 段精华高光 · 可分析动作</div>'
                            : '') +
                    '</div>';
            } else {
                rightCol = '<div class="w-px bg-gray-100 my-3 shrink-0"></div>' +
                    '<div class="w-[38%] sm:w-[34%] p-4 min-w-0 flex flex-col items-center justify-center rounded-r-xl text-center">' +
                        '<span class="text-xs text-gray-400">待剪辑与动作分析</span>' +
                        '<span class="text-[11px] text-cyan-600 mt-1">点击进入工作台 →</span>' +
                    '</div>';
            }

            return '<div class="bg-white rounded-xl border border-gray-100 shadow-sm hover:shadow-md hover:border-cyan-200 transition cursor-pointer overflow-hidden" data-vclick="' + v.id + '">' +
                '<div class="flex">' +
                    '<div class="flex-1 p-4 min-w-0">' +
                        '<div class="flex items-center gap-2">' +
                            '<div class="w-9 h-9 bg-gradient-to-br from-slate-800 to-cyan-600 rounded-lg flex items-center justify-center text-cyan-300 text-base shrink-0 shadow-sm">🎾</div>' +
                            '<div class="font-semibold text-gray-800 truncate">' + escTopic(v.title) + '</div>' +
                            stateBadge +
                        '</div>' +
                        '<div class="text-xs text-gray-500 mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5">' +
                            '<span>📅 ' + dateStr + '</span>' +
                            (v.partner ? '<span>🧑 ' + escTopic(v.partner) + '</span>' : '') +
                            (v.court ? '<span>📍 ' + escTopic(v.court) + '</span>' : '') +
                        '</div>' +
                        '<div class="text-[11px] text-gray-400 mt-1 truncate font-mono">' + escTopic(srcName) + '</div>' +
                        '<div class="text-[11px] text-gray-400 mt-0.5">' + fmtSize(v.original_size) + ' · ' + fmtDuration(v.original_duration) + '</div>' +
                    '</div>' +
                    rightCol +
                '</div>' +
            '</div>';
        }).join('');

        view.innerHTML = '<div class="max-w-5xl mx-auto">' +
            '<div class="flex items-center justify-between mb-3">' +
                '<div>' +
                    '<h1 class="text-2xl font-bold text-gray-800 flex items-center gap-2">🎾 网球视频 · 智能剪辑与动作分析</h1>' +
                    '<div class="text-xs text-gray-500 mt-1">直读本地原片（不复制大文件）→ 声学+运动去冗余剪辑 → 提炼精华高光 → 33点骨架动力链与教练动作诊断</div>' +
                '</div>' +
                '<button id="tv_add" class="inline-flex items-center gap-1.5 px-4 py-2 text-sm bg-slate-900 text-cyan-300 rounded-lg hover:bg-slate-800 transition shadow-sm font-medium shrink-0">' +
                    '<span class="text-base leading-none">➕</span> 导入视频' +
                '</button>' +
            '</div>' +
            '<div class="text-xs text-gray-400 mb-4">共 ' + sorted.length + ' 条原视频记录</div>' +
            (sorted.length === 0
                ? '<div class="bg-white rounded-2xl border border-dashed border-gray-200 text-center py-16 px-6">' +
                    '<div class="text-4xl mb-3">🎾</div>' +
                    '<div class="text-gray-700 font-medium">还没有导入网球视频</div>' +
                    '<div class="text-xs text-gray-400 mt-1">点右上角「导入视频」，填写本地大视频路径或直接选中整个文件夹</div>' +
                  '</div>'
                : '<div class="space-y-3">' + cards + '</div>') +
        '</div>';

        $('#tv_add').onclick = function() { showTennisVideoEditor(null); };
        $$('[data-vclick]').forEach(function(el) {
            el.onclick = function() { location.hash = '#/topic/tennis-videos/' + el.dataset.vclick; };
        });
    } catch (err) {
        view.innerHTML = '<div class="text-center text-red-400 py-20">加载失败: ' + escTopic(err && err.message ? err.message : String(err)) + '</div>';
    }
}

// ============ 2. 路径选择器与新建/编辑弹窗 ============

function showVideoPathPicker(onPick) {
    const wrap = document.createElement('div');
    wrap.id = 'videoPathPicker';
    wrap.innerHTML =
        '<div class="modal-backdrop fixed inset-0 z-[60] flex items-center justify-center p-4" data-vp>' +
            '<div class="bg-white rounded-2xl shadow-2xl w-[720px] max-w-[96vw] h-[80vh] flex flex-col" onclick="event.stopPropagation()">' +
                '<div class="px-4 py-3 border-b border-gray-100 flex items-center gap-2">' +
                    '<span class="font-semibold text-gray-800 text-sm">选择本地视频文件或文件夹</span>' +
                    '<button data-vp-up class="ml-auto text-xs px-2 py-1 rounded border border-gray-200 hover:bg-gray-50">⬆ 上一级</button>' +
                    '<button data-vp-close class="text-gray-400 hover:text-gray-600 text-lg leading-none px-1">✕</button>' +
                '</div>' +
                '<div class="px-4 py-2 border-b border-gray-100">' +
                    '<input data-vp-dir class="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-xs font-mono" placeholder="输入目录后回车，如 E:\\网球">' +
                '</div>' +
                '<div data-vp-list class="flex-1 overflow-y-auto p-2 text-sm"></div>' +
                '<div class="px-4 py-3 border-t border-gray-100 flex items-center gap-2">' +
                    '<span class="text-[11px] text-gray-400">点文件夹进入，点视频选中；也可直接「选此文件夹」批量导入</span>' +
                    '<button data-vp-ok class="ml-auto shrink-0 px-4 py-2 text-sm bg-blue-500 text-white rounded-lg hover:bg-blue-600">选此文件夹</button>' +
                '</div>' +
            '</div>' +
        '</div>';
    document.body.appendChild(wrap);

    const q2 = s => wrap.querySelector(s);
    const st = { dir: localStorage.getItem('tennis-video-last-dir') || '' };
    const close = () => wrap.remove();

    const refresh = async () => {
        q2('[data-vp-dir]').value = st.dir;
        q2('[data-vp-list]').innerHTML = '<div class="text-center text-gray-400 py-10 text-xs">加载中...</div>';
        try {
            const d = await api('GET', '/api/fspick/list?dir=' + encodeURIComponent(st.dir));
            st.dir = d.dir || '';
            q2('[data-vp-dir]').value = st.dir;
            q2('[data-vp-up]').dataset.parent = d.parent || '';
            if (st.dir) localStorage.setItem('tennis-video-last-dir', st.dir);
            const dirs = (d.entries || []).filter(e => e.is_dir);
            const files = (d.entries || []).filter(e => !e.is_dir && e.kind === 'video');
            q2('[data-vp-list]').innerHTML =
                (dirs.length ? '<div class="px-2 pt-1 pb-1 text-[11px] text-gray-400">文件夹</div>' : '') +
                dirs.map(e => '<div data-vp-d="' + escTopic(e.path) + '" class="flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-gray-50 cursor-pointer"><span>📁</span><span class="truncate text-gray-700">' + escTopic(e.name) + '</span></div>').join('') +
                (files.length ? '<div class="px-2 pt-3 pb-1 text-[11px] text-gray-400">视频（点击选中）</div>' : '') +
                files.map(e => '<div data-vp-f="' + escTopic(e.path) + '" class="flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-blue-50 cursor-pointer"><span>🎬</span><span class="truncate text-gray-700">' + escTopic(e.name) + '</span><span class="ml-auto shrink-0 text-[11px] text-gray-400">' + (e.size / 1048576).toFixed(1) + ' MB</span></div>').join('') +
                (!dirs.length && !files.length ? '<div class="text-center text-gray-400 py-10 text-xs">该目录下没有子文件夹或视频</div>' : '');
            q2('[data-vp-list]').querySelectorAll('[data-vp-d]').forEach(el => {
                el.onclick = () => { st.dir = el.dataset.vpD; refresh(); };
            });
            q2('[data-vp-list]').querySelectorAll('[data-vp-f]').forEach(el => {
                el.onclick = () => { const p = el.dataset.vpF; close(); onPick(p); };
            });
        } catch (err) {
            q2('[data-vp-list]').innerHTML = '<div class="text-center text-red-500 py-10 text-xs">' + escTopic(err.message || String(err)) + '</div>';
        }
    };

    q2('[data-vp-close]').onclick = close;
    const bd = wrap.querySelector('[data-vp]');
    if (bd) bd.onclick = e => { if (e.target === bd) close(); };
    q2('[data-vp-up]').onclick = () => { st.dir = q2('[data-vp-up]').dataset.parent || ''; refresh(); };
    q2('[data-vp-dir]').onkeydown = e => {
        if (e.key === 'Enter') { st.dir = q2('[data-vp-dir]').value.trim(); refresh(); }
    };
    q2('[data-vp-ok]').onclick = () => {
        if (!st.dir) { alert('请先进入要导入的文件夹'); return; }
        const p = st.dir;
        close();
        onPick(p);
    };
    refresh();
}

function showTennisVideoEditor(v) {
    const isEdit = !!v;
    const root = $('#modalRoot');
    root.innerHTML = '<div class="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4" data-vm>' +
        '<div class="bg-white rounded-2xl shadow-2xl w-[540px] max-w-[94vw] p-5" onclick="event.stopPropagation()">' +
            '<h3 class="font-bold text-lg mb-4">' + (isEdit ? '✏️ 编辑网球视频' : '🎾 导入本地网球视频') + '</h3>' +
            '<div class="space-y-3">' +
                '<div><label class="text-xs text-gray-500 mb-1 block">标题 *</label>' +
                    '<input id="ve_title" value="' + escTopic(v && v.title ? v.title : '') + '" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-cyan-200" placeholder="例如：2026-12-20 启梦单打训练"></div>' +
                '<div class="grid grid-cols-2 gap-3">' +
                    '<div><label class="text-xs text-gray-500 mb-1 block">日期</label>' +
                        '<input id="ve_date" type="date" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-cyan-200" value="' + (v && v.match_date ? new Date(v.match_date).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10)) + '"></div>' +
                    '<div><label class="text-xs text-gray-500 mb-1 block">球友（可选）</label>' +
                        '<input id="ve_partner" value="' + escTopic(v && v.partner ? v.partner : '') + '" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-cyan-200" placeholder="对手/教练名字"></div>' +
                '</div>' +
                '<div><label class="text-xs text-gray-500 mb-1 block">场地（可选）</label>' +
                    '<input id="ve_court" value="' + escTopic(v && v.court ? v.court : '') + '" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-cyan-200" placeholder="场地名称"></div>' +
                '<div><label class="text-xs text-gray-500 mb-1 block">本地视频路径 *</label>' +
                    '<div class="flex gap-2">' +
                        '<input id="ve_path" value="' + escTopic(v && v.original_path ? v.original_path : '') + '" class="flex-1 px-3 py-2 border border-gray-200 rounded-lg text-xs font-mono focus:outline-none focus:ring-2 focus:ring-cyan-200" placeholder="E:\\网球\\match.mp4 或目录">' +
                        '<button id="ve_browse" class="shrink-0 px-3 py-2 text-sm border border-gray-200 rounded-lg hover:bg-gray-50">浏览…</button>' +
                    '</div>' +
                    '<div class="text-[11px] text-gray-400 mt-1">💡 只记录本机路径，不复制原大视频；分析与剪辑直接读取原盘</div></div>' +
                '<div><label class="text-xs text-gray-500 mb-1 block">备注（可选）</label>' +
                    '<textarea id="ve_notes" rows="2" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-cyan-200" placeholder="例如：重点观察正手拉拍和二发抛球">' + escTopic(v && v.notes ? v.notes : '') + '</textarea></div>' +
            '</div>' +
            '<div class="flex justify-end gap-2 mt-5">' +
                '<button id="ve_cancel" class="px-4 py-2 text-sm border border-gray-200 rounded-lg hover:bg-gray-50">取消</button>' +
                '<button id="ve_save" class="px-4 py-2 text-sm bg-slate-900 text-cyan-300 rounded-lg hover:bg-slate-800">' + (isEdit ? '保存' : '创建') + '</button>' +
            '</div>' +
        '</div>' +
    '</div>';
    const close = () => { root.innerHTML = ''; };
    const backdrop = root.querySelector('[data-vm]');
    if (backdrop) backdrop.onclick = e => { if (e.target === backdrop) close(); };
    $('#ve_cancel').onclick = close;
    $('#ve_browse').onclick = () => {
        showVideoPathPicker(p => {
            $('#ve_path').value = p;
            if (!$('#ve_title').value.trim()) {
                const segs = p.replace(/[\\/]+$/, '').split(/[\\/]/);
                $('#ve_title').value = (segs[segs.length - 1] || '').replace(/\.[^.]+$/, '');
            }
        });
    };
    $('#ve_save').onclick = async () => {
        const title = $('#ve_title').value.trim();
        const path = $('#ve_path').value.trim();
        if (!title || !path) { alert('标题和路径不能为空'); return; }
        const dateStr = $('#ve_date').value;
        const matchDate = dateStr ? new Date(dateStr + 'T00:00:00').getTime() : 0;
        const body = {
            title, match_date: matchDate,
            partner: $('#ve_partner').value.trim(),
            court: $('#ve_court').value.trim(),
            original_path: path,
            notes: $('#ve_notes').value,
        };
        try {
            if (isEdit) {
                await api('PUT', '/api/tennis/video-library/' + v.id, body);
            } else {
                const r = await api('POST', '/api/tennis/video-library', body);
                if (r && r.count > 1) alert('已批量导入 ' + r.count + ' 个视频');
            }
            close();
            if (isEdit) renderTennisVideoDetail(v.id);
            else renderTennisVideos();
        } catch (err) {
            alert('保存失败: ' + (err && err.message ? err.message : err));
        }
    };
}

// 浏览器预览代理（针对 HEVC 等编码）
function initProxyBox(container, videoId, kind) {
    const render = async () => {
        let st = { state: 'none', progress: 0, step: '' };
        try { st = await api('GET', '/api/tennis/video-library/' + videoId + '/proxy-status?kind=' + kind); } catch (e) {}
        if (st.state === 'done') {
            container.innerHTML = '<video id="tv_video_' + kind + '" controls class="w-full rounded-lg bg-black max-h-[480px]" preload="metadata" src="/api/tennis/video-library/' + videoId + '/proxy?kind=' + kind + '"></video>';
            return;
        }
        if (st.state === 'processing') {
            container.innerHTML = '<div class="p-4 rounded-lg bg-blue-50 border border-blue-100">' +
                '<div class="text-sm text-blue-700 font-medium">' + escTopic(st.step || '转码中...') + '</div>' +
                '<div class="mt-2 h-2 bg-blue-200 rounded-full overflow-hidden"><div class="h-full bg-blue-500 transition-all" style="width:' + (st.progress || 0) + '%"></div></div>' +
                '<div class="text-[11px] text-blue-500 mt-1">后台生成 H.264 浏览器预览版，完成后自动显示</div></div>';
            setTimeout(render, 2000);
            return;
        }
        container.innerHTML = '<div class="p-4 rounded-lg bg-gray-50 border border-gray-200">' +
            '<div class="text-sm text-gray-700">当前视频编码（如 HEVC）浏览器无法直接解码，可生成 540p H.264 预览版（智能剪辑与高光分析仍直接读取高清原片）。</div>' +
            '<button data-mk class="mt-3 px-4 py-2 text-sm bg-blue-500 text-white rounded-lg hover:bg-blue-600">生成浏览器预览版</button></div>';
        const btn = container.querySelector('[data-mk]');
        btn.onclick = async () => {
            btn.disabled = true;
            btn.textContent = '启动中...';
            try { await api('POST', '/api/tennis/video-library/' + videoId + '/proxy?kind=' + kind, {}); } catch (e) { alert('启动失败: ' + e.message); }
            render();
        };
    };
    render();
}

// ============ 3. 视频工作台详情页 ============

let _tvPoller = null;

async function renderTennisVideoDetail(id) {
    if (_tvPoller) { clearInterval(_tvPoller); _tvPoller = null; }
    const view = $('#view');
    view.innerHTML = '<div class="text-gray-400 py-20 text-center">加载视频工作台...</div>';
    try {
        const d = await api('GET', '/api/tennis/video-library/' + id);
        const v = d.video;
        const highlights = Array.isArray(d.highlights) ? d.highlights : [];
        const jobs = d.jobs || [];

        const date = v.match_date ? new Date(v.match_date) : null;
        const dateStr = date ? date.toLocaleDateString('zh-CN') : '\u2014';
        const hasCut = !!(v.cut_path && v.cut_path.length > 0);
        const hasHighlights = !!(v.highlights_path && v.highlights_path.length > 0);
        const originalPlayable = tennisCodecPlayable(v.codec);
        const cutPlayable = tennisCodecPlayable(v.cut_codec);

        let analysis = null;
        try { if (v.analysis_json) analysis = JSON.parse(v.analysis_json); } catch (e) {}
        let cutRanges = [];
        try { if (v.cut_ranges) cutRanges = JSON.parse(v.cut_ranges); } catch (e) {}

        const processing = jobs.find(j => j.state === 'processing' || j.state === 'pending');
        let processingType = 'smart-cut';
        if (processing) {
            try { processingType = JSON.parse(processing.params || '{}').job_type || 'smart-cut'; } catch (e) {}
        }
        const smartProcessing = processing && processingType !== 'highlights';
        const hlProcessing = processing && processingType === 'highlights';
        const analyzedCount = highlights.filter(h => h.has_pose || h.has_ai_analysis).length;

        // 回合热力时间轴 HTML
        let timelineHTML = '';
        if (analysis && Array.isArray(analysis.timeline_bins) && analysis.timeline_bins.length) {
            const bins = analysis.timeline_bins;
            const totalS = analysis.duration_sec || (v.original_duration / 1000) || 1;
            const bars = bins.map(b => {
                const h = Math.max(8, Math.round(Math.max(b.a || 0, b.m || 0) * 100));
                const cls = b.act ? 'bg-emerald-400 hover:bg-emerald-300' : 'bg-slate-600/50 hover:bg-slate-500';
                const tip = fmtSecClock(b.s) + ' - ' + fmtSecClock(b.e) + (b.h ? ' · ' + b.h + '次击球' : '') + (b.act ? ' (有效回合)' : ' (捡球/休息)');
                return '<div class="flex-1 flex flex-col justify-end h-full cursor-pointer group relative" data-seek-orig="' + b.s + '" title="' + escTopic(tip) + '">' +
                    '<div class="w-full rounded-t-sm transition-all ' + cls + '" style="height:' + h + '%"></div>' +
                '</div>';
            }).join('');

            const hlMarkers = highlights.map(h => {
                const leftPct = Math.min(98, Math.max(0, (h.start_sec / totalS) * 100));
                const widthPct = Math.max(0.8, ((h.end_sec - h.start_sec) / totalS) * 100);
                return '<div class="absolute top-0 bottom-0 bg-amber-400/35 border-x border-amber-300 pointer-events-none" style="left:' + leftPct.toFixed(2) + '%;width:' + widthPct.toFixed(2) + '%"></div>';
            }).join('');

            const topRallies = (analysis.rallies || []).slice(0, 18).map(rl =>
                '<button data-rally-seek="' + rl.start + '" class="inline-flex items-center gap-1.5 text-[11px] px-2.5 py-1 rounded-full bg-slate-800 text-slate-200 hover:bg-cyan-900 hover:text-cyan-200 border border-slate-700 transition">' +
                    '<span class="text-emerald-400 font-mono">#' + rl.index + '</span>' +
                    '<span>' + fmtSecClock(rl.start) + '</span>' +
                    '<span class="text-slate-400">' + (rl.hit_count ? rl.hit_count + '拍' : Math.round(rl.duration) + 's') + '</span>' +
                    '<span class="text-amber-300 font-semibold">' + Math.round(rl.score) + '分</span>' +
                '</button>'
            ).join('');

            timelineHTML = '<div class="mt-4 rounded-xl bg-[#07151f] text-slate-100 p-4 border border-cyan-950/80">' +
                '<div class="flex flex-wrap items-center justify-between gap-2 mb-2.5">' +
                    '<div class="text-xs font-semibold text-cyan-300 tracking-wide">📊 声学击球 + 球员运动回合分布图（点击任意柱条跳转原片）</div>' +
                    '<div class="flex flex-wrap gap-3 text-[11px] text-slate-300">' +
                        '<span>🎾 击球峰值 <b class="text-cyan-300">' + (analysis.total_hits || 0) + '</b> 次</span>' +
                        '<span>🔥 有效回合 <b class="text-emerald-300">' + (analysis.total_rallies || 0) + '</b> 段</span>' +
                        '<span>⚡ 有效打球占比 <b class="text-amber-300">' + Math.round((analysis.active_ratio || 0) * 100) + '%</b></span>' +
                        '<span>🔊 环境底噪 <b class="text-slate-200">' + (analysis.noise_floor_db || -40) + ' dB</b></span>' +
                    '</div>' +
                '</div>' +
                '<div class="relative h-14 bg-slate-900/90 rounded-lg px-1.5 pt-2 pb-1 flex items-end gap-[1px] overflow-hidden border border-slate-800">' +
                    bars + hlMarkers +
                '</div>' +
                '<div class="flex items-center justify-between text-[10px] text-slate-400 mt-1.5">' +
                    '<div class="flex items-center gap-3">' +
                        '<span class="inline-flex items-center gap-1"><i class="w-2.5 h-2.5 rounded-sm bg-emerald-400 inline-block"></i> 有效回合</span>' +
                        '<span class="inline-flex items-center gap-1"><i class="w-2.5 h-2.5 rounded-sm bg-slate-600 inline-block"></i> 捡球/休息</span>' +
                        '<span class="inline-flex items-center gap-1"><i class="w-2.5 h-2.5 rounded-sm bg-amber-400/70 inline-block"></i> 高光片段</span>' +
                    '</div>' +
                    '<span>点击下方回合标签可快速预览</span>' +
                '</div>' +
                (topRallies ? '<div class="mt-2.5 flex flex-wrap gap-1.5 max-h-20 overflow-y-auto">' + topRallies + '</div>' : '') +
            '</div>';
        }

        // 高光独立卡片列表
        const hlCards = highlights.map((h, idx) => {
            let aiSummary = null;
            try { if (h.ai_analysis_json) aiSummary = JSON.parse(h.ai_analysis_json); } catch (e) {}
            const scoreBadge = aiSummary && aiSummary.overall_score
                ? '<span class="px-2 py-0.5 text-[11px] font-bold rounded-full bg-cyan-500/20 text-cyan-300 border border-cyan-400/40">综合 ' + aiSummary.overall_score + '分</span>'
                : '';
            const statusBadges =
                (h.has_pose ? '<span class="px-1.5 py-0.5 text-[10px] rounded bg-emerald-50 text-emerald-700 border border-emerald-200">🦴 已识别骨架</span>' : '') +
                (h.has_ai_analysis ? '<span class="px-1.5 py-0.5 text-[10px] rounded bg-indigo-50 text-indigo-700 border border-indigo-200">' + (h.ai_model ? '🤖 AI教练' : '📐 生物力学报告') + '</span>' : '') +
                (h.source === 'manual' ? '<span class="px-1.5 py-0.5 text-[10px] rounded bg-purple-50 text-purple-700 border border-purple-200">✂️ 自定义</span>' : '');

            return '<div class="bg-white rounded-xl border border-gray-200 overflow-hidden shadow-sm hover:shadow-md hover:border-cyan-400 transition flex flex-col">' +
                '<div class="relative aspect-video bg-[#07151f] overflow-hidden group cursor-pointer" data-open-studio="' + h.id + '">' +
                    (h.thumb_path
                        ? '<img src="/api/media/stored/' + tvUrlEncode(h.thumb_path) + '?t=' + (h.updated_at || 0) + '" class="w-full h-full object-cover group-hover:scale-105 transition duration-300">'
                        : '<div class="w-full h-full flex items-center justify-center text-cyan-400 text-3xl">🎾</div>') +
                    '<div class="absolute inset-0 bg-gradient-to-t from-[#07151f]/90 via-transparent to-[#07151f]/40"></div>' +
                    '<div class="absolute top-2 left-2 flex items-center gap-1.5">' +
                        '<span class="px-2 py-0.5 text-[11px] font-bold rounded-md bg-amber-400 text-slate-950">#' + (idx + 1) + '</span>' +
                        '<span class="px-2 py-0.5 text-[11px] font-medium rounded-md bg-black/60 text-white backdrop-blur-sm">精彩度 ' + Math.round(h.score || 0) + '</span>' +
                    '</div>' +
                    '<div class="absolute top-2 right-2">' + scoreBadge + '</div>' +
                    '<div class="absolute bottom-2 left-2.5 right-2.5 flex items-end justify-between text-white">' +
                        '<div class="min-w-0">' +
                            '<div class="text-xs font-semibold truncate">' + escTopic(h.title || ('高光 #' + (idx + 1))) + '</div>' +
                            '<div class="text-[11px] text-cyan-200/90 font-mono mt-0.5">' + fmtSecClock(h.start_sec) + ' → ' + fmtSecClock(h.end_sec) + ' · ' + (h.duration_sec || 0).toFixed(1) + 's</div>' +
                        '</div>' +
                        '<div class="shrink-0 w-8 h-8 rounded-full bg-cyan-400 text-slate-950 flex items-center justify-center shadow group-hover:scale-110 transition text-xs font-bold">🧬</div>' +
                    '</div>' +
                '</div>' +
                '<div class="p-3 flex-1 flex flex-col">' +
                    '<div class="flex flex-wrap items-center gap-1.5 text-[11px] text-gray-500">' +
                        (h.hit_count ? '<span class="bg-gray-100 px-1.5 py-0.5 rounded">🎾 ' + h.hit_count + '拍</span>' : '') +
                        (h.avg_tempo ? '<span class="bg-gray-100 px-1.5 py-0.5 rounded">⚡ ' + h.avg_tempo.toFixed(2) + '拍/秒</span>' : '') +
                        '<span class="bg-gray-100 px-1.5 py-0.5 rounded">' + escTopic(SHOT_TYPE_LABELS[h.shot_type] || h.shot_type || '自动') + '</span>' +
                    '</div>' +
                    (statusBadges ? '<div class="flex flex-wrap gap-1 mt-2">' + statusBadges + '</div>' : '') +
                    '<div class="mt-3 pt-2.5 border-t border-gray-100 flex items-center gap-2">' +
                        '<button data-open-studio="' + h.id + '" class="flex-1 px-3 py-1.5 text-xs font-semibold rounded-lg bg-gradient-to-r from-slate-900 to-cyan-900 text-cyan-300 hover:from-slate-800 hover:to-cyan-800 transition shadow-sm">🧬 动作分析工作台</button>' +
                        '<button data-del-hl="' + h.id + '" class="px-2.5 py-1.5 text-xs text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition" title="删除此高光">🗑️</button>' +
                    '</div>' +
                '</div>' +
            '</div>';
        }).join('');

        view.innerHTML = '<div class="max-w-5xl mx-auto pb-12">' +
            '<div class="flex items-center justify-between mb-4">' +
                '<a href="#/topic/tennis-videos" class="text-cyan-700 hover:underline text-sm font-medium">← 返回网球视频列表</a>' +
                '<div class="flex items-center gap-2 text-xs">' +
                    '<button id="tv_open_local" class="px-3 py-1.5 bg-white border border-gray-200 rounded-lg hover:bg-gray-50">▶️ 本地播放原片</button>' +
                    '<button id="tv_edit" class="px-3 py-1.5 bg-white border border-gray-200 rounded-lg hover:bg-gray-50">✏️ 编辑</button>' +
                    '<button id="tv_delete" class="px-3 py-1.5 bg-white border border-red-200 text-red-500 rounded-lg hover:bg-red-50">🗑️ 删除</button>' +
                '</div>' +
            '</div>' +

            // 头部信息 + 4步流水线导航
            '<div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-5 mb-5">' +
                '<div class="flex flex-wrap items-start justify-between gap-3">' +
                    '<div>' +
                        '<h1 class="text-xl font-bold text-gray-800">' + escTopic(v.title) + '</h1>' +
                        '<div class="text-sm text-gray-500 mt-1 flex flex-wrap gap-x-3 gap-y-0.5">' +
                            '<span>📅 ' + dateStr + '</span>' +
                            (v.partner ? '<span>🧑 ' + escTopic(v.partner) + '</span>' : '') +
                            (v.court ? '<span>📍 ' + escTopic(v.court) + '</span>' : '') +
                            (v.fps ? '<span>🎞️ ' + v.fps + ' FPS</span>' : '') +
                            (v.codec ? '<span>📦 ' + escTopic(v.codec.toUpperCase()) + '</span>' : '') +
                        '</div>' +
                        '<div class="text-xs text-gray-400 mt-1">原片：' + fmtSize(v.original_size) + ' · ' + fmtDuration(v.original_duration) + ' · <span class="font-mono">' + escTopic(v.original_path) + '</span></div>' +
                    '</div>' +
                    '<div class="flex items-center gap-1.5 text-[11px]">' +
                        '<span class="px-2.5 py-1 rounded-full ' + (v.original_size ? 'bg-emerald-50 text-emerald-700' : 'bg-gray-100 text-gray-400') + '">1. 原片直读</span>' +
                        '<span class="text-gray-300">→</span>' +
                        '<span class="px-2.5 py-1 rounded-full ' + (hasCut ? 'bg-emerald-50 text-emerald-700' : 'bg-gray-100 text-gray-400') + '">2. 有效剪辑</span>' +
                        '<span class="text-gray-300">→</span>' +
                        '<span class="px-2.5 py-1 rounded-full ' + (highlights.length ? 'bg-amber-50 text-amber-700' : 'bg-gray-100 text-gray-400') + '">3. 精华高光 (' + highlights.length + ')</span>' +
                        '<span class="text-gray-300">→</span>' +
                        '<span class="px-2.5 py-1 rounded-full ' + (analyzedCount ? 'bg-cyan-50 text-cyan-800 font-semibold' : 'bg-gray-100 text-gray-400') + '">4. 动作诊断 (' + analyzedCount + ')</span>' +
                    '</div>' +
                '</div>' +
                (v.notes ? '<div class="text-sm text-gray-600 mt-3 p-3 bg-gray-50 rounded-lg">' + escTopic(v.notes) + '</div>' : '') +

                // 原始视频播放器
                '<div class="mt-4">' +
                    (v.original_size === 0
                        ? '<div class="p-4 rounded-lg bg-yellow-50 border border-yellow-200 text-sm text-yellow-700">⚠️ 未能读取该原视频文件（文件已移动或路径错误）。请点右上角「编辑」修正本地路径。</div>'
                        : (originalPlayable
                            ? '<video id="tv_video_original" controls class="w-full rounded-xl bg-black max-h-[460px]" preload="metadata" src="/api/tennis/video-library/' + v.id + '/play"></video>'
                            : '<div id="tv_proxy_original"><div class="text-center text-gray-400 py-6 text-xs">检查浏览器预览状态...</div></div>')) +
                '</div>' +
                timelineHTML +
            '</div>' +

            // Stage 2: 智能剪辑有效视频
            '<div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-5 mb-5">' +
                '<div class="flex flex-wrap items-center justify-between gap-2 mb-3">' +
                    '<div>' +
                        '<h2 class="font-bold text-gray-800 text-base">🔪 Step 1 · 剪辑有效视频（自动剔除捡球与休息）</h2>' +
                        '<div class="text-xs text-gray-400 mt-0.5">采用网球击球高频瞬态检测 + 空间分块球员运动追踪，比旧版固定阈值精准得多</div>' +
                    '</div>' +
                    (smartProcessing
                        ? '<span class="text-cyan-600 text-sm font-medium">🔄 正在智能剪辑...</span>'
                        : processing
                            ? '<span class="text-gray-400 text-xs">等待其他任务完成</span>'
                            : '<button id="tv_cut" class="px-4 py-2 text-sm bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition shadow-sm font-medium">🚀 ' + (hasCut ? '调整参数重剪' : '开始智能剪辑') + '</button>') +
                '</div>' +

                (smartProcessing ? '<div class="bg-cyan-50 rounded-xl p-4 border border-cyan-100 mb-3">' +
                    '<div class="text-sm text-cyan-800 font-medium" id="tv_job_step">' + escTopic(processing.step || '分析处理中...') + '</div>' +
                    '<div class="mt-2 h-2 bg-cyan-200 rounded-full overflow-hidden"><div id="tv_job_bar" class="h-full bg-cyan-600 transition-all" style="width:' + (processing.progress || 0) + '%"></div></div>' +
                    '<div class="text-xs text-cyan-600 mt-1" id="tv_job_pct">' + (processing.progress || 0) + '%</div>' +
                '</div>' : '') +

                (hasCut
                    ? '<div class="bg-emerald-50/70 rounded-xl p-4 border border-emerald-100">' +
                        '<div class="flex flex-wrap items-center justify-between gap-2 mb-2.5">' +
                            '<div class="font-semibold text-emerald-800 text-sm">✅ 有效打球剪辑版' + (cutRanges.length ? '（共 ' + cutRanges.length + ' 段有效回合）' : '') + '</div>' +
                            '<div class="text-xs text-emerald-700 font-medium">原 ' + fmtDuration(v.original_duration) + ' → ' + fmtDuration(v.cut_duration) +
                                '（精简 ' + (v.original_duration ? Math.max(0, Math.round((1 - v.cut_duration / v.original_duration) * 100)) : 0) + '% · ' + fmtSize(v.cut_size) + '）</div>' +
                        '</div>' +
                        (cutPlayable
                            ? '<video id="tv_video_cut" controls class="w-full rounded-xl bg-black max-h-[440px]" preload="metadata" src="/api/media/stored/' + tvUrlEncode(v.cut_path) + '"></video>'
                            : '<div id="tv_proxy_cut"><div class="text-center text-gray-400 py-6 text-xs">检查预览状态...</div></div>') +
                        '<div class="mt-2.5 flex flex-wrap items-center gap-2">' +
                            '<button id="tv_open_cut" class="px-3 py-1.5 text-xs bg-white border border-gray-200 rounded-lg hover:bg-gray-50">▶️ 本地播放器打开</button>' +
                            '<button id="tv_redocut" class="px-3 py-1.5 text-xs bg-white border border-gray-200 rounded-lg hover:bg-gray-50">⚙️ 调整参数/区间重剪</button>' +
                            '<span class="text-[11px] text-gray-400 font-mono truncate ml-auto">' + escTopic(v.cut_abs_path || v.cut_path) + '</span>' +
                        '</div>' +
                    '</div>'
                    : (!smartProcessing ? '<div class="bg-gray-50 rounded-xl p-6 text-center text-gray-400 text-sm border border-dashed border-gray-200">点击右上角「开始智能剪辑」，自动去掉捡球与休息时间，输出紧凑有效打球视频</div>' : '')) +
            '</div>' +

            // Stage 3: 精华高光时刻 + 动作分析入口
            '<div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-5">' +
                '<div class="flex flex-wrap items-center justify-between gap-2 mb-3">' +
                    '<div>' +
                        '<h2 class="font-bold text-gray-800 text-base">⭐ Step 2 & 3 · 精华高光提炼 & 动作深度分析</h2>' +
                        '<div class="text-xs text-gray-400 mt-0.5">按回合拍数、击球爆发度与节奏自动精选高光，或手动切取任意一记击球进入 <b class="text-cyan-700">Court Kinetics 动作分析工作台</b></div>' +
                    '</div>' +
                    '<div class="flex items-center gap-2">' +
                        '<button id="tv_custom_hl" class="px-3.5 py-2 text-xs font-medium bg-white border border-gray-200 text-gray-700 rounded-lg hover:bg-gray-50 transition">✂️ 手动切取片段</button>' +
                        (hlProcessing
                            ? '<span class="text-amber-600 text-sm font-medium">🔄 正在提炼高光...</span>'
                            : processing
                                ? '<span class="text-gray-400 text-xs">等待剪辑完成</span>'
                                : '<button id="tv_highlights" class="px-4 py-2 text-xs font-semibold bg-amber-500 text-white rounded-lg hover:bg-amber-600 transition shadow-sm">✨ ' + (highlights.length ? '重新智能提炼高光' : '智能提炼精华高光') + '</button>') +
                    '</div>' +
                '</div>' +

                (hlProcessing ? '<div class="bg-amber-50 rounded-xl p-4 border border-amber-100 mb-4">' +
                    '<div class="text-sm text-amber-800 font-medium" id="tv_job_step">' + escTopic(processing.step || '正在精选高光回合...') + '</div>' +
                    '<div class="mt-2 h-2 bg-amber-200 rounded-full overflow-hidden"><div id="tv_job_bar" class="h-full bg-amber-500 transition-all" style="width:' + (processing.progress || 0) + '%"></div></div>' +
                    '<div class="text-xs text-amber-600 mt-1" id="tv_job_pct">' + (processing.progress || 0) + '%</div>' +
                '</div>' : '') +

                (highlights.length
                    ? '<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mb-5">' + hlCards + '</div>'
                    : (!hlProcessing ? '<div class="bg-amber-50/40 rounded-xl p-8 text-center border border-dashed border-amber-200 mb-4">' +
                        '<div class="text-2xl mb-1.5">✨</div>' +
                        '<div class="text-sm text-amber-800 font-medium">点击「智能提炼精华高光」自动挑出最精彩的回合，或「手动切取片段」指定任意几秒动作</div>' +
                        '<div class="text-xs text-amber-600/80 mt-1">每个高光都会生成独立的 H.264 帧精准短片，可直接进行 33 点骨架追踪、动力链拆解与教练诊断</div>' +
                    '</div>' : '')) +

                (hasHighlights
                    ? '<details class="rounded-xl border border-amber-100 bg-amber-50/40 p-3.5">' +
                        '<summary class="cursor-pointer text-xs font-semibold text-amber-800 flex items-center justify-between">' +
                            '<span>🎬 展开观看：全部自动高光合集（总长 ' + fmtDuration(v.highlights_duration) + '）</span>' +
                            '<span class="text-[11px] text-amber-600 font-normal">点击展开/收起</span>' +
                        '</summary>' +
                        '<div class="mt-3">' +
                            '<video controls class="w-full rounded-lg bg-black max-h-[420px]" preload="metadata" src="/api/media/stored/' + tvUrlEncode(v.highlights_path) + '"></video>' +
                            '<div class="mt-2 flex items-center gap-2">' +
                                '<button id="tv_open_highlights" class="px-3 py-1.5 text-xs bg-white border border-amber-200 rounded-lg hover:bg-amber-100">▶️ 本地播放合集</button>' +
                                '<span class="text-[11px] text-amber-700/70 font-mono truncate">' + escTopic(v.highlights_abs_path || v.highlights_path) + '</span>' +
                            '</div>' +
                        '</div>' +
                    '</details>'
                    : '') +
            '</div>' +
        '</div>';

        // 绑定事件
        $('#tv_edit')?.addEventListener('click', () => showTennisVideoEditor(v));
        $('#tv_open_local')?.addEventListener('click', async () => {
            try { await api('POST', '/api/tennis/video-library/' + id + '/open-local?kind=original', {}); } catch (e) { alert('打开失败: ' + e.message); }
        });
        $('#tv_open_cut')?.addEventListener('click', async () => {
            try { await api('POST', '/api/tennis/video-library/' + id + '/open-local?kind=cut', {}); } catch (e) { alert('打开失败: ' + e.message); }
        });
        $('#tv_open_highlights')?.addEventListener('click', async () => {
            try { await api('POST', '/api/tennis/video-library/' + id + '/open-local?kind=highlights', {}); } catch (e) { alert('打开失败: ' + e.message); }
        });
        $('#tv_delete')?.addEventListener('click', async () => {
            if (!confirm('确定删除这条记录？只删除数据库记录与高光分析，原视频文件不会被删除。')) return;
            await api('DELETE', '/api/tennis/video-library/' + id);
            location.hash = '#/topic/tennis-videos';
        });
        $('#tv_cut')?.addEventListener('click', () => showSmartCutDialog(v, analysis));
        $('#tv_redocut')?.addEventListener('click', () => showSmartCutDialog(v, analysis));
        $('#tv_highlights')?.addEventListener('click', () => showHighlightsDialog(v));
        $('#tv_custom_hl')?.addEventListener('click', () => showCustomHighlightDialog(v));

        if ($('#tv_proxy_original')) initProxyBox($('#tv_proxy_original'), v.id, 'original');
        if ($('#tv_proxy_cut')) initProxyBox($('#tv_proxy_cut'), v.id, 'cut');

        // 点击热力图或回合跳转原片
        const seekOrig = sec => {
            const vid = $('#tv_video_original');
            if (!vid) return;
            vid.currentTime = Math.max(0, Number(sec) || 0);
            vid.play().catch(() => {});
            vid.scrollIntoView({ behavior: 'smooth', block: 'center' });
        };
        $$('[data-seek-orig]').forEach(el => el.addEventListener('click', () => seekOrig(el.dataset.seekOrig)));
        $$('[data-rally-seek]').forEach(el => el.addEventListener('click', () => seekOrig(el.dataset.rallySeek)));

        // 打开动作分析工作台 / 删除单个高光
        $$('[data-open-studio]').forEach(el => {
            el.addEventListener('click', e => {
                e.stopPropagation();
                openHighlightStudio(v, parseInt(el.dataset.openStudio, 10));
            });
        });
        $$('[data-del-hl]').forEach(el => {
            el.addEventListener('click', async e => {
                e.stopPropagation();
                if (!confirm('确定删除这个高光片段及其动作分析报告？')) return;
                await api('DELETE', '/api/tennis/video-library/' + id + '/highlights/' + el.dataset.delHl);
                renderTennisVideoDetail(id);
            });
        });

        // 任务进度轮询
        if (processing) {
            _tvPoller = setInterval(async () => {
                try {
                    const d2 = await api('GET', '/api/tennis/video-library/' + id);
                    const latest = d2.jobs && d2.jobs[0];
                    if (!latest || (latest.state !== 'processing' && latest.state !== 'pending')) {
                        clearInterval(_tvPoller);
                        _tvPoller = null;
                        renderTennisVideoDetail(id);
                    } else {
                        const bar = $('#tv_job_bar');
                        const step = $('#tv_job_step');
                        const pct = $('#tv_job_pct');
                        if (bar) bar.style.width = (latest.progress || 0) + '%';
                        if (step) step.textContent = latest.step || '处理中...';
                        if (pct) pct.textContent = (latest.progress || 0) + '%';
                    }
                } catch (e) {
                    clearInterval(_tvPoller);
                    _tvPoller = null;
                }
            }, 1800);
        }
    } catch (err) {
        view.innerHTML = '<div class="text-center text-red-400 py-20">加载失败: ' + escTopic(err && err.message ? err.message : String(err)) + '</div>';
    }
}

// ============ 4. 智能剪辑 / 高光提炼 / 手动切片弹窗 ============

function showSmartCutDialog(v, analysis) {
    const needH264Default = !tennisCodecPlayable(v.codec);
    const rallies = (analysis && Array.isArray(analysis.rallies)) ? analysis.rallies : [];
    const root = $('#modalRoot');
    root.innerHTML = '<div class="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4" data-sc>' +
        '<div class="bg-white rounded-2xl shadow-2xl w-[500px] max-w-[95vw] max-h-[90vh] overflow-y-auto p-5" onclick="event.stopPropagation()">' +
            '<h3 class="font-bold text-lg mb-1">🔪 智能剪辑有效视频</h3>' +
            '<div class="text-xs text-gray-400 mb-4">基于网球击球瞬态检测 + 空间分块运动分析，自动裁剪捡球与休息时间</div>' +
            '<div class="space-y-3">' +
                '<div class="grid grid-cols-2 gap-3">' +
                    '<div><label class="text-xs text-gray-500 mb-1 block">最短保留回合（秒）</label>' +
                        '<input id="sc_minkeep" type="number" min="2" max="60" value="4" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm"></div>' +
                    '<div><label class="text-xs text-gray-500 mb-1 block">相邻回合合并间隔（秒）</label>' +
                        '<input id="sc_mergegap" type="number" step="0.5" min="1" max="15" value="3.5" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm"></div>' +
                '</div>' +
                '<div class="grid grid-cols-2 gap-3">' +
                    '<div><label class="text-xs text-gray-500 mb-1 block">最少击球拍数过滤</label>' +
                        '<select id="sc_minhits" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm">' +
                            '<option value="0" selected>全部有效回合（含发球）</option>' +
                            '<option value="2">至少 2 拍（滤掉发球失误）</option>' +
                            '<option value="3">至少 3 拍（仅保留多拍对抗）</option>' +
                        '</select></div>' +
                    '<div><label class="text-xs text-gray-500 mb-1 block">静音兜底阈值 (dB)</label>' +
                        '<input id="sc_db" type="number" value="-30" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm"></div>' +
                '</div>' +
                '<label class="flex items-center gap-2 text-xs text-gray-700 pt-1">' +
                    '<input id="sc_motion" type="checkbox" checked class="rounded"> 启用空间分块球员运动追踪（剔除原地站立/捡球）</label>' +
                '<label class="flex items-center gap-2 text-xs text-gray-700">' +
                    '<input id="sc_h264" type="checkbox" ' + (needH264Default ? 'checked' : '') + ' class="rounded"> 输出 H.264 帧精准兼容版（浏览器直接播、无黑屏跳帧，稍耗时）</label>' +
                '<label class="flex items-center gap-2 text-xs text-gray-500">' +
                    '<input id="sc_force" type="checkbox" class="rounded"> 忽略分析缓存，重新扫描原片音轨与画面</label>' +
                (rallies.length ? '<div class="pt-2 border-t border-gray-100">' +
                    '<div class="text-xs font-medium text-gray-600 mb-1.5">已缓存 ' + rallies.length + ' 个识别回合（本次调整参数将直接复用缓存，秒速重剪！）</div>' +
                '</div>' : '') +
            '</div>' +
            '<div class="flex justify-end gap-2 mt-5">' +
                '<button id="sc_cancel" class="px-4 py-2 text-sm border border-gray-200 rounded-lg hover:bg-gray-50">取消</button>' +
                '<button id="sc_ok" class="px-4 py-2 text-sm bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 font-medium">🚀 开始智能剪辑</button>' +
            '</div>' +
        '</div>' +
    '</div>';
    const close = () => { root.innerHTML = ''; };
    const bd = root.querySelector('[data-sc]');
    if (bd) bd.onclick = e => { if (e.target === bd) close(); };
    $('#sc_cancel').onclick = close;
    $('#sc_ok').onclick = async () => {
        const body = {
            min_keep_sec: parseInt($('#sc_minkeep').value, 10) || 4,
            merge_gap_sec: parseFloat($('#sc_mergegap').value) || 3.5,
            min_hits: parseInt($('#sc_minhits').value, 10) || 0,
            silence_threshold_db: parseInt($('#sc_db').value, 10) || -30,
            use_motion: $('#sc_motion').checked,
            reencode_h264: $('#sc_h264').checked,
            force_reanalyze: $('#sc_force').checked,
        };
        try {
            await api('POST', '/api/tennis/video-library/' + v.id + '/smart-cut', body);
            close();
            renderTennisVideoDetail(v.id);
        } catch (err) {
            alert('启动剪辑失败: ' + (err && err.message ? err.message : err));
        }
    };
}

function showHighlightsDialog(v) {
    const root = $('#modalRoot');
    root.innerHTML = '<div class="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4" data-hlm>' +
        '<div class="bg-white rounded-2xl shadow-2xl w-[460px] max-w-[95vw] p-5" onclick="event.stopPropagation()">' +
            '<h3 class="font-bold text-lg mb-1">✨ 智能提炼精华高光</h3>' +
            '<div class="text-xs text-gray-400 mb-4">按回合拍数、击球爆发度与节奏自动挑选精华片段，每段单独生成可逐帧慢放的高清 H.264 短片（已有手动切片会保留）。</div>' +
            '<div class="space-y-3">' +
                '<div><label class="text-xs text-gray-500 mb-1 block">提炼高光数量（1~10 段）</label>' +
                    '<input id="hl_max" type="number" min="1" max="10" value="5" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm"></div>' +
                '<div><label class="text-xs text-gray-500 mb-1 block">最少拍数要求</label>' +
                    '<select id="hl_minhits" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm">' +
                        '<option value="0">自动综合评分（不限拍数）</option>' +
                        '<option value="2" selected>至少 2 拍（推荐：完整发接或对抗）</option>' +
                        '<option value="4">至少 4 拍（仅精选多拍拉锯）</option>' +
                    '</select></div>' +
                '<label class="flex items-center gap-2 text-xs text-gray-500">' +
                    '<input id="hl_force" type="checkbox" class="rounded"> 重新扫描原片音轨与运动（默认复用缓存）</label>' +
            '</div>' +
            '<div class="flex justify-end gap-2 mt-5">' +
                '<button id="hl_cancel" class="px-4 py-2 text-sm border border-gray-200 rounded-lg hover:bg-gray-50">取消</button>' +
                '<button id="hl_ok" class="px-4 py-2 text-sm bg-amber-500 text-white rounded-lg hover:bg-amber-600 font-medium">✨ 开始提炼</button>' +
            '</div>' +
        '</div>' +
    '</div>';
    const close = () => { root.innerHTML = ''; };
    const bd = root.querySelector('[data-hlm]');
    if (bd) bd.onclick = e => { if (e.target === bd) close(); };
    $('#hl_cancel').onclick = close;
    $('#hl_ok').onclick = async () => {
        try {
            await api('POST', '/api/tennis/video-library/' + v.id + '/highlights', {
                max_clips: parseInt($('#hl_max').value, 10) || 5,
                min_hits: parseInt($('#hl_minhits').value, 10) || 0,
                force_reanalyze: $('#hl_force').checked,
            });
            close();
            renderTennisVideoDetail(v.id);
        } catch (err) {
            alert('启动高光提炼失败: ' + (err && err.message ? err.message : err));
        }
    };
}

function showCustomHighlightDialog(v) {
    const vidEl = $('#tv_video_original');
    const curSec = vidEl && !isNaN(vidEl.currentTime) ? vidEl.currentTime : 0;
    const totalSec = (v.original_duration || 0) / 1000 || 60;
    const defStart = Math.max(0, Number((curSec - 2.5).toFixed(1)));
    const defEnd = Math.min(totalSec, Number((defStart + 6.0).toFixed(1)));

    const root = $('#modalRoot');
    root.innerHTML = '<div class="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4" data-chl>' +
        '<div class="bg-white rounded-2xl shadow-2xl w-[480px] max-w-[95vw] p-5" onclick="event.stopPropagation()">' +
            '<h3 class="font-bold text-lg mb-1">✂️ 手动切取高光片段</h3>' +
            '<div class="text-xs text-gray-400 mb-4">指定原片任意起止时间（如某一记正手、发球或精彩回合），即时生成独立短片并进入动作分析。</div>' +
            '<div class="space-y-3">' +
                '<div><label class="text-xs text-gray-500 mb-1 block">片段标题</label>' +
                    '<input id="chl_title" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm" placeholder="例如：底线正手上旋击球"></div>' +
                '<div class="grid grid-cols-2 gap-3">' +
                    '<div><label class="text-xs text-gray-500 mb-1 block">开始时间（秒）</label>' +
                        '<input id="chl_start" type="number" step="0.1" min="0" value="' + defStart + '" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm font-mono"></div>' +
                    '<div><label class="text-xs text-gray-500 mb-1 block">结束时间（秒）</label>' +
                        '<input id="chl_end" type="number" step="0.1" min="0.5" value="' + defEnd + '" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm font-mono"></div>' +
                '</div>' +
                '<div class="grid grid-cols-2 gap-3">' +
                    '<div><label class="text-xs text-gray-500 mb-1 block">击球类型</label>' +
                        '<select id="chl_shot" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm">' +
                            Object.keys(SHOT_TYPE_LABELS).map(k => '<option value="' + k + '">' + SHOT_TYPE_LABELS[k] + '</option>').join('') +
                        '</select></div>' +
                    '<div><label class="text-xs text-gray-500 mb-1 block">持拍手</label>' +
                        '<select id="chl_hand" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm">' +
                            '<option value="right">右手持拍</option><option value="left">左手持拍</option>' +
                        '</select></div>' +
                '</div>' +
            '</div>' +
            '<div class="flex justify-end gap-2 mt-5">' +
                '<button id="chl_cancel" class="px-4 py-2 text-sm border border-gray-200 rounded-lg hover:bg-gray-50">取消</button>' +
                '<button id="chl_ok" class="px-4 py-2 text-sm bg-slate-900 text-cyan-300 rounded-lg hover:bg-slate-800 font-medium">✂️ 切取并分析</button>' +
            '</div>' +
        '</div>' +
    '</div>';
    const close = () => { root.innerHTML = ''; };
    const bd = root.querySelector('[data-chl]');
    if (bd) bd.onclick = e => { if (e.target === bd) close(); };
    $('#chl_cancel').onclick = close;
    $('#chl_ok').onclick = async () => {
        const btn = $('#chl_ok');
        btn.disabled = true;
        btn.textContent = '剪辑中...';
        try {
            const hl = await api('POST', '/api/tennis/video-library/' + v.id + '/highlights/custom', {
                title: $('#chl_title').value.trim(),
                start_sec: parseFloat($('#chl_start').value) || 0,
                end_sec: parseFloat($('#chl_end').value) || 5,
                shot_type: $('#chl_shot').value,
                handedness: $('#chl_hand').value,
            });
            close();
            await renderTennisVideoDetail(v.id);
            if (hl && hl.id) openHighlightStudio(v, hl.id);
        } catch (err) {
            btn.disabled = false;
            btn.textContent = '✂️ 切取并分析';
            alert('切取失败: ' + (err && err.message ? err.message : err));
        }
    };
}

// ============================================================================
// 5. COURT KINETICS · 高光动作生物力学与教练分析工作台
// ============================================================================

let _mpLandmarkerPromise = null;

async function loadMediaPipePose(onProgress) {
    if (_mpLandmarkerPromise) return _mpLandmarkerPromise;
    _mpLandmarkerPromise = (async () => {
        if (onProgress) onProgress('正在加载本地 MediaPipe 骨架引擎（首次使用会自动缓存到本地）...');
        const vision = await import('/api/tennis/pose-assets/vision_bundle.mjs');
        const fileset = await vision.FilesetResolver.forVisionTasks('/api/tennis/pose-assets/wasm');
        if (onProgress) onProgress('正在初始化 33 关键点全身姿态模型...');
        let modelPath = '/api/tennis/pose-assets/pose_landmarker_full.task';
        try {
            return await vision.PoseLandmarker.createFromOptions(fileset, {
                baseOptions: { modelAssetPath: modelPath, delegate: 'GPU' },
                runningMode: 'IMAGE',
                numPoses: 2,
                minPoseDetectionConfidence: 0.4,
                minPosePresenceConfidence: 0.4,
                minTrackingConfidence: 0.4,
            });
        } catch (gpuErr) {
            console.warn('[CourtKinetics] GPU delegate failed, falling back to CPU:', gpuErr);
            return await vision.PoseLandmarker.createFromOptions(fileset, {
                baseOptions: { modelAssetPath: modelPath, delegate: 'CPU' },
                runningMode: 'IMAGE',
                numPoses: 2,
                minPoseDetectionConfidence: 0.4,
                minPosePresenceConfidence: 0.4,
                minTrackingConfidence: 0.4,
            });
        }
    })().catch(err => {
        _mpLandmarkerPromise = null;
        throw err;
    });
    return _mpLandmarkerPromise;
}

// 2D 几何角度工具（修正宽高比，避免 16:9 / 9:16 归一化坐标导致角度畸变）
function ckAngleDeg(a, b, c, aspect) {
    if (!a || !b || !c) return null;
    const ax = (a.x - b.x) * aspect, ay = a.y - b.y;
    const cx = (c.x - b.x) * aspect, cy = c.y - b.y;
    const magA = Math.hypot(ax, ay);
    const magC = Math.hypot(cx, cy);
    if (magA < 1e-4 || magC < 1e-4) return null;
    const cos = Math.max(-1, Math.min(1, (ax * cx + ay * cy) / (magA * magC)));
    return Math.round(Math.acos(cos) * 180 / Math.PI);
}

function ckDist(a, b, aspect) {
    if (!a || !b) return 0;
    return Math.hypot((a.x - b.x) * aspect, a.y - b.y);
}

// 从多人体候选骨架中稳定锁定主视球员（前景最大人体 + 与上一帧髋心连续性）
function pickPrimaryPose(poses, prevHip) {
    if (!poses || !poses.length) return null;
    if (poses.length === 1) return poses[0];
    let best = poses[0], bestScore = -1e9;
    for (const lm of poses) {
        const lHip = lm[23], rHip = lm[24], lSh = lm[11], rSh = lm[12], lAnk = lm[27], rAnk = lm[28];
        if (!lHip || !rHip || !lSh || !rSh) continue;
        const hipX = (lHip.x + rHip.x) / 2, hipY = (lHip.y + rHip.y) / 2;
        const shY = (lSh.y + rSh.y) / 2;
        const ankY = lAnk && rAnk ? (lAnk.y + rAnk.y) / 2 : hipY + Math.abs(hipY - shY);
        const bodyH = Math.abs(ankY - shY);
        // 前景球员更大且靠近画面中下方
        let score = bodyH * 4.0 + hipY * 0.6;
        if (prevHip) {
            const jump = Math.hypot(hipX - prevHip.x, hipY - prevHip.y);
            score -= jump * 3.5;
        }
        if (score > bestScore) {
            bestScore = score;
            best = lm;
        }
    }
    return best;
}

// 压缩骨架点位（保留精度 4 位小数，减小存库体积）
function compactLandmarks(lm) {
    return lm.map(p => ({
        x: Math.round(p.x * 10000) / 10000,
        y: Math.round(p.y * 10000) / 10000,
        v: Math.round((p.visibility != null ? p.visibility : 1) * 100) / 100,
    }));
}

// 生物力学核心分析：从逐帧 33 点骨架计算真实关节角、动力链时序、5 阶段关键帧与教练诊断报告
function computeBiomechanicsAndDiagnosis(poseFrames, meta) {
    const aspect = meta.aspect || (16 / 9);
    const fps = meta.fps || 30;
    const isLeft = meta.handedness === 'left';
    const domSh = isLeft ? 11 : 12;
    const domEl = isLeft ? 13 : 14;
    const domWr = isLeft ? 15 : 16;
    const nonSh = isLeft ? 12 : 11;
    const nonEl = isLeft ? 14 : 13;
    const nonWr = isLeft ? 16 : 15;
    const loadHip = isLeft ? 23 : 24;
    const loadKnee = isLeft ? 25 : 26;
    const loadAnk = isLeft ? 27 : 28;
    const leadHip = isLeft ? 24 : 23;
    const leadKnee = isLeft ? 26 : 25;
    const leadAnk = isLeft ? 28 : 27;

    const valid = poseFrames.filter(f => f.lm && f.lm.length >= 29);
    if (valid.length < 5) return null;

    // 1. 逐帧提取生物力学特征
    const series = valid.map((f, i) => {
        const lm = f.lm;
        const hipMid = { x: (lm[23].x + lm[24].x) / 2, y: (lm[23].y + lm[24].y) / 2 };
        const shMid = { x: (lm[11].x + lm[12].x) / 2, y: (lm[11].y + lm[12].y) / 2 };
        const torsoH = Math.max(0.05, ckDist(shMid, hipMid, aspect));
        const rKnee = ckAngleDeg(lm[24], lm[26], lm[28], aspect);
        const lKnee = ckAngleDeg(lm[23], lm[25], lm[27], aspect);
        const loadKneeAng = ckAngleDeg(lm[loadHip], lm[loadKnee], lm[loadAnk], aspect);
        const leadKneeAng = ckAngleDeg(lm[leadHip], lm[leadKnee], lm[leadAnk], aspect);
        const domElbowAng = ckAngleDeg(lm[domSh], lm[domEl], lm[domWr], aspect);
        const shWidth = ckDist(lm[11], lm[12], aspect) / torsoH;
        const hipWidth = ckDist(lm[23], lm[24], aspect) / torsoH;
        const shTilt = Math.round(Math.atan2(lm[12].y - lm[11].y, (lm[12].x - lm[11].x) * aspect) * 180 / Math.PI);
        const wrRelY = (shMid.y - lm[domWr].y) / torsoH; // 正值表示手腕高于肩部
        const wrRelX = (lm[domWr].x - hipMid.x) * aspect / torsoH;
        return {
            i,
            t: f.t,
            frameNo: Math.round(f.t * fps),
            torsoH,
            hipY: hipMid.y,
            headX: lm[0] ? lm[0].x : shMid.x,
            headY: lm[0] ? lm[0].y : shMid.y,
            rKnee, lKnee, loadKneeAng, leadKneeAng, domElbowAng,
            shWidth: Math.round(shWidth * 100) / 100,
            hipWidth: Math.round(hipWidth * 100) / 100,
            shTilt,
            wrRelY: Math.round(wrRelY * 100) / 100,
            wrRelX: Math.round(wrRelX * 100) / 100,
            wristSpeed: 0,
            kneeExtVel: 0,
            torsoRotVel: 0,
            swingElevationDeg: 0,
        };
    });

    // 2. 速度与导数（中心差分平滑）
    for (let i = 1; i < series.length - 1; i++) {
        const dt = Math.max(0.015, series[i + 1].t - series[i - 1].t);
        const prevLm = valid[i - 1].lm, nextLm = valid[i + 1].lm;
        const dx = (nextLm[domWr].x - prevLm[domWr].x) * aspect;
        const dy = nextLm[domWr].y - prevLm[domWr].y;
        const dist = Math.hypot(dx, dy);
        series[i].wristSpeed = Math.round((dist / series[i].torsoH / dt) * 100) / 100;
        series[i].swingElevationDeg = Math.round(Math.atan2(-dy, Math.abs(dx) + 1e-4) * 180 / Math.PI);
        if (series[i + 1].loadKneeAng != null && series[i - 1].loadKneeAng != null) {
            series[i].kneeExtVel = Math.round(((series[i + 1].loadKneeAng - series[i - 1].loadKneeAng) / dt) * 10) / 10;
        }
        series[i].torsoRotVel = Math.round((Math.abs(series[i + 1].shWidth - series[i - 1].shWidth) / dt) * 100) / 100;
    }

    // 3. 自动定位触球帧（若用户手动指定了 focusLocalSec，优先贴近其附近峰值；否则取全局手腕峰值速度帧）
    let impactIdx = Math.floor(series.length * 0.55);
    let maxWrSpeed = -1;
    const searchLo = Math.max(2, Math.floor(series.length * 0.15));
    const searchHi = Math.min(series.length - 3, Math.ceil(series.length * 0.88));
    for (let i = searchLo; i <= searchHi; i++) {
        let score = series[i].wristSpeed;
        if (meta.hintImpactLocalSec != null && meta.hintImpactLocalSec > 0) {
            const distT = Math.abs(series[i].t - meta.hintImpactLocalSec);
            if (distT < 0.7) score *= (1.45 - distT * 0.5);
        }
        if (score > maxWrSpeed) {
            maxWrSpeed = score;
            impactIdx = i;
        }
    }
    if (meta.manualImpactSec != null) {
        let bestD = 1e9;
        for (let i = 0; i < series.length; i++) {
            const d = Math.abs(series[i].t - meta.manualImpactSec);
            if (d < bestD) { bestD = d; impactIdx = i; }
        }
    }
    const impactS = series[impactIdx];

    // 4. 划分 5 大网球生物力学阶段关键帧
    // 01 屈膝蓄力（触球前 -0.9s ~ -0.25s 之间膝角最小帧）
    let loadIdx = Math.max(0, impactIdx - Math.max(4, Math.round(series.length * 0.32)));
    let minKneeVal = 999;
    for (let i = 0; i < impactIdx; i++) {
        const dt = impactS.t - series[i].t;
        if (dt >= 0.15 && dt <= 1.1 && series[i].loadKneeAng != null && series[i].loadKneeAng < minKneeVal) {
            minKneeVal = series[i].loadKneeAng;
            loadIdx = i;
        }
    }
    // 02 引拍蓄力（loadIdx 到 impactIdx 之间最靠后的蓄力转肩帧）
    let prepIdx = Math.min(impactIdx - 1, Math.max(loadIdx, Math.round(loadIdx + (impactIdx - loadIdx) * 0.42)));
    // 03 蹬伸转髋（loadIdx 到 impactIdx 之间膝角伸展速度或转体速度峰值帧）
    let driveIdx = Math.max(prepIdx, impactIdx - 2);
    let maxDrive = -1e9;
    for (let i = loadIdx; i < impactIdx; i++) {
        const driveScore = series[i].kneeExtVel * 0.6 + series[i].torsoRotVel * 45;
        if (driveScore > maxDrive) { maxDrive = driveScore; driveIdx = i; }
    }
    // 05 随挥收拍（触球后 +0.18s ~ +0.65s 手腕最高帧）
    let followIdx = Math.min(series.length - 1, impactIdx + Math.max(3, Math.round(series.length * 0.2)));
    let maxFollowWrY = -99;
    for (let i = impactIdx + 1; i < series.length; i++) {
        const dt = series[i].t - impactS.t;
        if (dt >= 0.12 && dt <= 0.75 && series[i].wrRelY > maxFollowWrY) {
            maxFollowWrY = series[i].wrRelY;
            followIdx = i;
        }
    }

    const loadS = series[loadIdx], prepS = series[prepIdx], driveS = series[driveIdx], followS = series[followIdx];

    // 5. 自动判断击球类型（若 shotType === 'auto'）
    let detectedShot = meta.shotType && meta.shotType !== 'auto' ? meta.shotType : 'forehand';
    if (!meta.shotType || meta.shotType === 'auto') {
        if (impactS.wrRelY > 0.75) {
            detectedShot = 'serve';
        } else {
            const lmImp = valid[impactIdx].lm;
            const wrGap = ckDist(lmImp[domWr], lmImp[nonWr], aspect) / impactS.torsoH;
            if (wrGap < 0.36) detectedShot = 'backhand_2h';
            else detectedShot = 'forehand';
        }
    }

    // 6. 汇总关键生物力学指标
    const kneeMin = loadS.loadKneeAng != null ? loadS.loadKneeAng : 150;
    const kneeAtImpact = impactS.loadKneeAng != null ? impactS.loadKneeAng : 168;
    const kneeExtDelta = Math.max(0, kneeAtImpact - kneeMin);
    const hipLiftPct = Math.round(((loadS.hipY - impactS.hipY) / loadS.torsoH) * 100);
    const elbowAtImpact = impactS.domElbowAng != null ? impactS.domElbowAng : 140;
    const peakWristSpeed = Math.round(impactS.wristSpeed * 100) / 100;
    const legToImpactMs = Math.round((impactS.t - driveS.t) * 1000);
    const loadToImpactMs = Math.round((impactS.t - loadS.t) * 1000);
    const followWrHeight = followS.wrRelY; // >0.05 代表高于肩部
    const headSway = Math.round((Math.abs(impactS.headX - loadS.headX) * aspect / loadS.torsoH) * 100);
    const swingUpDeg = impactS.swingElevationDeg;

    // 模拟球速与过网估算（严谨单机位二维速度映射情景区间）
    const speedMid = Math.round(Math.min(148, Math.max(62, 58 + peakWristSpeed * 14 + kneeExtDelta * 0.25)));
    const speedLow = Math.max(50, Math.round(speedMid * 0.83));
    const speedHigh = Math.min(175, Math.round(speedMid * 1.24));
    const netSpeed = Math.round(speedMid * 0.79);
    const netClearance = Math.round(Math.min(2.4, Math.max(0.95, 1.15 + Math.max(-5, Math.min(35, swingUpDeg)) * 0.022)) * 100) / 100;
    const flightSec = Math.round((21.5 / Math.max(15, (speedMid / 3.6) * 0.76)) * 100) / 100;
    const landingFromNet = Math.round(Math.min(11.6, Math.max(5.5, 6.2 + (speedMid - 60) * 0.068)) * 10) / 10;

    // 7. 五维评分与专家诊断规则（生成亮点、按优先级分级的不足、具体训练建议）
    let scoreLower = 72, scoreChain = 74, scorePrep = 76, scoreContact = 75, scoreFollow = 75;
    const strengths = [];
    const weaknesses = [];
    const suggestions = [];

    // 下肢蹬转评估
    if (kneeMin <= 142 && kneeExtDelta >= 18) {
        scoreLower = Math.min(96, 82 + Math.round((kneeExtDelta - 15) * 0.5));
        strengths.push({
            title: '下肢屈膝蓄力与蹬伸充分',
            detail: `支撑腿膝角由 ${kneeMin}° 充分蹬展至 ${kneeAtImpact}°（伸展幅度 +${kneeExtDelta}°，髋部上移约 ${Math.max(0, hipLiftPct)}% 躯干高），为击球提供了扎实的地面反作用力。`,
        });
    } else if (kneeMin > 152) {
        scoreLower = 56;
        weaknesses.push({
            priority: 'P0',
            title: '屈膝蓄力偏浅，重心过高',
            frame_index: loadIdx,
            time_sec: loadS.t,
            detail: `蓄力阶段支撑腿最小膝角约 ${kneeMin}°（理想区间 120°~142°），腿部几乎直立击球，无法借用地面蹬伸力量。`,
            impact: '击球容易变成“纯靠手臂抡”，面对低球/重球时稳定性差且容易拉伤肩肘。',
        });
        suggestions.push({
            title: '建立「先沉髋降重心、再引拍」的加载节奏',
            cue: '口诀：来球落地前，膝盖先沉下去两拳高度',
            steps: '在分腿垫步后主动屈膝加载至 130°~140°，感受后脚前脚掌踩实地面，触球瞬间由脚底向上蹬伸释放。',
            drill: '底线低重心喂球停顿练：屈膝保持 1 秒再蹬地击球，3 组 × 15 球。',
        });
    } else {
        scoreLower = 68;
        weaknesses.push({
            priority: 'P1',
            title: '下肢蹬伸释放幅度偏小',
            frame_index: driveIdx,
            time_sec: driveS.t,
            detail: `虽然有屈膝动作（${kneeMin}°），但向触球过渡时伸膝幅度仅 +${kneeExtDelta}°，重心向上前传导不够彻底。`,
            impact: '球质偏轻、上旋弧线不够饱满，深球压迫力不足。',
        });
        suggestions.push({
            title: '强化向上前方的蹬地释放',
            cue: '口诀：脚蹬地、髋顶出，重心跟着球走',
            steps: '击球前瞬间让后脚跟主动离地旋转，推动髋部向上前打开。',
            drill: '药球/空挥转髋蹬地练习：后脚蹬转带髋出球，3 组 × 12 次。',
        });
    }

    // 动力链传导评估
    if (legToImpactMs >= 50 && legToImpactMs <= 260 && peakWristSpeed >= 2.2) {
        scoreChain = Math.min(95, 80 + Math.round(peakWristSpeed * 3));
        strengths.push({
            title: '自下而上发力动力链顺序清晰',
            detail: `蹬转加速峰值早于触球约 ${legToImpactMs} ms，先启动下肢与髋躯干，再滞后鞭打释放持拍臂，能量传递高效。`,
        });
    } else if (legToImpactMs < 40) {
        scoreChain = 60;
        weaknesses.push({
            priority: 'P0',
            title: '动力链脱节：手臂抢先发力',
            frame_index: driveIdx,
            time_sec: driveS.t,
            detail: `下肢/转体峰值与触球间隔仅 ${legToImpactMs} ms，说明转髋尚未充分打开，手臂就提前挥出，缺少“拍头滞后（Lag）”效应。`,
            impact: '白白消耗体能却打不出穿透力，且容易导致手腕和小臂紧张。',
        });
        suggestions.push({
            title: '练习「髋先转、手腕放松滞后」的鞭打发力',
            cue: '口诀：先甩腰髋，拍头晚半拍再抽出来',
            steps: '引拍结束后放松握拍力度（10 分里保持 4~5 分），刻意先转髋带肩，让拍头自然掉拍滞后后再加速挥过击球区。',
            drill: '毛巾鞭打练习（甩响毛巾）+ 慢速多球体会拍头滞后，3 组 × 15 次。',
        });
    } else {
        scoreChain = 70;
        weaknesses.push({
            priority: 'P2',
            title: '蓄力到触球节奏偏慢，衔接略显停顿',
            frame_index: prepIdx,
            time_sec: prepS.t,
            detail: `从最低点蓄力到触球耗时 ${loadToImpactMs} ms，引拍到前挥过渡中存在轻微停顿，损失了一部分弹性势能。`,
            impact: '节奏偏慢时面对快球容易被动晚点。',
        });
        suggestions.push({
            title: '让引拍掉拍与前挥连成一条流畅弧线',
            cue: '口诀：引拍不停顿，画半圆顺势前挥',
            steps: '保持拍头持续运动，从最高点自然下坠形成小环，利用重力无缝切入前挥加速。',
            drill: '连续对墙/轻快节奏底线拉球，强调引拍幅度缩小 20%，加快衔接。',
        });
    }

    // 触球结构评估
    if (elbowAtImpact < 105 && detectedShot === 'forehand') {
        scoreContact = 61;
        weaknesses.push({
            priority: 'P0',
            title: '触球瞬间击球臂偏挤（“夹肘”现象）',
            frame_index: impactIdx,
            time_sec: impactS.t,
            detail: `触球定格帧持拍臂肘角约 ${elbowAtImpact}°，手肘离身体过近，导致挥拍半径被压缩。`,
            impact: '容易打到拍框或回球失控，限制击球力量并增加网球肘风险。',
        });
        suggestions.push({
            title: '留出击球空间，在身前充分释放手臂',
            cue: '口诀：迎前找点，在身体斜前方一臂外触球',
            steps: '预判来球后提前小碎步调整横向间距，保持身体与来球之间至少留出半拍到一拍距离，触球时手肘自然舒展在 125°~165°。',
            drill: '半场定点抛球练习：在斜前方放标志桶提醒击球点，3 组 × 20 球。',
        });
    } else if (elbowAtImpact >= 120 && elbowAtImpact <= 172) {
        scoreContact = 85;
        strengths.push({
            title: '触球手臂结构舒展合理',
            detail: `触球帧持拍臂肘角约 ${elbowAtImpact}°，击球空间充足、挥拍半径完整，便于稳定控球与发力。`,
        });
    } else {
        scoreContact = 74;
    }

    // 随挥与平衡评估
    if (followWrHeight >= 0.02) {
        scoreFollow = Math.min(94, 82 + Math.round(Math.min(12, followWrHeight * 25)));
        strengths.push({
            title: '随挥收拍完整，挥拍弧线充分',
            detail: `触球后持拍手充分向上挥出并收至肩部高度以上（相对肩高 +${Math.round(followWrHeight * 100)}% 躯干），有助于制造稳定上旋与安全过网弧线。`,
        });
    } else {
        scoreFollow = 62;
        weaknesses.push({
            priority: 'P1',
            title: '随挥截断，收拍高度偏低',
            frame_index: followIdx,
            time_sec: followS.t,
            detail: `触球后持拍手最高位置仍低于肩线（相对肩高 ${Math.round(followWrHeight * 100)}% 躯干），存在过早刹车/收手现象。`,
            impact: '击球旋转不足、球容易下网或出界，同时减速压力全压在手腕和前臂上。',
        });
        suggestions.push({
            title: '完整做完「由低到高」雨刷式随挥，拍头收到非持拍肩侧',
            cue: '口诀：穿过球、向上刷，手肘抬起托住拍颈',
            steps: '触球后不要急着收力，让球拍沿斜上方自然延伸，最后用非持拍手在左肩/右肩侧稳稳接住拍颈。',
            drill: '“接拍颈”约束练习：每一拍打完必须让非持拍手接到拍颈停顿 0.5 秒，3 组 × 15 球。',
        });
    }

    // 头部与重心稳定评估
    if (headSway > 26) {
        scorePrep = Math.max(58, scorePrep - 14);
        weaknesses.push({
            priority: 'P1',
            title: '触球前后头部与重心晃动偏大',
            frame_index: impactIdx,
            time_sec: impactS.t,
            detail: `蓄力至触球过程头部横向位移达 ${headSway}% 躯干高度，存在过早抬头看落点或重心后仰倾向。`,
            impact: '击球甜区命中率下降，容易出现非受迫性失误。',
        });
        suggestions.push({
            title: '保持「盯球定头」，触球后再转头看球路',
            cue: '口诀：头留在击球点，打完数半秒再抬头',
            steps: '触球瞬间视线牢牢锁在拍面与球接触的位置，保持脊柱中轴稳定，直到随挥过半再自然看向前场。',
            drill: '多球盯点训练：击球后刻意多看空击球点 0.3 秒，强化甜区手感。',
        });
    } else {
        scorePrep = 83;
        strengths.push({
            title: '击球瞬间中轴与头部控制较稳',
            detail: `从蓄力到触球头部横向偏移仅 ${headSway}% 躯干高，有利于提高甜区命中稳定性。`,
        });
    }

    if (weaknesses.length === 0) {
        weaknesses.push({
            priority: 'P2',
            title: '整体动作框架很扎实，可进一步冲击高强度实战极限',
            frame_index: impactIdx,
            time_sec: impactS.t,
            detail: '各项二维生物力学指标均落在合理区间，下一步可重点提升大范围跑动中的开放式平衡与拍头加速上限。',
            impact: '在高速对抗下保持同样动作完整度是迈向更高 NTRP 分级的关键。',
        });
    }
    if (suggestions.length === 0) {
        suggestions.push({
            title: '进阶强化：大范围移动中保持同等动作质量',
            cue: '口诀：早转肩、快到位、稳平衡',
            steps: '在底线大角度跑动中，保持目前这套屈膝蹬转与完整随挥，重点控制救球时的重心回位速度。',
            drill: '底线两点移动多球（正手斜线 + 侧身直线）3 组 × 12 球。',
        });
    }

    const overallScore = Math.round(scoreLower * 0.22 + scoreChain * 0.25 + scorePrep * 0.16 + scoreContact * 0.20 + scoreFollow * 0.17);
    const levelEst = overallScore >= 86 ? 'NTRP 4.0~4.5 高阶实战'
        : overallScore >= 76 ? 'NTRP 3.5~4.0 进阶稳定'
        : overallScore >= 66 ? 'NTRP 3.0~3.5 成长提升期'
        : 'NTRP 2.5~3.0 基础打磨期';

    const phases = [
        {
            stage: '01', name: '屈膝准备', key: 'load',
            frame_idx: loadIdx, time_sec: loadS.t, rel_ms: Math.round((loadS.t - impactS.t) * 1000),
            span_ms: Math.max(30, Math.round((prepS.t - loadS.t) * 1000)),
            highlight_group: 'legs',
            status: kneeMin <= 145 ? 'good' : (kneeMin <= 155 ? 'warn' : 'issue'),
            headline: `支撑腿膝角蓄力至 ${kneeMin}°`,
            observation: kneeMin <= 145 ? '下肢屈膝下沉较充分，重心稳定加载在支撑腿上。' : '膝盖弯曲偏浅，重心偏高，地面借力空间有限。',
            detail: `F${loadS.frameNo} · 相对触球 ${Math.round((loadS.t - impactS.t) * 1000)} ms`,
        },
        {
            stage: '02', name: '引拍转肩', key: 'prep',
            frame_idx: prepIdx, time_sec: prepS.t, rel_ms: Math.round((prepS.t - impactS.t) * 1000),
            span_ms: Math.max(30, Math.round((driveS.t - prepS.t) * 1000)),
            highlight_group: 'torso',
            status: scorePrep >= 78 ? 'good' : 'warn',
            headline: `肩线转体蓄力 · 肘角 ${prepS.domElbowAng || '-'}°`,
            observation: '躯干侧转蓄力，持拍手向后引出并准备掉拍进入加速槽。',
            detail: `F${prepS.frameNo} · 肩线投影倾角 ${prepS.shTilt}°`,
        },
        {
            stage: '03', name: '蹬伸转髋', key: 'drive',
            frame_idx: driveIdx, time_sec: driveS.t, rel_ms: Math.round((driveS.t - impactS.t) * 1000),
            span_ms: Math.max(30, Math.round((impactS.t - driveS.t) * 1000)),
            highlight_group: 'hip_torso',
            status: scoreChain >= 76 ? 'good' : (scoreChain >= 65 ? 'warn' : 'issue'),
            headline: `膝展 +${kneeExtDelta}° · 髋部上移 ${Math.max(0, hipLiftPct)}%`,
            observation: legToImpactMs >= 50 ? `下肢蹬伸领先触球 ${legToImpactMs} ms，动力链传导顺畅。` : `蹬转与出手几乎同步（仅 ${legToImpactMs} ms），手臂略抢发力。`,
            detail: `F${driveS.frameNo} → F${impactS.frameNo} / ${Math.max(0, legToImpactMs)} ms`,
        },
        {
            stage: '04', name: '挥拍触球', key: 'impact',
            frame_idx: impactIdx, time_sec: impactS.t, rel_ms: 0,
            span_ms: Math.max(30, Math.round((followS.t - impactS.t) * 1000)),
            highlight_group: 'arm',
            status: scoreContact >= 78 ? 'good' : (scoreContact >= 68 ? 'warn' : 'issue'),
            headline: `手腕峰值速度 ${peakWristSpeed}x · 肘角 ${elbowAtImpact}°`,
            observation: `拍头在触球帧达到加速峰值，向上挥拍仰角约 ${swingUpDeg}°，估算初速区间 ${speedLow}~${speedHigh} km/h。`,
            detail: `触球定格 F${impactS.frameNo} · 0 ms`,
        },
        {
            stage: '05', name: '随挥收拍', key: 'follow',
            frame_idx: followIdx, time_sec: followS.t, rel_ms: Math.round((followS.t - impactS.t) * 1000),
            span_ms: 180,
            highlight_group: 'follow',
            status: scoreFollow >= 78 ? 'good' : 'warn',
            headline: followWrHeight >= 0.02 ? '随挥完整过肩，弧线充分' : '随挥收拍偏低，建议延伸更高',
            observation: followWrHeight >= 0.02 ? '触球后拍头继续向上前方释放，自然缓冲减速，重心平衡。' : '触球后手臂过早收住，上旋与击球深度受限。',
            detail: `F${followS.frameNo} · 相对触球 +${Math.round((followS.t - impactS.t) * 1000)} ms`,
        },
    ];

    const summary = `本次「${SHOT_TYPE_LABELS[detectedShot] || detectedShot}」二维生物力学综合评分 ${overallScore} 分（${levelEst}）。` +
        (strengths[0] ? `亮点在于${strengths[0].title}；` : '') +
        (weaknesses[0] ? `最值得优先改善的是「${weaknesses[0].title}」。` : '');

    return {
        metrics: {
            fps,
            aspect: Math.round(aspect * 1000) / 1000,
            handedness: isLeft ? 'left' : 'right',
            detected_shot: detectedShot,
            impact_idx: impactIdx,
            impact_sec: impactS.t,
            impact_frame: impactS.frameNo,
            knee_min_deg: kneeMin,
            knee_impact_deg: kneeAtImpact,
            knee_ext_delta: kneeExtDelta,
            hip_lift_pct: hipLiftPct,
            elbow_impact_deg: elbowAtImpact,
            peak_wrist_speed: peakWristSpeed,
            leg_to_impact_ms: legToImpactMs,
            load_to_impact_ms: loadToImpactMs,
            follow_wrist_height: followWrHeight,
            head_sway_pct: headSway,
            swing_up_deg: swingUpDeg,
            sim: {
                speed_mid: speedMid,
                speed_low: speedLow,
                speed_high: speedHigh,
                net_speed: netSpeed,
                net_height: netClearance,
                peak_height: Math.round((netClearance + 0.08) * 100) / 100,
                flight_sec: flightSec,
                landing_from_net: landingFromNet,
            },
            phases,
            series: series.map(s => ({
                t: s.t,
                rel_ms: Math.round((s.t - impactS.t) * 1000),
                frameNo: s.frameNo,
                loadKneeAng: s.loadKneeAng,
                domElbowAng: s.domElbowAng,
                wristSpeed: s.wristSpeed,
                torsoRotVel: s.torsoRotVel,
                kneeExtVel: s.kneeExtVel,
            })),
        },
        diagnosis: {
            engine: 'local-biomechanics',
            shot_type_detected: SHOT_TYPE_LABELS[detectedShot] || detectedShot,
            overall_score: overallScore,
            level_estimate: levelEst,
            summary,
            radar: {
                lower_body: scoreLower,
                kinetic_chain: scoreChain,
                preparation: scorePrep,
                contact: scoreContact,
                follow_through: scoreFollow,
            },
            phases,
            strengths,
            weaknesses,
            suggestions,
            analyzed_at: Date.now(),
        },
    };
}

// 绘制赛博球场风发光骨架（支持叠加在视频上 或 独立深空动力链画布）
const POSE_EDGES = [
    [11, 12], [11, 23], [12, 24], [23, 24],
    [11, 13], [13, 15], [15, 19],
    [12, 14], [14, 16], [16, 20],
    [23, 25], [25, 27], [27, 29], [27, 31],
    [24, 26], [26, 28], [28, 30], [28, 32],
    [0, 7], [0, 8],
];

function drawCourtKineticsSkeleton(ctx, W, H, lm, opts) {
    if (!lm || lm.length < 29) return;
    const isLeft = opts.handedness === 'left';
    const hlGroup = opts.highlightGroup || 'arm';
    const domSet = isLeft ? new Set([11, 13, 15, 19]) : new Set([12, 14, 16, 20]);
    const loadLegSet = isLeft ? new Set([23, 25, 27, 29, 31]) : new Set([24, 26, 28, 30, 32]);
    const torsoSet = new Set([11, 12, 23, 24]);

    const isHighlightedEdge = (a, b) => {
        if (hlGroup === 'legs') return loadLegSet.has(a) && loadLegSet.has(b);
        if (hlGroup === 'torso') return torsoSet.has(a) && torsoSet.has(b);
        if (hlGroup === 'hip_torso') return (torsoSet.has(a) && torsoSet.has(b)) || (loadLegSet.has(a) && loadLegSet.has(b));
        if (hlGroup === 'arm' || hlGroup === 'follow') return domSet.has(a) && domSet.has(b);
        return false;
    };

    const px = p => ({ x: p.x * W, y: p.y * H, v: p.v != null ? p.v : 1 });

    ctx.save();
    // 1. 挥拍轨迹发光尾迹
    if (opts.trail && opts.trail.length > 1) {
        ctx.beginPath();
        for (let i = 0; i < opts.trail.length; i++) {
            const pt = opts.trail[i];
            if (i === 0) ctx.moveTo(pt.x * W, pt.y * H);
            else ctx.lineTo(pt.x * W, pt.y * H);
        }
        ctx.strokeStyle = 'rgba(255, 155, 61, 0.85)';
        ctx.lineWidth = Math.max(2.5, W * 0.0045);
        ctx.shadowColor = '#ff9b3d';
        ctx.shadowBlur = 12;
        ctx.lineCap = 'round';
        ctx.stroke();
        ctx.shadowBlur = 0;
    }

    // 2. 骨骼连线
    for (const [a, b] of POSE_EDGES) {
        const pa = px(lm[a]), pb = px(lm[b]);
        if (pa.v < 0.25 || pb.v < 0.25) continue;
        const hot = isHighlightedEdge(a, b);
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.strokeStyle = hot ? '#ff9b3d' : '#43e8ff';
        ctx.lineWidth = hot ? Math.max(3.5, W * 0.0065) : Math.max(2.2, W * 0.0042);
        ctx.shadowColor = hot ? '#ff8822' : '#00d4ff';
        ctx.shadowBlur = hot ? 14 : 8;
        ctx.lineCap = 'round';
        ctx.stroke();
    }

    // 额外画一根脊柱中轴线（双肩中点 → 双髋中点）
    const shMid = { x: (lm[11].x + lm[12].x) / 2 * W, y: (lm[11].y + lm[12].y) / 2 * H };
    const hipMid = { x: (lm[23].x + lm[24].x) / 2 * W, y: (lm[23].y + lm[24].y) / 2 * H };
    const torsoHot = hlGroup === 'torso' || hlGroup === 'hip_torso';
    ctx.beginPath();
    ctx.moveTo(shMid.x, shMid.y);
    ctx.lineTo(hipMid.x, hipMid.y);
    ctx.strokeStyle = torsoHot ? '#ff9b3d' : 'rgba(67, 232, 255, 0.75)';
    ctx.lineWidth = torsoHot ? 4 : 2.5;
    ctx.shadowColor = torsoHot ? '#ff9b3d' : '#00d4ff';
    ctx.shadowBlur = 10;
    ctx.stroke();

    // 3. 在独立动力链画布上模拟绘制网球拍轮廓 + 触球瞬间发光网球
    if (opts.drawRacket) {
        const el = px(lm[isLeft ? 13 : 14]);
        const wr = px(lm[isLeft ? 15 : 16]);
        const idx = px(lm[isLeft ? 19 : 20]);
        let dx = idx.x - wr.x, dy = idx.y - wr.y;
        if (Math.hypot(dx, dy) < 4) { dx = wr.x - el.x; dy = wr.y - el.y; }
        const len = Math.max(1, Math.hypot(dx, dy));
        const ux = dx / len, uy = dy / len;
        const unit = Math.max(26, Math.hypot(shMid.x - hipMid.x, shMid.y - hipMid.y) * 0.52);
        const gripEnd = { x: wr.x + ux * unit * 0.55, y: wr.y + uy * unit * 0.55 };
        const headCenter = { x: wr.x + ux * unit * 1.15, y: wr.y + uy * unit * 1.15 };
        const ang = Math.atan2(uy, ux);

        // 拍柄 + 拍喉
        ctx.beginPath();
        ctx.moveTo(wr.x, wr.y);
        ctx.lineTo(gripEnd.x, gripEnd.y);
        ctx.strokeStyle = '#ff9b3d';
        ctx.lineWidth = 4;
        ctx.stroke();

        // 拍框椭圆
        ctx.save();
        ctx.translate(headCenter.x, headCenter.y);
        ctx.rotate(ang);
        ctx.beginPath();
        ctx.ellipse(0, 0, unit * 0.44, unit * 0.30, 0, 0, Math.PI * 2);
        ctx.strokeStyle = '#6cf0ff';
        ctx.lineWidth = 3;
        ctx.shadowColor = '#38e8ff';
        ctx.shadowBlur = 14;
        ctx.stroke();
        // 拍线网格
        ctx.strokeStyle = 'rgba(108, 240, 255, 0.28)';
        ctx.lineWidth = 1;
        ctx.shadowBlur = 0;
        for (let t = -0.22; t <= 0.22; t += 0.11) {
            ctx.beginPath(); ctx.moveTo(-unit * 0.35, unit * t); ctx.lineTo(unit * 0.35, unit * t); ctx.stroke();
        }
        // 触球阶段绘制发光网球
        if (hlGroup === 'arm') {
            ctx.beginPath();
            ctx.arc(0, 0, Math.max(7, unit * 0.14), 0, Math.PI * 2);
            ctx.fillStyle = '#e8ff47';
            ctx.shadowColor = '#d8ff20';
            ctx.shadowBlur = 18;
            ctx.fill();
        }
        ctx.restore();
    }

    // 4. 关键关节点圆圈
    ctx.shadowBlur = 0;
    const keyJoints = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
    for (const j of keyJoints) {
        const p = px(lm[j]);
        if (p.v < 0.25) continue;
        const hot = (hlGroup === 'legs' && loadLegSet.has(j)) ||
            ((hlGroup === 'torso' || hlGroup === 'hip_torso') && torsoSet.has(j)) ||
            ((hlGroup === 'arm' || hlGroup === 'follow') && domSet.has(j));
        ctx.beginPath();
        ctx.arc(p.x, p.y, hot ? 4.8 : 3.5, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = hot ? '#ff9b3d' : '#00d4ff';
        ctx.stroke();
    }

    // 5. 角度标注浮标
    if (opts.showAngles && opts.angles) {
        const drawTag = (pt, text, accent) => {
            if (!pt || pt.v < 0.3) return;
            ctx.font = 'bold 11px ui-monospace, SFMono-Regular, monospace';
            const tw = ctx.measureText(text).width + 12;
            const tx = Math.min(W - tw - 6, Math.max(6, pt.x + 12));
            const ty = Math.min(H - 12, Math.max(20, pt.y - 10));
            ctx.fillStyle = 'rgba(7, 21, 31, 0.85)';
            ctx.strokeStyle = accent ? '#ff9b3d' : 'rgba(67, 232, 255, 0.6)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect ? ctx.roundRect(tx, ty - 14, tw, 20, 5) : ctx.rect(tx, ty - 14, tw, 20);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = accent ? '#ffb86c' : '#9cf4ff';
            ctx.fillText(text, tx + 6, ty);
        };
        if (opts.angles.loadKnee != null) {
            drawTag(px(lm[isLeft ? 25 : 26]), (isLeft ? '左膝 ' : '右膝 ') + opts.angles.loadKnee + '°', hlGroup === 'legs' || hlGroup === 'hip_torso');
        }
        if (opts.angles.domElbow != null) {
            drawTag(px(lm[isLeft ? 13 : 14]), '肘 ' + opts.angles.domElbow + '°', hlGroup === 'arm' || hlGroup === 'follow');
        }
    }
    ctx.restore();
}

// 绘制 3D 透视网球场飞行模拟画布（致敬参考视频第 3 幕）
function drawCourtSimulationCanvas(canvas, sim) {
    if (!canvas || !sim) return;
    const ctx = canvas.getContext('2d');
    const W = canvas.width = canvas.clientWidth * (window.devicePixelRatio || 1);
    const H = canvas.height = canvas.clientHeight * (window.devicePixelRatio || 1);
    ctx.clearRect(0, 0, W, H);

    // 深青色球场背景渐变
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#041018');
    bg.addColorStop(1, '#0b2736');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // 透视球场投影
    const topW = W * 0.44, botW = W * 0.82;
    const topY = H * 0.22, botY = H * 0.86;
    const netY = H * 0.50;
    const cx = W * 0.5;
    const lerp = (a, b, t) => a + (b - a) * t;
    const courtX = (nx, nz) => {
        // nz: 0 (我方底线) -> 1 (对方底线); nx: -1..1
        const halfW = lerp(botW / 2, topW / 2, nz);
        return cx + nx * halfW;
    };
    const courtY = nz => lerp(botY, topY, nz);

    ctx.save();
    // 场地边界线
    ctx.strokeStyle = 'rgba(67, 232, 255, 0.55)';
    ctx.lineWidth = Math.max(1.5, W * 0.0022);
    ctx.shadowColor = '#00d4ff';
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.moveTo(courtX(-1, 0), courtY(0));
    ctx.lineTo(courtX(1, 0), courtY(0));
    ctx.lineTo(courtX(1, 1), courtY(1));
    ctx.lineTo(courtX(-1, 1), courtY(1));
    ctx.closePath();
    ctx.stroke();

    // 单打边线 + 发球线 + 中线
    ctx.strokeStyle = 'rgba(67, 232, 255, 0.35)';
    ctx.shadowBlur = 0;
    for (const sx of [-0.76, 0.76]) {
        ctx.beginPath(); ctx.moveTo(courtX(sx, 0), courtY(0)); ctx.lineTo(courtX(sx, 1), courtY(1)); ctx.stroke();
    }
    for (const sz of [0.23, 0.77]) {
        ctx.beginPath(); ctx.moveTo(courtX(-0.76, sz), courtY(sz)); ctx.lineTo(courtX(0.76, sz), courtY(sz)); ctx.stroke();
    }
    ctx.beginPath(); ctx.moveTo(courtX(0, 0.23), courtY(0.23)); ctx.lineTo(courtX(0, 0.77), courtY(0.77)); ctx.stroke();

    // 球网
    ctx.strokeStyle = 'rgba(130, 242, 255, 0.8)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(courtX(-1.05, 0.5), netY);
    ctx.lineTo(courtX(1.05, 0.5), netY);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(130, 242, 255, 0.22)';
    ctx.lineWidth = 1;
    for (let i = -10; i <= 10; i++) {
        const x = courtX(i / 10, 0.5);
        ctx.beginPath(); ctx.moveTo(x, netY); ctx.lineTo(x, netY + H * 0.06); ctx.stroke();
    }

    // 飞行弧线（从底线到估算落点）
    const landZ = Math.min(0.96, Math.max(0.58, 0.5 + (sim.landing_from_net / 11.89) * 0.48));
    const p0 = { x: courtX(0.22, 0.04), y: courtY(0.04) - H * 0.05 };
    const pMid = { x: courtX(0.02, 0.5), y: netY - Math.min(H * 0.24, sim.net_height * H * 0.11) };
    const pEnd = { x: courtX(-0.18, landZ), y: courtY(landZ) };

    // 地面投影线
    ctx.beginPath();
    ctx.moveTo(courtX(0.22, 0.04), courtY(0.04));
    ctx.lineTo(pEnd.x, pEnd.y);
    ctx.strokeStyle = 'rgba(255, 168, 76, 0.25)';
    ctx.setLineDash([5, 5]);
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.setLineDash([]);

    // 发光球路抛物线
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.quadraticCurveTo(pMid.x, pMid.y, pEnd.x, pEnd.y);
    ctx.strokeStyle = '#ffaa44';
    ctx.lineWidth = Math.max(3, W * 0.0045);
    ctx.shadowColor = '#ff8c24';
    ctx.shadowBlur = 16;
    ctx.stroke();

    // 落点波纹 + 发光网球
    for (const r of [18, 11]) {
        ctx.beginPath();
        ctx.ellipse(pEnd.x, pEnd.y, r * (W / 600), r * 0.45 * (W / 600), 0, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255, 195, 90, 0.65)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(pEnd.x, pEnd.y - 2, Math.max(5, W * 0.009), 0, Math.PI * 2);
    ctx.fillStyle = '#e8ff5a';
    ctx.shadowColor = '#e8ff5a';
    ctx.shadowBlur = 14;
    ctx.fill();
    ctx.restore();
}

// 打开高光动作分析工作台全屏模态框
async function openHighlightStudio(videoMeta, highlightId) {
    const root = $('#modalRoot');
    root.innerHTML = '<div class="fixed inset-0 z-50 bg-[#050f17]/95 flex items-center justify-center text-cyan-300 text-sm">正在打开 Court Kinetics 动作分析工作台...</div>';

    let hl;
    try {
        hl = await api('GET', '/api/tennis/video-library/' + videoMeta.id + '/highlights/' + highlightId);
    } catch (err) {
        root.innerHTML = '';
        alert('加载高光片段失败: ' + (err && err.message ? err.message : err));
        return;
    }

    const state = {
        hl,
        videoMeta,
        tab: 'replay', // replay | chain | curve | coach
        shotType: hl.shot_type || 'auto',
        handedness: hl.handedness || 'right',
        speed: 0.25,
        showSkeleton: true,
        showTrail: true,
        showAngles: true,
        poseFrames: [],
        metrics: null,
        diagnosis: null,
        activePhaseIdx: 3, // 默认聚焦 04 触球
        keyFrames: [],
        chainTimer: null,
        rafId: null,
        chartCurve: null,
        chartRadar: null,
    };

    try { if (hl.pose_data_json) state.poseFrames = JSON.parse(hl.pose_data_json); } catch (e) {}
    try { if (hl.metrics_json) state.metrics = JSON.parse(hl.metrics_json); } catch (e) {}
    try { if (hl.ai_analysis_json) state.diagnosis = JSON.parse(hl.ai_analysis_json); } catch (e) {}

    const clipURL = '/api/media/stored/' + tvUrlEncode(hl.clip_path);
    const fps = (state.metrics && state.metrics.fps) || videoMeta.fps || 30;

    const cleanup = () => {
        if (state.chainTimer) { clearInterval(state.chainTimer); state.chainTimer = null; }
        if (state.rafId) { cancelAnimationFrame(state.rafId); state.rafId = null; }
        if (state.chartCurve) { state.chartCurve.dispose(); state.chartCurve = null; }
        if (state.chartRadar) { state.chartRadar.dispose(); state.chartRadar = null; }
        window.removeEventListener('keydown', onStudioKeyDown);
        root.innerHTML = '';
        renderTennisVideoDetail(videoMeta.id);
    };

    root.innerHTML =
        '<div id="ckStudio" class="fixed inset-0 z-50 bg-[#06131c] text-slate-100 flex flex-col overflow-hidden">' +
            // 顶部赛博风 Header
            '<header class="px-5 py-3 bg-[#040d14] border-b border-cyan-950/90 flex flex-wrap items-center justify-between gap-3 shrink-0">' +
                '<div class="flex items-center gap-3 min-w-0">' +
                    '<button id="ck_close" class="px-2.5 py-1.5 text-xs rounded-lg bg-slate-800/90 hover:bg-slate-700 text-slate-200 border border-slate-700">← 返回</button>' +
                    '<div class="min-w-0">' +
                        '<div class="text-[10px] font-mono tracking-[0.22em] text-cyan-400">/// COURT / KINETICS · BIOMECHANICS STUDIO</div>' +
                        '<div class="text-sm font-bold text-white truncate">' + escTopic(hl.title) + ' <span class="text-xs font-mono font-normal text-slate-400 ml-1.5">' + fmtSecClock(hl.start_sec) + ' → ' + fmtSecClock(hl.end_sec) + '</span></div>' +
                    '</div>' +
                '</div>' +
                '<div class="flex flex-wrap items-center gap-2">' +
                    '<select id="ck_shot" class="px-2.5 py-1.5 text-xs rounded-lg bg-slate-900 border border-slate-700 text-slate-200">' +
                        Object.keys(SHOT_TYPE_LABELS).map(k => '<option value="' + k + '" ' + (state.shotType === k ? 'selected' : '') + '>' + SHOT_TYPE_LABELS[k] + '</option>').join('') +
                    '</select>' +
                    '<select id="ck_hand" class="px-2.5 py-1.5 text-xs rounded-lg bg-slate-900 border border-slate-700 text-slate-200">' +
                        '<option value="right" ' + (state.handedness === 'right' ? 'selected' : '') + '>右手持拍</option>' +
                        '<option value="left" ' + (state.handedness === 'left' ? 'selected' : '') + '>左手持拍</option>' +
                    '</select>' +
                    '<button id="ck_run_pose" class="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-gradient-to-r from-cyan-500 to-teal-400 text-slate-950 hover:from-cyan-400 hover:to-teal-300 shadow-lg shadow-cyan-500/20 transition">🦴 ' + (state.poseFrames.length ? '重新骨架追踪' : '一键骨架追踪与动作分析') + '</button>' +
                    '<button id="ck_open_web_pro" class="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-gradient-to-r from-violet-500 to-fuchsia-500 text-white hover:from-violet-400 hover:to-fuchsia-400 shadow-lg shadow-violet-500/20 transition" title="0 API 费用：把高光 MP4 拖进你的 Google AI Pro 网页版分析，结果一键回填">✨ AI Pro 网页版协作</button>' +
                    '<button id="ck_run_ai" class="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-gradient-to-r from-amber-500 to-orange-500 text-slate-950 hover:from-amber-400 hover:to-orange-400 shadow-lg shadow-amber-500/20 transition" title="' + (videoMeta.ai_configured ? ((videoMeta.ai_gemini_native ? 'Gemini 原生整段视频直传: ' : '多模态视觉 API: ') + escTopic(videoMeta.ai_model || '')) : '在 config.json 配置 Gemini API Key 后自动直传整段高光 MP4') + '">' + (videoMeta.ai_gemini_native ? '🎬 Gemini整片视频教练' : '🤖 AI视觉教练API') + '</button>' +
                '</div>' +
            '</header>' +

            // 进度提示条（分析时显示）
            '<div id="ck_status_bar" class="hidden px-5 py-2 bg-cyan-950/80 border-b border-cyan-800/60 flex items-center gap-3 text-xs text-cyan-200 shrink-0">' +
                '<span class="animate-spin inline-block">⏳</span>' +
                '<span id="ck_status_text" class="flex-1">准备分析...</span>' +
                '<div class="w-40 h-1.5 bg-slate-800 rounded-full overflow-hidden"><div id="ck_status_prog" class="h-full bg-cyan-400 transition-all" style="width:0%"></div></div>' +
            '</div>' +

            // 模式 Tab 栏
            '<div class="px-5 py-2 bg-[#071824] border-b border-cyan-950/80 flex items-center gap-2 shrink-0 overflow-x-auto">' +
                '<button data-ck-tab="replay" class="ck-tab px-3.5 py-1.5 text-xs font-semibold rounded-lg transition">🎞️ 1. 逐帧回放 · 骨架标注</button>' +
                '<button data-ck-tab="chain" class="ck-tab px-3.5 py-1.5 text-xs font-semibold rounded-lg transition">🦴 2. 发力动力链拆解</button>' +
                '<button data-ck-tab="curve" class="ck-tab px-3.5 py-1.5 text-xs font-semibold rounded-lg transition">📈 3. 生物力学曲线 · 球路模拟</button>' +
                '<button data-ck-tab="coach" class="ck-tab px-3.5 py-1.5 text-xs font-semibold rounded-lg transition">🏆 4. 教练诊断 · 不足与改进建议</button>' +
                '<span class="ml-auto text-[11px] text-slate-400 hidden md:inline">快捷键：Space 播放/暂停 · ←/→ 逐帧 · I 跳至触球帧</span>' +
            '</div>' +

            // 主内容区
            '<div class="flex-1 overflow-y-auto p-5">' +
                // TAB 1: 逐帧回放 + 骨架标注
                '<div id="ck_panel_replay" class="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-5">' +
                    '<div class="lg:col-span-8 flex flex-col gap-3">' +
                        '<div class="relative rounded-2xl overflow-hidden bg-black border border-cyan-900/60 shadow-2xl">' +
                            '<video id="ck_video" class="w-full max-h-[58vh] object-contain mx-auto block" playsinline preload="auto" src="' + clipURL + '"></video>' +
                            '<canvas id="ck_overlay" class="absolute inset-0 w-full h-full pointer-events-none"></canvas>' +
                            '<div class="absolute top-3 left-3 px-3 py-1 rounded-lg bg-[#05121b]/85 border border-cyan-500/30 font-mono text-xs text-cyan-200 backdrop-blur-sm" id="ck_hud_time">F0 / 0 ms</div>' +
                            '<div class="absolute top-3 right-3 px-2.5 py-1 rounded-lg bg-[#05121b]/85 border border-cyan-500/30 font-mono text-[11px] text-cyan-300 backdrop-blur-sm" id="ck_hud_fps">' + fps + ' FPS × 0.25x</div>' +
                        '</div>' +

                        // 逐帧控制条
                        '<div class="rounded-xl bg-[#091c29] border border-cyan-950 p-3.5 space-y-3">' +
                            '<input id="ck_scrub" type="range" min="0" max="1000" value="0" class="w-full accent-cyan-400 cursor-pointer">' +
                            '<div class="flex flex-wrap items-center gap-2">' +
                                '<button id="ck_step_b5" class="px-2.5 py-1.5 text-xs rounded-lg bg-slate-800 hover:bg-slate-700 font-mono">⏮ -5F</button>' +
                                '<button id="ck_step_b1" class="px-2.5 py-1.5 text-xs rounded-lg bg-slate-800 hover:bg-slate-700 font-mono">◀ -1F</button>' +
                                '<button id="ck_play" class="px-4 py-1.5 text-xs font-bold rounded-lg bg-cyan-400 text-slate-950 hover:bg-cyan-300">▶ 播放</button>' +
                                '<button id="ck_step_f1" class="px-2.5 py-1.5 text-xs rounded-lg bg-slate-800 hover:bg-slate-700 font-mono">+1F ▶</button>' +
                                '<button id="ck_step_f5" class="px-2.5 py-1.5 text-xs rounded-lg bg-slate-800 hover:bg-slate-700 font-mono">+5F ⏭</button>' +
                                '<button id="ck_jump_impact" class="px-3 py-1.5 text-xs rounded-lg bg-amber-500/20 text-amber-300 border border-amber-500/40 hover:bg-amber-500/30">🎯 定格触球帧</button>' +
                                '<button id="ck_mark_impact" class="px-2.5 py-1.5 text-xs rounded-lg bg-slate-800 text-slate-300 hover:bg-slate-700" title="如果自动定位的触球帧偏了，可停在真实触球瞬间点此校准">📌 设当前帧为触球</button>' +
                                '<div class="ml-auto flex items-center gap-1">' +
                                    [0.08, 0.15, 0.25, 0.5, 1.0].map(sp =>
                                        '<button data-ck-speed="' + sp + '" class="px-2 py-1 text-[11px] font-mono rounded ' + (sp === 0.25 ? 'bg-cyan-500 text-slate-950 font-bold' : 'bg-slate-800 text-slate-300 hover:bg-slate-700') + '">' + sp + 'x</button>'
                                    ).join('') +
                                '</div>' +
                            '</div>' +
                            '<div class="flex flex-wrap items-center gap-4 text-xs text-slate-300 pt-1 border-t border-slate-800/80">' +
                                '<label class="flex items-center gap-1.5 cursor-pointer"><input id="ck_opt_skel" type="checkbox" checked class="accent-cyan-400"> 显示骨架</label>' +
                                '<label class="flex items-center gap-1.5 cursor-pointer"><input id="ck_opt_trail" type="checkbox" checked class="accent-amber-400"> 挥拍轨迹</label>' +
                                '<label class="flex items-center gap-1.5 cursor-pointer"><input id="ck_opt_ang" type="checkbox" checked class="accent-cyan-400"> 关节角度</label>' +
                                '<span class="ml-auto text-[11px] text-slate-400">橙色骨骼 = 当前阶段核心发力部位</span>' +
                            '</div>' +
                        '</div>' +

                        // 底部 5 阶段动力链快捷栏
                        '<div id="ck_phase_strip" class="grid grid-cols-5 gap-2"></div>' +
                    '</div>' +

                    // 右侧实时遥测 + 速览诊断卡
                    '<div class="lg:col-span-4 space-y-4" id="ck_replay_side"></div>' +
                '</div>' +

                // TAB 2: 发力动力链拆解（独立深空发光骨架画布）
                '<div id="ck_panel_chain" class="hidden max-w-6xl mx-auto"></div>' +

                // TAB 3: 生物力学曲线 + 3D 球路模拟
                '<div id="ck_panel_curve" class="hidden max-w-6xl mx-auto"></div>' +

                // TAB 4: 教练深度诊断报告
                '<div id="ck_panel_coach" class="hidden max-w-5xl mx-auto"></div>' +
            '</div>' +
        '</div>';

    const video = $('#ck_video');
    const overlay = $('#ck_overlay');
    const scrub = $('#ck_scrub');

    video.playbackRate = state.speed;

    const findNearestPoseFrame = t => {
        if (!state.poseFrames.length) return null;
        let best = state.poseFrames[0], bestD = Math.abs(best.t - t);
        for (let i = 1; i < state.poseFrames.length; i++) {
            const d = Math.abs(state.poseFrames[i].t - t);
            if (d < bestD) { bestD = d; best = state.poseFrames[i]; }
        }
        return bestD < 0.25 ? best : null;
    };

    const getPhaseForTime = t => {
        const phases = state.metrics && state.metrics.phases ? state.metrics.phases : [];
        if (!phases.length) return { idx: 3, highlight_group: 'arm', name: '挥拍触球' };
        let bestIdx = 0, bestD = 1e9;
        for (let i = 0; i < phases.length; i++) {
            const d = Math.abs(phases[i].time_sec - t);
            if (d < bestD) { bestD = d; bestIdx = i; }
        }
        return { idx: bestIdx, ...phases[bestIdx] };
    };

    const drawOverlay = () => {
        if (!video || !overlay) return;
        const rect = video.getBoundingClientRect();
        if (rect.width < 10 || rect.height < 10) return;

        // 精准计算 object-contain 下视频真实画面区域，确保骨架与人物 100% 贴合不偏移！
        const vw = video.videoWidth || 1280;
        const vh = video.videoHeight || 720;
        const videoRatio = vw / vh;
        const boxRatio = rect.width / rect.height;
        let drawW = rect.width, drawH = rect.height, offX = 0, offY = 0;
        if (videoRatio > boxRatio) {
            drawH = rect.width / videoRatio;
            offY = (rect.height - drawH) / 2;
        } else {
            drawW = rect.height * videoRatio;
            offX = (rect.width - drawW) / 2;
        }

        const dpr = window.devicePixelRatio || 1;
        if (overlay.width !== Math.round(rect.width * dpr) || overlay.height !== Math.round(rect.height * dpr)) {
            overlay.width = Math.round(rect.width * dpr);
            overlay.height = Math.round(rect.height * dpr);
        }
        const ctx = overlay.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, rect.width, rect.height);

        const curT = video.currentTime || 0;
        const impSec = (state.metrics && state.metrics.impact_sec != null) ? state.metrics.impact_sec : (hl.peak_hit_sec - hl.start_sec);
        const relMs = Math.round((curT - impSec) * 1000);
        const frameNo = Math.round(curT * fps);
        const hud = $('#ck_hud_time');
        if (hud) hud.textContent = `F${frameNo}  /  ${relMs >= 0 ? '+' : ''}${relMs} ms`;
        if (video.duration > 0) scrub.value = Math.round((curT / video.duration) * 1000);

        // 更新 5 阶段高亮状态
        const curPhase = getPhaseForTime(curT);
        $$('[data-ck-phase-btn]').forEach(btn => {
            const pi = parseInt(btn.dataset.ckPhaseBtn, 10);
            btn.className = 'p-2 rounded-lg text-left border transition cursor-pointer ' +
                (pi === curPhase.idx
                    ? 'bg-amber-500/15 border-amber-400/70 text-amber-200'
                    : 'bg-[#091c29] border-cyan-950 text-slate-300 hover:border-cyan-700');
        });

        if (!state.showSkeleton || !state.poseFrames.length) return;
        const pf = findNearestPoseFrame(curT);
        if (!pf || !pf.lm) return;

        // 组装挥拍手腕历史轨迹（前 10 帧）
        const trail = [];
        if (state.showTrail) {
            const wrIdx = state.handedness === 'left' ? 15 : 16;
            const curIdx = state.poseFrames.indexOf(pf);
            for (let i = Math.max(0, curIdx - 10); i <= curIdx; i++) {
                const p = state.poseFrames[i].lm && state.poseFrames[i].lm[wrIdx];
                if (p && (p.v == null || p.v > 0.25)) trail.push(p);
            }
        }

        const isLeft = state.handedness === 'left';
        const aspect = vw / vh;
        const angles = {
            loadKnee: ckAngleDeg(pf.lm[isLeft ? 23 : 24], pf.lm[isLeft ? 25 : 26], pf.lm[isLeft ? 27 : 28], aspect),
            domElbow: ckAngleDeg(pf.lm[isLeft ? 11 : 12], pf.lm[isLeft ? 13 : 14], pf.lm[isLeft ? 15 : 16], aspect),
        };

        ctx.save();
        ctx.translate(offX, offY);
        drawCourtKineticsSkeleton(ctx, drawW, drawH, pf.lm, {
            handedness: state.handedness,
            highlightGroup: curPhase.highlight_group || 'arm',
            trail,
            showAngles: state.showAngles,
            angles,
            drawRacket: false,
        });
        ctx.restore();
    };

    const tickLoop = () => {
        if (state.tab === 'replay') drawOverlay();
        state.rafId = requestAnimationFrame(tickLoop);
    };
    state.rafId = requestAnimationFrame(tickLoop);

    const isExternalAI = d => d && (d.engine === 'ai-vision' || d.engine === 'gemini-native-video' || d.engine === 'gemini-web-pro');
    const engineBadgeMeta = d => {
        if (!d) return { cls: 'bg-cyan-500/20 text-cyan-300 border-cyan-400/40', label: '🧬 本地生物力学' };
        if (d.engine === 'gemini-native-video') return { cls: 'bg-amber-500/20 text-amber-300 border-amber-400/40', label: '🎬 Gemini 原生整片视频教练 · ' + (d.model || hl.ai_model || '') };
        if (d.engine === 'gemini-web-pro') return { cls: 'bg-violet-500/25 text-violet-200 border-violet-400/50', label: '✨ Google AI Pro 网页版深度教练' };
        if (d.engine === 'ai-vision') return { cls: 'bg-amber-500/20 text-amber-300 border-amber-400/40', label: '🤖 AI 视觉教练 · ' + (d.model || hl.ai_model || '') };
        return { cls: 'bg-cyan-500/20 text-cyan-300 border-cyan-400/40', label: '🧬 本地 33点骨架生物力学专家引擎' };
    };

    const setStatus = (show, text, pct) => {
        const bar = $('#ck_status_bar');
        if (!bar) return;
        bar.classList.toggle('hidden', !show);
        if (text != null) $('#ck_status_text').textContent = text;
        if (pct != null) $('#ck_status_prog').style.width = Math.max(0, Math.min(100, pct)) + '%';
    };

    const jumpToTime = sec => {
        switchTab('replay');
        video.pause();
        $('#ck_play').textContent = '▶ 播放';
        video.currentTime = Math.max(0, Math.min(video.duration || 999, Number(sec) || 0));
        setTimeout(drawOverlay, 60);
    };

    // 渲染底部 5 阶段条 + 右侧速览面板
    const renderReplaySidebar = () => {
        const phases = (state.metrics && state.metrics.phases) || [
            { stage: '01', name: '屈膝准备', time_sec: 0.4, rel_ms: -650 },
            { stage: '02', name: '引拍转肩', time_sec: 0.8, rel_ms: -350 },
            { stage: '03', name: '蹬伸转髋', time_sec: 1.0, rel_ms: -150 },
            { stage: '04', name: '挥拍触球', time_sec: Math.max(0.5, hl.peak_hit_sec - hl.start_sec), rel_ms: 0 },
            { stage: '05', name: '随挥收拍', time_sec: Math.max(0.8, hl.peak_hit_sec - hl.start_sec + 0.35), rel_ms: 350 },
        ];
        $('#ck_phase_strip').innerHTML = phases.map((p, i) =>
            '<button data-ck-phase-btn="' + i + '" class="p-2 rounded-lg text-left border bg-[#091c29] border-cyan-950 text-slate-300 hover:border-cyan-700 transition cursor-pointer">' +
                '<div class="text-[10px] font-mono text-cyan-400">' + p.stage + ' · ' + (p.rel_ms >= 0 ? '+' : '') + (p.rel_ms || 0) + 'ms</div>' +
                '<div class="text-xs font-semibold mt-0.5 truncate">' + escTopic(p.name) + '</div>' +
            '</button>'
        ).join('');
        $$('[data-ck-phase-btn]').forEach(btn => {
            btn.onclick = () => {
                const p = phases[parseInt(btn.dataset.ckPhaseBtn, 10)];
                if (p) jumpToTime(p.time_sec);
            };
        });

        const side = $('#ck_replay_side');
        if (!state.metrics && !state.diagnosis) {
            side.innerHTML =
                '<div class="rounded-2xl bg-[#091c29] border border-cyan-900/70 p-5 space-y-4">' +
                    '<div class="text-xs font-mono text-cyan-400 tracking-wider">READY TO ANALYZE</div>' +
                    '<div class="text-base font-bold text-white">尚未对该高光进行动作分析</div>' +
                    '<p class="text-xs text-slate-300 leading-relaxed">点击右上角 <b class="text-cyan-300">「一键骨架追踪与动作分析」</b>，系统将用 33 点全身姿态模型逐帧扫描该高光片段，自动生成：</p>' +
                    '<ul class="text-xs text-slate-300 space-y-2">' +
                        '<li>🦴 <b>实时发光骨架 + 挥拍轨迹 + 关节投影角</b></li>' +
                        '<li>⚡ <b>5 阶段发力动力链拆解（含毫秒耗时）</b></li>' +
                        '<li>📈 <b>膝角 / 转体 / 挥拍速度时序曲线与球路模拟</b></li>' +
                        '<li>🏆 <b>动作优点、P0/P1/P2 不足诊断与专项训练处方</b></li>' +
                    '</ul>' +
                    '<button id="ck_side_go" class="w-full py-2.5 text-xs font-bold rounded-xl bg-gradient-to-r from-cyan-500 to-teal-400 text-slate-950 hover:from-cyan-400 hover:to-teal-300 transition shadow-lg">🚀 立即开始骨架追踪与诊断</button>' +
                '</div>';
            $('#ck_side_go').onclick = () => runPosePipeline();
            return;
        }

        const m = state.metrics;
        const diag = state.diagnosis;
        const bm = engineBadgeMeta(diag);
        const topIssues = (diag && Array.isArray(diag.weaknesses) ? diag.weaknesses : []).slice(0, 3);
        side.innerHTML =
            (diag ? '<div class="rounded-2xl bg-[#091c29] border border-cyan-900/70 p-4">' +
                '<div class="flex items-center justify-between">' +
                    '<div><div class="text-[10px] font-mono text-cyan-400">' + escTopic(bm.label) + '</div>' +
                        '<div class="text-sm font-bold text-white mt-0.5">' + escTopic(diag.shot_type_detected || '网球击球') + '</div></div>' +
                    '<div class="text-right"><div class="text-2xl font-black text-cyan-300 leading-none">' + (diag.overall_score || '-') + '<span class="text-xs font-normal text-slate-400">分</span></div>' +
                        '<div class="text-[10px] text-amber-300 mt-1">' + escTopic(diag.level_estimate || '') + '</div></div>' +
                '</div>' +
                '<p class="text-xs text-slate-300 mt-2.5 leading-relaxed">' + escTopic(diag.summary || '') + '</p>' +
            '</div>' : '') +

            (m ? '<div class="rounded-2xl bg-[#091c29] border border-cyan-900/70 p-4">' +
                '<div class="text-[11px] font-mono text-cyan-400 mb-2.5">实测二维生物力学指标</div>' +
                '<div class="grid grid-cols-2 gap-2 text-xs">' +
                    '<div class="bg-[#06131c] rounded-lg p-2.5 border border-slate-800"><div class="text-[10px] text-slate-400">下肢蹬伸角</div><div class="font-mono font-bold text-cyan-300 mt-0.5">' + m.knee_min_deg + '° → ' + m.knee_impact_deg + '°</div></div>' +
                    '<div class="bg-[#06131c] rounded-lg p-2.5 border border-slate-800"><div class="text-[10px] text-slate-400">触球肘部夹角</div><div class="font-mono font-bold text-cyan-300 mt-0.5">' + m.elbow_impact_deg + '°</div></div>' +
                    '<div class="bg-[#06131c] rounded-lg p-2.5 border border-slate-800"><div class="text-[10px] text-slate-400">动力链传导差</div><div class="font-mono font-bold text-amber-300 mt-0.5">' + m.leg_to_impact_ms + ' ms</div></div>' +
                    '<div class="bg-[#06131c] rounded-lg p-2.5 border border-slate-800"><div class="text-[10px] text-slate-400">模拟初速区间</div><div class="font-mono font-bold text-amber-300 mt-0.5">' + m.sim.speed_low + '-' + m.sim.speed_high + ' km/h</div></div>' +
                '</div>' +
            '</div>' : '') +

            (topIssues.length ? '<div class="rounded-2xl bg-[#091c29] border border-amber-500/30 p-4">' +
                '<div class="flex items-center justify-between mb-2">' +
                    '<div class="text-xs font-bold text-amber-300">⚠️ 重点不足（点击定位问题帧）</div>' +
                    '<button id="ck_goto_coach" class="text-[11px] text-cyan-400 hover:underline">完整教练报告 →</button>' +
                '</div>' +
                '<div class="space-y-2">' +
                    topIssues.map(w => {
                        const sec = w.time_sec != null ? w.time_sec : (m && m.phases && m.phases[(w.frame_index || 1) - 1] ? m.phases[(w.frame_index || 1) - 1].time_sec : null);
                        return '<div data-jump-sec="' + (sec != null ? sec : '') + '" class="p-2.5 rounded-lg bg-[#06131c] border border-slate-800 hover:border-amber-400/60 cursor-pointer transition">' +
                            '<div class="flex items-center gap-1.5">' +
                                '<span class="px-1.5 py-0.5 text-[10px] font-bold rounded ' + (w.priority === 'P0' ? 'bg-red-500/25 text-red-300' : 'bg-amber-500/20 text-amber-300') + '">' + escTopic(w.priority || 'P1') + '</span>' +
                                '<span class="text-xs font-semibold text-white truncate">' + escTopic(w.title) + '</span>' +
                            '</div>' +
                            '<div class="text-[11px] text-slate-400 mt-1 line-clamp-2">' + escTopic(w.detail) + '</div>' +
                        '</div>';
                    }).join('') +
                '</div>' +
            '</div>' : '');

        $('#ck_goto_coach')?.addEventListener('click', () => switchTab('coach'));
        side.querySelectorAll('[data-jump-sec]').forEach(el => {
            if (el.dataset.jumpSec !== '') el.addEventListener('click', () => jumpToTime(parseFloat(el.dataset.jumpSec)));
        });
    };

    // TAB 2: 发力动力链拆解（深空发光骨架 + 真实定格缩略图）
    const renderChainPanel = () => {
        const panel = $('#ck_panel_chain');
        if (state.chainTimer) { clearInterval(state.chainTimer); state.chainTimer = null; }
        if (!state.metrics || !state.poseFrames.length) {
            panel.innerHTML = '<div class="rounded-2xl bg-[#091c29] border border-cyan-950 p-12 text-center">' +
                '<div class="text-3xl mb-2">🦴</div>' +
                '<div class="text-sm text-slate-300">请先运行「一键骨架追踪与动作分析」，即可在此查看 5 阶段独立发光骨架动力链拆解！</div>' +
                '<button id="ck_chain_run" class="mt-4 px-5 py-2 text-xs font-bold rounded-xl bg-cyan-400 text-slate-950">🚀 立即运行骨架追踪</button>' +
            '</div>';
            $('#ck_chain_run').onclick = () => runPosePipeline();
            return;
        }
        const phases = state.metrics.phases || [];
        const p = phases[state.activePhaseIdx] || phases[0];

        panel.innerHTML =
            '<div class="grid grid-cols-1 lg:grid-cols-12 gap-5">' +
                '<div class="lg:col-span-7 rounded-2xl bg-[#04111a] border border-cyan-900/70 p-4 flex flex-col">' +
                    '<div class="flex items-center justify-between mb-2">' +
                        '<div><span class="text-[10px] font-mono text-cyan-400">KINETIC CHAIN RECONSTRUCTION</span>' +
                            '<h3 class="text-base font-bold text-white">' + escTopic(SHOT_TYPE_LABELS[state.metrics.detected_shot] || '击球') + ' / 发力动力链</h3></div>' +
                        '<div class="flex items-center gap-2">' +
                            '<button id="ck_chain_auto" class="px-3 py-1.5 text-xs font-semibold rounded-lg bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 hover:bg-cyan-500/30">▶ 自动演示动力链</button>' +
                            '<span class="text-xs font-mono text-amber-300">' + p.stage + ' / 0' + phases.length + '</span>' +
                        '</div>' +
                    '</div>' +
                    '<div class="relative flex-1 min-h-[380px] rounded-xl overflow-hidden bg-gradient-to-b from-[#04121b] to-[#082230] border border-cyan-950">' +
                        '<canvas id="ck_chain_canvas" class="w-full h-[400px] block"></canvas>' +
                        '<div class="absolute bottom-3 left-3 px-3 py-1.5 rounded-lg bg-[#05121b]/90 border border-amber-400/50 text-xs text-amber-200 font-medium">' +
                            '🟠 ' + escTopic(p.name) + ' · ' + escTopic(p.headline) +
                        '</div>' +
                    '</div>' +
                    '<div class="text-[10px] text-slate-400 mt-2 flex justify-between">' +
                        '<span>MediaPipe 33点骨架重建 · 单机位二维投影（橙色为当前阶段激活发力链）</span>' +
                        '<span>触球定格 F' + state.metrics.impact_frame + '</span>' +
                    '</div>' +
                '</div>' +

                '<div class="lg:col-span-5 space-y-3">' +
                    phases.map((ph, i) => {
                        const active = i === state.activePhaseIdx;
                        const statusColor = ph.status === 'good' ? 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10'
                            : ph.status === 'issue' ? 'text-red-300 border-red-500/40 bg-red-500/15'
                            : 'text-amber-300 border-amber-500/30 bg-amber-500/10';
                        return '<div data-chain-phase="' + i + '" class="p-3.5 rounded-xl border transition cursor-pointer ' +
                            (active ? 'bg-[#0c2536] border-amber-400/80 shadow-lg shadow-amber-500/10' : 'bg-[#091c29] border-cyan-950 hover:border-cyan-700') + '">' +
                            '<div class="flex items-center justify-between">' +
                                '<div class="flex items-center gap-2">' +
                                    '<span class="font-mono text-xs font-bold ' + (active ? 'text-amber-300' : 'text-cyan-400') + '">' + ph.stage + '</span>' +
                                    '<span class="text-sm font-bold text-white">' + escTopic(ph.name) + '</span>' +
                                '</div>' +
                                '<span class="px-2 py-0.5 text-[10px] rounded-full border ' + statusColor + '">' + (ph.status === 'good' ? '良好' : ph.status === 'issue' ? '需改进' : '可优化') + '</span>' +
                            '</div>' +
                            '<div class="text-xs font-medium text-cyan-200 mt-1.5">' + escTopic(ph.headline) + '</div>' +
                            '<div class="text-[11px] text-slate-300 mt-1 leading-relaxed">' + escTopic(ph.observation) + '</div>' +
                            '<div class="flex items-center justify-between mt-2 text-[10px] font-mono text-slate-400">' +
                                '<span>' + escTopic(ph.detail) + '</span>' +
                                '<button data-chain-jump="' + ph.time_sec + '" class="text-cyan-400 hover:underline">跳回原片定格 ↗</button>' +
                            '</div>' +
                        '</div>';
                    }).join('') +
                '</div>' +
            '</div>';

        // 绘制独立深空球场发光骨架（把人物居中放大填充画布！）
        const cCanvas = $('#ck_chain_canvas');
        const pf = state.poseFrames[p.frame_idx] || findNearestPoseFrame(p.time_sec);
        if (cCanvas && pf && pf.lm) {
            const dpr = window.devicePixelRatio || 1;
            const W = cCanvas.clientWidth || 640, H = cCanvas.clientHeight || 400;
            cCanvas.width = W * dpr;
            cCanvas.height = H * dpr;
            const ctx = cCanvas.getContext('2d');
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

            // 背景微弱地平线网格
            ctx.strokeStyle = 'rgba(67, 232, 255, 0.12)';
            ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(0, H * 0.82); ctx.lineTo(W, H * 0.82); ctx.stroke();

            // 将人体边界框归一化并居中放大显示
            const aspect = state.metrics.aspect || (16 / 9);
            let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
            for (const j of [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 31, 32]) {
                const pt = pf.lm[j];
                if (!pt || pt.v < 0.2) continue;
                const ax = pt.x * aspect, ay = pt.y;
                if (ax < minX) minX = ax; if (ax > maxX) maxX = ax;
                if (ay < minY) minY = ay; if (ay > maxY) maxY = ay;
            }
            const spanX = Math.max(0.15, maxX - minX);
            const spanY = Math.max(0.2, maxY - minY);
            const scale = Math.min((W * 0.56) / spanX, (H * 0.72) / spanY);
            const midAx = (minX + maxX) / 2, midAy = (minY + maxY) / 2;

            const centeredLm = pf.lm.map(pt => ({
                x: (W * 0.5 + (pt.x * aspect - midAx) * scale) / W,
                y: (H * 0.49 + (pt.y - midAy) * scale) / H,
                v: pt.v,
            }));
            const isLeft = state.handedness === 'left';
            drawCourtKineticsSkeleton(ctx, W, H, centeredLm, {
                handedness: state.handedness,
                highlightGroup: p.highlight_group,
                showAngles: true,
                drawRacket: true,
                angles: {
                    loadKnee: ckAngleDeg(pf.lm[isLeft ? 23 : 24], pf.lm[isLeft ? 25 : 26], pf.lm[isLeft ? 27 : 28], aspect),
                    domElbow: ckAngleDeg(pf.lm[isLeft ? 11 : 12], pf.lm[isLeft ? 13 : 14], pf.lm[isLeft ? 15 : 16], aspect),
                },
            });
        }

        panel.querySelectorAll('[data-chain-phase]').forEach(el => {
            el.onclick = () => {
                state.activePhaseIdx = parseInt(el.dataset.chainPhase, 10);
                renderChainPanel();
            };
        });
        panel.querySelectorAll('[data-chain-jump]').forEach(el => {
            el.onclick = e => { e.stopPropagation(); jumpToTime(parseFloat(el.dataset.chainJump)); };
        });
        $('#ck_chain_auto').onclick = () => {
            if (state.chainTimer) {
                clearInterval(state.chainTimer); state.chainTimer = null;
                $('#ck_chain_auto').textContent = '▶ 自动演示动力链';
                return;
            }
            state.activePhaseIdx = 0;
            renderChainPanel();
            state.chainTimer = setInterval(() => {
                state.activePhaseIdx = (state.activePhaseIdx + 1) % phases.length;
                renderChainPanel();
            }, 1400);
        };
    };

    // TAB 3: 生物力学曲线 + 3D 球路模拟
    const renderCurvePanel = () => {
        const panel = $('#ck_panel_curve');
        if (!state.metrics) {
            panel.innerHTML = '<div class="rounded-2xl bg-[#091c29] border border-cyan-950 p-12 text-center text-sm text-slate-300">请先运行「一键骨架追踪与动作分析」生成生物力学曲线与球路推演。</div>';
            return;
        }
        const sim = state.metrics.sim;
        panel.innerHTML =
            '<div class="grid grid-cols-1 lg:grid-cols-12 gap-5">' +
                '<div class="lg:col-span-7 rounded-2xl bg-[#091c29] border border-cyan-900/70 p-4">' +
                    '<div class="text-xs font-mono text-cyan-400">KINETIC SEQUENCE TELEMETRY</div>' +
                    '<h3 class="text-sm font-bold text-white mt-0.5 mb-3">发力时序曲线（理想顺序：膝蹬伸先启动 → 躯干转动 → 触球瞬间手腕速度登顶）</h3>' +
                    '<div id="ck_echarts_curve" class="w-full h-[360px]"></div>' +
                '</div>' +
                '<div class="lg:col-span-5 rounded-2xl bg-[#091c29] border border-cyan-900/70 p-4 flex flex-col">' +
                    '<div class="flex items-center justify-between mb-2">' +
                        '<div><div class="text-[10px] font-mono text-cyan-400">COURT TRAJECTORY SIMULATION</div>' +
                            '<h3 class="text-sm font-bold text-white">单机位球路推演与落点估算</h3></div>' +
                        '<div class="text-right"><span class="text-2xl font-black text-amber-300 font-mono">' + sim.speed_mid + '</span> <span class="text-xs text-slate-400">km/h</span></div>' +
                    '</div>' +
                    '<canvas id="ck_sim_canvas" class="w-full h-[230px] rounded-xl border border-cyan-950"></canvas>' +
                    '<div class="grid grid-cols-2 gap-2 mt-3 text-xs">' +
                        '<div class="bg-[#06131c] rounded-lg p-2.5 border border-slate-800 flex justify-between"><span class="text-slate-400">初速情景范围</span><b class="font-mono text-amber-300">' + sim.speed_low + '-' + sim.speed_high + ' km/h</b></div>' +
                        '<div class="bg-[#06131c] rounded-lg p-2.5 border border-slate-800 flex justify-between"><span class="text-slate-400">模拟过网速度</span><b class="font-mono text-cyan-300">' + sim.net_speed + ' km/h</b></div>' +
                        '<div class="bg-[#06131c] rounded-lg p-2.5 border border-slate-800 flex justify-between"><span class="text-slate-400">过网高度估算</span><b class="font-mono text-cyan-300">' + sim.net_height + ' m</b></div>' +
                        '<div class="bg-[#06131c] rounded-lg p-2.5 border border-slate-800 flex justify-between"><span class="text-slate-400">估算落点距网</span><b class="font-mono text-emerald-300">' + sim.landing_from_net + ' m</b></div>' +
                    '</div>' +
                    '<div class="text-[10px] text-slate-400 mt-2">注：基于单机位二维手腕速度与挥拍仰角进行物理情景估算，未直接测量球体旋转，不能据此判断压线界内外。</div>' +
                '</div>' +
            '</div>';

        drawCourtSimulationCanvas($('#ck_sim_canvas'), sim);

        if (window.echarts && state.metrics.series && state.metrics.series.length) {
            if (state.chartCurve) state.chartCurve.dispose();
            state.chartCurve = echarts.init($('#ck_echarts_curve'));
            const s = state.metrics.series;
            state.chartCurve.setOption({
                backgroundColor: 'transparent',
                tooltip: { trigger: 'axis' },
                legend: { textStyle: { color: '#cbd5e1', fontSize: 11 }, top: 0 },
                grid: { left: 42, right: 44, top: 36, bottom: 28 },
                xAxis: {
                    type: 'category',
                    data: s.map(p => (p.rel_ms >= 0 ? '+' : '') + p.rel_ms + 'ms'),
                    axisLabel: { color: '#94a3b8', fontSize: 10 },
                    axisLine: { lineStyle: { color: '#1e3a4c' } },
                },
                yAxis: [
                    { type: 'value', name: '速度', nameTextStyle: { color: '#94a3b8', fontSize: 10 }, axisLabel: { color: '#94a3b8', fontSize: 10 }, splitLine: { lineStyle: { color: '#122938' } } },
                    { type: 'value', name: '膝角°', min: 90, max: 185, nameTextStyle: { color: '#94a3b8', fontSize: 10 }, axisLabel: { color: '#94a3b8', fontSize: 10 }, splitLine: { show: false } },
                ],
                series: [
                    { name: '手腕挥拍速度', type: 'line', smooth: true, showSymbol: false, lineStyle: { width: 2.5, color: '#ff9b3d' }, areaStyle: { color: 'rgba(255,155,61,0.12)' }, data: s.map(p => p.wristSpeed) },
                    { name: '躯干转体速率', type: 'line', smooth: true, showSymbol: false, lineStyle: { width: 2, color: '#38e8ff' }, data: s.map(p => Math.round(p.torsoRotVel * 4 * 100) / 100) },
                    { name: '支撑腿膝角(°)', type: 'line', smooth: true, showSymbol: false, yAxisIndex: 1, lineStyle: { width: 2, type: 'dashed', color: '#34d399' }, data: s.map(p => p.loadKneeAng) },
                ],
            });
        }
    };

    // TAB 4: 教练深度诊断报告（亮点 / 不足 / 改进建议 & 专项训练处方）
    const renderCoachPanel = () => {
        const panel = $('#ck_panel_coach');
        const diag = state.diagnosis;
        if (!diag) {
            panel.innerHTML = '<div class="rounded-2xl bg-[#091c29] border border-cyan-950 p-12 text-center">' +
                '<div class="text-3xl mb-2">🏆</div>' +
                '<div class="text-sm text-slate-200 font-medium">还没有生成动作诊断报告</div>' +
                '<div class="text-xs text-slate-400 mt-1">可点击「一键骨架追踪与动作分析」（内置本地生物力学专家引擎，零 API Key），或「AI 视觉教练点评」（多模态大模型深度点评）</div>' +
                '<div class="mt-4 flex flex-wrap justify-center gap-3">' +
                    '<button id="ck_coach_pose" class="px-4 py-2 text-xs font-bold rounded-xl bg-cyan-400 text-slate-950">🦴 本地骨架专家诊断</button>' +
                    '<button id="ck_coach_web" class="px-4 py-2 text-xs font-bold rounded-xl bg-violet-500 text-white">✨ AI Pro 网页版协作（0费用）</button>' +
                    '<button id="ck_coach_ai" class="px-4 py-2 text-xs font-bold rounded-xl bg-amber-400 text-slate-950">' + (videoMeta.ai_gemini_native ? '🎬 Gemini整片视频API' : '🤖 AI视觉教练API') + '</button>' +
                '</div>' +
            '</div>';
            $('#ck_coach_pose').onclick = () => runPosePipeline();
            $('#ck_coach_web').onclick = () => openGeminiWebCollabModal();
            $('#ck_coach_ai').onclick = () => runAICoach();
            return;
        }

        const strengths = Array.isArray(diag.strengths) ? diag.strengths : [];
        const weaknesses = Array.isArray(diag.weaknesses) ? diag.weaknesses : [];
        const suggestions = Array.isArray(diag.suggestions) ? diag.suggestions : [];
        const phases = Array.isArray(diag.phases) ? diag.phases : [];
        const bm = engineBadgeMeta(diag);

        panel.innerHTML =
            '<div class="space-y-5">' +
                // 总评 + 五维雷达
                '<div class="rounded-2xl bg-[#091c29] border border-cyan-900/70 p-5 grid grid-cols-1 md:grid-cols-12 gap-5 items-center">' +
                    '<div class="md:col-span-7 space-y-3">' +
                        '<div class="flex flex-wrap items-center gap-2">' +
                            '<span class="px-2.5 py-0.5 text-[11px] font-bold rounded-full border ' + bm.cls + '">' + escTopic(bm.label) + '</span>' +
                            '<span class="px-2.5 py-0.5 text-[11px] rounded-full bg-slate-800 text-slate-200">' + escTopic(diag.level_estimate || '') + '</span>' +
                        '</div>' +
                        '<div class="flex items-baseline gap-3">' +
                            '<div class="text-4xl font-black text-cyan-300 font-mono">' + (diag.overall_score || 0) + '<span class="text-sm font-normal text-slate-400 ml-1">/ 100</span></div>' +
                            '<div class="text-lg font-bold text-white">' + escTopic(diag.shot_type_detected || '') + '</div>' +
                        '</div>' +
                        '<p class="text-sm text-slate-200 leading-relaxed bg-[#06131c] p-3.5 rounded-xl border border-slate-800">' + escTopic(diag.summary || '') + '</p>' +
                        '<div class="flex flex-wrap gap-2 pt-1">' +
                            '<button id="ck_copy_md" class="px-3 py-1.5 text-xs rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700">📋 复制 Markdown 报告</button>' +
                            '<button id="ck_coach_web_up" class="px-3 py-1.5 text-xs rounded-lg bg-violet-500/20 hover:bg-violet-500/30 text-violet-200 border border-violet-400/40">✨ AI Pro 网页版协作导入</button>' +
                            '<button id="ck_upgrade_ai" class="px-3 py-1.5 text-xs rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-400/40">' + (videoMeta.ai_gemini_native ? '🎬 Gemini整片视频一键分析' : '🤖 AI视觉API一键点评') + '</button>' +
                        '</div>' +
                    '</div>' +
                    '<div class="md:col-span-5"><div id="ck_echarts_radar" class="w-full h-[250px]"></div></div>' +
                '</div>' +

                // 亮点 + 不足 双栏
                '<div class="grid grid-cols-1 md:grid-cols-2 gap-5">' +
                    '<div class="rounded-2xl bg-[#091c29] border border-emerald-500/30 p-5">' +
                        '<h3 class="text-sm font-bold text-emerald-300 mb-3 flex items-center gap-1.5">✅ 动作亮点（值得保持）</h3>' +
                        '<div class="space-y-3">' +
                            (strengths.length ? strengths.map(s =>
                                '<div class="p-3 rounded-xl bg-emerald-950/30 border border-emerald-500/20">' +
                                    '<div class="text-xs font-bold text-emerald-200">' + escTopic(s.title) + '</div>' +
                                    '<div class="text-xs text-slate-300 mt-1 leading-relaxed">' + escTopic(s.detail) + '</div>' +
                                '</div>'
                            ).join('') : '<div class="text-xs text-slate-400">暂无记录</div>') +
                        '</div>' +
                    '</div>' +

                    '<div class="rounded-2xl bg-[#091c29] border border-amber-500/35 p-5">' +
                        '<h3 class="text-sm font-bold text-amber-300 mb-3 flex items-center gap-1.5">⚠️ 不足之处（按优先度排序 · 点击定位问题帧）</h3>' +
                        '<div class="space-y-3">' +
                            (weaknesses.length ? weaknesses.map(w => {
                                const sec = w.time_sec != null ? w.time_sec : (state.metrics && state.metrics.phases && state.metrics.phases[(w.frame_index || 1) - 1] ? state.metrics.phases[(w.frame_index || 1) - 1].time_sec : null);
                                return '<div data-coach-jump="' + (sec != null ? sec : '') + '" class="p-3 rounded-xl bg-amber-950/25 border border-amber-500/25 hover:border-amber-400 cursor-pointer transition">' +
                                    '<div class="flex items-center gap-2">' +
                                        '<span class="px-1.5 py-0.5 text-[10px] font-bold rounded ' + (w.priority === 'P0' ? 'bg-red-500/30 text-red-200' : 'bg-amber-500/25 text-amber-200') + '">' + escTopic(w.priority || 'P1') + '</span>' +
                                        '<span class="text-xs font-bold text-white">' + escTopic(w.title) + '</span>' +
                                        (sec != null ? '<span class="ml-auto text-[10px] font-mono text-cyan-300">定位画面 ↗</span>' : '') +
                                    '</div>' +
                                    '<div class="text-xs text-slate-200 mt-1.5 leading-relaxed">' + escTopic(w.detail) + '</div>' +
                                    (w.impact ? '<div class="text-[11px] text-amber-200/80 mt-1">⚡ 实战影响：' + escTopic(w.impact) + '</div>' : '') +
                                '</div>';
                            }).join('') : '<div class="text-xs text-slate-400">暂无明显短板</div>') +
                        '</div>' +
                    '</div>' +
                '</div>' +

                // 针对性改进建议 & 专项训练处方
                '<div class="rounded-2xl bg-[#091c29] border border-cyan-500/35 p-5">' +
                    '<h3 class="text-sm font-bold text-cyan-300 mb-3">🎯 针对性改进建议 & 专项训练处方（Drills）</h3>' +
                    '<div class="grid grid-cols-1 md:grid-cols-2 gap-3.5">' +
                        suggestions.map((sg, idx) =>
                            '<div class="p-4 rounded-xl bg-[#06131c] border border-cyan-950">' +
                                '<div class="text-xs font-bold text-white">' + (idx + 1) + '. ' + escTopic(sg.title) + '</div>' +
                                (sg.cue ? '<div class="mt-2 px-2.5 py-1.5 rounded-lg bg-cyan-500/15 border border-cyan-400/30 text-xs text-cyan-200 font-medium">💡 ' + escTopic(sg.cue) + '</div>' : '') +
                                (sg.steps ? '<div class="text-xs text-slate-300 mt-2 leading-relaxed"><b class="text-slate-200">调整要点：</b>' + escTopic(sg.steps) + '</div>' : '') +
                                (sg.drill ? '<div class="text-xs text-emerald-300/90 mt-2 leading-relaxed"><b>🏋️ 专项训练：</b>' + escTopic(sg.drill) + '</div>' : '') +
                            '</div>'
                        ).join('') +
                    '</div>' +
                '</div>' +

                // 5 阶段动作细拆
                (phases.length ? '<div class="rounded-2xl bg-[#091c29] border border-cyan-950 p-5">' +
                    '<h3 class="text-sm font-bold text-slate-200 mb-3">🎞️ 分阶段动作表现清单</h3>' +
                    '<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">' +
                        phases.map((ph, i) => {
                            const sec = ph.time_sec != null ? ph.time_sec : (state.metrics && state.metrics.phases && state.metrics.phases[i] ? state.metrics.phases[i].time_sec : null);
                            return '<div data-coach-jump="' + (sec != null ? sec : '') + '" class="p-3 rounded-xl bg-[#06131c] border border-slate-800 hover:border-cyan-500/60 cursor-pointer transition">' +
                                '<div class="text-[10px] font-mono text-cyan-400">' + escTopic(ph.stage || ('0' + (i + 1))) + '</div>' +
                                '<div class="text-xs font-bold text-white mt-0.5">' + escTopic(ph.name) + '</div>' +
                                '<div class="text-[11px] text-slate-300 mt-1.5 leading-relaxed">' + escTopic(ph.observation || ph.detail || '') + '</div>' +
                            '</div>';
                        }).join('') +
                    '</div>' +
                '</div>' : '') +
            '</div>';

        // 渲染五维能力雷达图
        if (window.echarts && diag.radar) {
            if (state.chartRadar) state.chartRadar.dispose();
            state.chartRadar = echarts.init($('#ck_echarts_radar'));
            state.chartRadar.setOption({
                backgroundColor: 'transparent',
                radar: {
                    radius: '68%',
                    indicator: [
                        { name: '下肢蹬转', max: 100 },
                        { name: '动力链传导', max: 100 },
                        { name: '引拍与平衡', max: 100 },
                        { name: '触球结构', max: 100 },
                        { name: '随挥收拍', max: 100 },
                    ],
                    axisName: { color: '#94a3b8', fontSize: 11 },
                    splitArea: { areaStyle: { color: ['rgba(56,232,255,0.03)', 'rgba(56,232,255,0.07)'] } },
                    splitLine: { lineStyle: { color: '#1b3b4f' } },
                    axisLine: { lineStyle: { color: '#1b3b4f' } },
                },
                series: [{
                    type: 'radar',
                    data: [{
                        value: [
                            diag.radar.lower_body || 70,
                            diag.radar.kinetic_chain || 70,
                            diag.radar.preparation || 70,
                            diag.radar.contact || 70,
                            diag.radar.follow_through || 70,
                        ],
                        lineStyle: { color: '#38e8ff', width: 2 },
                        itemStyle: { color: '#ff9b3d' },
                        areaStyle: { color: 'rgba(56, 232, 255, 0.22)' },
                    }],
                }],
            });
        }

        panel.querySelectorAll('[data-coach-jump]').forEach(el => {
            if (el.dataset.coachJump !== '') el.onclick = () => jumpToTime(parseFloat(el.dataset.coachJump));
        });
        $('#ck_coach_web_up')?.addEventListener('click', () => openGeminiWebCollabModal());
        $('#ck_upgrade_ai')?.addEventListener('click', () => runAICoach());
        $('#ck_copy_md')?.addEventListener('click', () => {
            const md = [
                `# 网球高光动作诊断：${hl.title}`,
                `- 动作类型：${diag.shot_type_detected || ''} | 综合评分：${diag.overall_score || '-'} 分 (${diag.level_estimate || ''})`,
                `- 总评：${diag.summary || ''}`,
                `\n## 动作亮点`,
                ...strengths.map(s => `- **${s.title}**：${s.detail}`),
                `\n## 不足之处`,
                ...weaknesses.map(w => `- **[${w.priority || 'P1'}] ${w.title}**：${w.detail}${w.impact ? '（影响：' + w.impact + '）' : ''}`),
                `\n## 改进建议与训练处方`,
                ...suggestions.map((sg, i) => `${i + 1}. **${sg.title}**\n   - 口诀：${sg.cue || ''}\n   - 要点：${sg.steps || ''}\n   - 训练：${sg.drill || ''}`),
            ].join('\n');
            navigator.clipboard.writeText(md).then(() => alert('已复制 Markdown 教练报告到剪贴板！')).catch(() => alert('复制失败，请手动选中复制'));
        });
    };

    // Tab 切换
    const switchTab = tab => {
        state.tab = tab;
        if (state.chainTimer && tab !== 'chain') { clearInterval(state.chainTimer); state.chainTimer = null; }
        $$('.ck-tab').forEach(b => {
            const on = b.dataset.ckTab === tab;
            b.className = 'ck-tab px-3.5 py-1.5 text-xs font-semibold rounded-lg transition ' +
                (on ? 'bg-cyan-400 text-slate-950 shadow' : 'text-slate-300 hover:bg-slate-800');
        });
        for (const t of ['replay', 'chain', 'curve', 'coach']) {
            $('#ck_panel_' + t).classList.toggle('hidden', t !== tab);
        }
        if (tab === 'replay') { renderReplaySidebar(); setTimeout(drawOverlay, 50); }
        if (tab === 'chain') renderChainPanel();
        if (tab === 'curve') renderCurvePanel();
        if (tab === 'coach') renderCoachPanel();
    };

    // 核心流水线：浏览器 MediaPipe Pose 逐帧扫描 + 生物力学计算 + 自动存库
    const runPosePipeline = async manualImpactSec => {
        const btn = $('#ck_run_pose');
        btn.disabled = true;
        try {
            setStatus(true, '正在加载 33 点姿态骨架引擎...', 8);
            const landmarker = await loadMediaPipePose(msg => setStatus(true, msg, 18));

            setStatus(true, '正在准备高光视频帧缓冲...', 24);
            // 使用独立离屏 video 元素逐帧安全扫描，不干扰主播放器
            const scanVid = document.createElement('video');
            scanVid.src = clipURL;
            scanVid.muted = true;
            scanVid.playsInline = true;
            scanVid.crossOrigin = 'anonymous';
            await new Promise((resolve, reject) => {
                scanVid.onloadedmetadata = resolve;
                scanVid.onerror = () => reject(new Error('无法加载高光视频'));
            });

            const dur = scanVid.duration || hl.duration_sec || 4;
            const hintLocal = manualImpactSec != null
                ? manualImpactSec
                : (hl.peak_hit_sec >= hl.start_sec && hl.peak_hit_sec <= hl.end_sec ? hl.peak_hit_sec - hl.start_sec : dur * 0.55);

            // 若片段较长（>5s），围绕触球核心前后扫描 [-1.8s, +1.2s] 共 ~3秒高密度帧；短片段扫全片
            const winStart = dur > 5.0 ? Math.max(0.05, hintLocal - 1.8) : 0.05;
            const winEnd = dur > 5.0 ? Math.min(dur - 0.05, hintLocal + 1.2) : Math.max(0.2, dur - 0.05);
            const sampleFPS = 18;
            const stepSec = 1 / sampleFPS;
            const totalSteps = Math.max(12, Math.min(72, Math.floor((winEnd - winStart) / stepSec) + 1));

            const offCanvas = document.createElement('canvas');
            const scaleW = Math.min(640, scanVid.videoWidth || 640);
            const scaleH = Math.round(scaleW * ((scanVid.videoHeight || 360) / (scanVid.videoWidth || 640)));
            offCanvas.width = scaleW;
            offCanvas.height = scaleH;
            const offCtx = offCanvas.getContext('2d');

            const frames = [];
            let prevHip = null;

            for (let i = 0; i < totalSteps; i++) {
                const t = Math.min(winEnd, winStart + i * stepSec);
                await new Promise(resolve => {
                    const onSeeked = () => { scanVid.removeEventListener('seeked', onSeeked); resolve(); };
                    scanVid.addEventListener('seeked', onSeeked);
                    scanVid.currentTime = t;
                });
                offCtx.drawImage(scanVid, 0, 0, scaleW, scaleH);
                const res = landmarker.detect(offCanvas);
                const lm = res && res.landmarks && res.landmarks.length ? pickPrimaryPose(res.landmarks, prevHip) : null;
                if (lm && lm[23] && lm[24]) {
                    prevHip = { x: (lm[23].x + lm[24].x) / 2, y: (lm[23].y + lm[24].y) / 2 };
                    frames.push({ t: Math.round(t * 1000) / 1000, lm: compactLandmarks(lm) });
                }
                const pct = 28 + Math.round(((i + 1) / totalSteps) * 58);
                setStatus(true, `逐帧骨架追踪中 ${i + 1}/${totalSteps} 帧（已捕获 ${frames.length} 帧有效姿态）...`, pct);
            }

            if (frames.length < 5) {
                throw new Error('画面中未能稳定检测到清晰人体骨架（可能是机位过远、背光或人物被遮挡）。你可以直接点击「AI 视觉教练点评」使用视觉大模型分析！');
            }

            // 轻度指数平滑抑制单帧抖动
            for (let i = 1; i < frames.length; i++) {
                for (let j = 0; j < frames[i].lm.length; j++) {
                    const a = frames[i - 1].lm[j], b = frames[i].lm[j];
                    if (a && b && Math.hypot(b.x - a.x, b.y - a.y) < 0.12) {
                        b.x = Math.round((a.x * 0.25 + b.x * 0.75) * 10000) / 10000;
                        b.y = Math.round((a.y * 0.25 + b.y * 0.75) * 10000) / 10000;
                    }
                }
            }

            setStatus(true, '计算发力动力链角度、速度曲线与教练诊断...', 90);
            const result = computeBiomechanicsAndDiagnosis(frames, {
                aspect: (scanVid.videoWidth || 16) / (scanVid.videoHeight || 9),
                fps,
                shotType: state.shotType,
                handedness: state.handedness,
                hintImpactLocalSec: hintLocal,
                manualImpactSec,
            });
            if (!result) throw new Error('有效骨架帧不足，无法完成生物力学计算');

            state.poseFrames = frames;
            state.metrics = result.metrics;
            // 若已有 AI / Gemini 深度教练报告，保留该报告，仅在尚无外部 AI 报告时写入本地生物力学诊断
            if (!isExternalAI(state.diagnosis)) {
                state.diagnosis = result.diagnosis;
            }

            setStatus(true, '保存骨架与动作诊断结果到数据库...', 96);
            const savePayload = {
                shot_type: state.shotType,
                handedness: state.handedness,
                peak_hit_sec: Math.round((hl.start_sec + result.metrics.impact_sec) * 100) / 100,
                pose_data_json: JSON.stringify(frames),
                metrics_json: JSON.stringify(result.metrics),
            };
            if (!isExternalAI(state.diagnosis)) {
                savePayload.ai_analysis_json = JSON.stringify(result.diagnosis);
                savePayload.ai_model = '';
            }
            await api('PUT', '/api/tennis/video-library/' + videoMeta.id + '/highlights/' + hl.id, savePayload);

            setStatus(false);
            btn.textContent = '🦴 重新骨架追踪';
            renderReplaySidebar();
            if (state.tab === 'replay') {
                jumpToTime(result.metrics.impact_sec);
            } else {
                switchTab(state.tab);
            }
        } catch (err) {
            setStatus(false);
            alert('骨架分析提示：\n' + (err && err.message ? err.message : String(err)));
        } finally {
            btn.disabled = false;
        }
    };

    // 多模态 AI 视觉教练深度点评（Gemini 官方接口自动直传整段高光 MP4，其他接口传 6 张关键帧）
    const runAICoach = async () => {
        const btn = $('#ck_run_ai');
        btn.disabled = true;
        try {
            const statusMsg = videoMeta.ai_gemini_native
                ? '正在通过 Gemini 原生通道直传整段高光 MP4（含击球声）+ 骨架角度进行职业教练分析（约 15~35 秒）...'
                : '正在抽取 6 个动作关键帧并请求多模态 AI 视觉教练深度点评（约 10~30 秒）...';
            setStatus(true, statusMsg, 42);
            const focusSec = state.metrics && state.metrics.impact_sec ? state.metrics.impact_sec : (video.currentTime || 0);
            const res = await api('POST', '/api/tennis/video-library/' + videoMeta.id + '/highlights/' + hl.id + '/ai-coach', {
                shot_type: state.shotType,
                handedness: state.handedness,
                focus_sec: focusSec,
                metrics: state.metrics ? {
                    knee_min_deg: state.metrics.knee_min_deg,
                    knee_impact_deg: state.metrics.knee_impact_deg,
                    knee_ext_delta: state.metrics.knee_ext_delta,
                    hip_lift_pct: state.metrics.hip_lift_pct,
                    elbow_impact_deg: state.metrics.elbow_impact_deg,
                    leg_to_impact_ms: state.metrics.leg_to_impact_ms,
                    follow_wrist_height: state.metrics.follow_wrist_height,
                    head_sway_pct: state.metrics.head_sway_pct,
                } : null,
            });
            setStatus(false);
            if (res && res.analysis) {
                state.diagnosis = res.analysis;
                hl.ai_model = res.model || '';
                switchTab('coach');
            }
        } catch (err) {
            setStatus(false);
            alert(err && err.message ? err.message : String(err));
        } finally {
            btn.disabled = false;
        }
    };

    // 构造给 Google AI Pro 网页版的满血教练 Prompt（自动注入本段实测骨架数据）
    const buildGeminiWebPrompt = notes => {
        const shotText = SHOT_TYPE_LABELS[state.shotType] || state.shotType;
        const handText = state.handedness === 'left' ? '左手持拍' : '右手持拍';
        const metricsBlock = state.metrics ? [
            '【本机 33 点 MediaPipe 骨架实测二维参考数据】',
            `- 支撑腿膝角变化：${state.metrics.knee_min_deg}° → ${state.metrics.knee_impact_deg}°（伸展 +${state.metrics.knee_ext_delta}°，髋部上移 ${state.metrics.hip_lift_pct}% 躯干高）`,
            `- 触球定格帧：片段第 ${state.metrics.impact_sec}s，持拍臂肘角 ${state.metrics.elbow_impact_deg}°`,
            `- 动力链传导差（蹬转峰值领先触球）：${state.metrics.leg_to_impact_ms} ms`,
            `- 随挥收拍高度（相对肩线）：${Math.round((state.metrics.follow_wrist_height || 0) * 100)}% 躯干高`,
            `- 头部横向晃动：${state.metrics.head_sway_pct}% 躯干高`,
        ].join('\n') : '（暂未跑本地骨架数据，请直接以你观察到的完整视频动作与击球声为准）';

        return `你是一位 ATP/WTA 级别的资深网球生物力学与技术教练。
请仔细观看我上传的这段网球高光视频（注意观察完整连续动作节奏、分腿步与步法移动、握拍与拍面角度、引拍到前挥的流畅度、击球声音甜区表现、球路深度与随挥平衡），并结合下方实测骨架数据，给我一份专业、精准、可直接照着练的中文诊断报告。

【基本信息】
- 片段标题：${hl.title}（时长 ${(hl.duration_sec || 0).toFixed(1)} 秒，约 ${hl.hit_count || 1} 拍）
- 击球类型：${shotText}
- 持拍手：${handText}
${notes ? '- 我的自述困惑：' + notes + '\n' : ''}${metricsBlock}

【输出格式要求】
请严格输出一个合法 JSON 代码块（\`\`\`json ... \`\`\`），字段如下，方便我直接导入回本地复盘系统渲染雷达图与问题帧跳转：
\`\`\`json
{
  "engine": "gemini-web-pro",
  "shot_type_detected": "具体识别出的技术动作，如：半开放式站位正手上旋抽球",
  "overall_score": 80,
  "level_estimate": "NTRP 3.5~4.0 进阶实战",
  "summary": "2~3 句总评，一针见血点出最大亮点、击球甜区/节奏质量，以及最优先要改的 1 个核心瓶颈",
  "radar": {
    "lower_body": 78,
    "kinetic_chain": 75,
    "preparation": 82,
    "contact": 80,
    "follow_through": 81
  },
  "phases": [
    { "stage": "01", "name": "屈膝准备", "time_sec": 0.6, "status": "good", "observation": "结合视频具体观察", "detail": "细节说明" },
    { "stage": "02", "name": "引拍转肩", "time_sec": 1.0, "status": "good", "observation": "...", "detail": "..." },
    { "stage": "03", "name": "蹬伸转髋", "time_sec": 1.3, "status": "warn", "observation": "...", "detail": "..." },
    { "stage": "04", "name": "挥拍触球", "time_sec": 1.5, "status": "good", "observation": "...", "detail": "..." },
    { "stage": "05", "name": "随挥收拍", "time_sec": 1.9, "status": "warn", "observation": "...", "detail": "..." }
  ],
  "strengths": [
    { "title": "亮点标题", "detail": "结合画面/声音/生物力学具体说明做得好的地方" }
  ],
  "weaknesses": [
    { "priority": "P0", "title": "最核心不足", "time_sec": 1.4, "detail": "指出具体秒数和部位出了什么问题", "impact": "对球质、失误率或伤病的影响" }
  ],
  "suggestions": [
    { "title": "改进建议标题", "cue": "一句话场上自我检查口诀", "steps": "具体动作调整步骤", "drill": "配套专项训练方法与组数" }
  ]
}
\`\`\`
请给出 3~4 条 weaknesses（按 P0/P1/P2 排序，填准片段内 time_sec 秒数）和一一对应的 suggestions。JSON 代码块之外你也可以自由补充额外教练叮嘱。`;
    };

    // 解析粘贴回来的 Gemini 网页版结果（优先提取 JSON，兼容纯文本 Markdown 降级）
    const parseImportedGeminiReport = rawText => {
        const txt = String(rawText || '').trim();
        if (!txt) throw new Error('请先粘贴 Gemini 返回的分析内容');

        let jsonStr = '';
        const fence = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
        if (fence && fence[1]) {
            jsonStr = fence[1].trim();
        } else {
            const s = txt.indexOf('{'), e = txt.lastIndexOf('}');
            if (s >= 0 && e > s) jsonStr = txt.slice(s, e + 1);
        }

        let parsed = null;
        if (jsonStr) {
            try { parsed = JSON.parse(jsonStr); } catch (err) {
                // 尝试容错清理尾逗号
                try { parsed = JSON.parse(jsonStr.replace(/,\s*([}\]])/g, '$1')); } catch (e2) {}
            }
        }

        if (!parsed || typeof parsed !== 'object') {
            // 纯文本 Markdown 降级包装，确保绝不报错丢内容
            parsed = {
                shot_type_detected: SHOT_TYPE_LABELS[state.shotType] || '网球击球分析',
                overall_score: 78,
                level_estimate: 'Google AI Pro 深度点评',
                summary: txt.slice(0, 600),
                radar: { lower_body: 76, kinetic_chain: 76, preparation: 78, contact: 78, follow_through: 76 },
                phases: [],
                strengths: [{ title: 'Gemini 完整点评原文', detail: txt }],
                weaknesses: [],
                suggestions: [],
            };
        }

        parsed.engine = 'gemini-web-pro';
        parsed.model = 'Google AI Pro (Web)';
        parsed.analyzed_at = Date.now();
        if (!parsed.radar) {
            parsed.radar = { lower_body: 75, kinetic_chain: 75, preparation: 75, contact: 75, follow_through: 75 };
        }
        return parsed;
    };

    // 打开 Google AI Pro 网页版协作弹窗（0 API 费，直接拖整段高光 MP4 分析 + 一键回填）
    const openGeminiWebCollabModal = () => {
        const wrap = document.createElement('div');
        wrap.id = 'ckGeminiCollabModal';
        const clipPathText = hl.clip_abs_path || hl.clip_path || '';
        wrap.innerHTML =
            '<div class="fixed inset-0 z-[70] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4" data-gc-bd>' +
                '<div class="bg-[#081924] text-slate-100 border border-violet-500/40 rounded-2xl shadow-2xl w-[780px] max-w-[96vw] max-h-[90vh] flex flex-col overflow-hidden" onclick="event.stopPropagation()">' +
                    '<div class="px-5 py-3.5 bg-[#051018] border-b border-violet-950 flex items-center justify-between">' +
                        '<div>' +
                            '<div class="text-[10px] font-mono tracking-widest text-violet-300">GOOGLE AI PRO · FULL-VIDEO COLLABORATION</div>' +
                            '<h3 class="text-base font-bold text-white">✨ AI Pro 网页版满血协作（0 额外 API 费用 · 直接看整段高光视频）</h3>' +
                        '</div>' +
                        '<button data-gc-close class="text-slate-400 hover:text-white text-lg px-2">✕</button>' +
                    '</div>' +
                    '<div class="flex-1 overflow-y-auto p-5 space-y-4 text-xs">' +
                        // Step 1
                        '<div class="p-4 rounded-xl bg-[#0c2130] border border-slate-800 space-y-2.5">' +
                            '<div class="font-bold text-cyan-300 text-sm">第 1 步 · 定位高光 MP4 并拖进 Gemini 网页版</div>' +
                            '<div class="font-mono text-[11px] bg-[#051018] text-slate-300 px-3 py-2 rounded-lg border border-slate-800 break-all">' + escTopic(clipPathText) + '</div>' +
                            '<div class="flex flex-wrap gap-2">' +
                                '<button id="gc_reveal" class="px-3.5 py-1.5 rounded-lg bg-cyan-500 text-slate-950 font-bold hover:bg-cyan-400">📂 在文件夹中选中此 MP4</button>' +
                                '<a href="https://gemini.google.com/app" target="_blank" rel="noopener" class="px-3.5 py-1.5 rounded-lg bg-violet-600 text-white font-semibold hover:bg-violet-500">🌐 打开 gemini.google.com ↗</a>' +
                            '</div>' +
                        '</div>' +
                        // Step 2
                        '<div class="p-4 rounded-xl bg-[#0c2130] border border-slate-800 space-y-2.5">' +
                            '<div class="flex items-center justify-between">' +
                                '<div class="font-bold text-cyan-300 text-sm">第 2 步 · 复制专业教练 Prompt（已自动注入本段实测骨架数据）</div>' +
                                '<button id="gc_copy_prompt" class="px-3.5 py-1.5 rounded-lg bg-emerald-500 text-slate-950 font-bold hover:bg-emerald-400">📋 一键复制完整 Prompt</button>' +
                            '</div>' +
                            '<input id="gc_notes" class="w-full px-3 py-2 rounded-lg bg-[#051018] border border-slate-700 text-slate-100 text-xs focus:outline-none focus:border-violet-400" placeholder="可选：补充你的自述困惑（例如：正手总觉得借不上力 / 击球经常偏高出界）">' +
                            '<textarea id="gc_prompt" rows="6" readonly class="w-full px-3 py-2 rounded-lg bg-[#051018] border border-slate-800 text-slate-300 font-mono text-[11px] leading-relaxed"></textarea>' +
                        '</div>' +
                        // Step 3
                        '<div class="p-4 rounded-xl bg-[#0c2130] border border-violet-500/30 space-y-2.5">' +
                            '<div class="font-bold text-violet-300 text-sm">第 3 步 · 把 Gemini 的回复粘贴到下方，一键导入渲染并存档</div>' +
                            '<textarea id="gc_paste" rows="6" class="w-full px-3 py-2 rounded-lg bg-[#051018] border border-violet-700/60 text-slate-100 font-mono text-[11px] focus:outline-none focus:border-violet-400" placeholder="直接把 Gemini 回复整段粘贴进来即可（自动提取 JSON 代码块并渲染五维雷达图、P0/P1/P2 问题帧跳转卡片与训练处方）..."></textarea>' +
                        '</div>' +
                    '</div>' +
                    '<div class="px-5 py-3.5 bg-[#051018] border-t border-slate-800 flex items-center justify-between">' +
                        '<span class="text-[11px] text-slate-400">💡 提示：你在 Gemini 网页里还可以继续多轮追问，最后把最终版报告贴回来保存！</span>' +
                        '<div class="flex gap-2">' +
                            '<button data-gc-close class="px-4 py-2 text-xs rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200">关闭</button>' +
                            '<button id="gc_import" class="px-4 py-2 text-xs font-bold rounded-lg bg-gradient-to-r from-violet-500 to-fuchsia-500 text-white hover:from-violet-400 hover:to-fuchsia-400">📥 导入报告并保存到本片段</button>' +
                        '</div>' +
                    '</div>' +
                '</div>' +
            '</div>';
        document.body.appendChild(wrap);

        const closeModal = () => wrap.remove();
        wrap.querySelectorAll('[data-gc-close]').forEach(el => el.onclick = closeModal);
        wrap.querySelector('[data-gc-bd]').onclick = e => { if (e.target === e.currentTarget) closeModal(); };

        const promptBox = wrap.querySelector('#gc_prompt');
        const notesInput = wrap.querySelector('#gc_notes');
        const refreshPrompt = () => { promptBox.value = buildGeminiWebPrompt(notesInput.value.trim()); };
        refreshPrompt();
        notesInput.oninput = refreshPrompt;

        wrap.querySelector('#gc_reveal').onclick = async () => {
            try {
                await api('POST', '/api/tennis/video-library/' + videoMeta.id + '/highlights/' + hl.id + '/reveal', {});
            } catch (err) {
                alert('打开文件夹失败（可手动复制上方路径）: ' + (err && err.message ? err.message : err));
            }
        };
        wrap.querySelector('#gc_copy_prompt').onclick = () => {
            const btn = wrap.querySelector('#gc_copy_prompt');
            navigator.clipboard.writeText(promptBox.value).then(() => {
                btn.textContent = '✅ 已复制，去 Gemini 粘贴吧！';
                setTimeout(() => { btn.textContent = '📋 一键复制完整 Prompt'; }, 2500);
            }).catch(() => {
                promptBox.select();
                document.execCommand('copy');
                btn.textContent = '✅ 已复制！';
            });
        };
        wrap.querySelector('#gc_import').onclick = async () => {
            const importBtn = wrap.querySelector('#gc_import');
            try {
                const parsed = parseImportedGeminiReport(wrap.querySelector('#gc_paste').value);
                importBtn.disabled = true;
                importBtn.textContent = '保存中...';
                await api('PUT', '/api/tennis/video-library/' + videoMeta.id + '/highlights/' + hl.id, {
                    shot_type: state.shotType,
                    handedness: state.handedness,
                    ai_analysis_json: JSON.stringify(parsed),
                    ai_model: 'Google AI Pro (Web)',
                });
                state.diagnosis = parsed;
                hl.ai_model = 'Google AI Pro (Web)';
                closeModal();
                switchTab('coach');
            } catch (err) {
                importBtn.disabled = false;
                importBtn.textContent = '📥 导入报告并保存到本片段';
                alert('导入失败: ' + (err && err.message ? err.message : err));
            }
        };
    };

    // 绑定所有交互控件
    $('#ck_close').onclick = cleanup;
    $$('.ck-tab').forEach(b => b.onclick = () => switchTab(b.dataset.ckTab));
    $('#ck_run_pose').onclick = () => runPosePipeline(null);
    $('#ck_open_web_pro').onclick = () => openGeminiWebCollabModal();
    $('#ck_run_ai').onclick = () => runAICoach();

    $('#ck_shot').onchange = e => {
        state.shotType = e.target.value;
        if (state.poseFrames.length && state.metrics) {
            const recalc = computeBiomechanicsAndDiagnosis(state.poseFrames, {
                aspect: state.metrics.aspect, fps, shotType: state.shotType, handedness: state.handedness,
                manualImpactSec: state.metrics.impact_sec,
            });
            if (recalc) {
                state.metrics = recalc.metrics;
                if (!isExternalAI(state.diagnosis)) state.diagnosis = recalc.diagnosis;
                switchTab(state.tab);
            }
        }
    };
    $('#ck_hand').onchange = e => {
        state.handedness = e.target.value;
        if (state.poseFrames.length && state.metrics) {
            const recalc = computeBiomechanicsAndDiagnosis(state.poseFrames, {
                aspect: state.metrics.aspect, fps, shotType: state.shotType, handedness: state.handedness,
                manualImpactSec: state.metrics.impact_sec,
            });
            if (recalc) {
                state.metrics = recalc.metrics;
                if (!isExternalAI(state.diagnosis)) state.diagnosis = recalc.diagnosis;
                switchTab(state.tab);
            }
        }
    };

    const togglePlay = () => {
        if (video.paused) {
            video.playbackRate = state.speed;
            video.play().catch(() => {});
            $('#ck_play').textContent = '⏸ 暂停';
        } else {
            video.pause();
            $('#ck_play').textContent = '▶ 播放';
        }
    };
    const stepFrame = delta => {
        video.pause();
        $('#ck_play').textContent = '▶ 播放';
        video.currentTime = Math.max(0, Math.min(video.duration || 999, (video.currentTime || 0) + delta / fps));
    };

    $('#ck_play').onclick = togglePlay;
    $('#ck_step_b5').onclick = () => stepFrame(-5);
    $('#ck_step_b1').onclick = () => stepFrame(-1);
    $('#ck_step_f1').onclick = () => stepFrame(1);
    $('#ck_step_f5').onclick = () => stepFrame(5);
    $('#ck_jump_impact').onclick = () => {
        const t = state.metrics && state.metrics.impact_sec != null ? state.metrics.impact_sec : Math.max(0, hl.peak_hit_sec - hl.start_sec);
        jumpToTime(t);
    };
    $('#ck_mark_impact').onclick = async () => {
        const curT = video.currentTime || 0;
        if (state.poseFrames.length) {
            const recalc = computeBiomechanicsAndDiagnosis(state.poseFrames, {
                aspect: (state.metrics && state.metrics.aspect) || (16 / 9),
                fps, shotType: state.shotType, handedness: state.handedness,
                manualImpactSec: curT,
            });
            if (recalc) {
                state.metrics = recalc.metrics;
                if (!isExternalAI(state.diagnosis)) state.diagnosis = recalc.diagnosis;
                await api('PUT', '/api/tennis/video-library/' + videoMeta.id + '/highlights/' + hl.id, {
                    peak_hit_sec: Math.round((hl.start_sec + curT) * 100) / 100,
                    metrics_json: JSON.stringify(recalc.metrics),
                    ...(!isExternalAI(state.diagnosis) ? { ai_analysis_json: JSON.stringify(recalc.diagnosis) } : {}),
                });
                renderReplaySidebar();
                drawOverlay();
            }
        } else {
            runPosePipeline(curT);
        }
    };

    scrub.oninput = () => {
        if (video.duration > 0) {
            video.pause();
            $('#ck_play').textContent = '▶ 播放';
            video.currentTime = (parseInt(scrub.value, 10) / 1000) * video.duration;
        }
    };
    video.onended = () => { $('#ck_play').textContent = '▶ 播放'; };

    $$('[data-ck-speed]').forEach(btn => {
        btn.onclick = () => {
            state.speed = parseFloat(btn.dataset.ckSpeed);
            video.playbackRate = state.speed;
            $('#ck_hud_fps').textContent = fps + ' FPS × ' + state.speed + 'x';
            $$('[data-ck-speed]').forEach(b => {
                b.className = 'px-2 py-1 text-[11px] font-mono rounded ' +
                    (parseFloat(b.dataset.ckSpeed) === state.speed ? 'bg-cyan-500 text-slate-950 font-bold' : 'bg-slate-800 text-slate-300 hover:bg-slate-700');
            });
        };
    });

    $('#ck_opt_skel').onchange = e => { state.showSkeleton = e.target.checked; };
    $('#ck_opt_trail').onchange = e => { state.showTrail = e.target.checked; };
    $('#ck_opt_ang').onchange = e => { state.showAngles = e.target.checked; };

    function onStudioKeyDown(e) {
        if (!$('#ckStudio')) return;
        if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;
        if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); stepFrame(e.shiftKey ? -5 : -1); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); stepFrame(e.shiftKey ? 5 : 1); }
        else if (e.key === 'i' || e.key === 'I') { $('#ck_jump_impact').click(); }
        else if (e.key === 'Escape') { cleanup(); }
    }
    window.addEventListener('keydown', onStudioKeyDown);

    switchTab('replay');
}
