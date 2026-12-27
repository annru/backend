// ========== 📚 阅读与影音模块（含「阅读」与「影音」两个子模块，支持豆瓣 CSV/JSON 导入与 RSS 同步） ==========

const LIB_META = {
    reading: {
        kind: 'reading',
        icon: '📖',
        title: '阅读',
        subtitle: '记录读过的书、在读进度、想读书单与书摘感悟',
        unit: '本',
        addLabel: '记录一本',
        creatorLabel: '作者',
        creatorPlaceholder: '如：刘慈欣 / 余华',
        regionLabel: '出版社 / 国家',
        regionPlaceholder: '如：重庆出版社 / 中国',
        yearLabel: '出版年份',
        titlePlaceholder: '输入书名或文章标题',
        progressPlaceholder: '如：第 3 章 / P128 / 65%',
        subtypes: ['纸质书', '电子书', '网文/专栏', '漫画', '有声书', '文章', '书籍'],
        defaultSubtype: '书籍',
        statuses: {
            done:    { label: '读过', badge: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
            doing:   { label: '在读', badge: 'bg-sky-50 text-sky-700 border-sky-200' },
            wish:    { label: '想读', badge: 'bg-amber-50 text-amber-700 border-amber-200' },
            dropped: { label: '弃坑', badge: 'bg-gray-100 text-gray-500 border-gray-200' },
        },
        accentBg: 'bg-emerald-500 hover:bg-emerald-600',
        placeholderGrad: 'from-emerald-50 to-teal-100 text-emerald-700',
    },
    watching: {
        kind: 'watching',
        icon: '🎬',
        title: '影音',
        subtitle: '记录看过的电影、剧集、纪录片、动漫与观影短评（支持豆瓣导入）',
        unit: '部',
        addLabel: '记录一部',
        creatorLabel: '导演 / 主创',
        creatorPlaceholder: '如：克里斯托弗·诺兰',
        regionLabel: '国家 / 地区',
        regionPlaceholder: '如：美国 / 日本 / 中国大陆',
        yearLabel: '上映年份',
        titlePlaceholder: '输入片名 / 剧名',
        progressPlaceholder: '如：S01E05 / 第 8 集',
        subtypes: ['电影', '剧集', '纪录片', '动漫', '综艺', '短片'],
        defaultSubtype: '电影',
        statuses: {
            done:    { label: '看过', badge: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
            doing:   { label: '在看', badge: 'bg-sky-50 text-sky-700 border-sky-200' },
            wish:    { label: '想看', badge: 'bg-amber-50 text-amber-700 border-amber-200' },
            dropped: { label: '弃剧', badge: 'bg-gray-100 text-gray-500 border-gray-200' },
        },
        accentBg: 'bg-emerald-500 hover:bg-emerald-600',
        placeholderGrad: 'from-indigo-50 to-sky-100 text-indigo-700',
    },
};

const __libraryState = {
    reading:  { status: 'all', subtype: 'all', year: 'all', tag: '', favorite: false, q: '', sort: 'date', viewMode: 'grid' },
    watching: { status: 'all', subtype: 'all', year: 'all', tag: '', favorite: false, q: '', sort: 'date', viewMode: 'grid' },
};

function escLib(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function libTodayStr() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function libCoverUrl(cover) {
    const c = String(cover || '').trim();
    if (!c) return '';
    if (/^https?:\/\//i.test(c) || c.startsWith('/api/')) return c;
    return '/api/media/stored/' + c.replace(/^\/+/, '');
}

function libToast(msg, type = 'success') {
    const el = document.createElement('div');
    const cls = type === 'error'
        ? 'bg-rose-600 text-white'
        : type === 'info'
            ? 'bg-gray-800 text-white'
            : 'bg-emerald-600 text-white';
    el.className = `fixed bottom-6 right-6 z-[80] px-4 py-2.5 rounded-xl shadow-lg text-sm font-medium transition-opacity duration-300 ${cls}`;
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; }, 2800);
    setTimeout(() => { el.remove(); }, 3200);
}

function libRenderStars(rating, sizeCls = 'text-xs') {
    const r = Number(rating) || 0;
    if (r <= 0) return `<span class="${sizeCls} text-gray-300">未评分</span>`;
    const full = Math.floor(r);
    const half = (r - full) >= 0.4;
    let html = `<span class="inline-flex items-center gap-0.5 ${sizeCls} text-amber-400" title="${r} / 5 星">`;
    for (let i = 1; i <= 5; i++) {
        if (i <= full) html += '★';
        else if (i === full + 1 && half) html += '<span class="opacity-65">★</span>';
        else html += '<span class="text-gray-200">★</span>';
    }
    html += `<span class="ml-1 font-mono text-gray-500">${r % 1 === 0 ? r.toFixed(0) : r.toFixed(1)}</span></span>`;
    return html;
}

// ========== 主页面渲染（阅读 / 影音 共用） ==========
async function renderLibraryPage(kind = 'watching') {
    const meta = LIB_META[kind] || LIB_META.watching;
    const st = __libraryState[meta.kind];
    const view = $('#view');

    const params = new URLSearchParams();
    params.set('kind', meta.kind);
    if (st.status && st.status !== 'all') params.set('status', st.status);
    if (st.subtype && st.subtype !== 'all') params.set('subtype', st.subtype);
    if (st.year && st.year !== 'all') params.set('year', st.year);
    if (st.tag) params.set('tag', st.tag);
    if (st.favorite) params.set('favorite', '1');
    if (st.q) params.set('q', st.q);
    if (st.sort) params.set('sort', st.sort);

    const data = await api('GET', '/api/library/items?' + params.toString());
    const items = data.items || [];
    const stats = data.stats || {};
    const missingCoverCount = items.filter(it => !String(it.cover || '').trim()).length;

    const subtypeList = Array.from(new Set([...meta.subtypes, ...(stats.subtypes || []).map(x => x.name)]));
    const statusOrder = ['all', 'done', 'doing', 'wish', 'dropped'];
    const statusCount = {
        all: stats.total || 0,
        done: stats.done || 0,
        doing: stats.doing || 0,
        wish: stats.wish || 0,
        dropped: stats.dropped || 0,
    };

    const renderCover = (it, sizeCls) => {
        const url = libCoverUrl(it.cover);
        if (url) {
            return `<img src="${escLib(url)}" referrerpolicy="no-referrer" loading="lazy" alt="${escLib(it.title)}"
                class="${sizeCls} object-cover rounded-lg bg-gray-100 shrink-0 border border-gray-100"
                onerror="this.outerHTML='<div class=&quot;${sizeCls} rounded-lg bg-gradient-to-br ${meta.placeholderGrad} flex flex-col items-center justify-center shrink-0 p-1 text-center&quot;><span class=&quot;text-xl&quot;>${meta.icon}</span></div>'">`;
        }
        return `<div class="${sizeCls} rounded-lg bg-gradient-to-br ${meta.placeholderGrad} flex flex-col items-center justify-center shrink-0 p-1.5 text-center border border-gray-100/80">
            <span class="text-xl leading-none">${meta.icon}</span>
            <span class="text-[10px] font-medium mt-1 line-clamp-2 opacity-80">${escLib(it.title.slice(0, 8))}</span>
        </div>`;
    };

    const renderCard = (it) => {
        const stInfo = meta.statuses[it.status] || meta.statuses.done;
        const subMeta = [it.creator, it.year, it.region].filter(Boolean).join(' · ');
        const tagsHtml = (it.tags || []).slice(0, 4).map(t =>
            `<button type="button" data-lib-tag-pick="${escLib(t)}" class="px-1.5 py-0.5 rounded bg-gray-100 hover:bg-emerald-50 hover:text-emerald-700 text-gray-500 text-[10px] transition">#${escLib(t)}</button>`
        ).join('');
        return `
        <div data-lib-card="${it.id}" class="group bg-white rounded-2xl border border-gray-100 hover:border-emerald-200 hover:shadow-md transition p-3.5 flex flex-col cursor-pointer relative">
            <div class="flex gap-3">
                ${renderCover(it, 'w-[72px] h-[102px]')}
                <div class="flex-1 min-w-0 flex flex-col">
                    <div class="flex items-start justify-between gap-1.5">
                        <h3 class="font-bold text-gray-800 text-sm leading-snug line-clamp-2 group-hover:text-emerald-700 transition" title="${escLib(it.title)}">${escLib(it.title)}</h3>
                        <button type="button" data-lib-fav="${it.id}" title="${it.is_favorite ? '取消收藏' : '设为收藏'}" class="shrink-0 text-sm leading-none p-1 -mr-1 -mt-0.5 rounded hover:bg-gray-100 ${it.is_favorite ? 'text-rose-500' : 'text-gray-300 hover:text-rose-400'}">${it.is_favorite ? '♥' : '♡'}</button>
                    </div>
                    ${subMeta ? `<div class="text-[11px] text-gray-400 truncate mt-0.5" title="${escLib(subMeta)}">${escLib(subMeta)}</div>` : ''}
                    <div class="flex items-center flex-wrap gap-1 mt-1.5">
                        <span class="px-1.5 py-0.5 rounded border text-[10px] font-medium ${stInfo.badge}">${stInfo.label}</span>
                        ${it.subtype ? `<span class="px-1.5 py-0.5 rounded bg-gray-100 text-gray-600 text-[10px]">${escLib(it.subtype)}</span>` : ''}
                        ${it.source === 'douban' ? `<span class="px-1.5 py-0.5 rounded bg-green-50 text-green-700 text-[10px]">豆瓣</span>` : ''}
                    </div>
                    <div class="mt-auto pt-1.5 flex items-center justify-between gap-1">
                        ${libRenderStars(it.rating, 'text-xs')}
                        ${it.progress ? `<span class="text-[10px] text-sky-600 bg-sky-50 px-1.5 py-0.5 rounded truncate max-w-[90px]" title="${escLib(it.progress)}">${escLib(it.progress)}</span>` : ''}
                    </div>
                </div>
            </div>
            ${it.comment ? `<p class="text-xs text-gray-600 bg-gray-50/80 rounded-lg px-2.5 py-1.5 mt-2.5 line-clamp-2 leading-relaxed">${escLib(it.comment)}</p>` : ''}
            ${tagsHtml ? `<div class="flex flex-wrap gap-1 mt-2">${tagsHtml}</div>` : ''}
            <div class="flex items-center justify-between mt-auto pt-2.5 mt-2 border-t border-gray-50 text-[11px] text-gray-400">
                <span class="font-mono">${it.date ? escLib(it.date) : '未填日期'}</span>
                <div class="flex items-center gap-1.5">
                    ${it.douban_url ? `<a href="${escLib(it.douban_url)}" target="_blank" rel="noopener noreferrer" data-lib-ext class="px-1.5 py-0.5 rounded hover:bg-green-50 text-green-600 transition" title="打开豆瓣页面">豆瓣 ↗</a>` : ''}
                    <button type="button" data-lib-edit="${it.id}" class="px-1.5 py-0.5 rounded hover:bg-gray-100 text-gray-500 hover:text-gray-700 transition">编辑</button>
                    <button type="button" data-lib-del="${it.id}" class="px-1.5 py-0.5 rounded hover:bg-rose-50 text-gray-400 hover:text-rose-600 transition">删除</button>
                </div>
            </div>
        </div>`;
    };

    const renderListRow = (it) => {
        const stInfo = meta.statuses[it.status] || meta.statuses.done;
        const subMeta = [it.creator, it.year, it.region].filter(Boolean).join(' · ');
        return `
        <tr data-lib-card="${it.id}" class="hover:bg-gray-50/80 transition cursor-pointer border-b border-gray-100">
            <td class="px-4 py-2.5">
                <div class="flex items-center gap-3 min-w-[220px]">
                    ${renderCover(it, 'w-9 h-12')}
                    <div class="min-w-0">
                        <div class="font-semibold text-gray-800 text-sm flex items-center gap-1.5">
                            <span class="truncate">${escLib(it.title)}</span>
                            ${it.is_favorite ? '<span class="text-rose-500 text-xs">♥</span>' : ''}
                            ${it.source === 'douban' ? '<span class="px-1 py-0.2 rounded bg-green-50 text-green-700 text-[10px] font-normal">豆瓣</span>' : ''}
                        </div>
                        ${subMeta ? `<div class="text-xs text-gray-400 truncate">${escLib(subMeta)}</div>` : ''}
                    </div>
                </div>
            </td>
            <td class="px-3 py-2.5 whitespace-nowrap"><span class="px-2 py-0.5 rounded bg-gray-100 text-gray-600 text-xs">${escLib(it.subtype || meta.defaultSubtype)}</span></td>
            <td class="px-3 py-2.5 whitespace-nowrap"><span class="px-2 py-0.5 rounded border text-xs font-medium ${stInfo.badge}">${stInfo.label}</span></td>
            <td class="px-3 py-2.5 whitespace-nowrap">${libRenderStars(it.rating, 'text-xs')}</td>
            <td class="px-3 py-2.5 whitespace-nowrap font-mono text-xs text-gray-500">${escLib(it.date || '-')}</td>
            <td class="px-3 py-2.5 text-xs text-gray-500 max-w-[320px] truncate" title="${escLib(it.comment)}">${escLib(it.comment || '')}</td>
            <td class="px-4 py-2.5 text-right whitespace-nowrap space-x-1">
                ${it.douban_url ? `<a href="${escLib(it.douban_url)}" target="_blank" rel="noopener noreferrer" data-lib-ext class="px-2 py-1 rounded text-xs text-green-600 hover:bg-green-50">豆瓣↗</a>` : ''}
                <button type="button" data-lib-edit="${it.id}" class="px-2 py-1 rounded text-xs bg-gray-100 hover:bg-emerald-500 hover:text-white text-gray-700 transition">编辑</button>
                <button type="button" data-lib-del="${it.id}" class="px-2 py-1 rounded text-xs text-gray-400 hover:text-rose-600 hover:bg-rose-50 transition">删除</button>
            </td>
        </tr>`;
    };

    view.innerHTML = `
    <!-- 顶栏 -->
    <div class="flex flex-wrap items-start justify-between gap-4 mb-5">
        <div>
            <h1 class="text-2xl font-bold text-gray-800 flex items-center gap-2">${meta.icon} ${meta.title}</h1>
            <p class="text-sm text-gray-400 mt-1">${meta.subtitle}</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
            ${meta.kind === 'watching' ? `<a href="#/library/cinema" class="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium shadow-sm transition">📺 本地影院</a>` : ''}
            <button id="libAddBtn" type="button" class="px-4 py-2 rounded-xl ${meta.accentBg} text-white text-sm font-medium shadow-sm transition">＋ ${meta.addLabel}</button>
            ${missingCoverCount > 0 ? `<button id="libFetchCoversBtn" type="button" class="px-3.5 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 text-sm font-medium transition">🖼️ 补全封面 (${missingCoverCount})</button>` : ''}
            <button id="libImportBtn" type="button" class="px-3.5 py-2 rounded-xl bg-green-50 hover:bg-green-100 text-green-700 border border-green-200 text-sm font-medium transition">📥 豆瓣 / 文件导入</button>
            <a href="/api/library/export?kind=${meta.kind}" class="px-3.5 py-2 rounded-xl bg-white hover:bg-gray-50 text-gray-600 border border-gray-200 text-sm font-medium transition">📤 导出备份</a>
        </div>
    </div>

    <!-- 核心统计卡 -->
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <button type="button" data-lib-kpi="done" class="text-left bg-white rounded-2xl border ${st.status === 'done' && !st.favorite ? 'border-emerald-300 ring-2 ring-emerald-100' : 'border-gray-100 hover:border-emerald-200'} p-4 transition">
            <div class="text-xs text-gray-400">累计${meta.statuses.done.label}</div>
            <div class="text-2xl font-bold text-gray-800 mt-1">${stats.done || 0} <span class="text-sm font-normal text-gray-400">${meta.unit}</span></div>
            <div class="text-xs text-emerald-600 mt-1">今年已${meta.statuses.done.label} ${stats.this_year_done || 0} ${meta.unit}</div>
        </button>
        <button type="button" data-lib-kpi="doing" class="text-left bg-white rounded-2xl border ${st.status === 'doing' ? 'border-sky-300 ring-2 ring-sky-100' : 'border-gray-100 hover:border-sky-200'} p-4 transition">
            <div class="text-xs text-gray-400">${meta.statuses.doing.label} / ${meta.statuses.wish.label}</div>
            <div class="text-2xl font-bold text-sky-600 mt-1">${stats.doing || 0} <span class="text-sm font-normal text-gray-400">${meta.statuses.doing.label}</span></div>
            <div class="text-xs text-gray-400 mt-1">${meta.statuses.wish.label}清单 ${stats.wish || 0} ${meta.unit}</div>
        </button>
        <div class="bg-white rounded-2xl border border-gray-100 p-4">
            <div class="text-xs text-gray-400">平均个人评分</div>
            <div class="text-2xl font-bold text-amber-500 mt-1">${stats.rated_count > 0 ? `★ ${stats.avg_rating}` : '—'}</div>
            <div class="text-xs text-gray-400 mt-1">${stats.rated_count > 0 ? `共评 ${stats.rated_count} ${meta.unit}（满分 5 星）` : '暂无评分记录'}</div>
        </div>
        <button type="button" data-lib-kpi="favorite" class="text-left bg-white rounded-2xl border ${st.favorite ? 'border-rose-300 ring-2 ring-rose-100' : 'border-gray-100 hover:border-rose-200'} p-4 transition">
            <div class="text-xs text-gray-400">收藏 / 五星佳作</div>
            <div class="text-2xl font-bold text-rose-500 mt-1">${stats.favorite_count || 0} <span class="text-sm font-normal text-gray-400">${meta.unit}</span></div>
            <div class="text-xs text-gray-400 mt-1">${st.favorite ? '当前仅看收藏（点击取消）' : '点击筛选收藏佳作'}</div>
        </button>
    </div>

    <!-- 筛选栏 -->
    <div class="bg-white rounded-2xl border border-gray-100 p-4 mb-5 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-3">
            <!-- 状态切换 -->
            <div class="flex flex-wrap items-center gap-1.5">
                ${statusOrder.map(key => {
                    const active = st.status === key;
                    const label = key === 'all' ? '全部' : meta.statuses[key].label;
                    return `<button type="button" data-lib-status="${key}" class="px-3 py-1.5 rounded-full text-xs font-medium border transition ${active ? 'bg-emerald-500 text-white border-emerald-500' : 'bg-white text-gray-600 border-gray-200 hover:border-emerald-300'}">${label} <span class="opacity-75">${statusCount[key]}</span></button>`;
                }).join('')}
            </div>

            <!-- 搜索 + 排序 + 视图切换 -->
            <div class="flex flex-wrap items-center gap-2">
                <div class="relative">
                    <input id="libSearchInput" type="text" value="${escLib(st.q)}" placeholder="搜索名称、${meta.creatorLabel}、标签、短评..."
                        class="w-56 sm:w-64 pl-8 pr-3 py-1.5 text-xs border border-gray-200 rounded-lg focus:outline-none focus:border-emerald-400">
                    <span class="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-xs">🔍</span>
                </div>
                <select id="libSubtypeSelect" class="px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg bg-white text-gray-600 focus:outline-none focus:border-emerald-400">
                    <option value="all" ${st.subtype === 'all' ? 'selected' : ''}>全部分类</option>
                    ${subtypeList.map(s => `<option value="${escLib(s)}" ${st.subtype === s ? 'selected' : ''}>${escLib(s)}</option>`).join('')}
                </select>
                <select id="libYearSelect" class="px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg bg-white text-gray-600 focus:outline-none focus:border-emerald-400">
                    <option value="all" ${st.year === 'all' ? 'selected' : ''}>全部年份</option>
                    ${(stats.years || []).map(y => `<option value="${escLib(y)}" ${st.year === y ? 'selected' : ''}>${escLib(y)} 年</option>`).join('')}
                </select>
                <select id="libSortSelect" class="px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg bg-white text-gray-600 focus:outline-none focus:border-emerald-400">
                    <option value="date" ${st.sort === 'date' ? 'selected' : ''}>按日期排序</option>
                    <option value="rating" ${st.sort === 'rating' ? 'selected' : ''}>按评分排序</option>
                    <option value="created" ${st.sort === 'created' ? 'selected' : ''}>按添加时间</option>
                </select>
                <div class="inline-flex rounded-lg bg-gray-100 p-0.5 text-xs">
                    <button type="button" data-lib-view="grid" class="px-2.5 py-1 rounded-md ${st.viewMode === 'grid' ? 'bg-white text-emerald-600 font-semibold shadow-sm' : 'text-gray-500'}">卡片</button>
                    <button type="button" data-lib-view="list" class="px-2.5 py-1 rounded-md ${st.viewMode === 'list' ? 'bg-white text-emerald-600 font-semibold shadow-sm' : 'text-gray-500'}">列表</button>
                </div>
            </div>
        </div>

        ${(stats.tags || []).length > 0 ? `
        <div class="flex flex-wrap items-center gap-1.5 pt-2 border-t border-gray-100">
            <span class="text-[11px] text-gray-400 mr-1">🏷️ 标签：</span>
            ${st.tag ? `<button type="button" data-lib-tag="" class="px-2 py-0.5 rounded-full text-[11px] bg-gray-200 text-gray-700 hover:bg-gray-300">✕ 清除「${escLib(st.tag)}」</button>` : ''}
            ${(stats.tags || []).slice(0, 18).map(t => `
                <button type="button" data-lib-tag="${escLib(t.name)}" class="px-2 py-0.5 rounded-full text-[11px] border transition ${st.tag === t.name ? 'bg-emerald-500 text-white border-emerald-500' : 'bg-gray-50 text-gray-600 border-gray-200 hover:border-emerald-300'}">#${escLib(t.name)} <span class="opacity-65">${t.count}</span></button>
            `).join('')}
        </div>` : ''}
    </div>

    <!-- 内容区 -->
    ${items.length === 0 ? `
    <div class="bg-white rounded-2xl border border-gray-100 py-16 px-6 text-center">
        <div class="text-5xl mb-3">${meta.icon}</div>
        <div class="text-gray-600 font-medium mb-1">${(stats.total || 0) === 0 ? `还没有任何${meta.title}记录` : '当前筛选条件下没有匹配的记录'}</div>
        <p class="text-xs text-gray-400 mb-5">${(stats.total || 0) === 0 ? `你可以手动添加一条记录，或点击「豆瓣 / 文件导入」把豆瓣历史${meta.title}记录批量导入进来` : '试试切换状态、清空搜索词或重置筛选条件'}</p>
        <div class="flex items-center justify-center gap-2.5 flex-wrap">
            ${(stats.total || 0) === 0 ? `
            <button id="libEmptyAddBtn" type="button" class="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-medium transition">＋ ${meta.addLabel}</button>
            <button id="libEmptyImportBtn" type="button" class="px-4 py-2 rounded-xl bg-green-50 hover:bg-green-100 text-green-700 border border-green-200 text-sm font-medium transition">📥 导入豆瓣记录</button>` : `
            <button id="libResetFilterBtn" type="button" class="px-4 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-sm font-medium transition">重置筛选</button>`}
        </div>
    </div>` : st.viewMode === 'list' ? `
    <div class="bg-white rounded-2xl border border-gray-100 overflow-hidden">
        <div class="overflow-x-auto">
            <table class="w-full text-left border-collapse">
                <thead class="bg-gray-50 text-xs text-gray-500 border-b border-gray-100">
                    <tr>
                        <th class="px-4 py-3 font-semibold">名称 / ${meta.creatorLabel}</th>
                        <th class="px-3 py-3 font-semibold whitespace-nowrap">分类</th>
                        <th class="px-3 py-3 font-semibold whitespace-nowrap">状态</th>
                        <th class="px-3 py-3 font-semibold whitespace-nowrap">评分</th>
                        <th class="px-3 py-3 font-semibold whitespace-nowrap">日期</th>
                        <th class="px-3 py-3 font-semibold">短评</th>
                        <th class="px-4 py-3 font-semibold text-right whitespace-nowrap">操作</th>
                    </tr>
                </thead>
                <tbody>${items.map(renderListRow).join('')}</tbody>
            </table>
        </div>
    </div>` : `
    <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4">
        ${items.map(renderCard).join('')}
    </div>`}`;

    // ---- 事件绑定 ----
    const openAdd = () => openLibraryEditorModal(meta.kind, null);
    const openImp = () => openLibraryImportModal(meta.kind);
    $('#libAddBtn') && ($('#libAddBtn').onclick = openAdd);
    $('#libEmptyAddBtn') && ($('#libEmptyAddBtn').onclick = openAdd);
    $('#libImportBtn') && ($('#libImportBtn').onclick = openImp);
    $('#libEmptyImportBtn') && ($('#libEmptyImportBtn').onclick = openImp);
    $('#libFetchCoversBtn') && ($('#libFetchCoversBtn').onclick = async () => {
        const btn = $('#libFetchCoversBtn');
        btn.disabled = true;
        btn.textContent = '🖼️ 正在匹配并下载封面...';
        try {
            const res = await api('POST', '/api/library/covers/fetch', { kind: meta.kind, batch: true });
            libToast(`封面补全完成：成功 ${res.matched} / ${res.total}${res.failed > 0 ? `，未匹配 ${res.failed}` : ''}`);
            renderLibraryPage(meta.kind);
        } catch (err) {
            libToast('封面补全失败：' + err.message, 'error');
            btn.disabled = false;
            btn.textContent = `🖼️ 补全封面 (${missingCoverCount})`;
        }
    });
    $('#libResetFilterBtn') && ($('#libResetFilterBtn').onclick = () => {
        Object.assign(st, { status: 'all', subtype: 'all', year: 'all', tag: '', favorite: false, q: '' });
        renderLibraryPage(meta.kind);
    });

    $$('[data-lib-kpi]').forEach(btn => {
        btn.onclick = () => {
            const k = btn.dataset.libKpi;
            if (k === 'favorite') {
                st.favorite = !st.favorite;
            } else {
                st.favorite = false;
                st.status = st.status === k ? 'all' : k;
            }
            renderLibraryPage(meta.kind);
        };
    });
    $$('[data-lib-status]').forEach(btn => {
        btn.onclick = () => { st.status = btn.dataset.libStatus; renderLibraryPage(meta.kind); };
    });
    $$('[data-lib-tag]').forEach(btn => {
        btn.onclick = () => {
            const t = btn.dataset.libTag;
            st.tag = st.tag === t ? '' : t;
            renderLibraryPage(meta.kind);
        };
    });
    $$('[data-lib-tag-pick]').forEach(btn => {
        btn.onclick = (e) => {
            e.stopPropagation();
            st.tag = btn.dataset.libTagPick;
            renderLibraryPage(meta.kind);
        };
    });
    $$('[data-lib-view]').forEach(btn => {
        btn.onclick = () => { st.viewMode = btn.dataset.libView; renderLibraryPage(meta.kind); };
    });
    $('#libSubtypeSelect') && ($('#libSubtypeSelect').onchange = (e) => { st.subtype = e.target.value; renderLibraryPage(meta.kind); });
    $('#libYearSelect') && ($('#libYearSelect').onchange = (e) => { st.year = e.target.value; renderLibraryPage(meta.kind); });
    $('#libSortSelect') && ($('#libSortSelect').onchange = (e) => { st.sort = e.target.value; renderLibraryPage(meta.kind); });

    const searchInput = $('#libSearchInput');
    if (searchInput) {
        let timer = null;
        searchInput.oninput = () => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                st.q = searchInput.value.trim();
                renderLibraryPage(meta.kind);
            }, 300);
        };
        searchInput.onkeydown = (e) => {
            if (e.key === 'Enter') {
                clearTimeout(timer);
                st.q = searchInput.value.trim();
                renderLibraryPage(meta.kind);
            }
        };
    }

    const itemMap = Object.fromEntries(items.map(it => [String(it.id), it]));
    $$('[data-lib-ext]').forEach(a => { a.onclick = (e) => e.stopPropagation(); });
    $$('[data-lib-card]').forEach(el => {
        el.onclick = () => {
            const it = itemMap[el.dataset.libCard];
            if (it) openLibraryEditorModal(meta.kind, it);
        };
    });
    $$('[data-lib-edit]').forEach(btn => {
        btn.onclick = (e) => {
            e.stopPropagation();
            const it = itemMap[btn.dataset.libEdit];
            if (it) openLibraryEditorModal(meta.kind, it);
        };
    });
    $$('[data-lib-fav]').forEach(btn => {
        btn.onclick = async (e) => {
            e.stopPropagation();
            const it = itemMap[btn.dataset.libFav];
            if (!it) return;
            try {
                await api('PUT', `/api/library/items/${it.id}`, { ...it, is_favorite: !it.is_favorite });
                renderLibraryPage(meta.kind);
            } catch (err) {
                libToast('更新收藏失败：' + err.message, 'error');
            }
        };
    });
    $$('[data-lib-del]').forEach(btn => {
        btn.onclick = async (e) => {
            e.stopPropagation();
            const it = itemMap[btn.dataset.libDel];
            if (!it) return;
            if (!confirm(`确定删除「${it.title}」吗？删除后无法恢复。`)) return;
            try {
                await api('DELETE', `/api/library/items/${it.id}`);
                libToast(`已删除「${it.title}」`, 'info');
                renderLibraryPage(meta.kind);
            } catch (err) {
                libToast('删除失败：' + err.message, 'error');
            }
        };
    });
}

// ========== 新增 / 编辑弹窗 ==========
function openLibraryEditorModal(kind, item) {
    const meta = LIB_META[kind] || LIB_META.watching;
    const isEdit = !!(item && item.id);
    const root = $('#modalRoot');

    const init = item || {
        kind: meta.kind,
        subtype: meta.defaultSubtype,
        title: '',
        original_title: '',
        creator: '',
        year: '',
        region: '',
        status: 'done',
        rating: 0,
        progress: '',
        date: libTodayStr(),
        tags: [],
        comment: '',
        notes: '',
        cover: '',
        douban_url: '',
        is_favorite: false,
    };

    let currentRating = Number(init.rating) || 0;
    let currentCover = init.cover || '';

    root.innerHTML = `
    <div id="libModalBackdrop" class="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
        <div class="bg-white rounded-2xl shadow-2xl border border-gray-100 w-full max-w-2xl max-h-[92vh] flex flex-col overflow-hidden">
            <div class="px-6 py-4 border-b border-gray-100 flex items-center justify-between shrink-0">
                <h2 class="text-base font-bold text-gray-800">${meta.icon} ${isEdit ? '编辑' : '新增'}${meta.title}记录</h2>
                <button id="libModalClose" type="button" class="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-400 hover:text-gray-600 text-lg">✕</button>
            </div>
            <div class="p-6 overflow-y-auto space-y-4 text-sm">
                <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div class="sm:col-span-2">
                        <label class="block text-xs text-gray-500 mb-1">名称 <span class="text-rose-500">*</span></label>
                        <input id="lf_title" type="text" value="${escLib(init.title)}" placeholder="${meta.titlePlaceholder}"
                            class="w-full px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-emerald-400">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">分类</label>
                        <select id="lf_subtype" class="w-full px-3 py-2 border border-gray-200 rounded-lg bg-white focus:outline-none focus:border-emerald-400">
                            ${Array.from(new Set([...meta.subtypes, init.subtype].filter(Boolean))).map(s =>
                                `<option value="${escLib(s)}" ${init.subtype === s ? 'selected' : ''}>${escLib(s)}</option>`
                            ).join('')}
                        </select>
                    </div>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">状态</label>
                        <select id="lf_status" class="w-full px-3 py-2 border border-gray-200 rounded-lg bg-white focus:outline-none focus:border-emerald-400">
                            ${Object.entries(meta.statuses).map(([k, v]) =>
                                `<option value="${k}" ${init.status === k ? 'selected' : ''}>${v.label}</option>`
                            ).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">标记 / 完成日期</label>
                        <input id="lf_date" type="date" value="${escLib(init.date)}"
                            class="w-full px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-emerald-400">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">个人评分（0-5星）</label>
                        <div class="flex items-center gap-2 py-1.5">
                            <div id="lf_stars" class="inline-flex items-center gap-0.5 text-xl cursor-pointer select-none"></div>
                            <input id="lf_rating_num" type="number" min="0" max="5" step="0.5" value="${currentRating || ''}" placeholder="0"
                                class="w-14 px-2 py-1 text-xs border border-gray-200 rounded-md text-center font-mono">
                        </div>
                    </div>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">${meta.creatorLabel}</label>
                        <input id="lf_creator" type="text" value="${escLib(init.creator)}" placeholder="${meta.creatorPlaceholder}"
                            class="w-full px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-emerald-400">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">${meta.yearLabel}</label>
                        <input id="lf_year" type="text" value="${escLib(init.year)}" placeholder="如：2024"
                            class="w-full px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-emerald-400">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">${meta.regionLabel}</label>
                        <input id="lf_region" type="text" value="${escLib(init.region)}" placeholder="${meta.regionPlaceholder}"
                            class="w-full px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-emerald-400">
                    </div>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">标签（空格或逗号分隔）</label>
                        <input id="lf_tags" type="text" value="${escLib((init.tags || []).join(' '))}" placeholder="如：科幻 经典 悬疑"
                            class="w-full px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-emerald-400">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">阅读 / 观看进度（可选）</label>
                        <input id="lf_progress" type="text" value="${escLib(init.progress)}" placeholder="${meta.progressPlaceholder}"
                            class="w-full px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-emerald-400">
                    </div>
                </div>

                <div>
                    <label class="block text-xs text-gray-500 mb-1">短评 / 读后感</label>
                    <textarea id="lf_comment" rows="2" placeholder="一句话感受或豆瓣短评..."
                        class="w-full px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-emerald-400 resize-y">${escLib(init.comment)}</textarea>
                </div>

                <div>
                    <label class="block text-xs text-gray-500 mb-1">详细笔记 / 书摘（可选）</label>
                    <textarea id="lf_notes" rows="3" placeholder="记录精彩摘录、长评或思考..."
                        class="w-full px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-emerald-400 resize-y">${escLib(init.notes)}</textarea>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1 border-t border-gray-100">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">封面图（支持上传或填链接）</label>
                        <div class="flex items-center gap-2">
                            <input id="lf_cover" type="text" value="${escLib(currentCover)}" placeholder="图片 URL 或点击右侧匹配/上传"
                                class="flex-1 min-w-0 px-3 py-2 text-xs border border-gray-200 rounded-lg focus:outline-none focus:border-emerald-400">
                            <button id="lf_cover_auto" type="button" class="shrink-0 px-2.5 py-2 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 text-xs font-medium transition">自动匹配</button>
                            <label class="shrink-0 px-3 py-2 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-medium cursor-pointer transition">
                                上传
                                <input id="lf_cover_file" type="file" accept="image/*" class="hidden">
                            </label>
                        </div>
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">豆瓣链接（可选）</label>
                        <input id="lf_douban_url" type="text" value="${escLib(init.douban_url)}" placeholder="https://movie.douban.com/subject/..."
                            class="w-full px-3 py-2 text-xs border border-gray-200 rounded-lg focus:outline-none focus:border-emerald-400">
                    </div>
                </div>

                <div class="flex items-center justify-between pt-1">
                    <label class="inline-flex items-center gap-2 text-xs text-gray-600 cursor-pointer select-none">
                        <input id="lf_favorite" type="checkbox" class="rounded text-rose-500" ${init.is_favorite ? 'checked' : ''}>
                        <span>♥ 标记为收藏 / 精选佳作</span>
                    </label>
                    <div id="lf_cover_preview" class="flex items-center gap-2"></div>
                </div>
            </div>
            <div class="px-6 py-4 border-t border-gray-100 bg-gray-50/70 flex items-center justify-end gap-2 shrink-0">
                <button id="libModalCancel" type="button" class="px-4 py-2 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 text-gray-600 text-sm">取消</button>
                <button id="libModalSave" type="button" class="px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-medium shadow-sm transition">保存</button>
            </div>
        </div>
    </div>`;

    const close = () => { root.innerHTML = ''; };
    $('#libModalClose').onclick = close;
    $('#libModalCancel').onclick = close;
    $('#libModalBackdrop').onclick = (e) => { if (e.target.id === 'libModalBackdrop') close(); };

    const renderStarPicker = () => {
        const box = $('#lf_stars');
        if (!box) return;
        let html = '';
        for (let i = 1; i <= 5; i++) {
            const active = i <= Math.round(currentRating);
            html += `<span data-star="${i}" class="${active ? 'text-amber-400' : 'text-gray-200 hover:text-amber-300'} transition">★</span>`;
        }
        box.innerHTML = html;
        box.querySelectorAll('[data-star]').forEach(s => {
            s.onclick = () => {
                const v = Number(s.dataset.star);
                currentRating = currentRating === v ? 0 : v;
                $('#lf_rating_num').value = currentRating || '';
                renderStarPicker();
            };
        });
    };
    renderStarPicker();
    $('#lf_rating_num').oninput = (e) => {
        const v = parseFloat(e.target.value);
        currentRating = isNaN(v) ? 0 : Math.max(0, Math.min(5, v));
        renderStarPicker();
    };

    const refreshPreview = () => {
        const wrap = $('#lf_cover_preview');
        const url = libCoverUrl($('#lf_cover').value);
        wrap.innerHTML = url
            ? `<img src="${escLib(url)}" referrerpolicy="no-referrer" class="w-8 h-11 object-cover rounded border border-gray-200" onerror="this.remove()">`
            : '';
    };
    refreshPreview();
    $('#lf_cover').oninput = refreshPreview;

    $('#lf_cover_auto').onclick = async () => {
        const title = ($('#lf_title').value || '').trim();
        if (!title) {
            libToast('请先填写名称再自动匹配封面', 'error');
            $('#lf_title').focus();
            return;
        }
        const btn = $('#lf_cover_auto');
        btn.disabled = true;
        btn.textContent = '匹配中...';
        try {
            const res = await api('POST', '/api/library/covers/fetch', {
                kind: meta.kind,
                title,
                original_title: init.original_title || '',
                creator: ($('#lf_creator').value || '').trim(),
                year: ($('#lf_year').value || '').trim(),
            });
            $('#lf_cover').value = res.path;
            refreshPreview();
            libToast('已自动匹配并缓存封面');
        } catch (err) {
            libToast(err.message || '未找到匹配封面', 'error');
        } finally {
            btn.disabled = false;
            btn.textContent = '自动匹配';
        }
    };

    $('#lf_cover_file').onchange = async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const fd = new FormData();
        fd.append('file', file);
        try {
            const resp = await fetch('/api/library/covers/upload', { method: 'POST', body: fd });
            const d = await resp.json();
            if (!resp.ok) throw new Error(d.error || '上传失败');
            $('#lf_cover').value = d.path;
            refreshPreview();
            libToast('封面已上传');
        } catch (err) {
            libToast('封面上传失败：' + err.message, 'error');
        }
    };

    $('#libModalSave').onclick = async () => {
        const title = $('#lf_title').value.trim();
        if (!title) {
            libToast('请填写名称', 'error');
            $('#lf_title').focus();
            return;
        }
        const tagsRaw = $('#lf_tags').value.trim();
        const tags = tagsRaw ? tagsRaw.split(/[\s,，、;；/]+/).map(s => s.trim()).filter(Boolean) : [];
        const payload = {
            kind: meta.kind,
            subtype: $('#lf_subtype').value,
            title,
            original_title: init.original_title || '',
            creator: $('#lf_creator').value.trim(),
            year: $('#lf_year').value.trim(),
            region: $('#lf_region').value.trim(),
            status: $('#lf_status').value,
            rating: currentRating,
            progress: $('#lf_progress').value.trim(),
            date: $('#lf_date').value.trim(),
            tags,
            comment: $('#lf_comment').value.trim(),
            notes: $('#lf_notes').value.trim(),
            cover: $('#lf_cover').value.trim(),
            douban_url: $('#lf_douban_url').value.trim(),
            douban_id: init.douban_id || '',
            source: init.source || 'manual',
            is_favorite: $('#lf_favorite').checked,
        };
        const btn = $('#libModalSave');
        btn.disabled = true;
        btn.textContent = '保存中...';
        try {
            if (isEdit) {
                await api('PUT', `/api/library/items/${item.id}`, payload);
                libToast(`已更新「${title}」`);
            } else {
                await api('POST', '/api/library/items', payload);
                libToast(`已记录「${title}」`);
            }
            close();
            renderLibraryPage(meta.kind);
        } catch (err) {
            libToast('保存失败：' + err.message, 'error');
            btn.disabled = false;
            btn.textContent = '保存';
        }
    };
}

// ========== 豆瓣 / 文件导入弹窗 ==========
async function libReadTextSmart(file) {
    const buf = await file.arrayBuffer();
    let text = new TextDecoder('utf-8').decode(buf);
    // Windows Excel 直接导出的中文 CSV 可能是 GBK/GB18030，检测到乱码占位符时自动改用 gb18030 解码
    if (text.includes('\uFFFD')) {
        try {
            text = new TextDecoder('gb18030').decode(buf);
        } catch (_) {}
    }
    return text;
}

function openLibraryImportModal(kind) {
    const meta = LIB_META[kind] || LIB_META.watching;
    const root = $('#modalRoot');
    let activeTab = 'file'; // 'file' | 'rss'
    let pickedFile = null;

    const render = () => {
        root.innerHTML = `
        <div id="libImpBackdrop" class="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
            <div class="bg-white rounded-2xl shadow-2xl border border-gray-100 w-full max-w-xl max-h-[90vh] flex flex-col overflow-hidden">
                <div class="px-6 py-4 border-b border-gray-100 flex items-center justify-between shrink-0">
                    <div>
                        <h2 class="text-base font-bold text-gray-800">📥 豆瓣 / 文件导入（${meta.title}）</h2>
                        <p class="text-xs text-gray-400 mt-0.5">支持导入豆瓣历史观影/阅读记录，或本系统 JSON 备份</p>
                    </div>
                    <button id="libImpClose" type="button" class="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-400 text-lg">✕</button>
                </div>

                <!-- Tab 切换 -->
                <div class="px-6 pt-4 flex gap-2 border-b border-gray-100">
                    <button type="button" data-imp-tab="file" class="px-3 py-2 text-xs font-semibold border-b-2 transition ${activeTab === 'file' ? 'border-emerald-500 text-emerald-600' : 'border-transparent text-gray-500 hover:text-gray-700'}">📄 文件导入（全量历史推荐）</button>
                    <button type="button" data-imp-tab="rss" class="px-3 py-2 text-xs font-semibold border-b-2 transition ${activeTab === 'rss' ? 'border-emerald-500 text-emerald-600' : 'border-transparent text-gray-500 hover:text-gray-700'}">📡 豆瓣 RSS 同步（最近动态）</button>
                </div>

                <div class="p-6 overflow-y-auto space-y-4 text-sm">
                    ${activeTab === 'file' ? `
                    <div class="bg-emerald-50/60 border border-emerald-100 rounded-xl p-3.5 text-xs text-emerald-900 space-y-1.5 leading-relaxed">
                        <div class="font-semibold">支持以下格式（自动识别列名 & 去重）：</div>
                        <div>• <b>豆瓣全量导出文件</b>：使用浏览器插件（如「豆伴 / Doufen / 豆瓣书影音导出」）导出的 <b>CSV / JSON</b>，会自动识别评分、星级、日期、标签、短评和豆瓣链接，且书/影会自动分流到对应子模块。</div>
                        <div>• <b>Excel / CSV 表格</b>：支持 UTF-8 与 GBK 编码，<a href="/api/library/template?kind=${meta.kind}" class="text-emerald-700 underline font-medium">下载标准 CSV 模板</a>。</div>
                        <div>• <b>本系统 JSON 备份</b>：跨电脑同步可直接导入本页导出的备份 JSON。</div>
                    </div>

                    <label class="block border-2 border-dashed border-gray-200 hover:border-emerald-400 rounded-xl p-6 text-center cursor-pointer transition bg-gray-50/50">
                        <input id="libImpFile" type="file" accept=".csv,.tsv,.json,.txt" class="hidden">
                        <div class="text-2xl mb-1.5">📂</div>
                        <div id="libImpFileLabel" class="text-sm font-medium text-gray-700">${pickedFile ? `${escLib(pickedFile.name)}（${(pickedFile.size / 1024).toFixed(1)} KB）` : '点击选择 CSV / TSV / JSON 文件'}</div>
                        <div class="text-xs text-gray-400 mt-1">支持最大 25 MB</div>
                    </label>

                    <div>
                        <div class="text-xs font-medium text-gray-600 mb-1.5">重复记录处理方式</div>
                        <div class="grid grid-cols-3 gap-2 text-xs">
                            <label class="flex items-center gap-1.5 p-2.5 rounded-lg border border-gray-200 cursor-pointer has-[:checked]:border-emerald-400 has-[:checked]:bg-emerald-50/40">
                                <input type="radio" name="libImpMode" value="merge" checked>
                                <span>合并更新（推荐）</span>
                            </label>
                            <label class="flex items-center gap-1.5 p-2.5 rounded-lg border border-gray-200 cursor-pointer has-[:checked]:border-emerald-400 has-[:checked]:bg-emerald-50/40">
                                <input type="radio" name="libImpMode" value="skip">
                                <span>跳过已有</span>
                            </label>
                            <label class="flex items-center gap-1.5 p-2.5 rounded-lg border border-gray-200 cursor-pointer has-[:checked]:border-rose-300 has-[:checked]:bg-rose-50/40">
                                <input type="radio" name="libImpMode" value="replace">
                                <span>清空后替换</span>
                            </label>
                        </div>
                    </div>
                    <div id="libImpResult"></div>
                    ` : `
                    <div class="bg-sky-50/70 border border-sky-100 rounded-xl p-3.5 text-xs text-sky-900 space-y-1.5 leading-relaxed">
                        <div class="font-semibold">关于豆瓣公开 RSS 同步：</div>
                        <div>• 无需登录豆瓣账号，只要你的豆瓣个人主页对外公开，即可一键拉取最近标记的书影音。</div>
                        <div>• 注意：豆瓣官方 RSS <b>仅返回最近约 10 条动态</b>，适合日常增量同步；若要一次性导入几百条全部历史记录，请切换到「文件导入」。</div>
                    </div>

                    <div>
                        <label class="block text-xs text-gray-600 mb-1">豆瓣用户名 / ID 或个人主页链接</label>
                        <input id="libRssUser" type="text" placeholder="例如：12345678 或 https://www.douban.com/people/xxxx/"
                            class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-emerald-400">
                    </div>

                    <div class="grid grid-cols-2 gap-3 text-xs">
                        <div>
                            <label class="block text-gray-600 mb-1">导入范围</label>
                            <select id="libRssScope" class="w-full px-3 py-2 border border-gray-200 rounded-lg bg-white">
                                <option value="all">阅读 + 影音 全部导入</option>
                                <option value="${meta.kind}">仅导入「${meta.title}」</option>
                            </select>
                        </div>
                        <div>
                            <label class="block text-gray-600 mb-1">重复处理</label>
                            <select id="libRssMode" class="w-full px-3 py-2 border border-gray-200 rounded-lg bg-white">
                                <option value="merge">合并更新（推荐）</option>
                                <option value="skip">跳过已有</option>
                            </select>
                        </div>
                    </div>
                    <div id="libRssResult"></div>
                    `}
                </div>

                <div class="px-6 py-4 border-t border-gray-100 bg-gray-50/70 flex items-center justify-end gap-2 shrink-0">
                    <button id="libImpCancel" type="button" class="px-4 py-2 rounded-xl border border-gray-200 bg-white hover:bg-gray-50 text-gray-600 text-sm">关闭</button>
                    ${activeTab === 'file'
                        ? `<button id="libImpSubmit" type="button" class="px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-medium shadow-sm transition">开始导入</button>`
                        : `<button id="libRssSubmit" type="button" class="px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-medium shadow-sm transition">立即拉取并导入</button>`}
                </div>
            </div>
        </div>`;

        const close = () => { root.innerHTML = ''; };
        $('#libImpClose').onclick = close;
        $('#libImpCancel').onclick = close;
        $('#libImpBackdrop').onclick = (e) => { if (e.target.id === 'libImpBackdrop') close(); };
        $$('[data-imp-tab]').forEach(btn => {
            btn.onclick = () => { activeTab = btn.dataset.impTab; render(); };
        });

        if (activeTab === 'file') {
            $('#libImpFile').onchange = (e) => {
                pickedFile = e.target.files && e.target.files[0];
                if (pickedFile) {
                    $('#libImpFileLabel').textContent = `${pickedFile.name}（${(pickedFile.size / 1024).toFixed(1)} KB）`;
                }
            };
            $('#libImpSubmit').onclick = async () => {
                if (!pickedFile) {
                    libToast('请先选择要导入的 CSV 或 JSON 文件', 'error');
                    return;
                }
                const mode = document.querySelector('input[name="libImpMode"]:checked')?.value || 'merge';
                if (mode === 'replace' && !confirm(`确定清空当前「${meta.title}」的所有记录后再导入吗？`)) return;
                const btn = $('#libImpSubmit');
                btn.disabled = true;
                btn.textContent = '导入中...';
                try {
                    const content = await libReadTextSmart(pickedFile);
                    const ext = (pickedFile.name.split('.').pop() || '').toLowerCase();
                    const format = ext === 'json' ? 'json' : (ext === 'csv' || ext === 'tsv' ? 'csv' : 'auto');
                    const res = await api('POST', '/api/library/import', {
                        kind: meta.kind,
                        mode,
                        format,
                        content,
                    });
                    const msg = `导入完成：共解析 ${res.total} 条（新增 ${res.inserted}，更新 ${res.updated}，跳过 ${res.skipped}；影音 ${res.watching_count} / 阅读 ${res.reading_count}）`;
                    $('#libImpResult').innerHTML = `<div class="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">${escLib(msg)}</div>`;
                    libToast(`成功导入 ${res.inserted + res.updated} 条记录`);
                    renderLibraryPage(meta.kind);
                } catch (err) {
                    $('#libImpResult').innerHTML = `<div class="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">${escLib(err.message)}</div>`;
                } finally {
                    btn.disabled = false;
                    btn.textContent = '开始导入';
                }
            };
        } else {
            $('#libRssSubmit').onclick = async () => {
                const douban_user = ($('#libRssUser').value || '').trim();
                if (!douban_user) {
                    libToast('请输入豆瓣用户名/ID 或主页链接', 'error');
                    return;
                }
                const btn = $('#libRssSubmit');
                btn.disabled = true;
                btn.textContent = '拉取中...';
                try {
                    const res = await api('POST', '/api/library/import/douban-rss', {
                        douban_user,
                        kind: $('#libRssScope').value,
                        mode: $('#libRssMode').value,
                    });
                    const msg = res.total > 0
                        ? `同步完成：拉取到 ${res.total} 条（新增 ${res.inserted}，更新 ${res.updated}，跳过 ${res.skipped}；影音 ${res.watching_count} / 阅读 ${res.reading_count}）`
                        : '已连接豆瓣 RSS，但未发现符合条件的书影音记录。';
                    $('#libRssResult').innerHTML = `<div class="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">${escLib(msg)}</div>`;
                    if (res.total > 0) {
                        libToast(`已同步 ${res.inserted + res.updated} 条豆瓣动态`);
                        renderLibraryPage(meta.kind);
                    }
                } catch (err) {
                    $('#libRssResult').innerHTML = `<div class="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">${escLib(err.message)}</div>`;
                } finally {
                    btn.disabled = false;
                    btn.textContent = '立即拉取并导入';
                }
            };
        }
    };

    render();
}
