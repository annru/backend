// ========== 📺 本地影院（Jellyfin 迁移海报墙 · 电影/剧集管理与网页/本机播放） ==========

const __cinemaState = {
    kind: 'all',        // 'all' | 'movie' | 'series'
    watched: 'all',     // 'all' | '0' | '1'
    favorite: false,
    genre: 'all',
    year: 'all',
    sort: 'rating',     // 'rating' | 'year' | 'recent' | 'added' | 'title'
    q: '',
    spotlightIdx: 0,
    searchTimer: null,
};

function escCin(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function cinArtUrl(name) {
    const n = String(name || '').trim();
    if (!n) return '';
    if (/^https?:\/\//i.test(n) || n.startsWith('/api/')) return n;
    return '/api/cinema/art/' + encodeURIComponent(n);
}

function cinFmtDuration(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    if (!s) return '';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (h > 0) return `${h}小时${m}分`;
    return `${Math.max(1, m)}分钟`;
}

function cinFmtClock(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = s % 60;
    const p = n => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${p(m)}:${p(ss)}` : `${p(m)}:${p(ss)}`;
}

function cinFmtSize(bytes) {
    const b = Number(bytes) || 0;
    if (b <= 0) return '';
    if (b >= 1024 * 1024 * 1024) return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(0)} MB`;
    return `${(b / 1024).toFixed(0)} KB`;
}

function cinToast(msg, type = 'success') {
    const el = document.createElement('div');
    const cls = type === 'error'
        ? 'bg-rose-600 text-white'
        : type === 'info'
            ? 'bg-slate-800 text-white'
            : 'bg-emerald-600 text-white';
    el.className = `fixed bottom-6 right-6 z-[95] px-4 py-2.5 rounded-xl shadow-xl text-sm font-medium transition-opacity duration-300 ${cls}`;
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; }, 2800);
    setTimeout(() => { el.remove(); }, 3200);
}

function cinResBadgeClass(res) {
    if (res === '4K') return 'bg-amber-500/90 text-slate-950 font-bold';
    if (res === '1080P') return 'bg-emerald-500/90 text-white font-semibold';
    if (res === '720P') return 'bg-sky-500/90 text-white font-medium';
    return 'bg-slate-700/85 text-slate-200';
}

// ========== 主页面：本地影院海报墙 (#/library/cinema) ==========
async function renderCinemaPage() {
    const view = $('#view');
    const st = __cinemaState;

    const params = new URLSearchParams();
    if (st.kind && st.kind !== 'all') params.set('kind', st.kind);
    if (st.genre && st.genre !== 'all') params.set('genre', st.genre);
    if (st.year && st.year !== 'all') params.set('year', st.year);
    if (st.watched && st.watched !== 'all') params.set('watched', st.watched);
    if (st.favorite) params.set('favorite', '1');
    if (st.q.trim()) params.set('q', st.q.trim());
    if (st.sort) params.set('sort', st.sort);

    let data;
    try {
        data = await api('GET', '/api/cinema/items?' + params.toString());
    } catch (err) {
        view.innerHTML = `<div class="bg-white rounded-2xl p-10 text-center text-rose-600">加载本地影院失败：${escCin(err.message || err)}</div>`;
        return;
    }

    const items = data.items || [];
    const contList = data.continue_watching || [];
    const genres = data.genres || [];
    const years = data.years || [];
    const stats = data.stats || {};
    const settings = data.settings || {};

    // 精选背景横幅候选（有背景图且评分较高的作品）
    const spotlightPool = items.filter(it => it.backdrop_path || it.poster_path);
    const spotlight = spotlightPool.length > 0
        ? spotlightPool[st.spotlightIdx % spotlightPool.length]
        : null;
    const showSpotlight = spotlight && !st.q.trim() && st.genre === 'all' && st.year === 'all' && !st.favorite && st.watched === 'all';

    const renderPosterCard = (it) => {
        const poster = cinArtUrl(it.poster_path || it.backdrop_path);
        const pct = (it.kind === 'movie' && !it.watched && it.position_sec >= 15 && it.duration_sec > 0)
            ? Math.min(98, Math.round((it.position_sec / it.duration_sec) * 100))
            : (it.kind === 'series' && it.episode_count > 0 && it.watched_count > 0 && it.watched_count < it.episode_count)
                ? Math.round((it.watched_count / it.episode_count) * 100)
                : 0;

        const topLeftBadge = it.kind === 'series'
            ? `<span class="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-indigo-600/90 text-white backdrop-blur-sm shadow-sm">剧集 · ${it.episode_count || 0}集</span>`
            : (it.resolution
                ? `<span class="px-1.5 py-0.5 rounded-md text-[10px] backdrop-blur-sm shadow-sm ${cinResBadgeClass(it.resolution)}">${escCin(it.resolution)}</span>`
                : '');

        return `
        <div data-cin-open="${it.id}" class="group cursor-pointer flex flex-col">
            <div class="relative aspect-[2/3] rounded-xl overflow-hidden bg-slate-900 border border-slate-200/80 shadow-sm group-hover:shadow-xl group-hover:ring-2 group-hover:ring-emerald-400/80 transition-all duration-200">
                ${poster
                    ? `<img src="${escCin(poster)}" loading="lazy" alt="${escCin(it.title)}" class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300">`
                    : `<div class="w-full h-full bg-gradient-to-br from-slate-800 via-slate-900 to-emerald-950 flex flex-col items-center justify-center p-3 text-center text-slate-300">
                        <span class="text-3xl mb-2">${it.kind === 'series' ? '📺' : '🎬'}</span>
                        <span class="text-xs font-semibold line-clamp-3">${escCin(it.title)}</span>
                    </div>`}

                <!-- 悬停遮罩与快速播放按钮 -->
                <div class="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-200 flex items-center justify-center">
                    <button type="button" data-cin-quick-play="${it.id}" title="${it.kind === 'series' ? '打开剧集列表' : '立即播放'}"
                        class="w-12 h-12 rounded-full bg-emerald-500/95 hover:bg-emerald-400 text-white shadow-lg flex items-center justify-center transform scale-90 group-hover:scale-100 transition">
                        <svg class="w-5 h-5 ml-0.5" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                    </button>
                </div>

                <!-- 顶部角标：分辨率/集数 + 评分 -->
                <div class="absolute top-2 left-2 right-2 flex items-start justify-between gap-1 pointer-events-none">
                    <div>${topLeftBadge}</div>
                    ${it.rating > 0 ? `<span class="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-black/70 text-amber-400 backdrop-blur-sm">★ ${Number(it.rating).toFixed(1)}</span>` : ''}
                </div>

                <!-- 底部状态角标：已看 / 收藏 -->
                <div class="absolute bottom-2 right-2 flex items-center gap-1 pointer-events-none">
                    ${it.is_favorite ? `<span class="w-5 h-5 rounded-full bg-rose-500/90 text-white text-[10px] flex items-center justify-center shadow">♥</span>` : ''}
                    ${it.watched ? `<span class="w-5 h-5 rounded-full bg-emerald-500/90 text-white text-[10px] font-bold flex items-center justify-center shadow" title="已观看">✓</span>` : ''}
                </div>

                ${pct > 0 ? `
                <div class="absolute bottom-0 left-0 right-0 h-1 bg-black/50">
                    <div class="h-full bg-emerald-400" style="width:${pct}%"></div>
                </div>` : ''}
            </div>

            <div class="mt-2 px-0.5">
                <div class="text-sm font-semibold text-gray-800 truncate group-hover:text-emerald-700 transition" title="${escCin(it.title)}">${escCin(it.title)}</div>
                <div class="flex items-center justify-between gap-1 text-[11px] text-gray-400 mt-0.5">
                    <span class="truncate">${[it.year || '', (it.genres || []).slice(0, 2).join(' / ')].filter(Boolean).join(' · ') || (it.kind === 'series' ? '剧集' : '电影')}</span>
                    ${it.duration_sec > 0 ? `<span class="shrink-0 font-mono text-[10px]">${escCin(cinFmtDuration(it.duration_sec))}</span>` : ''}
                </div>
            </div>
        </div>`;
    };

    view.innerHTML = `
    <div class="space-y-5">
        <!-- 顶部标题栏 -->
        <div class="flex flex-wrap items-start justify-between gap-4">
            <div>
                <h1 class="text-2xl font-bold text-gray-800 flex items-center gap-2">📺 本地影院</h1>
                <p class="text-sm text-gray-400 mt-1">
                    共 <span class="font-semibold text-gray-700">${stats.movies || 0}</span> 部电影 ·
                    <span class="font-semibold text-gray-700">${stats.series || 0}</span> 部剧集（${stats.episodes || 0} 集）·
                    已看 ${stats.watched || 0} 部
                    ${settings.jellyfin_detected ? ' · <span class="text-emerald-600">已接管本地 Jellyfin 元数据与海报</span>' : ''}
                </p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                <a href="#/library/watching" class="px-3 py-2 rounded-xl bg-white border border-gray-200 hover:border-emerald-300 text-gray-600 hover:text-emerald-700 text-xs font-medium transition">🎬 观影记录</a>
                <button id="cinSettingsBtn" type="button" class="px-3.5 py-2 rounded-xl bg-white border border-gray-200 hover:border-emerald-300 text-gray-700 text-xs font-medium transition cursor-pointer">⚙️ 目录与迁移设置</button>
                <button id="cinScanBtn" type="button" class="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-semibold shadow-sm transition cursor-pointer">🔄 扫描媒体库</button>
            </div>
        </div>

        <!-- 精选巨幕横幅 -->
        ${showSpotlight ? (() => {
            const bg = cinArtUrl(spotlight.backdrop_path || spotlight.poster_path);
            const poster = cinArtUrl(spotlight.poster_path);
            return `
            <div class="relative rounded-2xl overflow-hidden bg-slate-950 text-white min-h-[240px] sm:min-h-[270px] shadow-lg border border-slate-800">
                ${bg ? `<img src="${escCin(bg)}" alt="" class="absolute inset-0 w-full h-full object-cover opacity-45 scale-[1.02]">` : ''}
                <div class="absolute inset-0 bg-gradient-to-r from-slate-950 via-slate-950/80 to-slate-950/30"></div>
                <div class="relative z-10 p-6 sm:p-7 flex items-center gap-6">
                    ${poster ? `<img src="${escCin(poster)}" alt="${escCin(spotlight.title)}" class="hidden md:block w-32 aspect-[2/3] object-cover rounded-xl shadow-2xl border border-white/15 shrink-0">` : ''}
                    <div class="flex-1 min-w-0 space-y-2.5">
                        <div class="flex flex-wrap items-center gap-2 text-xs">
                            <span class="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-400/30 font-medium">${spotlight.kind === 'series' ? '📺 精选剧集' : '🎬 精选电影'}</span>
                            ${spotlight.rating > 0 ? `<span class="text-amber-400 font-bold">★ ${Number(spotlight.rating).toFixed(1)}</span>` : ''}
                            ${spotlight.year ? `<span class="text-slate-300">${spotlight.year}</span>` : ''}
                            ${spotlight.resolution ? `<span class="px-1.5 py-0.5 rounded text-[10px] ${cinResBadgeClass(spotlight.resolution)}">${escCin(spotlight.resolution)}</span>` : ''}
                            ${spotlight.duration_sec ? `<span class="text-slate-300">${escCin(cinFmtDuration(spotlight.duration_sec))}</span>` : ''}
                            ${(spotlight.genres || []).slice(0, 3).map(g => `<span class="px-2 py-0.5 rounded-full bg-white/10 text-slate-200 text-[11px]">${escCin(g)}</span>`).join('')}
                        </div>
                        <div>
                            <h2 class="text-2xl sm:text-3xl font-bold tracking-tight text-white">${escCin(spotlight.title)}</h2>
                            ${spotlight.original_title && spotlight.original_title !== spotlight.title ? `<div class="text-xs text-slate-400 mt-0.5">${escCin(spotlight.original_title)}</div>` : ''}
                        </div>
                        ${spotlight.overview ? `<p class="text-xs sm:text-sm text-slate-300 leading-relaxed line-clamp-2 max-w-2xl">${escCin(spotlight.overview)}</p>` : ''}
                        <div class="flex flex-wrap items-center gap-2.5 pt-1">
                            <button type="button" data-cin-quick-play="${spotlight.id}" class="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-white text-sm font-semibold shadow-lg transition cursor-pointer flex items-center gap-1.5">
                                <svg class="w-4 h-4" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                                <span>${spotlight.kind === 'series' ? '查看分集播放' : (spotlight.position_sec >= 15 ? `继续播放 ${cinFmtClock(spotlight.position_sec)}` : '立即播放')}</span>
                            </button>
                            <button type="button" data-cin-open="${spotlight.id}" class="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-sm font-medium backdrop-blur-sm border border-white/15 transition cursor-pointer">查看详情</button>
                            ${spotlightPool.length > 1 ? `<button type="button" id="cinNextSpotlight" class="px-3 py-2.5 rounded-xl bg-white/5 hover:bg-white/15 text-slate-300 hover:text-white text-xs transition cursor-pointer" title="随机切换精选">🎲 换一部</button>` : ''}
                        </div>
                    </div>
                </div>
            </div>`;
        })() : ''}

        <!-- 继续观看 -->
        ${contList.length > 0 ? `
        <div class="bg-white rounded-2xl border border-gray-100 p-4">
            <div class="flex items-center justify-between mb-3">
                <h2 class="text-sm font-bold text-gray-800 flex items-center gap-1.5">▶️ 继续观看</h2>
                <span class="text-xs text-gray-400">自动记录断点进度</span>
            </div>
            <div class="flex gap-3.5 overflow-x-auto pb-1">
                ${contList.map(c => {
                    const img = cinArtUrl(c.backdrop_path || c.poster_path);
                    return `
                    <div data-cin-continue-item="${c.item_id}" data-cin-continue-ep="${c.episode_id || 0}"
                        class="group shrink-0 w-56 cursor-pointer rounded-xl overflow-hidden border border-gray-100 hover:border-emerald-300 hover:shadow-md transition bg-slate-900">
                        <div class="relative aspect-video bg-slate-800 overflow-hidden">
                            ${img ? `<img src="${escCin(img)}" class="w-full h-full object-cover group-hover:scale-105 transition duration-300">` : ''}
                            <div class="absolute inset-0 bg-black/35 group-hover:bg-black/20 flex items-center justify-center transition">
                                <span class="w-9 h-9 rounded-full bg-emerald-500/90 text-white flex items-center justify-center shadow">▶</span>
                            </div>
                            <span class="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/75 text-white text-[10px] font-mono">${cinFmtClock(c.position_sec)}${c.duration_sec ? ' / ' + cinFmtClock(c.duration_sec) : ''}</span>
                            <div class="absolute bottom-0 left-0 right-0 h-1 bg-white/25">
                                <div class="h-full bg-emerald-400" style="width:${Math.max(4, Math.round(c.progress_pct || 0))}%"></div>
                            </div>
                        </div>
                        <div class="px-3 py-2 bg-white">
                            <div class="text-xs font-semibold text-gray-800 truncate">${escCin(c.title)}</div>
                            <div class="text-[11px] text-gray-400 truncate mt-0.5">${escCin(c.subtitle || '')}</div>
                        </div>
                    </div>`;
                }).join('')}
            </div>
        </div>` : ''}

        <!-- 筛选与搜索栏 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-4 space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-3">
                <div class="flex flex-wrap items-center gap-1.5">
                    <button type="button" data-cin-tab="all" class="px-3 py-1.5 rounded-full text-xs font-medium border transition cursor-pointer ${st.kind === 'all' && !st.favorite && st.watched === 'all' ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-gray-600 border-gray-200 hover:border-emerald-300'}">全部 ${stats.total || 0}</button>
                    <button type="button" data-cin-tab="movie" class="px-3 py-1.5 rounded-full text-xs font-medium border transition cursor-pointer ${st.kind === 'movie' && !st.favorite && st.watched === 'all' ? 'bg-emerald-500 text-white border-emerald-500' : 'bg-white text-gray-600 border-gray-200 hover:border-emerald-300'}">🎬 电影 ${stats.movies || 0}</button>
                    <button type="button" data-cin-tab="series" class="px-3 py-1.5 rounded-full text-xs font-medium border transition cursor-pointer ${st.kind === 'series' && !st.favorite && st.watched === 'all' ? 'bg-indigo-500 text-white border-indigo-500' : 'bg-white text-gray-600 border-gray-200 hover:border-indigo-300'}">📺 剧集 ${stats.series || 0}</button>
                    <button type="button" data-cin-tab="unwatched" class="px-3 py-1.5 rounded-full text-xs font-medium border transition cursor-pointer ${st.watched === '0' ? 'bg-amber-500 text-white border-amber-500' : 'bg-white text-gray-600 border-gray-200 hover:border-amber-300'}">👁️ 未看 ${stats.unwatched || 0}</button>
                    <button type="button" data-cin-tab="watched" class="px-3 py-1.5 rounded-full text-xs font-medium border transition cursor-pointer ${st.watched === '1' ? 'bg-teal-500 text-white border-teal-500' : 'bg-white text-gray-600 border-gray-200 hover:border-teal-300'}">✓ 已看 ${stats.watched || 0}</button>
                    <button type="button" data-cin-tab="fav" class="px-3 py-1.5 rounded-full text-xs font-medium border transition cursor-pointer ${st.favorite ? 'bg-rose-500 text-white border-rose-500' : 'bg-white text-gray-600 border-gray-200 hover:border-rose-300'}">♥ 收藏 ${stats.favorites || 0}</button>
                </div>

                <div class="flex flex-wrap items-center gap-2">
                    <div class="relative">
                        <input id="cinSearchInput" type="text" value="${escCin(st.q)}" placeholder="搜索片名、演员、导演、类型..."
                            class="w-56 sm:w-64 pl-8 pr-3 py-1.5 text-xs border border-gray-200 rounded-xl focus:outline-none focus:border-emerald-400">
                        <span class="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-xs">🔍</span>
                    </div>
                    <select id="cinYearSelect" class="px-2.5 py-1.5 text-xs border border-gray-200 rounded-xl bg-white text-gray-600">
                        <option value="all">全部年份</option>
                        ${years.map(y => `<option value="${y}" ${String(st.year) === String(y) ? 'selected' : ''}>${y} 年</option>`).join('')}
                    </select>
                    <select id="cinSortSelect" class="px-2.5 py-1.5 text-xs border border-gray-200 rounded-xl bg-white text-gray-600">
                        <option value="rating" ${st.sort === 'rating' ? 'selected' : ''}>按评分最高</option>
                        <option value="year" ${st.sort === 'year' ? 'selected' : ''}>按上映年份</option>
                        <option value="recent" ${st.sort === 'recent' ? 'selected' : ''}>按最近观看</option>
                        <option value="added" ${st.sort === 'added' ? 'selected' : ''}>按最近入库</option>
                        <option value="title" ${st.sort === 'title' ? 'selected' : ''}>按片名排序</option>
                    </select>
                </div>
            </div>

            ${genres.length > 0 ? `
            <div class="flex flex-wrap items-center gap-1.5 pt-2 border-t border-gray-100">
                <span class="text-[11px] text-gray-400 mr-1">🏷️ 类型：</span>
                <button type="button" data-cin-genre="all" class="px-2.5 py-0.5 rounded-full text-[11px] border transition cursor-pointer ${st.genre === 'all' ? 'bg-slate-800 text-white border-slate-800' : 'bg-gray-50 text-gray-600 border-gray-200 hover:border-emerald-300'}">全部</button>
                ${genres.slice(0, 18).map(g => `
                    <button type="button" data-cin-genre="${escCin(g.name)}" class="px-2.5 py-0.5 rounded-full text-[11px] border transition cursor-pointer ${st.genre === g.name ? 'bg-emerald-500 text-white border-emerald-500' : 'bg-gray-50 text-gray-600 border-gray-200 hover:border-emerald-300'}">${escCin(g.name)} <span class="opacity-65">${g.count}</span></button>
                `).join('')}
            </div>` : ''}
        </div>

        <!-- 海报墙网格 -->
        ${items.length === 0 ? `
        <div class="bg-white rounded-2xl border border-gray-100 py-16 text-center space-y-3">
            <div class="text-5xl">📺</div>
            <div class="text-sm font-semibold text-gray-700">${(stats.total || 0) === 0 ? '媒体库尚未扫描，点击「扫描媒体库」一键迁移 Jellyfin 海报与片源' : '当前筛选条件下没有找到影视作品'}</div>
            <div class="flex items-center justify-center gap-2 pt-1">
                ${(stats.total || 0) === 0
                    ? `<button type="button" id="cinEmptyScan" class="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-semibold cursor-pointer">🔄 立即迁移并扫描</button>`
                    : `<button type="button" id="cinEmptyReset" class="px-4 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-medium cursor-pointer">重置筛选</button>`}
            </div>
        </div>` : `
        <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 gap-4">
            ${items.map(renderPosterCard).join('')}
        </div>`}
    </div>`;

    // ---- 事件绑定 ----
    const doScan = async (btnEl) => {
        if (btnEl) { btnEl.disabled = true; btnEl.textContent = '⏳ 扫描迁移中...'; }
        try {
            const res = await api('POST', '/api/cinema/scan');
            cinToast(`✅ 扫描完成：电影 ${res.movies_total} 部 · 剧集 ${res.series_total} 部（${res.episodes_total} 集）${res.artwork_copied ? ` · 新缓存海报 ${res.artwork_copied} 张` : ''}`);
            renderCinemaPage();
        } catch (err) {
            cinToast('扫描失败：' + (err.message || err), 'error');
            if (btnEl) { btnEl.disabled = false; btnEl.textContent = '🔄 扫描媒体库'; }
        }
    };

    $('#cinScanBtn').onclick = () => doScan($('#cinScanBtn'));
    $('#cinEmptyScan') && ($('#cinEmptyScan').onclick = () => doScan($('#cinEmptyScan')));
    $('#cinSettingsBtn').onclick = () => openCinemaSettingsModal();
    $('#cinEmptyReset') && ($('#cinEmptyReset').onclick = () => {
        Object.assign(st, { kind: 'all', watched: 'all', favorite: false, genre: 'all', year: 'all', q: '' });
        renderCinemaPage();
    });
    $('#cinNextSpotlight') && ($('#cinNextSpotlight').onclick = () => {
        st.spotlightIdx = (st.spotlightIdx + 1) % Math.max(1, spotlightPool.length);
        renderCinemaPage();
    });

    $$('[data-cin-tab]').forEach(btn => {
        btn.onclick = () => {
            const tab = btn.dataset.cinTab;
            st.favorite = false;
            st.watched = 'all';
            st.kind = 'all';
            if (tab === 'movie' || tab === 'series') st.kind = tab;
            else if (tab === 'unwatched') st.watched = '0';
            else if (tab === 'watched') st.watched = '1';
            else if (tab === 'fav') st.favorite = true;
            renderCinemaPage();
        };
    });
    $$('[data-cin-genre]').forEach(btn => {
        btn.onclick = () => {
            st.genre = btn.dataset.cinGenre;
            renderCinemaPage();
        };
    });
    $('#cinYearSelect').onchange = (e) => { st.year = e.target.value; renderCinemaPage(); };
    $('#cinSortSelect').onchange = (e) => { st.sort = e.target.value; renderCinemaPage(); };
    $('#cinSearchInput').oninput = (e) => {
        st.q = e.target.value;
        clearTimeout(st.searchTimer);
        st.searchTimer = setTimeout(() => renderCinemaPage(), 260);
    };

    $$('[data-cin-open]').forEach(el => {
        el.onclick = () => openCinemaDetailModal(Number(el.dataset.cinOpen));
    });
    $$('[data-cin-quick-play]').forEach(btn => {
        btn.onclick = async (e) => {
            e.stopPropagation();
            const id = Number(btn.dataset.cinQuickPlay);
            const target = items.find(x => x.id === id);
            if (!target || target.kind === 'series') {
                openCinemaDetailModal(id);
                return;
            }
            openCinemaPlayerModal({
                type: 'movie',
                item: target,
                startSec: target.position_sec >= 15 ? target.position_sec : 0,
            });
        };
    });
    $$('[data-cin-continue-item]').forEach(el => {
        el.onclick = async () => {
            const itemId = Number(el.dataset.cinContinueItem);
            const epId = Number(el.dataset.cinContinueEp || 0);
            try {
                const detail = await api('GET', `/api/cinema/items/${itemId}`);
                const it = detail.item;
                if (!it) return;
                if (epId > 0) {
                    const eps = it.episodes || [];
                    const ep = eps.find(x => x.id === epId);
                    if (ep) {
                        openCinemaPlayerModal({
                            type: 'episode',
                            item: it,
                            episode: ep,
                            episodes: eps,
                            startSec: ep.position_sec >= 15 ? ep.position_sec : 0,
                        });
                        return;
                    }
                }
                openCinemaPlayerModal({
                    type: 'movie',
                    item: it,
                    startSec: it.position_sec >= 15 ? it.position_sec : 0,
                });
            } catch (err) {
                cinToast('打开失败：' + (err.message || err), 'error');
            }
        };
    });
}

// ========== 影视详情弹窗（含剧集选集、本机播放、记入影音记录） ==========
async function openCinemaDetailModal(itemId) {
    const root = $('#modalRoot');
    let item = null;
    let activeSeason = null;

    const close = () => {
        window.removeEventListener('keydown', onKey);
        root.innerHTML = '';
    };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);

    root.innerHTML = `
    <div id="cinDetailOverlay" class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4">
        <div class="bg-slate-900 text-white rounded-2xl shadow-2xl w-full max-w-4xl p-10 text-center text-slate-400 text-sm">正在加载影视详情...</div>
    </div>`;
    $('#cinDetailOverlay').onclick = (e) => { if (e.target.id === 'cinDetailOverlay') close(); };

    const reload = async () => {
        try {
            const res = await api('GET', `/api/cinema/items/${itemId}`);
            item = res.item;
            draw();
        } catch (err) {
            cinToast('加载详情失败：' + (err.message || err), 'error');
            close();
        }
    };

    const draw = () => {
        if (!item) return;
        const bg = cinArtUrl(item.backdrop_path || item.poster_path);
        const poster = cinArtUrl(item.poster_path);
        const eps = item.episodes || [];
        const seasons = [...new Set(eps.map(e => e.season_num || 1))].sort((a, b) => a - b);
        if (activeSeason == null || !seasons.includes(activeSeason)) activeSeason = seasons[0] || 1;
        const seasonEps = eps.filter(e => (e.season_num || 1) === activeSeason);

        const codecsText = [item.video_codec, item.audio_codec].filter(Boolean).map(x => x.toUpperCase()).join(' / ');
        const sizeText = cinFmtSize(item.file_size);

        // 剧集默认“继续播放”目标集
        const nextEp = eps.find(e => !e.watched && e.position_sec >= 15) || eps.find(e => !e.watched) || eps[0] || null;

        root.innerHTML = `
        <div id="cinDetailOverlay" class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-3 sm:p-5">
            <div class="bg-slate-900 text-white rounded-2xl shadow-2xl border border-slate-700/80 w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
                <!-- 顶部剧照背景头图 -->
                <div class="relative shrink-0 overflow-hidden bg-slate-950">
                    ${bg ? `<img src="${escCin(bg)}" alt="" class="absolute inset-0 w-full h-full object-cover opacity-35">` : ''}
                    <div class="absolute inset-0 bg-gradient-to-t from-slate-900 via-slate-900/75 to-slate-950/40"></div>
                    <button id="cinDetailClose" type="button" class="absolute top-3.5 right-3.5 z-20 w-8 h-8 rounded-full bg-black/50 hover:bg-black/80 text-slate-200 flex items-center justify-center text-lg cursor-pointer">✕</button>

                    <div class="relative z-10 p-5 sm:p-6 flex flex-col sm:flex-row gap-5">
                        <div class="w-28 sm:w-36 aspect-[2/3] rounded-xl overflow-hidden bg-slate-800 border border-white/15 shadow-2xl shrink-0 mx-auto sm:mx-0">
                            ${poster
                                ? `<img src="${escCin(poster)}" alt="${escCin(item.title)}" class="w-full h-full object-cover">`
                                : `<div class="w-full h-full flex items-center justify-center text-4xl">${item.kind === 'series' ? '📺' : '🎬'}</div>`}
                        </div>
                        <div class="flex-1 min-w-0 space-y-2.5">
                            <div>
                                <h2 class="text-xl sm:text-2xl font-bold leading-snug">${escCin(item.title)}</h2>
                                ${item.original_title && item.original_title !== item.title ? `<div class="text-xs text-slate-400 mt-0.5">${escCin(item.original_title)}</div>` : ''}
                            </div>

                            <div class="flex flex-wrap items-center gap-2 text-xs">
                                ${item.rating > 0 ? `<span class="px-2 py-0.5 rounded-md bg-amber-500/20 text-amber-300 border border-amber-400/30 font-bold">★ ${Number(item.rating).toFixed(1)}</span>` : ''}
                                ${item.year ? `<span class="text-slate-300">${item.year}</span>` : ''}
                                ${item.kind === 'series' ? `<span class="px-2 py-0.5 rounded-md bg-indigo-500/25 text-indigo-200 border border-indigo-400/30">共 ${eps.length} 集</span>` : ''}
                                ${item.duration_sec > 0 ? `<span class="text-slate-300">${escCin(cinFmtDuration(item.duration_sec))}</span>` : ''}
                                ${item.resolution ? `<span class="px-1.5 py-0.5 rounded text-[10px] ${cinResBadgeClass(item.resolution)}">${escCin(item.resolution)}</span>` : ''}
                                ${codecsText ? `<span class="px-2 py-0.5 rounded bg-white/10 text-slate-300 font-mono text-[10px]">${escCin(codecsText)}</span>` : ''}
                                ${sizeText ? `<span class="text-slate-400 font-mono text-[11px]">${escCin(sizeText)}</span>` : ''}
                            </div>

                            ${(item.genres || []).length ? `
                            <div class="flex flex-wrap gap-1.5">
                                ${item.genres.map(g => `<span class="px-2 py-0.5 rounded-full bg-white/10 text-slate-200 text-[11px]">${escCin(g)}</span>`).join('')}
                            </div>` : ''}

                            ${item.tagline ? `<div class="text-xs italic text-emerald-300/90">“${escCin(item.tagline)}”</div>` : ''}

                            <!-- 操作按钮行 -->
                            <div class="flex flex-wrap items-center gap-2 pt-1.5">
                                ${item.kind === 'movie' ? `
                                    <button id="cinPlayBtn" type="button" class="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-white text-xs font-semibold shadow-lg transition cursor-pointer flex items-center gap-1.5">
                                        <span>▶</span><span>${item.position_sec >= 15 ? `继续播放 (${cinFmtClock(item.position_sec)})` : '网页播放'}</span>
                                    </button>
                                    <button id="cinLocalPlayBtn" type="button" class="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-medium border border-white/15 transition cursor-pointer" title="使用系统默认播放器（如 PotPlayer/VLC）无损播放">💻 本机播放器</button>
                                ` : (nextEp ? `
                                    <button id="cinPlayNextEpBtn" type="button" class="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-white text-xs font-semibold shadow-lg transition cursor-pointer flex items-center gap-1.5">
                                        <span>▶</span><span>播放 S${String(nextEp.season_num).padStart(2,'0')}E${String(nextEp.episode_num).padStart(2,'0')}${nextEp.position_sec >= 15 ? ` (${cinFmtClock(nextEp.position_sec)})` : ''}</span>
                                    </button>
                                ` : '')}
                                <button id="cinRevealBtn" type="button" class="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-slate-200 text-xs border border-white/10 transition cursor-pointer" title="在资源管理器中打开所在位置">📂 打开位置</button>
                                <button id="cinWatchedBtn" type="button" class="px-3 py-2 rounded-xl text-xs border transition cursor-pointer ${item.watched ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-300' : 'bg-white/10 border-white/10 text-slate-200 hover:bg-white/20'}">${item.watched ? '✓ 已观看' : '标为已看'}</button>
                                <button id="cinFavBtn" type="button" class="px-3 py-2 rounded-xl text-xs border transition cursor-pointer ${item.is_favorite ? 'bg-rose-500/25 border-rose-400/40 text-rose-300' : 'bg-white/10 border-white/10 text-slate-200 hover:bg-white/20'}">${item.is_favorite ? '♥ 已收藏' : '♡ 收藏'}</button>
                                <button id="cinLogToLibBtn" type="button" class="px-3 py-2 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/30 text-sky-200 text-xs transition cursor-pointer" title="添加到「阅读与影音 → 影音」观影记录">📝 记入影音</button>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- 主体滚动区：简介 / 演职员 / 剧集列表 / 文件路径 -->
                <div class="p-5 sm:p-6 overflow-y-auto flex-1 space-y-5 text-sm">
                    ${item.overview ? `
                    <div>
                        <div class="text-xs font-semibold text-slate-400 mb-1.5">剧情简介</div>
                        <p class="text-slate-200 leading-relaxed text-xs sm:text-sm whitespace-pre-line">${escCin(item.overview)}</p>
                    </div>` : ''}

                    ${((item.directors && item.directors.length) || (item.actors && item.actors.length)) ? `
                    <div class="space-y-2">
                        ${(item.directors && item.directors.length) ? `
                        <div class="text-xs text-slate-300"><span class="text-slate-400 mr-2">导演：</span>${item.directors.map(d => `<span class="inline-block mr-2 font-medium">${escCin(d)}</span>`).join('')}</div>` : ''}
                        ${(item.actors && item.actors.length) ? `
                        <div>
                            <div class="text-xs text-slate-400 mb-1.5">主演</div>
                            <div class="flex flex-wrap gap-1.5">
                                ${item.actors.map(a => `<span class="px-2.5 py-1 rounded-lg bg-slate-800 border border-slate-700/80 text-xs text-slate-200">${escCin(a.name)}${a.role ? `<span class="text-slate-400 ml-1">饰 ${escCin(a.role)}</span>` : ''}</span>`).join('')}
                            </div>
                        </div>` : ''}
                    </div>` : ''}

                    ${item.kind === 'series' && eps.length > 0 ? `
                    <div>
                        <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
                            <div class="flex items-center gap-1.5">
                                <span class="text-xs font-semibold text-slate-400 mr-1">📺 分集列表</span>
                                ${seasons.map(sn => `
                                    <button type="button" data-cin-season="${sn}" class="px-2.5 py-1 rounded-lg text-xs font-medium transition cursor-pointer ${sn === activeSeason ? 'bg-emerald-500 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}">第 ${sn} 季</button>
                                `).join('')}
                            </div>
                            <span class="text-[11px] text-slate-400">共 ${seasonEps.length} 集</span>
                        </div>
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            ${seasonEps.map(ep => {
                                const epThumb = cinArtUrl(ep.thumb_path);
                                const epPct = (!ep.watched && ep.position_sec >= 15 && ep.duration_sec > 0)
                                    ? Math.min(98, Math.round((ep.position_sec / ep.duration_sec) * 100)) : 0;
                                return `
                                <div class="flex items-center gap-3 p-2.5 rounded-xl bg-slate-800/80 hover:bg-slate-800 border border-slate-700/70 transition">
                                    <button type="button" data-cin-play-ep="${ep.id}" class="relative w-24 aspect-video rounded-lg overflow-hidden bg-slate-950 shrink-0 cursor-pointer group">
                                        ${epThumb
                                            ? `<img src="${escCin(epThumb)}" class="w-full h-full object-cover">`
                                            : `<div class="w-full h-full flex items-center justify-center text-xs font-mono font-bold text-slate-400">E${String(ep.episode_num).padStart(2,'0')}</div>`}
                                        <div class="absolute inset-0 bg-black/40 group-hover:bg-black/20 flex items-center justify-center">
                                            <span class="w-7 h-7 rounded-full bg-emerald-500/90 text-white text-xs flex items-center justify-center">▶</span>
                                        </div>
                                        ${epPct > 0 ? `<div class="absolute bottom-0 left-0 right-0 h-1 bg-white/20"><div class="h-full bg-emerald-400" style="width:${epPct}%"></div></div>` : ''}
                                    </button>
                                    <div class="flex-1 min-w-0">
                                        <div class="flex items-center gap-1.5">
                                            <span class="text-[11px] font-mono text-emerald-400 font-semibold shrink-0">S${String(ep.season_num).padStart(2,'0')}E${String(ep.episode_num).padStart(2,'0')}</span>
                                            <span class="text-xs font-medium text-white truncate">${escCin(ep.title)}</span>
                                            ${ep.watched ? `<span class="text-[10px] text-emerald-400 shrink-0">✓</span>` : ''}
                                        </div>
                                        <div class="text-[11px] text-slate-400 mt-1 flex items-center gap-2">
                                            ${ep.duration_sec > 0 ? `<span>${escCin(cinFmtDuration(ep.duration_sec))}</span>` : ''}
                                            ${ep.file_size > 0 ? `<span class="font-mono">${escCin(cinFmtSize(ep.file_size))}</span>` : ''}
                                            ${ep.position_sec >= 15 && !ep.watched ? `<span class="text-amber-300 font-mono">播至 ${cinFmtClock(ep.position_sec)}</span>` : ''}
                                        </div>
                                    </div>
                                    <button type="button" data-cin-local-ep="${ep.id}" title="用本机播放器打开此集" class="px-2 py-1.5 rounded-lg bg-slate-700/70 hover:bg-slate-600 text-slate-200 text-xs shrink-0 cursor-pointer">💻</button>
                                </div>`;
                            }).join('')}
                        </div>
                    </div>` : ''}

                    <div class="pt-3 border-t border-slate-800 text-[11px] text-slate-500 font-mono break-all">
                        路径：${escCin(item.file_path)}
                    </div>
                </div>
            </div>
        </div>`;

        $('#cinDetailClose').onclick = close;
        $('#cinDetailOverlay').onclick = (e) => { if (e.target.id === 'cinDetailOverlay') close(); };

        if ($('#cinPlayBtn')) {
            $('#cinPlayBtn').onclick = () => {
                close();
                openCinemaPlayerModal({
                    type: 'movie',
                    item,
                    startSec: item.position_sec >= 15 ? item.position_sec : 0,
                });
            };
        }
        if ($('#cinLocalPlayBtn')) {
            $('#cinLocalPlayBtn').onclick = async () => {
                try {
                    await api('POST', '/api/cinema/open-local', { type: 'movie', id: item.id, action: 'play' });
                    cinToast('💻 已调用系统默认播放器打开');
                } catch (err) { cinToast(err.message || '打开失败', 'error'); }
            };
        }
        if ($('#cinPlayNextEpBtn') && nextEp) {
            $('#cinPlayNextEpBtn').onclick = () => {
                close();
                openCinemaPlayerModal({
                    type: 'episode',
                    item,
                    episode: nextEp,
                    episodes: eps,
                    startSec: nextEp.position_sec >= 15 ? nextEp.position_sec : 0,
                });
            };
        }
        $('#cinRevealBtn').onclick = async () => {
            try {
                await api('POST', '/api/cinema/open-local', { type: item.kind, id: item.id, action: 'reveal' });
            } catch (err) { cinToast(err.message || '打开失败', 'error'); }
        };
        $('#cinWatchedBtn').onclick = async () => {
            try {
                const r = await api('PATCH', `/api/cinema/items/${item.id}`, { watched: !item.watched });
                item = r.item;
                draw();
                renderCinemaPage();
            } catch (err) { cinToast(err.message || '更新失败', 'error'); }
        };
        $('#cinFavBtn').onclick = async () => {
            try {
                const r = await api('PATCH', `/api/cinema/items/${item.id}`, { is_favorite: !item.is_favorite });
                item = r.item;
                draw();
                renderCinemaPage();
            } catch (err) { cinToast(err.message || '更新失败', 'error'); }
        };
        $('#cinLogToLibBtn').onclick = async () => {
            try {
                await api('POST', '/api/library/items', {
                    kind: 'watching',
                    subtype: item.kind === 'series' ? '剧集' : '电影',
                    title: item.title,
                    creator: (item.directors || []).join(' / '),
                    year: item.year ? String(item.year) : '',
                    cover: item.poster_path ? cinArtUrl(item.poster_path) : '',
                    status: item.watched ? 'done' : 'wish',
                    rating: item.rating > 0 ? Math.min(5, Math.round((item.rating / 2) * 2) / 2) : 0,
                    date: new Date().toISOString().slice(0, 10),
                    tags: item.genres || [],
                    comment: item.overview ? item.overview.slice(0, 180) : '',
                });
                cinToast(`✅ 已记入「阅读与影音 → 影音」（${item.watched ? '看过' : '想看'}）`);
            } catch (err) { cinToast('记入失败：' + (err.message || err), 'error'); }
        };
        $$('[data-cin-season]').forEach(btn => {
            btn.onclick = () => { activeSeason = Number(btn.dataset.cinSeason); draw(); };
        });
        $$('[data-cin-play-ep]').forEach(btn => {
            btn.onclick = () => {
                const ep = eps.find(x => x.id === Number(btn.dataset.cinPlayEp));
                if (!ep) return;
                close();
                openCinemaPlayerModal({
                    type: 'episode',
                    item,
                    episode: ep,
                    episodes: eps,
                    startSec: ep.position_sec >= 15 ? ep.position_sec : 0,
                });
            };
        });
        $$('[data-cin-local-ep]').forEach(btn => {
            btn.onclick = async () => {
                try {
                    await api('POST', '/api/cinema/open-local', { type: 'episode', id: Number(btn.dataset.cinLocalEp), action: 'play' });
                    cinToast('💻 已调用系统默认播放器打开该集');
                } catch (err) { cinToast(err.message || '打开失败', 'error'); }
            };
        });
    };

    reload();
}

// ========== 内置影院网页播放器（支持直连 Range & FFmpeg 实时转码拖拽 & 断点续播） ==========
function openCinemaPlayerModal({ type, item, episode = null, episodes = [], startSec = 0 }) {
    const root = $('#modalRoot');
    let curEp = episode;
    let curType = type;
    let curTarget = curType === 'episode' ? curEp : item;
    let playMode = (curTarget && curTarget.play_mode) || 'direct';
    let streamOffset = playMode === 'transcode' ? Math.max(0, Number(startSec) || 0) : 0;
    let initialDirectSeek = playMode === 'direct' ? Math.max(0, Number(startSec) || 0) : 0;
    let saveTimer = null;
    let lastSavedPos = -1;

    const getCurrentPos = () => {
        const v = $('#cinemaVideoEl');
        if (!v) return streamOffset;
        const ct = Number(v.currentTime) || 0;
        return playMode === 'transcode' ? (streamOffset + ct) : ct;
    };

    const saveProgress = async (force = false) => {
        const pos = getCurrentPos();
        if (!force && Math.abs(pos - lastSavedPos) < 5) return;
        if (pos < 5) return;
        lastSavedPos = pos;
        try {
            if (curType === 'episode' && curEp) {
                await api('PATCH', `/api/cinema/episodes/${curEp.id}`, { position_sec: pos });
            } else if (item) {
                await api('PATCH', `/api/cinema/items/${item.id}`, { position_sec: pos });
            }
        } catch (_) {}
    };

    const cleanup = async () => {
        if (saveTimer) { clearInterval(saveTimer); saveTimer = null; }
        window.removeEventListener('keydown', onKey);
        const v = $('#cinemaVideoEl');
        if (v) {
            await saveProgress(true);
            v.pause();
            v.removeAttribute('src');
            v.load();
        }
        root.innerHTML = '';
        renderCinemaPage();
    };

    const onKey = (e) => {
        if (e.key === 'Escape') cleanup();
    };
    window.addEventListener('keydown', onKey);

    const streamUrl = () => {
        const id = curType === 'episode' ? curEp.id : item.id;
        const q = new URLSearchParams({ type: curType, id: String(id), mode: playMode });
        if (playMode === 'transcode' && streamOffset > 0.5) {
            q.set('start', streamOffset.toFixed(1));
        }
        return '/api/cinema/stream?' + q.toString();
    };

    const renderPlayer = () => {
        if (saveTimer) { clearInterval(saveTimer); saveTimer = null; }
        curTarget = curType === 'episode' ? curEp : item;
        const duration = Number(curTarget?.duration_sec || 0);
        const titleText = curType === 'episode' && curEp
            ? `${item.title} · S${String(curEp.season_num).padStart(2,'0')}E${String(curEp.episode_num).padStart(2,'0')} ${curEp.title || ''}`
            : item.title;
        const epIdx = (curType === 'episode' && curEp) ? episodes.findIndex(x => x.id === curEp.id) : -1;
        const prevEp = epIdx > 0 ? episodes[epIdx - 1] : null;
        const nextEp = (epIdx >= 0 && epIdx < episodes.length - 1) ? episodes[epIdx + 1] : null;

        root.innerHTML = `
        <div class="fixed inset-0 z-[70] bg-black/95 text-white flex flex-col">
            <!-- 顶栏 -->
            <div class="px-4 py-3 bg-slate-950/90 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div class="flex items-center gap-3 min-w-0">
                    <button id="cinPlayerClose" type="button" class="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer shrink-0">← 返回</button>
                    <div class="min-w-0">
                        <div class="text-sm font-semibold truncate">${escCin(titleText)}</div>
                        <div class="text-[11px] text-slate-400">
                            ${playMode === 'direct' ? '⚡ 原画直连模式（拖拽零延迟）' : '🎞️ FFmpeg 实时兼容转码模式（支持 MKV / AVI / RMVB / DTS）'}
                        </div>
                    </div>
                </div>
                <div class="flex flex-wrap items-center gap-2 shrink-0">
                    ${prevEp ? `<button id="cinPrevEp" type="button" class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs cursor-pointer">⏮ 上一集</button>` : ''}
                    ${nextEp ? `<button id="cinNextEp" type="button" class="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs cursor-pointer">下一集 ⏭</button>` : ''}
                    <button id="cinToggleMode" type="button" class="px-3 py-1.5 rounded-lg border text-xs transition cursor-pointer ${playMode === 'transcode' ? 'bg-amber-500/20 border-amber-400/40 text-amber-200' : 'bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700'}" title="若无声或黑屏，可切换至 FFmpeg 兼容转码模式">
                        ${playMode === 'direct' ? '无声/黑屏？切换转码' : '切回原画直连'}
                    </button>
                    <button id="cinPlayerLocal" type="button" class="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer">💻 本机播放器</button>
                </div>
            </div>

            <!-- 视频画布 -->
            <div class="flex-1 min-h-0 flex items-center justify-center bg-black relative">
                <video id="cinemaVideoEl" controls autoplay playsinline class="w-full h-full max-h-full outline-none bg-black" src="${escCin(streamUrl())}"></video>
            </div>

            <!-- 转码模式专用进度跳转条（支持跳到全片任意时刻） -->
            ${playMode === 'transcode' && duration > 0 ? `
            <div class="px-5 py-2.5 bg-slate-950 border-t border-slate-800 flex items-center gap-3 text-xs shrink-0">
                <button id="cinSkipBack" type="button" class="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer">-30s</button>
                <span id="cinTransCurTime" class="font-mono text-emerald-400 w-16 text-right shrink-0">${cinFmtClock(streamOffset)}</span>
                <input id="cinTransSeek" type="range" min="0" max="${duration}" value="${Math.round(streamOffset)}" class="flex-1 accent-emerald-500 cursor-pointer">
                <span class="font-mono text-slate-400 w-16 shrink-0">${cinFmtClock(duration)}</span>
                <button id="cinSkipFwd" type="button" class="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer">+30s</button>
            </div>` : ''}
        </div>`;

        const video = $('#cinemaVideoEl');
        if (playMode === 'direct' && initialDirectSeek > 0) {
            video.addEventListener('loadedmetadata', () => {
                if (initialDirectSeek > 0 && (!video.duration || initialDirectSeek < video.duration - 10)) {
                    video.currentTime = initialDirectSeek;
                }
                initialDirectSeek = 0;
            }, { once: true });
        }

        // 如果直连模式播放报错，自动无缝降级到 FFmpeg 转码模式！
        video.addEventListener('error', () => {
            if (playMode === 'direct') {
                const pos = getCurrentPos();
                playMode = 'transcode';
                streamOffset = pos;
                cinToast('浏览器不支持原格式直连，已自动切换至 FFmpeg 兼容转码播放', 'info');
                renderPlayer();
            }
        });

        video.addEventListener('pause', () => saveProgress(true));
        video.addEventListener('ended', async () => {
            await saveProgress(true);
            if (nextEp) {
                curEp = nextEp;
                playMode = curEp.play_mode || 'direct';
                streamOffset = 0;
                initialDirectSeek = 0;
                cinToast(`即将自动播放下一集：S${String(curEp.season_num).padStart(2,'0')}E${String(curEp.episode_num).padStart(2,'0')}`, 'info');
                renderPlayer();
            }
        });

        if (playMode === 'transcode' && duration > 0) {
            const seekInput = $('#cinTransSeek');
            const timeLabel = $('#cinTransCurTime');
            let dragging = false;
            seekInput.addEventListener('mousedown', () => { dragging = true; });
            seekInput.addEventListener('touchstart', () => { dragging = true; }, { passive: true });
            seekInput.addEventListener('input', () => {
                timeLabel.textContent = cinFmtClock(Number(seekInput.value) || 0);
            });
            seekInput.addEventListener('change', () => {
                dragging = false;
                streamOffset = Number(seekInput.value) || 0;
                renderPlayer();
            });
            video.addEventListener('timeupdate', () => {
                if (dragging) return;
                const pos = Math.min(duration, streamOffset + (Number(video.currentTime) || 0));
                seekInput.value = String(Math.round(pos));
                timeLabel.textContent = cinFmtClock(pos);
            });
            $('#cinSkipBack').onclick = () => {
                streamOffset = Math.max(0, getCurrentPos() - 30);
                renderPlayer();
            };
            $('#cinSkipFwd').onclick = () => {
                streamOffset = Math.min(duration - 5, getCurrentPos() + 30);
                renderPlayer();
            };
        }

        saveTimer = setInterval(() => saveProgress(false), 10000);

        $('#cinPlayerClose').onclick = cleanup;
        $('#cinToggleMode').onclick = () => {
            const pos = getCurrentPos();
            playMode = playMode === 'direct' ? 'transcode' : 'direct';
            if (playMode === 'transcode') {
                streamOffset = pos;
                initialDirectSeek = 0;
            } else {
                streamOffset = 0;
                initialDirectSeek = pos;
            }
            renderPlayer();
        };
        $('#cinPlayerLocal').onclick = async () => {
            await saveProgress(true);
            try {
                await api('POST', '/api/cinema/open-local', { type: curType, id: curTarget.id, action: 'play' });
                const v = $('#cinemaVideoEl');
                if (v) v.pause();
                cinToast('💻 已调用本机默认播放器打开');
            } catch (err) { cinToast(err.message || '打开失败', 'error'); }
        };
        if ($('#cinPrevEp') && prevEp) {
            $('#cinPrevEp').onclick = async () => {
                await saveProgress(true);
                curEp = prevEp;
                playMode = curEp.play_mode || 'direct';
                streamOffset = 0;
                initialDirectSeek = curEp.position_sec >= 15 ? curEp.position_sec : 0;
                renderPlayer();
            };
        }
        if ($('#cinNextEp') && nextEp) {
            $('#cinNextEp').onclick = async () => {
                await saveProgress(true);
                curEp = nextEp;
                playMode = curEp.play_mode || 'direct';
                streamOffset = 0;
                initialDirectSeek = curEp.position_sec >= 15 ? curEp.position_sec : 0;
                renderPlayer();
            };
        }
    };

    renderPlayer();
}

// ========== 目录与 Jellyfin 迁移设置弹窗 ==========
async function openCinemaSettingsModal() {
    const root = $('#modalRoot');
    const close = () => { root.innerHTML = ''; };

    let cfg;
    try {
        cfg = await api('GET', '/api/cinema/settings');
    } catch (err) {
        cinToast('读取设置失败：' + (err.message || err), 'error');
        return;
    }

    root.innerHTML = `
    <div id="cinCfgOverlay" class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4">
        <div class="bg-white rounded-2xl shadow-2xl w-full max-w-xl overflow-hidden flex flex-col max-h-[88vh]">
            <div class="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
                <div>
                    <h3 class="text-base font-bold text-gray-800">⚙️ 本地影院目录与迁移设置</h3>
                    <p class="text-xs text-gray-400 mt-0.5">支持直接只读迁移本地 Jellyfin 数据库与海报，即使 Jellyfin 服务异常也能完整迁移</p>
                </div>
                <button id="cinCfgClose" type="button" class="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-400 hover:text-gray-700 text-lg">✕</button>
            </div>

            <div class="p-6 space-y-4 overflow-y-auto text-sm">
                <div class="grid grid-cols-2 gap-2.5 text-xs">
                    <div class="p-3 rounded-xl border ${cfg.jellyfin_detected ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-gray-50 border-gray-200 text-gray-500'}">
                        <div class="font-semibold">${cfg.jellyfin_detected ? '✅ 已检测到 Jellyfin 数据库' : '⚪ 未检测到 Jellyfin 数据库'}</div>
                        <div class="text-[11px] opacity-80 mt-0.5">无需启动 Jellyfin 服务即可迁移</div>
                    </div>
                    <div class="p-3 rounded-xl border ${cfg.ffmpeg_detected ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-amber-50 border-amber-200 text-amber-700'}">
                        <div class="font-semibold">${cfg.ffmpeg_detected ? '✅ 已检测到 FFmpeg' : '⚠️ 未找到 FFmpeg'}</div>
                        <div class="text-[11px] opacity-80 mt-0.5">用于 MKV / AVI / RMVB 实时转码播放</div>
                    </div>
                </div>

                <div>
                    <label class="block text-xs font-medium text-gray-600 mb-1">🎬 电影目录（每行一个路径）</label>
                    <textarea id="cinCfgMovieDirs" rows="2" placeholder="例如：H:\\电影"
                        class="w-full px-3 py-2 text-xs font-mono border border-gray-200 rounded-xl focus:outline-none focus:border-emerald-400">${escCin((cfg.movie_dirs || []).join('\n'))}</textarea>
                </div>
                <div>
                    <label class="block text-xs font-medium text-gray-600 mb-1">📺 剧集目录（每行一个路径，一级子文件夹为一部剧）</label>
                    <textarea id="cinCfgTVDirs" rows="2" placeholder="例如：H:\\电视剧"
                        class="w-full px-3 py-2 text-xs font-mono border border-gray-200 rounded-xl focus:outline-none focus:border-emerald-400">${escCin((cfg.tv_dirs || []).join('\n'))}</textarea>
                </div>
                <div>
                    <label class="block text-xs font-medium text-gray-600 mb-1">🗃️ Jellyfin 数据库路径（jellyfin.db，只读迁移元数据与海报）</label>
                    <input id="cinCfgJF" type="text" value="${escCin(cfg.jellyfin_db_path || '')}" placeholder="E:\\ProgramData\\Jellyfin\\Server\\data\\jellyfin.db"
                        class="w-full px-3 py-2 text-xs font-mono border border-gray-200 rounded-xl focus:outline-none focus:border-emerald-400">
                </div>
                <div>
                    <label class="block text-xs font-medium text-gray-600 mb-1">🎞️ FFmpeg 路径（可选，留空自动探测）</label>
                    <input id="cinCfgFF" type="text" value="${escCin(cfg.ffmpeg_path || '')}" placeholder="E:\\Program Files\\Jellyfin\\Server\\ffmpeg.exe"
                        class="w-full px-3 py-2 text-xs font-mono border border-gray-200 rounded-xl focus:outline-none focus:border-emerald-400">
                </div>
            </div>

            <div class="px-6 py-3.5 border-t border-gray-100 bg-gray-50 flex items-center justify-end gap-2">
                <button id="cinCfgCancel" type="button" class="px-4 py-2 rounded-xl border border-gray-200 bg-white text-xs text-gray-600 hover:bg-gray-50 cursor-pointer">取消</button>
                <button id="cinCfgSaveScan" type="button" class="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-semibold cursor-pointer">💾 保存并立即扫描</button>
            </div>
        </div>
    </div>`;

    $('#cinCfgClose').onclick = close;
    $('#cinCfgCancel').onclick = close;
    $('#cinCfgOverlay').onclick = (e) => { if (e.target.id === 'cinCfgOverlay') close(); };
    $('#cinCfgSaveScan').onclick = async () => {
        const btn = $('#cinCfgSaveScan');
        btn.disabled = true; btn.textContent = '⏳ 保存并扫描中...';
        const splitLines = (v) => String(v || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        try {
            await api('PUT', '/api/cinema/settings', {
                movie_dirs: splitLines($('#cinCfgMovieDirs').value),
                tv_dirs: splitLines($('#cinCfgTVDirs').value),
                jellyfin_db_path: $('#cinCfgJF').value.trim(),
                ffmpeg_path: $('#cinCfgFF').value.trim(),
            });
            const res = await api('POST', '/api/cinema/scan');
            close();
            cinToast(`✅ 已保存并扫描：电影 ${res.movies_total} 部 · 剧集 ${res.series_total} 部（${res.episodes_total} 集）`);
            renderCinemaPage();
        } catch (err) {
            cinToast('保存失败：' + (err.message || err), 'error');
            btn.disabled = false; btn.textContent = '💾 保存并立即扫描';
        }
    };
}
