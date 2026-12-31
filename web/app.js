// ========== 工具 ==========
const $ = (s, c = document) => c.querySelector(s);
const $$ = (s, c = document) => [...c.querySelectorAll(s)];
let _tennisMonthOffset = 0;  // 仪表盘网球日历翻月偏移（以当前月为基准）
let _weatherDayOffset = 0;   // 仪表盘天气翻日偏移
const fmtSize = b => b < 1024 ? b+'B' : b<1024*1024 ? (b/1024).toFixed(1)+'KB' : (b/1024/1024).toFixed(1)+'MB';
const fmtTime = (u, f='YYYY-MM-DD HH:mm') => {
    if (!u) return '';
    const d = new Date(u * (typeof u === 'number' && u > 1e12 ? 1 : 1000));
    const p = n => String(n).padStart(2,'0');
    return f.replace('YYYY',d.getFullYear()).replace('MM',p(d.getMonth()+1))
        .replace('DD',p(d.getDate())).replace('HH',p(d.getHours()))
        .replace('mm',p(d.getMinutes()));
};
const fmtDate = u => fmtTime(u, 'YYYY-MM-DD');

// DB 里存的是 "healthydietlog/media/xxx.jpg" 这种相对路径
// 拼成 /api/media/stored/xxx 就能被 media.Handler 提供出去
function mediaUrl(path) {
    if (!path) return '';
    path = String(path).trim();
    if (!path) return '';
    if (/^https?:\/\//i.test(path)) return path;     // 已经是 http 直接返回
    if (path.startsWith('/api/')) return path;        // 已经是 API 路径直接返回
    // 去掉开头的 / 防止双斜杠
    let p = path.replace(/^\/+/, '');
    return '/api/media/stored/' + p;
}
function mediaThumbUrl(path, w = 720) {
    const u = mediaUrl(path);
    if (!u || !u.startsWith('/api/media/stored/')) return u;
    return u + (u.includes('?') ? '&' : '?') + 'w=' + w;
}
function parseMediaList(raw) {
    return String(raw || '').split('\n').map(s => s.trim()).filter(Boolean).map(mediaUrl);
}
function renderThumb(url) {
    return `<img src="${url}" class="w-20 h-20 object-cover rounded-lg flex-shrink-0" loading="lazy" onerror="this.style.display='none'">`;
}

async function api(m, p, body=null) {
    const o = {method: m, headers: {}};
    if (body !== null) { o.headers['Content-Type']='application/json'; o.body=JSON.stringify(body); }
    // GET 允许重试（瞬态错误如 database is locked / 5xx），POST 不重试避免重复提交
    const maxAttempt = (m === 'GET') ? 3 : 1;
    let lastErr = null;
    for (let attempt = 0; attempt < maxAttempt; attempt++) {
        if (attempt > 0) await new Promise(r => setTimeout(r, 300));
        try {
            const r = await fetch(p, o);
            const t = await r.text();
            let d = null;
            if (t) {
                try { d = JSON.parse(t); }
                catch (e) {
                    const snippet = t.length > 80 ? t.slice(0, 80) + '...' : t;
                    throw new Error((r.status >= 500 ? '服务繁忙，请重试 (' : '响应格式错误 (') + r.status + '): ' + snippet);
                }
            }
            if (!r.ok) throw new Error((d && d.error) || 'HTTP ' + r.status);
            return d;
        } catch (e) {
            lastErr = e;
        }
    }
    throw lastErr;
}

// ========== 本机模块显隐控制（来自 config.json 的 hidden_modules） ==========
const __hiddenState = {
    loaded: false,
    groups: new Set(),
    routes: new Set(),
};

function normalizeHiddenRule(s) {
    return String(s || '')
        .trim()
        .replace(/\\/g, '/')
        .split('/')
        .map(p => p.trim().replace(/^[^\u4e00-\u9fa5A-Za-z0-9_-]+/, '').trim().toLowerCase())
        .join('/');
}

function applyHiddenModules(rawList) {
    __hiddenState.groups.clear();
    __hiddenState.routes.clear();
    __hiddenState.loaded = true;

    const rules = new Set((rawList || []).map(normalizeHiddenRule).filter(Boolean));
    if (!rules.size) return;
    if (rules.has('空调伴侣') || rules.has('ac')) {
        __hiddenState.routes.add('ac');
    }

    $$('.group-toggle[data-group]').forEach(btn => {
        const groupId = String(btn.dataset.group || '').toLowerCase();
        const groupTitle = normalizeHiddenRule((btn.querySelector('span') || btn).textContent);
        const wrapper = btn.parentElement;
        const nav = document.querySelector(`[data-group-items="${btn.dataset.group}"]`);
        const links = nav ? $$('a.sidebar-item[data-route]', nav) : [];

        if (rules.has(groupId) || (groupTitle && rules.has(groupTitle))) {
            __hiddenState.groups.add(groupId);
            links.forEach(a => __hiddenState.routes.add(String(a.dataset.route || '').toLowerCase()));
            if (wrapper) wrapper.classList.add('hidden');
            return;
        }

        let visibleCount = 0;
        links.forEach(a => {
            const routeKey = String(a.dataset.route || '').toLowerCase();
            const spans = a.querySelectorAll('span');
            const subLabel = normalizeHiddenRule(spans.length >= 2 ? spans[1].textContent : a.textContent);
            const fullLabel = groupTitle && subLabel ? `${groupTitle}/${subLabel}` : '';
            const fullKey = groupId && subLabel ? `${groupId}/${subLabel}` : '';
            const hit = rules.has(routeKey) ||
                (subLabel && rules.has(subLabel)) ||
                (fullLabel && rules.has(fullLabel)) ||
                (fullKey && rules.has(fullKey));
            if (hit) {
                __hiddenState.routes.add(routeKey);
                a.classList.add('hidden');
            } else {
                visibleCount++;
            }
        });

        if (links.length > 0 && visibleCount === 0) {
            __hiddenState.groups.add(groupId);
            if (wrapper) wrapper.classList.add('hidden');
        }
    });

    $$('aside a.sidebar-item[data-route]').forEach(a => {
        if (a.closest('[data-group-items]')) return;
        const routeKey = String(a.dataset.route || '').toLowerCase();
        const spans = a.querySelectorAll('span');
        const label = normalizeHiddenRule(spans.length >= 2 ? spans[1].textContent : a.textContent);
        if (rules.has(routeKey) || (label && rules.has(label))) {
            __hiddenState.routes.add(routeKey);
            a.classList.add('hidden');
        }
    });
}

function isModuleGroupHidden(groupId) {
    return __hiddenState.groups.has(String(groupId || '').toLowerCase());
}

function isRouteHidden(page, sub) {
    const p = String(page || '').toLowerCase();
    const s = String(sub || '').toLowerCase();
    if (!p || p === 'home') return false;
    if (__hiddenState.groups.has(p)) return true;
    const key = s ? `${p}-${s}` : p;
    if (__hiddenState.routes.has(key)) return true;
    if (p === 'other' && !s && __hiddenState.routes.has('other-finance')) return true;
    if (p === 'library' && !s && __hiddenState.routes.has('library-watching')) return true;
    return false;
}

// ========== 路由 ==========
const MEAL_TYPES = ['早餐','午餐','晚餐','加餐','夜宵'];
const MEAL_SCENES = ['堂食','外卖','在家做','食堂','聚餐'];
let _prevHash = '';  // 上一个路由，用于判断详情页返回来源

async function route() {
    const hash = (location.hash || '#/home').replace(/^#/, '');
    // 关键：在 _prevHash 被覆盖前，先挂到 window 上，让详情页能读到真正的上一页
    window.__routePrevHash = _prevHash;
    _prevHash = hash;
    const view = $('#view');
    view.innerHTML = '<div class="text-gray-400 py-20 text-center">加载中...</div>';
    $$('.sidebar-item').forEach(a => a.classList.remove('active'));

    // 先截断 query string，否则 #/diet?scene=xxx 会导致 parts[0] 含 ?
    const pathHash = hash.split('?')[0];
    // 高亮（两级匹配：diet / diet-tags / tennis-partners）
    const parts = pathHash.split('/').filter(Boolean);
    let key = parts[0] || 'diet';          // 默认只取第一级
    if (parts.length >= 2) key = parts.slice(0, 2).join('-'); // 两级拼接
    if (key === 'tennis-coach-analysis') key = 'tennis-stats';
    const active = $(`#sidebar-scroll .sidebar-item[data-route="${key}"]:not([data-recent-item])`);
    if (active) {
        active.classList.add('active');
    } else {
        // 子页面（detail/edit）没有对应菜单项，高亮父级
        const parent = $(`#sidebar-scroll .sidebar-item[data-route="${parts[0]}"]:not([data-recent-item])`);
        if (parent) parent.classList.add('active');
    }

    const page = parts[0] || 'home';
    const sub = parts[1];
    if (isRouteHidden(page, sub)) {
        location.hash = '#/home';
        return;
    }
    recordRecentNav(active || $(`#sidebar-scroll .sidebar-item[data-route="${parts[0]}"]:not([data-recent-item])`), key);
    // 所有页面统一采用宽屏容器（max-w-[1760px]，定义在 index.html #view 上）
    // 离开来源模块后清除仪表盘来源标记
    if (window.__dashboardFrom && window.__dashboardFrom !== page) window.__dashboardFrom = '';
    const id = parts[2];

    try {
        if (page === 'home' || page === '') { _tennisMonthOffset = 0; return await renderDashboard(); }
        if (page === 'diet') {
            if (sub === 'photos') return await renderDietPhotos();
            if (sub === 'tags') return await renderTags();
            if (sub === 'shops') return await renderShops();
            if (sub === 'shop') return await renderRecords(id);
            if (sub === 'recipes') return await renderRecipes();
            if (sub === 'ingredients') return await renderIngredients();
            if (sub === 'snapshots') return await renderDietSnapshots();
            if (sub === 'new') return await renderRecordForm(null);
            if (sub === 'edit') return await renderRecordForm(id);
            if (sub === 'detail') return await renderRecordDetail(id);
            return await renderRecords();
        }
        if (page === 'tennis') {
            if (sub === 'courts') return await renderTennisCourts();
            if (sub === 'partners') return await renderTennisPartners();
            if (sub === 'stats' || sub === 'coach-analysis') return await renderTennisStats();
            if (sub === 'tags') return await renderTennisTags();
            if (sub === 'match-watching') return await renderMatchWatching();
            if (sub === 'match-watching-detail') return await renderMatchWatchingDetail(id);
            if (sub === 'gear') return await renderTennisGear();
            if (sub === 'photos') return await renderTennisPhotos();
            if (sub === 'ai-reports') return await renderAIReports();
            if (sub === 'storage') return await renderTennisStorage();
            if (sub === 'detail') return await renderTennisDetail(id);
            return await renderTennisRecords();
        }
        if (page === 'trip') {
            if (sub === 'stats') {
                if (id === 'trend') return await renderTripStatsTrend();
                if (id === 'fees') return await renderTripStatsFees();
                return await renderTripStats();
            }
            if (sub === 'type') return await renderTripTypeList(id);
            if (sub === 'calendar') return await renderTripCalendar();
            if (sub === 'footprint') return await renderTripFootprint();
            if (sub === 'snapshots') return await renderTripSnapshots();
            if (sub === 'detail') return await renderTripDetail(id);
            return await renderTripList();
        }
        if (page === 'emr') {
            if (sub === 'stats') return await renderEmrStats();
            if (sub === 'tags') return await renderEmrTags();
            if (sub === 'patient') return await renderEmrPatientRecords(id);
            if (sub === 'detail') return await renderEmrRecordDetail(id);
            return await renderEmrPatients();
        }
        if (page === 'diary') {
            if (sub === 'ideas') return await renderDiaryIdeas();
            if (sub === 'calendar') return await renderDiaryCalendar();
            if (sub === 'tags') return await renderDiaryTags();
            if (sub === 'stats') return await renderDiaryStats();
            if (sub === 'new') return await renderDiaryEditor(null);
            if (sub === 'edit') return await renderDiaryEditor(id);
            if (sub === 'detail') return await renderDiaryDetail(id);
            return await renderDiaryList();
        }
        if (page === 'library') {
            if (sub === 'reading') return await renderLibraryPage('reading');
            if (sub === 'cinema') return await renderCinemaPage();
            return await renderLibraryPage('watching');
        }
        if (page === 'todo') {
            if (sub === 'calendar') return await renderTodoCalendarPage();
            if (sub === 'stats') return await renderTodoStatsPage();
            return await renderTodoListPage();
        }
        if (page === 'relation') {
            if (sub === 'interactions') return await renderRelationInteractions();
            if (sub === 'groups') return await renderRelationGroups();
            if (sub === 'stats') return await renderRelationStats();
            if (sub === 'new') return await renderRelationEditor(null);
            if (sub === 'edit') return await renderRelationEditor(id);
            if (sub === 'detail') return await renderRelationDetail(id);
            return await renderRelationList();
        }
        if (page === 'topic') {
            if (sub === 'tennis-videos') {
                if (id) return await renderTennisVideoDetail(parseInt(id));
                return await renderTennisVideos();
            }
            if (sub === 'detail') return await renderTopicDetail(id);
            return await renderTopics();
        }
        if (page === 'other') {
            if (sub === 'mumu') return await renderMumuPage();
            if (sub === 'renttimeline') return await renderRentTimelinePage();
            if (sub === 'review') return await renderAnnualReviewPage();
            if (sub === 'briefings') return await renderBriefingsPage();
            if (sub === 'autorunner') return await renderAutoRunnerPage();
            if (sub === 'aaa') return await renderAaaPage();
            if (sub === 'finance' || !sub) return await renderFinancePage();
        }
        if (page === 'transfer') return await renderTransferPage();
        if (page === 'invest') {
            if (sub === 'portfolio') return await renderInvestPortfolioPage();
            if (sub === 'trades') return await renderInvestTradesPage();
            if (sub === 'import') return await renderInvestImportPage();
            if (sub === 'advice') return await renderInvestAdvicePage();
            return await renderInvestLivePage();
        }
        if (page === 'vpssync') return await renderVpsSyncPage();
        if (page === 'wechat') return await renderWeChatPage();
        if (page === 'radar') return await renderRadarPage();
        if (page === 'changelog') return await renderChangelogPage();
        view.innerHTML = '<div class="text-gray-400 py-20 text-center">页面不存在</div>';
    } catch(e) {
        console.error('[route] error:', e);
        const msg = String(e && e.message ? e.message : e)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        view.innerHTML = '<div class="bg-red-50 text-red-700 py-10 px-6 text-center rounded-xl m-6 border border-red-200"><div class="text-lg font-bold mb-2">❌ 加载失败</div><div class="font-mono text-sm break-all">' + msg + '</div><div class="text-xs mt-2 text-red-400">如果是刚拉取代码后运行，请确认已重新编译 homeserver.exe；或按 F12 查看 Console</div></div>';
    }

    // 根据当前路由自动展开对应分组
    const activeGroup = page === 'diet' ? 'diet' : page === 'tennis' ? 'tennis' : page === 'trip' ? 'trip' : page === 'emr' ? 'emr' : page === 'diary' ? 'diary' : page === 'library' ? 'library' : page === 'todo' ? 'todo' : page === 'relation' ? 'relation' : page === 'topic' ? 'topic' : page === 'invest' ? 'invest' : page === 'other' ? 'other' : null;
    if (activeGroup) {
        const btn = document.querySelector(`[data-group="${activeGroup}"]`);
        if (btn) {
            const items = document.querySelector(`[data-group-items="${activeGroup}"]`);
            if (items) items.classList.remove('hidden');
            btn.classList.remove('collapsed');
        }
    }
}

// 侧边栏折叠初始化（localStorage 持久化）
(function initSidebarToggle() {
    const collapsed = JSON.parse(localStorage.getItem('sb-collapsed') || '{}');
    document.querySelectorAll('.group-toggle').forEach(btn => {
        const g = btn.dataset.group;
        const items = document.querySelector(`[data-group-items="${g}"]`);
        if (collapsed[g]) {
            items?.classList.add('hidden');
            btn.classList.add('collapsed');
        }
        btn.addEventListener('click', () => {
            items?.classList.toggle('hidden');
            btn.classList.toggle('collapsed');
            collapsed[g] = items?.classList.contains('hidden') || false;
            localStorage.setItem('sb-collapsed', JSON.stringify(collapsed));
        });
    });

    // 整条左侧菜单栏展开/收起
    const aside = document.getElementById('appSidebar');
    const collapseBtn = document.getElementById('sidebarCollapseBtn');
    const expandBtn = document.getElementById('sidebarExpandBtn');
    const setDrawer = (hide) => {
        if (!aside || !expandBtn) return;
        aside.classList.toggle('w-64', !hide);
        aside.classList.toggle('w-0', hide);
        aside.classList.toggle('border-r-0', hide);
        expandBtn.classList.toggle('hidden', !hide);
        localStorage.setItem('sb-drawer-collapsed', hide ? '1' : '0');
        setTimeout(() => window.dispatchEvent(new Event('resize')), 220);
    };
    if (localStorage.getItem('sb-drawer-collapsed') === '1') {
        setDrawer(true);
    }
    collapseBtn?.addEventListener('click', () => setDrawer(true));
    expandBtn?.addEventListener('click', () => setDrawer(false));
})();

// ========== 🕒 最近浏览（最多保留 6 个子标题） ==========
const RECENT_NAV_KEY = 'homeserver_recent_routes_v1';
const RECENT_NAV_MAX = 6;

function loadRecentNav() {
    try {
        const arr = JSON.parse(localStorage.getItem(RECENT_NAV_KEY) || '[]');
        return Array.isArray(arr) ? arr : [];
    } catch (_) {
        return [];
    }
}

function renderRecentNav(activeRoute) {
    const box = document.getElementById('recent-nav-items');
    if (!box) return;
    const list = loadRecentNav().filter(it => {
        if (!it || !it.route) return false;
        const orig = document.querySelector(`#sidebar-scroll .sidebar-item[data-route="${it.route}"]:not([data-recent-item])`);
        return !orig || !orig.closest('.hidden');
    }).slice(0, RECENT_NAV_MAX);

    if (list.length === 0) {
        box.innerHTML = '<div class="px-3 py-1.5 text-xs text-gray-400">暂无浏览记录</div>';
        return;
    }
    const escHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    box.innerHTML = list.map(it => {
        const isActive = activeRoute && it.route === activeRoute;
        return `<a href="${escHtml(it.href)}" data-recent-item="1" data-route="${escHtml(it.route)}" class="sidebar-item ${isActive ? 'active' : ''} flex items-center gap-2 px-3 py-2 rounded-lg text-gray-600 hover:bg-gray-50 text-sm"><span>${escHtml(it.icon || '📄')}</span><span class="truncate">${escHtml(it.label)}</span></a>`;
    }).join('');
}

function recordRecentNav(el, activeKey) {
    if (!el) {
        renderRecentNav(activeKey);
        return;
    }
    const routeKey = el.dataset.route || '';
    const href = el.getAttribute('href') || '';
    const spans = el.querySelectorAll('span');
    const icon = spans[0] ? spans[0].textContent.trim() : '📄';
    const label = spans[1] ? spans[1].textContent.trim() : el.textContent.trim();
    if (!routeKey || !href || !label) {
        renderRecentNav(activeKey);
        return;
    }
    const next = [
        { route: routeKey, href, icon, label },
        ...loadRecentNav().filter(it => it && it.route !== routeKey),
    ].slice(0, RECENT_NAV_MAX);
    try { localStorage.setItem(RECENT_NAV_KEY, JSON.stringify(next)); } catch (_) {}
    renderRecentNav(routeKey);
}

renderRecentNav('');

document.getElementById('recent-nav-items')?.addEventListener('click', (e) => {
    if (e.target.closest('.sidebar-item')) window.__dashboardFrom = '';
});

// 从侧边栏进入时不显示“返回仪表盘”
$$('.sidebar-item').forEach(a => a.addEventListener('click', () => {
    window.__dashboardFrom = '';
    window.__tripFromStats = false;
}));
window.addEventListener('hashchange', route);

// ========== ✈️ 我的旅行 ==========

const TRIP_TYPE_META = {
    TRAIN:  { icon:'🚄', label:'火车',   color:'bg-white/80 text-blue-700',    cardBg:'bg-[#dce8f6] border-[#c0d6ee] border-l-[4px] border-l-blue-500 hover:bg-[#cfe0f3]' },
    PLANE:  { icon:'✈️', label:'飞机',   color:'bg-white/80 text-cyan-700',    cardBg:'bg-[#d6eef2] border-[#b6dfe6] border-l-[4px] border-l-cyan-500 hover:bg-[#c7e6ec]' },
    CAR:    { icon:'🚗', label:'汽车',   color:'bg-white/80 text-emerald-700', cardBg:'bg-[#d9efe5] border-[#b8dfc9] border-l-[4px] border-l-emerald-500 hover:bg-[#c9e7d9]' },
    HOTEL:  { icon:'🏨', label:'酒店',   color:'bg-white/80 text-purple-700',  cardBg:'bg-[#e6def3] border-[#cfc1e8] border-l-[4px] border-l-purple-500 hover:bg-[#dcd0ee]' },
    TICKET: { icon:'🎟️', label:'门票',   color:'bg-white/80 text-amber-800',   cardBg:'bg-[#f3e6cf] border-[#e4ceaa] border-l-[4px] border-l-amber-500 hover:bg-[#ecdab9]' },
};

function tripTypeMeta(t) { return TRIP_TYPE_META[t] || { icon:'🎫', label:t, color:'bg-white/80 text-gray-700', cardBg:'bg-[#e5e7eb] border-gray-300 border-l-[4px] border-l-gray-500 hover:bg-[#dcdfe4]' }; }

// myTrip 同样的 actualCost 逻辑
function actualCost(t) {
    if (t.is_points_exchange) return 0;
    if (t.refund_fee_percent != null) return roundRailwayFee(t.price * t.refund_fee_percent / 100);
    if (t.rebook_fee_percent != null) return roundRailwayFee(t.price * t.rebook_fee_percent / 100);
    return t.price;
}
function roundRailwayFee(v) { if (v<=0) return 0; return Math.max(Math.round(v*2)/2, 2); }
function isRefundedOrRebooked(t) {
    // 与手机端一致：只要记录了退改比例（包括 0%）就属于退改票
    return t.refund_fee_percent != null || t.rebook_fee_percent != null;
}
function durationMinutes(depStr, arrStr) {
    if (!depStr || !arrStr || depStr === '--:--' || arrStr === '--:--') return 0;
    const dp = depStr.split(':'); const ap = arrStr.split(':');
    if (dp.length !== 2 || ap.length !== 2) return 0;
    const dep = parseInt(dp[0])*60 + parseInt(dp[1]);
    const arr = parseInt(ap[0])*60 + parseInt(ap[1]);
    if (isNaN(dep) || isNaN(arr)) return 0;
    let diff = arr - dep;
    if (diff < 0) diff += 24*60;
    return diff > 0 ? diff : 0;
}
function formatDuration(min) {
    if (!min) return '—';
    const h = Math.floor(min/60), m = min%60;
    if (!h) return m+'分';
    if (!m) return h+'小时';
    return h+'小时'+m+'分';
}
function formatKm(km) {
    if (!km) return '0';
    return km % 1 === 0 ? km.toFixed(0) : km.toFixed(1);
}
function formatMoney(v) {
    if (v == null || isNaN(v)) return '0';
    return v % 1 === 0 ? v.toFixed(0) : v.toFixed(2);
}

// 一次性计算所有统计量（模拟手机端 StatsViewModel.buildStats）
function buildTripStats(tickets) {
    // 归档只是列表折叠标记，所有票根仍参与统计（与手机端一致）
    const valid = tickets;
    const refund = valid.filter(isRefundedOrRebooked);
    const completed = valid.filter(t => !isRefundedOrRebooked(t));
    const travel = completed.filter(t => t.type !== 'HOTEL' && t.type !== 'TICKET');
    const hotel = completed.filter(t => t.type === 'HOTEL');

    const sumKm = arr => arr.reduce((s,t) => s + (+t.distance_km || 0), 0);
    const sumCost = arr => arr.reduce((s,t) => s + actualCost(t), 0);
    const sumDur = arr => arr.reduce((s,t) => s + durationMinutes(t.departure_time, t.arrival_time), 0);

    const byType = {};
    ['TRAIN','PLANE','CAR','HOTEL','TICKET'].forEach(type => {
        const typeTickets = valid.filter(t => t.type === type);
        byType[type] = {
            count: typeTickets.length,
            validCount: typeTickets.filter(t => !isRefundedOrRebooked(t)).length,
            km: type === 'HOTEL' || type === 'TICKET' ? 0 : sumKm(typeTickets.filter(t => !isRefundedOrRebooked(t))),
            cost: sumCost(typeTickets.filter(t => !isRefundedOrRebooked(t))),
        };
    });

    return {
        totalTickets: tickets.length,
        totalTrips: travel.length,
        // 与手机端一致：里程、历时汇总所有非退改记录，酒店按有效订单数计晚
        totalDistanceKm: sumKm(completed),
        totalDurationMin: sumDur(completed),
        totalSpending: sumCost(valid),
        feeCount: refund.length,
        totalFee: sumCost(refund),
        hotelNights: hotel.length,
        byType,
    };
}

// ========== 票务列表（支持按类型过滤） ==========
async function renderTripList(typeFilter) {
    const view = $('#view');
    const tickets = await api('GET','/api/trip/tickets').catch(() => []) || [];
    const filtered = typeFilter ? tickets.filter(t => t.type === typeFilter) : tickets;
    const meta = typeFilter ? tripTypeMeta(typeFilter) : null;
    view.innerHTML = `
    ${typeFilter || window.__tripFromStats
        ? `<a href="#/trip/stats" class="inline-flex items-center gap-1 text-sm text-gray-400 hover:text-gray-600 mb-3">← 返回旅行统计</a>`
        : (window.__dashboardFrom === 'trip' ? `<a href="#/home" class="inline-flex items-center gap-1 text-sm text-gray-400 hover:text-gray-600 mb-3">← 返回仪表盘</a>` : '')}
    <div class="mb-5 flex items-center justify-between">
        <div>
            <h1 class="text-2xl font-bold text-gray-800">${meta ? `${meta.icon} ${meta.label}票根` : '🎫 票务记录'}</h1>
            <p class="text-gray-400 text-sm mt-1">${filtered.length} 条票务${typeFilter ? ` · 全部 ${tickets.length}` : ''}</p>
        </div>
        ${typeFilter ? `<a href="#/trip" onclick="window.__tripFromStats=true" class="text-sm text-blue-500 hover:underline">← 查看全部</a>` : ''}
    </div>`;
    if (!filtered.length) {
        view.innerHTML += `<div class="text-center py-20 text-gray-400"><div class="text-4xl mb-3">🎫</div><div>${typeFilter? `还没有${meta?.label || ''}票根` : '还没有票务记录'}</div><div class="text-xs mt-2">在手机端 myTrip 记录后同步到服务器</div></div>`;
        return;
    }
    const groups = {};
    filtered.forEach(t => {
        const d = t.travel_date?.slice(0,7) || '未知';
        (groups[d] = groups[d] || []).push(t);
    });
    const list = Object.keys(groups).sort().reverse().map(ym => {
        const items = groups[ym];
        const cards = items.map(tripCard).join('');
        return `<div class="mb-6"><div class="text-xs font-semibold text-gray-400 uppercase mb-2">${ym}</div><div class="grid grid-cols-1 md:grid-cols-2 gap-3">${cards}</div></div>`;
    }).join('');
    view.innerHTML += list;
    $$('.trip-card').forEach(el => {
        el.onclick = () => location.hash = `#/trip/detail/${el.dataset.tid}`;
    });
}
function tripCard(t) {
    const meta = tripTypeMeta(t.type);
    const actual = actualCost(t);
    const isHotelOrTicket = t.type === 'HOTEL' || t.type === 'TICKET';
    const headFrom = isHotelOrTicket ? t.from_name : t.from_name;
    const headTo = isHotelOrTicket ? '' : t.to_name;
    const tripPhotos = (() => { try { const a = JSON.parse(t.photos || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } })();
    const thumbnail = t.type === 'TICKET' && tripPhotos.length
        ? '/api/media/stored/mytrip/trip/photos/' + encodeURIComponent(String(tripPhotos[0]).split('/').pop())
        : '';
    return `
    <div data-tid="${t.id}" class="trip-card ${meta.cardBg} rounded-xl border hover:shadow-md transition p-4 cursor-pointer">
        <div class="flex items-center gap-3">
            <div class="flex-1 min-w-0">
                <div class="flex items-center gap-2 mb-2 flex-wrap">
                    <span class="text-xs px-2 py-0.5 rounded-full ${meta.color}">${meta.icon} ${meta.label}</span>
                    ${t.is_archived ? '<span class="text-xs text-gray-400">📦 已归档</span>' : ''}
                    ${t.is_points_exchange ? '<span class="text-xs text-purple-500">积分兑换</span>' : ''}
                    ${t.refund_fee_percent != null ? `<span class="text-xs text-red-500">💸 退票 ${t.refund_fee_percent}%</span>` : ''}
                    ${t.rebook_fee_percent != null ? `<span class="text-xs text-orange-500">🔄 改签 ${t.rebook_fee_percent}%</span>` : ''}
                </div>
                <div class="text-sm font-semibold text-gray-800">${headFrom || '—'}${headTo ? ` <span class="text-gray-400 mx-1">→</span> ${headTo}` : ''}</div>
                <div class="text-xs text-gray-500 mt-1">${t.travel_date} ${t.departure_time}${t.arrival_time?` → ${t.arrival_time}`:''}${t.number?` · ${t.number}`:''}${t.seat_class?` · ${t.seat_class}`:''}</div>
                <div class="flex items-center justify-between mt-2">
                    <span class="text-sm ${t.is_points_exchange?'text-purple-500':'text-gray-700'} font-medium">${t.is_points_exchange?'积分':`¥${formatMoney(actual)}`}</span>
                    <span class="text-xs text-gray-400">${t.passenger_name || '—'}${t.distance_km?` · ${t.distance_km}km`:''}</span>
                </div>
            </div>
            ${thumbnail ? `<img src="${thumbnail}" loading="lazy" alt="门票照片" class="w-14 h-14 sm:w-16 sm:h-16 object-cover rounded-lg border border-gray-100 shrink-0">` : ''}
        </div>
    </div>`;
}
// 按类型过滤的列表页（#/trip/type/:type）
function renderTripTypeList(type) { return renderTripList(type); }

// ========== 详情页 ==========
async function renderTripDetail(id) {
    const view = $('#view');
    const all = await api('GET','/api/trip/tickets').catch(() => []) || [];
    const t = all.find(x => String(x.id) === String(id));
    if (!t) { view.innerHTML = '<div class="text-center py-20 text-gray-400">记录不存在</div>'; return; }
    const meta = tripTypeMeta(t.type);
    const actual = actualCost(t);
    const isHotelOrTicket = t.type === 'HOTEL' || t.type === 'TICKET';
    const trEsc = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');
    const ic = 'w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-400 focus:outline-none';
    const tripPhotos = (() => { try { const a = JSON.parse(t.photos || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } })();
    const photoURL = p => '/api/media/stored/mytrip/trip/photos/' + encodeURIComponent(String(p).split('/').pop());
    let editPhotos = [...tripPhotos];
    view.innerHTML = `
    <div class="mb-5 flex items-center gap-3">
        ${(window.__routePrevHash || '').startsWith('/trip/calendar')
            ? `<a href="#/trip/calendar" class="text-sm text-gray-400 hover:text-gray-600">← 返回行程日历</a>`
            : (!window.__routePrevHash || window.__routePrevHash.replace(/^\//, '').startsWith('home'))
            ? `<a href="#/home" class="text-sm text-gray-400 hover:text-gray-600">← 返回仪表盘</a>`
            : `<a href="#/trip" class="text-sm text-gray-400 hover:text-gray-600">← 返回票根</a>`}
        <h1 class="text-2xl font-bold text-gray-800">${meta.icon} ${meta.label}</h1>
        <button onclick="openTripEdit()" class="ml-auto px-4 py-2 text-sm bg-blue-500 text-white rounded-lg hover:bg-blue-600 shadow-sm">✏️ 编辑</button>
    </div>
    <div class="bg-white rounded-2xl border border-gray-100 p-6">
        <div class="text-lg font-semibold mb-4">${t.from_name || '—'}${isHotelOrTicket ? '' : ` → ${t.to_name || '—'}`}</div>
        <div class="grid grid-cols-2 gap-4 text-sm">
            <div><span class="text-gray-400">📅 日期</span><div>${t.travel_date}${t.check_out_date?` ~ ${t.check_out_date}`:''}</div></div>
            <div><span class="text-gray-400">⏰ 时间</span><div>${t.departure_time || '—'}${t.arrival_time?` → ${t.arrival_time}`:''}</div></div>
            ${!isHotelOrTicket ? `<div><span class="text-gray-400">🔢 车次/号</span><div>${t.number || '—'}</div></div>` : ''}
            ${!isHotelOrTicket ? `<div><span class="text-gray-400">💺 座位</span><div>${t.seat_class || '—'} ${t.seat_number || ''}</div></div>` : ''}
            <div><span class="text-gray-400">👤 乘客</span><div>${t.passenger_name || '—'}</div></div>
            ${!isHotelOrTicket ? `<div><span class="text-gray-400">📏 距离</span><div>${t.distance_km? t.distance_km+' km':'—'}</div></div>` : ''}
            <div><span class="text-gray-400">💰 原价</span><div>¥${formatMoney(t.price)}</div></div>
            <div><span class="text-gray-400">💵 实付</span><div class="font-semibold ${t.is_points_exchange?'text-purple-500':'text-emerald-600'}">${t.is_points_exchange?'积分兑换':`¥${formatMoney(actual)}`}${isRefundedOrRebooked(t) ? ` <span class="text-xs text-red-400">(手续费)</span>` : ''}</div></div>
            ${isRefundedOrRebooked(t) ? `<div><span class="text-gray-400">📉 ${t.refund_fee_percent!=null?'退票':'改签'}费率</span><div class="text-red-500">${t.refund_fee_percent ?? t.rebook_fee_percent}%</div></div>` : ''}
        </div>
        ${t.note? `<div class="mt-4 p-3 bg-amber-50 rounded-lg text-sm">📝 ${t.note}</div>`:''}
        ${tripPhotos.length ? `
        <div class="mt-5">
            <div class="text-sm text-gray-400 mb-2">📷 照片 (${tripPhotos.length})</div>
            <div class="grid grid-cols-3 md:grid-cols-5 gap-2">
                ${tripPhotos.map((p,i) => `<img src="${photoURL(p)}" loading="lazy" class="w-full h-24 object-cover rounded-lg border border-gray-100 cursor-pointer hover:opacity-90" onclick="openTripPhoto(${i})">`).join('')}
            </div>
        </div>` : ''}
    </div>
    <div id="tripPhotoModal" class="hidden fixed inset-0 z-50 flex items-center justify-center modal-backdrop p-4" onclick="closeTripPhoto()">
        <img id="tripPhotoImg" class="max-w-full max-h-full rounded-lg shadow-2xl" onclick="event.stopPropagation()">
    </div>

    <!-- 编辑弹窗（字段与手机端 myTrip 一致） -->
    <div id="tripEditModal" class="hidden fixed inset-0 z-50 flex items-center justify-center modal-backdrop p-4">
        <div class="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            <div class="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
                <h3 class="font-semibold text-gray-800">✏️ 编辑票务</h3>
                <button onclick="closeTripEdit()" class="text-gray-400 hover:text-gray-600 text-lg">✕</button>
            </div>
            <div class="p-5 grid grid-cols-2 gap-4 text-sm">
                <div>
                    <label class="text-xs text-gray-500 mb-1 block">类型</label>
                    <select id="teType" onchange="syncTripEditType()" class="${ic}">
                        ${Object.entries(TRIP_TYPE_META).map(([k,v]) => `<option value="${k}">${v.icon} ${v.label}</option>`).join('')}
                    </select>
                </div>
                <div><label class="text-xs text-gray-500 mb-1 block">乘客 / 入住人</label><input id="tePassenger" class="${ic}" value="${trEsc(t.passenger_name)}"></div>
                <div><label class="text-xs text-gray-500 mb-1 block">出行日期</label><input id="teDate" type="date" class="${ic}" value="${trEsc(t.travel_date)}"></div>
                <div data-hotel><label class="text-xs text-gray-500 mb-1 block">退房日期</label><input id="teCheckout" type="date" class="${ic}" value="${trEsc(t.check_out_date)}"></div>
                <div data-transport><label class="text-xs text-gray-500 mb-1 block">出发时间</label><input id="teDep" class="${ic}" placeholder="HH:MM" value="${trEsc(t.departure_time)}"></div>
                <div data-transport><label class="text-xs text-gray-500 mb-1 block">到达时间</label><input id="teArr" class="${ic}" placeholder="HH:MM" value="${trEsc(t.arrival_time)}"></div>
                <div><label class="text-xs text-gray-500 mb-1 block">出发地 / 酒店 / 景点名称</label><input id="teFrom" class="${ic}" value="${trEsc(t.from_name)}"></div>
                <div data-transport><label class="text-xs text-gray-500 mb-1 block">目的地</label><input id="teTo" class="${ic}" value="${trEsc(t.to_name)}"></div>
                <div data-transport><label class="text-xs text-gray-500 mb-1 block">车次 / 航班号</label><input id="teNumber" class="${ic}" value="${trEsc(t.number)}"></div>
                <div data-transport><label class="text-xs text-gray-500 mb-1 block">距离 (km)</label><input id="teDistance" type="number" step="0.1" class="${ic}" value="${t.distance_km || ''}"></div>
                <div data-transport><label class="text-xs text-gray-500 mb-1 block">座位等级</label><input id="teSeatClass" class="${ic}" value="${trEsc(t.seat_class)}"></div>
                <div data-transport><label class="text-xs text-gray-500 mb-1 block">座位号</label><input id="teSeatNumber" class="${ic}" value="${trEsc(t.seat_number)}"></div>
                <div><label class="text-xs text-gray-500 mb-1 block">原价 (¥)</label><input id="tePrice" type="number" step="0.01" class="${ic}" value="${t.price ?? ''}"></div>
                <div><label class="text-xs text-gray-500 mb-1 block">航站楼 / 站台（可选）</label><input id="teTerminal" class="${ic}" value="${trEsc(t.terminal)}"></div>
                <div><label class="text-xs text-gray-500 mb-1 block">退票费率 %（留空表示无）</label><input id="teRefund" type="number" min="0" max="100" class="${ic}" value="${t.refund_fee_percent ?? ''}"></div>
                <div><label class="text-xs text-gray-500 mb-1 block">改签费率 %（留空表示无）</label><input id="teRebook" type="number" min="0" max="100" class="${ic}" value="${t.rebook_fee_percent ?? ''}"></div>
                <label class="flex items-center gap-2 text-sm text-gray-700 mt-5"><input id="tePoints" type="checkbox" ${t.is_points_exchange ? 'checked' : ''}> 积分兑换</label>
                <label class="flex items-center gap-2 text-sm text-gray-700 mt-5"><input id="teArchived" type="checkbox" ${t.is_archived ? 'checked' : ''}> 已归档</label>
                <div class="col-span-2">
                    <label class="text-xs text-gray-500 mb-1 block">照片</label>
                    <div id="tePhotos" class="flex flex-wrap gap-2"></div>
                    <input id="tePhotoInput" type="file" accept="image/*" multiple class="hidden" onchange="uploadTripPhotos(this)">
                    <button type="button" id="tePhotoBtn" onclick="document.getElementById('tePhotoInput').click()" class="mt-2 px-3 py-1.5 text-xs border border-dashed border-gray-300 rounded-lg text-gray-500 hover:border-blue-400 hover:text-blue-500">＋ 添加照片</button>
                </div>
                <div class="col-span-2"><label class="text-xs text-gray-500 mb-1 block">备注</label><textarea id="teNote" rows="2" class="${ic}">${trEsc(t.note)}</textarea></div>
            </div>
            <div class="px-5 py-4 border-t border-gray-100 flex justify-end gap-2">
                <button onclick="closeTripEdit()" class="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg">取消</button>
                <button onclick="saveTripEdit()" class="px-5 py-2 text-sm bg-blue-500 text-white rounded-lg hover:bg-blue-600">保存</button>
            </div>
        </div>
    </div>`;

    const teVal = eid => document.getElementById(eid).value.trim();
    window.openTripPhoto = i => {
        document.getElementById('tripPhotoImg').src = photoURL(tripPhotos[i]);
        document.getElementById('tripPhotoModal').classList.remove('hidden');
    };
    window.closeTripPhoto = () => document.getElementById('tripPhotoModal').classList.add('hidden');
    const renderEditPhotos = () => {
        document.getElementById('tePhotos').innerHTML = editPhotos.length ? editPhotos.map((p,i) => `
            <div class="relative w-20 h-20">
                <img src="${photoURL(p)}" class="w-20 h-20 object-cover rounded-lg border border-gray-200">
                <button type="button" onclick="removeTripPhoto(${i})" class="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-red-500 text-white text-xs leading-none">✕</button>
            </div>`).join('') : '<span class="text-xs text-gray-400">暂无照片</span>';
    };
    window.removeTripPhoto = i => { editPhotos.splice(i, 1); renderEditPhotos(); };
    window.uploadTripPhotos = async input => {
        if (!input.files.length) return;
        const fd = new FormData();
        [...input.files].forEach(f => fd.append('files', f));
        const btn = document.getElementById('tePhotoBtn');
        btn.textContent = '上传中…'; btn.disabled = true;
        try {
            const resp = await fetch('/api/trip/photos/upload', { method: 'POST', body: fd });
            if (!resp.ok) throw new Error(await resp.text());
            const data = await resp.json();
            editPhotos = editPhotos.concat(data.photos || []);
            renderEditPhotos();
        } catch(e) { alert('上传失败: ' + e.message); }
        finally { btn.textContent = '＋ 添加照片'; btn.disabled = false; input.value = ''; }
    };
    window.openTripEdit = () => {
        document.getElementById('teType').value = t.type;
        syncTripEditType();
        renderEditPhotos();
        document.getElementById('tripEditModal').classList.remove('hidden');
    };
    window.closeTripEdit = () => document.getElementById('tripEditModal').classList.add('hidden');
    window.syncTripEditType = () => {
        const transport = !['HOTEL','TICKET'].includes(teVal('teType'));
        $$('#tripEditModal [data-transport]').forEach(el => el.classList.toggle('hidden', !transport));
        $$('#tripEditModal [data-hotel]').forEach(el => el.classList.toggle('hidden', transport));
    };
    window.saveTripEdit = async () => {
        const body = {
            type: teVal('teType'),
            travel_date: teVal('teDate'),
            check_out_date: teVal('teCheckout') || null,
            departure_time: teVal('teDep'),
            arrival_time: teVal('teArr'),
            number: teVal('teNumber'),
            from_name: teVal('teFrom'),
            to_name: teVal('teTo'),
            seat_class: teVal('teSeatClass'),
            seat_number: teVal('teSeatNumber'),
            passenger_name: teVal('tePassenger'),
            price: parseFloat(teVal('tePrice')) || 0,
            distance_km: parseFloat(teVal('teDistance')) || 0,
            terminal: teVal('teTerminal') || null,
            note: teVal('teNote') || null,
            photos: JSON.stringify(editPhotos),
            is_archived: document.getElementById('teArchived').checked ? 1 : 0,
            refund_fee_percent: teVal('teRefund') === '' ? null : parseInt(teVal('teRefund'), 10),
            rebook_fee_percent: teVal('teRebook') === '' ? null : parseInt(teVal('teRebook'), 10),
            is_points_exchange: document.getElementById('tePoints').checked ? 1 : 0,
        };
        if (!body.travel_date) { alert('请填写出行日期'); return; }
        try {
            await api('PUT', `/api/trip/tickets/${t.id}`, body);
            closeTripEdit();
            renderTripDetail(t.id);
        } catch(e) { alert('保存失败: ' + e.message); }
    };
}

// ========== 统计首页 ==========
async function renderTripStats() {
    window.__tripFromStats = false;
    const view = $('#view');
    const tickets = await api('GET','/api/trip/tickets').catch(() => []) || [];
    const s = buildTripStats(tickets);

    if (s.totalTrips === 0 && s.byType.HOTEL.count === 0 && s.byType.TICKET.count === 0) {
        view.innerHTML = `<div class="text-center py-20 text-gray-400"><div class="text-4xl mb-3">📊</div><div>还没有行程数据</div><div class="text-xs mt-2">添加旅程并填写里程后即可统计</div></div>`;
        return;
    }

    const typeRows = ['TRAIN','PLANE','CAR','HOTEL','TICKET'].map(type => {
        const meta = tripTypeMeta(type);
        const t = s.byType[type];
        const display = type === 'HOTEL'
            ? `${s.hotelNights} 晚`
            : (type === 'TICKET' ? `${t.validCount} 张` : `${formatKm(t.km)} km · ${t.validCount} 次`);
        return `<div class="flex items-center justify-between p-4 ${meta.cardBg} rounded-xl border cursor-pointer hover:shadow-sm transition" onclick="location.hash='#/trip/type/${type}'">
            <div class="flex items-center gap-3">
                <div class="text-2xl">${meta.icon}</div>
                <div>
                    <div class="font-semibold text-gray-800">${meta.label}</div>
                    <div class="text-xs text-gray-500">¥${formatMoney(t.cost)}</div>
                </div>
            </div>
            <div class="text-sm text-gray-600">${display}</div>
            <div class="text-gray-400">›</div>
        </div>`;
    }).join('');

    view.innerHTML = `
    <div class="mb-5"><h1 class="text-2xl font-bold text-gray-800">📊 旅行统计</h1><p class="text-gray-400 text-sm mt-1">共 ${s.totalTickets} 条票务</p></div>

    <!-- 大卡：累计里程 + 历时 + 花费 -->
    <div class="bg-gradient-to-br from-[#2c3e55] via-[#344966] to-[#3f5978] text-white rounded-2xl p-6 mb-4 cursor-pointer shadow-sm hover:shadow-lg transition" onclick="window.__tripFromStats=true;location.hash='#/trip'">
        <div class="text-xs text-slate-300 font-medium">累计里程</div>
        <div class="text-4xl font-bold mt-1 text-white">${formatKm(s.totalDistanceKm)} <span class="text-lg font-normal text-slate-300">公里</span></div>
        <div class="text-sm mt-1 text-slate-200">共 ${s.totalTrips} 段旅程${s.hotelNights ? ` · ${s.hotelNights} 晚酒店` : ''}</div>
        <div class="grid grid-cols-2 gap-4 mt-4 pt-4 border-t border-white/15">
            <div><div class="text-xs text-slate-300">总历时</div><div class="text-xl font-semibold text-white">${formatDuration(s.totalDurationMin)}</div></div>
            <div><div class="text-xs text-slate-300">总花费</div><div class="text-xl font-semibold text-white">¥${formatMoney(s.totalSpending)}</div></div>
        </div>
    </div>

    <!-- 并列：退票/改签费 + 统计趋势 -->
    <div class="grid grid-cols-2 gap-3 mb-6">
        <a href="#/trip/stats/fees" class="bg-white rounded-xl border border-gray-100 p-4 block hover:shadow-md transition">
            <div class="text-xs text-gray-400">${s.feeCount > 0 ? `退票/改签费(${s.feeCount}笔)` : '退票/改签费'}</div>
            <div class="text-lg font-semibold mt-1 text-orange-600">¥${formatMoney(s.totalFee)}</div>
        </a>
        <a href="#/trip/stats/trend" class="bg-white rounded-xl border border-gray-100 p-4 block hover:shadow-md transition">
            <div class="text-xs text-gray-400">统计趋势</div>
            <div class="text-lg font-semibold mt-1 text-blue-600">📈 查看图表</div>
        </a>
    </div>

    <!-- 按交通方式 -->
    <div class="text-sm font-semibold text-gray-500 mb-2">🚀 按交通方式</div>
    <div class="space-y-2">${typeRows}</div>
    <p class="text-xs text-gray-400 mt-3">点击任意类型可查看全部${'票根'}</p>`;
}

// ========== 统计趋势（图表 + 偏好） ==========
async function renderTripStatsTrend() {
    const view = $('#view');
    const tickets = await api('GET','/api/trip/tickets').catch(() => []) || [];
    view.innerHTML = `
    <a href="#/trip/stats" class="inline-flex items-center gap-1 text-sm text-gray-400 hover:text-gray-600 mb-3">← 返回旅行统计</a>
    <div class="mb-5 flex items-center gap-3">
        <h1 class="text-2xl font-bold text-gray-800">📈 统计趋势</h1>
    </div>
    ${buildTrendHTML(tickets)}`;

    // 绑定切换事件
    $('#trendBarBtn')?.addEventListener('click', () => {
        const chartType = 'bar';
        renderChartOnly(tickets, 'month', $('#trendYear').value, chartType);
    });
    $('#trendLineBtn')?.addEventListener('click', () => {
        const chartType = 'line';
        renderChartOnly(tickets, 'month', $('#trendYear').value, chartType);
    });
    $('#prevYear')?.addEventListener('click', () => {
        const el = $('#trendYear'); const y = parseInt(el.value) - 1;
        el.value = y; $('#trendYearLabel').textContent = y + ' 年';
        renderChartOnly(tickets, 'month', y, currentChartType());
    });
    $('#nextYear')?.addEventListener('click', () => {
        const el = $('#trendYear'); const y = parseInt(el.value) + 1;
        el.value = y; $('#trendYearLabel').textContent = y + ' 年';
        renderChartOnly(tickets, 'month', y, currentChartType());
    });
}
let __currentChartType = 'bar';
function currentChartType() { return __currentChartType; }
function buildTrendHTML(tickets) {
    if (!tickets.length) return '<div class="text-center py-20 text-gray-400">暂无行程数据</div>';

    const years = [...new Set(tickets.map(t => t.travel_date?.slice(0,4)).filter(Boolean))].sort();
    const selectedYear = years[years.length-1] || new Date().getFullYear();

    // 按月
    const monthly = {};
    tickets.forEach(t => {
        if (!t.travel_date) return;
        const y = t.travel_date.slice(0,4); const m = parseInt(t.travel_date.slice(5,7));
        if (y === selectedYear) monthly[m] = (monthly[m]||0) + actualCost(t);
    });
    const entries = Array.from({length:12}, (_,i) => `${i+1}月`).map((label,i) => ({ label, value: monthly[i+1] || 0 }));

    // 偏好
    const prefs = buildPreferences(tickets);

    const yearSelector = `<div class="flex items-center justify-center gap-3">
        <button id="prevYear" class="w-8 h-8 rounded-lg border border-gray-200 hover:bg-gray-50">‹</button>
        <div id="trendYearLabel" class="text-lg font-semibold text-gray-700">${selectedYear} 年</div>
        <button id="nextYear" class="w-8 h-8 rounded-lg border border-gray-200 hover:bg-gray-50">›</button>
        <input type="hidden" id="trendYear" value="${selectedYear}">
    </div>`;

    return `
    <div class="bg-white rounded-xl border border-gray-100 p-5 mb-4">
        <div class="flex items-center justify-between mb-4">
            ${yearSelector}
            <div class="flex bg-gray-100 rounded-lg p-0.5 text-xs">
                <button id="trendBarBtn" class="px-3 py-1 rounded-md bg-white text-gray-700 shadow-sm font-medium">柱状图</button>
                <button id="trendLineBtn" class="px-3 py-1 rounded-md text-gray-500">折线图</button>
            </div>
        </div>
        <div class="text-sm text-gray-500 mb-3">${selectedYear} 年总花费  ¥${formatMoney(entries.reduce((s,e)=>s+e.value,0))}</div>
        <div id="trendChartBox">${renderBarChartSVG(entries, 'bar')}</div>
    </div>
    ${prefs.length ? `<div class="bg-white rounded-xl border border-gray-100 p-5">
        <div class="text-sm font-semibold text-gray-700 mb-3">💡 偏好统计</div>
        <div class="space-y-3">${prefs.map(([q,a]) => `<div><div class="text-xs text-gray-400">${q}</div><div class="text-sm font-medium text-gray-800">${a}</div></div>`).join('')}</div>
    </div>` : ''}`;
}
function renderChartOnly(tickets, mode, year, chartType) {
    __currentChartType = chartType;
    const box = $('#trendChartBox'); if (!box) return;
    const monthly = {};
    tickets.forEach(t => {
        if (!t.travel_date) return;
        const y = t.travel_date.slice(0,4); const m = parseInt(t.travel_date.slice(5,7));
        if (y === String(year)) monthly[m] = (monthly[m]||0) + actualCost(t);
    });
    const entries = Array.from({length:12}, (_,i) => ({ label: `${i+1}月`, value: monthly[i+1] || 0 }));
    box.innerHTML = renderBarChartSVG(entries, chartType);
    $('#trendBarBtn')?.classList.toggle('bg-white', chartType==='bar');
    $('#trendBarBtn')?.classList.toggle('shadow-sm', chartType==='bar');
    $('#trendBarBtn')?.classList.toggle('text-gray-700', chartType==='bar');
    $('#trendBarBtn')?.classList.toggle('text-gray-500', chartType!=='bar');
    $('#trendLineBtn')?.classList.toggle('bg-white', chartType==='line');
    $('#trendLineBtn')?.classList.toggle('shadow-sm', chartType==='line');
    $('#trendLineBtn')?.classList.toggle('text-gray-700', chartType==='line');
    $('#trendLineBtn')?.classList.toggle('text-gray-500', chartType!=='line');
}

// 轻量 SVG 图表（纯原生，无依赖）
function renderBarChartSVG(entries, chartType='bar') {
    const W = 720, H = 220, padT = 30, padB = 28, padL = 10, padR = 10;
    const maxV = Math.max(...entries.map(e => e.value), 100);
    const plotH = H - padT - padB;
    const plotW = W - padL - padR;
    const slotW = plotW / entries.length;
    const barW = Math.max(16, slotW * 0.55);
    const avg = entries.reduce((s,e)=>s+e.value,0) / entries.length;
    const avgY = padT + plotH - (avg / maxV) * plotH;

    const barParts = entries.map((e,i) => {
        const x = padL + i*slotW + (slotW - barW)/2;
        const h = e.value > 0 ? Math.max(8, (e.value / maxV) * plotH) : 4;
        const y = padT + plotH - h;
        if (chartType === 'bar') {
            const label = e.value >= 10000 ? (e.value/10000).toFixed(1)+'万' : Math.round(e.value);
            return `<g>
                ${e.value > 0 ? `<text x="${x+barW/2}" y="${y-4}" text-anchor="middle" font-size="10" fill="#059669" font-weight="600">${label}</text>` : ''}
                <rect x="${x}" y="${y}" width="${barW}" height="${h}" rx="3" fill="#10b981"/>
            </g>`;
        } else {
            // 折线：只画占位
            const cx = padL + i*slotW + slotW/2;
            const cy = padT + plotH - (e.value/maxV)*plotH;
            return `<circle cx="${cx}" cy="${cy}" r="0" fill="#10b981"/>`;
        }
    }).join('');

    let linePath = '';
    let lineCircles = '';
    if (chartType === 'line') {
        entries.forEach((e,i) => {
            const cx = padL + i*slotW + slotW/2;
            const cy = padT + plotH - (e.value/maxV)*plotH;
            if (i === 0) linePath += `M ${cx} ${cy}`;
            else linePath += ` L ${cx} ${cy}`;
            lineCircles += `<circle cx="${cx}" cy="${cy}" r="3.5" fill="#10b981" stroke="white" stroke-width="2"/>`;
        });
    }

    const labels = entries.map((e,i) => {
        const cx = padL + i*slotW + slotW/2;
        return `<text x="${cx}" y="${H-8}" text-anchor="middle" font-size="11" fill="#9CA3AF">${e.label}</text>`;
    }).join('');

    const avgLine = avg > 0 ? `<line x1="${padL}" y1="${avgY}" x2="${W-padR}" y2="${avgY}" stroke="#E5E7EB" stroke-width="1" stroke-dasharray="6,4"/>
        <text x="${W-padR}" y="${avgY-4}" text-anchor="end" font-size="10" fill="#9CA3AF">均值 ${Math.round(avg)}</text>` : '';

    return `<div class="overflow-x-auto"><svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" class="w-full" style="max-width:${W}px">
        ${avgLine}
        ${barParts}
        ${chartType === 'line' ? `<path d="${linePath}" fill="none" stroke="#10b981" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>${lineCircles}` : ''}
        ${labels}
    </svg></div>`;
}

// 偏好统计（和手机端逻辑一致）
function buildPreferences(tickets) {
    const valid = tickets.filter(t => !isRefundedOrRebooked(t));
    if (!valid.length) return [];
    const out = [];

    // 座位等级
    const seatTop = Array.prototype.groupBy.call(valid.filter(t => t.seat_class), t => t.seat_class)
        .sort((a,b) => b.length - a.length)[0];
    if (seatTop && seatTop.length >= 2) out.push(['你更喜欢哪种座位等级？', `${seatTop[0].seat_class}（${seatTop.length} 次）`]);

    // 出发时段
    const dayPart = t => {
        const h = parseInt(t.departure_time?.split(':')[0] || '');
        if (isNaN(h)) return null;
        if (h < 5) return '凌晨'; if (h < 12) return '早上';
        if (h < 18) return '下午'; return '晚上';
    };
    const partTop = Array.prototype.groupBy.call(valid.map(dayPart).filter(Boolean), x => x)
        .sort((a,b) => b.length - a.length)[0];
    if (partTop && partTop.length >= 2) out.push(['你习惯什么时候出发？', `${partTop[0]}出发（${partTop.length} 次）`]);

    // 最常目的地
    const destTop = Array.prototype.groupBy.call(valid.map(t => (t.type === 'HOTEL' || t.type === 'TICKET') ? t.from_name : t.to_name).filter(Boolean), x => x)
        .sort((a,b) => b.length - a.length)[0];
    if (destTop && destTop.length >= 2) out.push(['你去过最多的目的地是？', `${destTop[0]}（${destTop.length} 次）`]);

    // 最远旅程
    const farthest = valid.filter(t => t.distance_km > 0).sort((a,b) => b.distance_km - a.distance_km)[0];
    if (farthest) out.push(['你出过最远的旅程是？', `${farthest.to_name}（${formatKm(farthest.distance_km)} 公里）`]);

    // 最常车次/航班
    const numberTop = Array.prototype.groupBy.call(valid.filter(t => (t.type === 'TRAIN' || t.type === 'PLANE') && t.number && /\d/.test(t.number)), t => t.number)
        .sort((a,b) => b.length - a.length)[0];
    if (numberTop && numberTop.length >= 2) {
        const label = numberTop[0].type === 'PLANE' ? '航班' : '车次';
        out.push([`你最常乘坐的${label}是？`, `${numberTop[0].number}（${numberTop.length} 次）`]);
    }

    // 出行月份
    const monthGroups = Array.prototype.groupBy.call(valid, t => t.travel_date?.slice(5,7) || '');
    const monthTop = monthGroups.sort((a,b) => b.length - a.length)[0];
    if (monthTop && monthTop.length >= 2) {
        const monthNum = parseInt(monthTop[0].travel_date.slice(5,7));
        const cnMonths = ['一','二','三','四','五','六','七','八','九','十','十一','十二'];
        out.push(['你最喜欢哪个月出行？', `${cnMonths[monthNum-1]}月（${monthTop.length} 次）`]);
    }

    // 平均花费
    out.push(['平均每段旅程花费', `¥${formatMoney(valid.reduce((s,t)=>s+actualCost(t),0)/valid.length)}`]);

    // 积分兑换
    const points = valid.filter(t => t.is_points_exchange).length;
    if (points > 0) out.push(['你用过积分兑换吗？', `用过 ${points} 次`]);

    return out;
}
// 简洁 groupBy 辅助
Array.prototype.groupBy = function(keyFn) {
    return Object.values(this.reduce((acc, item) => {
        const k = keyFn(item); (acc[k] = acc[k] || []).push(item); return acc;
    }, {}));
};

// ========== 退票/改签列表 ==========
async function renderTripStatsFees() {
    const view = $('#view');
    const tickets = await api('GET','/api/trip/tickets').catch(() => []) || [];
    const fees = tickets.filter(isRefundedOrRebooked);

    if (!fees.length) {
        view.innerHTML = `
        <a href="#/trip/stats" class="inline-flex items-center gap-1 text-sm text-gray-400 hover:text-gray-600 mb-3">← 返回旅行统计</a>
        <div class="mb-5 flex items-center gap-3">
            <h1 class="text-2xl font-bold text-gray-800">💸 退票/改签</h1>
        </div>
        <div class="text-center py-20 text-gray-400"><div class="text-4xl mb-3">📭</div><div>暂无退票/改签记录</div></div>`;
        return;
    }

    const totalFee = fees.reduce((s,t) => s + actualCost(t), 0);
    const byYear = {};
    fees.forEach(t => {
        const y = (t.travel_date || '').slice(0,4) || '未知';
        (byYear[y] = byYear[y] || []).push(t);
    });
    const yearKeys = Object.keys(byYear).sort().reverse();

    const breakdown = fees.reduce((acc, t) => {
        const label = t.refund_fee_percent != null ? `退票 ${t.refund_fee_percent}%` : `改签 ${t.rebook_fee_percent}%`;
        acc[label] = (acc[label] || 0) + 1; return acc;
    }, {});

    view.innerHTML = `
    <a href="#/trip/stats" class="inline-flex items-center gap-1 text-sm text-gray-400 hover:text-gray-600 mb-3">← 返回旅行统计</a>
    <div class="mb-5 flex items-center gap-3">
        <h1 class="text-2xl font-bold text-gray-800">💸 退票/改签</h1>
    </div>

    <!-- 汇总卡 -->
    <div class="bg-white rounded-xl border border-gray-100 p-5 mb-4">
        <div class="flex items-end justify-between mb-3">
            <div>
                <div class="text-xs text-gray-400">合计手续费</div>
                <div class="text-2xl font-bold text-orange-600 mt-1">¥${formatMoney(totalFee)}</div>
            </div>
            <div class="text-right">
                <div class="text-xs text-gray-400">共 ${fees.length} 笔</div>
            </div>
        </div>
        <div class="flex flex-wrap gap-2">
            ${Object.entries(breakdown).map(([label, count]) => `<span class="text-xs bg-orange-50 text-orange-600 px-2 py-1 rounded-full">${label}: ${count} 笔</span>`).join('')}
        </div>
    </div>

    <!-- 列表 -->
    ${yearKeys.map(y => {
        const items = byYear[y];
        return `<div class="mb-6">
            <div class="text-xs font-semibold text-gray-400 uppercase mb-2 px-1">${y} 年</div>
            <div class="space-y-2">
                ${items.map(t => {
                    const meta = tripTypeMeta(t.type);
                    const isRefund = t.refund_fee_percent != null;
                    const pct = t.refund_fee_percent ?? t.rebook_fee_percent;
                    const feeColor = isRefund ? 'text-red-500' : 'text-orange-500';
                    return `<div class="bg-white rounded-xl border border-gray-100 p-4 cursor-pointer hover:shadow-md transition" onclick="location.hash='#/trip/detail/${t.id}'">
                        <div class="flex items-center gap-3">
                            <div class="text-lg">${meta.icon}</div>
                            <div class="flex-1 min-w-0">
                                <div class="text-sm font-medium text-gray-800 truncate">${t.from_name || '—'}${t.type !== 'HOTEL' && t.type !== 'TICKET' ? ` → ${t.to_name || '—'}` : ''}</div>
                                <div class="text-xs text-gray-400 mt-0.5">${t.travel_date}${isRefund ? ' 💸 退票' : ' 🔄 改签'} ${pct}%</div>
                            </div>
                            <div class="text-right">
                                <div class="font-semibold ${feeColor}">¥${formatMoney(actualCost(t))}</div>
                                <div class="text-[10px] text-gray-400">原价 ¥${formatMoney(t.price)}</div>
                            </div>
                        </div>
                    </div>`;
                }).join('')}
            </div>
        </div>`;
    }).join('')}`;
}

// ========== 日历 ==========
let _tripCalYear = 0;       // 当前显示年份，0 = 未初始化（取今年）
let _tripCalTickets = null; // 切换年份时复用，不重复拉取

async function renderTripCalendar() {
    // 只显示有效行程：已退票（refund_fee_percent 非空）的排除
    _tripCalTickets = (await api('GET','/api/trip/tickets').catch(() => []) || []).filter(t => t.refund_fee_percent == null);
    if (!_tripCalYear) _tripCalYear = new Date().getFullYear();
    drawTripCalendar();
}

function drawTripCalendar() {
    const view = $('#view');
    const tickets = _tripCalTickets || [];
    const year = _tripCalYear;
    // 按日聚合各类型数量：{ 'YYYY-MM-DD': { TRAIN: 1, TICKET: 2 } }
    const byDay = {};
    tickets.forEach(t => {
        if (!t.travel_date) return;
        const d = byDay[t.travel_date] = byDay[t.travel_date] || {};
        d[t.type] = (d[t.type] || 0) + 1;
    });
    const yearCount = tickets.filter(t => (t.travel_date || '').startsWith(String(year))).length;
    view.innerHTML = `
    <div class="mb-5 flex items-start justify-between gap-4">
        <div><h1 class="text-2xl font-bold text-gray-800">📅 行程日历</h1><p class="text-gray-400 text-sm mt-1">共 ${tickets.length} 条行程 · ${year} 年 ${yearCount} 条</p></div>
        <div class="flex items-center gap-2 shrink-0">
            <button id="_tc_prev" class="w-9 h-9 rounded-lg border border-gray-200 hover:bg-gray-50 text-gray-600" title="上一年">‹</button>
            <div class="text-lg font-semibold text-gray-800 w-24 text-center">${year} 年</div>
            <button id="_tc_next" class="w-9 h-9 rounded-lg border border-gray-200 hover:bg-gray-50 text-gray-600" title="下一年">›</button>
        </div>
    </div>
    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-4">
        ${Array.from({ length: 12 }, (_, m) => tripYearMonthCell(year, m, byDay)).join('')}
    </div>`;
    $('#_tc_prev').onclick = () => { _tripCalYear--; drawTripCalendar(); };
    $('#_tc_next').onclick = () => { _tripCalYear++; drawTripCalendar(); };
    $$('[data-day]').forEach(el => { el.onclick = () => openTripDay(el.dataset.day); });
}

// 点击有记录的日期：单条直接进详情，多条弹出当天记录列表
function openTripDay(dateKey) {
    const dayTickets = (_tripCalTickets || []).filter(t => t.travel_date === dateKey);
    if (!dayTickets.length) return;
    if (dayTickets.length === 1) { location.hash = `#/trip/detail/${dayTickets[0].id}`; return; }
    const root = $('#modalRoot');
    root.innerHTML = `
    <div id="_td_backdrop" class="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
        <div class="bg-white rounded-2xl shadow-2xl w-[560px] max-w-[94vw] max-h-[85vh] flex flex-col" onclick="event.stopPropagation()">
            <div class="px-5 py-4 border-b border-gray-100 flex items-center justify-between shrink-0">
                <h3 class="font-semibold text-gray-800">📅 ${dateKey} · ${dayTickets.length} 条记录</h3>
                <button id="_td_close" class="w-8 h-8 rounded-full hover:bg-gray-100 text-gray-500">✕</button>
            </div>
            <div class="p-4 overflow-y-auto space-y-3">${dayTickets.map(tripCard).join('')}</div>
        </div>
    </div>`;
    const close = () => { root.innerHTML = ''; };
    $('#_td_backdrop').onclick = (e) => { if (e.target.id === '_td_backdrop') close(); };
    $('#_td_close').onclick = close;
    root.querySelectorAll('.trip-card').forEach(el => {
        el.onclick = () => { close(); location.hash = `#/trip/detail/${el.dataset.tid}`; };
    });
}

// 年历中的单月卡片：有出行/门票记录的日期高亮并显示类型图标（同类型只显示一个）
function tripYearMonthCell(year, month, byDay) {
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const startDow = new Date(year, month, 1).getDay();
    const wk = ['日','一','二','三','四','五','六'];
    const typeOrder = ['TRAIN','PLANE','CAR','HOTEL','TICKET'];
    let h = `<div class="bg-white rounded-xl border border-gray-100 p-3">
        <div class="text-sm font-semibold text-gray-700 mb-1.5 text-center">${month + 1} 月</div>
        <div class="grid grid-cols-7 text-center text-[10px] text-gray-400 mb-1">${wk.map(x => `<div>${x}</div>`).join('')}</div>
        <div class="grid grid-cols-7 gap-0.5">`;
    for (let i = 0; i < startDow; i++) h += '<div></div>';
    for (let d = 1; d <= daysInMonth; d++) {
        const key = `${year}-${String(month + 1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
        const rec = byDay[key];
        let icons = '', tip = '';
        if (rec) {
            const types = Object.keys(rec).sort((a, b) => {
                const ia = typeOrder.indexOf(a), ib = typeOrder.indexOf(b);
                return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
            });
            icons = types.map(tp => tripTypeMeta(tp).icon).join('');
            tip = types.map(tp => `${tripTypeMeta(tp).label}×${rec[tp]}`).join(' ');
        }
        h += `<div class="aspect-square flex flex-col items-center justify-center rounded ${rec ? 'bg-blue-50 text-blue-700 cursor-pointer hover:bg-blue-100 transition' : 'text-gray-400'}"${tip ? ` title="${tip}"` : ''}${rec ? ` data-day="${key}"` : ''}>
            <div class="text-[11px] leading-none ${rec ? 'font-semibold' : ''}">${d}</div>
            ${rec ? `<div class="text-[9px] leading-none mt-0.5 pointer-events-none">${icons}</div>` : ''}
        </div>`;
    }
    h += '</div></div>';
    return h;
}

// ========== 快照管理 ==========
async function renderTripSnapshots() {
    const view = $('#view');
    const latest = await api('GET','/api/trip/snapshot/latest').catch(() => ({}));
    const l = latest?.latest;
    view.innerHTML = `
    <div class="mb-5"><h1 class="text-2xl font-bold text-gray-800">💾 快照管理</h1></div>
    <div class="bg-white rounded-xl border border-gray-100 p-6">
        <div class="text-sm text-gray-500 mb-4">当前服务器最新快照：</div>
        ${l ? `<div class="p-4 bg-gray-50 rounded-lg"><div class="text-sm font-medium">${l.file_name}</div><div class="text-xs text-gray-400 mt-1">${new Date(l.created_at).toLocaleString()} · ${l.ticket_count} 条票务</div></div>` : '<div class="text-gray-400 text-sm">暂无快照，请在手机端 myTrip 设置 → 服务器同步上传</div>'}
        <div class="mt-4 text-xs text-gray-400">从手机端 myTrip 上传的快照会自动导入到服务器数据库，网页端即可浏览完整票根记录。</div>
    </div>`;
}

// ========== 仪表盘首页 ==========
// 前端缓存：切页面秒开 + 后台静默刷新
window.__dashboardCache = window.__dashboardCache || { data: null, at: 0 };

async function renderDashboard() {
    const view = $('#view');
    const cache = window.__dashboardCache;

    // 有缓存 → 先秒渲染，再后台刷新
    if (cache.data && Date.now() - cache.at < 60000) {
        renderDashboardInner(cache.data);
        // 后台刷新（数据变了才 re-render）
        refreshDashboardInBg().then(newData => {
            if (!newData) return;
            // 浅比较 weather count / tennis count / diet count
            const oldD = cache.data;
            if ((newData.weather?.current?.temperature_2m ?? 0) !== (oldD.weather?.current?.temperature_2m ?? 0) ||
                (newData.tennis?.length ?? 0) !== (oldD.tennis?.length ?? 0) ||
                (newData.diet?.length ?? 0) !== (oldD.diet?.length ?? 0) ||
                (newData.diary?.length ?? 0) !== (oldD.diary?.length ?? 0) ||
                (newData.todoData?.tasks?.length ?? 0) !== (oldD.todoData?.tasks?.length ?? 0) ||
                JSON.stringify(newData.partners || []) !== JSON.stringify(oldD.partners || [])) {
                cache.data = newData; cache.at = Date.now();
                renderDashboardInner(newData);
            }
        });
        return;
    }

    view.innerHTML = '<div class="text-gray-400 py-20 text-center">加载中...</div>';
    const data = await refreshDashboardInBg();
    if (data) {
        cache.data = data; cache.at = Date.now();
        renderDashboardInner(data);
    }
}

async function refreshDashboardInBg() {
    const hideTennis = isModuleGroupHidden('tennis');
    const hideDiet = isModuleGroupHidden('diet');
    const hideTrip = isModuleGroupHidden('trip');
    const hideDiary = isModuleGroupHidden('diary');
    const hideTodo = isModuleGroupHidden('todo');
    const hideWechat = isRouteHidden('wechat', '');
    const hideAC = isRouteHidden('ac', '');
    const [health, weather, tennisAll, dietAll, courts, partners, tripAll, diaryAll, ingredientsAll, wechatSummary, busStatus, todoData, acStatus] = await Promise.all([
        api('GET','/api/health').catch(() => null),
        api('GET','/api/weather').catch(() => null),
        hideTennis ? Promise.resolve([]) : api('GET','/api/tennis/records').catch(() => []),
        hideDiet ? Promise.resolve([]) : api('GET','/api/diet/records').catch(() => []),
        hideTennis ? Promise.resolve([]) : api('GET','/api/tennis/courts').catch(() => []),
        hideTennis ? Promise.resolve([]) : api('GET','/api/tennis/partners').catch(() => []),
        hideTrip ? Promise.resolve([]) : api('GET','/api/trip/tickets').catch(() => []),
        hideDiary ? Promise.resolve([]) : api('GET','/api/diary/entries').catch(() => []),
        hideDiet ? Promise.resolve([]) : api('GET','/api/diet/ingredients').catch(() => []),
        hideWechat ? Promise.resolve(null) : api('GET','/api/wechat/summary').catch(() => null),
        api('GET','/api/bus/status').catch(() => null),
        hideTodo ? Promise.resolve(null) : api('GET','/api/todo/tasks?status=open').catch(() => null),
        hideAC ? Promise.resolve(null) : api('GET','/api/ac/status').catch(() => null),
    ]);
    return { health, weather, tennis: tennisAll, diet: dietAll, courts, partners, trip: tripAll, diary: diaryAll, ingredients: ingredientsAll, wechatSummary, busStatus, todoData, acStatus };
}

function renderDashboardInner({ health, weather, tennis: tennisAll, diet: dietAll, courts, partners, trip: tripAll, diary: diaryAll, ingredients: ingredientsAll, wechatSummary, busStatus, todoData, acStatus }) {
    const hideTennis = isModuleGroupHidden('tennis');
    const hideDiet = isModuleGroupHidden('diet');
    const hideTrip = isModuleGroupHidden('trip');
    const hideDiary = isModuleGroupHidden('diary');
    const hideTodo = isModuleGroupHidden('todo');
    const hideWechat = isRouteHidden('wechat', '');
    const hideAC = isRouteHidden('ac', '');
    if (hideTennis) { tennisAll = []; courts = []; partners = []; }
    if (hideDiet) { dietAll = []; ingredientsAll = []; }
    if (hideTrip) tripAll = [];
    if (hideDiary) diaryAll = [];

    const partnerGender = Object.fromEntries((partners || []).map(p => [p.name, p.gender]));
    const today = new Date();
    // 根据 offset 计算实际渲染的年月（允许翻到过去 24 个月 / 未来 24 个月）
    const todayMonth = today.getFullYear() * 12 + today.getMonth();
    const offsetMonth = Math.max(-24, Math.min(24, _tennisMonthOffset));
    const targetMonth = todayMonth + offsetMonth;
    const y = Math.floor(targetMonth / 12);
    const m = targetMonth % 12;
    const showingCurrentMonth = offsetMonth === 0;

    const acHtml = (!hideAC && typeof window.renderACDashboardCard === 'function')
        ? `<div id="dashboard-ac-slot" class="h-full">${window.renderACDashboardCard(acStatus)}</div>`
        : '';

    // === 卡片 1: 天气 ===
    // 有空调伴侣时与空调并排在左列顶部（等高填充）；隐藏空调时（如公司）归入右列 1/3 窄列，保持自然高度
    const weatherHtml = renderWeatherCard(weather, !!acHtml);

    // === 卡片 2: 网球月历 + 贴合在下方的往年今日 ===
    const memoriesHtml = renderOnThisDayCard(tennisAll, dietAll, tripAll, courts, partnerGender, diaryAll);
    const tennisCards = hideTennis ? '' : renderTennisMonthCard(tennisAll, y, m, courts, !!memoriesHtml, partnerGender);

    // === 卡片 3: 最近饮食 ===
    const dietHtml = hideDiet ? '' : renderRecentDietCard(dietAll);

    // === 卡片 3.5: 库存消耗提醒 ===
    const ingReminderHtml = hideDiet ? '' : renderIngredientReminderCard(ingredientsAll || []);

    // === 卡片 4: 服务器状态 ===
    const statusHtml = renderServerStatusCard(health, tennisAll, dietAll, diaryAll);

    // === 卡片 5: 旅行出行 ===
    const tripHtml = hideTrip ? '' : renderTripCard(tripAll);

    // === 卡片 6: 微信消息中心入口 ===
    const wechatHtml = (!hideWechat && typeof window.renderWeChatDashboardCard === 'function')
        ? `<div id="dashboard-wechat-slot">${window.renderWeChatDashboardCard(wechatSummary)}</div>`
        : '';

    const busHtml = (typeof window.renderBusDashboardCard === 'function')
        ? `<div id="dashboard-bus-slot">${window.renderBusDashboardCard(busStatus)}</div>`
        : '';

    const batteryHtml = (!hideWechat && typeof window.renderBatteryDashboardCard === 'function')
        ? `<div id="dashboard-battery-slot">${window.renderBatteryDashboardCard(wechatSummary?.battery)}</div>`
        : '';

    const todoHtml = (!hideTodo && typeof window.renderTodoDashboardCard === 'function')
        ? `<div id="dashboard-todo-slot">${window.renderTodoDashboardCard(todoData)}</div>`
        : '';

    const envRowHtml = acHtml
        ? `<div class="dash-env-wrap"><div class="dash-env-grid">${weatherHtml}${acHtml}</div></div>`
        : '';
    const rightWeatherHtml = acHtml ? '' : weatherHtml;

    view.innerHTML = `
    <!-- 顶部欢迎 -->
    <div class="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
            <h1 class="text-2xl font-bold text-gray-800">🏠 仪表盘</h1>
            <p class="text-gray-400 text-sm mt-1">${new Date().toLocaleDateString('zh-CN', {weekday:'long', year:'numeric', month:'long', day:'numeric'})}</p>
        </div>
        <button type="button" id="dashboardGlobalSearchBtn" class="inline-flex items-center justify-between gap-3 px-4 py-2.5 rounded-2xl bg-white hover:bg-gray-50 border border-gray-200 hover:border-emerald-300 shadow-sm text-sm text-gray-500 hover:text-gray-800 transition cursor-pointer min-w-[240px] sm:min-w-[290px]">
            <span class="inline-flex items-center gap-2"><span>🔍</span><span>搜索子菜单或任意内容...</span></span>
            <kbd class="hidden sm:inline-block px-1.5 py-0.5 text-[11px] font-mono bg-gray-100 text-gray-400 rounded-md border border-gray-200">Ctrl K</kbd>
        </button>
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <!-- 左列主内容区（2/3） -->
        <div class="space-y-5 lg:col-span-2">
            ${batteryHtml}
            ${busHtml}
            ${envRowHtml}
            ${todoHtml}
            <div>${tennisCards}${memoriesHtml}</div>
        </div>
        <!-- 右列侧边栏（1/3） -->
        <div class="space-y-5">
            ${wechatHtml}
            ${rightWeatherHtml}
            ${ingReminderHtml}
            ${tripHtml}
            ${dietHtml}
            ${statusHtml}
        </div>
    </div>`;

    const dashSearchBtn = document.getElementById('dashboardGlobalSearchBtn');
    if (dashSearchBtn && typeof window.openGlobalSearch === 'function') {
        dashSearchBtn.onclick = () => window.openGlobalSearch();
    }

    const wxDashSlot = document.getElementById('dashboard-wechat-slot');
    if (wxDashSlot && typeof window.bindDashboardWeChatEvents === 'function') {
        window.bindDashboardWeChatEvents(wxDashSlot);
    }
    const busDashSlot = document.getElementById('dashboard-bus-slot');
    if (busDashSlot && typeof window.bindDashboardBusEvents === 'function') {
        window.bindDashboardBusEvents(busDashSlot);
    }
    const batDashSlot = document.getElementById('dashboard-battery-slot');
    if (batDashSlot && typeof window.bindDashboardBatteryEvents === 'function') {
        window.bindDashboardBatteryEvents(batDashSlot);
    }
    const todoDashSlot = document.getElementById('dashboard-todo-slot');
    if (todoDashSlot && typeof window.bindDashboardTodoEvents === 'function') {
        window.bindDashboardTodoEvents(todoDashSlot);
    }
    const acDashSlot = document.getElementById('dashboard-ac-slot');
    if (acDashSlot && typeof window.bindDashboardACEvents === 'function') {
        window.bindDashboardACEvents(acDashSlot);
    }

    // 仪表盘库存提醒快捷按钮（-1 / 更新日期）
    $$('[data-dash-ing-update]').forEach(btn => {
        btn.onclick = async e => {
            e.preventDefault();
            e.stopPropagation();
            const id = Number(btn.dataset.dashIngUpdate);
            const delta = btn.dataset.dashIngDelta != null ? Number(btn.dataset.dashIngDelta) : null;
            btn.disabled = true;
            try {
                await api('POST', `/api/diet/ingredients/${id}/update`, delta != null ? { delta } : {});
                if (window.__dashCache) window.__dashCache.at = 0;
                renderDashboard();
            } catch (err) {
                alert('更新失败：' + (err.message || err));
                btn.disabled = false;
            }
        };
    });

    // 记录从仪表盘进入的模块，用于在目标页显示“返回仪表盘”
    $$('[data-from-dashboard]').forEach(a => {
        a.onclick = () => { window.__dashboardFrom = a.dataset.fromDashboard; };
    });

    // 月历点击 → 直接更新右侧约球记录（不跳转）
    $$('[data-day]').forEach(el => {
        el.onclick = () => {
            const d = el.dataset.day;
            if (!d) return;
            const dateStr = `${y}-${String(m+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
            const todayStart = new Date();
            todayStart.setHours(0, 0, 0, 0);
            const isHistoryDate = new Date(y, m, parseInt(d)) < todayStart;
            // 高亮选中日期，清除其他高亮
            $$('[data-day]').forEach(e => { e.classList.remove('ring-2','ring-blue-400','bg-blue-50'); });
            el.classList.add('ring-2','ring-blue-400','bg-blue-50');

            // 过滤该天记录
            const dayRecords = (tennisAll || []).filter(r => {
                if (r.is_cancelled !== 0 || !r.timestamp) return false;
                const rd = new Date(r.timestamp);
                return rd.getFullYear() === y && rd.getMonth() === m && rd.getDate() === parseInt(d);
            }).sort((a,b) => a.timestamp - b.timestamp);

            const container = $('#tennis-schedule-list');
            if (!container) return;

            if (dayRecords.length === 0) {
                container.innerHTML = `
                    <div class="flex items-center justify-between py-1 mb-1">
                        <div class="text-xs text-gray-400">📅 ${dateStr}</div>
                        ${isHistoryDate ? '' : `<button id="back-to-upcoming" class="text-[11px] text-blue-500 hover:underline">← 即将开始</button>`}
                    </div>
                    <div class="text-xs text-gray-400 py-2 text-center">该日期无约球记录</div>`;
            } else {
                const now = new Date();
                const courtById = Object.fromEntries((courts||[]).map(c => [c.id, {name: c.name, location: c.location || ''}]));
                const rows = dayRecords.map(r => {
                    const rd = new Date(r.timestamp);
                    const rhhmm = `${String(rd.getHours()).padStart(2,'0')}:${String(rd.getMinutes()).padStart(2,'0')}`;
                    const court = courtById[r.court_id] || {};
                    const venue = [r.court_name_custom || court.name, court.location].filter(Boolean).join(' · ') || '未知地点';
                    const atCls = r.appoint_type === '陪练' ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700';
                    const isPast = rd < now;
                    // 历史日期不再逐条标记；当天多条约球时，已结束的仍显示“已完成”
                    const statusTag = isHistoryDate
                        ? ''
                        : (isPast
                            ? '<span class="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-400 shrink-0">已完成</span>'
                            : '<span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-600 shrink-0">即将开始</span>');
                    const rowCls = isPast ? 'opacity-50' : '';
                    return `<div class="flex items-center gap-2 text-sm py-1 ${rowCls}">
                        <span class="text-base font-bold text-gray-800 w-14 shrink-0 tabular-nums">${rhhmm}</span>
                        <span class="${atCls} text-[10px] px-1.5 py-0.5 rounded shrink-0">${r.appoint_type}</span>
                        <span class="flex items-center gap-1 flex-1 min-w-0"><span class="truncate text-gray-700">${r.partner || '自由活动'}</span>${tennisGenderIcon(r.partner, partnerGender)}</span>
                        ${statusTag}
                        <span class="truncate text-xs text-gray-400 shrink-0 max-w-[120px]">📍 ${venue.split(' · ')[0]}</span>
                    </div>`;
                }).join('');
                container.innerHTML = `
                    <div class="flex items-center justify-between py-1 mb-1">
                        <div class="text-xs text-gray-400">📅 ${dateStr} · ${dayRecords.length} 场</div>
                        ${isHistoryDate ? '' : `<button id="back-to-upcoming" class="text-[11px] text-blue-500 hover:underline">← 即将开始</button>`}
                    </div>
                    ${rows}`;
            }
            // 绑定"返回即将开始"按钮
            const backBtn = $('#back-to-upcoming');
            if (backBtn) backBtn.onclick = () => renderDashboard();
        };
    });

    // 日历翻月 ← → 回到今天
    const prevBtn = $('[data-cal-prev]');
    const nextBtn = $('[data-cal-next]');
    const todayBtn = $('[data-cal-today]');
    if (prevBtn) prevBtn.onclick = () => { _tennisMonthOffset = Math.max(-24, _tennisMonthOffset - 1); renderDashboard(); };
    if (nextBtn) nextBtn.onclick = () => { _tennisMonthOffset = Math.min(24, _tennisMonthOffset + 1); renderDashboard(); };
    if (todayBtn) todayBtn.onclick = () => { _tennisMonthOffset = 0; renderDashboard(); };
}

// 往年今日：汇总历年同月同日的饮食、约球与旅行回忆
function renderOnThisDayCard(tennis, diet, tickets, courts, partnerGender, diaries) {
    const now = new Date();
    const events = [];
    const courtMap = Object.fromEntries((courts || []).map(c => [c.id, c.name]));
    const isSameDay = d => d instanceof Date && !isNaN(d.getTime()) &&
        d.getMonth() === now.getMonth() && d.getDate() === now.getDate() && d.getFullYear() < now.getFullYear();

    (diet || []).forEach(r => {
        const d = new Date(r.timestamp);
        if (!isSameDay(d)) return;
        const shop = r.shopName || r.shop_name || '';
        const title = r.title || shop || '饮食记录';
        const meal = r.mealType || r.meal_type || '';
        events.push({
            year: d.getFullYear(), time: d.getTime(), icon: '🥗', kind: '饮食', title,
            detail: [meal, shop && shop !== title ? shop : ''].filter(Boolean).join(' · '),
            href: `#/diet/detail/${r.id}`,
            images: parseMediaList(r.imageUris || r.image_uris)
        });
    });

    (tennis || []).forEach(r => {
        const d = new Date(r.timestamp);
        if (!isSameDay(d) || r.is_cancelled) return;
        const court = r.court_name_custom || courtMap[r.court_id] || '';
        const title = r.partner || court || '约球记录';
        events.push({
            year: d.getFullYear(), time: d.getTime(), icon: '🎾', kind: '约球', title,
            detail: [r.partner && court ? court : '', r.appoint_type || r.type || '',
                r.duration_minutes ? `${r.duration_minutes} 分钟` : ''].filter(Boolean).join(' · '),
            href: `#/tennis/detail/${r.id}`,
            images: parseMediaList(r.image_paths).filter(u => !/\.(mp4|mov|mkv|webm|3gp|m4v|avi)$/i.test(u)),
            genderIcon: tennisGenderIcon(r.partner, partnerGender)
        });
    });

    (tickets || []).forEach(t => {
        const d = new Date(String(t.travel_date || '').slice(0, 10) + 'T12:00:00');
        if (!isSameDay(d)) return;
        const meta = tripTypeMeta(t.type);
        const title = (t.type === 'HOTEL' || t.type === 'TICKET')
            ? (t.from_name || meta.label)
            : ([t.from_name, t.to_name].filter(Boolean).join(' → ') || meta.label);
        let photos = [];
        try {
            const parsed = JSON.parse(t.photos || '[]');
            photos = Array.isArray(parsed) ? parsed : [];
        } catch (_) {
            photos = String(t.photos || '').split('\n').map(s => s.trim()).filter(Boolean);
        }
        const tripPhotoUrl = p => {
            const s = String(p || '').trim();
            if (!s) return '';
            if (/^https?:\/\//i.test(s) || s.startsWith('/api/')) return s;
            if (s.startsWith('mytrip/')) return mediaUrl(s);
            return '/api/media/stored/mytrip/trip/photos/' + encodeURIComponent(s.split(/[\\/]/).pop());
        };
        events.push({
            year: d.getFullYear(), time: d.getTime(), icon: meta.icon, kind: meta.label, title,
            detail: t.type === 'HOTEL' && t.check_out_date ? `入住至 ${t.check_out_date}` : '',
            href: `#/trip/detail/${t.id}`,
            images: photos.map(tripPhotoUrl).filter(Boolean)
        });
    });

    (diaries || []).forEach(entry => {
        const d = new Date(String(entry.diary_date || '').slice(0, 10) + 'T12:00:00');
        if (!isSameDay(d)) return;
        const snippet = String(entry.content || '').replace(/\s+/g, ' ').trim().slice(0, 48);
        events.push({
            year: d.getFullYear(), time: d.getTime(), icon: '📔', kind: '日记',
            title: entry.title || snippet || '无题日记',
            detail: [entry.mood && typeof diaryMoodLabel === 'function' ? diaryMoodLabel(entry.mood) : '', entry.weather || '', entry.word_count ? `${entry.word_count} 字` : ''].filter(Boolean).join(' · '),
            href: `#/diary/detail/${entry.id}`,
            images: (entry.images || []).map(mediaUrl).filter(Boolean)
        });
    });

    if (!events.length) return '';
    events.sort((a, b) => b.year - a.year || a.time - b.time);
    const years = [...new Set(events.map(e => e.year))].sort((a, b) => b - a);
    const allPhotos = events.flatMap(e => e.images.map(src => ({ src, href: e.href, title: e.title, year: e.year })));
    const photos = allPhotos.slice(0, 6);

    return `
    <section class="bg-gradient-to-br from-amber-100 via-orange-50 to-indigo-100 rounded-b-2xl border border-amber-200/60 border-t-0 p-5">
        <div class="flex items-center justify-between mb-4">
            <div class="flex items-center gap-2.5">
                <div class="w-9 h-9 rounded-xl bg-amber-100 flex items-center justify-center text-lg">🕰️</div>
                <div>
                    <h2 class="font-bold text-gray-800">往年今日</h2>
                    <div class="text-xs text-gray-400">${now.getMonth() + 1}月${now.getDate()}日 · 找回以前的今天</div>
                </div>
            </div>
            <span class="text-xs text-amber-600 bg-amber-50 border border-amber-100 rounded-full px-2.5 py-1">${events.length} 条回忆</span>
        </div>
        ${photos.length ? `
        <div class="grid grid-cols-3 sm:grid-cols-6 gap-2 mb-4">
            ${photos.map(p => `
            <a href="${p.href}" data-from-dashboard="${p.href.split('/')[1]}" title="${escTopic(p.title)}" class="group relative block aspect-square overflow-hidden rounded-xl bg-white border border-white/80">
                <img src="${escTopic(p.src)}" alt="${escTopic(p.title)}" loading="lazy" class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300">
                <span class="absolute left-1.5 bottom-1.5 text-[10px] text-white bg-black/45 rounded px-1.5 py-0.5">${p.year}</span>
            </a>`).join('')}
        </div>` : ''}
        <div class="space-y-4">
            ${years.map(year => {
                const diff = now.getFullYear() - year;
                const label = diff === 1 ? '去年的今天' : diff === 2 ? '前年的今天' : `${year} 年的今天`;
                return `
                <div>
                    <div class="flex items-center gap-2 mb-2">
                        <span class="text-sm font-semibold text-amber-700">${label}</span>
                        <span class="text-xs text-gray-400">${year}</span>
                        <div class="flex-1 h-px bg-amber-100"></div>
                    </div>
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        ${events.filter(e => e.year === year).map(e => `
                        <a href="${e.href}" data-from-dashboard="${e.href.split('/')[1]}" class="flex items-center gap-3 bg-white/80 hover:bg-white rounded-xl border border-white px-3 py-2.5 transition shadow-sm min-w-0">
                            <span class="text-xl shrink-0">${e.icon}</span>
                            <div class="flex-1 min-w-0">
                                <div class="flex items-center gap-1 min-w-0">
                                    <span class="text-sm font-medium text-gray-700 truncate">${escTopic(e.title)}</span>
                                    ${e.genderIcon || ''}
                                </div>
                                ${e.detail ? `<div class="text-xs text-gray-400 truncate mt-0.5">${escTopic(e.detail)}</div>` : ''}
                            </div>
                            <span class="text-[10px] text-gray-400 bg-gray-50 rounded-full px-2 py-0.5 shrink-0">${escTopic(e.kind)}</span>
                        </a>`).join('')}
                    </div>
                </div>`;
            }).join('')}
        </div>
        ${allPhotos.length > photos.length ? `<div class="text-xs text-gray-400 mt-3 text-right">另有 ${allPhotos.length - photos.length} 张照片，可进入对应记录查看</div>` : ''}
    </section>`;
}

// WMO Weather code → {icon, desc, dayOnly}
const WMO = {
    0:{icon:'☀️',d:'晴'}, 1:{icon:'🌤️',d:'晴间多云'}, 2:{icon:'⛅',d:'多云'}, 3:{icon:'☁️',d:'阴'},
    45:{icon:'🌫️',d:'雾'}, 48:{icon:'🌫️',d:'冻雾'},
    51:{icon:'🌦️',d:'小雨'}, 53:{icon:'🌧️',d:'中雨'}, 55:{icon:'🌧️',d:'大雨'}, 56:{icon:'🌧️',d:'冻雨'}, 57:{icon:'🌧️',d:'强冻雨'},
    61:{icon:'🌦️',d:'小雨'}, 63:{icon:'🌧️',d:'中雨'}, 65:{icon:'🌧️',d:'大雨'}, 66:{icon:'🌧️',d:'冻雨'}, 67:{icon:'🌧️',d:'强冻雨'},
    71:{icon:'🌨️',d:'小雪'}, 73:{icon:'❄️',d:'中雪'}, 75:{icon:'❄️',d:'大雪'}, 77:{icon:'❄️',d:'雪粒'},
    80:{icon:'🌦️',d:'阵雨'}, 81:{icon:'🌧️',d:'强阵雨'}, 82:{icon:'⛈️',d:'暴雨'}, 85:{icon:'🌨️',d:'阵雪'}, 86:{icon:'❄️',d:'强阵雪'},
    95:{icon:'⛈️',d:'雷暴'}, 96:{icon:'⛈️',d:'雷暴带冰雹'}, 99:{icon:'⛈️',d:'强雷暴'},
};

function wmo(code){ return WMO[code] || {icon:'🌤️',d:'—'}; }

// km/h → 蒲福风级（0-12）
function beaufort(kmh) {
    if (kmh == null) return 0;
    const thresholds = [1,5,11,19,28,38,49,61,74,88,102,117];
    for (let i = 0; i < thresholds.length; i++) if (kmh < thresholds[i]) return i;
    return 12;
}

function ensureWeatherFxStyles() {
    if (document.getElementById('apple-weather-fx-css')) return;
    const style = document.createElement('style');
    style.id = 'apple-weather-fx-css';
    style.textContent = `
        @keyframes wxRainFall {
            0% { transform: translate3d(0, -18px, 0) rotate(12deg); opacity: 0; }
            15% { opacity: 0.75; }
            85% { opacity: 0.75; }
            100% { transform: translate3d(-22px, 270px, 0) rotate(12deg); opacity: 0; }
        }
        @keyframes wxSnowFall {
            0% { transform: translate3d(0, -12px, 0); opacity: 0; }
            20% { opacity: 0.85; }
            50% { transform: translate3d(10px, 130px, 0); opacity: 0.9; }
            100% { transform: translate3d(-8px, 270px, 0); opacity: 0; }
        }
        @keyframes wxSunPulse {
            0%, 100% { transform: scale(1); opacity: 0.75; }
            50% { transform: scale(1.12); opacity: 0.95; }
        }
        @keyframes wxCloudDrift {
            0%, 100% { transform: translateX(0px); }
            50% { transform: translateX(18px); }
        }
        @keyframes wxStarTwinkle {
            0%, 100% { opacity: 0.25; transform: scale(0.9); }
            50% { opacity: 0.95; transform: scale(1.2); }
        }
        @keyframes wxLightning {
            0%, 92%, 100% { opacity: 0; }
            93% { opacity: 0.35; }
            94% { opacity: 0.05; }
            96% { opacity: 0.45; }
        }
    `;
    document.head.appendChild(style);
}

function getWeatherTheme(code, isNight) {
    const c = Number(code);
    const isThunder = [95, 96, 99].includes(c);
    const isRain = [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82].includes(c);
    const isSnow = [71, 73, 75, 77, 85, 86].includes(c);
    const isFog = [45, 48].includes(c);
    const isCloudy = [2, 3].includes(c);

    if (isThunder) {
        return {
            kind: 'thunder',
            bg: 'linear-gradient(135deg, #141b2d 0%, #24304a 52%, #374566 100%)',
            glow: 'radial-gradient(circle at 82% 18%, rgba(165, 180, 252, 0.32), transparent 55%)',
        };
    }
    if (isRain) {
        return {
            kind: 'rain',
            bg: isNight
                ? 'linear-gradient(135deg, #132238 0%, #1d3557 52%, #2c4c70 100%)'
                : 'linear-gradient(135deg, #1e3c5a 0%, #2e567d 52%, #47749e 100%)',
            glow: 'radial-gradient(circle at 82% 15%, rgba(125, 211, 252, 0.28), transparent 58%)',
        };
    }
    if (isSnow) {
        return {
            kind: 'snow',
            bg: isNight
                ? 'linear-gradient(135deg, #1e2f46 0%, #2f4968 55%, #46668a 100%)'
                : 'linear-gradient(135deg, #3c5d7c 0%, #5c83a6 55%, #84a9c9 100%)',
            glow: 'radial-gradient(circle at 80% 18%, rgba(224, 242, 254, 0.42), transparent 55%)',
        };
    }
    if (isFog) {
        return {
            kind: 'fog',
            bg: isNight
                ? 'linear-gradient(135deg, #27323f 0%, #3d4c5c 55%, #556677 100%)'
                : 'linear-gradient(135deg, #566573 0%, #748696 55%, #95a5b5 100%)',
            glow: 'radial-gradient(circle at 75% 25%, rgba(241, 245, 249, 0.35), transparent 60%)',
        };
    }
    if (isCloudy) {
        return {
            kind: 'cloudy',
            bg: isNight
                ? 'linear-gradient(135deg, #182238 0%, #283858 55%, #3a4f75 100%)'
                : 'linear-gradient(135deg, #376596 0%, #5687b8 55%, #80add6 100%)',
            glow: 'radial-gradient(circle at 82% 18%, rgba(255, 255, 255, 0.28), transparent 55%)',
        };
    }
    // 晴天 / 少云
    return {
        kind: isNight ? 'clear-night' : 'clear-day',
        bg: isNight
            ? 'linear-gradient(135deg, #0b132b 0%, #1c2541 55%, #2d3e6e 100%)'
            : 'linear-gradient(135deg, #1d6fe8 0%, #3999f7 52%, #6ec1ff 100%)',
        glow: isNight
            ? 'radial-gradient(circle at 84% 20%, rgba(199, 210, 254, 0.34), transparent 50%)'
            : 'radial-gradient(circle at 84% 18%, rgba(254, 240, 138, 0.55), rgba(253, 224, 71, 0.16) 35%, transparent 62%)',
    };
}

function buildWeatherParticlesHtml(kind) {
    if (kind === 'rain' || kind === 'thunder') {
        const drops = Array.from({ length: 24 }, (_, i) => {
            const left = ((i * 37 + 7) % 96) + 2;
            const dur = (0.75 + (i % 5) * 0.14).toFixed(2);
            const delay = -((i * 0.23) % 1.4).toFixed(2);
            const h = 14 + (i % 3) * 6;
            const op = (0.35 + (i % 4) * 0.15).toFixed(2);
            return `<span style="position:absolute;top:-20px;left:${left}%;width:1.5px;height:${h}px;border-radius:999px;background:linear-gradient(to bottom,rgba(255,255,255,0),rgba(224,242,254,${op}));animation:wxRainFall ${dur}s linear ${delay}s infinite;"></span>`;
        }).join('');
        const flash = kind === 'thunder'
            ? `<div style="position:absolute;inset:0;background:rgba(224,231,255,0.65);animation:wxLightning 6s ease-in-out infinite;"></div>`
            : '';
        return `<div class="pointer-events-none absolute inset-0 overflow-hidden">${drops}${flash}</div>`;
    }
    if (kind === 'snow') {
        const flakes = Array.from({ length: 20 }, (_, i) => {
            const left = ((i * 41 + 5) % 95) + 2;
            const size = 4 + (i % 3) * 2;
            const dur = (3.4 + (i % 4) * 0.7).toFixed(2);
            const delay = -((i * 0.45) % 3.2).toFixed(2);
            return `<span style="position:absolute;top:-14px;left:${left}%;width:${size}px;height:${size}px;border-radius:999px;background:rgba(255,255,255,0.85);box-shadow:0 0 6px rgba(255,255,255,0.7);animation:wxSnowFall ${dur}s ease-in-out ${delay}s infinite;"></span>`;
        }).join('');
        return `<div class="pointer-events-none absolute inset-0 overflow-hidden">${flakes}</div>`;
    }
    if (kind === 'clear-day') {
        return `<div class="pointer-events-none absolute inset-0 overflow-hidden">
            <div style="position:absolute;top:-42px;right:-28px;width:170px;height:170px;border-radius:999px;background:radial-gradient(circle,rgba(254,249,195,0.55) 0%,rgba(253,224,71,0.18) 48%,transparent 72%);filter:blur(6px);animation:wxSunPulse 5.5s ease-in-out infinite;"></div>
        </div>`;
    }
    if (kind === 'clear-night') {
        const stars = Array.from({ length: 14 }, (_, i) => {
            const left = ((i * 53 + 9) % 92) + 4;
            const top = ((i * 29 + 7) % 52) + 6;
            const dur = (2.2 + (i % 4) * 0.6).toFixed(2);
            const delay = -((i * 0.37) % 2.2).toFixed(2);
            return `<span style="position:absolute;left:${left}%;top:${top}%;width:2.5px;height:2.5px;border-radius:999px;background:#fff;box-shadow:0 0 6px rgba(255,255,255,0.8);animation:wxStarTwinkle ${dur}s ease-in-out ${delay}s infinite;"></span>`;
        }).join('');
        return `<div class="pointer-events-none absolute inset-0 overflow-hidden">${stars}</div>`;
    }
    if (kind === 'cloudy' || kind === 'fog') {
        return `<div class="pointer-events-none absolute inset-0 overflow-hidden">
            <div style="position:absolute;top:-18px;right:-20px;width:210px;height:95px;border-radius:999px;background:rgba(255,255,255,0.16);filter:blur(20px);animation:wxCloudDrift 9s ease-in-out infinite;"></div>
            <div style="position:absolute;top:22px;left:18%;width:160px;height:68px;border-radius:999px;background:rgba(255,255,255,0.10);filter:blur(22px);animation:wxCloudDrift 12s ease-in-out -4s infinite;"></div>
        </div>`;
    }
    return '';
}

// 天气卡片（Open-Meteo / 和风兼容 JSON · Apple Weather 毛玻璃柔光动态版）
function renderWeatherCard(w, fillHeight = false) {
    const hCls = fillHeight ? 'h-full' : '';
    if (!w || !w.current || !w.daily || !w.daily.time?.length) {
        return `<div class="bg-white rounded-2xl border border-gray-100 shadow-sm p-4 ${hCls} flex items-center"><div class="text-gray-400 text-sm">🌤️ 天气暂不可用</div></div>`;
    }
    ensureWeatherFxStyles();
    const cur = w.current;
    const ck = wmo(cur.weather_code);
    const curWind = Math.round(cur.wind_speed_10m);
    const aqiText = cur._aqi ? String(cur._aqi) : '';
    const hr = new Date().getHours();
    const isNight = cur.is_day === 0 || (cur.is_day == null && (hr < 6 || hr >= 19));
    const theme = getWeatherTheme(cur.weather_code, isNight);
    const fxHtml = buildWeatherParticlesHtml(theme.kind);

    // daily 数组：和风为未来 6 天，Open-Meteo 为昨天+今天+未来 3 天
    const daily = w.daily.time.map((dateStr, i) => ({
        dateStr, date: new Date(dateStr + 'T00:00:00'),
        max: w.daily.temperature_2m_max[i], min: w.daily.temperature_2m_min[i],
        code: w.daily.weather_code[i]
    }));
    const weekMin = Math.min(...daily.map(d => d.min));
    const weekMax = Math.max(...daily.map(d => d.max));
    const tempSpan = Math.max(1, weekMax - weekMin);

    const weekDays = ['周日','周一','周二','周三','周四','周五','周六'];
    const todayKey = new Date().toISOString().slice(0,10);
    const forecastHtml = daily.map((d) => {
        const label = d.dateStr === todayKey ? '今天' : weekDays[d.date.getDay()];
        const w2 = wmo(d.code);
        const isToday = d.dateStr === todayKey;
        const leftPct = Math.max(0, Math.min(90, Math.round(((d.min - weekMin) / tempSpan) * 100)));
        const widthPct = Math.max(12, Math.min(100 - leftPct, Math.round(((d.max - d.min) / tempSpan) * 100)));
        return `<div class="text-center px-1 py-2 rounded-2xl backdrop-blur-md transition ${isToday ? 'bg-white/25 border border-white/40 shadow-sm' : 'bg-white/12 border border-white/15 hover:bg-white/18'}">
            <div class="text-[11px] ${isToday ? 'text-white font-semibold' : 'text-white/80'}">${label}</div>
            <div class="text-xl my-1 drop-shadow-sm">${w2.icon}</div>
            <div class="text-[10px] text-white/80 leading-tight truncate">${w2.d}</div>
            <div class="mt-1.5 h-1 rounded-full bg-white/20 overflow-hidden relative mx-0.5">
                <div class="absolute top-0 bottom-0 rounded-full" style="left:${leftPct}%;width:${widthPct}%;background:linear-gradient(90deg,#7dd3fc,#fde047,#fb923c);"></div>
            </div>
            <div class="flex items-center justify-center gap-1 mt-1.5 text-[11px]">
                <span class="font-semibold text-white">${Math.round(d.max)}°</span>
                <span class="text-white/60">${Math.round(d.min)}°</span>
            </div>
        </div>`;
    }).join('');

    return `
    <div class="relative overflow-hidden rounded-3xl p-4 text-white shadow-lg border border-white/25 ${hCls} flex flex-col justify-between" style="background:${theme.bg};">
        <div class="pointer-events-none absolute inset-0" style="background:${theme.glow};"></div>
        <div class="pointer-events-none absolute -bottom-14 -left-14 w-48 h-48 rounded-full bg-white/10 blur-3xl"></div>
        ${fxHtml}
        <div class="relative z-10 flex-1 flex flex-col justify-between gap-3">
            <div class="flex items-start justify-between gap-2 flex-wrap">
                <div class="w-full">
                    <div class="flex items-center justify-between gap-2 flex-wrap">
                        <div class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white/15 backdrop-blur-md border border-white/20 text-xs text-white/95">
                            <span>📍</span><span>上海</span>
                        </div>
                        ${aqiText ? `<span class="text-[11px] px-2 py-0.5 rounded-full bg-white/15 backdrop-blur-md border border-white/20 text-white/95">${aqiText}</span>` : ''}
                    </div>
                    <div class="flex items-center gap-3 mt-2.5">
                        <span class="text-5xl font-light tracking-tight leading-none tabular-nums drop-shadow-sm">${Math.round(cur.temperature_2m)}°</span>
                        <div class="min-w-0">
                            <div class="text-sm font-medium flex items-center gap-1.5 drop-shadow-sm"><span>${ck.icon}</span><span>${cur._raw_text || ck.d}</span></div>
                            <div class="flex items-center flex-wrap gap-1 mt-1.5 text-[11px] text-white/85">
                                <span class="px-2 py-0.5 rounded-full bg-white/15 backdrop-blur-md border border-white/15">体感 ${Math.round(cur.apparent_temperature)}°</span>
                                <span class="px-2 py-0.5 rounded-full bg-white/15 backdrop-blur-md border border-white/15">💨 ${curWind} km/h · ${beaufort(curWind)}级</span>
                                <span class="px-2 py-0.5 rounded-full bg-white/15 backdrop-blur-md border border-white/15">💧 ${cur.relative_humidity_2m}%</span>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
            <div class="grid gap-1.5" style="grid-template-columns: repeat(${daily.length}, minmax(0, 1fr));">${forecastHtml}</div>
        </div>
    </div>`;
}

// 网球月历卡片
function renderTennisMonthCard(records, year, month, courts, hasAttachedCard, partnerGender) {
    const valid = (records || []).filter(r => r.is_cancelled === 0 && r.timestamp);
    // 是否当前月（用于"回到今天"按钮和提示标签）
    const _now = new Date();
    const showingCurrentMonth = _now.getFullYear() === year && _now.getMonth() === month;
    // court_id → {name, location}
    const courtById = Object.fromEntries((courts||[]).map(c => [c.id, {name: c.name, location: c.location || ''}]));
    // 只取当月的
    const byDay = {};
    valid.forEach(r => {
        const d = new Date(r.timestamp);
        if (d.getFullYear() === year && d.getMonth() === month) {
            const day = d.getDate();
            (byDay[day] = byDay[day] || []).push(r);
        }
    });

    const firstDay = new Date(year, month, 1);
    const firstWeekday = firstDay.getDay(); // 0=Sun
    const daysInMonth = new Date(year, month + 1, 0).getDate();

    const dayNames = ['日','一','二','三','四','五','六'];
    let cells = '';
    // 前置空格
    for (let i = 0; i < firstWeekday; i++) cells += `<div></div>`;
    // 日期格子
    const today = new Date();
    for (let d = 1; d <= daysInMonth; d++) {
        const list = byDay[d] || [];
        const isToday = today.getFullYear() === year && today.getMonth() === month && today.getDate() === d;
        const maxDots = 5;
        const eventsHtml = list.slice(0, maxDots).map(r => {
            const atCls = r.appoint_type === '陪练' ? 'bg-amber-400' : 'bg-emerald-400';
            return `<span class="${atCls} w-1.5 h-1.5 rounded-full inline-block shrink-0"></span>`;
        }).join('');
        cells += `
        <div data-day="${d}" class="h-11 rounded-md ${isToday?'ring-2 ring-blue-400 bg-blue-50':'hover:bg-gray-50'} cursor-pointer transition flex flex-col items-center justify-center relative">
            <span class="text-xs ${isToday?'text-blue-600 font-bold':'text-gray-600'}">${d}</span>
            ${list.length ? `<div class="mt-1 flex items-center justify-center gap-[2px]">${eventsHtml}${list.length>maxDots?`<span class="text-[9px] text-gray-400 leading-none">+${list.length-maxDots}</span>`:''}</div>` : ''}
        </div>`;
    }

    const weekCN = ['周日','周一','周二','周三','周四','周五','周六'];
    const upcoming = valid.filter(r => new Date(r.timestamp) >= new Date(today.toDateString()))
        .sort((a,b) => a.timestamp - b.timestamp).slice(0,6);
    // 计算本周周一（ISO 周，周一起始）
    const todayDow = today.getDay();
    const offsetToMonday = todayDow === 0 ? -6 : 1 - todayDow;
    const mondayThisWeek = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offsetToMonday);
    const mondayNextWeek = new Date(mondayThisWeek.getFullYear(), mondayThisWeek.getMonth(), mondayThisWeek.getDate() + 7);
    const mondayNextNext = new Date(mondayNextWeek.getFullYear(), mondayNextWeek.getMonth(), mondayNextWeek.getDate() + 7);

    const groupByDate = {};
    upcoming.forEach(r => {
        const d = new Date(r.timestamp);
        const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
        if (!groupByDate[key]) groupByDate[key] = { d, items: [] };
        groupByDate[key].items.push(r);
    });
    const upcomingHtml = upcoming.length ? Object.values(groupByDate).map(({d, items}) => {
        const d0 = new Date(today.getFullYear(), today.getMonth(), today.getDate());
        const dTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate());
        const diffDay = Math.round((dTarget - d0) / 86400000);
        const wd = weekCN[d.getDay()];
        const dateLabel = d.getMonth()+1 + '/' + d.getDate();
        // 中文友好标签（以周一为界判断"本周/下周"）
        let cnLabel;
        if (diffDay === 0) cnLabel = '📅 今天';
        else if (diffDay === 1) cnLabel = '明天 ' + wd;
        else if (diffDay === 2) cnLabel = '后天 ' + wd;
        else if (dTarget >= mondayThisWeek && dTarget < mondayNextWeek) cnLabel = '本周' + wd + '（' + dateLabel + '）';
        else if (dTarget >= mondayNextWeek && dTarget < mondayNextNext) cnLabel = '下周' + wd + '（' + dateLabel + '）';
        else cnLabel = dateLabel + ' ' + wd;
        // 紧急度颜色
        let dayCls;
        if (diffDay === 0) dayCls = 'bg-red-50 text-red-600 font-bold';
        else if (diffDay === 1) dayCls = 'bg-orange-50 text-orange-600';
        else if (diffDay === 2) dayCls = 'bg-amber-50 text-amber-600';
        else if (dTarget >= mondayThisWeek && dTarget < mondayNextWeek) dayCls = 'bg-emerald-50 text-emerald-600';
        else if (dTarget >= mondayNextWeek && dTarget < mondayNextNext) dayCls = 'text-gray-500';
        else dayCls = 'text-gray-400';
        const header = `<div class="text-[11px] font-semibold ${dayCls} px-1 pt-1.5 pb-0.5 flex items-center gap-1.5">${cnLabel} <span class="opacity-50 text-[10px]">· ${items.length} 场</span></div>`;
        const rows = items.map(r => {
            const rd = new Date(r.timestamp);
            const rhhmm = `${String(rd.getHours()).padStart(2,'0')}:${String(rd.getMinutes()).padStart(2,'0')}`;
            const court = courtById[r.court_id] || {};
            const venue = [r.court_name_custom || court.name, court.location].filter(Boolean).join(' · ') || '未知地点';
            const atCls = r.appoint_type === '陪练' ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700';
            return `<div class="flex items-center gap-2 text-sm py-1.5">
                <span class="text-base font-bold text-gray-800 w-14 shrink-0 tabular-nums">${rhhmm}</span>
                <span class="${atCls} text-[10px] px-1.5 py-0.5 rounded shrink-0">${r.appoint_type}</span>
                <span class="flex items-center gap-1 min-w-0 flex-1">
                    <span class="truncate text-gray-700 font-medium">${r.partner || '自由活动'}</span>${tennisGenderIcon(r.partner, partnerGender)}
                    <span class="text-gray-300 mx-0.5 shrink-0">·</span>
                    <span class="truncate text-xs text-gray-400">📍 ${venue.split(' · ')[0]}</span>
                </span>
            </div>`;
        }).join('');
        return header + rows;
    }).join('') : `<div class="text-xs text-gray-400 py-2 text-center">暂无 upcoming 约球</div>`;

    return `
    <div class="tennis-month-card relative overflow-hidden bg-gradient-to-br from-emerald-50/70 via-white/95 to-teal-50/50 backdrop-blur-md ${hasAttachedCard ? 'rounded-t-3xl border-b-0' : 'rounded-3xl'} border border-emerald-200/60 p-5 shadow-sm">
        <div class="flex items-center justify-between mb-4">
            <div class="flex items-center gap-1">
                <button data-cal-prev class="w-7 h-7 flex items-center justify-center rounded-lg hover:bg-gray-100 text-gray-500 text-lg transition" title="上个月">‹</button>
                <h2 class="font-bold text-gray-800 flex items-center gap-2 px-1">🎾 ${year}年${month+1}月</h2>
                <button data-cal-next class="w-7 h-7 flex items-center justify-center rounded-lg hover:bg-gray-100 text-gray-500 text-lg transition" title="下个月">›</button>
                ${!showingCurrentMonth ? `<button data-cal-today class="ml-1 text-[11px] text-blue-500 hover:underline underline">回到今天</button>` : ''}
            </div>
            <a href="#/tennis" data-from-dashboard="tennis" class="text-xs text-blue-500 hover:underline">全部记录 →</a>
        </div>
        <div class="tennis-month-body">
            <div class="tennis-month-cal">
                <div class="grid grid-cols-7 gap-1">
                    ${dayNames.map((n,i) => `<div class="text-center text-xs ${(i===0||i===6)?'text-rose-400 font-semibold':'text-gray-400'} py-1">${n}</div>`).join('')}
                    ${cells}
                </div>
            </div>
            <div class="tennis-month-schedule" id="tennis-schedule-list">
                <div class="text-xs text-gray-400 py-1 mb-1">📍 即将开始</div>
                ${upcomingHtml}
            </div>
        </div>
    </div>`;
}

// 旅行出行卡片（PLANE / TRAIN / CAR 各取最近一次）
function renderTripCard(tickets) {
    const all = tickets || [];
    const types = [
        { key: 'PLANE', icon: '✈️', label: '飞机', dot: 'bg-sky-400' },
        { key: 'TRAIN', icon: '🚄', label: '火车', dot: 'bg-blue-400' },
        { key: 'CAR',   icon: '🚗', label: '汽车', dot: 'bg-amber-400' },
    ];

    // 每种取最近一条（包括已归档的——归档只是列表折叠标记，"最近出行"看的是真正的最近）
    const latestByType = {};
    all.forEach(t => {
        if (!types.find(x => x.key === t.type)) return;
        const cur = latestByType[t.type];
        if (!cur) { latestByType[t.type] = t; return; }
        const td = t.travel_date || '', cd = cur.travel_date || '';
        if (td > cd) { latestByType[t.type] = t; return; }
        // 同一类型同一天有 2 次及以上时，取出发时间最晚的一条
        if (td === cd && (t.departure_time || '') >= (cur.departure_time || '')) latestByType[t.type] = t;
    });

    const hasAny = Object.keys(latestByType).length > 0;
    const total = all.length;
    const today = new Date();
    const todayStr = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}-${String(today.getDate()).padStart(2,'0')}`;

    // 找全局最新/最旧
    const allLatest = hasAny ? Object.values(latestByType).sort((a,b) => (b.travel_date||'').localeCompare(a.travel_date||'')) : [];
    const newest = allLatest[0];  // 最近的一条
    const oldest = allLatest[allLatest.length - 1];  // 最远的一条

    // 计算距今天数
    function daysFromNow(dateStr) {
        if (!dateStr) return null;
        // dateStr 可能是 "2024-10-06" 或带时间的 ISO
        const d = new Date(dateStr.includes('T') ? dateStr : dateStr + 'T00:00:00');
        d.setHours(0,0,0,0);
        const t = new Date(todayStr + 'T00:00:00');
        return Math.round((d - t) / 86400000);
    }

    // 格式化距今已过去的天数：满 1 年（≥365 天）换算为 "X年Y天前"（整年时为 "X年前"）
    function formatAgoText(ago) {
        if (ago >= 365) {
            const years = Math.floor(ago / 365);
            const days = ago % 365;
            return days > 0 ? `${years}年${days}天前` : `${years}年前`;
        }
        return `${ago} 天前`;
    }

    function formatAgoSummaryHtml(ago) {
        if (ago >= 365) {
            const years = Math.floor(ago / 365);
            const days = ago % 365;
            if (days > 0) {
                return `${years}<span class="text-[10px] font-normal mx-0.5">年</span>${days}<span class="text-[10px] font-normal ml-0.5">天前</span>`;
            }
            return `${years}<span class="text-[10px] font-normal ml-0.5">年前</span>`;
        }
        return `${ago}<span class="text-[10px] font-normal ml-0.5">天前</span>`;
    }

    if (!hasAny) {
        return `
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="flex items-center justify-between mb-3">
                <h3 class="text-sm font-semibold text-gray-700 flex items-center gap-1.5">✈️ 最近出行</h3>
                <a href="#/trip" data-from-dashboard="trip" class="text-[11px] text-blue-500 hover:underline">我的旅行 →</a>
            </div>
            <div class="text-xs text-gray-400 text-center py-6">
                暂无出行记录
                ${total > 0 ? `<div class="mt-1">（共 ${total} 条票根，都是酒店/门票类）</div>` : ''}
            </div>
        </div>`;
    }

    // 汇总条："上次出行 12 天前 / 下次出行 还有 3 天"
    let summaryHtml = '';
    if (newest) {
        const diff = daysFromNow(newest.travel_date);
        if (diff !== null) {
            if (diff < 0) {
                const ago = -diff;
                const desc = newest.from_name && newest.to_name ? `${newest.from_name}→${newest.to_name}` : '';
                summaryHtml = `<div class="mb-3 px-3 py-2 rounded-xl bg-gradient-to-r from-indigo-50 to-sky-50 flex items-center justify-between gap-2">
                    <div class="min-w-0">
                        <div class="text-[10px] text-indigo-400 uppercase tracking-wide font-semibold">上次出行</div>
                        <div class="text-xs text-gray-500 mt-0.5 truncate">${newest.type === 'PLANE' ? '✈️' : newest.type === 'TRAIN' ? '🚄' : '🚗'} ${desc}</div>
                    </div>
                    <div class="text-right shrink-0">
                        <div class="text-lg font-bold text-indigo-600 tabular-nums whitespace-nowrap">${formatAgoSummaryHtml(ago)}</div>
                        <div class="text-[10px] text-gray-400">${newest.travel_date}</div>
                    </div>
                </div>`;
            } else if (diff === 0) {
                summaryHtml = `<div class="mb-3 px-3 py-2 rounded-xl bg-gradient-to-r from-emerald-50 to-teal-50 flex items-center justify-between">
                    <div class="text-xs text-emerald-700 font-semibold">🎉 今天就要出发！</div>
                    <div class="text-[10px] text-emerald-500">${newest.from_name} → ${newest.to_name}</div>
                </div>`;
            } else {
                summaryHtml = `<div class="mb-3 px-3 py-2 rounded-xl bg-gradient-to-r from-amber-50 to-orange-50 flex items-center justify-between">
                    <div>
                        <div class="text-[10px] text-amber-500 uppercase tracking-wide font-semibold">下次出行</div>
                        <div class="text-xs text-gray-500 mt-0.5">${newest.type === 'PLANE' ? '✈️' : newest.type === 'TRAIN' ? '🚄' : '🚗'} ${newest.from_name}→${newest.to_name}</div>
                    </div>
                    <div class="text-right">
                        <div class="text-lg font-bold text-amber-600 tabular-nums">${diff}<span class="text-[10px] font-normal ml-0.5">天后</span></div>
                        <div class="text-[10px] text-gray-400">${newest.travel_date}</div>
                    </div>
                </div>`;
            }
        }
    }

    return `
    <div class="bg-white rounded-2xl border border-gray-100 p-5">
        <div class="flex items-center justify-between mb-3">
            <h3 class="text-sm font-semibold text-gray-700 flex items-center gap-1.5">✈️ 最近出行</h3>
            <a href="#/trip" data-from-dashboard="trip" class="text-[11px] text-blue-500 hover:underline">全部票根 →</a>
        </div>
        ${summaryHtml}
        <div class="space-y-2.5">
            ${types.map(t => {
                const tic = latestByType[t.key];
                if (!tic) return '';
                const td = tic.travel_date || '';
                const from = tic.from_name || '—';
                const to = tic.to_name || '—';
                const dep = tic.departure_time || '';
                const arr = tic.arrival_time || '';
                const diff = daysFromNow(td);
                let diffLabel = '', diffCls = '';
                if (diff !== null) {
                    if (diff < 0) { diffLabel = formatAgoText(-diff); diffCls = 'text-gray-500'; }
                    else if (diff === 0) { diffLabel = '今天'; diffCls = 'text-red-500 font-bold'; }
                    else { diffLabel = `${diff} 天后`; diffCls = 'text-amber-600 font-semibold'; }
                }
                return `
                <div class="relative pl-7 pb-2 last:pb-0 border-l-2 border-gray-100 last:border-transparent">
                    <div class="absolute -left-[5px] top-1 w-2.5 h-2.5 rounded-full ${t.dot} ring-2 ring-white"></div>
                    <div class="flex items-start justify-between gap-2">
                        <div class="flex items-start gap-2 min-w-0">
                            <span class="text-lg leading-none pt-0.5">${t.icon}</span>
                            <div class="min-w-0">
                                <div class="text-sm font-semibold text-gray-800 truncate">${from} <span class="text-gray-400 font-normal mx-1">→</span> ${to}</div>
                                <div class="mt-0.5 flex items-center gap-2 text-[11px]">
                                    <span class="font-bold text-gray-700 tabular-nums">${td}</span>
                                    ${dep && arr ? `<span class="text-gray-400">· ${dep} → ${arr}</span>` : ''}
                                </div>
                            </div>
                        </div>
                        <div class="text-right shrink-0">
                            ${diffLabel ? `<div class="text-[11px] ${diffCls} font-semibold whitespace-nowrap">${diffLabel}</div>` : ''}
                            ${tic.price > 0 ? `<div class="text-[11px] text-gray-400 mt-0.5">¥${Number(tic.price).toFixed(0)}</div>` : ''}
                        </div>
                    </div>
                </div>`;
            }).join('')}
        </div>
    </div>`;
}

// 最近饮食记录卡片
function renderRecentDietCard(records) {
    const recent = (records || []).sort((a,b) => b.timestamp - a.timestamp).slice(0,5);
    if (!recent.length) {
        return `<div class="bg-white rounded-2xl border border-gray-100 p-5">
            <h2 class="font-bold text-gray-800 mb-3">🥗 最近饮食</h2>
            <div class="text-xs text-gray-400 py-4 text-center">还没有饮食记录</div>
        </div>`;
    }
    const listHtml = recent.map(r => {
        const d = new Date(r.timestamp);
        const time = `${d.getMonth()+1}/${d.getDate()} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
        const mealType = r.mealType || r.meal_type || '';
        const shopName = r.shopName || r.shop_name || '';
        const scene = r.mealScene || r.meal_scene || '';
        const meal = ({'早餐':'🌅','午餐':'☀️','晚餐':'🌙','加餐':'🍎','夜宵':'🌃'}[mealType] || '🍽️');
        const title = r.title || shopName || '未命名';
        const sceneCls = {
            '堂食': 'bg-orange-50 text-orange-600 border-orange-100',
            '外卖': 'bg-purple-50 text-purple-600 border-purple-100',
            '在家做': 'bg-emerald-50 text-emerald-600 border-emerald-100',
            '食堂': 'bg-sky-50 text-sky-600 border-sky-100',
            '聚餐': 'bg-rose-50 text-rose-600 border-rose-100'
        }[scene] || 'bg-gray-50 text-gray-500 border-gray-100';
        return `<a href="#/diet/detail/${r.id}" data-from-dashboard="diet" class="flex items-start gap-3 py-2 border-b border-gray-50 last:border-0 hover:bg-gray-50 rounded px-1 -mx-1 transition">
            <div class="text-xl">${meal}</div>
            <div class="flex-1 min-w-0">
                <div class="flex items-center gap-1.5 min-w-0">
                    <div class="text-sm font-medium text-gray-800 truncate">${title}</div>
                    ${scene ? `<span class="text-[10px] leading-4 px-1.5 rounded-full border shrink-0 ${sceneCls}">${scene}</span>` : ''}
                </div>
                <div class="text-xs text-gray-400 mt-0.5">${time}${shopName && r.title !== shopName ? ' · '+shopName : ''}</div>
            </div>
        </a>`;
    }).join('');

    return `
    <div class="relative overflow-hidden bg-gradient-to-br from-orange-50/75 via-white/90 to-amber-50/60 backdrop-blur-md rounded-3xl border border-orange-200/60 p-5 shadow-sm">
        <div class="pointer-events-none absolute -top-10 -right-10 w-32 h-32 rounded-full bg-orange-300/20 blur-2xl"></div>
        <div class="relative z-10">
        <div class="flex items-center justify-between mb-3">
            <h2 class="font-bold text-gray-800 flex items-center gap-2">🥗 最近饮食</h2>
            <a href="#/diet" data-from-dashboard="diet" class="text-xs text-orange-600 hover:underline">全部 →</a>
        </div>
        ${listHtml}
        </div>
    </div>`;
}

// 服务器状态卡片
function renderServerStatusCard(health, tennisRecords, dietRecords, diaryRecords) {
    const tennisTotal = (tennisRecords || []).length;
    const tennisValid = (tennisRecords || []).filter(r => r.is_cancelled === 0).length;
    const dietTotal = (dietRecords || []).length;
    const diaryTotal = (diaryRecords || []).length;

    const now = new Date();
    const bootHtml = health?.status === 'ok'
        ? `<div class="flex items-center gap-2"><div class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></div><span class="text-xs text-emerald-600">在线 v${health.version || '?'}</span></div>`
        : `<div class="flex items-center gap-2"><div class="w-2 h-2 rounded-full bg-red-400"></div><span class="text-xs text-red-600">离线</span></div>`;

    return `
    <div class="relative overflow-hidden bg-gradient-to-br from-slate-50/90 via-white/90 to-violet-50/65 backdrop-blur-md rounded-3xl border border-slate-200/80 p-5 shadow-sm">
        <div class="pointer-events-none absolute -top-10 -right-10 w-32 h-32 rounded-full bg-violet-300/20 blur-2xl"></div>
        <div class="relative z-10">
        <h2 class="font-bold text-gray-800 mb-3 flex items-center justify-between">📊 数据概览 ${bootHtml}</h2>
        <div class="space-y-2">
            <div class="flex items-center justify-between py-2 border-b border-gray-50">
                <span class="text-sm text-gray-600">🎾 有效约球</span>
                <span class="text-sm font-semibold text-gray-800">${tennisValid} <span class="text-xs text-gray-400">/ ${tennisTotal} 含取消</span></span>
            </div>
            <div class="flex items-center justify-between py-2 border-b border-gray-50">
                <span class="text-sm text-gray-600">🥗 饮食记录</span>
                <span class="text-sm font-semibold text-gray-800">${dietTotal}</span>
            </div>
            <div class="flex items-center justify-between py-2 border-b border-gray-50">
                <span class="text-sm text-gray-600">📔 我的日记</span>
                <span class="text-sm font-semibold text-gray-800">${diaryTotal} 篇</span>
            </div>
            <div class="text-center pt-2">
                <a href="#/tennis" data-from-dashboard="tennis" class="inline-block text-xs text-blue-500 hover:underline">→ 进入约球记录</a>
                <span class="text-gray-300 mx-1.5">|</span>
                <a href="#/diet" data-from-dashboard="diet" class="inline-block text-xs text-blue-500 hover:underline">→ 进入饮食记录</a>
                <span class="text-gray-300 mx-1.5">|</span>
                <a href="#/diary" data-from-dashboard="diary" class="inline-block text-xs text-emerald-600 hover:underline">→ 我的日记</a>
            </div>
        </div>
        </div>
    </div>`;
}

// ========== 通用模态 ==========
function confirmDialog(msg, okText='确认', danger=false) {
    return new Promise(resolve => {
        const root = $('#modalRoot');
        root.innerHTML = `
        <div class="modal-backdrop fixed inset-0 z-50 flex items-center justify-center" onclick="if(event.target===this)document.getElementById('_cd').remove()">
            <div id="_cd" class="bg-white rounded-xl shadow-xl w-96 overflow-hidden">
                <div class="px-5 py-4 text-gray-700">${msg}</div>
                <div class="px-5 py-3 bg-gray-50 flex justify-end gap-2">
                    <button class="px-3 py-1.5 border rounded-lg text-gray-600 hover:bg-white" id="_cd_cancel">取消</button>
                    <button class="px-3 py-1.5 rounded-lg text-white ${danger?'bg-red-500 hover:bg-red-600':'bg-primary hover:opacity-90'}" id="_cd_ok">${okText}</button>
                </div>
            </div>
        </div>`;
        $('#_cd_cancel').onclick = () => { root.innerHTML = ''; resolve(false); };
        $('#_cd_ok').onclick = () => { root.innerHTML = ''; resolve(true); };
    });
}

// ========== 饮食记录列表 ==========
async function renderRecords(shopId) {
    const view = $('#view');
    const allRecords = await api('GET','/api/diet/records');
    const tags = await api('GET','/api/diet/tags').catch(() => []);
    const tagColorMap = Object.fromEntries(tags.map(t => [t.name, t.colorHex]));

    // 读取 URL 查询参数作为筛选状态
    const urlParams = new URLSearchParams(location.hash.split('?')[1] || '');
    let filterScene = urlParams.get('scene') || '';   // 类型：堂食/外卖/在家做
    let filterMeal  = urlParams.get('meal')  || '';   // 餐次：早餐/午餐/晚餐
    let filterTag   = urlParams.get('tag')   || '';   // 标签名

    // 按商家筛选（来自商家管理列表的跳转）
    let shop = null;
    let records = allRecords;
    if (shopId) {
        const shops = await api('GET','/api/diet/shops').catch(() => []);
        shop = (shops || []).find(s => String(s.id) === String(shopId)) || null;
        const shopName = shop ? shop.name : '';
        records = allRecords.filter(r =>
            String(r.shopId || '') === String(shopId) ||
            (shopName && r.shopName === shopName)
        );
    }

    // 前端二次筛选（三个维度）
    if (filterScene) records = records.filter(r => r.mealScene === filterScene);
    if (filterMeal)  records = records.filter(r => r.mealType === filterMeal);
    if (filterTag)   records = records.filter(r => (r.tags||'').includes(filterTag));

    // 按日期分组
    const groups = {};
    records.forEach(r => {
        const d = fmtDate(r.timestamp);
        (groups[d] = groups[d] || []).push(r);
    });
    const dates = Object.keys(groups).sort((a,b) => b.localeCompare(a));

    // 筛选 chip 点击 → 更新 URL query + 重新渲染
    const sceneChips = ['在家做','堂食','外卖'];
    const mealChips  = ['早餐','午餐','晚餐'];
    const filterChip = (label, value, current, param) => {
        const active = current === value;
        const next = active ? '' : value;
        const newUrl = new URLSearchParams();
        if (param === 'scene') { if (next) newUrl.set('scene', next); if (filterMeal) newUrl.set('meal', filterMeal); if (filterTag) newUrl.set('tag', filterTag); }
        if (param === 'meal')  { if (filterScene) newUrl.set('scene', filterScene); if (next) newUrl.set('meal', next); if (filterTag) newUrl.set('tag', filterTag); }
        if (param === 'tag')   { if (filterScene) newUrl.set('scene', filterScene); if (filterMeal) newUrl.set('meal', filterMeal); if (next) newUrl.set('tag', next); }
        const query = newUrl.toString();
        const href = `#/diet${query ? '?' + query : ''}`;
        return `<a href="${href}" class="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-medium transition ${active ? 'bg-primary text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}">${label}${active ? ' ✕' : ''}</a>`;
    };
    const tagChips = (tags || []).map(t => {
        const active = filterTag === t.name;
        const sceneColor = t.colorHex || '#9E9E9E';
        const href = `#/diet?${new URLSearchParams({...(filterScene?{scene:filterScene}:{}), ...(filterMeal?{meal:filterMeal}:{}), ...(active?{}:{tag:t.name})}).toString()}`;
        return `<a href="${href}" class="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-medium transition ${active ? 'text-white' : ''}" style="${active ? `background:${sceneColor}` : `background:${sceneColor}20;color:${sceneColor}`}">${t.name}${active ? ' ✕' : ''}</a>`;
    }).join('');

    const hasFilter = filterScene || filterMeal || filterTag;
    const clearHref = `#/diet${shopId ? '/shop/' + shopId : ''}`;

    view.innerHTML = `
    ${!shop && window.__dashboardFrom === 'diet' ? `<a href="#/home" class="inline-flex items-center gap-1 text-sm text-gray-400 hover:text-gray-600 mb-3">← 返回仪表盘</a>` : ''}
    ${shop ? `<a href="#/diet/shops" class="inline-flex items-center gap-1 text-sm text-gray-400 hover:text-gray-600 mb-3">← 返回商家管理</a>` : ''}
    <div class="flex items-center justify-between mb-6">
        <div>
            <h1 class="text-2xl font-bold">${shop ? `🏪 ${shop.name}${shop.branch ? ' · ' + shop.branch : ''}` : '📋 饮食记录'}</h1>
            <p class="text-gray-500 text-sm mt-1">${shop ? `该商家共 ${records.length} 条饮食记录` : `共 ${records.length} 条记录`}</p>
        </div>
        <a href="#/diet/new" class="px-4 py-2 bg-primary text-white rounded-lg hover:opacity-90 font-medium">+ 新增记录</a>
    </div>

    <!-- 筛选栏（直接显示，不用弹框） -->
    ${!shopId ? `
    <div class="bg-white rounded-xl border border-gray-100 p-4 mb-6 space-y-3">
        <div class="flex items-center gap-2 flex-wrap">
            <span class="text-xs text-gray-400 w-12 shrink-0">类型</span>
            ${sceneChips.map(s => filterChip(s, s, filterScene, 'scene')).join('')}
        </div>
        <div class="flex items-center gap-2 flex-wrap">
            <span class="text-xs text-gray-400 w-12 shrink-0">餐次</span>
            ${mealChips.map(m => filterChip(m, m, filterMeal, 'meal')).join('')}
        </div>
        ${tags && tags.length ? `
        <div class="flex items-start gap-2">
            <span class="text-xs text-gray-400 w-12 shrink-0 pt-1">标签</span>
            <div class="flex items-center gap-2 flex-wrap tag-chips-row max-h-8 overflow-hidden transition-all duration-200">
                ${tagChips}
            </div>
            <button type="button" class="text-xs text-primary shrink-0 tag-more-btn pt-1" style="display:none" title="展开/收起">更多 ▾</button>
        </div>` : ''}
        ${hasFilter ? `<div class="pt-2 border-t border-gray-50"><a href="${clearHref}" class="text-xs text-gray-400 hover:text-gray-600">✕ 清除所有筛选</a></div>` : ''}
    </div>` : ''}

    ${dates.map(d => `
        <div class="mb-6">
            <div class="text-sm font-semibold text-gray-400 mb-2 px-1">${d}</div>
            <div class="space-y-2">
                ${groups[d].map(r => recordCard(r, tagColorMap)).join('')}
            </div>
        </div>
    `).join('') || `<div class="text-center text-gray-400 py-20">${shop ? '该商家暂无饮食记录' : (hasFilter ? '没有匹配的记录，试试清除筛选' : '暂无记录，去手机 App 添加一条吧')}</div>`}
    `;

    // 事件绑定
    $$('[data-rd]').forEach(a => a.onclick = () => location.hash='#/diet/detail/'+a.dataset.rd);
    $$('[data-redit]').forEach(a => a.onclick = (e) => { e.preventDefault(); location.hash='#/diet/edit/'+a.dataset.redit; });
    $$('[data-rdel]').forEach(a => a.onclick = async (e) => {
        e.preventDefault();
        if (!(await confirmDialog('确认删除这条记录？', '删除', true))) return;
        await api('DELETE','/api/diet/records/'+a.dataset.rdel);
        route();
    });

    // 标签行：检测是否溢出 → 显示"更多"按钮（等一帧让 Tailwind CDN 样式生效后再测）
    const tagRow = $('.tag-chips-row');
    const moreBtn = $('.tag-more-btn');
    if (tagRow && moreBtn) {
        const setupMore = () => {
            void tagRow.offsetHeight; // 强制回流
            const needsCollapse = tagRow.scrollHeight > tagRow.clientHeight + 2;
            if (filterTag) {
                tagRow.classList.remove('max-h-8', 'overflow-hidden');
                moreBtn.textContent = '收起 ▴';
                moreBtn.style.display = 'inline-flex';
            } else if (needsCollapse) {
                moreBtn.style.display = 'inline-flex';
                moreBtn.textContent = '更多 ▾';
            }
            moreBtn.onclick = () => {
                const isCollapsed = tagRow.classList.contains('max-h-8');
                if (isCollapsed) {
                    tagRow.classList.remove('max-h-8', 'overflow-hidden');
                    moreBtn.textContent = '收起 ▴';
                } else {
                    tagRow.classList.add('max-h-8', 'overflow-hidden');
                    moreBtn.textContent = '更多 ▾';
                }
            };
        };
        // 先 rAF 再保险用 setTimeout（Tailwind CDN 异步注入可能跨帧）
        requestAnimationFrame(() => setTimeout(setupMore, 0));
    }
}

function recordCard(r, tagColorMap) {
    const time = new Date(r.timestamp);
    const timeStr = String(time.getHours()).padStart(2,'0')+':'+String(time.getMinutes()).padStart(2,'0');
    const mealEmoji = { '早餐':'🌅','午餐':'🍱','晚餐':'🍽️','加餐':'🍎','夜宵':'🌙' }[r.mealType] || '🍴';
    const sceneColor = { '堂食':'#FF9800','外卖':'#9C27B0','在家做':'#4CAF50' }[r.mealScene] || '#9E9E9E';
    const tags = (r.tags||'').split('\n').map(s=>s.trim()).filter(Boolean);
    const shopLine = (r.mealScene==='堂食'||r.mealScene==='外卖') && r.shopName ? `📍 ${r.shopName}` : '';
    const imgs = parseMediaList(r.imageUris);
    const thumb = imgs.length ? renderThumb(imgs[0]) : '';

    return `
    <div class="bg-white rounded-xl border border-gray-100 p-4 hover:shadow-sm transition cursor-pointer" data-rd="${r.id}">
        <div class="flex items-start gap-3">
            <div class="text-3xl leading-none pt-0.5">${mealEmoji}</div>
            <div class="flex-1 min-w-0">
                <div class="flex items-center gap-2 text-xs text-gray-400 mb-1">
                    <span>${timeStr}</span>
                </div>
                <div class="flex flex-wrap items-center gap-1.5 mb-1.5">
                    ${r.mealType ? `<span class="badge bg-gray-100 text-gray-700">${r.mealType}</span>` : ''}
                    ${r.mealScene ? `<span class="badge" style="background:${sceneColor}20;color:${sceneColor}">${r.mealScene}</span>` : ''}
                    ${r.shopName ? `<span class="badge bg-orange-50 text-orange-600">📍 ${r.shopName}</span>` : ''}
                </div>
                <div class="font-medium">${r.title || '(无标题)'}</div>
                ${tags.length ? `<div class="flex flex-wrap gap-1.5 mt-2">${tags.map(t => tagPill(t, tagColorMap)).join('')}</div>` : ''}
                ${r.description ? `<div class="text-sm text-gray-500 mt-1 line-clamp-2">${r.description}</div>` : ''}
            </div>
            ${thumb}
            <div class="flex flex-col gap-1" style="opacity:0">
                <a href="#" data-redit="${r.id}" class="px-2 py-1 text-xs border rounded text-gray-600 hover:bg-gray-50" onclick="event.stopPropagation()">编辑</a>
                <a href="#" data-rdel="${r.id}" class="px-2 py-1 text-xs border border-red-300 text-red-500 rounded hover:bg-red-50" onclick="event.stopPropagation()">删除</a>
            </div>
        </div>
    </div>`;
}

// 标签 badge：可点击跳转筛选
function tagPill(name, colorMap) {
    const c = colorMap?.[name] || '#9CA3AF';
    const href = `#/diet?tag=${encodeURIComponent(name)}`;
    return `<a href="${href}" class="text-xs font-medium rounded-md px-2 py-0.5 hover:opacity-80"
        style="background:${c}20;color:${c};border:1px solid ${c}40"
        title="点击筛选「${name}」标签">${name}</a>`;
}

// 详情弹窗
async function renderRecordDetail(id) {
    const r = await api('GET','/api/diet/records/'+id);
    // 构建标签颜色映射（详情页 tagPill 需要）
    const tagsMeta = await api('GET','/api/diet/tags').catch(() => []);
    const tagColorMap = {};
    tagsMeta.forEach(t => tagColorMap[t.name] = t.colorHex);
    const view = $('#view');
    const time = fmtTime(r.timestamp, 'YYYY-MM-DD HH:mm');
    const mealEmoji = { '早餐':'🌅','午餐':'🍱','晚餐':'🍽️','加餐':'🍎','夜宵':'🌙' }[r.mealType] || '🍴';
    const sceneColor = { '堂食':'#FF9800','外卖':'#9C27B0','在家做':'#4CAF50' }[r.mealScene] || '#9E9E9E';
    const tags = (r.tags||'').split('\n').map(s=>s.trim()).filter(Boolean);
    const imgs = parseMediaList(r.imageUris);
    const videos = parseMediaList(r.videoUris);

    const imgsSection = imgs.length ? `
    <div class="mb-4">
        <div class="text-xs text-gray-400 mb-1">图片 (${imgs.length})</div>
        <div class="grid grid-cols-3 md:grid-cols-4 gap-2">
            ${imgs.map((u,i) => `
            <img src="${u}" class="w-full aspect-square object-cover rounded-lg cursor-pointer hover:opacity-90" data-pv="${i}" loading="lazy" onerror="this.style.background='#f3f4f6'">
            `).join('')}
        </div>
    </div>` : '';

    const videosSection = videos.length ? `
    <div class="mb-4">
        <div class="text-xs text-gray-400 mb-1">视频 (${videos.length})</div>
        <div class="space-y-2">
            ${videos.map(u => `
            <video controls src="${u}" class="w-full max-w-xl rounded-lg" onerror="this.style.background='#f3f4f6'"></video>
            `).join('')}
        </div>
    </div>` : '';

    view.innerHTML = `
    <div class="mb-4 flex items-center gap-4">
        ${(!window.__routePrevHash || window.__routePrevHash.replace(/^\//, '').startsWith('home'))
            ? `<a href="#/home" class="text-gray-400 hover:text-gray-600">← 返回仪表盘</a>`
            : `<a href="#/diet" class="text-gray-400 hover:text-gray-600">← 返回列表</a>`}
    </div>
    <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
        <div class="flex items-start gap-4 mb-4">
            <div class="text-5xl">${mealEmoji}</div>
            <div class="flex-1">
                <h1 class="text-2xl font-bold">${r.title || '(无标题)'}</h1>
                <div class="text-gray-500 text-sm mt-1">${time}</div>
                <div class="flex gap-2 mt-2">
                    <span class="badge bg-gray-100 text-gray-700">${r.mealType}</span>
                    ${r.mealScene ? `<span class="badge" style="background:${sceneColor}20;color:${sceneColor}">${r.mealScene}</span>` : ''}
                    ${r.shopName ? `<span class="badge bg-orange-50 text-orange-600">📍 ${r.shopName}</span>` : ''}
                </div>
            </div>
        </div>
        ${imgsSection}
        ${videosSection}
        ${tags.length ? `<div class="mb-4"><div class="text-xs text-gray-400 mb-1">标签</div><div class="flex flex-wrap gap-1.5">${tags.map(t=>tagPill(t, tagColorMap)).join('')}</div></div>` : ''}
        ${r.description ? `<div class="mb-4"><div class="text-xs text-gray-400 mb-1">描述</div><div class="bg-gray-50 rounded-lg p-3 whitespace-pre-wrap text-gray-700">${r.description}</div></div>` : ''}
        ${r.notes ? `<div class="mb-4"><div class="text-xs text-gray-400 mb-1">备注</div><div class="bg-gray-50 rounded-lg p-3 whitespace-pre-wrap text-gray-700">${r.notes}</div></div>` : ''}
        <div class="flex gap-2 mt-6 pt-4 border-t border-gray-100">
            <a href="#/diet/edit/${r.id}" class="px-4 py-2 bg-primary text-white rounded-lg">编辑</a>
            <button id="_rdel" class="px-4 py-2 border border-red-300 text-red-500 rounded-lg hover:bg-red-50">删除</button>
        </div>
    </div>`;

    // 大图预览（点击缩略图 → 全屏弹窗）
    if (imgs.length) {
        $$('[data-pv]').forEach(img => img.onclick = () => {
            const idx = parseInt(img.dataset.pv);
            const root = $('#modalRoot');
            root.innerHTML = `
            <div class="modal-backdrop fixed inset-0 z-50 flex items-center justify-center" onclick="if(event.target===this)this.remove()">
                <div id="_pv" class="relative max-w-[95vw] max-h-[95vh]" onclick="event.stopPropagation()">
                    <img id="_pv_img" src="${imgs[idx]}" class="max-w-[95vw] max-h-[90vh] object-contain" style="background:#000">
                    <div class="absolute bottom-0 left-0 right-0 flex items-center justify-center gap-3 py-3">
                        ${imgs.length > 1 ? `<button id="_pv_prev" class="px-4 py-1.5 bg-white/90 rounded-lg">◀</button>` : ''}
                        <span class="text-white/80 text-sm bg-black/40 px-3 py-1 rounded">${idx+1} / ${imgs.length}</span>
                        ${imgs.length > 1 ? `<button id="_pv_next" class="px-4 py-1.5 bg-white/90 rounded-lg">▶</button>` : ''}
                    </div>
                    <button onclick="this.closest('.modal-backdrop').remove()" class="absolute top-2 right-2 w-9 h-9 rounded-full bg-white/90 text-gray-700 text-lg">✕</button>
                </div>
            </div>`;
            let cur = idx;
            const refresh = () => {
                $('#_pv_img').src = imgs[cur];
                const counter = root.querySelector('span');
                if (counter) counter.textContent = `${cur+1} / ${imgs.length}`;
            };
            if ($('#_pv_prev')) $('#_pv_prev').onclick = () => { cur = (cur-1+imgs.length) % imgs.length; refresh(); };
            if ($('#_pv_next')) $('#_pv_next').onclick = () => { cur = (cur+1) % imgs.length; refresh(); };
        });
    }

    $('#_rdel').onclick = async () => {
        if (!(await confirmDialog('确认删除这条记录？','删除',true))) return;
        await api('DELETE','/api/diet/records/'+r.id);
        location.hash = '#/diet';
    };
}

// 添加/编辑
async function renderRecordForm(id) {
    const view = $('#view');
    const isEdit = !!id;
    const [r, allTagsRaw, categoriesRaw] = await Promise.all([
        isEdit ? api('GET','/api/diet/records/'+id) : Promise.resolve(null),
        api('GET','/api/diet/tags').catch(() => []),
        api('GET','/api/diet/categories').catch(() => []),
    ]);
    const allTags = Array.isArray(allTagsRaw) ? [...allTagsRaw] : [];
    const categories = Array.isArray(categoriesRaw) ? [...categoriesRaw] : [];
    const escAttr = (s) => String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

    // 图片路径列表（保留旧值或从编辑记录读取）
    const imagePaths = String(r?.imageUris || '').split('\n').filter(s=>s.trim());
    const videoPaths = String(r?.videoUris || '').split('\n').filter(s=>s.trim());
    // 已选标签（去重保序）
    let selectedTags = [...new Set(String(r?.tags || '').split('\n').map(s=>s.trim()).filter(Boolean))];

    view.innerHTML = `
    <div class="mb-4 flex items-center gap-2">
        <a href="#/diet" class="text-gray-400 hover:text-gray-600">← 返回列表</a>
    </div>
    <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 max-w-2xl">
        <h1 class="text-xl font-bold mb-5">${isEdit?'编辑':'新增'}饮食记录</h1>

        <div class="space-y-4">
            <div>
                <label class="text-xs text-gray-500">标题</label>
                <input id="f_title" value="${escAttr(r?.title||'')}" class="w-full mt-1 px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-primary" placeholder="例如：肯德基午餐">
            </div>
            <div class="grid grid-cols-2 gap-3">
                <div>
                    <label class="text-xs text-gray-500">餐别</label>
                    <select id="f_mealType" class="w-full mt-1 px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-primary">
                        ${MEAL_TYPES.map(t=>`<option ${r?.mealType===t?'selected':''}>${t}</option>`).join('')}
                    </select>
                </div>
                <div>
                    <label class="text-xs text-gray-500">场景</label>
                    <select id="f_mealScene" class="w-full mt-1 px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-primary">
                        <option value="">--</option>
                        ${MEAL_SCENES.map(s=>`<option ${r?.mealScene===s?'selected':''}>${s}</option>`).join('')}
                    </select>
                </div>
            </div>
            <div id="f_shopNameWrap">
                <label class="text-xs text-gray-500">商家名称（可选）</label>
                <input id="f_shopName" value="${escAttr(r?.shopName||'')}" class="w-full mt-1 px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-primary" placeholder="例如：肯德基 · 朝阳店">
            </div>

            <!-- 图片上传 -->
            <div>
                <label class="text-xs text-gray-500">图片（可选，支持多张）</label>
                <div class="mt-1 flex items-center gap-3">
                    <label class="px-3 py-1.5 bg-gray-100 rounded-lg text-sm cursor-pointer hover:bg-gray-200">+ 选择图片
                        <input id="f_file" type="file" accept="image/*" multiple class="hidden">
                    </label>
                    <span id="f_uploading" class="text-xs text-gray-400 hidden">上传中…</span>
                </div>
                <div id="f_imgs" class="mt-2 flex flex-wrap gap-2"></div>
            </div>

            <!-- 标签选择（从标签列表读取并按分类展示） -->
            <div>
                <div class="flex items-center justify-between mb-1.5">
                    <label class="text-xs text-gray-500">标签（从标签列表多选）</label>
                    <a href="#/diet/tags" class="text-xs text-primary hover:underline">管理标签 →</a>
                </div>
                <div id="f_tags_selected" class="min-h-[38px] px-3 py-2 bg-gray-50/80 border border-gray-200 rounded-lg flex flex-wrap items-center gap-1.5 mb-2.5"></div>
                <div id="f_tags_picker" class="border border-gray-100 rounded-xl p-3 bg-white space-y-2.5 max-h-60 overflow-y-auto"></div>
                <div class="mt-2 flex items-center gap-2">
                    <select id="f_newTagCat" class="px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg bg-white text-gray-600 focus:outline-none focus:border-primary">
                        <option value="0">未分类</option>
                        ${categories.sort((a,b)=>(a.sortOrder||0)-(b.sortOrder||0)||a.id-b.id).map(c=>`<option value="${c.id}">${escAttr(c.name)}</option>`).join('')}
                    </select>
                    <input id="f_newTagName" type="text" maxlength="20" placeholder="找不到？快速新建标签并选中"
                        class="flex-1 px-3 py-1.5 text-xs border border-gray-200 rounded-lg focus:outline-none focus:border-primary">
                    <button id="f_newTagAdd" type="button" class="px-3 py-1.5 text-xs bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg shrink-0">+ 新建</button>
                </div>
            </div>

            <div>
                <label class="text-xs text-gray-500">描述</label>
                <textarea id="f_desc" rows="3" class="w-full mt-1 px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-primary" placeholder="今天吃了...">${escAttr(r?.description||'')}</textarea>
            </div>
            <div>
                <label class="text-xs text-gray-500">备注</label>
                <textarea id="f_notes" rows="2" class="w-full mt-1 px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-primary">${escAttr(r?.notes||'')}</textarea>
            </div>

            <div class="flex gap-2 pt-3">
                <button id="f_save" class="px-5 py-2 bg-primary text-white rounded-lg hover:opacity-90 font-medium">保存</button>
                <a href="#/diet" class="px-5 py-2 border rounded-lg text-gray-600 hover:bg-gray-50">取消</a>
            </div>
        </div>
    </div>`;

    // 场景为「在家做」时隐藏商家名称一栏
    const toggleShopField = () => {
        const isHome = $('#f_mealScene').value === '在家做';
        $('#f_shopNameWrap').classList.toggle('hidden', isHome);
    };
    $('#f_mealScene').onchange = toggleShopField;
    toggleShopField();

    // 渲染标签选择器
    const renderTagSelector = () => {
        const tagColorMap = Object.fromEntries(allTags.map(t => [t.name, t.colorHex || '#10b981']));
        const selBox = $('#f_tags_selected');
        if (!selectedTags.length) {
            selBox.innerHTML = `<span class="text-xs text-gray-400">未选择标签，点击下方标签即可添加</span>`;
        } else {
            selBox.innerHTML = selectedTags.map(name => {
                const color = tagColorMap[name] || '#6b7280';
                return `
                <span class="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full border"
                      style="background:${color}18;color:${color};border-color:${color}40">
                    <span class="w-2 h-2 rounded-full shrink-0" style="background:${color}"></span>
                    <span>${escAttr(name)}</span>
                    <button type="button" data-rm-dtag="${escAttr(name)}" class="hover:opacity-70 leading-none ml-0.5 text-sm">×</button>
                </span>`;
            }).join('');
        }

        // 按分类分组展示
        const catMap = { 0: '未分类' };
        categories.forEach(c => { catMap[c.id] = c.name; });
        const groups = {};
        allTags.forEach(t => {
            const key = t.categoryId ?? 0;
            (groups[key] = groups[key] || []).push(t);
        });
        const sortedCatIds = [...categories]
            .sort((a,b) => (a.sortOrder||0) - (b.sortOrder||0) || a.id - b.id)
            .map(c => c.id);
        if (groups[0] && !sortedCatIds.includes(0)) sortedCatIds.push(0);
        Object.keys(groups).forEach(k => {
            const cid = parseInt(k);
            if (!sortedCatIds.includes(cid)) sortedCatIds.push(cid);
        });

        const picker = $('#f_tags_picker');
        const sections = sortedCatIds.map(catId => {
            const list = groups[catId] || [];
            if (!list.length) return '';
            const catName = catMap[catId] || `分类 #${catId}`;
            return `
            <div>
                <div class="text-[11px] font-medium text-gray-400 mb-1.5">${escAttr(catName)}</div>
                <div class="flex flex-wrap gap-1.5">
                    ${list.map(t => {
                        const active = selectedTags.includes(t.name);
                        const color = t.colorHex || '#10b981';
                        return `
                        <button type="button" data-pick-dtag="${escAttr(t.name)}"
                            class="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full border transition ${active ? 'font-medium shadow-sm' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}"
                            style="${active ? `background:${color}1f;color:${color};border-color:${color}` : ''}">
                            <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${color}"></span>
                            <span>${escAttr(t.name)}</span>
                            ${active ? '<span class="text-[10px]">✓</span>' : ''}
                        </button>`;
                    }).join('')}
                </div>
            </div>`;
        }).filter(Boolean);

        picker.innerHTML = sections.length
            ? sections.join('')
            : `<div class="text-xs text-gray-400 text-center py-2">标签库暂无标签，请在下方快速新建或前往「标签管理」添加</div>`;

        $$('[data-rm-dtag]').forEach(btn => {
            btn.onclick = () => {
                const name = btn.dataset.rmDtag;
                selectedTags = selectedTags.filter(x => x !== name);
                renderTagSelector();
            };
        });
        $$('[data-pick-dtag]').forEach(btn => {
            btn.onclick = () => {
                const name = btn.dataset.pickDtag;
                if (selectedTags.includes(name)) selectedTags = selectedTags.filter(x => x !== name);
                else selectedTags.push(name);
                renderTagSelector();
            };
        });
    };
    renderTagSelector();

    // 快速新建标签并同步写入 /api/diet/tags
    const quickAddTag = async () => {
        const inp = $('#f_newTagName');
        const name = inp.value.trim();
        if (!name) return;
        const existing = allTags.find(t => t.name === name);
        if (existing) {
            if (!selectedTags.includes(existing.name)) selectedTags.push(existing.name);
            inp.value = '';
            renderTagSelector();
            return;
        }
        const catId = parseInt($('#f_newTagCat').value) || 0;
        const palette = ['#4C7C6B', '#E8A33D', '#8BB174', '#E46B4E', '#9B7EBD', '#D98E5A', '#D46A8C', '#A97C50'];
        const colorHex = palette[allTags.length % palette.length];
        const newTag = { id: Date.now(), name, colorHex, categoryId: catId };
        try {
            await api('POST', '/api/diet/tags/' + newTag.id, newTag);
            allTags.push(newTag);
            if (!selectedTags.includes(name)) selectedTags.push(name);
            inp.value = '';
            renderTagSelector();
        } catch (err) {
            alert('新建标签失败：' + err.message);
        }
    };
    $('#f_newTagAdd').onclick = quickAddTag;
    $('#f_newTagName').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); quickAddTag(); }
    });

    // 渲染图片预览
    const renderImgs = () => {
        $('#f_imgs').innerHTML = imagePaths.map((p,idx) => `
            <div class="relative group" style="width:72px;height:72px;">
                <img src="${mediaUrl(p)}" class="w-full h-full object-cover rounded-lg border" loading="lazy">
                <button data-idx="${idx}" class="_fdel absolute -top-1 -right-1 w-5 h-5 bg-red-500 text-white rounded-full text-xs flex items-center justify-center opacity-0 group-hover:opacity-100">×</button>
            </div>`).join('');
        document.querySelectorAll('#f_imgs ._fdel').forEach(btn => {
            btn.onclick = () => { imagePaths.splice(Number(btn.dataset.idx),1); renderImgs(); };
        });
    };
    renderImgs();

    $('#f_file').onchange = async (e) => {
        $('#f_uploading').classList.remove('hidden');
        const paths = await uploadMediaFiles(e.target.files);
        imagePaths.push(...paths);
        e.target.value = '';
        $('#f_uploading').classList.add('hidden');
        renderImgs();
    };

    $('#f_save').onclick = async () => {
        const title = $('#f_title').value.trim();
        const mealScene = $('#f_mealScene').value;
        const body = {
            id: isEdit ? parseInt(id) : Date.now(),
            timestamp: r?.timestamp || Date.now(),
            title, mealType: $('#f_mealType').value, mealScene,
            shopName: mealScene === '在家做' ? '' : $('#f_shopName').value.trim(),
            tags: selectedTags.join('\n'),
            description: $('#f_desc').value.trim(), notes: $('#f_notes').value.trim(),
            imageUris: imagePaths.join('\n'),
            videoUris: r?.videoUris || '',  // 视频暂不做前端编辑，保留旧值
            dishes: r?.dishes || '',        // dishes 暂不做前端编辑，保留旧值
        };
        await api(isEdit?'PUT':'POST', '/api/diet/records/'+body.id, body);
        location.hash = '#/diet/detail/'+body.id;
    };
}

// ========== 标签管理 ==========
async function renderTags() {
    const [tags, categories] = await Promise.all([
        api('GET','/api/diet/tags'),
        api('GET','/api/diet/categories').catch(() => []),
    ]);
    const view = $('#view');

    // 构建分类 map
    const catMap = {};
    categories.forEach(c => catMap[c.id] = c.name);
    // id=0 归为"未分类"
    catMap[0] = '未分类';

    // 按 categoryId 分组
    const groups = {};
    tags.forEach(t => {
        const key = t.categoryId ?? 0;
        (groups[key] = groups[key] || []).push(t);
    });
    // 分类排序：按 sort_order/id，未分类永远排最后
    const sortedCatIds = categories
        .sort((a,b) => (a.sortOrder||0) - (b.sortOrder||0) || a.id - b.id)
        .map(c => c.id);
    if (groups[0] && !sortedCatIds.includes(0)) sortedCatIds.push(0);
    // 确保所有有 tag 的分类都在
    Object.keys(groups).forEach(k => {
        const id = parseInt(k);
        if (!sortedCatIds.includes(id)) sortedCatIds.push(id);
    });

    view.innerHTML = `
    <div class="flex items-center justify-between mb-6">
        <h1 class="text-2xl font-bold">🏷️ 标签管理</h1>
        <button id="_addTag" class="px-4 py-2 bg-primary text-white rounded-lg hover:opacity-90">+ 新增标签</button>
    </div>
    <div class="space-y-6">
        ${sortedCatIds.map(catId => {
            const list = groups[catId] || [];
            const catName = catMap[catId] || `分类 #${catId}`;
            if (list.length === 0 && catId !== 0) return '';
            return `
            <div>
                <div class="flex items-center justify-between mb-2">
                    <div class="text-sm font-semibold text-gray-500">${catName} <span class="text-gray-300">· ${list.length}</span></div>
                </div>
                <div class="bg-white rounded-xl border border-gray-100 p-4">
                    ${list.length === 0 ? '<div class="text-center text-gray-300 py-4 text-sm">暂无标签</div>' : `
                    <div class="flex flex-wrap gap-2">
                        ${list.map(t => `
                        <div class="flex items-center gap-2 border border-gray-100 rounded-full pl-3 pr-1 py-1 group hover:bg-gray-50 transition">
                            <div class="w-4 h-4 rounded-full" style="background:${t.colorHex}"></div>
                            <span class="text-sm font-medium text-gray-700">${t.name}</span>
                            <button data-tedit="${t.id}" class="opacity-0 group-hover:opacity-100 text-xs text-gray-400 hover:text-gray-600 px-1">编辑</button>
                            <button data-tdel="${t.id}" class="opacity-0 group-hover:opacity-100 text-xs text-red-400 hover:text-red-600 px-1">删除</button>
                        </div>
                        `).join('')}
                    </div>`}
                </div>
            </div>`;
        }).join('')}
    </div>
    ${tags.length === 0 ? '<div class="text-center text-gray-400 py-10">暂无标签</div>' : ''}
    `;

    $('#_addTag').onclick = () => tagForm(null, categories);
    $$('[data-tedit]').forEach(b => b.onclick = () => {
        const t = tags.find(x => x.id === parseInt(b.dataset.tedit));
        tagForm(t, categories);
    });
    $$('[data-tdel]').forEach(b => b.onclick = async () => {
        if (!(await confirmDialog('删除此标签？','删除',true))) return;
        await api('DELETE','/api/diet/tags/'+b.dataset.tdel);
        route();
    });
}

async function tagForm(tag, categories) {
    const root = $('#modalRoot');
    const cats = categories || await api('GET','/api/diet/categories').catch(() => []);
    const selectedCat = tag?.categoryId ?? 0;
    root.innerHTML = `
    <div class="modal-backdrop fixed inset-0 z-50 flex items-center justify-center" onclick="if(event.target===this)this.remove()">
        <div class="bg-white rounded-xl shadow-xl w-96 p-5">
            <h3 class="font-bold text-lg mb-4">${tag?'编辑':'新增'}标签</h3>
            <div class="space-y-3">
                <div>
                    <label class="text-xs text-gray-500">名称</label>
                    <input id="tm_name" value="${tag?.name||''}" class="w-full mt-1 px-3 py-2 border rounded-lg">
                </div>
                <div>
                    <label class="text-xs text-gray-500">颜色</label>
                    <div class="flex items-center gap-2 mt-1">
                        <input id="tm_color" type="color" value="${tag?.colorHex||'#FF9800'}" class="w-12 h-10 border rounded">
                        <input id="tm_color_txt" value="${tag?.colorHex||'#FF9800'}" class="flex-1 px-3 py-2 border rounded-lg text-sm" oninput="document.getElementById('tm_color').value=this.value">
                    </div>
                </div>
                <div>
                    <label class="text-xs text-gray-500">分类</label>
                    <select id="tm_cat" class="w-full mt-1 px-3 py-2 border rounded-lg">
                        <option value="0" ${selectedCat===0?'selected':''}>未分类</option>
                        ${cats.map(c => `<option value="${c.id}" ${selectedCat===c.id?'selected':''}>${c.name}</option>`).join('')}
                    </select>
                </div>
            </div>
            <div class="flex justify-end gap-2 mt-5">
                <button onclick="this.closest('.modal-backdrop').remove()" class="px-3 py-1.5 border rounded-lg">取消</button>
                <button id="tm_ok" class="px-3 py-1.5 bg-primary text-white rounded-lg">保存</button>
            </div>
        </div>
    </div>`;
    // 颜色双向联动
    $('#tm_color').oninput = () => { $('#tm_color_txt').value = $('#tm_color').value; };
    $('#tm_ok').onclick = async () => {
        const name = $('#tm_name').value.trim();
        if (!name) return;
        const body = {
            id: tag?.id || Date.now(),
            name,
            colorHex: $('#tm_color').value,
            categoryId: parseInt($('#tm_cat').value),
        };
        await api(tag?'PUT':'POST', '/api/diet/tags/'+body.id, body);
        root.innerHTML = '';
        route();
    };
}

// ========== 商家管理 ==========
async function renderShops() {
    const shops = await api('GET','/api/diet/shops');
    const view = $('#view');
    view.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div class="flex items-center gap-3">
            <h1 class="text-2xl font-bold">🏪 商家管理</h1>
            <span class="text-xs px-2.5 py-1 rounded-full bg-gray-100 text-gray-500">共 ${shops.length} 家</span>
        </div>
        <button id="_addShop" class="px-4 py-2 bg-primary text-white rounded-lg hover:opacity-90 cursor-pointer">+ 新增商家</button>
    </div>
    ${shops.length === 0 ? '<div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-12 text-center text-gray-400">暂无商家</div>' : `
    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3">
        ${shops.map(s => {
            const coverUrl = primaryImage(s.imageUris || '');
            return `
            <div class="shop-card group bg-white rounded-xl shadow-sm border border-gray-100 hover:border-emerald-300 hover:shadow-md transition overflow-hidden cursor-pointer flex flex-col" data-id="${s.id}" title="查看该商家的饮食记录">
                <div class="relative h-24 bg-gradient-to-br from-emerald-50 via-teal-50 to-gray-50 overflow-hidden shrink-0">
                    ${coverUrl
                        ? `<img src="${coverUrl}" class="w-full h-full object-cover group-hover:scale-105 transition duration-300" loading="lazy">`
                        : `<div class="w-full h-full flex items-center justify-center text-2xl text-emerald-300/80">🏪</div>`
                    }
                    <div class="absolute top-1.5 left-1.5">
                        <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-white/90 backdrop-blur text-emerald-700 shadow-sm">去过 ${s.visitCount} 次</span>
                    </div>
                    <div class="absolute top-1.5 right-1.5 flex gap-1 opacity-0 group-hover:opacity-100 transition">
                        <button data-sedit="${s.id}" class="w-6 h-6 rounded-full bg-white/90 backdrop-blur text-gray-600 hover:text-emerald-600 shadow-sm flex items-center justify-center text-[11px] cursor-pointer" title="编辑">✏️</button>
                        <button data-sdel="${s.id}" class="w-6 h-6 rounded-full bg-white/90 backdrop-blur text-gray-600 hover:text-red-500 shadow-sm flex items-center justify-center text-[11px] cursor-pointer" title="删除">🗑️</button>
                    </div>
                </div>
                <div class="px-3 py-2 flex-1 flex flex-col justify-between">
                    <div>
                        <div class="flex items-center justify-between gap-1">
                            <div class="font-semibold text-gray-800 text-sm truncate">${s.name}</div>
                            <span class="text-xs text-gray-300 group-hover:text-emerald-600 group-hover:translate-x-0.5 transition shrink-0">→</span>
                        </div>
                        ${s.branch ? `<div class="text-[11px] text-emerald-600 mt-0.5 truncate">🏬 ${s.branch}</div>` : ''}
                        ${s.address ? `<div class="text-[11px] text-gray-400 mt-0.5 line-clamp-1">📍 ${s.address}</div>` : ''}
                        ${s.note ? `<div class="text-[11px] text-gray-500 mt-0.5 line-clamp-1">📝 ${s.note}</div>` : ''}
                    </div>
                </div>
            </div>`;
        }).join('')}
    </div>`}`;
    $('#_addShop').onclick = () => openShopForm(null, renderShops);
    // 点击商家 → 该商家的饮食记录
    $$('.shop-card').forEach(el => {
        el.onclick = (e) => {
            if (e.target.closest('[data-sedit],[data-sdel]')) return;
            location.hash = '#/diet/shop/' + el.dataset.id;
        };
    });
    $$('[data-sedit]').forEach(b => b.onclick = async () => {
        const s = shops.find(x => String(x.id) === String(b.dataset.sedit));
        if (s) openShopForm(s, renderShops);
    });
    $$('[data-sdel]').forEach(b => b.onclick = async () => {
        if (!(await confirmDialog('删除此商家？','删除',true))) return;
        await api('DELETE','/api/diet/shops/'+b.dataset.sdel);
        renderShops();
    });
}

// ========== 商家表单 ==========
function openShopForm(existing, refresh) {
    const isEdit = !!existing;
    const s = existing || { name:'', branch:'', address:'', note:'', imageUris:'', visitCount:0 };
    const imagePaths = String(s.imageUris || '').split('\n').filter(p=>p.trim());
    const root = $('#modalRoot');
    root.innerHTML = `
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" id="_sf">
        <div class="bg-white rounded-2xl w-full max-w-md p-5">
            <h3 class="text-lg font-bold mb-4">${isEdit ? '编辑商家' : '新增商家'}</h3>
            <div class="space-y-3">
                <div>
                    <label class="text-xs text-gray-500">商家名称 *</label>
                    <input id="_sf_name" value="${s.name||''}" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm focus:border-emerald-500 focus:outline-none" placeholder="如：老王面馆">
                </div>
                <div>
                    <label class="text-xs text-gray-500">分店（可选）</label>
                    <input id="_sf_branch" value="${s.branch||''}" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm focus:border-emerald-500 focus:outline-none" placeholder="如：朝阳店、望京店">
                </div>
                <div>
                    <label class="text-xs text-gray-500">备注（可选）</label>
                    <input id="_sf_note" value="${s.note||''}" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm" placeholder="招牌菜、偏好…">
                </div>
                <div>
                    <label class="text-xs text-gray-500">地址（可选）</label>
                    <input id="_sf_addr" value="${s.address||''}" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm" placeholder="详细地址">
                </div>
                <div>
                    <label class="text-xs text-gray-500">图片（门头 / 小票，可多张）</label>
                    <div class="mt-1 flex items-center gap-3">
                        <label class="px-3 py-1.5 bg-gray-100 rounded-lg text-sm cursor-pointer hover:bg-gray-200">+ 选择图片
                            <input id="_sf_file" type="file" accept="image/*" multiple class="hidden">
                        </label>
                        <span id="_sf_uploading" class="text-xs text-gray-400 hidden">上传中…</span>
                    </div>
                    <div id="_sf_imgs" class="mt-2 flex flex-wrap gap-2"></div>
                </div>
            </div>
            <div class="flex gap-2 mt-5">
                <button id="_sf_cancel" class="flex-1 px-4 py-2 border rounded-lg text-sm">取消</button>
                <button id="_sf_save" class="flex-1 px-4 py-2 bg-emerald-500 text-white rounded-lg text-sm font-medium">保存</button>
            </div>
        </div>
    </div>`;
    const close = () => root.innerHTML = '';
    const renderImgs = () => {
        $('#_sf_imgs').innerHTML = imagePaths.map((p,idx) => `
            <div class="relative group" style="width:72px;height:72px;">
                <img src="${mediaUrl(p)}" class="w-full h-full object-cover rounded-lg border" loading="lazy">
                <button data-idx="${idx}" class="_sf_del absolute -top-1 -right-1 w-5 h-5 bg-red-500 text-white rounded-full text-xs flex items-center justify-center opacity-0 group-hover:opacity-100">×</button>
            </div>`).join('');
        document.querySelectorAll('#_sf_imgs ._sf_del').forEach(btn => {
            btn.onclick = () => { imagePaths.splice(Number(btn.dataset.idx),1); renderImgs(); };
        });
    };
    renderImgs();
    $('#_sf_file').onchange = async (e) => {
        $('#_sf_uploading').classList.remove('hidden');
        const paths = await uploadMediaFiles(e.target.files);
        imagePaths.push(...paths);
        e.target.value = '';
        $('#_sf_uploading').classList.add('hidden');
        renderImgs();
    };
    $('#_sf_cancel').onclick = close;
    $('#_sf_save').onclick = async () => {
        const name = $('#_sf_name').value.trim();
        if (!name) { alert('请输入名称'); return; }
        const body = {
            id: isEdit ? s.id : Date.now(),
            name,
            branch: $('#_sf_branch').value.trim(),
            address: $('#_sf_addr').value.trim(),
            note: $('#_sf_note').value.trim(),
            imageUris: imagePaths.join('\n'),
            visitCount: s.visitCount || 0,
            createdAt: s.createdAt || Math.floor(Date.now()/1000),
        };
        await api(isEdit ? 'PUT' : 'POST', '/api/diet/shops/'+body.id, body);
        close(); refresh();
    };
}

// ========== 菜谱管理 ==========
async function renderRecipes() {
    const list = await api('GET','/api/diet/recipes');
    const view = $('#view');
    view.innerHTML = `
    <div class="mb-6">
        <h1 class="text-2xl font-bold">🍳 菜谱管理</h1>
        <p class="text-gray-500 text-sm mt-1">共 ${list.length} 个菜谱</p>
    </div>
    <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
        ${list.length === 0 ? '<div class="text-center text-gray-400 py-10">暂无菜谱</div>' : `
        <div class="grid grid-cols-2 md:grid-cols-4 gap-3">
            ${list.map(r => `
            <a href="#/diet/recipes/${r.id}" class="block border border-gray-100 rounded-lg p-4 hover:shadow-sm transition">
                <div class="text-2xl mb-1">🍲</div>
                <div class="font-medium">${r.name}</div>
            </a>`).join('')}
        </div>`}
    </div>`;
    // 菜谱详情（简化版：点击后直接 GET 详情，弹窗显示）
    $$('a[href^="#/diet/recipes/"]').forEach(a => a.onclick = async (e) => {
        e.preventDefault();
        const id = a.getAttribute('href').split('/').pop();
        const r = await api('GET','/api/diet/recipes/'+id);
        alert(`【${r.name}】\n\n${r.description||''}\n\n步骤:\n${r.steps||''}\n\n备注:\n${r.notes||''}`);
    });
}

// ========== 食材管理 ==========
const INGREDIENT_CATEGORIES = ['蔬菜','肉类','蛋奶','主食','调料','水产','水果','零食','饮料','日用','其他'];
const INGREDIENT_UNITS = ['g','kg','个','份','ml','L','包','瓶','袋','盒','只'];

// ========== 图片相关 Helper ==========
// mediaUrl 定义在文件顶部（自动兼容完整 URL、/api/ 前缀与相对存储路径）
function primaryImage(uris) {
    if (!uris) return '';
    const first = String(uris).split('\n').find(s => s.trim());
    return first ? mediaUrl(first) : '';
}
async function uploadMediaFiles(fileList) {
    const results = [];
    for (const f of fileList) {
        const fd = new FormData();
        fd.append('file', f);
        try {
            const res = await fetch('/api/diet/media/upload', { method: 'POST', body: fd });
            if (res.ok) {
                const arr = await res.json();
                arr.forEach(r => results.push(r.path));
            }
        } catch (_) {}
    }
    return results;
}
function imageThumbHtml(uris, className='', size=60) {
    const url = primaryImage(uris);
    if (!url) return '';
    return `<img src="${url}" class="${className}" style="width:${size}px;height:${size}px;object-fit:cover;border-radius:8px;" loading="lazy">`;
}
function imagePreviewList(uris, namePrefix) {
    if (!uris) return '';
    return String(uris).split('\n').filter(s=>s.trim()).map((p,i) => `
        <div class="relative group" style="width:72px;height:72px;">
            <img src="${mediaUrl(p)}" class="w-full h-full object-cover rounded-lg border" loading="lazy">
            <button data-del="${namePrefix}_img_${i}" class="absolute -top-1 -right-1 w-5 h-5 bg-red-500 text-white rounded-full text-xs flex items-center justify-center opacity-0 group-hover:opacity-100 hover:opacity-100">×</button>
        </div>`).join('');
}

let _ingActiveTab = (() => { try { return localStorage.getItem('homeserver_ing_tab') || 'pur'; } catch (_) { return 'pur'; } })();
let _ingFilter = 'all'; // 'all' | 'refrigerated' | 'frozen' | 'overdue'
const ING_REMINDER_PRESETS = [0, 7, 15, 30];

function ingDaysSinceUpdate(ing) {
    const ts = Number(ing && ing.lastUpdatedAt || 0);
    if (!ts) return null;
    return Math.max(0, Math.floor((Date.now() - ts) / 86400000));
}

function ingIsOverdue(ing) {
    const cycle = Number(ing && ing.reminderDays || 0);
    if (cycle <= 0) return false;
    const days = ingDaysSinceUpdate(ing);
    if (days === null) return true;
    return days >= cycle;
}

function ingDaysToExpiry(ing) {
    const ts = Number(ing && ing.expiresAt || 0);
    if (!ts) return null;
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const expDay = new Date(ts);
    expDay.setHours(0, 0, 0, 0);
    return Math.round((expDay.getTime() - todayStart.getTime()) / 86400000);
}

function ingIsExpiringSoon(ing, warnDays = 7) {
    const left = ingDaysToExpiry(ing);
    return left !== null && left <= warnDays;
}

function ingNeedsAttention(ing) {
    return ingIsOverdue(ing) || ingIsExpiringSoon(ing, 7);
}

function ingExpiryBadge(ing) {
    const left = ingDaysToExpiry(ing);
    if (left === null) return '';
    if (left < 0) {
        return `<span class="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-rose-100 text-rose-600">⚠️ 已过期 ${-left}天</span>`;
    }
    if (left === 0) {
        return '<span class="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-rose-100 text-rose-600">⚠️ 今天过期</span>';
    }
    if (left <= 7) {
        return `<span class="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-100 text-amber-700">⏳ 剩 ${left}天过期</span>`;
    }
    return `<span class="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] bg-gray-100 text-gray-500">📅 ${ingFmtDate(ing.expiresAt)}</span>`;
}

function ingTsToDateInput(ts) {
    if (!ts) return '';
    const d = new Date(Number(ts));
    if (isNaN(d.getTime())) return '';
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function ingDateInputToTs(str) {
    if (!str) return 0;
    const d = new Date(str + 'T12:00:00');
    return isNaN(d.getTime()) ? 0 : d.getTime();
}

// 按日历月顺延（如 生产日期 2026-06-30 + 18个月 → 2027-12-30，月末自动截断不跨月）
function ingAddMonthsTs(baseDateStr, months) {
    const m = parseInt(months, 10);
    if (!m || m < 1) return 0;
    const base = baseDateStr ? new Date(baseDateStr + 'T12:00:00') : new Date();
    if (isNaN(base.getTime())) return 0;
    const origDay = base.getDate();
    const target = new Date(base.getFullYear(), base.getMonth() + m, 1, 12, 0, 0);
    const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    target.setDate(Math.min(origDay, lastDay));
    return target.getTime();
}

function ingStorageBadge(storageType) {
    if (storageType === 'refrigerated') {
        return '<span class="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-sky-50 text-sky-600 border border-sky-200">❄️ 冷藏</span>';
    }
    if (storageType === 'frozen') {
        return '<span class="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-indigo-50 text-indigo-600 border border-indigo-200">🧊 冷冻</span>';
    }
    return '';
}

function ingFmtDate(ts) {
    if (!ts) return '未记录';
    const d = new Date(Number(ts));
    if (isNaN(d.getTime())) return '未记录';
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function ingFmtQty(v) {
    const n = Number(v);
    if (!isFinite(n) || n < 0) return '';
    return n % 1 === 0 ? String(n) : String(Number(n.toFixed(2)));
}

// 仪表盘首页「库存消耗提醒」视图卡片（合并：保质期过期/7天临期 + 超更新周期未更新）
function renderIngredientReminderCard(ingredients) {
    const tracked = (ingredients || []).filter(i => Number(i.reminderDays || 0) > 0 || Number(i.expiresAt || 0) > 0);
    if (!tracked.length) return '';

    const alerts = tracked
        .filter(ingNeedsAttention)
        .sort((a, b) => {
            const ea = ingDaysToExpiry(a);
            const eb = ingDaysToExpiry(b);
            const expA = ea !== null && ea <= 7 ? ea : 9999;
            const expB = eb !== null && eb <= 7 ? eb : 9999;
            if (expA !== expB) return expA - expB; // 已过期/越临期越靠前
            const da = (ingDaysSinceUpdate(a) ?? 9999) - Number(a.reminderDays || 0);
            const db = (ingDaysSinceUpdate(b) ?? 9999) - Number(b.reminderDays || 0);
            return db - da;
        });

    if (!alerts.length) {
        return `
        <div class="bg-white rounded-2xl border border-emerald-100 p-4 shadow-sm flex items-center justify-between gap-2">
            <div class="flex items-center gap-2.5 min-w-0">
                <span class="w-8 h-8 rounded-xl bg-emerald-50 flex items-center justify-center text-base shrink-0">🥬</span>
                <div class="min-w-0">
                    <div class="text-sm font-semibold text-gray-800">库存消耗与保质期提醒</div>
                    <div class="text-xs text-emerald-600 truncate">已跟踪 ${tracked.length} 种食材，均未临期且在周期内</div>
                </div>
            </div>
            <a href="#/diet/ingredients" data-from-dashboard="diet" class="text-xs text-gray-400 hover:text-emerald-600 shrink-0">查看 →</a>
        </div>`;
    }

    return `
    <div class="bg-gradient-to-br from-rose-50/90 via-amber-50/75 to-white/90 backdrop-blur-md rounded-3xl border border-rose-200/80 p-4 shadow-sm">
        <div class="flex items-center justify-between gap-2 mb-3">
            <div class="flex items-center gap-2">
                <span class="w-8 h-8 rounded-xl bg-rose-100 flex items-center justify-center text-base">⏰</span>
                <div>
                    <div class="text-sm font-bold text-gray-800 flex items-center gap-1.5">
                        <span>库存消耗提醒</span>
                        <span class="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-rose-500 text-white">${alerts.length}</span>
                    </div>
                    <div class="text-[11px] text-rose-600/90">临期/过期或超期未更新，注意尽快消耗</div>
                </div>
            </div>
            <a href="#/diet/ingredients" data-from-dashboard="diet" class="text-xs text-rose-600 hover:underline shrink-0">管理 →</a>
        </div>
        <div class="space-y-2">
            ${alerts.slice(0, 8).map(ing => {
                const days = ingDaysSinceUpdate(ing);
                const overdue = ingIsOverdue(ing);
                const expLeft = ingDaysToExpiry(ing);
                const hasQty = Number(ing.stockQty) >= 0;
                const reasons = [];
                if (expLeft !== null && expLeft <= 7) {
                    reasons.push(expLeft < 0 ? `已过期 ${-expLeft} 天` : expLeft === 0 ? '今天过期' : `保质期剩 ${expLeft} 天`);
                }
                if (overdue) {
                    reasons.push(`${days === null ? '从未更新' : `已 ${days} 天未更新`}（周期 ${ing.reminderDays} 天）`);
                }
                return `
                <div class="bg-white/90 rounded-xl border border-rose-100 px-3 py-2.5 flex items-center justify-between gap-2">
                    <a href="#/diet/ingredients" data-from-dashboard="diet" class="min-w-0 flex-1">
                        <div class="flex items-center gap-1.5 flex-wrap">
                            <span class="text-sm font-semibold text-gray-800 truncate">${escTopic(ing.name)}</span>
                            ${ingStorageBadge(ing.storageType)}
                            ${ingExpiryBadge(ing)}
                            ${hasQty ? `<span class="text-[11px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">余 ${ingFmtQty(ing.stockQty)} ${escTopic(ing.defaultUnit || '')}</span>` : ''}
                        </div>
                        <div class="text-[11px] text-rose-500 mt-0.5">${reasons.join(' · ')}</div>
                    </a>
                    <div class="flex items-center gap-1 shrink-0">
                        ${hasQty ? `<button type="button" data-dash-ing-update="${ing.id}" data-dash-ing-delta="-1" title="数量 -1 并记录今日更新" class="px-2 py-1 text-xs rounded-lg bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100 font-semibold">-1</button>` : ''}
                        <button type="button" data-dash-ing-update="${ing.id}" title="记录今日已更新/消耗" class="px-2.5 py-1 text-xs rounded-lg bg-emerald-500 text-white hover:bg-emerald-600 font-medium">更新</button>
                    </div>
                </div>`;
            }).join('')}
            ${alerts.length > 8 ? `<div class="text-center text-xs text-gray-400 pt-1">还有 ${alerts.length - 8} 项提醒，点击右上角查看全部</div>` : ''}
        </div>
    </div>`;
}

function groupBy(arr, keyOrFn) {
    const map = {};
    (arr || []).forEach(item => {
        const k = typeof keyOrFn === 'function' ? keyOrFn(item) : (item && item[keyOrFn] ? item[keyOrFn] : '其他');
        if (!map[k]) map[k] = [];
        map[k].push(item);
    });
    return Object.entries(map);
}

async function renderIngredients() {
    const view = $('#view');
    const [ingredients, purchases, shopping] = await Promise.all([
        api('GET','/api/diet/ingredients').catch(() => []),
        api('GET','/api/diet/purchases').catch(() => []),
        api('GET','/api/diet/shopping').catch(() => ({ dishes: [], items: [] })),
    ]);
    view.innerHTML = `
    <div class="mb-5 flex items-center justify-between">
        <div>
            <h1 class="text-2xl font-bold text-gray-800">🥬 库存管理</h1>
            <p class="text-sm text-gray-500 mt-1">食材库 · 采购记录（${ingredients.length} 种食材 · ${purchases.length} 条购买）</p>
        </div>
        <button id="add-ingredient-btn" class="px-4 py-2 bg-emerald-500 text-white rounded-lg hover:bg-emerald-600 text-sm font-medium">+ 新增食材</button>
    </div>

    <!-- Tab 切换 -->
    <div class="flex gap-1 mb-4 bg-gray-100 p-1 rounded-lg w-fit">
        <button id="tab-pur" class="tab-btn px-4 py-1.5 rounded-md text-sm font-medium bg-white text-emerald-600 shadow-sm">采购记录</button>
        <button id="tab-ing" class="tab-btn px-4 py-1.5 rounded-md text-sm font-medium text-gray-500 hover:text-gray-700">库存</button>
        <button id="tab-shop" class="tab-btn px-4 py-1.5 rounded-md text-sm font-medium text-gray-500 hover:text-gray-700">🛒 购物清单</button>
        <button id="tab-set" class="tab-btn px-4 py-1.5 rounded-md text-sm font-medium text-gray-500 hover:text-gray-700">设置</button>
    </div>

    <div id="pane-pur">
        <div class="mb-3 flex justify-end">
            <button id="add-pur-btn" class="px-4 py-2 bg-emerald-500 text-white rounded-lg hover:bg-emerald-600 text-sm font-medium">+ 新增采购</button>
        </div>
        ${purchases.length ? (() => {
            const byDay = new Map();
            purchases.forEach(p => {
                const d = new Date(p.purchaseDate || 0);
                const key = isNaN(d.getTime())
                    ? 'unknown'
                    : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                if (!byDay.has(key)) byDay.set(key, { key, date: d, items: [] });
                byDay.get(key).items.push(p);
            });
            const groups = [...byDay.values()].sort((a, b) => b.key.localeCompare(a.key));
            const curYear = new Date().getFullYear();
            return `
            <div class="space-y-3">
                ${groups.map(g => {
                    const d = g.date;
                    const validD = !isNaN(d.getTime());
                    const dateStr = validD ? d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }) : '--/--';
                    const weekday = validD ? '周' + ['日','一','二','三','四','五','六'][d.getDay()] : '';
                    const yearHint = validD && d.getFullYear() !== curYear ? `${d.getFullYear()}年` : '';
                    const dayTotal = g.items.reduce((s, p) => s + Number(p.totalPrice || 0), 0);
                    return `
                    <div class="bg-white rounded-xl border border-gray-100 hover:border-emerald-300 transition overflow-hidden">
                        <div class="flex flex-col sm:flex-row">
                            <div class="shrink-0 sm:w-28 bg-gray-50/70 sm:border-r border-b sm:border-b-0 border-gray-100 px-4 py-3 flex sm:flex-col items-center sm:justify-center justify-between gap-1 text-center">
                                <div class="flex sm:flex-col items-baseline sm:items-center gap-1.5 sm:gap-0.5">
                                    ${yearHint ? `<div class="text-[11px] text-gray-400">${yearHint}</div>` : ''}
                                    <div class="text-lg font-bold text-gray-700 leading-tight">${dateStr}</div>
                                    <div class="text-xs text-gray-400">${weekday}</div>
                                </div>
                                ${g.items.length > 1 ? `
                                <div class="sm:mt-1.5 flex sm:flex-col items-center gap-1.5 sm:gap-0">
                                    <span class="text-[11px] text-gray-400">${g.items.length} 项</span>
                                    <span class="text-xs font-bold text-emerald-600">合计 ¥${dayTotal.toFixed(2)}</span>
                                </div>` : ''}
                            </div>
                            <div class="flex-1 min-w-0 divide-y divide-gray-100">
                                ${g.items.map(p => `
                                <div class="pur-card group px-4 py-3 flex items-center gap-3 hover:bg-gray-50/60 transition" data-id="${p.id}">
                                    ${imageThumbHtml(p.imageUris||'', 'shrink-0', 48)}
                                    <div class="flex-1 min-w-0">
                                        <div class="font-medium text-gray-800 truncate">${escTopic(p.ingredientName)}</div>
                                        <div class="text-xs text-gray-500 mt-0.5">
                                            ${p.quantity} ${escTopic(p.unit || '')}
                                            ${p.pricePerUnit > 0 ? ` · ¥${p.pricePerUnit}/${escTopic(p.unit || '')}` : ''}
                                            ${p.place ? ` · ${escTopic(p.place)}` : ''}
                                        </div>
                                        ${p.note ? `<div class="text-xs text-gray-400 mt-1 truncate">${escTopic(p.note)}</div>` : ''}
                                    </div>
                                    <div class="shrink-0 text-right">
                                        <div class="font-bold text-emerald-600">¥${Number(p.totalPrice || 0).toFixed(2)}</div>
                                        ${p.expiresDate ? `<div class="text-xs text-amber-500 mt-0.5">保质期 ${new Date(p.expiresDate).toLocaleDateString('zh-CN')}</div>` : ''}
                                    </div>
                                    <div class="flex gap-1 opacity-40 group-hover:opacity-100 transition shrink-0">
                                        <button class="pur-edit-btn text-gray-400 hover:text-emerald-500 p-1" title="编辑">✏️</button>
                                        <button class="pur-del-btn text-gray-400 hover:text-red-500 p-1" title="删除">🗑️</button>
                                    </div>
                                </div>`).join('')}
                            </div>
                        </div>
                    </div>`;
                }).join('')}
            </div>`;
        })() : '<div class="text-center text-gray-400 py-16">还没有采购记录</div>'}
    </div>

    <div id="pane-ing" hidden>
        ${(() => {
            const coldCnt = ingredients.filter(i => i.storageType === 'refrigerated').length;
            const frozenCnt = ingredients.filter(i => i.storageType === 'frozen').length;
            const overdueCnt = ingredients.filter(ingNeedsAttention).length;
            const filteredIngs = ingredients.filter(i => {
                if (_ingFilter === 'refrigerated') return i.storageType === 'refrigerated';
                if (_ingFilter === 'frozen') return i.storageType === 'frozen';
                if (_ingFilter === 'overdue') return ingNeedsAttention(i);
                return true;
            });
            return `
            <div class="flex flex-wrap items-center gap-2 mb-3">
                <button type="button" data-ing-filter="all" class="chip ${_ingFilter === 'all' ? 'chip-active' : 'chip-normal'}">全部 (${ingredients.length})</button>
                <button type="button" data-ing-filter="refrigerated" class="chip ${_ingFilter === 'refrigerated' ? 'chip-active' : 'chip-normal'}">❄️ 冰箱冷藏 (${coldCnt})</button>
                <button type="button" data-ing-filter="frozen" class="chip ${_ingFilter === 'frozen' ? 'chip-active' : 'chip-normal'}">🧊 冰箱冷冻 (${frozenCnt})</button>
                <button type="button" data-ing-filter="overdue" class="chip ${_ingFilter === 'overdue' ? 'chip-active' : 'chip-normal'}">⏰ 临期 / 待更新 (${overdueCnt})</button>
            </div>
            ${filteredIngs.length ? `
            <div class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                ${groupBy(filteredIngs, 'category').map(([cat, list]) => `
                <div class="col-span-full">
                    <h3 class="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2 mt-2">${escTopic(cat)} · ${list.length}</h3>
                </div>
                ${list.map(ing => {
                    const overdue = ingIsOverdue(ing);
                    const attn = ingNeedsAttention(ing);
                    const days = ingDaysSinceUpdate(ing);
                    const hasQty = Number(ing.stockQty) >= 0;
                    return `
                <div class="ing-card bg-white rounded-xl border ${attn ? 'border-rose-300 bg-rose-50/20' : 'border-gray-100'} p-3.5 hover:border-emerald-300 hover:shadow-sm transition cursor-pointer flex gap-3" data-id="${ing.id}">
                    ${imageThumbHtml(ing.imageUris||'', 'shrink-0', 60)}
                    <div class="flex-1 min-w-0">
                        <div class="flex items-start justify-between gap-1">
                            <div class="font-medium text-gray-800 truncate">${escTopic(ing.name)}</div>
                            <div class="flex gap-0.5 shrink-0">
                                <button class="ing-edit-btn text-gray-400 hover:text-emerald-500 p-1 text-xs" title="编辑">✏️</button>
                                <button class="ing-del-btn text-gray-400 hover:text-red-500 p-1 text-xs" title="删除">🗑️</button>
                            </div>
                        </div>
                        <div class="flex flex-wrap items-center gap-1 mt-1">
                            ${ingStorageBadge(ing.storageType)}
                            ${ingExpiryBadge(ing)}
                            ${hasQty ? `<span class="text-[11px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 font-medium">余 ${ingFmtQty(ing.stockQty)} ${escTopic(ing.defaultUnit || '')}</span>` : `<span class="text-[11px] text-gray-400">单位 ${escTopic(ing.defaultUnit || '')}</span>`}
                            ${ing.reminderDays > 0 ? (overdue
                                ? `<span class="text-[10px] px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-600 font-semibold">⏰ 超期 (${days === null ? '未更新' : days + '天'})</span>`
                                : `<span class="text-[10px] px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-500">周期 ${ing.reminderDays}天</span>`) : ''}
                        </div>
                        <div class="text-[11px] text-gray-400 mt-1.5">
                            ${ing.lastUpdatedAt ? `更新于 ${ingFmtDate(ing.lastUpdatedAt)}` : '点击进入详情更新库存'}
                        </div>
                        ${ing.note ? `<div class="text-xs text-gray-500 mt-1 line-clamp-1">${escTopic(ing.note)}</div>` : ''}
                    </div>
                </div>`;
                }).join('')}
                `).join('')}
            </div>
            ` : `<div class="text-center text-gray-400 py-16">${ingredients.length ? '当前筛选下没有食材' : '还没有食材，点右上角 + 新增吧'}</div>`}`;
        })()}
    </div>

    <div id="pane-shop" hidden>
        ${(() => {
            const dishes = shopping?.dishes || [];
            const items = shopping?.items || [];
            const standalone = items.filter(it => !it.dishId || it.dishId === 0);
            const checkedCount = items.filter(it => it.isChecked).length;
            const escShop = (s) => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
            const renderItemRow = (it) => `
                <label class="flex items-center gap-3 py-2 px-2 rounded-lg hover:bg-gray-50 cursor-pointer group">
                    <input type="checkbox" data-shop-toggle="${it.id}" ${it.isChecked ? 'checked' : ''} class="w-4 h-4 accent-emerald-600 rounded cursor-pointer">
                    <span class="flex-1 text-sm ${it.isChecked ? 'line-through text-gray-400' : 'text-gray-800'}">${escShop(it.name)}</span>
                    ${it.amount ? `<span class="text-xs text-gray-400">${escShop(it.amount)}</span>` : ''}
                    <button type="button" data-shop-del-item="${it.id}" class="opacity-0 group-hover:opacity-100 text-xs text-gray-400 hover:text-rose-500 px-1 cursor-pointer" title="删除">✕</button>
                </label>`;
            return `
            <div class="bg-white rounded-2xl border border-gray-100 p-4 mb-4 flex flex-wrap items-center justify-between gap-3">
                <div class="flex flex-wrap items-center gap-2">
                    <button type="button" id="shopAddDishBtn" class="px-4 py-2 bg-emerald-500 hover:bg-emerald-600 text-white rounded-lg text-sm font-medium cursor-pointer">+ 新增菜品</button>
                    <div class="flex items-center gap-1.5">
                        <input id="shopQuickName" type="text" placeholder="添加独立食材/调料（如：生抽、鸡蛋）" class="px-3 py-1.5 border border-gray-200 rounded-lg text-sm w-60 focus:outline-none focus:border-emerald-500">
                        <input id="shopQuickAmt" type="text" placeholder="数量(可选)" class="px-2.5 py-1.5 border border-gray-200 rounded-lg text-sm w-24 focus:outline-none focus:border-emerald-500">
                        <button type="button" id="shopQuickAddBtn" class="px-3 py-1.5 bg-gray-800 hover:bg-gray-900 text-white rounded-lg text-sm cursor-pointer">添加</button>
                    </div>
                </div>
                ${checkedCount > 0 ? `<button type="button" id="shopClearCheckedBtn" class="px-3 py-1.5 text-xs text-rose-600 bg-rose-50 hover:bg-rose-100 rounded-lg cursor-pointer">🧹 清除已勾选 (${checkedCount})</button>` : ''}
            </div>
            ${dishes.length === 0 && standalone.length === 0 ? `
                <div class="bg-white rounded-2xl border border-gray-100 p-12 text-center text-gray-400 text-sm">
                    暂无购物清单，点击上方「+ 新增菜品」或直接添加独立食材/调料
                </div>
            ` : `
                <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    ${dishes.map(d => {
                        const dItems = items.filter(it => it.dishId === d.id);
                        const done = dItems.filter(it => it.isChecked).length;
                        return `
                        <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm flex flex-col justify-between gap-3">
                            <div>
                                <div class="flex items-center justify-between gap-2 pb-2.5 border-b border-gray-100">
                                    <div class="font-bold text-gray-800 flex items-center gap-1.5">
                                        <span>🍽️</span><span>${escShop(d.name)}</span>
                                        ${dItems.length ? `<span class="text-xs font-normal text-gray-400 ml-1">${done}/${dItems.length}</span>` : ''}
                                    </div>
                                    <button type="button" data-shop-del-dish="${d.id}" class="text-xs text-gray-400 hover:text-rose-500 cursor-pointer" title="删除菜品">🗑️</button>
                                </div>
                                <div class="mt-2 divide-y divide-gray-50">
                                    ${dItems.length ? dItems.map(renderItemRow).join('') : '<div class="text-xs text-gray-400 py-3">暂无关联食材，在下方添加</div>'}
                                </div>
                            </div>
                            <div class="flex gap-1.5 pt-2 border-t border-gray-50">
                                <input type="text" data-shop-dish-input="${d.id}" placeholder="添加所需食材/调料..." class="flex-1 px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs focus:outline-none focus:border-emerald-500">
                                <input type="text" data-shop-dish-amt="${d.id}" placeholder="数量" class="w-16 px-2 py-1.5 border border-gray-200 rounded-lg text-xs focus:outline-none focus:border-emerald-500">
                                <button type="button" data-shop-dish-add="${d.id}" class="px-3 py-1.5 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 rounded-lg text-xs font-medium cursor-pointer">+ 添加</button>
                            </div>
                        </div>`;
                    }).join('')}
                    ${standalone.length ? `
                        <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                            <div class="flex items-center justify-between pb-2.5 border-b border-gray-100">
                                <div class="font-bold text-gray-800 flex items-center gap-1.5">
                                    <span>🧺</span><span>独立食材 / 调料</span>
                                    <span class="text-xs font-normal text-gray-400 ml-1">${standalone.filter(x => x.isChecked).length}/${standalone.length}</span>
                                </div>
                            </div>
                            <div class="mt-2 divide-y divide-gray-50">
                                ${standalone.map(renderItemRow).join('')}
                            </div>
                        </div>
                    ` : ''}
                </div>
            `}`;
        })()}
    </div>

    <div id="pane-set" hidden>
        <div class="max-w-lg bg-white rounded-xl border border-gray-100 p-6">
            <h3 class="font-semibold text-gray-700 mb-4">🥬 库存管理设置</h3>
            <p class="text-sm text-gray-400">设置项开发中，敬请期待...</p>
        </div>
    </div>`;

    // Tab 切换
    const activateTab = (active) => {
        _ingActiveTab = active;
        try { localStorage.setItem('homeserver_ing_tab', active); } catch (_) {}
        ['pur','ing','shop','set'].forEach(k => {
            const pane = $(`#pane-${k}`);
            const btn = $(`#tab-${k}`);
            if (!pane || !btn) return;
            if (k === active) {
                pane.hidden = false;
                btn.className = 'tab-btn px-4 py-1.5 rounded-md text-sm font-medium bg-white text-emerald-600 shadow-sm';
            } else {
                pane.hidden = true;
                btn.className = 'tab-btn px-4 py-1.5 rounded-md text-sm font-medium text-gray-500 hover:text-gray-700';
            }
        });
    };
    $('#tab-pur').onclick = () => activateTab('pur');
    $('#tab-ing').onclick = () => activateTab('ing');
    $('#tab-shop').onclick = () => activateTab('shop');
    $('#tab-set').onclick = () => activateTab('set');
    activateTab(_ingActiveTab);

    // 购物清单交互
    $('#shopAddDishBtn')?.addEventListener('click', async () => {
        const name = prompt('请输入菜品名称（如：番茄炒蛋）：');
        if (!name || !name.trim()) return;
        const initialItems = prompt('所需食材/调料（可选，空格或逗号分隔，如：番茄 鸡蛋 盐）：') || '';
        await api('POST', '/api/diet/shopping/dishes', { name: name.trim(), initialItems });
        _ingActiveTab = 'shop';
        renderIngredients();
    });
    const addStandalone = async () => {
        const name = ($('#shopQuickName')?.value || '').trim();
        const amount = ($('#shopQuickAmt')?.value || '').trim();
        if (!name) return;
        await api('POST', '/api/diet/shopping/items', { dishId: 0, name, amount });
        _ingActiveTab = 'shop';
        renderIngredients();
    };
    $('#shopQuickAddBtn')?.addEventListener('click', addStandalone);
    $('#shopQuickName')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') addStandalone(); });
    $('#shopClearCheckedBtn')?.addEventListener('click', async () => {
        await api('POST', '/api/diet/shopping/clear-checked');
        _ingActiveTab = 'shop';
        renderIngredients();
    });
    $$('[data-shop-dish-add]').forEach(btn => {
        const did = Number(btn.dataset.shopDishAdd);
        const inp = $(`[data-shop-dish-input="${did}"]`);
        const amtInp = $(`[data-shop-dish-amt="${did}"]`);
        const submit = async () => {
            const name = (inp?.value || '').trim();
            if (!name) return;
            await api('POST', '/api/diet/shopping/items', { dishId: did, name, amount: (amtInp?.value || '').trim() });
            _ingActiveTab = 'shop';
            renderIngredients();
        };
        btn.addEventListener('click', submit);
        inp?.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    });
    $$('[data-shop-toggle]').forEach(cb => {
        cb.addEventListener('change', async () => {
            await api('PUT', '/api/diet/shopping/items/' + cb.dataset.shopToggle, { isChecked: cb.checked });
            _ingActiveTab = 'shop';
            renderIngredients();
        });
    });
    $$('[data-shop-del-item]').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            e.preventDefault();
            await api('DELETE', '/api/diet/shopping/items/' + btn.dataset.shopDelItem);
            _ingActiveTab = 'shop';
            renderIngredients();
        });
    });
    $$('[data-shop-del-dish]').forEach(btn => {
        btn.addEventListener('click', async () => {
            if (!(await confirmDialog('删除该菜品及其关联清单？', '删除', true))) return;
            await api('DELETE', '/api/diet/shopping/dishes/' + btn.dataset.shopDelDish);
            _ingActiveTab = 'shop';
            renderIngredients();
        });
    });

    // 食材筛选 + 详情 + CRUD
    $$('[data-ing-filter]').forEach(btn => {
        btn.onclick = () => {
            _ingFilter = btn.dataset.ingFilter;
            renderIngredients();
        };
    });
    $('#add-ingredient-btn').onclick = () => openIngredientForm(null, ingredients);
    $$('.ing-card').forEach(card => {
        card.onclick = () => {
            const id = card.dataset.id;
            const ing = ingredients.find(i => String(i.id) === id);
            if (ing) openIngredientDetail(ing, purchases, ingredients);
        };
    });
    $$('.ing-edit-btn').forEach(b => b.onclick = async e => {
        e.stopPropagation();
        const id = b.closest('.ing-card').dataset.id;
        openIngredientForm(ingredients.find(i => String(i.id) === id), ingredients);
    });
    $$('.ing-del-btn').forEach(b => b.onclick = async e => {
        e.stopPropagation();
        const id = b.closest('.ing-card').dataset.id;
        if (!confirm('确定删除这个食材？')) return;
        await api('DELETE', `/api/diet/ingredients/${id}`);
        renderIngredients();
    });

    // 采购 CRUD
    $('#add-pur-btn').onclick = () => openPurchaseForm(null, ingredients);
    $$('.pur-edit-btn').forEach(b => b.onclick = async () => {
        const id = b.closest('.pur-card').dataset.id;
        openPurchaseForm(purchases.find(p => String(p.id) === id), ingredients);
    });
    $$('.pur-del-btn').forEach(b => b.onclick = async () => {
        const id = b.closest('.pur-card').dataset.id;
        if (!confirm('确定删除这条采购记录？')) return;
        await api('DELETE', `/api/diet/purchases/${id}`);
        renderIngredients();
    });
}

// ========== 库存详情页（支持更新数量 -1/+1、更新日期打卡、更新周期 7/15/30天、冰箱冷藏/冷冻勾选） ==========
function openIngredientDetail(ingInit, allPurchases, allIngredients) {
    let ing = { ...ingInit };
    const root = $('#modalRoot');

    const renderModal = () => {
        const imgs = String(ing.imageUris || '').split('\n').map(s => s.trim()).filter(Boolean);
        const hasQty = Number(ing.stockQty) >= 0;
        const days = ingDaysSinceUpdate(ing);
        const overdue = ingIsOverdue(ing);
        const relatedPur = (allPurchases || []).filter(p =>
            (p.ingredientId && Number(p.ingredientId) === Number(ing.id)) ||
            (p.ingredientName && p.ingredientName.trim() === ing.name.trim())
        ).slice(0, 5);

        root.innerHTML = `
        <div class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4 overflow-y-auto" id="_ing_detail_bd">
            <div class="bg-white rounded-2xl shadow-2xl w-full max-w-lg max-h-[92vh] flex flex-col overflow-hidden" onclick="event.stopPropagation()">
                <!-- 头部 -->
                <div class="px-5 py-4 border-b border-gray-100 flex items-center justify-between shrink-0">
                    <div class="min-w-0">
                        <div class="flex items-center gap-2 flex-wrap">
                            <h3 class="text-lg font-bold text-gray-800 truncate">${escTopic(ing.name)}</h3>
                            <span class="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-500">${escTopic(ing.category || '其他')}</span>
                            ${ingStorageBadge(ing.storageType)}
                        </div>
                        <div class="text-xs text-gray-400 mt-0.5">
                            上次更新：${ing.lastUpdatedAt ? `${ingFmtDate(ing.lastUpdatedAt)}（${days === 0 ? '今天' : days + '天前'}）` : '尚未记录'}
                            ${overdue ? `<span class="text-rose-500 font-semibold ml-1">· 已超期，建议尽快消耗</span>` : ''}
                        </div>
                    </div>
                    <button type="button" id="_id_close" class="w-8 h-8 rounded-full hover:bg-gray-100 text-gray-500 text-lg flex items-center justify-center shrink-0">×</button>
                </div>

                <div class="p-5 overflow-y-auto space-y-4 text-sm">
                    <!-- 1. 库存更新区（有明确数量支持 -1/+1/改数；无明确数量点击更新记录今日日期） -->
                    <div class="rounded-2xl border ${overdue ? 'border-rose-200 bg-rose-50/40' : 'border-emerald-200/80 bg-emerald-50/30'} p-4 space-y-3">
                        <div class="flex items-center justify-between gap-2">
                            <div class="font-semibold text-gray-700 text-xs">📦 库存消耗更新</div>
                            <span id="_id_toast" class="text-xs text-emerald-600 font-medium hidden"></span>
                        </div>
                        ${hasQty ? `
                        <div class="flex items-center justify-between gap-3 flex-wrap">
                            <div>
                                <div class="text-xs text-gray-400">当前余量</div>
                                <div class="text-2xl font-black text-gray-800 mt-0.5">${ingFmtQty(ing.stockQty)} <span class="text-sm font-normal text-gray-500">${escTopic(ing.defaultUnit || '')}</span></div>
                            </div>
                            <div class="flex items-center gap-2">
                                <button type="button" id="_id_minus1" class="px-3.5 py-2 rounded-xl bg-amber-500 text-white hover:bg-amber-600 font-bold shadow-sm transition">-1</button>
                                <button type="button" id="_id_plus1" class="px-3 py-2 rounded-xl bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 font-semibold transition">+1</button>
                                <button type="button" id="_id_touch" class="px-3.5 py-2 rounded-xl bg-emerald-500 text-white hover:bg-emerald-600 font-medium shadow-sm transition">✅ 更新</button>
                            </div>
                        </div>
                        <div class="flex items-center gap-2 pt-2 border-t border-gray-200/60">
                            <input id="_id_setqty" type="number" step="0.01" min="0" value="${ingFmtQty(ing.stockQty)}" class="w-28 px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg bg-white" placeholder="直接改数量">
                            <button type="button" id="_id_applyqty" class="px-2.5 py-1.5 text-xs rounded-lg bg-gray-800 text-white hover:bg-gray-700">设置数量并更新</button>
                            <button type="button" id="_id_clearqty" class="text-xs text-gray-400 hover:text-gray-600 ml-auto">改为不计数量</button>
                        </div>` : `
                        <div class="flex items-center justify-between gap-3 flex-wrap">
                            <div class="text-xs text-gray-500">该食材未设置具体数量，点击右侧按钮记录本次更新日期</div>
                            <button type="button" id="_id_touch" class="px-4 py-2 rounded-xl bg-emerald-500 text-white hover:bg-emerald-600 font-medium shadow-sm transition shrink-0">✅ 更新（记录今日）</button>
                        </div>
                        <div class="flex items-center gap-2 pt-2 border-t border-gray-200/60">
                            <input id="_id_setqty" type="number" step="0.01" min="0" placeholder="若想按数量跟踪，输入余量..." class="flex-1 px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg bg-white">
                            <button type="button" id="_id_applyqty" class="px-3 py-1.5 text-xs rounded-lg bg-white border border-gray-200 text-gray-700 hover:bg-gray-100 shrink-0">启用数量跟踪</button>
                        </div>`}
                    </div>

                    <!-- 2. 冰箱冷藏 / 冷冻 快捷勾选 -->
                    <div class="rounded-xl border border-gray-100 bg-gray-50/70 p-3.5">
                        <div class="text-xs font-semibold text-gray-600 mb-2">🧊 存放方式（放入冰箱请勾选，再次点击可取消）</div>
                        <div class="grid grid-cols-2 gap-2.5">
                            <button type="button" data-id-storage="refrigerated" class="px-3 py-2.5 rounded-xl border text-sm font-medium flex items-center justify-center gap-2 transition ${ing.storageType === 'refrigerated' ? 'bg-sky-500 text-white border-sky-500 shadow-sm' : 'bg-white text-gray-600 border-gray-200 hover:border-sky-300'}">
                                <span>❄️</span><span>冰箱冷藏</span>${ing.storageType === 'refrigerated' ? '<span>✓</span>' : ''}
                            </button>
                            <button type="button" data-id-storage="frozen" class="px-3 py-2.5 rounded-xl border text-sm font-medium flex items-center justify-center gap-2 transition ${ing.storageType === 'frozen' ? 'bg-indigo-500 text-white border-indigo-500 shadow-sm' : 'bg-white text-gray-600 border-gray-200 hover:border-indigo-300'}">
                                <span>🧊</span><span>冰箱冷冻</span>${ing.storageType === 'frozen' ? '<span>✓</span>' : ''}
                            </button>
                        </div>
                    </div>

                    <!-- 3. 保质期（支持直接选到期日 OR 生产日期 + 月数如 12/18/24个月） -->
                    <div class="rounded-xl border border-gray-100 bg-gray-50/70 p-3.5 space-y-2.5">
                        <div class="flex items-center justify-between gap-2 flex-wrap">
                            <div class="text-xs font-semibold text-gray-600">📅 保质期（到期前 7 天自动首页提醒）</div>
                            ${ingExpiryBadge(ing)}
                        </div>
                        <div class="inline-flex bg-white p-0.5 rounded-lg border border-gray-200 text-[11px]">
                            <button type="button" data-id-expmode="date" class="px-2.5 py-1 rounded-md font-medium transition bg-emerald-500 text-white">指定到期日</button>
                            <button type="button" data-id-expmode="months" class="px-2.5 py-1 rounded-md font-medium transition text-gray-600">按月数计算 (12/18/24个月)</button>
                        </div>
                        <div id="_id_exp_pane_date" class="space-y-2">
                            <div class="flex items-center gap-2">
                                <input id="_id_exp" type="date" value="${ingTsToDateInput(ing.expiresAt)}" class="flex-1 px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg bg-white">
                                <button type="button" id="_id_apply_exp" class="px-3 py-1.5 text-xs rounded-lg bg-emerald-500 text-white hover:bg-emerald-600 font-medium shrink-0">保存</button>
                                ${ing.expiresAt ? `<button type="button" id="_id_clear_exp" class="px-2.5 py-1.5 text-xs rounded-lg bg-white border border-gray-200 text-gray-500 hover:bg-gray-100 shrink-0">清除</button>` : ''}
                            </div>
                            <div class="flex flex-wrap gap-1.5">
                                ${[7, 15, 30, 90].map(d => `<button type="button" data-id-exp-add="${d}" class="px-2 py-0.5 text-[11px] rounded-full bg-white border border-gray-200 text-gray-600 hover:border-emerald-400">+${d}天</button>`).join('')}
                            </div>
                        </div>
                        <div id="_id_exp_pane_months" class="hidden space-y-2">
                            <div class="flex items-center gap-2">
                                <span class="text-[11px] text-gray-500 shrink-0">生产日期</span>
                                <input id="_id_mfg_date" type="date" value="${ingTsToDateInput(Date.now())}" class="flex-1 px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg bg-white">
                            </div>
                            <div class="flex flex-wrap items-center gap-1.5">
                                ${[3, 6, 12, 18, 24, 36].map(m => `<button type="button" data-id-exp-months="${m}" class="px-2.5 py-1 text-xs rounded-lg bg-white border border-gray-200 text-gray-700 hover:border-emerald-400 hover:text-emerald-700 font-medium">${m}个月</button>`).join('')}
                            </div>
                            <div class="flex items-center gap-2">
                                <input id="_id_custom_months" type="number" min="1" max="120" placeholder="自定义月数" class="w-28 px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg bg-white">
                                <span class="text-xs text-gray-400">个月</span>
                                <button type="button" id="_id_apply_months" class="px-3 py-1.5 text-xs rounded-lg bg-emerald-500 text-white hover:bg-emerald-600 font-medium shrink-0">计算并保存</button>
                            </div>
                        </div>
                    </div>

                    <!-- 4. 更新提醒周期（7天 / 15天 / 30天 / 自定义） -->
                    <div class="rounded-xl border border-gray-100 bg-gray-50/70 p-3.5 space-y-2.5">
                        <div class="flex items-center justify-between">
                            <div class="text-xs font-semibold text-gray-600">⏰ 消耗提醒周期（超期未更新将在首页仪表盘提醒）</div>
                        </div>
                        <div class="flex flex-wrap gap-2">
                            ${ING_REMINDER_PRESETS.map(d => {
                                const active = Number(ing.reminderDays || 0) === d;
                                const label = d === 0 ? '不提醒' : `${d} 天`;
                                return `<button type="button" data-id-cycle="${d}" class="px-3 py-1.5 rounded-xl text-xs font-medium border transition ${active ? 'bg-emerald-500 text-white border-emerald-500 shadow-sm' : 'bg-white text-gray-600 border-gray-200 hover:border-emerald-300'}">${label}</button>`;
                            }).join('')}
                            <div class="inline-flex items-center gap-1 ml-auto">
                                <input id="_id_custom_cycle" type="number" min="1" max="365" value="${!ING_REMINDER_PRESETS.includes(Number(ing.reminderDays || 0)) ? ing.reminderDays : ''}" placeholder="自定义天数" class="w-24 px-2 py-1 text-xs border border-gray-200 rounded-lg bg-white">
                                <button type="button" id="_id_apply_cycle" class="px-2 py-1 text-xs rounded-lg bg-white border border-gray-200 hover:bg-gray-100 text-gray-600">应用</button>
                            </div>
                        </div>
                    </div>

                    ${ing.note ? `<div class="text-xs text-gray-600 bg-amber-50/60 border border-amber-100 rounded-xl px-3 py-2">📝 ${escTopic(ing.note)}</div>` : ''}

                    ${imgs.length ? `
                    <div>
                        <div class="text-xs text-gray-400 mb-1.5">📷 图片</div>
                        <div class="flex flex-wrap gap-2">
                            ${imgs.map(p => `<img src="${mediaUrl(p)}" class="w-20 h-20 object-cover rounded-xl border border-gray-200">`).join('')}
                        </div>
                    </div>` : ''}

                    ${relatedPur.length ? `
                    <div>
                        <div class="text-xs text-gray-400 mb-1.5">🛒 最近采购记录</div>
                        <div class="space-y-1.5">
                            ${relatedPur.map(p => `
                            <div class="flex items-center justify-between text-xs bg-gray-50 rounded-lg px-3 py-2">
                                <span class="text-gray-600">${ingFmtDate(p.purchaseDate)} · ${p.quantity} ${escTopic(p.unit || '')}${p.place ? ' · ' + escTopic(p.place) : ''}</span>
                                <span class="font-semibold text-emerald-600">¥${Number(p.totalPrice || 0).toFixed(2)}</span>
                            </div>`).join('')}
                        </div>
                    </div>` : ''}
                </div>

                <!-- 底部操作 -->
                <div class="px-5 py-3.5 border-t border-gray-100 bg-gray-50 flex items-center justify-between shrink-0">
                    <button type="button" id="_id_del" class="px-3 py-1.5 text-xs rounded-lg text-rose-500 hover:bg-rose-50">🗑️ 删除</button>
                    <div class="flex gap-2">
                        <button type="button" id="_id_edit" class="px-4 py-1.5 text-xs rounded-xl border border-gray-200 bg-white text-gray-700 hover:bg-gray-100 font-medium">✏️ 编辑资料</button>
                        <button type="button" id="_id_done" class="px-4 py-1.5 text-xs rounded-xl bg-gray-800 text-white hover:bg-gray-700 font-medium">完成</button>
                    </div>
                </div>
            </div>
        </div>`;

        const showMsg = txt => {
            const el = $('#_id_toast');
            if (!el) return;
            el.textContent = txt;
            el.classList.remove('hidden');
        };
        const doUpdate = async (payload, tip) => {
            try {
                const updated = await api('POST', `/api/diet/ingredients/${ing.id}/update`, payload);
                ing = updated;
                if (window.__dashCache) window.__dashCache.at = 0;
                // 同步回当前列表内存，关闭弹窗后列表立即可见
                const idx = allIngredients.findIndex(x => Number(x.id) === Number(ing.id));
                if (idx >= 0) allIngredients[idx] = updated;
                renderModal();
                showMsg(tip);
            } catch (err) {
                alert('更新失败：' + (err.message || err));
            }
        };

        const closeAndRefresh = () => {
            root.innerHTML = '';
            renderIngredients();
        };
        $('#_ing_detail_bd').onclick = closeAndRefresh;
        $('#_id_close').onclick = closeAndRefresh;
        $('#_id_done').onclick = closeAndRefresh;

        const minusBtn = $('#_id_minus1');
        if (minusBtn) minusBtn.onclick = () => doUpdate({ delta: -1 }, '✅ 数量 -1，已记录今日更新');
        const plusBtn = $('#_id_plus1');
        if (plusBtn) plusBtn.onclick = () => doUpdate({ delta: 1 }, '✅ 数量 +1，已记录今日更新');
        const touchBtn = $('#_id_touch');
        if (touchBtn) touchBtn.onclick = () => doUpdate({ touchTime: true }, '✅ 已记录今日更新日期');
        const applyQtyBtn = $('#_id_applyqty');
        if (applyQtyBtn) {
            applyQtyBtn.onclick = () => {
                const raw = ($('#_id_setqty').value || '').trim();
                if (raw === '') return alert('请输入数量');
                const n = Number(raw);
                if (!isFinite(n) || n < 0) return alert('请输入有效非负数字');
                doUpdate({ stockQty: n, touchTime: true }, '✅ 已更新库存数量');
            };
        }
        const clearQtyBtn = $('#_id_clearqty');
        if (clearQtyBtn) clearQtyBtn.onclick = () => doUpdate({ stockQty: -1, touchTime: false }, '✅ 已切换为不计数量模式');

        $$('[data-id-storage]', root).forEach(btn => {
            btn.onclick = () => {
                const target = btn.dataset.idStorage;
                const next = ing.storageType === target ? '' : target;
                doUpdate({ storageType: next, touchTime: false }, next === 'refrigerated' ? '❄️ 已标记冰箱冷藏' : next === 'frozen' ? '🧊 已标记冰箱冷冻' : '✅ 已取消冰箱标记');
            };
        });

        $$('[data-id-cycle]', root).forEach(btn => {
            btn.onclick = () => {
                const d = Number(btn.dataset.idCycle || 0);
                doUpdate({ reminderDays: d, touchTime: false }, d > 0 ? `⏰ 已设为每 ${d} 天提醒` : '✅ 已关闭提醒');
            };
        });
        const applyCycleBtn = $('#_id_apply_cycle');
        if (applyCycleBtn) {
            applyCycleBtn.onclick = () => {
                const d = parseInt($('#_id_custom_cycle').value || '0', 10);
                if (!d || d < 1) return alert('请输入大于 0 的天数');
                doUpdate({ reminderDays: d, touchTime: false }, `⏰ 已设为每 ${d} 天提醒`);
            };
        }

        const applyExpBtn = $('#_id_apply_exp');
        if (applyExpBtn) {
            applyExpBtn.onclick = () => {
                const ts = ingDateInputToTs($('#_id_exp').value);
                doUpdate({ expiresAt: ts, touchTime: false }, ts ? '📅 已保存保质期' : '✅ 已清除保质期');
            };
        }
        const clearExpBtn = $('#_id_clear_exp');
        if (clearExpBtn) {
            clearExpBtn.onclick = () => doUpdate({ expiresAt: 0, touchTime: false }, '✅ 已清除保质期');
        }
        $$('[data-id-exp-add]', root).forEach(btn => {
            btn.onclick = () => {
                const addDays = Number(btn.dataset.idExpAdd || 0);
                const ts = Date.now() + addDays * 86400000;
                doUpdate({ expiresAt: ts, touchTime: false }, `📅 已设保质期至 ${ingFmtDate(ts)}`);
            };
        });
        $$('[data-id-expmode]', root).forEach(btn => {
            btn.onclick = () => {
                const mode = btn.dataset.idExpmode;
                $$('[data-id-expmode]', root).forEach(b => {
                    b.className = 'px-2.5 py-1 rounded-md font-medium transition ' + (b === btn ? 'bg-emerald-500 text-white' : 'text-gray-600');
                });
                $('#_id_exp_pane_date').classList.toggle('hidden', mode !== 'date');
                $('#_id_exp_pane_months').classList.toggle('hidden', mode !== 'months');
            };
        });
        $$('[data-id-exp-months]', root).forEach(btn => {
            btn.onclick = () => {
                const m = Number(btn.dataset.idExpMonths || 0);
                const mfg = $('#_id_mfg_date').value;
                const ts = ingAddMonthsTs(mfg, m);
                if (ts) doUpdate({ expiresAt: ts, touchTime: false }, `📅 ${m}个月 → 保质期至 ${ingFmtDate(ts)}`);
            };
        });
        const applyMonthsBtn = $('#_id_apply_months');
        if (applyMonthsBtn) {
            applyMonthsBtn.onclick = () => {
                const m = parseInt($('#_id_custom_months').value || '0', 10);
                if (!m || m < 1) return alert('请输入大于 0 的月数');
                const mfg = $('#_id_mfg_date').value;
                const ts = ingAddMonthsTs(mfg, m);
                if (ts) doUpdate({ expiresAt: ts, touchTime: false }, `📅 ${m}个月 → 保质期至 ${ingFmtDate(ts)}`);
            };
        }

        $('#_id_edit').onclick = () => openIngredientForm(ing, allIngredients);
        $('#_id_del').onclick = async () => {
            if (!confirm(`确定删除「${ing.name}」吗？`)) return;
            await api('DELETE', `/api/diet/ingredients/${ing.id}`);
            if (window.__dashCache) window.__dashCache.at = 0;
            closeAndRefresh();
        };
    };

    renderModal();
}

// ========== 食材表单 ==========
function openIngredientForm(existing, allIngredients) {
    const isEdit = !!existing;
    const i = existing || { name:'', category:'其他', defaultUnit:'g', note:'', imageUris:'', stockQty:-1, reminderDays:0, storageType:'', expiresAt:0 };
    const imagePaths = String(i.imageUris || '').split('\n').filter(s=>s.trim());
    let selStorage = i.storageType || '';
    let selReminder = Number(i.reminderDays || 0);
    const root = $('#modalRoot');
    root.innerHTML = `
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 overflow-y-auto" id="_if">
        <div class="bg-white rounded-2xl w-full max-w-md p-5 max-h-[92vh] overflow-y-auto">
            <h3 class="text-lg font-bold mb-4">${isEdit ? '编辑食材' : '新增食材'}</h3>
            <div class="space-y-3">
                <div>
                    <label class="text-xs text-gray-500">名称 *</label>
                    <input id="_if_name" value="${escTopic(i.name)}" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm focus:border-emerald-500 focus:outline-none" placeholder="如：五花肉">
                </div>
                <div class="grid grid-cols-3 gap-2.5">
                    <div>
                        <label class="text-xs text-gray-500">分类</label>
                        <select id="_if_cat" class="w-full mt-1 px-2.5 py-2 border rounded-lg text-sm bg-white">
                            ${INGREDIENT_CATEGORIES.map(c => `<option ${c===i.category?'selected':''}>${c}</option>`).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="text-xs text-gray-500">默认单位</label>
                        <select id="_if_unit" class="w-full mt-1 px-2.5 py-2 border rounded-lg text-sm bg-white">
                            ${INGREDIENT_UNITS.map(u => `<option ${u===i.defaultUnit?'selected':''}>${u}</option>`).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="text-xs text-gray-500">当前数量(可选)</label>
                        <input id="_if_qty" type="number" step="0.01" min="0" value="${Number(i.stockQty) >= 0 ? ingFmtQty(i.stockQty) : ''}" placeholder="不计数量" class="w-full mt-1 px-2.5 py-2 border rounded-lg text-sm">
                    </div>
                </div>
                <div>
                    <label class="text-xs text-gray-500 block mb-1">存放方式（冰箱食物请勾选）</label>
                    <div class="grid grid-cols-2 gap-2">
                        <button type="button" data-if-storage="refrigerated" class="px-3 py-2 rounded-lg border text-xs font-medium transition ${selStorage==='refrigerated' ? 'bg-sky-500 text-white border-sky-500' : 'bg-white text-gray-600 border-gray-200 hover:border-sky-300'}">❄️ 冰箱冷藏</button>
                        <button type="button" data-if-storage="frozen" class="px-3 py-2 rounded-lg border text-xs font-medium transition ${selStorage==='frozen' ? 'bg-indigo-500 text-white border-indigo-500' : 'bg-white text-gray-600 border-gray-200 hover:border-indigo-300'}">🧊 冰箱冷冻</button>
                    </div>
                </div>
                <div class="rounded-xl border border-gray-100 bg-gray-50/70 p-3 space-y-2">
                    <div class="flex items-center justify-between gap-2">
                        <label class="text-xs text-gray-600 font-medium">📅 保质期（可选，临期 7 天内首页提醒）</label>
                        <div class="inline-flex bg-white p-0.5 rounded-lg border border-gray-200 text-[11px]">
                            <button type="button" data-if-expmode="date" class="px-2 py-0.5 rounded font-medium bg-emerald-500 text-white">到期日</button>
                            <button type="button" data-if-expmode="months" class="px-2 py-0.5 rounded font-medium text-gray-600">按月数</button>
                        </div>
                    </div>
                    <div id="_if_exp_pane_date">
                        <input id="_if_exp" type="date" value="${ingTsToDateInput(i.expiresAt)}" class="w-full px-3 py-1.5 border rounded-lg text-sm bg-white">
                    </div>
                    <div id="_if_exp_pane_months" class="hidden space-y-2">
                        <div class="flex items-center gap-2">
                            <span class="text-[11px] text-gray-500 shrink-0">生产日期</span>
                            <input id="_if_mfg_date" type="date" value="${ingTsToDateInput(Date.now())}" class="flex-1 px-2.5 py-1.5 border rounded-lg text-xs bg-white">
                        </div>
                        <div class="flex flex-wrap gap-1.5">
                            ${[3, 6, 12, 18, 24, 36].map(m => `<button type="button" data-if-exp-months="${m}" class="px-2 py-1 text-xs rounded-lg bg-white border border-gray-200 text-gray-700 hover:border-emerald-400">${m}个月</button>`).join('')}
                            <input id="_if_custom_months" type="number" min="1" max="120" placeholder="自填月数" class="w-20 px-2 py-1 text-xs border border-gray-200 rounded-lg bg-white">
                        </div>
                        <div id="_if_exp_preview" class="text-[11px] text-emerald-600 hidden"></div>
                    </div>
                </div>
                <div>
                    <label class="text-xs text-gray-500 block mb-1">更新提醒周期（超期将在首页仪表盘提醒）</label>
                    <div class="flex flex-wrap gap-1.5">
                        ${ING_REMINDER_PRESETS.map(d => `
                        <button type="button" data-if-cycle="${d}" class="px-3 py-1.5 rounded-lg border text-xs font-medium transition ${selReminder===d ? 'bg-emerald-500 text-white border-emerald-500' : 'bg-white text-gray-600 border-gray-200 hover:border-emerald-300'}">${d===0 ? '不提醒' : d + '天'}</button>`).join('')}
                    </div>
                </div>
                <div>
                    <label class="text-xs text-gray-500">备注</label>
                    <input id="_if_note" value="${escTopic(i.note||'')}" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm" placeholder="可选">
                </div>
                <div>
                    <label class="text-xs text-gray-500">图片（可选，支持多张）</label>
                    <div class="mt-1 flex items-center gap-3">
                        <label class="px-3 py-1.5 bg-gray-100 rounded-lg text-sm cursor-pointer hover:bg-gray-200">+ 选择图片
                            <input id="_if_file" type="file" accept="image/*" multiple class="hidden">
                        </label>
                        <span id="_if_uploading" class="text-xs text-gray-400 hidden">上传中…</span>
                    </div>
                    <div id="_if_imgs" class="mt-2 flex flex-wrap gap-2"></div>
                </div>
            </div>
            <div class="flex gap-2 mt-5">
                <button id="_if_cancel" class="flex-1 px-4 py-2 border rounded-lg text-sm">取消</button>
                <button id="_if_save" class="flex-1 px-4 py-2 bg-emerald-500 text-white rounded-lg text-sm font-medium">保存</button>
            </div>
        </div>
    </div>`;
    const close = () => root.innerHTML = '';
    const refreshStorageBtns = () => {
        $$('[data-if-storage]', root).forEach(b => {
            const st = b.dataset.ifStorage;
            const on = selStorage === st;
            b.className = 'px-3 py-2 rounded-lg border text-xs font-medium transition ' + (on
                ? (st === 'refrigerated' ? 'bg-sky-500 text-white border-sky-500' : 'bg-indigo-500 text-white border-indigo-500')
                : 'bg-white text-gray-600 border-gray-200 hover:border-gray-400');
        });
    };
    const refreshCycleBtns = () => {
        $$('[data-if-cycle]', root).forEach(b => {
            const d = Number(b.dataset.ifCycle || 0);
            b.className = 'px-3 py-1.5 rounded-lg border text-xs font-medium transition ' + (selReminder === d
                ? 'bg-emerald-500 text-white border-emerald-500'
                : 'bg-white text-gray-600 border-gray-200 hover:border-emerald-300');
        });
    };
    $$('[data-if-storage]', root).forEach(b => {
        b.onclick = () => { selStorage = (selStorage === b.dataset.ifStorage) ? '' : b.dataset.ifStorage; refreshStorageBtns(); };
    });
    $$('[data-if-cycle]', root).forEach(b => {
        b.onclick = () => { selReminder = Number(b.dataset.ifCycle || 0); refreshCycleBtns(); };
    });
    const setFormExpMonths = m => {
        const ts = ingAddMonthsTs($('#_if_mfg_date').value, m);
        if (!ts) return;
        $('#_if_exp').value = ingTsToDateInput(ts);
        const pv = $('#_if_exp_preview');
        pv.textContent = `✅ 已换算：${m}个月 → 到期日 ${ingFmtDate(ts)}`;
        pv.classList.remove('hidden');
    };
    $$('[data-if-expmode]', root).forEach(btn => {
        btn.onclick = () => {
            const mode = btn.dataset.ifExpmode;
            $$('[data-if-expmode]', root).forEach(b => {
                b.className = 'px-2 py-0.5 rounded font-medium ' + (b === btn ? 'bg-emerald-500 text-white' : 'text-gray-600');
            });
            $('#_if_exp_pane_date').classList.toggle('hidden', mode !== 'date');
            $('#_if_exp_pane_months').classList.toggle('hidden', mode !== 'months');
        };
    });
    $$('[data-if-exp-months]', root).forEach(btn => {
        btn.onclick = () => {
            const m = Number(btn.dataset.ifExpMonths || 0);
            $('#_if_custom_months').value = m;
            setFormExpMonths(m);
        };
    });
    const recalcFormMonths = () => {
        const m = parseInt($('#_if_custom_months').value || '0', 10);
        if (m > 0) setFormExpMonths(m);
    };
    $('#_if_custom_months').oninput = recalcFormMonths;
    $('#_if_mfg_date').onchange = recalcFormMonths;
    const renderImgs = () => {
        $('#_if_imgs').innerHTML = imagePaths.map((p,idx) => `
            <div class="relative group" style="width:72px;height:72px;">
                <img src="${mediaUrl(p)}" class="w-full h-full object-cover rounded-lg border" loading="lazy">
                <button data-idx="${idx}" class="_if_del absolute -top-1 -right-1 w-5 h-5 bg-red-500 text-white rounded-full text-xs flex items-center justify-center opacity-0 group-hover:opacity-100">×</button>
            </div>`).join('');
        document.querySelectorAll('#_if_imgs ._if_del').forEach(btn => {
            btn.onclick = () => { imagePaths.splice(Number(btn.dataset.idx),1); renderImgs(); };
        });
    };
    renderImgs();
    $('#_if_file').onchange = async (e) => {
        $('#_if_uploading').classList.remove('hidden');
        const paths = await uploadMediaFiles(e.target.files);
        imagePaths.push(...paths);
        e.target.value = '';
        $('#_if_uploading').classList.add('hidden');
        renderImgs();
    };
    $('#_if_cancel').onclick = close;
    $('#_if_save').onclick = async () => {
        const name = $('#_if_name').value.trim();
        if (!name) { alert('请输入名称'); return; }
        try {
            const rawQty = ($('#_if_qty').value || '').trim();
            const stockQty = rawQty === '' ? -1 : (Number(rawQty) >= 0 ? Number(rawQty) : -1);
            const body = {
                id: isEdit ? i.id : undefined,
                name,
                category: $('#_if_cat').value,
                defaultUnit: $('#_if_unit').value,
                note: $('#_if_note').value,
                imageUris: imagePaths.join('\n'),
                stockQty,
                reminderDays: selReminder,
                storageType: selStorage,
                expiresAt: ingDateInputToTs($('#_if_exp').value),
            };
            const url = isEdit ? `/api/diet/ingredients/${i.id}` : '/api/diet/ingredients';
            await api(isEdit ? 'PUT' : 'POST', url, body);
            if (window.__dashCache) window.__dashCache.at = 0;
            _ingActiveTab = 'ing';
            try { localStorage.setItem('homeserver_ing_tab', 'ing'); } catch (_) {}
            close(); renderIngredients();
        } catch (err) {
            alert('保存失败：' + (err.message || err));
        }
    };
}

// ========== 采购表单 ==========
function openPurchaseForm(existing, ingredients) {
    const isEdit = !!existing;
    const p = existing || { ingredientId:0, ingredientName:'', quantity:0, unit:'份', pricePerUnit:0, totalPrice:0, purchaseDate: Date.now(), expiresDate:null, place:'', note:'', imageUris:'' };
    const imagePaths = String(p.imageUris || '').split('\n').filter(s=>s.trim());
    const d = new Date(p.purchaseDate || Date.now());
    const dateStr = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    const ed = p.expiresDate ? new Date(p.expiresDate) : null;
    const expStr = ed ? `${ed.getFullYear()}-${String(ed.getMonth()+1).padStart(2,'0')}-${String(ed.getDate()).padStart(2,'0')}` : '';
    const root = $('#modalRoot');
    root.innerHTML = `
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" id="_pf">
        <div class="bg-white rounded-2xl w-full max-w-lg p-5 max-h-[90vh] overflow-y-auto">
            <h3 class="text-lg font-bold mb-4">${isEdit ? '编辑采购记录' : '新增采购'}</h3>
            <div class="space-y-3">
                <div>
                    <label class="text-xs text-gray-500">食材 *</label>
                    <input id="_pf_name" value="${p.ingredientName}" list="_pf_ing_list" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm focus:border-emerald-500 focus:outline-none" placeholder="输入名称或从下拉选择">
                    <datalist id="_pf_ing_list">${ingredients.map(i => `<option value="${i.name}">`).join('')}</datalist>
                </div>
                <div class="grid grid-cols-3 gap-3">
                    <div>
                        <label class="text-xs text-gray-500">数量</label>
                        <input id="_pf_qty" type="number" step="0.01" value="${p.quantity}" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm">
                    </div>
                    <div>
                        <label class="text-xs text-gray-500">单位</label>
                        <select id="_pf_unit" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm">
                            ${INGREDIENT_UNITS.map(u => `<option ${u===p.unit?'selected':''}>${u}</option>`).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="text-xs text-gray-500">单价(¥)</label>
                        <input id="_pf_ppu" type="number" step="0.01" value="${p.pricePerUnit}" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm">
                    </div>
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="text-xs text-gray-500">总价(¥) *</label>
                        <input id="_pf_tp" type="number" step="0.01" value="${p.totalPrice}" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm font-bold text-emerald-600">
                    </div>
                    <div>
                        <label class="text-xs text-gray-500">购买日期</label>
                        <input id="_pf_date" type="date" value="${dateStr}" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm">
                    </div>
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="text-xs text-gray-500">购买地点</label>
                        <input id="_pf_place" value="${p.place||''}" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm" placeholder="超市 / 菜市场 / 线上">
                    </div>
                    <div>
                        <label class="text-xs text-gray-500">保质期到期</label>
                        <input id="_pf_exp" type="date" value="${expStr}" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm">
                    </div>
                </div>
                <div>
                    <label class="text-xs text-gray-500">备注</label>
                    <input id="_pf_note" value="${p.note||''}" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm" placeholder="可选">
                </div>
                <div>
                    <label class="text-xs text-gray-500">图片（可选，小票 / 实物照片）</label>
                    <div class="mt-1 flex items-center gap-3">
                        <label class="px-3 py-1.5 bg-gray-100 rounded-lg text-sm cursor-pointer hover:bg-gray-200">+ 选择图片
                            <input id="_pf_file" type="file" accept="image/*" multiple class="hidden">
                        </label>
                        <span id="_pf_uploading" class="text-xs text-gray-400 hidden">上传中…</span>
                    </div>
                    <div id="_pf_imgs" class="mt-2 flex flex-wrap gap-2"></div>
                </div>
            </div>
            <div class="flex gap-2 mt-5">
                <button id="_pf_cancel" class="flex-1 px-4 py-2 border rounded-lg text-sm">取消</button>
                <button id="_pf_save" class="flex-1 px-4 py-2 bg-emerald-500 text-white rounded-lg text-sm font-medium">保存</button>
            </div>
        </div>
    </div>`;
    const close = () => root.innerHTML = '';
    const renderImgs = () => {
        $('#_pf_imgs').innerHTML = imagePaths.map((p,idx) => `
            <div class="relative group" style="width:72px;height:72px;">
                <img src="${mediaUrl(p)}" class="w-full h-full object-cover rounded-lg border" loading="lazy">
                <button data-idx="${idx}" class="_pf_del absolute -top-1 -right-1 w-5 h-5 bg-red-500 text-white rounded-full text-xs flex items-center justify-center opacity-0 group-hover:opacity-100">×</button>
            </div>`).join('');
        document.querySelectorAll('#_pf_imgs ._pf_del').forEach(btn => {
            btn.onclick = () => { imagePaths.splice(Number(btn.dataset.idx),1); renderImgs(); };
        });
    };
    renderImgs();
    $('#_pf_file').onchange = async (e) => {
        $('#_pf_uploading').classList.remove('hidden');
        const paths = await uploadMediaFiles(e.target.files);
        imagePaths.push(...paths);
        e.target.value = '';
        $('#_pf_uploading').classList.add('hidden');
        renderImgs();
    };
    $('#_pf_cancel').onclick = close;
    $('#_pf_save').onclick = async () => {
        const name = $('#_pf_name').value.trim();
        if (!name) { alert('请输入食材名称'); return; }
        try {
            const body = {
                id: isEdit ? p.id : undefined,
                ingredientId: isEdit ? p.ingredientId : 0,
                ingredientName: name,
                quantity: Number($('#_pf_qty').value) || 0,
                unit: $('#_pf_unit').value,
                pricePerUnit: Number($('#_pf_ppu').value) || 0,
                totalPrice: Number($('#_pf_tp').value) || 0,
                purchaseDate: new Date($('#_pf_date').value).getTime(),
                expiresDate: $('#_pf_exp').value ? new Date($('#_pf_exp').value).getTime() : null,
                place: $('#_pf_place').value,
                note: $('#_pf_note').value,
                imageUris: imagePaths.join('\n'),
            };
            const url = isEdit ? `/api/diet/purchases/${p.id}` : '/api/diet/purchases';
            await api(isEdit ? 'PUT' : 'POST', url, body);
            _ingActiveTab = 'pur';
            close(); renderIngredients();
        } catch (err) {
            alert('保存失败：' + (err.message || err));
        }
    };
}

// ========== 快照管理 ==========
async function renderDietSnapshots() {
    const snaps = await api('GET','/api/diet/snapshots');
    const view = $('#view');
    view.innerHTML = `
    <div class="mb-6">
        <h1 class="text-2xl font-bold">💾 饮食日志快照</h1>
        <p class="text-gray-500 text-sm mt-1">App 上传的快照自动写入 SQLite · 最近 ${snaps.length} 份</p>
    </div>
    <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
        ${snaps.length === 0 ? '<div class="text-center text-gray-400 py-10">暂无快照 · 去手机 App 点「立即备份」试试</div>' : `
        <div class="space-y-2">
            ${snaps.map(s => `
            <div class="flex items-center gap-3 border border-gray-100 rounded-lg p-3">
                <div class="text-2xl">📦</div>
                <div class="flex-1 min-w-0">
                    <div class="font-medium truncate">${s.fileName}</div>
                    <div class="text-xs text-gray-500">${fmtSize(s.sizeBytes)} · ${fmtTime(s.createdAt)}</div>
                </div>
                <a href="/api/diet/snapshot/${s.id}" download class="px-3 py-1.5 text-sm border rounded-lg hover:bg-gray-50">下载</a>
                <button data-ssdel="${s.id}" class="px-3 py-1.5 text-sm border border-red-300 text-red-500 rounded-lg hover:bg-red-50">删除</button>
            </div>`).join('')}
        </div>`}
    </div>`;
    $$('[data-ssdel]').forEach(b => b.onclick = async () => {
        if (!(await confirmDialog('删除此快照？','删除',true))) return;
        await api('DELETE','/api/diet/snapshot/'+b.dataset.ssdel);
        route();
    });
}

// ========== Tennis 页面 ==========

// 球友性别小图标：与球友管理页的配色保持一致
function tennisGenderIcon(partnerName, genderByName) {
    const gender = (genderByName || {})[partnerName];
    if (gender !== '男' && gender !== '女') return '';
    const male = gender === '男';
    return `<span class="inline-flex items-center justify-center w-4 h-4 rounded-full text-[11px] font-bold shrink-0 ${male ? 'bg-blue-50 text-blue-500' : 'bg-pink-50 text-pink-500'}" title="${gender}">${male ? '♂' : '♀'}</span>`;
}

// 约球记录列表（按日期分组 + 搜索 + 筛选）
async function renderTennisRecords(opts = {}) {
    const view = $('#view');
    const records = await api('GET','/api/tennis/records').catch(() => []);
    const courts = await api('GET','/api/tennis/courts').catch(() => []);
    const partners = await api('GET','/api/tennis/partners').catch(() => []);
    const tagsRaw = await api('GET','/api/tennis/tags').catch(() => []);
    const tagsAgg = tagsRaw.value || tagsRaw || [];
    const allTagNames = tagsAgg.map(t => t.name || t.Name).filter(Boolean);
    const courtMap = Object.fromEntries(courts.map(c => [c.id, c.name]));
    const partnerGender = Object.fromEntries(partners.map(p => [p.name, p.gender]));

    // 状态持久化：用默认值合并已有状态
    const state = window.__tennisRecordsState = Object.assign({
        keyword: '',           // 搜索关键词
        appoint_type: '全部',  // 全部 / 约球 / 陪练
        tag_filter: '',        // 标签过滤（空=全部）
        showCancelled: false,
        court_id: 0,           // 从场地列表点进来时按球场过滤
        court_name: '',        // 同时匹配 court_name_custom === 该名称的记录
        month_filter: '',      // 从统计趋势图点进来时按月份(YYYY-MM)或年份(YYYY)过滤
        from_stats: false,
    }, window.__tennisRecordsState || {});

    // 计算统计数字（基于全部记录，不受搜索筛选影响）
    const activeRecs = records.filter(r => !r.is_cancelled);
    const cancelledCount = records.length - activeRecs.length;

    // 先过滤已取消
    let pool = state.showCancelled ? records : activeRecs;

    // 关键词搜索（匹配 partner、场地名、notes）
    const kw = state.keyword.trim().toLowerCase();
    if (kw) {
        pool = pool.filter(r => {
            const partnerStr = (r.partner || '').toLowerCase();
            const courtStr = (r.court_name_custom || courtMap[r.court_id] || '').toLowerCase();
            const notesStr = (r.notes || '').toLowerCase();
            const scoreStr = (r.score || '').toLowerCase();
            return partnerStr.includes(kw) || courtStr.includes(kw)
                || notesStr.includes(kw) || scoreStr.includes(kw);
        });
    }

    // 类型筛选
    if (state.appoint_type !== '全部') {
        pool = pool.filter(r => r.appoint_type === state.appoint_type);
    }

    // 标签筛选：匹配 tags 字段或 type 字段；若标签为「男」/「女」则同时关联球友性别
    if (state.tag_filter) {
        const needle = state.tag_filter.toLowerCase();
        const isGenderTag = state.tag_filter === '男' || state.tag_filter === '女';
        pool = pool.filter(r => {
            const tagsStr = (r.tags || '').toLowerCase();
            const typeStr = (r.type || '').toLowerCase();
            if (tagsStr.includes(needle) || typeStr.includes(needle)) return true;
            if (isGenderTag) {
                const rawP = String(r.partner || '').trim();
                if (!rawP) return false;
                if (partnerGender[rawP] === state.tag_filter) return true;
                return rawP.split(/[、,，\s]+/).map(s => s.trim()).filter(Boolean).some(n => partnerGender[n] === state.tag_filter);
            }
            return false;
        });
    }

    // 球场筛选（从场地列表点进来）：匹配 court_id 或 court_name_custom
    if (state.court_id) {
        const cid = Number(state.court_id);
        const cname = state.court_name || '';
        pool = pool.filter(r => Number(r.court_id) === cid || (cname && (r.court_name_custom || '') === cname));
    }

    // 月份/年份筛选（从网球统计趋势图点进来）
    if (state.month_filter) {
        pool = pool.filter(r => {
            const d = new Date(r.timestamp);
            const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
            return state.month_filter.length === 4 ? String(d.getFullYear()) === state.month_filter : ym === state.month_filter;
        });
    }

    const displayRecs = pool;

    // 按日期分组
    const groups = {};
    displayRecs.forEach(r => {
        const d = new Date(r.timestamp);
        const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
        (groups[key] = groups[key] || []).push(r);
    });
    const sortedDates = Object.keys(groups).sort().reverse();

    // 类型下拉选项 & 球友下拉
    const typeOptions = ['全部', '约球', '陪练'];
    let pageTitle = '约球记录';
    if (state.from_stats && state.month_filter) {
        const mf = String(state.month_filter);
        if (/^\d{4}-\d{2}$/.test(mf)) {
            const [yr, mo] = mf.split('-');
            pageTitle = `${yr}年${Number(mo)}月约球记录`;
        } else if (/^\d{4}$/.test(mf)) {
            pageTitle = `${mf}年约球记录`;
        }
    }

    view.innerHTML = `
    <div class="mb-6">
        ${window.__dashboardFrom === 'tennis' ? `<a href="#/home" class="inline-flex items-center gap-1 text-sm text-gray-400 hover:text-gray-600 mb-3">← 返回仪表盘</a>` : ''}
        ${!window.__dashboardFrom && state.court_id ? `<a href="#/tennis/courts" id="backCourts" class="inline-flex items-center gap-1 text-sm text-gray-400 hover:text-gray-600 mb-3">← 返回场地管理</a>` : ''}
        ${!window.__dashboardFrom && state.from_tag ? `<a href="#/tennis/tags" id="backTags" class="inline-flex items-center gap-1 text-sm text-gray-400 hover:text-gray-600 mb-3">← 返回标签管理</a>` : ''}
        ${!window.__dashboardFrom && state.from_stats ? `<a href="#/tennis/stats" id="backStats" class="inline-flex items-center gap-1 text-sm text-gray-400 hover:text-gray-600 mb-3">← 返回网球统计</a>` : ''}
        <div class="flex items-center justify-between mb-4">
            <div>
                <h1 class="text-2xl font-bold">🎾 ${escTopic(pageTitle)}</h1>
                <div class="text-sm text-gray-500 mt-1">
                    ${displayRecs.length} / ${activeRecs.length} 场活跃${cancelledCount > 0 ? ` · <span class="text-gray-400">已取消 ${cancelledCount} 场</span>` : ''}
                </div>
            </div>
            <button id="tennisAddBtn" class="px-4 py-2 bg-blue-500 hover:bg-blue-400 text-white text-sm rounded-lg transition shadow-sm">＋ 新增约球</button>
        </div>

        <!-- 筛选工具栏 -->
        <div class="bg-white rounded-xl border border-gray-100 p-4 space-y-3">
            <!-- 第一行：类型 chips + 右侧工具 -->
            <div class="flex items-center gap-2 flex-wrap">
                <span class="text-xs text-gray-400 mr-1">类型</span>
                ${typeOptions.map(t => `
                <button data-chip="type" data-value="${t}" class="chip ${state.appoint_type === t ? 'chip-active' : 'chip-normal'}">${t}</button>
                `).join('')}
                <div class="flex-1"></div>
                <!-- 右侧小工具 -->
                <div class="flex items-center gap-1.5">
                    ${cancelledCount > 0 ? `
                    <label class="flex items-center gap-1.5 text-sm text-gray-500 cursor-pointer select-none">
                        <input type="checkbox" id="toggleCancelled" ${state.showCancelled ? 'checked' : ''} class="rounded border-gray-300">
                        含取消
                    </label>` : ''}
                    ${(state.keyword || state.appoint_type !== '全部' || state.tag_filter || state.showCancelled || state.court_id || state.month_filter) ? `
                    <button id="recReset" class="text-xs text-gray-400 hover:text-gray-600 transition px-2 py-1 rounded hover:bg-gray-100">
                        ✕ 清除
                    </button>` : ''}
                </div>
            </div>
            <!-- 第二行：标签 chips + 搜索图标 -->
            <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-xs text-gray-400 mr-1">标签</span>
                <button data-chip="tag" data-value="" class="chip ${!state.tag_filter ? 'chip-active' : 'chip-normal'}">全部</button>
                ${allTagNames.map(t => `
                <button data-chip="tag" data-value="${escTopic(t)}" class="chip ${state.tag_filter === escTopic(t) ? 'chip-active' : 'chip-normal'}">${escTopic(t)}</button>
                `).join('')}
                ${state.court_id ? `
                <span class="inline-flex items-center gap-1 text-xs px-2 py-1 rounded-full bg-blue-50 text-blue-600 border border-blue-100">
                    🏟️ ${escTopic(state.court_name || courtMap[state.court_id] || '未知')}
                    <button id="courtClear" class="w-3.5 h-3.5 rounded-full bg-blue-200 hover:bg-blue-300 text-blue-700 text-[9px] flex items-center justify-center">✕</button>
                </span>` : ''}
                ${state.month_filter ? `
                <span class="inline-flex items-center gap-1 text-xs px-2 py-1 rounded-full bg-sky-50 text-sky-600 border border-sky-100">
                    📅 ${escTopic(state.month_filter)}
                    <button id="monthClear" class="w-3.5 h-3.5 rounded-full bg-sky-200 hover:bg-sky-300 text-sky-700 text-[9px] flex items-center justify-center">✕</button>
                </span>` : ''}
                <div class="flex-1"></div>
                <button id="toggleSearch" class="w-8 h-8 rounded-full flex items-center justify-center text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition" title="搜索">🔍</button>
            </div>
            <!-- 搜索展开区（在标签下面） -->
            <div id="searchExpand" class="${state.keyword ? '' : 'hidden'} flex items-center gap-2">
                <div class="flex-1 max-w-md">
                    <div class="relative">
                        <span class="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400">🔍</span>
                        <input id="recSearch" type="text" value="${state.keyword}" placeholder="搜索球友、场地、备注、比分..."
                            class="w-full pl-9 pr-9 py-2 border border-gray-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-gray-200">
                        ${state.keyword ? '<button id="recClear" class="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-gray-200 hover:bg-gray-300 text-gray-500 text-xs flex items-center justify-center transition">✕</button>' : ''}
                    </div>
                </div>
            </div>
        </div>
    </div>

    ${displayRecs.length === 0 ? `
    <div class="text-center text-gray-400 py-20">
        <div class="text-5xl mb-3">🎾</div>
        <div>${(kw || state.appoint_type !== '全部' || state.tag_filter || state.court_id) ? '没有匹配的约球记录' : '暂无约球记录'}</div>
        ${(kw || state.appoint_type !== '全部' || state.tag_filter || state.court_id) ? '<button id="recReset2" class="mt-3 text-sm text-gray-500 hover:text-gray-700 underline">清除筛选条件</button>' : ''}
    </div>` : sortedDates.map(date => `
    <div class="mb-6">
        <div class="text-sm font-semibold text-gray-500 mb-3">${date} <span class="text-gray-300 font-normal">· ${groups[date].length}场</span></div>
        <div class="space-y-2">
            ${groups[date].map(r => tennisRecordCard(r, courtMap, partnerGender)).join('')}
        </div>
    </div>`).join('')}`;

    // 绑定点击
    $$('[data-trid]').forEach(a => a.onclick = e => {
        e.preventDefault();
        window.__tennisReturnScroll = document.querySelector('main').scrollTop; // 记录滚动位置（滚动容器是 main，非 window）
        location.hash = '#/tennis/detail/' + a.dataset.trid;
    });

    // 🔍 图标：点击展开/收起搜索框
    const toggleBtn = $('#toggleSearch');
    const expandEl = $('#searchExpand');
    if (toggleBtn && expandEl) {
        toggleBtn.onclick = () => {
            expandEl.classList.toggle('hidden');
            if (!expandEl.classList.contains('hidden')) {
                setTimeout(() => {
                    const input = $('#recSearch');
                    if (input) input.focus();
                }, 50);
            }
        };
    }

    // 搜索框（实时 + 回车）—— 中文输入法 composition 期间不触发
    const searchInput = $('#recSearch');
    if (searchInput) {
        let debounce;
        let composing = false;
        searchInput.addEventListener('compositionstart', () => { composing = true; });
        searchInput.addEventListener('compositionend', e => {
            composing = false;
            // compositionend 会触发一次 input，但 e.target.value 已包含最终汉字
            clearTimeout(debounce);
            state.keyword = e.target.value;
            state.from_tag = '';
            renderTennisRecords({ refocusSearch: true, caretAt: e.target.value.length });
        });
        searchInput.addEventListener('input', e => {
            if (composing) return;
            clearTimeout(debounce);
            debounce = setTimeout(() => {
                state.keyword = e.target.value;
                state.from_tag = '';
                renderTennisRecords({ refocusSearch: true, caretAt: e.target.value.length });
            }, 250);
        });
        searchInput.addEventListener('keydown', e => {
            if (e.key === 'Enter') {
                clearTimeout(debounce);
                state.keyword = e.target.value;
                state.from_tag = '';
                renderTennisRecords({ refocusSearch: true, caretAt: e.target.value.length });
            }
        });
    }

    // 清除搜索
    const clearBtn = $('#recClear');
    if (clearBtn) clearBtn.onclick = () => {
        state.keyword = '';
        state.from_tag = '';
        renderTennisRecords({ refocusSearch: true, caretAt: 0 });
    };

    // 类型 & 标签 chips（事件委托，render 后重新绑定）
    document.querySelectorAll('[data-chip]').forEach(btn => btn.addEventListener('click', () => {
        const kind = btn.dataset.chip;
        const val = btn.dataset.value;
        if (kind === 'type') {
            state.appoint_type = val;
        } else if (kind === 'tag') {
            state.tag_filter = val || '';
        }
        renderTennisRecords();
    }));

    // 显示已取消
    const cb = $('#toggleCancelled');
    if (cb) cb.onchange = e => {
        state.showCancelled = e.target.checked;
        renderTennisRecords();
    };

    // 重置按钮
    const doReset = () => {
        state.keyword = '';
        state.appoint_type = '全部';
        state.tag_filter = '';
        state.showCancelled = false;
        state.court_id = 0;
        state.court_name = '';
        state.from_tag = '';
        state.month_filter = '';
        state.from_stats = false;
        renderTennisRecords();
    };
    ['recReset', 'recReset2'].forEach(id => {
        const b = $('#' + id);
        if (b) b.onclick = doReset;
    });

    // 清除球场筛选
    const courtClearBtn = $('#courtClear');
    if (courtClearBtn) courtClearBtn.onclick = () => {
        state.court_id = 0;
        state.court_name = '';
        renderTennisRecords();
    };

    // 清除月份筛选
    const monthClearBtn = $('#monthClear');
    if (monthClearBtn) monthClearBtn.onclick = () => {
        state.month_filter = '';
        state.from_stats = false;
        renderTennisRecords();
    };

    // 返回网球统计：清除统计来源标记与月份筛选
    const backStats = $('#backStats');
    if (backStats) backStats.onclick = () => {
        state.month_filter = '';
        state.from_stats = false;
    };

    // 返回场地管理：清除球场筛选状态（href 自然跳转回场地页，无需手动渲染）
    const backCourts = $('#backCourts');
    if (backCourts) backCourts.onclick = () => {
        state.court_id = 0;
        state.court_name = '';
    };

    // 返回标签管理：清除标签来源标记与搜索词（href 自然跳转回标签页）
    const backTags = $('#backTags');
    if (backTags) backTags.onclick = () => {
        state.from_tag = '';
        state.keyword = '';
    };

    // 从详情返回时恢复之前的滚动位置（一次性，不影响筛选等其他重新渲染）
    if (window.__tennisReturnScroll != null) {
        const y = window.__tennisReturnScroll;
        window.__tennisReturnScroll = null;
        requestAnimationFrame(() => { document.querySelector('main').scrollTop = y; });
    }

    // 搜索后恢复焦点和光标位置
    if (opts.refocusSearch) {
        requestAnimationFrame(() => {
            // 确保搜索框已展开
            const expand = $('#searchExpand');
            if (expand) expand.classList.remove('hidden');
            const el = $('#recSearch');
            if (el) {
                el.focus();
                const pos = opts.caretAt ?? el.value.length;
                el.setSelectionRange(pos, pos);
            }
        });
    }

    // 新增约球按钮
    $('#tennisAddBtn')?.addEventListener('click', () => {
        const today = new Date();
        const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
        openTennisEditForm({
            id: 0,
            timestamp: midnight,
            partner: '',
            court_id: 0,
            court_name_custom: '',
            appoint_type: '约球',
            duration_minutes: 0,
            fee: 0,
            score: '',
            tags: '',
            type: '',
            notes: '',
            is_cancelled: 0,
        }, courts);
    });
}

// 标签配色工具：同一个标签名稳定映射到同一个颜色
const TENNIS_TAG_PALETTE = [
    'bg-blue-50 text-blue-600 border-blue-100',
    'bg-green-50 text-green-600 border-green-100',
    'bg-purple-50 text-purple-600 border-purple-100',
    'bg-pink-50 text-pink-600 border-pink-100',
    'bg-orange-50 text-orange-600 border-orange-100',
    'bg-cyan-50 text-cyan-600 border-cyan-100',
    'bg-yellow-50 text-yellow-700 border-yellow-100',
    'bg-red-50 text-red-600 border-red-100',
    'bg-indigo-50 text-indigo-600 border-indigo-100',
    'bg-teal-50 text-teal-600 border-teal-100',
];
const tennisTagColor = name => {
    let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return TENNIS_TAG_PALETTE[h % TENNIS_TAG_PALETTE.length];
};

function tennisRecordCard(r, courtMap, partnerGender) {
    const t = new Date(r.timestamp);
    const timeStr = String(t.getHours()).padStart(2,'0')+':'+String(t.getMinutes()).padStart(2,'0');
    const courtName = r.court_name_custom || courtMap[r.court_id] || '未知球场';
    // 约球类型（appoint_type）badge：陪练=琥珀 约球=翠绿
    const atCls = r.appoint_type === '陪练'
        ? 'bg-amber-50 text-amber-600'
        : 'bg-emerald-50 text-emerald-600';
    const atBadge = r.appoint_type ? `<span class="text-xs rounded px-1.5 py-0.5 ${atCls}">${r.appoint_type}</span>` : '';
    const score = r.score || '';
    // 比分解析：a=自己，b=对手，每盘胜负标记 + 总体胜负
    const scoreParsed = (() => {
        const parts = score.split(',').map(s => s.trim()).filter(s => s.includes('-'));
        if (!parts.length) return null;
        let winSets = 0, loseSets = 0;
        const sets = parts.map(s => {
            const [a, b] = s.split('-').map(n => parseInt(n.trim()) || 0);
            let tag = '';
            if (a > b) { tag = '胜'; winSets++; }
            else if (a < b) { tag = '负'; loseSets++; }
            return { raw: s, a, b, tag };
        });
        const overall = winSets > loseSets ? '胜' : (winSets < loseSets ? '负' : '平');
        return { sets, winSets, loseSets, overall };
    })();
    const scoreDisplay = scoreParsed ? scoreParsed.sets.map(s =>
        `<span class="${s.tag === '胜' ? 'text-green-600' : s.tag === '负' ? 'text-red-500' : 'text-gray-500'} font-medium">${s.raw}${s.tag ? `<span class="text-[10px] ml-0.5">${s.tag}</span>` : ''}</span>`
    ).join(' · ') : '';
    // 费用：按折扣后显示，如有折扣标原价划线
    const rawFee = r.fee || 0;
    const disc = r.discount_percentage;
    const finalFee = disc && disc < 100 ? Math.round(rawFee * disc / 100) : rawFee;
    const transFee = Number(r.transportation_fee) || 0;
    const transFeeStr = transFee > 0 ? String(Math.round(transFee * 100) / 100) : '';
    const cancelled = r.is_cancelled;
    const feeColor = cancelled ? 'text-gray-400 line-through' : (r.appoint_type === '陪练' ? 'text-emerald-600' : 'text-red-500');
    const feeHtml = rawFee > 0 ? (disc && disc < 100
        ? `<div class="flex items-baseline justify-end gap-1"><span class="text-gray-400 line-through text-xs">¥${rawFee}</span><span class="text-sm font-semibold tabular-nums ${feeColor}">¥${finalFee}</span></div>`
        : `<div class="text-sm font-semibold tabular-nums ${feeColor}">¥${rawFee}</div>`) : '';
    const transFeeHtml = transFeeStr
        ? `<div class="text-[11px] text-gray-400 tabular-nums mt-0.5 ${cancelled ? 'line-through' : ''}">交通 ¥${transFeeStr}</div>`
        : '';
    const rightFeeBlock = (feeHtml || transFeeHtml)
        ? `<div class="shrink-0 text-right pl-2">${feeHtml}${transFeeHtml}</div>`
        : '';
    const cardCls = cancelled ? 'bg-gray-50 text-gray-400' : 'bg-white hover:shadow-sm';

    return `
    <a href="#" data-trid="${r.id}" class="block ${cardCls} rounded-xl border border-gray-100 p-4 transition cursor-pointer">
        <div class="flex items-start gap-3">
            <div class="flex flex-col items-center text-xs ${cancelled ? 'text-gray-300' : 'text-gray-400'} w-12 shrink-0">
                <div class="text-2xl leading-none">${cancelled ? '🚫' : (r.appoint_type === '陪练' ? '💰' : '🎾')}</div>
                <div class="mt-1">${timeStr}</div>
            </div>
            <div class="flex-1 min-w-0 ${cancelled ? 'opacity-60' : ''}">
                <div class="flex items-center gap-2 mb-1">
                    ${atBadge}
                    <span class="flex items-center gap-1 min-w-0">
                        <span class="text-sm font-medium truncate ${cancelled ? 'line-through text-gray-400' : 'text-gray-700'}">${r.partner || courtName + ' 约球'}</span>
                        ${tennisGenderIcon(r.partner, partnerGender)}
                    </span>
                    ${cancelled ? '<span class="text-xs bg-red-50 text-red-500 px-1.5 rounded">已取消</span>' : ''}
                </div>
                <div class="text-sm ${cancelled ? 'text-gray-400' : 'text-gray-500'} truncate">
                    🏟️ ${courtName} ${r.duration_minutes ? `· ${r.duration_minutes}分钟` : ''}
                </div>
                ${scoreDisplay ? `<div class="text-sm font-mono mt-1.5 ${cancelled ? 'text-gray-400' : ''}">${scoreDisplay}</div>` : ''}
                ${r.notes ? `<div class="text-xs mt-1 line-clamp-1 ${cancelled ? 'text-gray-300' : 'text-gray-400'}">${r.notes}</div>` : ''}
                ${(() => {
                    const tagStr = r.tags || r.type || '';
                    if (!tagStr) return '';
                    const parts = tagStr.split(',').map(s => s.trim()).filter(Boolean);
                    if (!parts.length) return '';
                    return `<div class="flex flex-wrap gap-1 mt-1.5">${parts.map(t => `<span class="text-[11px] px-1.5 py-0.5 rounded border ${tennisTagColor(t)} ${cancelled ? 'opacity-50' : ''}">#${escTopic(t)}</span>`).join('')}</div>`;
                })()}
            </div>
            ${rightFeeBlock}
        </div>
    </a>`;
}

// 约球记录详情
async function renderTennisDetail(id) {
    const view = $('#view');
    const records = await api('GET','/api/tennis/records').catch(() => []);
    const r = records.find(x => String(x.id) === String(id));
    if (!r) { view.innerHTML = '<div class="text-gray-400 py-20 text-center">未找到</div>'; return; }
    const courts = await api('GET','/api/tennis/courts').catch(() => []);
    const courtMap = Object.fromEntries(courts.map(c => [c.id, c.name]));
    const courtName = r.court_name_custom || courtMap[r.court_id] || '未知';
    const imgs = (r.image_paths || '').split('\n').map(s=>s.trim()).filter(Boolean);
    const d = new Date(r.timestamp);
    const timeStr = fmtTime(r.timestamp, 'YYYY-MM-DD HH:mm');
    // 比分解析（同列表页逻辑）
    const scoreParsed = (() => {
        const parts = (r.score || '').split(',').map(s => s.trim()).filter(s => s.includes('-'));
        if (!parts.length) return null;
        let winSets = 0, loseSets = 0;
        const sets = parts.map(s => {
            const [a, b] = s.split('-').map(n => parseInt(n.trim()) || 0);
            let tag = '';
            if (a > b) { tag = '胜'; winSets++; }
            else if (a < b) { tag = '负'; loseSets++; }
            return { raw: s, a, b, tag };
        });
        const overall = winSets > loseSets ? '胜' : (winSets < loseSets ? '负' : '平');
        return { sets, winSets, loseSets, overall };
    })();

    view.innerHTML = `
    <div class="mb-4">${(!window.__routePrevHash || window.__routePrevHash.replace(/^\//, '').startsWith('home'))
        ? `<a href="#/home" class="text-gray-400 hover:text-gray-600 text-sm">← 返回仪表盘</a>`
        : `<a href="#/tennis" class="text-gray-400 hover:text-gray-600 text-sm">← 返回列表</a>`}</div>
    <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
        <div class="flex items-center justify-between mb-4">
            <div class="flex items-center gap-3">
                <div class="text-4xl">🎾</div>
                <div>
                    <h1 class="text-xl font-bold">${r.partner || courtName}</h1>
                    <div class="text-sm text-gray-500">${timeStr}</div>
                </div>
            </div>
            <div class="flex items-center gap-2">
                <button id="tennisCopyBtn" class="px-3 py-1.5 text-sm bg-yellow-50 hover:bg-yellow-100 text-yellow-700 rounded-lg transition" title="复制为新记录（日期今天、备注清空）">📋 复制</button>
                <button id="tennisEditBtn" class="px-3 py-1.5 text-sm bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg transition">✏️ 编辑</button>
                <button id="tennisDelBtn" class="px-3 py-1.5 text-sm bg-red-50 hover:bg-red-100 text-red-600 rounded-lg transition">🗑️ 删除</button>
            </div>
        </div>

        <div class="grid grid-cols-2 gap-3 mb-5 text-sm">
            <div class="bg-gray-50 rounded-lg p-3"><div class="text-gray-400 text-xs mb-1">场地</div><div>${courtName}</div></div>
            <div class="bg-gray-50 rounded-lg p-3"><div class="text-gray-400 text-xs mb-1">类型</div><div>${r.type || '-'}</div></div>
            <div class="bg-gray-50 rounded-lg p-3"><div class="text-gray-400 text-xs mb-1">时长</div><div>${r.duration_minutes || 0} 分钟</div></div>
            <div class="bg-gray-50 rounded-lg p-3"><div class="text-gray-400 text-xs mb-1">费用</div><div>${(() => { const f = r.fee||0; const d = r.discount_percentage; const fin = d && d<100 ? Math.round(f*d/100):f; return d && d<100 ? `<span class="text-gray-400 line-through text-xs">¥${f}</span> ¥${fin}` : `¥${fin}`; })()}</div></div>
            ${r.appoint_type ? `<div class="bg-gray-50 rounded-lg p-3"><div class="text-gray-400 text-xs mb-1">约球类型</div><div>${r.appoint_type}</div></div>` : ''}
            ${r.match_result ? `<div class="bg-gray-50 rounded-lg p-3"><div class="text-gray-400 text-xs mb-1">约球结果</div><div>${r.match_result}</div></div>` : ''}
            ${(r.transportation_mode || Number(r.transportation_fee) > 0) ? `<div class="bg-gray-50 rounded-lg p-3 col-span-2"><div class="text-gray-400 text-xs mb-1">🚗 交通方式</div><div class="text-gray-700">${escTopic(r.transportation_mode || '—')}</div><div class="text-xs text-emerald-700 font-medium mt-1">合计金额：${formatMoney(Number(r.transportation_fee) || 0)} 元</div></div>` : ''}
        </div>

        ${scoreParsed ? `
        <div class="mb-5">
            <div class="text-xs text-gray-400 mb-1">比分</div>
            <div class="bg-gray-50 rounded-lg p-3">
                <div class="flex items-center gap-2">
                    ${scoreParsed.sets.map((s, i) => `
                    <div class="flex flex-col items-center">
                        <div class="text-[10px] text-gray-400 mb-0.5">第${i+1}盘</div>
                        <div class="font-mono text-base font-semibold ${s.tag === '胜' ? 'text-green-600' : s.tag === '负' ? 'text-red-500' : 'text-gray-600'}">${s.raw}</div>
                        ${s.tag ? `<div class="text-[10px] ${s.tag === '胜' ? 'text-green-600' : 'text-red-500'}">${s.tag}</div>` : '<div class="h-3"></div>'}
                    </div>
                    ${i < scoreParsed.sets.length - 1 ? '<div class="w-px h-8 bg-gray-200"></div>' : ''}
                    `).join('')}
                </div>
            </div>
        </div>` : ''}

        ${imgs.length ? `
        <div class="mb-5">
            <div class="text-xs text-gray-400 mb-2">图片</div>
            <div class="flex flex-wrap gap-2">
                ${imgs.map((p,i) => {
                    const url = '/api/media/stored/' + p;
                    return `<img src="${url}" class="w-20 h-20 sm:w-24 sm:h-24 object-cover rounded-lg border border-gray-100 hover:opacity-90 transition" style="cursor:pointer" data-pv="${i}">`;
                }).join('')}
            </div>
        </div>` : ''}

        ${r.tags || r.type ? `<div class="mb-4"><div class="text-xs text-gray-400 mb-1">🏷️ 标签</div><div class="flex flex-wrap gap-1.5">${((r.tags||'') + ',' + (r.type||'')).split(',').map(t => t.trim()).filter(Boolean).map(t => `<span class="text-xs px-2 py-0.5 rounded border ${tennisTagColor(t)}">#${escTopic(t)}</span>`).join('')}</div></div>` : ''}
        ${r.notes ? `<div class="mb-4"><div class="text-xs text-gray-400 mb-1">备注</div><div class="bg-gray-50 rounded-lg p-3 text-sm whitespace-pre-wrap">${r.notes}</div></div>` : ''}
    </div>`;

    // 图片预览
    if (imgs.length) {
        const previewUrls = imgs.map(p => '/api/media/stored/' + p);
        $$('[data-pv]').forEach(img => img.onclick = () => openImagePreview(previewUrls, parseInt(img.dataset.pv)));
    }

    // 复制：弹编辑框，预填复制字段（日期今天、备注清空、id=0 让后端自增）
    $('#tennisCopyBtn').onclick = () => {
        const today = new Date();
        // 日期改成今天，时间保留原记录的时分秒
        const srcDate = r.timestamp ? new Date(r.timestamp) : new Date();
        const copyTs = new Date(today.getFullYear(), today.getMonth(), today.getDate(),
            srcDate.getHours(), srcDate.getMinutes(), 0).getTime();
        openTennisEditForm({
            id: 0,
            timestamp: copyTs,
            partner: r.partner || '',
            court_id: r.court_id || 0,
            court_name_custom: r.court_name_custom || '',
            appoint_type: r.appoint_type || '约球',
            type: r.type || '',
            duration_minutes: r.duration_minutes || 0,
            fee: r.fee || 0,
            discount_percentage: r.discount_percentage ?? 100,
            score: r.score || '',
            tags: r.tags || '',
            notes: '',
            is_cancelled: 0,
            match_result: r.match_result || '',
            match_mode: r.match_mode || '',
            match_participant_count: r.match_participant_count || 0,
            training_intensity: r.training_intensity || '',
            transportation_mode: r.transportation_mode || '',
            transportation_fee: r.transportation_fee ?? 0,
            travel_minutes: r.travel_minutes || 0,
        }, courts);
    };
    // 编辑
    $('#tennisEditBtn').onclick = () => openTennisEditForm(r, courts);
    // 删除
    $('#tennisDelBtn').onclick = async () => {
        if (!confirm(`确定删除这条约球记录？\n\n球友：${r.partner || '-'}\n场地：${courtName}\n时间：${timeStr}\n\n删除后不可恢复。`)) return;
        try {
            await api('DELETE', `/api/tennis/records/${r.id}`);
            alert('已删除');
            location.hash = '#/tennis';
        } catch (e) {
            alert('删除失败：' + (e.message || e));
        }
    };
}

// 网球记录编辑弹窗
async function openTennisEditForm(rec, courts) {
    const courtList = courts || await api('GET', '/api/tennis/courts').catch(() => []) || [];
    const partnerList = await api('GET', '/api/tennis/partners').catch(() => []) || [];
    const matchedCourt = courtList.find(c => c.id === rec.court_id);
    const customCourt = rec.court_name_custom || '';
    // 匹配球友：先按 id（如果有 partner_id 的话），再按名字
    const matchedPartner = partnerList.find(p => p.id === rec.partner_id) ||
                           partnerList.find(p => p.name === rec.partner);
    const customPartner = rec.partner && !matchedPartner ? rec.partner : '';
    // 从标签管理拿标签列表
    const tagsRaw = await api('GET', '/api/tennis/tags').catch(() => []);
    const tagsAgg = tagsRaw.value || tagsRaw || [];
    const allTagNames = tagsAgg.map(t => t.name || t.Name).filter(Boolean);
    // 已选标签
    const initialSelected = (rec.tags || rec.type || '').split(',').map(s => s.trim()).filter(Boolean);
    const selected = new Set(initialSelected);

    const isNew = !rec.id || rec.id === 0;
    const titleText = isNew ? (rec.partner || rec.court_id ? '📋 复制约球' : '＋ 新增约球') : '✏️ 编辑约球记录';
    const root = $('#modalRoot');
    root.innerHTML = `
        <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" id="_tef">
            <div class="bg-white rounded-xl shadow-xl w-full max-w-lg overflow-hidden" onclick="event.stopPropagation()">
                <div class="px-5 py-4 border-b flex items-center justify-between">
                    <div class="text-lg font-bold">${titleText}</div>
                    <button id="t_edit_close" class="text-gray-400 hover:text-gray-600 text-xl leading-none">✕</button>
                </div>
                <div class="px-5 py-4 max-h-[70vh] overflow-y-auto">
                    <div class="grid grid-cols-2 gap-3 text-sm">
                        <div class="col-span-2 flex gap-2">
                            <div class="flex-1"><label class="block text-gray-500 text-xs mb-1">📅 日期</label><input id="t_edit_date" type="date" class="w-full border rounded px-2 py-1.5" value="${(rec.timestamp ? fmtTime(rec.timestamp, 'YYYY-MM-DD') : '')}"></div>
                            <div class="w-28"><label class="block text-gray-500 text-xs mb-1">⏰ 时间</label><input id="t_edit_time" type="time" class="w-full border rounded px-2 py-1.5" value="${(rec.timestamp ? fmtTime(rec.timestamp, 'HH:mm') : '')}"></div>
                        </div>
                        <div><label class="block text-gray-500 text-xs mb-1">球友（来自球友管理）</label>
                            <select id="t_edit_partner" class="w-full border rounded px-2 py-1.5 bg-white">
                                <option value="" ${!matchedPartner && !customPartner ? 'selected' : ''}>-- 请选择球友 --</option>
                                ${partnerList.map(p => `<option value="${escTopic(p.name)}" ${matchedPartner && matchedPartner.id === p.id ? 'selected' : ''}>${escTopic(p.name)}${p.partner_type ? `（${escTopic(p.partner_type)}）` : ''}</option>`).join('')}
                                ${customPartner ? `<option value="__custom" selected>${escTopic(customPartner)}（自定义名字）</option>` : ''}
                            </select>
                        </div>
                        <div><label class="block text-gray-500 text-xs mb-1">场地（来自场地管理）</label>
                            <select id="t_edit_court" class="w-full border rounded px-2 py-1.5 bg-white">
                                ${courtList.map(c => `<option value="${c.id}" ${!customCourt && matchedCourt && matchedCourt.id === c.id ? 'selected' : ''}>${escTopic(c.name)}</option>`).join('')}
                                ${customCourt ? `<option value="__custom" selected>${escTopic(customCourt)}（原有自定义）</option>` : ''}
                                ${!courtList.length && !customCourt ? '<option value="" selected>（场地管理为空，请先添加场地）</option>' : ''}
                            </select>
                        </div>
                        <div><label class="block text-gray-500 text-xs mb-1">约球类型</label>
                            <select id="t_edit_appoint" class="w-full border rounded px-2 py-1.5 bg-white">
                                ${['约球','陪练'].map(t => `<option ${(rec.appoint_type || '') === t ? 'selected' : ''}>${t}</option>`).join('')}
                            </select>
                        </div>
                        <div><label class="block text-gray-500 text-xs mb-1">时长（分钟）</label><input id="t_edit_duration" type="number" class="w-full border rounded px-2 py-1.5" value="${rec.duration_minutes || 0}"></div>
                        <div><label class="block text-gray-500 text-xs mb-1">费用（元）</label><input id="t_edit_fee" type="number" class="w-full border rounded px-2 py-1.5" value="${rec.fee || 0}"></div>
                        <div class="col-span-2"><label class="block text-gray-500 text-xs mb-1">比分</label><input id="t_edit_score" class="w-full border rounded px-2 py-1.5" value="${escTopic(rec.score || '')}" placeholder="如 6-4, 3-6, 6-3"></div>
                        <div class="col-span-2">
                            <label class="block text-gray-500 text-xs mb-1">🚗 交通方式（选填）</label>
                            <textarea id="t_edit_transport" rows="2" class="w-full border rounded px-2 py-1.5 text-sm" placeholder="例如：去程坐公交花费4元，回程打车花费26.6元">${escTopic(rec.transportation_mode || '')}</textarea>
                            <div class="mt-1 flex items-center justify-between text-xs">
                                <span class="text-emerald-700 font-medium">合计金额：<span id="t_edit_transport_total" class="font-mono font-bold">0</span> 元</span>
                                <span id="t_edit_transport_detail" class="text-gray-400"></span>
                            </div>
                        </div>
                        <div class="col-span-2">
                            <label class="block text-gray-500 text-xs mb-1">🏷️ 标签（可多选，点一下选/取消）</label>
                            <div id="t_tag_buttons" class="flex flex-wrap gap-2"></div>
                        </div>
                        <div class="col-span-2">
                            <label class="block text-gray-500 text-xs mb-1">📷 图片</label>
                            <div class="flex flex-wrap gap-2 items-center" id="t_edit_imgs"></div>
                            <input type="file" id="t_edit_img_input" accept="image/*" multiple class="hidden">
                            <button type="button" id="t_edit_img_btn" class="mt-2 px-3 py-1.5 text-xs border border-dashed border-gray-300 text-gray-500 rounded-lg hover:border-blue-400 hover:text-blue-500">＋ 添加图片</button>
                        </div>
                        <div class="col-span-2"><label class="block text-gray-500 text-xs mb-1">备注</label><textarea id="t_edit_notes" rows="3" class="w-full border rounded px-2 py-1.5">${escTopic(rec.notes || '')}</textarea></div>
                    </div>
                </div>
                <div class="px-5 py-3 border-t flex justify-end gap-2 bg-gray-50">
                    <button id="t_edit_cancel" class="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg">取消</button>
                    <button id="t_edit_save" class="px-4 py-2 text-sm bg-blue-500 hover:bg-blue-400 text-white rounded-lg">💾 保存</button>
                </div>
            </div>
        </div>
    `;

    // 交通方式文本自动提取金额合计（过滤公交路号/地铁号线/分钟/公里等非金额数字）
    function extractTransportFee(text) {
        const raw = String(text || '').trim();
        if (!raw) return { total: 0, items: [], matched: false };

        // 统一处理「X块Y」口语（如 4块5 → 4.5元）
        const normalized = raw.replace(/(\d+)\s*块\s*(\d)(?!\d)/g, '$1.$2元');
        const items = [];
        // 单趟正则：1) ¥/￥前缀  2) 元/块/块钱/RMB后缀  3) 消费动词引导（且后不跟路/号线/分/公里等单位）
        const re = /[¥￥]\s*(\d+(?:\.\d{1,2})?)|(\d+(?:\.\d{1,2})?)\s*(?:元|块钱?|RMB|rmb)|(?:花费|花了|花|车费|费用|路费|打车费|公交费|地铁费|停车费|油费|过路费|付了|支付|实付|打车|公交|地铁|骑车|停车)\s*[:：]?\s*(\d+(?:\.\d{1,2})?)(?!\s*(?:路|号线|分钟|分|小时|公里|km|KM|米|站|次|人|天|月|日|号))/g;
        let m;
        while ((m = re.exec(normalized)) !== null) {
            const num = parseFloat(m[1] || m[2] || m[3]);
            if (!isNaN(num) && num >= 0) items.push(Math.round(num * 100) / 100);
        }
        // 兜底：若整段文本仅包含数字与加号/空格/逗号（如 "4 + 26.6" 或 "26.6"）
        if (items.length === 0 && /^[\d.\s+＋,，、]+$/.test(normalized)) {
            const bare = normalized.match(/\d+(?:\.\d{1,2})?/g) || [];
            bare.forEach(s => {
                const n = parseFloat(s);
                if (!isNaN(n) && n >= 0) items.push(Math.round(n * 100) / 100);
            });
        }
        const total = Math.round(items.reduce((a, b) => a + b, 0) * 100) / 100;
        return { total, items, matched: items.length > 0 };
    }

    const fmtTransportAmt = v => {
        const n = Math.round((Number(v) || 0) * 100) / 100;
        return Number.isInteger(n) ? String(n) : String(n);
    };
    const transportInput = $('#t_edit_transport');
    const transportTotalEl = $('#t_edit_transport_total');
    const transportDetailEl = $('#t_edit_transport_detail');
    let computedTransportFee = Number(rec.transportation_fee) || 0;

    function refreshTransportFee(isUserEdit) {
        const txt = transportInput.value.trim();
        const res = extractTransportFee(txt);
        if (!txt) {
            computedTransportFee = 0;
            transportTotalEl.textContent = '0';
            transportDetailEl.textContent = '';
            return;
        }
        if (res.matched) {
            computedTransportFee = res.total;
            transportTotalEl.textContent = fmtTransportAmt(res.total);
            transportDetailEl.textContent = res.items.length > 1
                ? `自动提取：${res.items.join(' + ')} = ${fmtTransportAmt(res.total)} 元`
                : `已自动识别金额`;
        } else if (!isUserEdit && (Number(rec.transportation_fee) || 0) > 0) {
            // 兼容旧数据（如仅填了「打车」但原有交通费 25 元）
            computedTransportFee = Math.round((Number(rec.transportation_fee) || 0) * 100) / 100;
            transportTotalEl.textContent = fmtTransportAmt(computedTransportFee);
            transportDetailEl.textContent = '沿用原记录金额（文本中加「X元」可自动重算）';
        } else {
            computedTransportFee = 0;
            transportTotalEl.textContent = '0';
            transportDetailEl.textContent = '未检测到金额（可写如：4元、26.6元）';
        }
    }
    refreshTransportFee(false);
    transportInput.oninput = () => refreshTransportFee(true);

    // 渲染标签按钮
    const tagContainer = $('#t_tag_buttons');
    function renderTagButtons() {
        tagContainer.innerHTML = allTagNames.map(name => {
            const isSel = selected.has(name);
            return `<button type="button" data-tname="${escTopic(name)}"
                class="text-xs px-3 py-1.5 rounded-full border transition ${isSel ? 'bg-blue-500 text-white border-blue-500' : 'bg-gray-50 text-gray-600 border-gray-200 hover:border-blue-300'}">${escTopic(name)}</button>`;
        }).join('');
        $$('#t_tag_buttons button').forEach(btn => {
            btn.onclick = () => {
                const n = btn.dataset.tname;
                if (selected.has(n)) selected.delete(n); else selected.add(n);
                renderTagButtons();
            };
        });
    }
    renderTagButtons();

    // 图片管理：缩略图 + 删除 + 多选上传（image_paths 换行分隔，与详情页/手机端一致）
    const editImages = (rec.image_paths || '').split('\n').map(s => s.trim()).filter(Boolean);
    function renderEditImages() {
        $('#t_edit_imgs').innerHTML = editImages.length ? editImages.map((p, i) => `
            <div class="relative w-16 h-16">
                <img src="/api/media/stored/${p}" class="w-16 h-16 object-cover rounded-lg border border-gray-200">
                <button type="button" data-imgdel="${i}" class="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-red-500 text-white text-xs leading-none">✕</button>
            </div>`).join('') : '<span class="text-xs text-gray-400">暂无图片</span>';
        $$('#t_edit_imgs [data-imgdel]').forEach(b => b.onclick = () => { editImages.splice(parseInt(b.dataset.imgdel), 1); renderEditImages(); });
    }
    renderEditImages();
    $('#t_edit_img_btn').onclick = () => $('#t_edit_img_input').click();
    $('#t_edit_img_input').onchange = async (e) => {
        const input = e.target;
        if (!input.files.length) return;
        const fd = new FormData();
        [...input.files].forEach(f => fd.append('files', f));
        const btn = $('#t_edit_img_btn');
        btn.textContent = '上传中…'; btn.disabled = true;
        try {
            const resp = await fetch('/api/tennis/photos/upload', { method: 'POST', body: fd });
            if (!resp.ok) throw new Error(await resp.text());
            const data = await resp.json();
            (data.photos || []).forEach(p => editImages.push(p));
            renderEditImages();
        } catch (err) { alert('上传失败: ' + err.message); }
        finally { btn.textContent = '＋ 添加图片'; btn.disabled = false; input.value = ''; }
    };

    const close = () => root.innerHTML = '';
    $('#t_edit_close').onclick = close;
    $('#t_edit_cancel').onclick = close;
    $('#_tef').onclick = (e) => { if (e.target.id === '_tef') close(); };
    $('#t_edit_save').onclick = async () => {
        const tagsArr = Array.from(selected);
        const tagsStr = tagsArr.join(',');
        const courtVal = $('#t_edit_court').value;
        let partnerVal = $('#t_edit_partner').value.trim();
        // 如果选了自定义入口 __custom，让用户输名字
        if (partnerVal === '__custom') {
            partnerVal = prompt('请输入球友名字：', customPartner || '');
            if (!partnerVal) { alert('请选择或输入球友'); return; }
        }
        // 日期 input YYYY-MM-DD + 时间 input HH:mm → 组合成 timestamp
        const dateStr = $('#t_edit_date').value;
        const timeStr = $('#t_edit_time').value;
        let dateTs = rec.timestamp;
        if (dateStr) {
            const hh = timeStr ? timeStr.split(':')[0] : '00';
            const mm = timeStr ? timeStr.split(':')[1] : '00';
            const d = new Date(`${dateStr}T${hh}:${mm}:00`);
            dateTs = d.getTime();
        } else {
            // 没填默认今天 0 点
            const d = new Date();
            dateTs = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
        }
        const body = {
            id: rec.id,
            timestamp: dateTs,
            partner: partnerVal,
            court_id: courtVal && courtVal !== '__custom' ? parseInt(courtVal, 10) : (rec.court_id || 0),
            court_name_custom: courtVal === '__custom' ? customCourt : (rec.court_name_custom || ''),
            appoint_type: $('#t_edit_appoint').value,
            type: tagsArr[0] || rec.type || '',
            duration_minutes: parseInt($('#t_edit_duration').value) || 0,
            fee: parseFloat($('#t_edit_fee').value) || 0,
            score: $('#t_edit_score').value.trim(),
            tags: tagsStr,
            notes: $('#t_edit_notes').value.trim(),
            // 保留原有值的字段（前端编辑不覆盖）
            is_cancelled: rec.is_cancelled || 0,
            image_paths: editImages.join('\n'),
            opponent_name: rec.opponent_name || '',
            match_mode: rec.match_mode || '',
            match_participant_count: rec.match_participant_count || 0,
            match_result: rec.match_result || '',
            discount_percentage: rec.discount_percentage ?? 100,
            used_stringing_record_id: rec.used_stringing_record_id || 0,
            training_intensity: rec.training_intensity || '',
            transportation_mode: $('#t_edit_transport').value.trim(),
            transportation_fee: computedTransportFee,
            travel_minutes: rec.travel_minutes || 0,
        };
        try {
            let newId = rec.id;
            if (rec.id && rec.id !== 0) {
                await api('PUT', `/api/tennis/records/${rec.id}`, body);
            } else {
                // 新增：去掉 id 让后端自增，used_stringing_record_id 不继承
                delete body.id;
                delete body.used_stringing_record_id;
                const res = await api('POST', '/api/tennis/records', body);
                newId = res.id || res.ID || 0;
            }
            close();
            alert('✅ 已保存');
            if (rec.id && rec.id !== 0) {
                renderTennisDetail(rec.id);
            } else {
                location.hash = '#/tennis';
            }
        } catch (e) {
            alert('保存失败：' + (e.message || e));
        }
    };
}

// ========== 网球标签管理（从 records 聚合） ==========
async function renderTennisTags() {
    const view = $('#view');
    const [tags, records] = await Promise.all([
        api('GET','/api/tennis/tags').catch(() => []),
        api('GET','/api/tennis/records').catch(() => []),
    ]);
    const activeCount = records.filter(r => !r.is_cancelled).length;

    // 按频率分组（高频/中频/低频）
    const maxCount = tags.length ? tags[0].count : 1;
    const minCount = tags.length ? tags[tags.length - 1].count : 1;
    const freqGroup = c => {
        if (c >= maxCount * 0.6) return 'hot';
        if (c >= minCount * 2) return 'warm';
        return 'cool';
    };
    const tagStyle = (c) => {
        const g = freqGroup(c);
        if (g === 'hot') return { bg: 'bg-orange-500', text: 'text-white', ring: 'ring-orange-300', size: 'text-base font-semibold', emoji: '🔥', badge: 'bg-white/25 text-white' };
        if (g === 'warm') return { bg: 'bg-emerald-500', text: 'text-white', ring: 'ring-emerald-300', size: 'text-sm font-medium', emoji: '✨', badge: 'bg-white/25 text-white' };
        return { bg: 'bg-sky-100', text: 'text-sky-800', ring: 'ring-sky-200', size: 'text-sm', emoji: '🏷️', badge: 'bg-sky-200 text-sky-800' };
    };

    // 标签云按钮
    const cloudHtml = tags.map(t => {
        const s = tagStyle(t.count);
        const edit = t.id ? `<span data-tedit="${t.id}" class="opacity-0 group-hover:opacity-100 text-xs text-gray-400 hover:text-gray-700 transition">✏️</span>` : '';
        return `<div class="group inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl ${s.bg} ${s.text} ${s.size} ring-1 ring-offset-1 ${s.ring} hover:shadow-lg transition-all duration-200 cursor-pointer" data-tname="${t.name}">
            <span class="opacity-70 group-hover:opacity-100 transition">${s.emoji}</span>
            <span>${t.name}</span>
            <span class="px-1.5 py-0.5 rounded-full ${s.badge} text-xs font-bold leading-none">${t.count}</span>
            ${edit}
        </div>`;
    }).join('');

    // 统计表行
    const statsHtml = tags.map((t, i) => {
        const pct = Math.round(t.count / maxCount * 100);
        const editBtn = t.id ? `<button data-tedit2="${t.id}" class="opacity-0 group-hover:opacity-100 text-gray-400 hover:text-gray-700 text-xs px-2">✏️</button>` : '';
        return `<div class="group flex items-center gap-4 px-4 py-2.5 hover:bg-gray-50 transition cursor-pointer" data-tname2="${t.name}">
            <div class="w-8 text-xs text-gray-400 shrink-0">#${i + 1}</div>
            <div class="w-24 text-sm font-medium text-gray-700">${t.name}</div>
            <div class="flex-1 h-2 bg-gray-100 rounded-full overflow-hidden">
                <div class="h-full bg-gradient-to-r from-sky-400 to-indigo-500 rounded-full transition-all" style="width:${pct}%"></div>
            </div>
            <div class="w-16 text-right text-sm text-gray-500 shrink-0">${t.count} 场</div>
            ${editBtn}
        </div>`;
    }).join('');

    // 空状态 HTML
    const emptyHtml = `<div class="text-center text-gray-400 py-20">
        <div class="text-5xl mb-3">🏷️</div>
        <div>暂无标签</div>
        <div class="text-xs text-gray-300 mt-1">开始记录约球后，这里会自动显示类型标签</div>
    </div>`;

    // 完整页面（拼接而非嵌套模板字符串）
    const html = `
    <div class="flex items-center justify-between mb-6">
        <div>
            <h1 class="text-2xl font-bold mb-1">🏷️ 标签管理</h1>
            <div class="text-sm text-gray-500">
                从 <span class="font-semibold text-gray-700">${activeCount}</span> 场约球记录自动聚合
                · 共 <span class="font-semibold text-gray-700">${tags.length}</span> 个标签
            </div>
        </div>
        <button id="_addTTag" class="px-4 py-2 bg-primary text-white rounded-lg hover:opacity-90 text-sm font-medium shadow-sm">+ 新增标签</button>
    </div>
    ` + (tags.length === 0 ? emptyHtml : `
    <div class="flex items-center gap-4 mb-5 text-xs text-gray-500">
        <span class="flex items-center gap-1"><span class="inline-block w-3 h-3 rounded bg-orange-500"></span>高频使用</span>
        <span class="flex items-center gap-1"><span class="inline-block w-3 h-3 rounded bg-emerald-500"></span>中频</span>
        <span class="flex items-center gap-1"><span class="inline-block w-3 h-3 rounded bg-sky-100"></span>低频</span>
    </div>
    <div class="flex flex-wrap gap-3">${cloudHtml}</div>
    <div class="mt-8 bg-white rounded-xl border border-gray-100 overflow-hidden">
        <div class="px-4 py-3 border-b border-gray-100 text-sm font-semibold text-gray-700 flex items-center gap-2">📊 标签使用统计</div>
        <div class="divide-y divide-gray-50">${statsHtml}</div>
    </div>
    <div class="mt-6 text-xs text-gray-400 bg-gray-50 rounded-lg p-3">
        💡 标签自动从约球记录的类型字段提取（单打、双打、比赛、畅打、晨练、星联赛等）。点击任一标签可跳转到对应的约球记录。
    </div>
    `);

    view.innerHTML = html;

    // 新增标签按钮
    $('#_addTTag')?.addEventListener('click', () => openTennisTagEditor(null, renderTennisTags));

    // 编辑按钮事件（阻止冒泡，避免触发 goSearch）
    const findTag = id => tags.find(t => t.id == id);
    $$('[data-tedit]').forEach(el => el.onclick = e => { e.stopPropagation(); openTennisTagEditor(findTag(el.dataset.tedit), renderTennisTags); });
    $$('[data-tedit2]').forEach(el => el.onclick = e => { e.stopPropagation(); openTennisTagEditor(findTag(el.dataset.tedit2), renderTennisTags); });

    // 绑定点击 → 跳转到约球记录并自动过滤该标签
    const goSearch = name => {
        window.__tennisRecordsState = window.__tennisRecordsState || {};
        window.__tennisRecordsState.tag_filter = name;
        window.__tennisRecordsState.keyword = '';
        window.__tennisRecordsState.from_tag = name; // 标记来源：从标签管理点进来，用于显示"返回标签管理"
        location.hash = '#/tennis';
    };
    $$('[data-tname]').forEach(b => b.onclick = () => goSearch(b.dataset.tname));
    $$('[data-tname2]').forEach(b => b.onclick = () => goSearch(b.dataset.tname2));
}

// 网球标签编辑弹窗（新增/编辑）
function openTennisTagEditor(tag, onSaved) {
    const root = $('#modalRoot');
    const editing = !!tag;
    const palette = [
        { name: '蓝',   bg: 'bg-blue-500',   hex: '#3b82f6' },
        { name: '绿',   bg: 'bg-green-500',  hex: '#22c55e' },
        { name: '紫',   bg: 'bg-purple-500', hex: '#a855f7' },
        { name: '粉',   bg: 'bg-pink-500',   hex: '#ec4899' },
        { name: '橙',   bg: 'bg-orange-500', hex: '#f97316' },
        { name: '青',   bg: 'bg-cyan-500',   hex: '#06b6d4' },
        { name: '黄',   bg: 'bg-yellow-500', hex: '#eab308' },
        { name: '红',   bg: 'bg-red-500',    hex: '#ef4444' },
        { name: '靛',   bg: 'bg-indigo-500', hex: '#6366f1' },
        { name: '灰',   bg: 'bg-gray-500',   hex: '#6b7280' },
    ];
    const selectedColor = tag?.color || '#FF9800';
    root.innerHTML = `
        <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onclick="event.target.id==='_ttef'&&close()">
            <div id="_ttef" class="bg-white rounded-xl shadow-xl w-full max-w-sm overflow-hidden">
                <div class="px-5 py-4 border-b flex items-center justify-between">
                    <div class="text-lg font-bold">${editing ? '✏️ 编辑标签' : '➕ 新增标签'}</div>
                    <button id="_tte_close" class="text-gray-400 hover:text-gray-600 text-xl leading-none">✕</button>
                </div>
                <div class="px-5 py-4 space-y-4">
                    <div>
                        <label class="block text-gray-500 text-xs mb-1">标签名称</label>
                        <input id="_tte_name" class="w-full border rounded px-3 py-2 text-sm" value="${escTopic(tag?.name || '')}" placeholder="如：晨练、单打...">
                    </div>
                    <div>
                        <label class="block text-gray-500 text-xs mb-2">标签颜色</label>
                        <div id="_tte_colors" class="flex flex-wrap gap-2">
                            ${palette.map(p => `<button data-hex="${p.hex}" class="w-8 h-8 rounded-full ${p.bg} ${p.hex===selectedColor?'ring-2 ring-offset-2 ring-gray-400':''} transition"></button>`).join('')}
                        </div>
                    </div>
                </div>
                <div class="px-5 py-3 border-t bg-gray-50 flex gap-2 justify-end">
                    ${editing && tag?.id ? `<button id="_tte_del" class="px-3 py-1.5 text-sm text-red-500 hover:bg-red-50 rounded-lg">删除</button>` : ''}
                    <button id="_tte_cancel" class="px-4 py-1.5 text-sm text-gray-600 hover:bg-gray-100 rounded-lg">取消</button>
                    <button id="_tte_save" class="px-4 py-1.5 text-sm bg-primary text-white rounded-lg hover:opacity-90">保存</button>
                </div>
            </div>
        </div>
    `;
    let chosenColor = selectedColor;
    const close = () => root.innerHTML = '';
    $('#_tte_close').onclick = close;
    $('#_tte_cancel').onclick = close;

    // 选颜色
    $$('#_tte_colors button').forEach(btn => {
        btn.onclick = () => {
            chosenColor = btn.dataset.hex;
            $$('#_tte_colors button').forEach(b => b.classList.remove('ring-2','ring-offset-2','ring-gray-400'));
            btn.classList.add('ring-2','ring-offset-2','ring-gray-400');
        };
    });

    // 保存
    $('#_tte_save').onclick = async () => {
        const name = $('#_tte_name').value.trim();
        if (!name) { alert('请输入标签名称'); return; }
        try {
            if (editing) {
                await api('PUT', `/api/tennis/tags/${tag.id}`, { name, color: chosenColor });
            } else {
                await api('POST', '/api/tennis/tags', { name, color: chosenColor });
            }
            close();
            if (onSaved) onSaved();
        } catch (e) {
            alert('保存失败：' + (e.message || e));
        }
    };

    // 删除
    if (editing && tag?.id) {
        $('#_tte_del').onclick = async () => {
            if (!confirm(`确定删除标签「${tag.name}」？\n\n仅删除标签定义，不影响约球记录本身。`)) return;
            try {
                await api('DELETE', `/api/tennis/tags/${tag.id}`);
                close();
                if (onSaved) onSaved();
            } catch (e) {
                alert('删除失败：' + (e.message || e));
            }
        };
    }
}

// ========== 比赛观看 ==========
async function renderMatchWatching() {
    const view = $('#view');
    const records = await api('GET','/api/tennis/match-watching').catch(() => []) || [];

    const fmtDate = ts => ts ? new Date(ts).toLocaleDateString('zh-CN') : '-';
    const money = p => p > 0 ? `¥${p}` : '💰 -';

    if (records.length === 0) {
        view.innerHTML = `
        <div class="mb-5"><h1 class="text-2xl font-bold text-gray-800">🏀 比赛观看</h1></div>
        <div class="text-center py-20 text-gray-400">
            <div class="text-5xl mb-3">📺</div>
            <div>还没有比赛观看记录</div>
            <div class="text-xs mt-2">在手机端 TennisLog 新增记录后，同步到服务器就能在这里看到</div>
        </div>`;
        return;
    }

    const list = records.map(r => {
        const cover = r.cover_image_path || '';
        const coverUrl = cover ? mediaUrl(cover) : '';
        const mediaList = parseMediaList(r.image_paths);
        // 区分图片和视频
        const imgFiles = mediaList.filter(p => !/\.(mp4|mov|mkv|webm|3gp|m4v|avi)$/i.test(p));
        const vidFiles = mediaList.filter(p => /\.(mp4|mov|mkv|webm|3gp|m4v|avi)$/i.test(p));
        const hasVideo = vidFiles.length > 0;

        // 列表卡片封面：优先 cover 图 → 首张图片 → 视频首帧
        let coverHtml = '';
        if (coverUrl) {
            coverHtml = `<img src="${coverUrl}" class="w-full h-full object-cover">`;
        } else if (imgFiles.length) {
            coverHtml = `<img src="${imgFiles[0]}" class="w-full h-full object-cover">`;
        } else if (hasVideo) {
            coverHtml = `<video src="${vidFiles[0]}" preload="metadata" muted class="w-full h-full object-cover pointer-events-none"></video>`;
        }
        const badge = hasVideo ? '<span class="absolute top-2 right-2 bg-black/60 text-white text-[10px] px-1.5 py-0.5 rounded">▶ VIDEO</span>' : '';
        const mediaCount = (imgFiles.length ? `📷 ${imgFiles.length}` : '') + (vidFiles.length ? `${imgFiles.length?' · ':''}🎬 ${vidFiles.length}` : '');

        return `
        <div data-mwid="${r.id}" class="match-card bg-white rounded-xl border border-gray-100 overflow-hidden hover:shadow-md transition cursor-pointer">
            ${coverHtml ? `<div class="h-40 bg-gray-100 overflow-hidden relative">${coverHtml}${badge}</div>` : ''}
            <div class="p-4">
                <div class="flex items-start justify-between gap-2 mb-1">
                    <h3 class="font-semibold text-gray-800 text-sm">${r.title || '未命名'}</h3>
                    <span class="text-xs text-gray-400 shrink-0">${fmtDate(r.timestamp)}</span>
                </div>
                <div class="text-xs text-gray-500 mb-2">📍 ${r.location || '未知地点'}  ·  ${money(r.price)}</div>
                ${r.description ? `<div class="text-xs text-gray-600 line-clamp-2">${r.description}</div>` : ''}
                ${r.notes ? `<div class="text-xs text-amber-600 line-clamp-1">📝 ${r.notes}</div>` : ''}
                ${mediaCount ? `<div class="text-xs text-gray-400 mt-2">${mediaCount}</div>` : ''}
            </div>
        </div>`;
    }).join('');

    view.innerHTML = `
    <div class="mb-5 flex items-center justify-between">
        <div>
            <h1 class="text-2xl font-bold text-gray-800">🏀 比赛观看</h1>
            <p class="text-gray-400 text-sm mt-1">${records.length} 条观看记录</p>
        </div>
    </div>
    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">${list}</div>`;

    // 卡片点击 → 详情页
    $$('.match-card').forEach(el => {
        el.onclick = () => {
            const id = el.dataset.mwid;
            location.hash = `#/tennis/match-watching-detail/${id}`;
        };
    });
}

// ========== 🧵 穿线记录 & 🎾 网球耗材购买（合并页面） ==========
const __tennisGearState = {
    tab: 'stringing',   // 'stringing' | 'consumables'
    strFilter: 'all',   // 'all' | 'active' | 'archived'
    catFilter: 'all',   // 'all' | '网球' | '网球线' | '手胶/吸汗带' | '其他配件'
    data: null,
};

async function renderTennisGear() {
    const view = $('#view');
    view.innerHTML = '<div class="text-gray-400 py-20 text-center">加载中...</div>';
    const data = await api('GET', '/api/tennis/gear').catch(() => ({ stringing_records: [], ball_purchase_records: [] }));
    __tennisGearState.data = data || { stringing_records: [], ball_purchase_records: [] };
    renderTennisGearView();
}

function renderTennisGearView() {
    const view = $('#view');
    const data = __tennisGearState.data || { stringing_records: [], ball_purchase_records: [] };
    const stringingAll = data.stringing_records || [];
    const consumablesAll = data.ball_purchase_records || [];
    const fmtY = v => {
        const n = Number(v || 0);
        if (!isFinite(n)) return '¥0';
        return '¥' + n.toLocaleString('zh-CN', { minimumFractionDigits: n % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 });
    };
    const fmtDay = ts => {
        if (!ts) return '-';
        const d = new Date(Number(ts));
        if (isNaN(d.getTime())) return '-';
        const p = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    };
    const unitOf = cat => ({ '网球线': '条', '手胶/吸汗带': '个', '其他配件': '件' }[cat] || '罐');
    const catStyle = cat => ({
        '网球': 'bg-emerald-50 text-emerald-700 border-emerald-200',
        '网球线': 'bg-amber-50 text-amber-700 border-amber-200',
        '手胶/吸汗带': 'bg-blue-50 text-blue-700 border-blue-200',
        '其他配件': 'bg-slate-100 text-slate-700 border-slate-200',
    }[cat] || 'bg-emerald-50 text-emerald-700 border-emerald-200');

    const activeTab = __tennisGearState.tab;

    // 穿线记录区 HTML
    const activeCount = stringingAll.filter(r => !r.isArchived).length;
    const archivedCount = stringingAll.length - activeCount;
    const strFiltered = stringingAll.filter(r => {
        if (__tennisGearState.strFilter === 'active') return !r.isArchived;
        if (__tennisGearState.strFilter === 'archived') return !!r.isArchived;
        return true;
    });
    const totalStrPrice = strFiltered.reduce((s, r) => s + Number(r.stringPrice || 0), 0);
    const totalSvcFee = strFiltered.reduce((s, r) => s + Number(r.serviceFee || 0), 0);
    const totalStrCost = totalStrPrice + totalSvcFee;
    const avgStrCost = strFiltered.length ? totalStrCost / strFiltered.length : 0;

    const stringingSectionHtml = `
    <div class="space-y-4">
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">球线总计</div>
                <div class="text-2xl font-bold text-gray-800 mt-1">${fmtY(totalStrPrice)}</div>
                <div class="text-xs text-gray-400 mt-1">在役 ${activeCount} 条 · 已归档 ${archivedCount} 条</div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">服务费总计</div>
                <div class="text-2xl font-bold text-gray-800 mt-1">${fmtY(totalSvcFee)}</div>
                <div class="text-xs text-gray-400 mt-1">当前展示 ${strFiltered.length} 条记录</div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">穿线总费用</div>
                <div class="text-2xl font-bold text-emerald-600 mt-1">${fmtY(totalStrCost)}</div>
                <div class="text-xs text-gray-400 mt-1">含球线 + 穿线手工费</div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">平均单次</div>
                <div class="text-2xl font-bold text-indigo-600 mt-1">${fmtY(avgStrCost)}</div>
                <div class="text-xs text-gray-400 mt-1">每次穿线平均花费</div>
            </div>
        </div>

        <div class="flex flex-wrap items-center gap-2">
            ${[['all', `全部 (${stringingAll.length})`], ['active', `在役 (${activeCount})`], ['archived', `已归档 (${archivedCount})`]].map(([k, label]) => `
            <button type="button" data-gear-str-filter="${k}" class="chip ${__tennisGearState.strFilter === k ? 'chip-active' : 'chip-normal'}">${label}</button>`).join('')}
        </div>

        ${strFiltered.length === 0 ? `
        <div class="bg-white rounded-2xl border border-gray-100 py-16 text-center text-gray-400">
            <div class="text-4xl mb-2">🧵</div>
            <div class="text-sm">${stringingAll.length === 0 ? '暂无穿线记录，在手机端 TennisLog 上传同步后即可在此展示' : '当前筛选下没有穿线记录'}</div>
        </div>` : `
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
            ${strFiltered.map(r => {
                const now = Date.now();
                const endTs = r.isArchived && r.archiveDate ? Number(r.archiveDate) : now;
                const days = Math.max(0, Math.floor((endTs - Number(r.date || now)) / 86400000));
                const tension = r.tensionMain === r.tensionCross ? `${r.tensionMain} lbs` : `竖 ${r.tensionMain} / 横 ${r.tensionCross} lbs`;
                const rowCost = Number(r.stringPrice || 0) + Number(r.serviceFee || 0);
                const usage = r.usage || {};
                const imgs = r.image_urls || [];
                const feedbacks = r.feedbacks || [];
                const dateRange = r.isArchived && r.archiveDate ? `${fmtDay(r.date)} 至 ${fmtDay(r.archiveDate)}` : fmtDay(r.date);
                return `
                <div class="bg-white rounded-2xl border ${r.isArchived ? 'border-gray-200/80 bg-gray-50/40' : 'border-emerald-200/80'} p-5 shadow-sm flex flex-col justify-between gap-3">
                    <div>
                        <div class="flex items-start justify-between gap-3">
                            <div class="min-w-0">
                                <div class="flex items-center gap-2 flex-wrap">
                                    <span class="font-bold text-gray-800 text-base">${escTopic(r.brand || '未知品牌')}</span>
                                    <span class="text-sm text-gray-600 font-medium">${escTopic(r.stringName || '')}</span>
                                    ${r.gauge ? `<span class="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">${escTopic(r.gauge)}</span>` : ''}
                                    ${r.color ? `<span class="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">${escTopic(r.color)}</span>` : ''}
                                </div>
                                <div class="text-xs text-gray-500 mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                                    <span>🎾 球拍：<b>${escTopic(r.racket || '-')}</b></span>
                                    <span>⚖️ 磅数：<b class="text-emerald-700">${escTopic(tension)}</b></span>
                                    ${r.stringer ? `<span>🔧 穿线师：${escTopic(r.stringer)}</span>` : ''}
                                </div>
                            </div>
                            <div class="text-right shrink-0">
                                <span class="inline-block px-2.5 py-0.5 rounded-full text-xs font-semibold ${r.isArchived ? 'bg-gray-200 text-gray-600' : 'bg-emerald-100 text-emerald-700'}">
                                    ${r.isArchived ? ('已归档' + (r.archiveReason ? ' · ' + escTopic(r.archiveReason) : '')) : '在役中'}
                                </span>
                                <div class="text-xl font-black mt-1 ${r.isArchived ? 'text-gray-400' : (days > 30 ? 'text-amber-500' : 'text-emerald-600')}">${days}天</div>
                                <div class="text-[11px] text-gray-400">${r.isArchived ? '服役时长' : '已穿时长'}</div>
                            </div>
                        </div>

                        <div class="mt-3 pt-3 border-t border-gray-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div class="flex flex-wrap items-center gap-2 text-gray-500">
                                <span>📅 ${dateRange}</span>
                                <span class="px-2 py-0.5 rounded bg-gray-100 text-gray-600">${r.isOwnString ? '自带线' : '店里购买'}</span>
                                <span>线 ${fmtY(r.stringPrice)} + 费 ${fmtY(r.serviceFee)} = <b class="text-gray-800">${fmtY(rowCost)}</b></span>
                            </div>
                            ${usage.total_minutes > 0 ? `
                            <div class="flex items-center gap-1.5 text-emerald-700 font-medium">
                                <span>⏱️ 已打 ${(usage.total_minutes / 60).toFixed(1)}h (${usage.sessions}场)</span>
                                ${usage.high_minutes > 0 ? `<span class="px-1.5 py-0.5 rounded bg-rose-50 text-rose-600 text-[10px]">高 ${(usage.high_minutes / 60).toFixed(1)}h</span>` : ''}
                                ${usage.medium_minutes > 0 ? `<span class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-600 text-[10px]">中 ${(usage.medium_minutes / 60).toFixed(1)}h</span>` : ''}
                                ${usage.low_minutes > 0 ? `<span class="px-1.5 py-0.5 rounded bg-blue-50 text-blue-600 text-[10px]">低 ${(usage.low_minutes / 60).toFixed(1)}h</span>` : ''}
                            </div>` : ''}
                        </div>

                        ${r.notes ? `<div class="mt-2.5 text-xs text-gray-600 bg-amber-50/60 border border-amber-100 rounded-xl px-3 py-2">📝 ${escTopic(r.notes)}</div>` : ''}

                        ${feedbacks.length ? `
                        <div class="mt-2.5 space-y-1">
                            <div class="text-[11px] font-semibold text-gray-400">💬 使用感受 (${feedbacks.length})</div>
                            ${feedbacks.map(fb => `
                            <div class="text-xs text-gray-600 bg-gray-50 rounded-lg px-2.5 py-1.5 flex items-start gap-2">
                                <span class="text-gray-400 shrink-0 font-mono">${fmtDay(fb.date)}</span>
                                <span>${escTopic(fb.content || '')}</span>
                            </div>`).join('')}
                        </div>` : ''}
                    </div>

                    ${imgs.length ? `
                    <div class="flex items-center gap-2 flex-wrap pt-1">
                        ${imgs.map(u => `
                        <img src="${escTopic(u)}" data-gear-img="${escTopic(u)}" loading="lazy" class="w-16 h-16 object-cover rounded-xl border border-gray-200 cursor-pointer hover:ring-2 hover:ring-emerald-400 transition">`).join('')}
                    </div>` : ''}

                    <div class="flex items-center justify-end gap-2 pt-2 border-t border-gray-100">
                        ${!r.isArchived ? `<button type="button" data-gear-str-archive="${r.id}" class="text-xs px-3 py-1 rounded-lg bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100 font-medium transition">✂️ 断线 / 归档</button>` : ''}
                        <button type="button" data-gear-str-edit="${r.id}" class="text-xs px-3 py-1 rounded-lg text-blue-600 hover:bg-blue-50 transition">✏️ 编辑</button>
                        <button type="button" data-gear-str-del="${r.id}" class="text-xs px-2.5 py-1 rounded-lg text-rose-500 hover:bg-rose-50 transition">删除</button>
                    </div>
                </div>`;
            }).join('')}
        </div>`}
    </div>`;

    // 耗材购买区 HTML
    const cats = ['网球', '网球线', '手胶/吸汗带', '其他配件'];
    const consFiltered = __tennisGearState.catFilter === 'all'
        ? consumablesAll
        : consumablesAll.filter(r => (r.category || '网球') === __tennisGearState.catFilter);
    const totalConsCost = consFiltered.reduce((s, r) => s + Number(r.price || 0), 0);
    const totalConsQty = consFiltered.reduce((s, r) => s + Number(r.cans || 0), 0);
    const selectedUnit = __tennisGearState.catFilter === 'all' ? null : unitOf(__tennisGearState.catFilter);
    const avgConsCost = selectedUnit
        ? (totalConsQty > 0 ? totalConsCost / totalConsQty : 0)
        : (consFiltered.length > 0 ? totalConsCost / consFiltered.length : 0);
    const inStockCount = consFiltered.reduce((s, r) => {
        const rem = r.remainingCans == null ? -1 : Number(r.remainingCans);
        const eff = rem < 0 ? Number(r.cans || 0) : rem;
        return s + Math.max(0, eff);
    }, 0);

    const consumablesSectionHtml = `
    <div class="space-y-4">
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">累计购买</div>
                <div class="text-2xl font-bold text-gray-800 mt-1">${selectedUnit ? `${totalConsQty} ${selectedUnit}` : `${consFiltered.length} 笔`}</div>
                <div class="text-xs text-gray-400 mt-1">共 ${consumablesAll.length} 笔耗材记录</div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">总花费</div>
                <div class="text-2xl font-bold text-emerald-600 mt-1">${fmtY(totalConsCost)}</div>
                <div class="text-xs text-gray-400 mt-1">${__tennisGearState.catFilter === 'all' ? '全部耗材分类' : escTopic(__tennisGearState.catFilter)}</div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">${selectedUnit ? `均价 / ${selectedUnit}` : '均价 / 笔'}</div>
                <div class="text-2xl font-bold text-indigo-600 mt-1">${fmtY(avgConsCost)}</div>
                <div class="text-xs text-gray-400 mt-1">按当前筛选计算</div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm">
                <div class="text-xs text-gray-400">当前剩余库存</div>
                <div class="text-2xl font-bold text-amber-600 mt-1">${inStockCount} <span class="text-sm font-normal text-gray-400">${selectedUnit || '件'}</span></div>
                <div class="text-xs text-gray-400 mt-1">未标库存的记录按满库存计</div>
            </div>
        </div>

        <div class="flex flex-wrap items-center gap-2">
            <button type="button" data-gear-cat-filter="all" class="chip ${__tennisGearState.catFilter === 'all' ? 'chip-active' : 'chip-normal'}">全部 (${consumablesAll.length})</button>
            ${cats.map(cat => {
                const cnt = consumablesAll.filter(r => (r.category || '网球') === cat).length;
                return `<button type="button" data-gear-cat-filter="${escTopic(cat)}" class="chip ${__tennisGearState.catFilter === cat ? 'chip-active' : 'chip-normal'}">${escTopic(cat)} (${cnt})</button>`;
            }).join('')}
        </div>

        ${consFiltered.length === 0 ? `
        <div class="bg-white rounded-2xl border border-gray-100 py-16 text-center text-gray-400">
            <div class="text-4xl mb-2">🎾</div>
            <div class="text-sm">${consumablesAll.length === 0 ? '暂无耗材购买记录，在手机端 TennisLog 上传同步后即可在此展示' : '该分类下暂无购买记录'}</div>
        </div>` : `
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
            ${consFiltered.map(r => {
                const cat = r.category || '网球';
                const unit = unitOf(cat);
                const qty = Number(r.cans || 0);
                const price = Number(r.price || 0);
                const unitPrice = qty > 0 ? price / qty : 0;
                const rem = r.remainingCans == null ? -1 : Number(r.remainingCans);
                const stockBadge = rem === 0
                    ? '<span class="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-400">已用完</span>'
                    : (rem > 0
                        ? `<span class="text-xs px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">余 ${rem}/${qty} ${unit}</span>`
                        : `<span class="text-xs px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-600">库存 ${qty} ${unit}</span>`);
                const specs = [];
                specs.push(`${qty} ${unit}`);
                if (cat === '网球' && r.ballsPerCan) specs.push(`${r.ballsPerCan}粒/罐`);
                if (cat === '网球线' && r.gauge) specs.push(r.gauge);
                if (cat === '网球线' && r.stringType) specs.push(r.stringType);
                const imgs = r.image_urls || [];
                return `
                <div class="bg-white rounded-2xl border border-gray-100 p-5 shadow-sm flex flex-col justify-between gap-3">
                    <div>
                        <div class="flex items-start justify-between gap-3">
                            <div class="min-w-0">
                                <div class="flex items-center gap-2 flex-wrap">
                                    <span class="text-xs px-2 py-0.5 rounded-full border font-medium ${catStyle(cat)}">${escTopic(cat)}</span>
                                    <span class="font-bold text-gray-800 text-base">${escTopic(r.brand || '')} ${escTopic(r.name || '')}</span>
                                </div>
                                <div class="text-xs text-gray-500 mt-1.5 flex flex-wrap items-center gap-2">
                                    <span>📦 ${escTopic(specs.join(' · '))}</span>
                                    ${r.channel ? `<span>🛒 ${escTopic(r.channel)}</span>` : ''}
                                    <span>📅 ${fmtDay(r.date)}</span>
                                </div>
                            </div>
                            <div class="text-right shrink-0">
                                <div class="text-lg font-bold text-rose-600">${fmtY(price)}</div>
                                ${qty > 0 ? `<div class="text-[11px] text-gray-400">${fmtY(unitPrice)}/${unit}</div>` : ''}
                                <div class="mt-1">${stockBadge}</div>
                            </div>
                        </div>
                        ${r.notes ? `<div class="mt-2.5 text-xs text-gray-600 bg-gray-50 rounded-xl px-3 py-2">📝 ${escTopic(r.notes)}</div>` : ''}
                    </div>
                    ${imgs.length ? `
                    <div class="flex items-center gap-2 flex-wrap pt-1">
                        ${imgs.map(u => `
                        <img src="${escTopic(u)}" data-gear-img="${escTopic(u)}" loading="lazy" class="w-16 h-16 object-cover rounded-xl border border-gray-200 cursor-pointer hover:ring-2 hover:ring-emerald-400 transition">`).join('')}
                    </div>` : ''}

                    <div class="flex items-center justify-end gap-2 pt-2 border-t border-gray-100">
                        <button type="button" data-gear-cons-edit="${r.id}" class="text-xs px-3 py-1 rounded-lg text-blue-600 hover:bg-blue-50 transition">✏️ 编辑</button>
                        <button type="button" data-gear-cons-del="${r.id}" class="text-xs px-2.5 py-1 rounded-lg text-rose-500 hover:bg-rose-50 transition">删除</button>
                    </div>
                </div>`;
            }).join('')}
        </div>`}
    </div>`;

    view.innerHTML = `
    <div class="space-y-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
                <h1 class="text-2xl font-bold text-gray-800">🧵 穿线 & 耗材</h1>
                <p class="text-xs text-gray-400 mt-1">与手机端 TennisLog 双向同步的穿线记录与网球耗材购买记录（自动关联约球使用时长）</p>
            </div>
            <div class="flex flex-wrap items-center gap-2.5">
                <div class="inline-flex bg-white p-1 rounded-xl border border-gray-200 shadow-sm">
                    <button type="button" data-gear-tab="stringing" class="px-4 py-1.5 text-sm rounded-lg font-medium transition ${activeTab === 'stringing' ? 'bg-emerald-500 text-white shadow-sm' : 'text-gray-600 hover:bg-gray-50'}">
                        🧵 穿线记录 (${stringingAll.length})
                    </button>
                    <button type="button" data-gear-tab="consumables" class="px-4 py-1.5 text-sm rounded-lg font-medium transition ${activeTab === 'consumables' ? 'bg-emerald-500 text-white shadow-sm' : 'text-gray-600 hover:bg-gray-50'}">
                        🎾 耗材购买 (${consumablesAll.length})
                    </button>
                </div>
                <button type="button" id="gearBtnAdd" class="px-4 py-2 text-sm rounded-xl bg-emerald-500 text-white hover:bg-emerald-600 font-medium shadow-sm transition">
                    ${activeTab === 'stringing' ? '➕ 新增穿线' : '➕ 新增耗材'}
                </button>
            </div>
        </div>

        ${activeTab === 'stringing' ? stringingSectionHtml : consumablesSectionHtml}
    </div>`;

    $$('[data-gear-tab]').forEach(btn => {
        btn.onclick = () => {
            __tennisGearState.tab = btn.dataset.gearTab;
            renderTennisGearView();
        };
    });
    $$('[data-gear-str-filter]').forEach(btn => {
        btn.onclick = () => {
            __tennisGearState.strFilter = btn.dataset.gearStrFilter;
            renderTennisGearView();
        };
    });
    $$('[data-gear-cat-filter]').forEach(btn => {
        btn.onclick = () => {
            __tennisGearState.catFilter = btn.dataset.gearCatFilter;
            renderTennisGearView();
        };
    });
    const addBtn = $('#gearBtnAdd');
    if (addBtn) {
        addBtn.onclick = () => {
            if (__tennisGearState.tab === 'stringing') openStringingEditorModal(null);
            else openConsumableEditorModal(null);
        };
    }
    $$('[data-gear-str-archive]').forEach(btn => {
        btn.onclick = () => {
            const id = Number(btn.dataset.gearStrArchive);
            const rec = stringingAll.find(x => Number(x.id) === id);
            if (rec) openStringingArchiveModal(rec);
        };
    });
    $$('[data-gear-str-edit]').forEach(btn => {
        btn.onclick = () => {
            const id = Number(btn.dataset.gearStrEdit);
            const rec = stringingAll.find(x => Number(x.id) === id);
            if (rec) openStringingEditorModal(rec);
        };
    });
    $$('[data-gear-str-del]').forEach(btn => {
        btn.onclick = async () => {
            const id = Number(btn.dataset.gearStrDel);
            if (!confirm('确定要删除这条穿线记录吗？')) return;
            try {
                await api('DELETE', '/api/tennis/gear/stringing/' + id);
                await renderTennisGear();
            } catch (e) {
                alert('删除失败：' + e.message);
            }
        };
    });
    $$('[data-gear-cons-edit]').forEach(btn => {
        btn.onclick = () => {
            const id = Number(btn.dataset.gearConsEdit);
            const rec = consumablesAll.find(x => Number(x.id) === id);
            if (rec) openConsumableEditorModal(rec);
        };
    });
    $$('[data-gear-cons-del]').forEach(btn => {
        btn.onclick = async () => {
            const id = Number(btn.dataset.gearConsDel);
            if (!confirm('确定要删除这条耗材购买记录吗？')) return;
            try {
                await api('DELETE', '/api/tennis/gear/consumables/' + id);
                await renderTennisGear();
            } catch (e) {
                alert('删除失败：' + e.message);
            }
        };
    });
    $$('[data-gear-img]').forEach(img => {
        img.onclick = () => {
            const url = img.dataset.gearImg;
            const ov = document.createElement('div');
            ov.className = 'fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4 cursor-pointer';
            ov.innerHTML = `<img src="${escTopic(url)}" class="max-w-[92vw] max-h-[90vh] object-contain rounded-xl shadow-2xl">`;
            ov.onclick = () => ov.remove();
            document.body.appendChild(ov);
        };
    });
}

function gearTsToDateInput(ts) {
    const d = ts ? new Date(Number(ts)) : new Date();
    if (isNaN(d.getTime())) return gearTsToDateInput(Date.now());
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function gearDateInputToTs(str) {
    if (!str) return Date.now();
    const d = new Date(str + 'T12:00:00');
    return isNaN(d.getTime()) ? Date.now() : d.getTime();
}

// 快捷归档弹窗（断线了 / 要换线 + 归档日期）
function openStringingArchiveModal(rec) {
    const root = $('#modalRoot');
    root.innerHTML = `
    <div class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4">
        <div class="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden">
            <div class="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
                <div>
                    <h3 class="font-bold text-gray-800 text-lg">✂️ 归档穿线记录</h3>
                    <div class="text-xs text-gray-400 mt-0.5">${escTopic(rec.brand || '')} ${escTopic(rec.stringName || '')} · ${escTopic(rec.racket || '')}</div>
                </div>
                <button type="button" id="gearArchClose" class="w-8 h-8 rounded-full hover:bg-gray-100 text-gray-500 text-lg flex items-center justify-center">×</button>
            </div>
            <div class="p-5 space-y-4 text-sm">
                <div>
                    <label class="block text-xs text-gray-500 mb-1">断线 / 换线日期</label>
                    <input id="gearArchDate" type="date" value="${gearTsToDateInput(Date.now())}" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                </div>
                <div>
                    <label class="block text-xs text-gray-500 mb-1.5">归档原因</label>
                    <div class="flex flex-wrap gap-2 mb-2">
                        <button type="button" data-arch-preset="断线了" class="chip chip-active">💥 断线了</button>
                        <button type="button" data-arch-preset="要换线" class="chip chip-normal">🔄 要换线</button>
                        <button type="button" data-arch-preset="掉磅剪线" class="chip chip-normal">✂️ 掉磅剪线</button>
                    </div>
                    <input id="gearArchReason" value="断线了" placeholder="可输入自定义原因" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                </div>
            </div>
            <div class="px-5 py-3.5 border-t border-gray-100 bg-gray-50 flex items-center justify-end gap-2">
                <button type="button" id="gearArchCancel" class="px-4 py-2 text-sm rounded-xl border border-gray-200 bg-white text-gray-600 hover:bg-gray-100">取消</button>
                <button type="button" id="gearArchSave" class="px-5 py-2 text-sm rounded-xl bg-amber-500 text-white hover:bg-amber-600 font-medium shadow-sm">确认归档</button>
            </div>
        </div>
    </div>`;

    const close = () => { root.innerHTML = ''; };
    $('#gearArchClose').onclick = close;
    $('#gearArchCancel').onclick = close;
    $$('[data-arch-preset]', root).forEach(btn => {
        btn.onclick = () => {
            $('#gearArchReason').value = btn.dataset.archPreset;
            $$('[data-arch-preset]', root).forEach(b => b.className = b === btn ? 'chip chip-active' : 'chip chip-normal');
        };
    });
    $('#gearArchSave').onclick = async () => {
        const btn = $('#gearArchSave');
        btn.disabled = true;
        btn.textContent = '保存中...';
        try {
            const reason = ($('#gearArchReason').value || '').trim() || '断线了';
            const archiveDate = gearDateInputToTs($('#gearArchDate').value);
            await api('PUT', '/api/tennis/gear/stringing/' + rec.id, {
                isArchived: true,
                archiveReason: reason,
                archiveDate,
            });
            close();
            await renderTennisGear();
        } catch (e) {
            alert('保存失败：' + e.message);
            btn.disabled = false;
            btn.textContent = '确认归档';
        }
    };
}

// 穿线记录完整新增/编辑弹窗（含状态切换、断线/换线日期与使用感受）
function openStringingEditorModal(rec) {
    const isEdit = Boolean(rec && rec.id);
    const allStr = (__tennisGearState.data && __tennisGearState.data.stringing_records) || [];
    const brands = [...new Set(allStr.map(x => x.brand).filter(Boolean))];
    const names = [...new Set(allStr.map(x => x.stringName).filter(Boolean))];
    const rackets = [...new Set(allStr.map(x => x.racket).filter(Boolean))];
    const stringers = [...new Set(allStr.map(x => x.stringer).filter(Boolean))];
    const feedbacks = rec && Array.isArray(rec.feedbacks) ? rec.feedbacks.map(f => ({ date: Number(f.date || Date.now()), content: String(f.content || '') })) : [];

    const root = $('#modalRoot');
    root.innerHTML = `
    <div class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4 overflow-y-auto">
        <div class="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[92vh] flex flex-col overflow-hidden">
            <div class="px-5 py-4 border-b border-gray-100 flex items-center justify-between shrink-0">
                <h3 class="font-bold text-gray-800 text-lg">${isEdit ? '✏️ 编辑穿线记录' : '➕ 新增穿线记录'}</h3>
                <button type="button" id="strEdClose" class="w-8 h-8 rounded-full hover:bg-gray-100 text-gray-500 text-lg flex items-center justify-center">×</button>
            </div>
            <div class="p-5 overflow-y-auto space-y-4 text-sm">
                <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">穿线日期</label>
                        <input id="strEdDate" type="date" value="${gearTsToDateInput(rec && rec.date)}" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">球线品牌</label>
                        <input id="strEdBrand" list="strBrandList" value="${escTopic(rec ? rec.brand : '')}" placeholder="如 Head / SOLINCO" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                        <datalist id="strBrandList">${brands.map(v => `<option value="${escTopic(v)}">`).join('')}</datalist>
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">球线名称</label>
                        <input id="strEdName" list="strNameList" value="${escTopic(rec ? rec.stringName : '')}" placeholder="如 HAWK TOUCH" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                        <datalist id="strNameList">${names.map(v => `<option value="${escTopic(v)}">`).join('')}</datalist>
                    </div>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">所用球拍</label>
                        <input id="strEdRacket" list="strRacketList" value="${escTopic(rec ? rec.racket : '')}" placeholder="如 Head speed mp" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                        <datalist id="strRacketList">${rackets.map(v => `<option value="${escTopic(v)}">`).join('')}</datalist>
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">竖线磅数 (Main)</label>
                        <input id="strEdMain" type="number" value="${rec ? (rec.tensionMain || 52) : 52}" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">横线磅数 (Cross)</label>
                        <input id="strEdCross" type="number" value="${rec ? (rec.tensionCross || 52) : 52}" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                    </div>
                </div>

                <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">线径</label>
                        <input id="strEdGauge" value="${escTopic(rec ? rec.gauge : '')}" placeholder="如 1.25" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">颜色</label>
                        <input id="strEdColor" value="${escTopic(rec ? rec.color : '')}" placeholder="如 岩灰色" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">球线价格（元）</label>
                        <input id="strEdPrice" type="number" step="0.01" min="0" value="${rec ? Number(rec.stringPrice || 0) : ''}" placeholder="0" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">穿线手工费（元）</label>
                        <input id="strEdFee" type="number" step="0.01" min="0" value="${rec ? Number(rec.serviceFee || 0) : ''}" placeholder="0" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                    </div>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">穿线师</label>
                        <input id="strEdStringer" list="strStringerList" value="${escTopic(rec ? rec.stringer : '')}" placeholder="如 MT网球场曹老板" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                        <datalist id="strStringerList">${stringers.map(v => `<option value="${escTopic(v)}">`).join('')}</datalist>
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">购买方式</label>
                        <select id="strEdOwn" class="w-full px-3 py-2 border border-gray-200 rounded-xl bg-white">
                            <option value="1" ${!rec || rec.isOwnString !== false ? 'selected' : ''}>自带线</option>
                            <option value="0" ${rec && rec.isOwnString === false ? 'selected' : ''}>店里购买</option>
                        </select>
                    </div>
                </div>

                <!-- 状态控制：在役 / 已归档（断线了 / 要换线 + 日期） -->
                <div class="border border-amber-200/80 bg-amber-50/40 rounded-xl p-3.5 space-y-3">
                    <div class="flex items-center justify-between flex-wrap gap-2">
                        <div class="font-semibold text-gray-700 text-xs">📌 球线状态</div>
                        <div class="inline-flex bg-white p-0.5 rounded-lg border border-gray-200 text-xs">
                            <button type="button" data-str-status="active" class="px-3 py-1 rounded-md font-medium transition ${!(rec && rec.isArchived) ? 'bg-emerald-500 text-white' : 'text-gray-600'}">在役中</button>
                            <button type="button" data-str-status="archived" class="px-3 py-1 rounded-md font-medium transition ${(rec && rec.isArchived) ? 'bg-amber-500 text-white' : 'text-gray-600'}">已归档（断线/换线）</button>
                        </div>
                    </div>
                    <div id="strArchiveFields" class="${(rec && rec.isArchived) ? '' : 'hidden'} grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                        <div>
                            <label class="block text-xs text-gray-500 mb-1">归档原因</label>
                            <div class="flex gap-1.5 mb-1.5">
                                <button type="button" data-str-reason="断线了" class="px-2 py-0.5 text-xs rounded-full bg-white border border-gray-200 hover:border-amber-400">💥 断线了</button>
                                <button type="button" data-str-reason="要换线" class="px-2 py-0.5 text-xs rounded-full bg-white border border-gray-200 hover:border-amber-400">🔄 要换线</button>
                                <button type="button" data-str-reason="掉磅剪线" class="px-2 py-0.5 text-xs rounded-full bg-white border border-gray-200 hover:border-amber-400">✂️ 掉磅剪线</button>
                            </div>
                            <input id="strEdArchReason" value="${escTopic((rec && rec.archiveReason) || '断线了')}" placeholder="如 断线了 / 要换线" class="w-full px-3 py-2 border border-gray-200 rounded-xl bg-white">
                        </div>
                        <div>
                            <label class="block text-xs text-gray-500 mb-1">断线 / 归档日期</label>
                            <input id="strEdArchDate" type="date" value="${gearTsToDateInput(rec && rec.archiveDate ? rec.archiveDate : Date.now())}" class="w-full px-3 py-2 border border-gray-200 rounded-xl bg-white mt-6">
                        </div>
                    </div>
                </div>

                <div>
                    <label class="block text-xs text-gray-500 mb-1">备注</label>
                    <textarea id="strEdNotes" rows="2" placeholder="穿线备注..." class="w-full px-3 py-2 border border-gray-200 rounded-xl">${escTopic(rec ? rec.notes : '')}</textarea>
                </div>

                <!-- 使用感受 -->
                <div class="border border-gray-100 bg-gray-50/70 rounded-xl p-3.5 space-y-2">
                    <div class="flex items-center justify-between">
                        <span class="text-xs font-semibold text-gray-600">💬 使用感受</span>
                        <button type="button" id="strAddFbBtn" class="text-xs px-2.5 py-1 rounded-lg bg-white border border-gray-200 hover:bg-gray-100 text-emerald-700">+ 添加一条感受</button>
                    </div>
                    <div id="strFbList" class="space-y-2"></div>
                </div>
            </div>
            <div class="px-5 py-3.5 border-t border-gray-100 bg-gray-50 flex items-center justify-end gap-2 shrink-0">
                <button type="button" id="strEdCancel" class="px-4 py-2 text-sm rounded-xl border border-gray-200 bg-white text-gray-600 hover:bg-gray-100">取消</button>
                <button type="button" id="strEdSave" class="px-5 py-2 text-sm rounded-xl bg-emerald-500 text-white hover:bg-emerald-600 font-medium shadow-sm">保存</button>
            </div>
        </div>
    </div>`;

    let isArchived = Boolean(rec && rec.isArchived);
    const updateStatusUI = () => {
        $$('[data-str-status]', root).forEach(b => {
            const st = b.dataset.strStatus;
            const active = (st === 'archived') === isArchived;
            b.className = 'px-3 py-1 rounded-md font-medium transition ' + (active ? (st === 'archived' ? 'bg-amber-500 text-white' : 'bg-emerald-500 text-white') : 'text-gray-600');
        });
        $('#strArchiveFields').classList.toggle('hidden', !isArchived);
    };
    $$('[data-str-status]', root).forEach(b => {
        b.onclick = () => { isArchived = (b.dataset.strStatus === 'archived'); updateStatusUI(); };
    });
    $$('[data-str-reason]', root).forEach(b => {
        b.onclick = () => { $('#strEdArchReason').value = b.dataset.strReason; };
    });

    const renderFbList = () => {
        const box = $('#strFbList');
        if (!feedbacks.length) {
            box.innerHTML = '<div class="text-xs text-gray-400 text-center py-2">暂无使用感受记录</div>';
            return;
        }
        box.innerHTML = feedbacks.map((fb, idx) => `
        <div class="flex items-center gap-2">
            <input type="date" data-fb-date="${idx}" value="${gearTsToDateInput(fb.date)}" class="px-2 py-1 text-xs border border-gray-200 rounded-lg bg-white shrink-0">
            <input type="text" data-fb-text="${idx}" value="${escTopic(fb.content)}" placeholder="记录此时手感..." class="flex-1 px-2.5 py-1 text-xs border border-gray-200 rounded-lg bg-white">
            <button type="button" data-fb-del="${idx}" class="text-xs text-rose-500 hover:text-rose-700 px-1.5">×</button>
        </div>`).join('');
        $$('[data-fb-date]', box).forEach(el => { el.onchange = () => { feedbacks[Number(el.dataset.fbDate)].date = gearDateInputToTs(el.value); }; });
        $$('[data-fb-text]', box).forEach(el => { el.oninput = () => { feedbacks[Number(el.dataset.fbText)].content = el.value; }; });
        $$('[data-fb-del]', box).forEach(el => { el.onclick = () => { feedbacks.splice(Number(el.dataset.fbDel), 1); renderFbList(); }; });
    };
    renderFbList();
    $('#strAddFbBtn').onclick = () => { feedbacks.push({ date: Date.now(), content: '' }); renderFbList(); };

    const close = () => { root.innerHTML = ''; };
    $('#strEdClose').onclick = close;
    $('#strEdCancel').onclick = close;
    $('#strEdSave').onclick = async () => {
        const brand = $('#strEdBrand').value.trim();
        const stringName = $('#strEdName').value.trim();
        const racket = $('#strEdRacket').value.trim();
        if (!brand || !stringName || !racket) return alert('请填写球线品牌、球线名称和所用球拍');
        const btn = $('#strEdSave');
        btn.disabled = true;
        btn.textContent = '保存中...';
        try {
            const payload = {
                date: gearDateInputToTs($('#strEdDate').value),
                brand,
                stringName,
                racket,
                tensionMain: parseInt($('#strEdMain').value || '52', 10) || 52,
                tensionCross: parseInt($('#strEdCross').value || '52', 10) || 52,
                gauge: $('#strEdGauge').value.trim(),
                color: $('#strEdColor').value.trim(),
                stringPrice: parseFloat($('#strEdPrice').value || '0') || 0,
                serviceFee: parseFloat($('#strEdFee').value || '0') || 0,
                stringer: $('#strEdStringer').value.trim(),
                isOwnString: $('#strEdOwn').value === '1',
                notes: $('#strEdNotes').value.trim(),
                isArchived,
                archiveReason: isArchived ? ($('#strEdArchReason').value.trim() || '断线了') : null,
                archiveDate: isArchived ? gearDateInputToTs($('#strEdArchDate').value) : null,
                feedbacks: feedbacks.filter(f => f.content.trim()).sort((a, b) => a.date - b.date),
            };
            if (isEdit) {
                await api('PUT', '/api/tennis/gear/stringing/' + rec.id, payload);
            } else {
                await api('POST', '/api/tennis/gear/stringing', payload);
            }
            close();
            await renderTennisGear();
        } catch (e) {
            alert('保存失败：' + e.message);
            btn.disabled = false;
            btn.textContent = '保存';
        }
    };
}

// 网球耗材购买新增/编辑弹窗
function openConsumableEditorModal(rec) {
    const isEdit = Boolean(rec && rec.id);
    const curCat = (rec && rec.category) || '网球';
    const root = $('#modalRoot');
    root.innerHTML = `
    <div class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4 overflow-y-auto">
        <div class="bg-white rounded-2xl shadow-2xl w-full max-w-xl overflow-hidden">
            <div class="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
                <h3 class="font-bold text-gray-800 text-lg">${isEdit ? '✏️ 编辑耗材购买' : '➕ 新增耗材购买'}</h3>
                <button type="button" id="consEdClose" class="w-8 h-8 rounded-full hover:bg-gray-100 text-gray-500 text-lg flex items-center justify-center">×</button>
            </div>
            <div class="p-5 space-y-4 text-sm">
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">耗材分类</label>
                        <select id="consEdCat" class="w-full px-3 py-2 border border-gray-200 rounded-xl bg-white">
                            ${['网球', '网球线', '手胶/吸汗带', '其他配件'].map(c => `<option value="${c}" ${curCat === c ? 'selected' : ''}>${c}</option>`).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">购买日期</label>
                        <input id="consEdDate" type="date" value="${gearTsToDateInput(rec && rec.date)}" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                    </div>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">品牌</label>
                        <input id="consEdBrand" value="${escTopic(rec ? rec.brand : '')}" placeholder="如 Head / Wilson / 欧帝尔" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">名称 / 型号</label>
                        <input id="consEdName" value="${escTopic(rec ? rec.name : '')}" placeholder="如 Hawk Touch / 欧帝尔passion" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                    </div>
                </div>
                <div class="grid grid-cols-3 gap-3">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">购买数量</label>
                        <input id="consEdCans" type="number" min="1" value="${rec ? (rec.cans || 1) : 1}" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">当前剩余库存</label>
                        <input id="consEdRem" type="number" min="-1" value="${rec && rec.remainingCans != null ? rec.remainingCans : -1}" placeholder="-1=满库存, 0=用完" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">总花费（元）</label>
                        <input id="consEdPrice" type="number" step="0.01" min="0" value="${rec ? Number(rec.price || 0) : ''}" placeholder="0" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                    </div>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">几粒装（网球）</label>
                        <input id="consEdBpc" type="number" min="1" value="${rec ? (rec.ballsPerCan || 3) : 3}" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">线径（网球线）</label>
                        <input id="consEdGauge" value="${escTopic(rec ? rec.gauge : '')}" placeholder="如 1.25mm" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">球线类型</label>
                        <select id="consEdStrType" class="w-full px-3 py-2 border border-gray-200 rounded-xl bg-white">
                            <option value="">-</option>
                            ${['聚酯硬线', '仿羊肠线', '羊肠线', '复合线', '其他'].map(t => `<option value="${t}" ${rec && rec.stringType === t ? 'selected' : ''}>${t}</option>`).join('')}
                        </select>
                    </div>
                </div>
                <div>
                    <label class="block text-xs text-gray-500 mb-1">购买渠道</label>
                    <input id="consEdChannel" value="${escTopic(rec ? rec.channel : '')}" placeholder="如 天猫 / 京东 / 拼多多" class="w-full px-3 py-2 border border-gray-200 rounded-xl">
                </div>
                <div>
                    <label class="block text-xs text-gray-500 mb-1">备注</label>
                    <textarea id="consEdNotes" rows="2" class="w-full px-3 py-2 border border-gray-200 rounded-xl">${escTopic(rec ? rec.notes : '')}</textarea>
                </div>
            </div>
            <div class="px-5 py-3.5 border-t border-gray-100 bg-gray-50 flex items-center justify-end gap-2">
                <button type="button" id="consEdCancel" class="px-4 py-2 text-sm rounded-xl border border-gray-200 bg-white text-gray-600 hover:bg-gray-100">取消</button>
                <button type="button" id="consEdSave" class="px-5 py-2 text-sm rounded-xl bg-emerald-500 text-white hover:bg-emerald-600 font-medium shadow-sm">保存</button>
            </div>
        </div>
    </div>`;

    const close = () => { root.innerHTML = ''; };
    $('#consEdClose').onclick = close;
    $('#consEdCancel').onclick = close;
    $('#consEdSave').onclick = async () => {
        const name = $('#consEdName').value.trim();
        if (!name) return alert('请填写耗材名称/型号');
        const btn = $('#consEdSave');
        btn.disabled = true;
        btn.textContent = '保存中...';
        try {
            const payload = {
                category: $('#consEdCat').value,
                date: gearDateInputToTs($('#consEdDate').value),
                brand: $('#consEdBrand').value.trim(),
                name,
                cans: parseInt($('#consEdCans').value || '1', 10) || 1,
                remainingCans: parseInt($('#consEdRem').value || '-1', 10),
                price: parseFloat($('#consEdPrice').value || '0') || 0,
                ballsPerCan: parseInt($('#consEdBpc').value || '3', 10) || 3,
                gauge: $('#consEdGauge').value.trim(),
                stringType: $('#consEdStrType').value,
                channel: $('#consEdChannel').value.trim(),
                notes: $('#consEdNotes').value.trim(),
            };
            if (isNaN(payload.remainingCans)) payload.remainingCans = -1;
            if (isEdit) {
                await api('PUT', '/api/tennis/gear/consumables/' + rec.id, payload);
            } else {
                await api('POST', '/api/tennis/gear/consumables', payload);
            }
            close();
            await renderTennisGear();
        } catch (e) {
            alert('保存失败：' + e.message);
            btn.disabled = false;
            btn.textContent = '保存';
        }
    };
}

// 比赛观看详情页（hash 路由）
async function renderMatchWatchingDetail(id) {
    const view = $('#view');
    view.innerHTML = '<div class="text-gray-400 py-20 text-center">加载中...</div>';
    const records = await api('GET','/api/tennis/match-watching').catch(() => []) || [];
    const r = records.find(x => String(x.id) === String(id));
    if (!r) {
        view.innerHTML = `<div class="py-20 text-center text-gray-400"><div class="text-4xl mb-3">😕</div><div>记录不存在或已删除</div><a href="#/tennis/match-watching" class="text-blue-500 mt-4 inline-block">← 返回比赛观看</a></div>`;
        return;
    }

    const fmtDate = ts => ts ? new Date(ts).toLocaleDateString('zh-CN', {year:'numeric',month:'long',day:'numeric'}) : '-';
    const money = p => p > 0 ? `¥${p}` : '免费';
    const mediaList = parseMediaList(r.image_paths);
    const cover = r.cover_image_path || '';
    const coverUrl = cover ? mediaUrl(cover) : '';
    // 区分图片和视频
    const imgFiles = mediaList.filter(p => !/\.(mp4|mov|mkv|webm|3gp|m4v|avi)$/i.test(p));
    const vidFiles = mediaList.filter(p => /\.(mp4|mov|mkv|webm|3gp|m4v|avi)$/i.test(p));

    // 详情页顶栏封面
    let topCover = '';
    if (coverUrl) {
        topCover = `<img src="${coverUrl}" class="w-full h-64 object-cover">`;
    } else if (imgFiles.length) {
        topCover = `<img src="${imgFiles[0]}" class="w-full h-64 object-cover">`;
    } else if (vidFiles.length) {
        topCover = `<video src="${vidFiles[0]}" preload="metadata" muted class="w-full h-64 object-cover pointer-events-none"></video>`;
    }

    // 视频播放器区
    const videosHtml = vidFiles.length ? vidFiles.map(p => {
        const u = p;
        return `<div class="bg-black rounded-xl overflow-hidden"><video src="${u}" controls preload="metadata" class="w-full max-h-[480px] bg-black"></video></div>`;
    }).join('') : '';

    // 图片画廊
    const imgsHtml = imgFiles.length ? `<div class="grid grid-cols-2 sm:grid-cols-3 gap-2">${imgFiles.map((p, i) => {
        return `<img src="${p}" data-mwimg="${i}" class="w-full rounded-xl hover:opacity-90 cursor-pointer">`;
    }).join('')}</div>` : '';

    view.innerHTML = `
    <div class="mb-5 flex items-center gap-3">
        <button onclick="location.hash='#/tennis/match-watching'" class="w-9 h-9 rounded-lg border border-gray-200 hover:bg-gray-50 text-gray-600">←</button>
        <div>
            <h1 class="text-2xl font-bold text-gray-800">🏀 ${r.title || '未命名'}</h1>
            <p class="text-gray-400 text-sm mt-1">${fmtDate(r.timestamp)}</p>
        </div>
    </div>

    <div class="bg-white rounded-2xl border border-gray-100 overflow-hidden">
        ${topCover || '<div class="h-[104px] bg-gradient-to-r from-blue-400 to-purple-400"></div>'}

        <div class="p-6">
            <div class="grid grid-cols-2 gap-6 mb-6">
                <div>
                    <div class="text-xs text-gray-400 mb-1">📍 地点</div>
                    <div class="text-gray-800">${r.location || '—'}</div>
                </div>
                <div>
                    <div class="text-xs text-gray-400 mb-1">💰 票价</div>
                    <div class="text-gray-800 font-semibold">${money(r.price)}</div>
                </div>
            </div>

            ${videosHtml ? `
            <div class="mb-6">
                <div class="text-xs text-gray-400 mb-2">🎬 视频 (${vidFiles.length})</div>
                <div class="space-y-3">${videosHtml}</div>
            </div>` : ''}

            ${r.description ? `
            <div class="mb-6">
                <div class="text-xs text-gray-400 mb-2">📋 描述</div>
                <div class="text-sm text-gray-700 whitespace-pre-wrap leading-relaxed bg-gray-50 rounded-lg p-4">${r.description}</div>
            </div>` : ''}

            ${r.notes ? `
            <div class="mb-6">
                <div class="text-xs text-gray-400 mb-2">📝 备注</div>
                <div class="text-sm text-amber-700 whitespace-pre-wrap bg-amber-50 rounded-lg p-4">${r.notes}</div>
            </div>` : ''}

            ${imgsHtml ? `
            <div>
                <div class="text-xs text-gray-400 mb-2">📷 图片 (${imgFiles.length})</div>
                ${imgsHtml}
            </div>` : ''}
        </div>
    </div>`;

    // 图片点击 → 当前页灯箱浏览
    $$('[data-mwimg]').forEach(img => {
        img.onclick = () => openImagePreview(imgFiles, parseInt(img.dataset.mwimg));
    });
}

// ========== 网球照片 ==========
// 网球照片大图/小图模式（记住用户选择）
let tennisPhotoSmall = localStorage.getItem('tennisPhotoSmall') === '1';

function toggleTennisPhotoSize() {
    tennisPhotoSmall = !tennisPhotoSmall;
    localStorage.setItem('tennisPhotoSmall', tennisPhotoSmall ? '1' : '0');
    const g = document.getElementById('photoGrid');
    if (g) {
        g.className = tennisPhotoSmall
            ? 'grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-7 xl:grid-cols-8 gap-1.5'
            : 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3';
    }
    $$('.tennis-photo-cap').forEach(c => c.classList.toggle('hidden', tennisPhotoSmall));
    const btn = document.getElementById('tennisPhotoSizeBtn');
    if (btn) btn.textContent = tennisPhotoSmall ? '🔳 大图模式' : '🔹 小图模式';
}

async function renderTennisPhotos() {
    const view = $('#view');
    const rawPhotos = await api('GET','/api/tennis/photos').catch(() => []) || [];
    // 过滤掉混入的视频文件（如 .mp4），避免 <img> 空耗流量下载几十 MB 视频导致卡顿
    const photos = rawPhotos.filter(p => !/\.(mp4|mov|m4v|avi|mkv|webm)$/i.test(p.path || ''));

    const sourceBadge = s => ({ records:'🎾 约球', courts:'🏟️ 场地', match_watching:'🏀 观赛' }[s] || s);
    const fmtDate = ts => ts ? new Date(ts).toLocaleDateString('zh-CN') : '';

    if (photos.length === 0) {
        view.innerHTML = `
        <div class="mb-5"><h1 class="text-2xl font-bold text-gray-800">🖼️ 网球照片</h1></div>
        <div class="text-center py-20 text-gray-400">
            <div class="text-5xl mb-3">📷</div>
            <div>还没有照片</div>
            <div class="text-xs mt-2">在约球/场地/观赛记录中添加图片后，同步到服务器就能在这里看到</div>
        </div>`;
        return;
    }

    view.innerHTML = `
    <div class="mb-5 flex items-center justify-between">
        <div>
            <h1 class="text-2xl font-bold text-gray-800">🖼️ 网球照片</h1>
            <p class="text-gray-400 text-sm mt-1">共 ${photos.length} 张 · 来自约球/场地/观赛记录</p>
        </div>
        <button id="tennisPhotoSizeBtn" onclick="toggleTennisPhotoSize()" class="px-3 py-1.5 text-sm rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-gray-600 shrink-0">${tennisPhotoSmall ? '🔳 大图模式' : '🔹 小图模式'}</button>
    </div>
    <div class="${tennisPhotoSmall ? 'grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-7 xl:grid-cols-8 gap-1.5' : 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3'}" id="photoGrid">
        ${photos.map((p, i) => {
            const thumbUrl = mediaThumbUrl(p.path, 720);
            const tip = [sourceBadge(p.source), p.caption, fmtDate(p.timestamp)].filter(Boolean).join(' · ');
            return `
            <div class="bg-white rounded-xl overflow-hidden border border-gray-100 hover:shadow-md transition cursor-pointer group" style="content-visibility:auto; contain-intrinsic-size:200px;" data-pidx="${i}" title="${escTopic(tip)}">
                <div class="aspect-square bg-gray-100 overflow-hidden">
                    <img src="${thumbUrl}" class="w-full h-full object-cover" loading="lazy" decoding="async" onerror="this.parentElement.style.display='none'">
                </div>
                <div class="tennis-photo-cap p-2 bg-gray-50 text-xs ${tennisPhotoSmall ? 'hidden' : ''}">
                    <span class="text-gray-500">${sourceBadge(p.source)}</span>
                    ${p.caption ? `<span class="text-gray-700 ml-1">· ${p.caption}</span>` : ''}
                    ${p.timestamp ? `<div class="text-gray-400 mt-1">${fmtDate(p.timestamp)}</div>` : ''}
                </div>
            </div>`;
        }).join('')}
    </div>
    <!-- 灯箱 -->
    <div id="lightbox" class="fixed inset-0 bg-black/90 z-50 hidden items-center justify-center p-4" onclick="this.classList.add('hidden'); this.classList.remove('flex')">
        <img id="lightboxImg" class="max-w-full max-h-full object-contain">
        <button class="absolute top-4 right-4 text-white text-2xl bg-black/50 w-10 h-10 rounded-full" onclick="this.closest('#lightbox').classList.add('hidden'); this.closest('#lightbox').classList.remove('flex')">✕</button>
    </div>`;

    // 点击图片灯箱
    const lb = $('#lightbox');
    const lbImg = $('#lightboxImg');
    $$('[data-pidx]').forEach(el => {
        el.onclick = () => {
            const p = photos[+el.dataset.pidx];
            lbImg.src = mediaUrl(p.path);
            lb.classList.remove('hidden');
            lb.classList.add('flex');
        };
    });
}

// ========== 饮食照片墙 ==========
// 美食照片大图/小图模式（记住用户选择）
let dietPhotoSmall = localStorage.getItem('dietPhotoSmall') === '1';

function toggleDietPhotoSize() {
    dietPhotoSmall = !dietPhotoSmall;
    localStorage.setItem('dietPhotoSmall', dietPhotoSmall ? '1' : '0');
    $$('.diet-photo-grid').forEach(g => {
        g.className = dietPhotoSmall
            ? 'diet-photo-grid grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-7 gap-1.5'
            : 'diet-photo-grid grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3';
    });
    $$('.diet-photo-cap').forEach(c => c.classList.toggle('hidden', dietPhotoSmall));
    const btn = document.getElementById('dietPhotoSizeBtn');
    if (btn) btn.textContent = dietPhotoSmall ? '🔳 大图模式' : '🔹 小图模式';
}

async function renderDietPhotos() {
    const view = $('#view');
    const photos = await api('GET','/api/diet/photos').catch(() => []) || [];

    const mealIcon = m => ({'早餐':'🌅','午餐':'☀️','晚餐':'🌙','加餐':'🍎','夜宵':'🌃'}[m] || '🍽️');
    const fmtDate = ts => ts ? new Date(ts).toLocaleDateString('zh-CN') : '';

    // 按年月分组
    const byMonth = {};
    photos.forEach(p => {
        const d = new Date(p.timestamp);
        const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
        (byMonth[key] ||= []).push(p);
    });
    const months = Object.keys(byMonth).sort((a,b)=>b.localeCompare(a));

    if (photos.length === 0) {
        view.innerHTML = `
        <div class="mb-5"><h1 class="text-2xl font-bold text-gray-800">🖼️ 美食照片</h1></div>
        <div class="text-center py-20 text-gray-400">
            <div class="text-5xl mb-3">📷</div>
            <div>还没有照片</div>
            <div class="text-xs mt-2">在新增饮食记录时添加图片后，这里会自动展示</div>
        </div>`;
        return;
    }

    view.innerHTML = `
    <div class="mb-5 flex items-center justify-between">
        <div>
            <h1 class="text-2xl font-bold text-gray-800">🖼️ 美食照片</h1>
            <p class="text-gray-400 text-sm mt-1">共 ${photos.length} 张 · 来自 ${new Set(photos.map(p=>p.source_id)).size} 条饮食记录</p>
        </div>
        <button id="dietPhotoSizeBtn" onclick="toggleDietPhotoSize()" class="px-3 py-1.5 text-sm rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-gray-600 shrink-0">${dietPhotoSmall ? '🔳 大图模式' : '🔹 小图模式'}</button>
    </div>
    ${months.map(m => `
        <div class="mb-4">
            <div class="text-xs font-semibold text-gray-500 mb-2 flex items-center gap-2">
                <span class="w-1 h-4 bg-gradient-to-b from-orange-400 to-amber-500 rounded"></span>
                ${m.replace('-',' 年 ')} 月
                <span class="text-gray-400 font-normal">· ${byMonth[m].length} 张</span>
            </div>
            <div class="diet-photo-grid ${dietPhotoSmall ? 'grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-7 gap-1.5' : 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3'}">
                ${byMonth[m].map((p, i) => {
                    const baseThumb = mediaThumbUrl(p.path, 720);
                    const thumbUrl = p.mtime ? `${baseThumb}${baseThumb.includes('?') ? '&' : '?'}_r=${p.mtime}` : baseThumb;
                    const globalIdx = photos.indexOf(p);
                    return `
                    <div class="bg-white rounded-xl overflow-hidden border border-gray-100 hover:shadow-md transition cursor-pointer group" style="content-visibility:auto; contain-intrinsic-size:200px;" data-pidx="${globalIdx}">
                        <div class="aspect-square bg-gray-100 overflow-hidden">
                            <img src="${thumbUrl}" class="w-full h-full object-cover" loading="lazy" decoding="async" onerror="const card=this.closest('[data-pidx]'); if(card) card.style.display='none';">
                        </div>
                        <div class="diet-photo-cap p-2 bg-gray-50 text-xs ${dietPhotoSmall ? 'hidden' : ''}">
                            ${p.meal_type ? `<span class="mr-1">${mealIcon(p.meal_type)}</span>` : ''}
                            ${p.caption ? `<span class="text-gray-700">${p.caption}</span>` : ''}
                            ${p.timestamp ? `<div class="text-gray-400 mt-1">${fmtDate(p.timestamp)}</div>` : ''}
                        </div>
                    </div>`;
                }).join('')}
            </div>
        </div>
    `).join('')}
    <!-- 灯箱（支持一键左转/右转 90° 保存并实时更新缩略图） -->
    <div id="dietLightbox" class="fixed inset-0 bg-black/90 z-50 hidden flex-col items-center justify-center p-4">
        <div class="absolute top-4 left-4 right-4 flex items-center justify-between gap-2 z-10" onclick="event.stopPropagation()">
            <div id="dietLbCaption" class="text-white/90 text-xs sm:text-sm truncate max-w-[45vw]"></div>
            <div class="flex items-center gap-2 shrink-0">
                <button type="button" id="dietLbRotL" class="px-3 py-1.5 rounded-full bg-white/15 hover:bg-white/25 text-white text-xs sm:text-sm font-medium transition">↺ 左转 90°</button>
                <button type="button" id="dietLbRotR" class="px-3 py-1.5 rounded-full bg-emerald-500/90 hover:bg-emerald-500 text-white text-xs sm:text-sm font-medium transition">↻ 右转 90°</button>
                <button type="button" id="dietLbClose" class="text-white text-xl bg-white/15 hover:bg-white/25 w-9 h-9 rounded-full flex items-center justify-center">✕</button>
            </div>
        </div>
        <img id="dietLightboxImg" class="max-w-[92vw] max-h-[82vh] object-contain rounded-lg shadow-2xl" onclick="event.stopPropagation()">
        <button type="button" id="dietLbPrev" class="fixed left-4 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/15 hover:bg-white/30 text-white text-2xl flex items-center justify-center" onclick="event.stopPropagation()">‹</button>
        <button type="button" id="dietLbNext" class="fixed right-4 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/15 hover:bg-white/30 text-white text-2xl flex items-center justify-center" onclick="event.stopPropagation()">›</button>
        <div id="dietLbToast" class="fixed bottom-6 left-1/2 -translate-x-1/2 px-4 py-1.5 rounded-full bg-black/75 text-white text-xs hidden"></div>
    </div>`;

    // 点击图片灯箱 + 一键旋转保存
    const lb = $('#dietLightbox');
    const lbImg = $('#dietLightboxImg');
    const lbCap = $('#dietLbCaption');
    const lbToast = $('#dietLbToast');
    const rotCacheVer = {};
    let curIdx = -1;

    const showToast = msg => {
        lbToast.textContent = msg;
        lbToast.classList.remove('hidden');
        clearTimeout(lbToast._t);
        lbToast._t = setTimeout(() => lbToast.classList.add('hidden'), 1800);
    };

    const withVer = (u, v) => v ? (u + (u.includes('?') ? '&' : '?') + '_r=' + v) : u;

    const openLb = idx => {
        if (!photos.length) return;
        curIdx = ((idx % photos.length) + photos.length) % photos.length;
        const p = photos[curIdx];
        const v = rotCacheVer[p.path] || p.mtime || 0;
        lbImg.src = withVer(mediaUrl(p.path), v);
        lbCap.textContent = `${curIdx + 1} / ${photos.length} · ${p.caption || ''} ${p.timestamp ? '(' + fmtDate(p.timestamp) + ')' : ''}`;
        lb.classList.remove('hidden');
        lb.classList.add('flex');
    };
    const closeLb = () => {
        lb.classList.add('hidden');
        lb.classList.remove('flex');
    };

    lb.onclick = closeLb;
    $('#dietLbClose').onclick = e => { e.stopPropagation(); closeLb(); };
    $('#dietLbPrev').onclick = e => { e.stopPropagation(); openLb(curIdx - 1); };
    $('#dietLbNext').onclick = e => { e.stopPropagation(); openLb(curIdx + 1); };

    const rotateCurrent = async degrees => {
        if (curIdx < 0 || !photos[curIdx]) return;
        const p = photos[curIdx];
        const btnL = $('#dietLbRotL');
        const btnR = $('#dietLbRotR');
        btnL.disabled = btnR.disabled = true;
        showToast('正在旋转并保存...');
        try {
            const res = await api('POST', '/api/diet/photos/rotate', { path: p.path, degrees });
            const v = (res && res.v) || Date.now();
            rotCacheVer[p.path] = v;
            p.mtime = v;
            lbImg.src = withVer(mediaUrl(p.path), v);
            // 同步刷新页面网格中所有引用该路径的缩略图
            photos.forEach((item, idx) => {
                if (item.path === p.path) {
                    item.mtime = v;
                    const cardImg = document.querySelector(`[data-pidx="${idx}"] img`);
                    if (cardImg) cardImg.src = withVer(mediaThumbUrl(p.path, 720), v);
                }
            });
            showToast('✅ 已旋转并保存');
        } catch (err) {
            showToast('❌ 旋转失败：' + (err.message || err));
        } finally {
            btnL.disabled = btnR.disabled = false;
        }
    };
    $('#dietLbRotL').onclick = e => { e.stopPropagation(); rotateCurrent(270); };
    $('#dietLbRotR').onclick = e => { e.stopPropagation(); rotateCurrent(90); };

    $$('[data-pidx]').forEach(el => {
        el.onclick = () => openLb(+el.dataset.pidx);
    });
}

// ========== AI 问答报告 ==========
async function renderAIReports() {
    const view = $('#view');
    const reports = await api('GET','/api/tennis/ai-reports').catch(() => []) || [];

    const fmtDate = ts => new Date(ts).toLocaleString('zh-CN', { year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' });

    if (reports.length === 0) {
        view.innerHTML = `
        <div class="mb-5"><h1 class="text-2xl font-bold text-gray-800">💬 AI 问答统计</h1></div>
        <div class="text-center py-20 text-gray-400">
            <div class="text-5xl mb-3">🤖</div>
            <div>还没有 AI 问答记录</div>
            <div class="text-xs mt-2">在手机端 TennisLog 使用 AI 分析后，同步到服务器就能在这里看到</div>
        </div>`;
        return;
    }

    const list = reports.map(r => `
    <details class="bg-white rounded-xl border border-gray-100 hover:shadow-sm transition group">
        <summary class="p-4 cursor-pointer flex items-start gap-3 list-none">
            <div class="w-9 h-9 rounded-full bg-gradient-to-br from-purple-100 to-blue-100 flex items-center justify-center shrink-0 text-lg">🤖</div>
            <div class="flex-1 min-w-0">
                <div class="text-sm font-medium text-gray-800 line-clamp-1">${r.summary || 'AI 报告'}</div>
                <div class="text-xs text-gray-400 mt-1">${fmtDate(r.timestamp)}</div>
            </div>
            <div class="text-gray-300 group-open:rotate-180 transition text-xl">⌄</div>
        </summary>
        <div class="px-4 pb-4 pt-0">
            <div class="bg-gray-50 rounded-lg p-3 text-sm text-gray-700 whitespace-pre-wrap leading-relaxed max-h-96 overflow-auto">${r.content}</div>
        </div>
    </details>`).join('');

    view.innerHTML = `
    <div class="mb-5">
        <h1 class="text-2xl font-bold text-gray-800">💬 AI 问答统计</h1>
        <p class="text-gray-400 text-sm mt-1">共 ${reports.length} 条 AI 报告</p>
    </div>
    <div class="space-y-3">${list}</div>`;
}

// 场地管理：按打球次数降序，支持查看手机端上传的球场照片
async function renderTennisCourts() {
    const view = $('#view');
    const [courts, records] = await Promise.all([
        api('GET','/api/tennis/courts').catch(() => []),
        api('GET','/api/tennis/records').catch(() => []),
    ]);
    // 统计每个球场的打球次数 + 最近一次打球时间（未取消的约球，按 court_id 关联）
    const countMap = {};
    const lastMap = {};
    (records || []).forEach(r => {
        if (r.is_cancelled !== 0 || !r.court_id) return;
        countMap[r.court_id] = (countMap[r.court_id] || 0) + 1;
        if (!lastMap[r.court_id] || (r.timestamp || 0) > lastMap[r.court_id]) lastMap[r.court_id] = r.timestamp || 0;
    });
    // 次数降序；次数相同则按最近打球日期降序；再相同按 id 升序保持稳定
    const sorted = (courts || []).slice().sort((a, b) =>
        (countMap[b.id] || 0) - (countMap[a.id] || 0)
        || (lastMap[b.id] || 0) - (lastMap[a.id] || 0)
        || a.id - b.id
    );

    // 球场名称颜色循环，避免每个都一样
    const nameColors = ['text-rose-600','text-orange-600','text-amber-600','text-emerald-600','text-teal-600','text-sky-600','text-indigo-600','text-purple-600','text-pink-600','text-lime-700'];
    // 球场类型 → 标签背景色
    const typeBg = {
        '室外': 'bg-emerald-50 text-emerald-600',
        '室内': 'bg-sky-50 text-sky-600',
        '半室内': 'bg-violet-50 text-violet-600',
        '红土': 'bg-orange-50 text-orange-600',
        '硬地': 'bg-blue-50 text-blue-600',
        '草地': 'bg-green-50 text-green-600',
    };
    const parseImgs = s => (s || '').split(/[\n,]/).map(x => x.trim()).filter(Boolean);
    const imgUrl = p => '/api/media/stored/' + p;
    const splitTags = s => String(s || '').split(/[,，、]/).map(x => x.trim()).filter(Boolean);

    const cards = sorted.map((c, i) => {
        const cnt = countMap[c.id] || 0;
        const colorCls = nameColors[i % nameColors.length];
        const imgs = parseImgs(c.image_paths);

        const tags = [];
        splitTags(c.type).forEach(t => {
            tags.push(`<span class="text-[11px] px-2 py-0.5 rounded-full ${typeBg[t] || 'bg-gray-100 text-gray-500'}">${escTopic(t)}</span>`);
        });
        if (c.rating) tags.push(`<span class="text-[11px] px-2 py-0.5 rounded-full bg-amber-50 text-amber-600">⭐ ${c.rating}</span>`);
        splitTags(c.facilities).forEach(f => tags.push(`<span class="text-[11px] px-2 py-0.5 rounded-full bg-slate-50 text-slate-500">${escTopic(f)}</span>`));
        splitTags(c.other_tags).forEach(f => tags.push(`<span class="text-[11px] px-2 py-0.5 rounded-full bg-slate-50 text-slate-500">${escTopic(f)}</span>`));

        const photosHtml = imgs.length ? `
            <div class="mt-3 pt-3 border-t border-gray-50">
                <div class="flex items-center justify-between mb-1.5">
                    <span class="text-[11px] text-gray-400">📷 球场照片</span>
                    <span class="text-[10px] text-gray-300">${imgs.length} 张</span>
                </div>
                <div class="grid grid-cols-4 gap-1.5">
                    ${imgs.slice(0, 4).map((p, j) => `<img src="${imgUrl(p)}" data-cimg="${c.id}" data-cimgi="${j}" class="w-full aspect-square object-cover rounded-lg border border-gray-100 cursor-pointer hover:opacity-90" loading="lazy">`).join('')}
                </div>
            </div>` : '';

        return `
        <div class="group cursor-pointer bg-white rounded-2xl border border-gray-100 p-4 hover:shadow-md transition relative break-inside-avoid mb-3" data-court="${c.id}" data-courtname="${escTopic(c.name)}">
            <div class="absolute top-3 right-3 flex flex-col items-center justify-center w-11 h-11 rounded-full bg-gradient-to-br from-blue-50 to-indigo-50 ring-1 ring-blue-100">
                <span class="text-lg font-bold text-blue-600 leading-none">${cnt}</span>
                <span class="text-[9px] text-blue-400 mt-0.5">场</span>
            </div>
            <div class="pr-14">
                <div class="flex items-center gap-1">
                    <div class="font-semibold truncate ${colorCls} flex-1 min-w-0" title="${escTopic(c.name)}">${escTopic(c.name)}</div>
                    <button data-cedit="${c.id}" class="opacity-0 group-hover:opacity-100 transition w-6 h-6 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-500 text-xs flex items-center justify-center shrink-0" title="编辑场地信息">✎</button>
                </div>
                ${c.location ? `<div class="text-xs text-gray-400 mt-1 truncate">📍 ${escTopic(c.location)}</div>` : ''}
                ${tags.length ? `<div class="flex flex-wrap gap-1.5 mt-2">${tags.join('')}</div>` : ''}
            </div>
            ${photosHtml}
        </div>`;
    }).join('');

    view.innerHTML = `
    <div class="flex items-center justify-between mb-4">
        <h1 class="text-2xl font-bold">🏟️ 场地管理</h1>
        <button id="court_add" class="inline-flex items-center gap-1.5 px-4 py-2 text-sm bg-blue-500 text-white rounded-lg hover:bg-blue-600 transition shadow-sm">
            <span class="text-base leading-none">➕</span> 新增场地
        </button>
    </div>
    <div class="text-sm text-gray-400 mb-4">共 ${sorted.length} 个球场 · 按打球次数从多到少，次数相同按最近打球日期排序</div>
    ${sorted.length === 0 ? '<div class="text-center text-gray-400 py-20">暂无场地</div>' : `
    <div class="columns-1 md:columns-2 lg:columns-3 gap-3">
        ${cards}
    </div>`}`;

    // 球场照片灯箱预览（阻止冒泡，避免触发卡片跳转）
    const imgByCourt = {};
    sorted.forEach(c => { imgByCourt[c.id] = parseImgs(c.image_paths).map(imgUrl); });
    $$('[data-cimg]').forEach(img => {
        img.onclick = (e) => {
            e.stopPropagation();
            const urls = imgByCourt[img.dataset.cimg] || [];
            const idx = parseInt(img.dataset.cimgi) || 0;
            if (urls.length) openImagePreview(urls, idx);
        };
    });

    // 点击卡片（照片/编辑按钮除外）→ 跳转到该场地的约球记录
    $$('[data-court]').forEach(card => {
        card.onclick = (e) => {
            if (e.target.closest('[data-cimg]') || e.target.closest('[data-cedit]')) return;
            const st = window.__tennisRecordsState || (window.__tennisRecordsState = {});
            st.court_id = Number(card.dataset.court);
            st.court_name = card.dataset.courtname || '';
            st.keyword = ''; // 清空关键词，避免组合过滤导致无结果
            location.hash = '#/tennis';
        };
    });

    // 编辑按钮 → 打开编辑弹框
    $$('[data-cedit]').forEach(b => b.onclick = (e) => {
        e.stopPropagation();
        const c = sorted.find(x => String(x.id) === String(b.dataset.cedit));
        if (c) showTennisCourtEditor(c);
    });

    // 新增按钮 → 打开新增弹框（传 null）
    const addBtn = $('#court_add');
    if (addBtn) addBtn.onclick = () => showTennisCourtEditor(null);
}

// 场地编辑/新增弹框（c 为 null 时是新增）
function showTennisCourtEditor(c) {
    const isEdit = !!c;
    const root = $('#modalRoot');
    root.innerHTML = `
    <div class="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4" data-court-modal>
        <div class="bg-white rounded-2xl shadow-2xl w-[440px] max-w-[94vw] p-5">
            <h3 class="font-bold text-lg mb-4">${isEdit ? '编辑场地' : '➕ 新增场地'}</h3>
            <div class="space-y-3">
                <div>
                    <label class="text-xs text-gray-500 mb-1 block">名称 *</label>
                    <input id="ce_name" value="${escTopic(c?.name || '')}" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" placeholder="例如：XX网球场">
                </div>
                <div>
                    <label class="text-xs text-gray-500 mb-1 block">位置</label>
                    <input id="ce_location" value="${escTopic(c?.location || '')}" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-200" placeholder="地址">
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="text-xs text-gray-500 mb-1 block">类型</label>
                        <input id="ce_type" value="${escTopic(c?.type || '')}" placeholder="室外 / 室内 / 半室内" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-200">
                    </div>
                    <div>
                        <label class="text-xs text-gray-500 mb-1 block">评分</label>
                        <input id="ce_rating" type="number" min="0" max="5" value="${c?.rating || 0}" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-200">
                    </div>
                </div>
                <div>
                    <label class="text-xs text-gray-500 mb-1 block">设施</label>
                    <input id="ce_facilities" value="${escTopic(c?.facilities || '')}" placeholder="淋浴、停车、灯光…" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-200">
                </div>
                <div>
                    <label class="text-xs text-gray-500 mb-1 block">备注</label>
                    <textarea id="ce_notes" rows="2" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-200">${escTopic(c?.notes || '')}</textarea>
                </div>
            </div>
            <div class="flex justify-end gap-2 mt-5">
                <button id="ce_cancel" class="px-4 py-2 text-sm border border-gray-200 rounded-lg hover:bg-gray-50">取消</button>
                <button id="ce_save" class="px-4 py-2 text-sm bg-blue-500 text-white rounded-lg hover:bg-blue-600">${isEdit ? '保存' : '创建'}</button>
            </div>
        </div>
    </div>`;

    const close = () => { root.innerHTML = ''; };
    const backdrop = root.querySelector('[data-court-modal]');
    if (backdrop) backdrop.onclick = (e) => { if (e.target === backdrop) close(); };
    $('#ce_cancel').onclick = close;
    $('#ce_save').onclick = async () => {
        const name = $('#ce_name').value.trim();
        if (!name) { alert('名称不能为空'); return; }
        const body = {
            name,
            location: $('#ce_location').value.trim(),
            courtType: $('#ce_type').value.trim(),
            rating: Number($('#ce_rating').value) || 0,
            facilities: $('#ce_facilities').value.trim(),
            notes: $('#ce_notes').value,
        };
        try {
            if (isEdit) {
                body.id = c.id;
                await api('PUT', '/api/tennis/courts/' + c.id, body);
            } else {
                await api('POST', '/api/tennis/courts', body);
            }
            close();
            renderTennisCourts();
        } catch (err) {
            alert('保存失败：' + (err.message || err));
        }
    };
}

// 网球统计：陪练统计（上）+ 约球统计分析（下）
async function renderTennisStats(preserveScroll = false) {
    const view = $('#view');
    const mainEl = document.querySelector('main');
    const prevScrollTop = preserveScroll && mainEl ? mainEl.scrollTop : 0;

    const st = window.__coachAnalysis || (window.__coachAnalysis = {
        partner: '',
        month: null,
        allMonth: null,
        allShowCoach: true,
        allShowPlay: true,
        playPartner: '__all__',
        playMonth: null,
        playShowAllPartners: false,
        playTrendMode: 'monthly', // 'monthly' | 'yearly'
        _cache: null,
    });
    if (!st.playPartner) st.playPartner = '__all__';
    if (!st.playTrendMode) st.playTrendMode = 'monthly';
    if (st.allShowCoach === undefined) st.allShowCoach = true;
    if (st.allShowPlay === undefined) st.allShowPlay = true;

    let records, partners, courts;
    if (preserveScroll && st._cache) {
        ({ records, partners, courts } = st._cache);
    } else {
        [records, partners, courts] = await Promise.all([
            api('GET', '/api/tennis/records').catch(() => []),
            api('GET', '/api/tennis/partners').catch(() => []),
            api('GET', '/api/tennis/courts').catch(() => []),
        ]);
        st._cache = { records, partners, courts };
    }

    const courtMap = Object.fromEntries((courts || []).map(c => [c.id, c.name]));
    const getCourtName = (r) => (r.court_name_custom || courtMap[r.court_id] || '未知球场').trim();

    // partner 名称 → 性别符号映射（partners 表按 name 匹配）
    const partnerGender = {};
    (partners || []).forEach(p => {
        if (p.gender === '男') partnerGender[p.name] = { sym: '♂', color: 'text-blue-500' };
        else if (p.gender === '女') partnerGender[p.name] = { sym: '♀', color: 'text-pink-500' };
    });
    const partnerLabel = (name, isSelected = false) => {
        const safe = escTopic(name || '');
        const g = partnerGender[name];
        if (!g) return safe;
        const cls = isSelected ? 'text-white/90' : g.color;
        return `${safe}<span class="${cls}">${g.sym}</span>`;
    };
    // 陪练多人拆分（沿用原逻辑：顿号、逗号、空格）
    const splitCoachPartners = (raw) => {
        if (!raw) return [];
        return raw.split(/[、,，\s]+/).map(s => s.trim()).filter(Boolean);
    };
    const coachPartnerLabelMulti = (raw) => splitCoachPartners(raw).map(partnerLabel).join(' ');

    // 约球多人拆分（仅按顿号/逗号拆分，避免把 "Hui Liu"、"Perry Ho" 等含空格的球友名拆开）
    const splitPlayPartners = (raw) => {
        if (!raw) return [];
        return raw.split(/[、,，]+/).map(s => s.trim()).filter(Boolean);
    };
    const playPartnerLabelMulti = (raw) => splitPlayPartners(raw).map(partnerLabel).join('、');

    // 约球实际费用（按折扣后计算，与列表页一致）
    const getActualFee = (r) => {
        const raw = Number(r.fee) || 0;
        const disc = Number(r.discount_percentage);
        return disc > 0 && disc < 100 ? Math.round(raw * disc / 100) : raw;
    };
    const fmtDurHours = (mins) => {
        const h = (Number(mins) || 0) / 60;
        return h % 1 === 0 ? h.toFixed(0) : h.toFixed(1);
    };
    const fmtDurShort = (mins) => {
        const m = Number(mins) || 0;
        if (!m) return '';
        if (m % 60 === 0) return `${m / 60}h`;
        if (m > 60) return `${(m / 60).toFixed(1)}h`;
        return `${m}m`;
    };
    const parseMatchOutcome = (score) => {
        const parts = (score || '').split(',').map(s => s.trim()).filter(s => s.includes('-'));
        if (!parts.length) return null;
        let winSets = 0, loseSets = 0;
        for (const s of parts) {
            const [a, b] = s.split('-').map(n => parseInt(n.trim(), 10));
            if (isNaN(a) || isNaN(b)) continue;
            if (a > b) winSets++;
            else if (a < b) loseSets++;
        }
        if (winSets === 0 && loseSets === 0) return null;
        return winSets > loseSets ? 'win' : (winSets < loseSets ? 'lose' : 'draw');
    };

    const today = new Date();
    const now = Date.now();
    const weekAgo = now - 7 * 24 * 3600 * 1000;
    const monthAgo = now - 30 * 24 * 3600 * 1000;
    const threeMonthsAgo = now - 90 * 24 * 3600 * 1000;

    // ==================== 1. 陪练统计 ====================
    // 只统计「陪练」类型且未取消的记录
    const coachRecs = records.filter(r => r.appoint_type === '陪练' && !r.is_cancelled && r.partner);
    // 顶部球友只展示有收费（费 > 0）记录的，免费的不展示；场次也按收费场次计
    const paidRecs = coachRecs.filter(r => (r.fee || 0) > 0);
    // 多人记录拆分后分别计数（一条一对二算两个人各一场）
    const countBy = {};
    paidRecs.forEach(r => { splitCoachPartners(r.partner).forEach(name => { countBy[name] = (countBy[name] || 0) + 1; }); });
    const names = Object.keys(countBy).sort((a, b) => countBy[b] - countBy[a]);

    // 默认 "全部"；如果之前选中的是单个球友且还存在，保留；否则 fallback 到全部
    if (!st.partner || (st.partner !== '__all__' && !names.includes(st.partner))) st.partner = '__all__';
    if (!st.month) { st.month = new Date(today.getFullYear(), today.getMonth(), 1); }

    const y = st.month.getFullYear(), m = st.month.getMonth();
    const startWeekday = new Date(y, m, 1).getDay(); // 周日开头（0=周日）
    const daysInMonth = new Date(y, m + 1, 0).getDate();

    const filteredRecs = st.partner === '__all__' ? paidRecs : paidRecs.filter(r => splitCoachPartners(r.partner).includes(st.partner));

    const dayMap = {};
    filteredRecs.forEach(r => {
        const d = new Date(r.timestamp);
        if (d.getFullYear() !== y || d.getMonth() !== m) return;
        const dd = d.getDate();
        if (!dayMap[dd]) dayMap[dd] = [];
        dayMap[dd].push({ partner: r.partner || '', fee: r.fee || 0 });
    });
    const totalFee = filteredRecs.reduce((s, r) => {
        const d = new Date(r.timestamp);
        if (d.getFullYear() === y && d.getMonth() === m) return s + (r.fee || 0);
        return s;
    }, 0);
    const totalCount = filteredRecs.filter(r => {
        const d = new Date(r.timestamp);
        return d.getFullYear() === y && d.getMonth() === m;
    }).length;

    const cells = [];
    const carouselDays = [];
    for (let i = 0; i < startWeekday; i++) cells.push('<div class="h-[104px] rounded-lg bg-gray-50/60"></div>');
    for (let d = 1; d <= daysInMonth; d++) {
        const recs = dayMap[d];
        const isToday = today.getFullYear() === y && today.getMonth() === m && today.getDate() === d;
        const dow = new Date(y, m, d).getDay();
        const isWeekend = dow === 0 || dow === 6;
        let inner = '';
        if (recs && recs.length) {
            if (recs.length >= 2) {
                carouselDays.push(d);
                inner = `<div class="flex-1 flex flex-col items-center justify-center leading-tight">
                    <div id="carl_${d}" class="text-emerald-600 font-bold text-2xl">¥${formatMoney(recs[0].fee)}</div>
                    <div id="carlp_${d}" class="select-none cursor-default text-sm text-gray-500 truncate w-full text-center">${coachPartnerLabelMulti(recs[0].partner)}</div>
                    <div class="flex gap-1 mt-1.5">
                        ${recs.map((_, idx) => `<span id="carl_dot_${d}_${idx}" class="w-2 h-2 rounded-full ${idx === 0 ? 'bg-emerald-500' : 'bg-emerald-200'}"></span>`).join('')}
                    </div>
                </div>`;
            } else {
                const r = recs[0];
                inner = `<div class="flex-1 flex flex-col items-center justify-center leading-tight">
                    <div class="text-emerald-600 font-bold text-2xl">¥${formatMoney(r.fee)}</div>
                    <div class="select-none cursor-default text-sm text-gray-500 truncate w-full text-center">${coachPartnerLabelMulti(r.partner)}</div>
                </div>`;
            }
        }
        cells.push(`
        <div class="h-[104px] rounded-lg border p-2 flex flex-col ${isToday ? 'border-blue-400 bg-blue-50 ring-2 ring-blue-300 shadow-sm' : recs && recs.length ? 'border-emerald-200 bg-emerald-50/60' : 'border-gray-100 bg-white'}">
            <div class="text-base ${isToday ? 'text-blue-600' : isWeekend ? 'text-red-400' : 'text-gray-400'}">${d}</div>
            ${inner}
        </div>`);
    }

    const rangeCount = (since) => filteredRecs.filter(r => r.timestamp >= since).length;
    const totalAllTimeFee = filteredRecs.reduce((s, r) => s + (r.fee || 0), 0);

    // ==================== 2. 约球统计 ====================
    const playRecs = records.filter(r => r.appoint_type === '约球' && !r.is_cancelled);
    const playCountBy = {};
    playRecs.forEach(r => {
        splitPlayPartners(r.partner).forEach(name => {
            playCountBy[name] = (playCountBy[name] || 0) + 1;
        });
    });
    const playNames = Object.keys(playCountBy).sort((a, b) => playCountBy[b] - playCountBy[a]);

    if (!st.playPartner || (st.playPartner !== '__all__' && !playNames.includes(st.playPartner))) {
        st.playPartner = '__all__';
    }
    if (!st.playMonth) {
        st.playMonth = new Date(today.getFullYear(), today.getMonth(), 1);
    }

    const py = st.playMonth.getFullYear(), pm = st.playMonth.getMonth();
    const playStartWeekday = new Date(py, pm, 1).getDay();
    const playDaysInMonth = new Date(py, pm + 1, 0).getDate();

    const playFilteredRecs = st.playPartner === '__all__'
        ? playRecs
        : playRecs.filter(r => splitPlayPartners(r.partner).includes(st.playPartner));

    // 当月每天约球记录
    const playDayMap = {};
    let playMonthFee = 0;
    let playMonthDuration = 0;
    let playMonthCount = 0;
    playFilteredRecs.forEach(r => {
        const d = new Date(r.timestamp);
        if (d.getFullYear() !== py || d.getMonth() !== pm) return;
        const fee = getActualFee(r);
        const dur = Number(r.duration_minutes) || 0;
        const court = getCourtName(r);
        playMonthFee += fee;
        playMonthDuration += dur;
        playMonthCount += 1;
        const dd = d.getDate();
        if (!playDayMap[dd]) playDayMap[dd] = [];
        playDayMap[dd].push({
            partner: r.partner || '',
            court,
            fee,
            rawFee: Number(r.fee) || 0,
            discount: Number(r.discount_percentage) || 100,
            duration: dur,
            score: r.score || '',
            type: r.type || r.tags || '',
        });
    });

    const playCells = [];
    const playCarouselDays = [];
    const formatPlayCellTitle = (item) => {
        const parts = [];
        if (item.partner) parts.push(`球友：${item.partner}`);
        parts.push(`球场：${item.court}`);
        if (item.duration) parts.push(`时长：${item.duration}分钟`);
        if (item.fee > 0) {
            parts.push(item.discount < 100 && item.rawFee > 0
                ? `费用：¥${formatMoney(item.fee)}（原价¥${formatMoney(item.rawFee)}，${item.discount}%折）`
                : `费用：¥${formatMoney(item.fee)}`);
        } else {
            parts.push('费用：免费');
        }
        if (item.type) parts.push(`类型：${item.type}`);
        if (item.score) parts.push(`比分：${item.score}`);
        return parts.join(' | ');
    };
    const renderPlayFeeHtml = (fee) => fee > 0
        ? `<span class="text-rose-500 font-bold text-xl">¥${formatMoney(fee)}</span>`
        : `<span class="text-sky-600 font-semibold text-base">免费</span>`;
    const renderPlayMainLabel = (item) => item.partner
        ? playPartnerLabelMulti(item.partner)
        : `<span class="text-gray-500">${escTopic(item.court)}</span>`;
    const renderPlaySubLabel = (item) => {
        const parts = [];
        if (item.partner && item.court && item.court !== '未知球场') parts.push(item.court);
        const ds = fmtDurShort(item.duration);
        if (ds) parts.push(ds);
        return escTopic(parts.join(' · '));
    };

    for (let i = 0; i < playStartWeekday; i++) playCells.push('<div class="h-[104px] rounded-lg bg-gray-50/60"></div>');
    for (let d = 1; d <= playDaysInMonth; d++) {
        const recs = playDayMap[d];
        const isToday = today.getFullYear() === py && today.getMonth() === pm && today.getDate() === d;
        const dow = new Date(py, pm, d).getDay();
        const isWeekend = dow === 0 || dow === 6;
        let inner = '';
        let cellTitle = '';
        if (recs && recs.length) {
            cellTitle = recs.map((it, idx) => recs.length > 1 ? `[${idx + 1}] ${formatPlayCellTitle(it)}` : formatPlayCellTitle(it)).join('\n');
            if (recs.length >= 2) {
                playCarouselDays.push(d);
                const first = recs[0];
                const subText = renderPlaySubLabel(first);
                inner = `<div class="flex-1 flex flex-col items-center justify-center leading-tight min-w-0">
                    <div id="play_carl_${d}">${renderPlayFeeHtml(first.fee)}</div>
                    <div id="play_carlp_${d}" class="select-none cursor-default text-xs text-gray-600 truncate w-full text-center mt-0.5">${renderPlayMainLabel(first)}</div>
                    <div id="play_carlsub_${d}" class="text-[11px] text-gray-400 truncate w-full text-center">${subText}</div>
                    <div class="flex gap-1 mt-1">
                        ${recs.map((_, idx) => `<span id="play_carl_dot_${d}_${idx}" class="w-2 h-2 rounded-full ${idx === 0 ? 'bg-sky-500' : 'bg-sky-200'}"></span>`).join('')}
                    </div>
                </div>`;
            } else {
                const r = recs[0];
                const subText = renderPlaySubLabel(r);
                inner = `<div class="flex-1 flex flex-col items-center justify-center leading-tight min-w-0">
                    <div>${renderPlayFeeHtml(r.fee)}</div>
                    <div class="select-none cursor-default text-xs text-gray-600 truncate w-full text-center mt-0.5">${renderPlayMainLabel(r)}</div>
                    ${subText ? `<div class="text-[11px] text-gray-400 truncate w-full text-center">${subText}</div>` : ''}
                </div>`;
            }
        }
        playCells.push(`
        <div ${cellTitle ? `title="${escTopic(cellTitle)}"` : ''} class="h-[104px] rounded-lg border p-2 flex flex-col ${isToday ? 'border-blue-400 bg-blue-50 ring-2 ring-blue-300 shadow-sm' : recs && recs.length ? 'border-sky-200 bg-sky-50/60' : 'border-gray-100 bg-white'}">
            <div class="flex items-center justify-between">
                <span class="text-base ${isToday ? 'text-blue-600' : isWeekend ? 'text-red-400' : 'text-gray-400'}">${d}</span>
                ${recs && recs.length >= 2 ? `<span class="text-[10px] px-1.5 py-0.5 rounded-full bg-sky-100 text-sky-600 font-medium">${recs.length}场</span>` : ''}
            </div>
            ${inner}
        </div>`);
    }

    // 约球汇总指标（基于 playFilteredRecs）
    const playRangeCount = (since) => playFilteredRecs.filter(r => r.timestamp >= since).length;
    let playTotalFee = 0, playTotalTransFee = 0, playTotalDuration = 0;
    let playWin = 0, playLose = 0, playDraw = 0;
    let unknownCourtCount = 0;
    const courtStatsMap = {};
    const tagStatsMap = {};

    playFilteredRecs.forEach(r => {
        playTotalFee += getActualFee(r);
        playTotalTransFee += Number(r.transportation_fee) || 0;
        const dur = Number(r.duration_minutes) || 0;
        playTotalDuration += dur;

        const outcome = parseMatchOutcome(r.score);
        if (outcome === 'win') playWin++;
        else if (outcome === 'lose') playLose++;
        else if (outcome === 'draw') playDraw++;

        const cname = (r.court_name_custom || courtMap[r.court_id] || '').trim();
        if (cname) {
            if (!courtStatsMap[cname]) courtStatsMap[cname] = { name: cname, count: 0, duration: 0, fee: 0 };
            courtStatsMap[cname].count += 1;
            courtStatsMap[cname].duration += dur;
            courtStatsMap[cname].fee += getActualFee(r);
        } else {
            unknownCourtCount += 1;
        }

        const tagSet = new Set();
        [r.type, r.tags].forEach(src => {
            if (!src) return;
            src.split(/[,，、;；]+/).map(s => s.trim()).filter(Boolean).forEach(t => tagSet.add(t));
        });
        tagSet.forEach(t => { tagStatsMap[t] = (tagStatsMap[t] || 0) + 1; });
    });

    const playTotalCount = playFilteredRecs.length;
    const playAvgFee = playTotalCount > 0 ? playTotalFee / playTotalCount : 0;
    const playAvgDur = playTotalCount > 0 ? Math.round(playTotalDuration / playTotalCount) : 0;
    const scoredTotal = playWin + playLose + playDraw;
    const playWinRate = scoredTotal > 0 ? ((playWin / scoredTotal) * 100).toFixed(1) : null;

    const topCourts = Object.values(courtStatsMap).sort((a, b) => b.count - a.count || b.duration - a.duration);
    const topTags = Object.entries(tagStatsMap)
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count);

    // 约球球友展示列表（超出 18 位时默认折叠，保持页面紧凑）
    const PLAY_PARTNER_LIMIT = 18;
    const hasMorePlayPartners = playNames.length > PLAY_PARTNER_LIMIT;
    let visiblePlayNames = st.playShowAllPartners ? playNames : playNames.slice(0, PLAY_PARTNER_LIMIT);
    if (!st.playShowAllPartners && st.playPartner !== '__all__' && !visiblePlayNames.includes(st.playPartner)) {
        visiblePlayNames = [...visiblePlayNames, st.playPartner];
    }

    // ==================== 0. 综合打球月历（陪练含免费 + 约球，均排除已取消） ====================
    if (!st.allMonth) st.allMonth = new Date(today.getFullYear(), today.getMonth(), 1);
    const ay = st.allMonth.getFullYear(), am = st.allMonth.getMonth();
    const allStartWeekday = new Date(ay, am, 1).getDay();
    const allDaysInMonth = new Date(ay, am + 1, 0).getDate();

    const allValidRecs = records.filter(r => !r.is_cancelled && (r.appoint_type === '陪练' || r.appoint_type === '约球'));
    const allFilteredRecs = allValidRecs.filter(r => (r.appoint_type === '陪练' && st.allShowCoach) || (r.appoint_type === '约球' && st.allShowPlay));

    const allDayMap = {};
    let allMonthCoachCount = 0, allMonthPlayCount = 0;
    let allMonthCoachFee = 0, allMonthPlayFee = 0, allMonthDuration = 0;
    allFilteredRecs.forEach(r => {
        const d = new Date(r.timestamp);
        if (d.getFullYear() !== ay || d.getMonth() !== am) return;
        const isCoach = r.appoint_type === '陪练';
        const fee = isCoach ? (Number(r.fee) || 0) : getActualFee(r);
        const dur = Number(r.duration_minutes) || 0;
        if (isCoach) {
            allMonthCoachCount += 1;
            allMonthCoachFee += fee;
        } else {
            allMonthPlayCount += 1;
            allMonthPlayFee += fee;
        }
        allMonthDuration += dur;
        const dd = d.getDate();
        if (!allDayMap[dd]) allDayMap[dd] = [];
        allDayMap[dd].push({
            kind: isCoach ? 'coach' : 'play',
            partner: (r.partner || '').trim(),
            court: getCourtName(r),
            fee,
            dur,
        });
    });

    const allMonthDaysCount = Object.keys(allDayMap).length;
    const allMonthTotalCount = allMonthCoachCount + allMonthPlayCount;
    const allMonthNetFee = allMonthCoachFee - allMonthPlayFee;

    const allCells = [];
    for (let i = 0; i < allStartWeekday; i++) allCells.push('<div class="h-[108px] rounded-lg bg-gray-50/60"></div>');
    for (let d = 1; d <= allDaysInMonth; d++) {
        const recs = allDayMap[d] || [];
        const isToday = today.getFullYear() === ay && today.getMonth() === am && today.getDate() === d;
        const dow = new Date(ay, am, d).getDay();
        const isWeekend = dow === 0 || dow === 6;
        const hasCoach = recs.some(it => it.kind === 'coach');
        const hasPlay = recs.some(it => it.kind === 'play');

        const cellBgCls = isToday
            ? 'border-blue-400 bg-blue-50 ring-2 ring-blue-300 shadow-sm'
            : (hasCoach && hasPlay)
                ? 'border-teal-200 bg-gradient-to-br from-emerald-50/70 to-sky-50/70'
                : hasCoach
                    ? 'border-emerald-200 bg-emerald-50/55'
                    : hasPlay
                        ? 'border-sky-200 bg-sky-50/55'
                        : 'border-gray-100 bg-white';

        const cellTitle = recs.map((it, idx) => {
            const tag = it.kind === 'coach' ? '陪练' : '约球';
            const who = it.partner || it.court;
            const feeTxt = it.fee > 0 ? `${it.kind === 'coach' ? '+' : '-'}¥${formatMoney(it.fee)}` : '免费';
            const durTxt = fmtDurShort(it.dur);
            return `${recs.length > 1 ? `[${idx + 1}] ` : ''}[${tag}] ${who}${durTxt ? ' · ' + durTxt : ''} · ${feeTxt}`;
        }).join('\n');

        const pillsHtml = recs.slice(0, 2).map(it => {
            const isCoach = it.kind === 'coach';
            const cls = isCoach
                ? 'bg-emerald-100/90 text-emerald-800 border-emerald-200/80'
                : 'bg-sky-100/90 text-sky-800 border-sky-200/80';
            const prefix = isCoach ? '陪' : '约';
            const label = escTopic(it.partner || it.court || (isCoach ? '陪练' : '约球'));
            const feeTxt = it.fee > 0 ? `¥${formatMoney(it.fee)}` : '免';
            return `<div class="flex items-center justify-between gap-1 px-1.5 py-0.5 rounded border text-[11px] leading-tight ${cls} min-w-0">
                <span class="truncate"><span class="font-semibold">${prefix}</span>·${label}</span>
                <span class="shrink-0 font-medium">${feeTxt}</span>
            </div>`;
        }).join('');

        const moreHtml = recs.length > 2
            ? `<div class="text-[10px] text-gray-500 text-center leading-none">+${recs.length - 2} 场</div>`
            : '';

        allCells.push(`
        <div ${cellTitle ? `title="${escTopic(cellTitle)}"` : ''} class="h-[108px] rounded-lg border p-1.5 flex flex-col gap-1 ${cellBgCls}">
            <div class="flex items-center justify-between px-0.5">
                <span class="text-sm font-medium ${isToday ? 'text-blue-600' : isWeekend ? 'text-red-400' : 'text-gray-400'}">${d}</span>
                ${recs.length >= 2 ? `<span class="text-[10px] px-1.5 py-0.5 rounded-full bg-white/80 text-gray-600 border border-gray-200/80 font-medium leading-none">${recs.length}场</span>` : ''}
            </div>
            <div class="flex-1 flex flex-col justify-center gap-1 min-w-0">${pillsHtml}${moreHtml}</div>
        </div>`);
    }

    const allRangeSummary = (since) => {
        const sub = allFilteredRecs.filter(r => r.timestamp >= since);
        const c = sub.filter(r => r.appoint_type === '陪练').length;
        const p = sub.length - c;
        return { total: sub.length, c, p };
    };
    const allWeek = allRangeSummary(weekAgo);
    const allMonthRecent = allRangeSummary(monthAgo);
    const allThreeMonth = allRangeSummary(threeMonthsAgo);

    view.innerHTML = `
    <div class="mb-6">
        <h1 class="text-2xl font-bold">📊 网球统计</h1>
        <p class="text-gray-400 text-sm mt-1">汇总统计「陪练」与「约球」两类有效场次（已排除已取消记录）</p>
    </div>

    <!-- ==================== 综合打球月历（陪练 + 约球） ==================== -->
    <section class="mb-8">
        <div class="flex items-baseline justify-between flex-wrap gap-2 mb-3">
            <h2 class="text-lg font-bold text-gray-800 flex items-center gap-1.5">🗓️ 综合打球月历（陪练 + 约球）</h2>
            <span class="text-xs text-gray-400">包含免费陪练与未取消约球，绿色为陪练、蓝色为约球</span>
        </div>
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="flex items-center justify-between mb-4 flex-wrap gap-3">
                <div class="flex items-center gap-3 flex-wrap">
                    <button id="all-prev" class="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-500 text-lg">‹</button>
                    <div class="text-lg font-semibold">${ay} 年 ${am + 1} 月</div>
                    <button id="all-next" class="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-500 text-lg">›</button>
                    <button id="all-today" class="text-xs text-blue-500 hover:underline">回到本月</button>
                    <div class="flex items-center gap-2 ml-2 text-xs">
                        <label class="inline-flex items-center gap-1 px-2 py-1 rounded-full border cursor-pointer select-none ${st.allShowCoach ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-gray-50 border-gray-200 text-gray-400'}">
                            <input id="all-chk-coach" type="checkbox" class="hidden" ${st.allShowCoach ? 'checked' : ''}>
                            <span class="w-2 h-2 rounded-full ${st.allShowCoach ? 'bg-emerald-500' : 'bg-gray-300'}"></span>陪练
                        </label>
                        <label class="inline-flex items-center gap-1 px-2 py-1 rounded-full border cursor-pointer select-none ${st.allShowPlay ? 'bg-sky-50 border-sky-200 text-sky-700' : 'bg-gray-50 border-gray-200 text-gray-400'}">
                            <input id="all-chk-play" type="checkbox" class="hidden" ${st.allShowPlay ? 'checked' : ''}>
                            <span class="w-2 h-2 rounded-full ${st.allShowPlay ? 'bg-sky-500' : 'bg-gray-300'}"></span>约球
                        </label>
                    </div>
                </div>
                <div class="text-sm text-gray-500 flex items-center flex-wrap gap-x-2 gap-y-1">
                    <span>本月 <span class="font-semibold text-gray-700">${allMonthDaysCount}</span> 天 / <span class="font-semibold text-gray-700">${allMonthTotalCount}</span> 场（陪${allMonthCoachCount} · 约${allMonthPlayCount}）</span>
                    ${allMonthDuration > 0 ? `<span>· 时长 <span class="font-semibold text-gray-700">${fmtDurHours(allMonthDuration)}</span>h</span>` : ''}
                    <span>· 净收支 <span class="font-bold ${allMonthNetFee >= 0 ? 'text-emerald-600' : 'text-rose-500'}">${allMonthNetFee >= 0 ? '+' : '-'}¥${formatMoney(Math.abs(allMonthNetFee))}</span></span>
                </div>
            </div>
            <div class="grid grid-cols-7 gap-1 mb-1 text-center text-xs text-gray-400">
                ${['日', '一', '二', '三', '四', '五', '六'].map((w, i) => `<div class="py-1 ${i === 0 || i === 6 ? 'text-red-400 font-semibold' : ''}">周${w}</div>`).join('')}
            </div>
            <div class="grid grid-cols-7 gap-1 select-none cursor-default">${allCells.join('')}</div>
            <div class="mt-3 text-sm text-gray-500 flex flex-wrap items-center justify-between gap-2">
                <div>最近一周 <span class="font-semibold text-gray-700">${allWeek.total}</span> 场（陪${allWeek.c}·约${allWeek.p}），最近一月 <span class="font-semibold text-gray-700">${allMonthRecent.total}</span> 场（陪${allMonthRecent.c}·约${allMonthRecent.p}），最近三个月 <span class="font-semibold text-gray-700">${allThreeMonth.total}</span> 场</div>
                <div class="text-xs text-gray-400">本月陪练收入 <span class="text-emerald-600 font-semibold">+¥${formatMoney(allMonthCoachFee)}</span> · 约球花费 <span class="text-rose-500 font-semibold">-¥${formatMoney(allMonthPlayFee)}</span></div>
            </div>
        </div>
    </section>

    <!-- ==================== 陪练视图区域 ==================== -->
    <section class="mb-8">
        <div class="flex items-baseline justify-between flex-wrap gap-2 mb-3">
            <h2 class="text-lg font-bold text-gray-800 flex items-center gap-1.5">💰 陪练统计</h2>
            <span class="text-xs text-gray-400">仅统计「陪练」类型且未取消的收费记录</span>
        </div>
        ${names.length === 0 ? `
        <div class="bg-white rounded-2xl border border-gray-100 p-12 text-center text-gray-400">暂无陪练记录</div>` : `
        <div class="bg-white rounded-xl border border-gray-100 p-4 mb-4">
            <div class="flex flex-wrap gap-2">
                <label class="cursor-pointer">
                    <input type="radio" name="coachPartner" value="__all__" class="hidden peer" ${st.partner === '__all__' ? 'checked' : ''}>
                    <span class="inline-flex items-center gap-1.5 px-4 py-2 rounded-full border text-sm transition border-gray-200 text-gray-600 hover:border-emerald-300 peer-checked:bg-emerald-500 peer-checked:text-white peer-checked:border-emerald-500">
                        全部<span class="text-xs opacity-70">${paidRecs.length} 场</span>
                    </span>
                </label>
                ${names.map(n => `
                <label class="cursor-pointer">
                    <input type="radio" name="coachPartner" value="${escTopic(n)}" class="hidden peer" ${n === st.partner ? 'checked' : ''}>
                    <span class="inline-flex items-center gap-1.5 px-4 py-2 rounded-full border text-sm transition border-gray-200 text-gray-600 hover:border-emerald-300 peer-checked:bg-emerald-500 peer-checked:text-white peer-checked:border-emerald-500">
                        ${partnerLabel(n, n === st.partner)}<span class="text-xs opacity-70">${countBy[n]} 场</span>
                    </span>
                </label>`).join('')}
            </div>
        </div>
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="flex items-center justify-between mb-4 flex-wrap gap-2">
                <div class="flex items-center gap-3">
                    <button id="coach-prev" class="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-500 text-lg">‹</button>
                    <div class="text-lg font-semibold">${y} 年 ${m + 1} 月</div>
                    <button id="coach-next" class="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-500 text-lg">›</button>
                    <button id="coach-today" class="text-xs text-blue-500 hover:underline">回到本月</button>
                </div>
                <div class="text-sm text-gray-500">本月 <span class="font-semibold text-gray-700">${totalCount}</span> 场 · 收入 <span class="text-emerald-600 font-bold">¥${formatMoney(totalFee)}</span></div>
            </div>
            <div class="grid grid-cols-7 gap-1 mb-1 text-center text-xs text-gray-400">
                ${['日', '一', '二', '三', '四', '五', '六'].map((w, i) => `<div class="py-1 ${i === 0 || i === 6 ? 'text-red-400 font-semibold' : ''}">周${w}</div>`).join('')}
            </div>
            <div class="grid grid-cols-7 gap-1 select-none cursor-default">${cells.join('')}</div>
            <div class="mt-3 text-sm text-gray-500 space-y-1">
                <div>总合计收入 <span class="text-emerald-600 font-bold text-base">¥${formatMoney(totalAllTimeFee)}</span></div>
                <div>最近一周陪练 <span class="font-semibold text-gray-700">${rangeCount(weekAgo)}</span> 次，最近一月 <span class="font-semibold text-gray-700">${rangeCount(monthAgo)}</span> 次，最近三个月 <span class="font-semibold text-gray-700">${rangeCount(threeMonthsAgo)}</span> 次</div>
            </div>
        </div>`}
    </section>

    <!-- ==================== 约球视图区域 ==================== -->
    <section class="pt-6 border-t border-gray-200/80">
        <div class="flex items-baseline justify-between flex-wrap gap-2 mb-3">
            <h2 class="text-lg font-bold text-gray-800 flex items-center gap-1.5">🎾 约球统计</h2>
            <span class="text-xs text-gray-400">统计「约球」类型且未取消的记录（费用按折扣后实际花费计算）</span>
        </div>
        ${playRecs.length === 0 ? `
        <div class="bg-white rounded-2xl border border-gray-100 p-12 text-center text-gray-400">暂无约球记录</div>` : `
        <div class="bg-white rounded-xl border border-gray-100 p-4 mb-4">
            <div class="flex flex-wrap gap-2 items-center">
                <label class="cursor-pointer">
                    <input type="radio" name="playPartner" value="__all__" class="hidden peer" ${st.playPartner === '__all__' ? 'checked' : ''}>
                    <span class="inline-flex items-center gap-1.5 px-4 py-2 rounded-full border text-sm transition border-gray-200 text-gray-600 hover:border-sky-300 peer-checked:bg-sky-500 peer-checked:text-white peer-checked:border-sky-500">
                        全部<span class="text-xs opacity-70">${playRecs.length} 场</span>
                    </span>
                </label>
                ${visiblePlayNames.map(n => `
                <label class="cursor-pointer">
                    <input type="radio" name="playPartner" value="${escTopic(n)}" class="hidden peer" ${n === st.playPartner ? 'checked' : ''}>
                    <span class="inline-flex items-center gap-1.5 px-4 py-2 rounded-full border text-sm transition border-gray-200 text-gray-600 hover:border-sky-300 peer-checked:bg-sky-500 peer-checked:text-white peer-checked:border-sky-500">
                        ${partnerLabel(n, n === st.playPartner)}<span class="text-xs opacity-70">${playCountBy[n]} 场</span>
                    </span>
                </label>`).join('')}
                ${hasMorePlayPartners ? `
                <button id="play-toggle-partners" type="button" class="inline-flex items-center gap-1 px-3 py-2 rounded-full border border-dashed border-gray-300 text-xs text-gray-500 hover:border-sky-400 hover:text-sky-600 transition">
                    ${st.playShowAllPartners ? '收起球友 ▴' : `展开全部（共 ${playNames.length} 位）▾`}
                </button>` : ''}
            </div>
        </div>

        <!-- 约球核心统计卡片 -->
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
            <div class="bg-white rounded-xl border border-gray-100 p-4">
                <div class="text-xs text-gray-400">累计约球</div>
                <div class="text-2xl font-bold text-gray-800 mt-1">${playTotalCount} <span class="text-sm font-normal text-gray-400">场</span></div>
                <div class="text-xs text-gray-400 mt-1">累计 ${fmtDurHours(playTotalDuration)} 小时 · 场均 ${playAvgDur} 分钟</div>
            </div>
            <div class="bg-white rounded-xl border border-gray-100 p-4">
                <div class="text-xs text-gray-400">累计花费（折后）</div>
                <div class="text-2xl font-bold text-rose-500 mt-1">¥${formatMoney(playTotalFee)}</div>
                <div class="text-xs text-gray-400 mt-1">场均 ¥${formatMoney(playAvgFee)}${playTotalTransFee > 0 ? ` · 另交通 ¥${formatMoney(playTotalTransFee)}` : ''}</div>
            </div>
            <div class="bg-white rounded-xl border border-gray-100 p-4">
                <div class="text-xs text-gray-400">对局战绩</div>
                ${scoredTotal > 0 ? `
                <div class="text-2xl font-bold text-emerald-600 mt-1">${playWinRate}% <span class="text-xs font-normal text-gray-400">胜率</span></div>
                <div class="text-xs text-gray-500 mt-1">${playWin}胜 · ${playLose}负${playDraw > 0 ? ` · ${playDraw}平` : ''}（共 ${scoredTotal} 场有比分）</div>` : `
                <div class="text-2xl font-bold text-gray-300 mt-1">—</div>
                <div class="text-xs text-gray-400 mt-1">暂无比分记录</div>`}
            </div>
            <div class="bg-white rounded-xl border border-gray-100 p-4">
                <div class="text-xs text-gray-400">最常去球场</div>
                ${topCourts.length > 0 ? `
                <div class="text-lg font-bold text-sky-600 mt-1 truncate" title="${escTopic(topCourts[0].name)}">${escTopic(topCourts[0].name)}</div>
                <div class="text-xs text-gray-400 mt-1">${topCourts[0].count} 场 · 共打卡 ${topCourts.length} 座球场</div>` : `
                <div class="text-2xl font-bold text-gray-300 mt-1">—</div>
                <div class="text-xs text-gray-400 mt-1">暂无场地数据</div>`}
            </div>
        </div>

        <!-- 约球月历 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-5 mb-4">
            <div class="flex items-center justify-between mb-4 flex-wrap gap-2">
                <div class="flex items-center gap-3">
                    <button id="play-prev" class="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-500 text-lg">‹</button>
                    <div class="text-lg font-semibold">${py} 年 ${pm + 1} 月</div>
                    <button id="play-next" class="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-500 text-lg">›</button>
                    <button id="play-today" class="text-xs text-blue-500 hover:underline">回到本月</button>
                </div>
                <div class="text-sm text-gray-500">本月 <span class="font-semibold text-gray-700">${playMonthCount}</span> 场 · 时长 <span class="font-semibold text-gray-700">${fmtDurHours(playMonthDuration)}</span> 小时 · 花费 <span class="text-rose-500 font-bold">¥${formatMoney(playMonthFee)}</span></div>
            </div>
            <div class="grid grid-cols-7 gap-1 mb-1 text-center text-xs text-gray-400">
                ${['日', '一', '二', '三', '四', '五', '六'].map((w, i) => `<div class="py-1 ${i === 0 || i === 6 ? 'text-red-400 font-semibold' : ''}">周${w}</div>`).join('')}
            </div>
            <div class="grid grid-cols-7 gap-1 select-none cursor-default">${playCells.join('')}</div>
            <div class="mt-3 text-sm text-gray-500 space-y-1">
                <div>总计 <span class="font-semibold text-gray-700">${playTotalCount}</span> 场 · 累计时长 <span class="font-semibold text-gray-700">${fmtDurHours(playTotalDuration)}</span> 小时 · 总合计花费 <span class="text-rose-500 font-bold text-base">¥${formatMoney(playTotalFee)}</span></div>
                <div>最近一周约球 <span class="font-semibold text-gray-700">${playRangeCount(weekAgo)}</span> 次，最近一月 <span class="font-semibold text-gray-700">${playRangeCount(monthAgo)}</span> 次，最近三个月 <span class="font-semibold text-gray-700">${playRangeCount(threeMonthsAgo)}</span> 次</div>
            </div>
        </div>

        <!-- 约球趋势图 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-5 mb-4">
            <div class="flex items-center justify-between flex-wrap gap-2 mb-3">
                <div>
                    <h3 class="text-sm font-bold text-gray-700">📈 约球频次与花费趋势</h3>
                    <p class="text-xs text-gray-400 mt-0.5">${st.playPartner === '__all__' ? '全部约球记录' : `仅统计球友「${escTopic(st.playPartner)}」`} · 点击柱子可查看对应记录</p>
                </div>
                <div class="inline-flex rounded-lg bg-gray-100 p-0.5 text-xs">
                    <button id="play-trend-monthly" type="button" class="px-3 py-1 rounded-md transition ${st.playTrendMode === 'monthly' ? 'bg-white text-sky-600 font-semibold shadow-sm' : 'text-gray-500 hover:text-gray-700'}">近 12 个月</button>
                    <button id="play-trend-yearly" type="button" class="px-3 py-1 rounded-md transition ${st.playTrendMode === 'yearly' ? 'bg-white text-sky-600 font-semibold shadow-sm' : 'text-gray-500 hover:text-gray-700'}">按年份</button>
                </div>
            </div>
            <div id="play-trend-chart" class="w-full" style="height:280px;"></div>
        </div>

        <!-- 约球场地 & 类型分布 -->
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div class="bg-white rounded-2xl border border-gray-100 p-5">
                <div class="flex items-center justify-between mb-3 gap-2">
                    <h3 class="text-sm font-bold text-gray-700">🏟️ 常去球场排行</h3>
                    <span class="text-xs text-gray-400">共 ${topCourts.length} 座球场${unknownCourtCount > 0 ? `（另 ${unknownCourtCount} 场未填）` : ''}</span>
                </div>
                ${topCourts.length === 0 ? '<div class="text-xs text-gray-400 py-8 text-center">暂无场地数据</div>' : `
                <div class="space-y-2.5">
                    ${topCourts.slice(0, 8).map((c, idx) => {
                        const pct = topCourts[0].count > 0 ? Math.max(4, Math.round((c.count / topCourts[0].count) * 100)) : 0;
                        return `
                        <div>
                            <div class="flex items-center justify-between text-xs mb-1 gap-2">
                                <span class="text-gray-700 truncate"><span class="text-gray-400 mr-1.5 font-mono">${idx + 1}.</span>${escTopic(c.name)}</span>
                                <span class="text-gray-500 shrink-0 font-mono">${c.count}场 · ${fmtDurHours(c.duration)}h · ¥${formatMoney(c.fee)}</span>
                            </div>
                            <div class="h-2 bg-gray-100 rounded-full overflow-hidden">
                                <div class="h-full bg-sky-400 rounded-full" style="width:${pct}%"></div>
                            </div>
                        </div>`;
                    }).join('')}
                </div>`}
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-5">
                <div class="flex items-center justify-between mb-3">
                    <h3 class="text-sm font-bold text-gray-700">🏷️ 约球类型 / 标签分布</h3>
                    <span class="text-xs text-gray-400">共 ${topTags.length} 类标签</span>
                </div>
                ${topTags.length === 0 ? '<div class="text-xs text-gray-400 py-8 text-center">暂无类型/标签数据</div>' : `
                <div class="space-y-2.5">
                    ${topTags.slice(0, 8).map(t => {
                        const pct = topTags[0].count > 0 ? Math.max(4, Math.round((t.count / topTags[0].count) * 100)) : 0;
                        const share = playTotalCount > 0 ? ((t.count / playTotalCount) * 100).toFixed(1) : '0';
                        return `
                        <div>
                            <div class="flex items-center justify-between text-xs mb-1 gap-2">
                                <span class="inline-flex items-center px-2 py-0.5 rounded border text-[11px] ${tennisTagColor(t.name)}">#${escTopic(t.name)}</span>
                                <span class="text-gray-500 shrink-0 font-mono">${t.count} 场（${share}%）</span>
                            </div>
                            <div class="h-2 bg-gray-100 rounded-full overflow-hidden">
                                <div class="h-full bg-emerald-400 rounded-full" style="width:${pct}%"></div>
                            </div>
                        </div>`;
                    }).join('')}
                </div>`}
            </div>
        </div>`}
    </section>`;

    // 恢复滚动位置（避免在下方约球区点击筛选/翻月时跳回页面顶部）
    if (preserveScroll && mainEl) {
        mainEl.scrollTop = prevScrollTop;
    }

    // ---- 综合月历区事件绑定 ----
    const navAll = (offset) => { st.allMonth = new Date(ay, am + offset, 1); renderTennisStats(true); };
    $('#all-prev') && ($('#all-prev').onclick = () => navAll(-1));
    $('#all-next') && ($('#all-next').onclick = () => navAll(1));
    $('#all-today') && ($('#all-today').onclick = () => {
        const n = new Date(); st.allMonth = new Date(n.getFullYear(), n.getMonth(), 1); renderTennisStats(true);
    });
    $('#all-chk-coach') && ($('#all-chk-coach').onchange = (e) => { st.allShowCoach = !!e.target.checked; renderTennisStats(true); });
    $('#all-chk-play') && ($('#all-chk-play').onchange = (e) => { st.allShowPlay = !!e.target.checked; renderTennisStats(true); });

    // ---- 陪练区事件绑定 ----
    $$('input[name="coachPartner"]').forEach(radio => {
        radio.onchange = () => { st.partner = radio.value; renderTennisStats(true); };
    });
    const navCoach = (offset) => { st.month = new Date(y, m + offset, 1); renderTennisStats(true); };
    $('#coach-prev') && ($('#coach-prev').onclick = () => navCoach(-1));
    $('#coach-next') && ($('#coach-next').onclick = () => navCoach(1));
    $('#coach-today') && ($('#coach-today').onclick = () => {
        const n = new Date(); st.month = new Date(n.getFullYear(), n.getMonth(), 1); renderTennisStats(true);
    });

    // ---- 约球区事件绑定 ----
    $$('input[name="playPartner"]').forEach(radio => {
        radio.onchange = () => { st.playPartner = radio.value; renderTennisStats(true); };
    });
    $('#play-toggle-partners') && ($('#play-toggle-partners').onclick = () => {
        st.playShowAllPartners = !st.playShowAllPartners;
        renderTennisStats(true);
    });
    const navPlay = (offset) => { st.playMonth = new Date(py, pm + offset, 1); renderTennisStats(true); };
    $('#play-prev') && ($('#play-prev').onclick = () => navPlay(-1));
    $('#play-next') && ($('#play-next').onclick = () => navPlay(1));
    $('#play-today') && ($('#play-today').onclick = () => {
        const n = new Date(); st.playMonth = new Date(n.getFullYear(), n.getMonth(), 1); renderTennisStats(true);
    });
    $('#play-trend-monthly') && ($('#play-trend-monthly').onclick = () => {
        if (st.playTrendMode !== 'monthly') { st.playTrendMode = 'monthly'; renderTennisStats(true); }
    });
    $('#play-trend-yearly') && ($('#play-trend-yearly').onclick = () => {
        if (st.playTrendMode !== 'yearly') { st.playTrendMode = 'yearly'; renderTennisStats(true); }
    });

    // ---- 渲染约球趋势图（ECharts）----
    if (window.__tennisStatsChart) {
        try { window.__tennisStatsChart.dispose(); } catch (_) {}
        window.__tennisStatsChart = null;
    }
    if (window.__tennisStatsResizeHandler) {
        window.removeEventListener('resize', window.__tennisStatsResizeHandler);
        window.__tennisStatsResizeHandler = null;
    }
    const chartEl = document.getElementById('play-trend-chart');
    if (chartEl && typeof echarts !== 'undefined' && playRecs.length > 0) {
        const labels = [];
        const counts = [];
        const fees = [];
        if (st.playTrendMode === 'yearly') {
            const byYear = {};
            playFilteredRecs.forEach(r => {
                const yr = String(new Date(r.timestamp).getFullYear());
                if (!byYear[yr]) byYear[yr] = { count: 0, fee: 0 };
                byYear[yr].count += 1;
                byYear[yr].fee += getActualFee(r);
            });
            Object.keys(byYear).sort().forEach(yr => {
                labels.push(yr + '年');
                counts.push(byYear[yr].count);
                fees.push(Math.round(byYear[yr].fee * 100) / 100);
            });
        } else {
            // 近 12 个月（以当前自然月为终点）
            const byMonth = {};
            playFilteredRecs.forEach(r => {
                const dt = new Date(r.timestamp);
                const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
                if (!byMonth[key]) byMonth[key] = { count: 0, fee: 0 };
                byMonth[key].count += 1;
                byMonth[key].fee += getActualFee(r);
            });
            for (let i = 11; i >= 0; i--) {
                const dt = new Date(today.getFullYear(), today.getMonth() - i, 1);
                const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
                labels.push(key);
                counts.push(byMonth[key]?.count || 0);
                fees.push(Math.round((byMonth[key]?.fee || 0) * 100) / 100);
            }
        }
        const chart = echarts.init(chartEl);
        window.__tennisStatsChart = chart;
        chart.setOption({
            tooltip: {
                trigger: 'axis',
                axisPointer: { type: 'shadow' },
            },
            legend: {
                data: ['约球场次', '约球花费'],
                bottom: 4,
                textStyle: { color: '#6b7280', fontSize: 12 },
            },
            grid: { left: 48, right: 64, top: 40, bottom: 54 },
            xAxis: {
                type: 'category',
                data: labels,
                axisLabel: { color: '#6b7280', fontSize: 11 },
                axisLine: { lineStyle: { color: '#e5e7eb' } },
            },
            yAxis: [
                {
                    type: 'value',
                    name: '场次',
                    minInterval: 1,
                    nameTextStyle: { color: '#9ca3af', fontSize: 11 },
                    axisLabel: { color: '#6b7280', fontSize: 11 },
                    splitLine: { lineStyle: { color: '#f3f4f6' } },
                },
                {
                    type: 'value',
                    name: '花费(元)',
                    nameTextStyle: { color: '#9ca3af', fontSize: 11 },
                    axisLabel: { color: '#6b7280', fontSize: 11, formatter: '¥{value}' },
                    splitLine: { show: false },
                },
            ],
            series: [
                {
                    name: '约球场次',
                    type: 'bar',
                    barMaxWidth: 28,
                    cursor: 'pointer',
                    itemStyle: { color: '#38bdf8', borderRadius: [6, 6, 0, 0] },
                    data: counts,
                },
                {
                    name: '约球花费',
                    type: 'line',
                    yAxisIndex: 1,
                    smooth: true,
                    symbol: 'circle',
                    symbolSize: 6,
                    itemStyle: { color: '#f43f5e' },
                    lineStyle: { color: '#f43f5e', width: 2 },
                    areaStyle: { color: 'rgba(244,63,94,0.08)' },
                    data: fees,
                },
            ],
        });
        const zr = chart.getZr();
        zr.on('mousemove', (event) => {
            const pt = [event.offsetX, event.offsetY];
            zr.setCursorStyle(chart.containPixel('grid', pt) ? 'pointer' : 'default');
        });
        zr.on('click', (event) => {
            const pt = [event.offsetX, event.offsetY];
            if (!chart.containPixel('grid', pt)) return;
            const coord = chart.convertFromPixel({ seriesIndex: 0 }, pt);
            if (!coord) return;
            const xIdx = coord[0];
            const rawLabel = labels[xIdx];
            if (!rawLabel) return;
            const period = st.playTrendMode === 'yearly'
                ? String(rawLabel).replace(/年$/, '')
                : String(rawLabel);
            if (!period) return;
            window.__tennisRecordsState = {
                keyword: st.playPartner && st.playPartner !== '__all__' ? st.playPartner : '',
                appoint_type: '约球',
                tag_filter: '',
                showCancelled: false,
                court_id: 0,
                court_name: '',
                from_tag: '',
                month_filter: period,
                from_stats: true,
            };
            location.hash = '#/tennis';
        });
        window.__tennisStatsResizeHandler = () => {
            if (window.__tennisStatsChart) window.__tennisStatsChart.resize();
        };
        window.addEventListener('resize', window.__tennisStatsResizeHandler);
    }

    // ---- 清理并启动多场日轮播定时器（陪练 + 约球）----
    if (window.__coachCarouselTimers) {
        window.__coachCarouselTimers.forEach(t => clearInterval(t));
    }
    window.__coachCarouselTimers = [];
    // 陪练多场日自动轮播
    carouselDays.forEach(d => {
        const recs = dayMap[d];
        let idx = 0;
        const timer = setInterval(() => {
            idx = (idx + 1) % recs.length;
            const feeEl = document.getElementById(`carl_${d}`);
            const partnerEl = document.getElementById(`carlp_${d}`);
            if (!feeEl) { clearInterval(timer); return; }
            feeEl.textContent = `¥${formatMoney(recs[idx].fee)}`;
            partnerEl.innerHTML = coachPartnerLabelMulti(recs[idx].partner || '');
            for (let i = 0; i < recs.length; i++) {
                const dot = document.getElementById(`carl_dot_${d}_${i}`);
                if (dot) dot.className = `w-2 h-2 rounded-full ${i === idx ? 'bg-emerald-500' : 'bg-emerald-200'}`;
            }
        }, 2500);
        window.__coachCarouselTimers.push(timer);
    });
    // 约球多场日自动轮播
    playCarouselDays.forEach(d => {
        const recs = playDayMap[d];
        let idx = 0;
        const timer = setInterval(() => {
            idx = (idx + 1) % recs.length;
            const feeEl = document.getElementById(`play_carl_${d}`);
            const partnerEl = document.getElementById(`play_carlp_${d}`);
            const subEl = document.getElementById(`play_carlsub_${d}`);
            if (!feeEl) { clearInterval(timer); return; }
            const cur = recs[idx];
            feeEl.innerHTML = renderPlayFeeHtml(cur.fee);
            partnerEl.innerHTML = renderPlayMainLabel(cur);
            if (subEl) subEl.innerHTML = renderPlaySubLabel(cur);
            for (let i = 0; i < recs.length; i++) {
                const dot = document.getElementById(`play_carl_dot_${d}_${i}`);
                if (dot) dot.className = `w-2 h-2 rounded-full ${i === idx ? 'bg-sky-500' : 'bg-sky-200'}`;
            }
        }, 2500);
        window.__coachCarouselTimers.push(timer);
    });
}
const renderCoachAnalysis = renderTennisStats;

// 球友管理（约球/陪练 上下布局，各自独立筛选排序）
async function renderTennisPartners() {
    const view = $('#view');
    const [partners, statsRaw, allRecords, allCourts] = await Promise.all([
        api('GET','/api/tennis/partners').catch(() => []),
        api('GET','/api/tennis/partners/stats').catch(() => []),
        api('GET','/api/tennis/records').catch(() => []),
        api('GET','/api/tennis/courts').catch(() => []),
    ]);
    window.__tennisRecords = allRecords;
    window.__tennisCourtMap = Object.fromEntries(allCourts.map(c => [c.id, c.name]));

    const norm = s => (s || '').trim().replace(/['"`]+$/, '').replace(/^['"`]+/, '').trim().toLowerCase();
    const statsMap = {};
    statsRaw.forEach(s => { statsMap[norm(s.name)] = s; });
    const pmerged = partners.map(p => {
        const s = statsMap[norm(p.name)] || { total: 0, last_at: 0 };
        return { ...p, total: s.total, last_at: s.last_at };
    });

    // 状态：约球/陪练 各自独立，没有 tab
    const state = window.__tennisPartnerState || (window.__tennisPartnerState = {
        约球: { gender: '全部', sort: 'last_at' },
        陪练: { gender: '全部', sort: 'last_at' },
    });

    const formatDate = ts => {
        if (!ts) return '从未';
        // 按本地日期边界比较（00:00），避免午夜前后几小时的毫秒差导致"今天/昨天"判断错误
        const dayStart = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
        const diffDays = Math.floor((dayStart(new Date()) - dayStart(new Date(ts))) / 86400000);
        if (diffDays === 0) return '今天';
        if (diffDays === 1) return '昨天';
        if (diffDays < 30) return diffDays + '天前';
        if (diffDays < 365) return Math.floor(diffDays/30) + '月前';
        return `${new Date(ts).getFullYear()}-${String(new Date(ts).getMonth()+1).padStart(2,'0')}-${String(new Date(ts).getDate()).padStart(2,'0')}`;
    };

    // 卡片
    const genderIcon = g => g === '男' ? '♂' : g === '女' ? '♀' : '';
    const genderColor = g => g === '男' ? 'bg-blue-50 text-blue-500' : g === '女' ? 'bg-pink-50 text-pink-500' : 'bg-gray-50 text-gray-400';
    const partnerCard = p => {
        const avatarUrl = p.avatar ? `/api/media/stored/${p.avatar}` : '';
        // 有头像时右侧空间被头像占了，编辑/删除按钮挪到文字区右上角；没头像则保持原位置
        const hasAvatar = !!avatarUrl;
        const btnPosClass = hasAvatar
            ? 'absolute top-2 left-2 opacity-0 group-hover:opacity-100'
            : 'absolute top-2 right-2 opacity-0 group-hover:opacity-100';
        return `
    <div data-pclick="${p.id}" class="bg-white rounded-xl border border-gray-100 p-4 hover:shadow-md transition cursor-pointer group relative flex gap-3">
        <!-- 编辑/删除按钮（用 stopPropagation 阻止冒泡，避免触发 pclick） -->
        <div class="${btnPosClass} transition flex gap-1 z-10">
            <button data-pedit="${p.id}" title="编辑" class="w-7 h-7 rounded bg-white/90 backdrop-blur border border-gray-200 hover:bg-blue-50 hover:text-blue-600 text-gray-500 flex items-center justify-center text-sm transition shadow-sm">✎</button>
            <button data-pdel="${p.id}" title="删除" class="w-7 h-7 rounded bg-white/90 backdrop-blur border border-gray-200 hover:bg-red-50 hover:text-red-600 text-gray-500 flex items-center justify-center text-sm transition shadow-sm">✕</button>
        </div>
        <div class="flex-1 min-w-0 ${hasAvatar ? 'pr-1' : ''}">
            <div class="flex items-center gap-1.5">
                <span class="font-medium truncate">${p.name}</span>
                ${p.gender ? `<span class="text-xs rounded px-1.5 py-0.5 shrink-0 ${genderColor(p.gender)}">${genderIcon(p.gender)} ${p.gender}</span>` : ''}
                ${(p.out_of_town || p.outOfTown) ? `<span class="text-xs rounded px-1.5 py-0.5 shrink-0 bg-orange-50 text-orange-500">📍 外地</span>` : ''}
            </div>
            <div class="flex items-center gap-3 mt-1.5 text-xs text-gray-400">
                <span>🏸 ${p.total}场</span>
                <span>🕐 ${formatDate(p.last_at)}</span>
            </div>
            ${p.note ? `<div class="text-xs text-gray-400 mt-1 truncate">${p.note}</div>` : ''}
        </div>
        ${avatarUrl ? `<img data-pavatar="${avatarUrl}" src="${avatarUrl}" class="w-14 h-14 rounded-lg object-cover border border-gray-100 shrink-0 cursor-pointer hover:opacity-90 transition" title="点击查看大图">` : ''}
    </div>`;
    };

    // 事件委托：卡片点击 vs 头像点击（头像 stopPropagation 后单独处理）
    view.addEventListener('click', e => {
        // 头像 → 大图预览
        const avatarEl = e.target.closest('[data-pavatar]');
        if (avatarEl) {
            e.stopPropagation();
            const url = avatarEl.dataset.pavatar;
            const ov = document.createElement('div');
            ov.className = 'fixed inset-0 z-[100] bg-black/80 flex items-center justify-center p-8';
            ov.innerHTML = `<img src="${url}" class="max-w-full max-h-full object-contain rounded-lg shadow-2xl" onclick="event.stopPropagation()">`;
            ov.onclick = () => ov.remove();
            document.body.appendChild(ov);
            return;
        }
        // 卡片 → 球友抽屉
        const cardEl = e.target.closest('[data-pclick]');
        if (!cardEl) return;
        // 编辑/删除按钮单独处理（在下面绑定），这里不处理
    });

    // 渲染一个分组块（标题 + 筛选按钮 + 卡片网格）
    const renderGroup = (type, emoji, titleColor, addBtnColor) => {
        const st = state[type];
        let filtered = pmerged.filter(p => (p.partner_type || '约球') === type);
        if (st.gender !== '全部') filtered = filtered.filter(p => p.gender === st.gender);

        // 三种排序状态
        if (st.sort === 'last_at') filtered.sort((a,b) => b.last_at - a.last_at);
        else if (st.sort === 'total') filtered.sort((a,b) => b.total - a.total);
        else if (st.sort === 'id') filtered.sort((a,b) => b.id - a.id);

        const sortActive = st.sort !== 'last_at';
        const sortLabel = st.sort === 'last_at' ? '最近打球' : st.sort === 'total' ? '按次数' : '新创建';

        const cards = filtered.length === 0
            ? `<div class="text-center text-gray-400 py-8 col-span-full">暂无${type}球友</div>`
            : filtered.map(partnerCard).join('');

        // 性别循环按钮内容
        let gcLabel;
        if (st.gender === '全部') gcLabel = `<span class="text-blue-500">♂</span><span class="text-pink-500">♀</span> 全部`;
        else if (st.gender === '男') gcLabel = `<span class="text-blue-500">♂</span> 男`;
        else gcLabel = `<span class="text-pink-500">♀</span> 女`;

        return `
        <div class="mb-6" data-group="${type}">
            <!-- 标题 + 筛选 -->
            <div class="flex items-center justify-between mb-2">
                <div class="flex items-center gap-2">
                    <span class="text-lg">${emoji}</span>
                    <span class="text-sm font-semibold ${titleColor}">${type}球友</span>
                    <span class="text-xs text-gray-400">${filtered.length} 人</span>
                </div>
                <div class="flex items-center gap-2">
                    <!-- 性别循环 -->
                    <button data-gc="${type}" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs border ${st.gender !== '全部' ? 'bg-gray-600 text-white border-gray-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}">
                        ${gcLabel} <span class="opacity-60">⟳</span>
                    </button>
                    <!-- 排序循环（三种：最近打球 → 按次数 → 新创建） -->
                    <button data-sc="${type}" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs border ${sortActive ? 'bg-gray-600 text-white border-gray-600' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}">
                        ↕ ${sortLabel} ⟳
                    </button>
                    <!-- 新增 -->
                    <button data-add="${type}" class="px-2.5 py-1 text-xs rounded-md ${addBtnColor} hover:opacity-90 text-white font-medium">+</button>
                </div>
            </div>
            <!-- 卡片网格 -->
            <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">${cards}</div>
        </div>`;
    };

    view.innerHTML = `
    <div class="mb-6">
        <div class="flex items-center justify-between mb-4">
            <h1 class="text-2xl font-bold">👥 球友管理</h1>
            <button data-partner-add class="px-3 py-1.5 text-sm rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white font-medium transition">
                + 新增球友
            </button>
        </div>
    </div>
    ${renderGroup('约球', '🎾', 'text-emerald-600', 'bg-emerald-500')}
    ${renderGroup('陪练', '💰', 'text-amber-600', 'bg-amber-500')}
    `;

    // 性别循环事件
    $$('[data-gc]').forEach(btn => {
        btn.onclick = () => {
            const type = btn.dataset.gc;
            const order = ['全部', '男', '女'];
            const idx = order.indexOf(state[type].gender);
            state[type].gender = order[(idx + 1) % order.length];
            renderTennisPartners();
        };
    });

    // 排序循环事件：最近打球 → 按次数 → 新创建 → 最近打球
    $$('[data-sc]').forEach(btn => {
        btn.onclick = () => {
            const type = btn.dataset.sc;
            const order = ['last_at', 'total', 'id'];
            const idx = order.indexOf(state[type].sort);
            state[type].sort = order[(idx + 1) % order.length];
            renderTennisPartners();
        };
    });

    // 每组的新增小按钮
    $$('[data-add]').forEach(btn => {
        btn.onclick = () => showPartnerModal({ id: 0, name: '', gender: '', partner_type: btn.dataset.add, note: '' });
    });

    // 编辑/删除
    $$('[data-pedit]').forEach(btn => {
        btn.onclick = e => {
            e.preventDefault(); e.stopPropagation();
            const p = partners.find(x => x.id == btn.dataset.pedit);
            if (p) showPartnerModal(p);
        };
    });
    $$('[data-pdel]').forEach(btn => {
        btn.onclick = e => {
            e.preventDefault(); e.stopPropagation();
            const id = btn.dataset.pdel;
            if (confirm('确认删除这个球友？（不会影响历史约球记录）')) {
                api('DELETE', `/api/tennis/partners/${id}`).then(() => renderTennisPartners());
            }
        };
    });

    // 顶部新增按钮（默认约球）
    $(`[data-partner-add]`).onclick = () => showPartnerModal({ id: 0, name: '', gender: '', partner_type: '约球', note: '' });

    // 点击卡片 → 抽屉（排除头像/编辑/删除按钮区域）
    $$('[data-pclick]').forEach(card => {
        card.onclick = e => {
            if (e.target.closest('[data-pavatar]') || e.target.closest('[data-pedit]') || e.target.closest('[data-pdel]')) return;
            const id = card.dataset.pclick;
            const p = partners.find(x => String(x.id) === String(id));
            if (p) showPartnerDrawer(p, window.__tennisRecords || []);
        };
    });
}

// ========== 球友约球记录抽屉 ==========
function showPartnerDrawer(partner, allRecords) {
    const norm = s => (s || '').trim().replace(/['"`]+$/, '').replace(/^['"`]+/, '').trim().toLowerCase();
    const pname = norm(partner.name);
    const courtMap = window.__tennisCourtMap || {};

    // 筛选：partner 包含该名字，且未取消
    const records = allRecords
        .filter(r => !r.is_cancelled && norm(r.partner).includes(pname))
        .sort((a, b) => b.timestamp - a.timestamp);

    // 格式化辅助
    const fmtDate = ts => {
        if (!ts) return '从未';
        const d = new Date(ts);
        const now = new Date();
        const diffDays = Math.floor((now - d) / 86400000);
        if (diffDays === 0) return '今天';
        if (diffDays === 1) return '昨天';
        if (diffDays < 30) return diffDays + '天前';
        if (diffDays < 365) return Math.floor(diffDays / 30) + '个月前';
        return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    };

    const fmtFullDate = ts => {
        const d = new Date(ts);
        return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
    };

    const fmtMoney = (fee, discount) => {
        if (!fee && fee !== 0) return '💰 -';
        const final = discount && discount < 100 ? Math.round(fee * discount / 100) : fee;
        return `💰 ¥${final}`;
    };

    // 按日期分组
    const groups = {};
    records.forEach(r => {
        const d = new Date(r.timestamp);
        const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
        (groups[key] = groups[key] || []).push(r);
    });
    const sortedDates = Object.keys(groups).sort().reverse();

    const lastAt = records.length > 0 ? records[0].timestamp : 0;

    // 关闭函数
    const closeDrawer = () => {
        drawer.classList.remove('translate-x-0');
        backdrop.classList.remove('opacity-100', 'pointer-events-auto');
        backdrop.classList.add('opacity-0', 'pointer-events-none');
        setTimeout(() => { backdrop.remove(); drawer.remove(); }, 300);
        document.removeEventListener('keydown', escHandler);
    };
    const escHandler = e => { if (e.key === 'Escape') closeDrawer(); };

    // 构建 DOM
    const backdrop = document.createElement('div');
    backdrop.className = 'fixed inset-0 bg-black/30 z-40 transition-opacity duration-300 opacity-0 pointer-events-none';
    backdrop.onclick = closeDrawer;

    const drawer = document.createElement('div');
    drawer.className = 'fixed top-0 right-0 h-full w-[520px] max-w-[95vw] bg-white shadow-2xl z-50 transform translate-x-full transition-transform duration-300 flex flex-col';

    // 类型 badge 样式
    const partnerTypeBadge = partner.partner_type === '陪练'
        ? '<span class="text-xs rounded px-2 py-0.5 bg-amber-50 text-amber-600">💰 陪练</span>'
        : '<span class="text-xs rounded px-2 py-0.5 bg-emerald-50 text-emerald-600">🎾 约球</span>';

    // 记录条目
    const renderRecord = r => {
        const typeClass = r.appoint_type === '陪练'
            ? 'bg-amber-50 text-amber-600 border-amber-100'
            : 'bg-emerald-50 text-emerald-600 border-emerald-100';
        const court = r.court_name_custom || courtMap[r.court_id] || '未知球场';
        return `
        <div class="pl-4 pb-4 relative">
            <div class="absolute left-[7px] top-2 w-3 h-3 rounded-full border-2 ${r.appoint_type === '陪练' ? 'border-amber-400 bg-white' : 'border-emerald-400 bg-white'}"></div>
            <div class="bg-gray-50 rounded-lg p-3 hover:bg-gray-100 transition">
                <div class="flex items-center gap-2 mb-1.5">
                    <span class="text-xs rounded px-2 py-0.5 border ${typeClass}">${r.appoint_type || '约球'}</span>
                    <span class="text-sm font-medium text-gray-700">${court || '未命名场地'}</span>
                </div>
                <div class="flex items-center gap-4 text-xs text-gray-500">
                    <span>${fmtFullDate(r.timestamp)}</span>
                    ${r.duration_minutes ? `<span>⏱ ${r.duration_minutes}min</span>` : ''}
                    ${r.fee || r.fee === 0 ? `<span>${fmtMoney(r.fee, r.discount_percentage)}</span>` : ''}
                    ${Number(r.transportation_fee) > 0 ? `<span class="text-[11px] text-gray-400">交通 ¥${Math.round(Number(r.transportation_fee) * 100) / 100}</span>` : ''}
                </div>
                ${r.score ? `<div class="text-xs text-gray-500 mt-1.5">📊 ${r.score}</div>` : ''}
                ${r.notes ? `<div class="text-xs text-gray-400 mt-1">📝 ${r.notes}</div>` : ''}
                ${r.training_intensity ? `<div class="text-xs text-gray-400 mt-1">强度: ${r.training_intensity}</div>` : ''}
            </div>
        </div>`;
    };

    let listHtml;
    if (records.length === 0) {
        listHtml = `
        <div class="flex-1 flex items-center justify-center text-center py-20">
            <div>
                <div class="text-6xl mb-4">🏸</div>
                <div class="text-gray-400 text-sm">暂无约球/陪练记录</div>
                <div class="text-gray-300 text-xs mt-1">历史记录中没有找到与 ${partner.name} 相关的条目</div>
            </div>
        </div>`;
    } else {
        listHtml = sortedDates.map(date => `
        <div class="mb-2">
            <div class="flex items-center gap-2 mb-3">
                <div class="w-3 h-3 rounded-full bg-gray-300"></div>
                <span class="text-sm font-semibold text-gray-700">${date}</span>
                <span class="text-xs text-gray-400">· ${fmtDate(new Date(date).getTime())}</span>
                <span class="text-xs text-gray-300 ml-auto">${groups[date].length}场</span>
            </div>
            ${groups[date].map(renderRecord).join('')}
        </div>`).join('');
    }

    drawer.innerHTML = `
    <!-- 顶部 -->
    <div class="flex items-center justify-between px-6 py-4 border-b border-gray-100 shrink-0">
        <div class="flex items-center gap-3">
            <div class="w-12 h-12 rounded-full bg-gray-100 flex items-center justify-center font-bold text-gray-600 text-lg">
                ${partner.name.charAt(0)}
            </div>
            <div>
                <div class="flex items-center gap-2">
                    <h2 class="text-lg font-bold">${partner.name}</h2>
                    ${partnerTypeBadge}
                </div>
                <div class="text-xs text-gray-500 mt-0.5">
                    共 <span class="font-semibold text-gray-700">${records.length}</span> 场
                    ${lastAt ? `· 最近 ${fmtDate(lastAt)}` : ''}
                </div>
            </div>
        </div>
        <button id="drawerClose" class="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-400 hover:text-gray-600 flex items-center justify-center text-xl transition">✕</button>
    </div>
    <!-- 列表 -->
    <div class="flex-1 overflow-y-auto px-6 py-4">
        ${listHtml}
    </div>`;

    document.body.appendChild(backdrop);
    document.body.appendChild(drawer);

    // 触发动画
    requestAnimationFrame(() => {
        drawer.classList.remove('translate-x-full');
        drawer.classList.add('translate-x-0');
        backdrop.classList.remove('opacity-0', 'pointer-events-none');
        backdrop.classList.add('opacity-100', 'pointer-events-auto');
    });

    // 绑定关闭
    drawer.querySelector('#drawerClose').onclick = closeDrawer;
    document.addEventListener('keydown', escHandler);
}

// 球友编辑弹窗
function showPartnerModal(p) {
    const isNew = !p.id || p.id === 0;
    // 头像 URL 组装
    const avatarUrl = p.avatar ? `/api/media/stored/${p.avatar}` : '';
    const modal = document.createElement('div');
    modal.className = 'modal-backdrop fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4';
    modal.innerHTML = `
    <div class="bg-white rounded-2xl shadow-xl w-full max-w-md" onclick="event.stopPropagation()">
        <div class="flex items-center justify-between px-6 py-4 border-b border-gray-100">
            <h2 class="text-lg font-semibold">${isNew ? '新增球友' : '编辑球友'}</h2>
            <button class="text-gray-400 hover:text-gray-600 text-xl" onclick="this.closest('.modal-backdrop').remove()">✕</button>
        </div>
        <form id="partnerForm" class="p-6 space-y-4">
            <!-- 头像上传区 -->
            <div class="flex items-center gap-4 pb-2 border-b border-gray-100">
                <div class="w-20 h-20 rounded-full overflow-hidden bg-gray-100 border border-gray-200 shrink-0 flex items-center justify-center" id="_avatarBox">
                    ${avatarUrl ? `<img id="_avatarImg" src="${avatarUrl}" class="w-full h-full object-cover">` : '<span class="text-gray-300 text-2xl">📷</span>'}
                </div>
                <div class="flex flex-col gap-2">
                    <label class="px-3 py-1.5 text-xs rounded-md bg-gray-100 hover:bg-gray-200 text-gray-700 cursor-pointer transition text-center">
                        📷 选择头像
                        <input type="file" id="_avatarInput" accept="image/*" class="hidden">
                    </label>
                    ${avatarUrl ? '<button type="button" id="_avatarRemove" class="px-3 py-1 text-xs rounded-md text-red-500 hover:bg-red-50 transition text-left">🗑 移除头像</button>' : ''}
                    <span class="text-xs text-gray-400">支持 JPG/PNG，≤10MB</span>
                </div>
            </div>
            <div>
                <label class="text-sm text-gray-600 block mb-1">姓名 <span class="text-red-400">*</span></label>
                <div class="flex items-center gap-3">
                    <input name="name" value="${p.name || ''}" required class="flex-1 px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-200 focus:border-emerald-400">
                    <label class="flex items-center gap-1.5 text-sm text-gray-600 shrink-0 cursor-pointer select-none">
                        <input type="checkbox" name="out_of_town" value="1" ${(p.out_of_town || p.outOfTown) ? 'checked' : ''} class="w-4 h-4 accent-emerald-500">
                        外地
                    </label>
                </div>
            </div>
            <div class="grid grid-cols-2 gap-4">
                <div>
                    <label class="text-sm text-gray-600 block mb-1">性别</label>
                    <select name="gender" class="w-full px-3 py-2 border border-gray-200 rounded-lg bg-white">
                        <option value="">未设置</option>
                        <option value="男" ${p.gender === '男' ? 'selected' : ''}>男</option>
                        <option value="女" ${p.gender === '女' ? 'selected' : ''}>女</option>
                    </select>
                </div>
                <div>
                    <label class="text-sm text-gray-600 block mb-1">类型</label>
                    <select name="partner_type" class="w-full px-3 py-2 border border-gray-200 rounded-lg bg-white">
                        <option value="约球" ${p.partner_type === '约球' ? 'selected' : ''}>约球</option>
                        <option value="陪练" ${p.partner_type === '陪练' ? 'selected' : ''}>陪练</option>
                    </select>
                </div>
            </div>
            <div>
                <label class="text-sm text-gray-600 block mb-1">创建时间</label>
                <input type="date" name="created_date" value="${p.created_date || p.createdDate || new Date().toISOString().slice(0,10)}" class="w-full px-3 py-2 border border-gray-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-emerald-200 focus:border-emerald-400">
            </div>
            <div>
                <label class="text-sm text-gray-600 block mb-1">备注</label>
                <textarea name="note" rows="2" class="w-full px-3 py-2 border border-gray-200 rounded-lg resize-none focus:outline-none focus:ring-2 focus:ring-emerald-200 focus:border-emerald-400">${p.note || ''}</textarea>
            </div>
            <div class="flex gap-3 pt-2">
                <button type="button" onclick="this.closest('.modal-backdrop').remove()" class="flex-1 px-4 py-2.5 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50">取消</button>
                <button type="submit" class="flex-1 px-4 py-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white font-medium transition">${isNew ? '添加' : '保存'}</button>
            </div>
        </form>
    </div>`;
    modal.onclick = e => { if (e.target === modal) modal.remove(); };
    document.body.appendChild(modal);

    // 头像上传状态（保存后用）
    let uploadedAvatar = p.avatar || '';

    // 头像文件选择
    const avatarInput = modal.querySelector('#_avatarInput');
    if (avatarInput) {
        avatarInput.onchange = async () => {
            const file = avatarInput.files[0];
            if (!file) return;
            if (file.size > 10 * 1024 * 1024) { alert('图片太大（超过 10MB）'); return; }
            // 先本地预览
            const reader = new FileReader();
            reader.onload = ev => {
                const box = modal.querySelector('#_avatarBox');
                box.innerHTML = `<img src="${ev.target.result}" class="w-full h-full object-cover">`;
            };
            reader.readAsDataURL(file);
            // 上传（必须有 id）
            if (isNew) {
                // 先保存球友拿到 id
                alert('请先填写姓名点击"添加"保存球友，再上传头像');
                return;
            }
            const fd = new FormData();
            fd.append('file', file);
            try {
                modal.querySelector('button[type=submit]').disabled = true;
                modal.querySelector('button[type=submit]').textContent = '上传中...';
                const res = await fetch(`/api/tennis/partners/avatar/${p.id}`, { method: 'POST', body: fd });
                if (!res.ok) throw new Error('上传失败');
                const data = await res.json();
                uploadedAvatar = data.avatar;
            } catch(err) {
                alert('头像上传失败: ' + err.message);
            } finally {
                modal.querySelector('button[type=submit]').disabled = false;
                modal.querySelector('button[type=submit]').textContent = '保存';
            }
        };
    }

    // 移除头像
    const removeBtn = modal.querySelector('#_avatarRemove');
    if (removeBtn) {
        removeBtn.onclick = async () => {
            uploadedAvatar = '';
            const box = modal.querySelector('#_avatarBox');
            box.innerHTML = '<span class="text-gray-300 text-2xl">📷</span>';
            removeBtn.remove();
            // 同步更新数据库
            if (!isNew) {
                try {
                    await api('PUT', `/api/tennis/partners/${p.id}`, { avatar: '' });
                } catch(err) { alert('移除失败: ' + err.message); }
            }
        };
    }

    // 绑定提交
    const form = modal.querySelector('#partnerForm');
    form.onsubmit = async e => {
        e.preventDefault();
        const fd = new FormData(form);
        const payload = {
            id: parseInt(p.id || 0),
            name: fd.get('name').trim(),
            gender: fd.get('gender') || '',
            partner_type: fd.get('partner_type') || '约球',
            note: fd.get('note').trim(),
            avatar: uploadedAvatar,
            created_date: fd.get('created_date') || '',
            out_of_town: fd.get('out_of_town') ? 1 : 0,
        };
        if (!payload.name) return;
        const method = isNew ? 'POST' : 'PUT';
        const url = isNew ? '/api/tennis/partners' : `/api/tennis/partners/${payload.id}`;
        try {
            await api(method, url, payload);
            modal.remove();
            renderTennisPartners();
        } catch(err) {
            alert('保存失败: ' + err.message);
        }
    };
}

// 快照 & 录像
async function renderTennisStorage() {
    const view = $('#view');
    const [videos, snaps] = await Promise.all([
        api('GET','/api/tennis/videos').catch(() => []),
        api('GET','/api/tennis/snapshots').catch(() => []),
    ]);
    view.innerHTML = `
    <div class="mb-6"><h1 class="text-2xl font-bold">💾 快照 & 录像</h1></div>
    <div class="space-y-6">
        <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
            <h2 class="font-semibold mb-3">📹 录像 ${videos.length ? `(${videos.length})` : ''}</h2>
            ${videos.length === 0 ? '<div class="text-gray-400 text-sm py-4 text-center">暂无录像（把视频文件放到 TENNIS_VIDEO_ROOT 目录即可）</div>' : `
            <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
                ${videos.map(v => {
                    const url = `/api/media/external/tennis/${v.matchId}`;
                    return `
                    <div class="flex items-center gap-3 border border-gray-100 rounded-lg p-3">
                        <video src="${url}" class="w-28 h-16 object-cover rounded bg-black" preload="metadata" controls></video>
                        <div class="flex-1 min-w-0">
                            <div class="font-medium text-sm truncate">${v.videoPath}</div>
                            <div class="text-xs text-gray-500">${fmtSize(v.fileSize)}</div>
                        </div>
                    </div>`;
                }).join('')}
            </div>`}
        </div>
        <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
            <h2 class="font-semibold mb-3">📦 快照 ${snaps.length ? `(${snaps.length})` : ''}</h2>
            ${snaps.length === 0 ? '<div class="text-gray-400 text-sm py-4 text-center">暂无快照，手机端备份一次试试</div>' : `
            <div class="space-y-2">
                ${snaps.map(s => `
                <div class="flex items-center gap-3 border border-gray-100 rounded-lg p-3">
                    <div class="text-2xl">📦</div>
                    <div class="flex-1 min-w-0">
                        <div class="font-medium truncate">${s.fileName}</div>
                        <div class="text-xs text-gray-500">${fmtSize(s.sizeBytes)} · ${fmtTime(s.createdAt)}</div>
                    </div>
                    <a href="/api/tennis/snapshot/${s.id}" download class="px-3 py-1.5 text-sm border rounded-lg hover:bg-gray-50">下载</a>
                    <button data-tsdel="${s.id}" class="px-3 py-1.5 text-sm border border-red-300 text-red-500 rounded-lg hover:bg-red-50">删</button>
                </div>`).join('')}
            </div>`}
        </div>
    </div>`;
    $$('[data-tsdel]').forEach(b => b.onclick = async () => {
        if (!(await confirmDialog('删除此快照？','删除',true))) return;
        await api('DELETE','/api/tennis/snapshot/'+b.dataset.tsdel);
        route();
    });
}

// 图片预览（和 diet 页面共用），支持 ◀ ▶ 按钮和 ← → 方向键切换、Esc 关闭
// metas 可选：[{title, note, id}] 与 urls 一一对应，传入时右下角出现信息图标，
//   鼠标悬停或点击图标才显示标题/备注浮层（默认不显示）
// onEdit 可选：备注浮层里的“编辑”按钮回调，参数为当前 meta
function openImagePreview(urls, startIdx=0, metas=null, onEdit=null) {
    let cur = startIdx;
    let infoPinned = false; // 点击信息图标后常驻，鼠标移开也不隐藏
    let hideTimer = null;
    const root = $('#modalRoot');
    const close = () => {
        document.removeEventListener('keydown', onKey);
        if (hideTimer) clearTimeout(hideTimer);
        root.innerHTML = '';
    };
    const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); close(); }
        else if (e.key === 'ArrowLeft' && urls.length > 1) { e.preventDefault(); cur = (cur-1+urls.length) % urls.length; render(); }
        else if (e.key === 'ArrowRight' && urls.length > 1) { e.preventDefault(); cur = (cur+1) % urls.length; render(); }
    };
    const render = () => {
        const meta = metas && metas[cur] ? metas[cur] : null;
        const hasPanel = !!(meta && (meta.title || meta.note || meta.taken_at || meta.size || meta.device));
        // 图片基本信息：拍摄日期 / 容量 / 拍摄设备，有则显示，小字不显眼
        const basicInfo = [];
        if (meta && meta.taken_at) {
            const d = new Date(meta.taken_at * 1000);
            const p = n => String(n).padStart(2, '0');
            basicInfo.push(`拍摄日期：${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`);
        }
        if (meta && meta.size) {
            basicInfo.push(`图片大小：${meta.size >= 1024 * 1024 ? (meta.size / 1024 / 1024).toFixed(1) + ' MB' : Math.round(meta.size / 1024) + ' KB'}`);
        }
        if (meta && meta.device) basicInfo.push(`拍摄设备：${escTopic(meta.device)}`);
        root.innerHTML = `
        <div id="_pp_backdrop" class="modal-backdrop fixed inset-0 z-50 flex items-center justify-center gap-4 p-4">
            <div class="relative flex items-center justify-center">
                <img src="${urls[cur]}" class="max-h-[90vh] object-contain rounded" style="max-width:95vw;background:#000">
                <div class="absolute bottom-0 left-0 right-0 flex items-center justify-center gap-3 py-3">
                    ${urls.length > 1 ? `<button id="_pp_prev" class="px-4 py-1.5 bg-white/90 rounded-lg">◀</button>` : ''}
                    <span class="text-white/80 text-sm bg-black/40 px-3 py-1 rounded">${cur+1} / ${urls.length}</span>
                    ${urls.length > 1 ? `<button id="_pp_next" class="px-4 py-1.5 bg-white/90 rounded-lg">▶</button>` : ''}
                    ${hasPanel ? `<button id="_pp_info" class="absolute right-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-white/90 text-gray-700 hover:bg-white flex items-center justify-center" title="查看备注">
                        <svg viewBox="0 0 24 24" class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01" stroke-linecap="round"/></svg>
                    </button>` : ''}
                </div>
                ${hasPanel ? `<div id="_pp_note" class="hidden absolute bottom-16 right-0 w-[340px] max-w-[85vw] max-h-[70vh] overflow-y-auto bg-white rounded-xl shadow-2xl p-5">
                    <div class="text-base font-semibold text-gray-800 break-words mb-2">${escTopic(meta.title || '')}</div>
                    <div class="text-sm text-gray-600 whitespace-pre-wrap break-words leading-relaxed">${meta.note ? escTopic(meta.note) : '<span class="text-gray-300">（无备注）</span>'}</div>
                    ${basicInfo.length ? `<div class="mt-3 pt-2 border-t border-gray-100 space-y-0.5">${basicInfo.map(s => `<div class="text-[11px] text-gray-400 leading-snug">${s}</div>`).join('')}</div>` : ''}
                    ${onEdit ? `<div class="mt-3 pt-3 border-t border-gray-100"><button id="_pp_edit" class="w-full px-4 py-2 text-sm text-blue-600 border border-blue-200 rounded-lg hover:bg-blue-50">编辑标题/备注</button></div>` : ''}
                </div>` : ''}
                <button id="_pp_close" class="absolute top-2 right-2 w-9 h-9 rounded-full bg-white/90 text-gray-700 text-lg">✕</button>
            </div>
        </div>`;
        $('#_pp_backdrop').onclick = (e) => { if (e.target.id === '_pp_backdrop') close(); };
        $('#_pp_close').onclick = close;
        if ($('#_pp_prev')) $('#_pp_prev').onclick = () => { cur = (cur-1+urls.length) % urls.length; render(); };
        if ($('#_pp_next')) $('#_pp_next').onclick = () => { cur = (cur+1) % urls.length; render(); };
        if ($('#_pp_edit')) $('#_pp_edit').onclick = () => { const m = meta; close(); onEdit(m); };
        if ($('#_pp_info')) {
            const noteEl = $('#_pp_note');
            const btnEl = $('#_pp_info');
            const showNotes = () => { if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; } noteEl.classList.remove('hidden'); };
            const hideNotes = () => {
                if (infoPinned) return;
                if (hideTimer) clearTimeout(hideTimer);
                hideTimer = setTimeout(() => noteEl.classList.add('hidden'), 180);
            };
            btnEl.onmouseenter = showNotes;
            btnEl.onmouseleave = hideNotes;
            btnEl.onclick = (e) => {
                e.stopPropagation();
                infoPinned = !infoPinned;
                if (infoPinned) showNotes(); else noteEl.classList.add('hidden');
            };
            noteEl.onmouseenter = showNotes;
            noteEl.onmouseleave = hideNotes;
            if (infoPinned) showNotes();
        }
    };
    document.addEventListener('keydown', onKey);
    render();
}

// ========== 我的足迹：StationGeo 城市坐标库 ==========
const STATION_GEO = (() => {
    const cityCoords = {
        // 直辖市
        "北京":[39.90,116.41],"上海":[31.23,121.47],"虹桥":[31.23,121.47],"浦东":[31.23,121.47],
        "天津":[39.08,117.20],"重庆":[29.56,106.55],
        // 华北
        "石家庄":[38.04,114.51],"唐山":[39.63,118.18],"秦皇岛":[39.94,119.60],"邯郸":[36.63,114.54],
        "保定":[38.87,115.49],"张家口":[40.77,114.89],"承德":[40.95,117.70],"沧州":[38.31,116.84],
        "廊坊":[39.54,116.68],"衡水":[37.73,115.67],"太原":[37.87,112.55],"大同":[40.08,113.30],
        "临汾":[36.09,111.52],"运城":[35.02,111.01],"阳泉":[37.85,113.58],"长治":[36.19,113.12],
        "晋城":[35.49,112.85],"呼和浩特":[40.84,111.75],"包头":[40.66,109.84],"鄂尔多斯":[39.60,109.78],
        "赤峰":[42.26,118.89],"通辽":[43.61,122.26],"乌兰察布":[41.03,113.13],
        // 东北
        "沈阳":[41.80,123.43],"大连":[38.91,121.61],"鞍山":[41.11,122.99],"抚顺":[41.87,123.96],
        "本溪":[41.30,123.77],"丹东":[40.00,124.39],"锦州":[41.10,121.13],"营口":[40.67,122.23],
        "盘锦":[41.12,122.07],"葫芦岛":[40.71,120.84],"朝阳":[41.57,120.45],"长春":[43.82,125.32],
        "吉林":[43.84,126.53],"四平":[43.17,124.35],"辽源":[42.90,125.15],"通化":[41.73,125.94],
        "白山":[41.94,126.43],"白城":[45.62,122.84],"松原":[45.14,124.82],"延吉":[42.89,129.51],
        "哈尔滨":[45.80,126.54],"齐齐哈尔":[47.35,123.97],"牡丹江":[44.55,129.63],"佳木斯":[46.80,130.32],
        "大庆":[46.59,125.10],"绥化":[46.65,126.97],"鸡西":[45.30,130.97],"鹤岗":[47.33,130.30],
        "双鸭山":[46.65,131.16],"伊春":[47.73,128.90],"七台河":[45.77,131.00],
        // 华东
        "南京":[32.06,118.80],"南京南":[32.06,118.80],"南京北":[32.06,118.80],"南京东":[32.06,118.80],
        "无锡":[31.49,120.31],"徐州":[34.27,117.18],"常州":[31.81,119.97],"苏州":[31.30,120.59],
        "南通":[31.98,120.89],"连云港":[34.60,119.22],"淮安":[33.51,119.14],"盐城":[33.35,120.16],
        "扬州":[32.39,119.42],"镇江":[32.20,119.45],"泰州":[32.49,119.92],"宿迁":[33.96,118.28],
        "杭州":[30.27,120.16],"宁波":[29.87,121.54],"温州":[27.99,120.70],"嘉兴":[30.80,120.76],
        "湖州":[30.87,120.10],"绍兴":[30.03,120.58],"金华":[29.08,119.65],"衢州":[28.94,118.86],
        "舟山":[29.99,122.11],"台州":[28.66,121.66],"丽水":[28.45,119.92],
        "合肥":[31.82,117.23],"芜湖":[31.35,118.43],"蚌埠":[32.92,117.39],"淮南":[32.63,116.99],
        "马鞍山":[31.67,118.51],"淮北":[33.97,116.79],"铜陵":[30.93,117.81],"安庆":[30.54,117.06],
        "黄山":[29.72,118.34],"滁州":[32.30,118.32],"阜阳":[32.88,115.82],"宿州":[33.64,116.98],
        "六安":[31.73,116.51],"亳州":[33.85,115.78],"池州":[30.66,117.49],"宣城":[30.95,118.76],
        "福州":[26.07,119.30],"厦门":[24.48,118.09],"莆田":[25.43,119.01],"三明":[26.27,117.64],
        "泉州":[24.87,118.68],"漳州":[24.51,117.65],"南平":[26.64,118.18],"龙岩":[25.10,117.01],
        "宁德":[26.66,119.65],"南昌":[28.68,115.86],"景德镇":[29.27,117.18],"萍乡":[27.62,113.85],
        "九江":[29.71,116.00],"新余":[27.82,114.92],"鹰潭":[28.24,117.07],"赣州":[25.83,114.94],
        "吉安":[27.11,114.99],"宜春":[27.80,114.42],"抚州":[27.98,116.36],"上饶":[28.46,117.94],
        "济南":[36.65,117.12],"青岛":[36.07,120.38],"淄博":[36.81,118.05],"枣庄":[34.81,117.32],
        "东营":[37.43,118.58],"烟台":[37.46,121.45],"潍坊":[36.71,119.16],"济宁":[35.41,116.58],
        "泰安":[36.20,117.09],"威海":[37.51,122.12],"日照":[35.38,119.53],"临沂":[35.10,118.36],
        "德州":[37.43,116.36],"聊城":[36.45,115.99],"滨州":[37.38,117.97],"菏泽":[35.24,115.48],
        // 华中
        "郑州":[34.75,113.63],"开封":[34.59,114.46],"洛阳":[34.62,112.45],"平顶山":[33.77,113.19],
        "安阳":[36.10,114.39],"鹤壁":[35.75,114.30],"新乡":[35.31,113.93],"焦作":[35.23,113.24],
        "濮阳":[35.76,115.03],"许昌":[34.04,113.85],"漯河":[33.58,114.02],"三门峡":[34.77,111.53],
        "南阳":[33.00,112.53],"商丘":[34.41,115.66],"信阳":[32.15,114.07],"周口":[33.63,114.65],
        "驻马店":[32.98,114.03],"武汉":[30.59,114.31],"汉口":[30.59,114.31],"武昌":[30.59,114.31],
        "黄石":[30.20,115.04],"十堰":[32.63,110.80],"宜昌":[30.69,111.29],"襄阳":[32.01,112.12],
        "鄂州":[30.39,114.80],"荆门":[31.04,112.20],"孝感":[30.92,113.92],"云梦":[31.02,113.76],
        "荆州":[30.33,112.24],"黄冈":[30.45,114.87],"咸宁":[29.84,114.32],"随州":[31.72,113.38],
        "长沙":[28.23,112.94],"株洲":[27.83,113.13],"湘潭":[27.83,112.94],"衡阳":[26.89,112.57],
        "邵阳":[27.24,111.47],"岳阳":[29.36,113.13],"常德":[29.03,111.70],"张家界":[29.12,110.48],
        "益阳":[28.57,112.36],"郴州":[25.77,113.01],"永州":[26.43,111.61],"怀化":[27.55,110.00],
        "娄底":[27.70,112.00],"湘西":[28.31,109.74],
        // 华南
        "广州":[23.13,113.26],"韶关":[24.81,113.60],"深圳":[22.54,114.06],"珠海":[22.27,113.58],
        "汕头":[23.35,116.68],"佛山":[23.02,113.12],"江门":[22.58,113.08],"湛江":[21.27,110.36],
        "茂名":[21.66,110.93],"肇庆":[23.05,112.47],"惠州":[23.11,114.42],"梅州":[24.33,116.12],
        "汕尾":[22.78,115.37],"河源":[23.74,114.70],"阳江":[21.86,111.98],"清远":[23.68,113.06],
        "东莞":[23.02,113.75],"长安":[23.02,113.75],"长安西":[23.02,113.75],"虎门":[23.02,113.75],
        "虎门北":[23.02,113.75],"常平":[23.02,113.75],"东莞东":[23.02,113.75],"东莞西":[23.02,113.75],
        "松山湖":[23.02,113.75],"中山":[22.52,113.39],"潮州":[23.66,116.62],"揭阳":[23.55,116.37],
        "云浮":[22.93,112.04],"南宁":[22.82,108.37],"柳州":[24.33,109.43],"桂林":[25.27,110.29],
        "梧州":[23.48,111.28],"北海":[21.47,109.14],"防城港":[21.61,108.35],"钦州":[21.98,108.62],
        "贵港":[23.10,109.60],"玉林":[22.65,110.15],"百色":[23.90,106.62],"贺州":[24.40,111.55],
        "河池":[24.69,108.09],"来宾":[23.75,109.23],"崇左":[22.40,107.35],
        "海口":[20.04,110.20],"三亚":[18.25,109.51],"三沙":[16.83,112.33],"儋州":[19.52,109.58],
        "琼海":[19.26,110.47],"文昌":[19.54,110.75],"万宁":[18.80,110.39],"五指山":[18.78,109.52],
        // 西南
        "成都":[30.57,104.07],"绵阳":[31.47,104.68],"德阳":[31.13,104.40],"广元":[32.44,105.84],
        "南充":[30.84,106.11],"广安":[30.47,106.63],"达州":[31.21,107.47],"巴中":[31.87,106.77],
        "遂宁":[30.53,105.57],"内江":[29.58,105.06],"乐山":[29.54,103.77],"资阳":[30.13,104.63],
        "宜宾":[28.75,104.63],"自贡":[29.34,104.78],"泸州":[28.87,105.44],"攀枝花":[26.58,101.72],
        "雅安":[30.01,103.00],"眉山":[30.05,103.85],"西昌":[27.91,102.26],
        "贵阳":[26.65,106.63],"遵义":[27.69,106.90],"六盘水":[26.59,104.83],"安顺":[26.25,105.95],
        "毕节":[27.28,105.28],"铜仁":[27.72,109.18],"凯里":[26.59,107.81],"都匀":[26.26,107.51],"兴义":[24.95,104.90],
        "昆明":[24.88,102.83],"曲靖":[25.49,103.80],"玉溪":[24.35,102.55],"大理":[25.61,100.27],
        "丽江":[26.87,100.23],"昭通":[27.34,103.72],"保山":[25.11,99.17],"普洱":[22.79,100.97],
        "临沧":[23.88,100.09],"楚雄":[25.04,101.55],"红河":[23.37,102.40],"文山":[23.37,104.24],
        "西双版纳":[22.01,100.79],"德宏":[24.44,98.58],
        "拉萨":[29.65,91.13],"日喀则":[29.27,88.88],"林芝":[29.65,94.36],"昌都":[31.14,97.17],"那曲":[31.48,92.07],
        // 西北
        "西安":[34.34,108.94],"宝鸡":[34.38,107.24],"咸阳":[34.33,108.71],"渭南":[34.50,109.51],
        "汉中":[33.07,107.03],"安康":[32.69,109.03],"商洛":[33.87,109.95],"延安":[36.59,109.49],
        "榆林":[38.29,109.73],"铜川":[34.90,108.95],
        "兰州":[36.06,103.83],"天水":[34.58,105.72],"白银":[36.54,104.14],"武威":[37.93,102.63],
        "张掖":[38.93,100.45],"酒泉":[39.73,98.51],"平凉":[35.22,106.67],"庆阳":[35.71,107.64],
        "定西":[35.58,104.63],"陇南":[33.39,104.92],"嘉峪关":[39.77,98.28],"金昌":[38.52,102.19],
        "西宁":[36.62,101.78],"海东":[36.50,102.10],"格尔木":[36.40,94.91],"德令哈":[37.37,97.37],
        "银川":[38.49,106.23],"石嘴山":[38.98,106.38],"吴忠":[37.99,106.20],"中卫":[37.50,105.20],"固原":[36.02,106.29],
        "乌鲁木齐":[43.83,87.62],"克拉玛依":[45.59,84.87],"吐鲁番":[42.96,89.19],"哈密":[42.83,93.51],
        "伊宁":[43.91,81.32],"库尔勒":[41.73,86.12],"阿克苏":[41.17,80.26],"喀什":[39.47,75.99],
        "和田":[37.11,79.91],"阿勒泰":[47.85,88.14],"塔城":[46.75,82.99],"石河子":[44.30,86.03],
        // 港澳
        "香港":[22.32,114.17],"澳门":[22.20,113.55]
    };
    const aliasToCity = {
        "虹桥":"上海","浦东":"上海","汉口":"武汉","武昌":"武汉",
        "南京南":"南京","南京北":"南京","南京东":"南京",
        "长安":"东莞","长安西":"东莞","虎门":"东莞","虎门北":"东莞","常平":"东莞","东莞东":"东莞","东莞西":"东莞","松山湖":"东莞"
    };
    function resolve(name) {
        const s = (name||'').trim();
        if (!s) return null;
        if (cityCoords[s]) { const [lat,lng] = cityCoords[s]; return [lng, lat]; } // ECharts = [lng,lat]
        const hit = Object.keys(cityCoords).filter(k => s.startsWith(k)).sort((a,b)=>b.length-a.length)[0];
        if (!hit) return null;
        const [lat,lng] = cityCoords[hit];
        return [lng, lat];
    }
    function resolveCity(name) {
        const s = (name||'').trim();
        if (!s) return null;
        if (aliasToCity[s]) return aliasToCity[s];
        if (cityCoords[s]) return s;
        const hit = Object.keys(cityCoords).filter(k => s.startsWith(k)).sort((a,b)=>b.length-a.length)[0];
        if (!hit) return null;
        return aliasToCity[hit] || hit;
    }
    return { resolve, resolveCity };
})();

// ========== 我的足迹渲染 ==========
let __footprintChart = null;
async function renderTripFootprint() {
    const view = $('#view');
    const tickets = await api('GET','/api/trip/tickets').catch(() => []) || [];
    console.log('👣 Footprint: tickets=', tickets.length);
    console.log('👣 Sample type/from:', tickets.slice(0,3).map(t=>({type:t.type, from:t.from_name, to:t.to_name, rf:t.refund_fee_percent})));

    // 只保留 TRAIN / PLANE / CAR 的交通足迹
    const transport = tickets.filter(t => !isRefundedOrRebooked(t) && (t.type === 'TRAIN' || t.type === 'PLANE' || t.type === 'CAR'));
    console.log('👣 transport after filter:', transport.length, 'types:', [...new Set(transport.map(t=>t.type))]);

    // 城市 → 省份映射（用于省份高亮）
    const cityToProvince = {
        "北京":"北京","天津":"天津","上海":"上海","重庆":"重庆","香港":"香港","澳门":"澳门",
        // 河北
        "石家庄":"河北","唐山":"河北","秦皇岛":"河北","邯郸":"河北","保定":"河北","张家口":"河北","承德":"河北","沧州":"河北","廊坊":"河北","衡水":"河北",
        // 山西
        "太原":"山西","大同":"山西","临汾":"山西","运城":"山西","阳泉":"山西","长治":"山西","晋城":"山西",
        // 内蒙古
        "呼和浩特":"内蒙古","包头":"内蒙古","鄂尔多斯":"内蒙古","赤峰":"内蒙古","通辽":"内蒙古","乌兰察布":"内蒙古",
        // 辽宁
        "沈阳":"辽宁","大连":"辽宁","鞍山":"辽宁","抚顺":"辽宁","本溪":"辽宁","丹东":"辽宁","锦州":"辽宁","营口":"辽宁","盘锦":"辽宁","葫芦岛":"辽宁","朝阳":"辽宁",
        // 吉林
        "长春":"吉林","吉林":"吉林","四平":"吉林","辽源":"吉林","通化":"吉林","白山":"吉林","白城":"吉林","松原":"吉林","延吉":"吉林",
        // 黑龙江
        "哈尔滨":"黑龙江","齐齐哈尔":"黑龙江","牡丹江":"黑龙江","佳木斯":"黑龙江","大庆":"黑龙江","绥化":"黑龙江","鸡西":"黑龙江","鹤岗":"黑龙江","双鸭山":"黑龙江","伊春":"黑龙江","七台河":"黑龙江",
        // 江苏
        "南京":"江苏","无锡":"江苏","徐州":"江苏","常州":"江苏","苏州":"江苏","南通":"江苏","连云港":"江苏","淮安":"江苏","盐城":"江苏","扬州":"江苏","镇江":"江苏","泰州":"江苏","宿迁":"江苏",
        // 浙江
        "杭州":"浙江","宁波":"浙江","温州":"浙江","嘉兴":"浙江","湖州":"浙江","绍兴":"浙江","金华":"浙江","衢州":"浙江","舟山":"浙江","台州":"浙江","丽水":"浙江",
        // 安徽
        "合肥":"安徽","芜湖":"安徽","蚌埠":"安徽","淮南":"安徽","马鞍山":"安徽","淮北":"安徽","铜陵":"安徽","安庆":"安徽","黄山":"安徽","滁州":"安徽","阜阳":"安徽","宿州":"安徽","六安":"安徽","亳州":"安徽","池州":"安徽","宣城":"安徽",
        // 福建
        "福州":"福建","厦门":"福建","莆田":"福建","三明":"福建","泉州":"福建","漳州":"福建","南平":"福建","龙岩":"福建","宁德":"福建",
        // 江西
        "南昌":"江西","景德镇":"江西","萍乡":"江西","九江":"江西","新余":"江西","鹰潭":"江西","赣州":"江西","吉安":"江西","宜春":"江西","抚州":"江西","上饶":"江西",
        // 山东
        "济南":"山东","青岛":"山东","淄博":"山东","枣庄":"山东","东营":"山东","烟台":"山东","潍坊":"山东","济宁":"山东","泰安":"山东","威海":"山东","日照":"山东","临沂":"山东","德州":"山东","聊城":"山东","滨州":"山东","菏泽":"山东",
        // 河南
        "郑州":"河南","开封":"河南","洛阳":"河南","平顶山":"河南","安阳":"河南","鹤壁":"河南","新乡":"河南","焦作":"河南","濮阳":"河南","许昌":"河南","漯河":"河南","三门峡":"河南","南阳":"河南","商丘":"河南","信阳":"河南","周口":"河南","驻马店":"河南",
        // 湖北
        "武汉":"湖北","黄石":"湖北","十堰":"湖北","宜昌":"湖北","襄阳":"湖北","鄂州":"湖北","荆门":"湖北","孝感":"湖北","云梦":"湖北","荆州":"湖北","黄冈":"湖北","咸宁":"湖北","随州":"湖北",
        // 湖南
        "长沙":"湖南","株洲":"湖南","湘潭":"湖南","衡阳":"湖南","邵阳":"湖南","岳阳":"湖南","常德":"湖南","张家界":"湖南","益阳":"湖南","郴州":"湖南","永州":"湖南","怀化":"湖南","娄底":"湖南","湘西":"湖南",
        // 广东
        "广州":"广东","韶关":"广东","深圳":"广东","珠海":"广东","汕头":"广东","佛山":"广东","江门":"广东","湛江":"广东","茂名":"广东","肇庆":"广东","惠州":"广东","梅州":"广东","汕尾":"广东","河源":"广东","阳江":"广东","清远":"广东","东莞":"广东","中山":"广东","潮州":"广东","揭阳":"广东","云浮":"广东",
        // 广西
        "南宁":"广西","柳州":"广西","桂林":"广西","梧州":"广西","北海":"广西","防城港":"广西","钦州":"广西","贵港":"广西","玉林":"广西","百色":"广西","贺州":"广西","河池":"广西","来宾":"广西","崇左":"广西",
        // 海南
        "海口":"海南","三亚":"海南","三沙":"海南","儋州":"海南","琼海":"海南","文昌":"海南","万宁":"海南","五指山":"海南",
        // 四川
        "成都":"四川","绵阳":"四川","德阳":"四川","广元":"四川","南充":"四川","广安":"四川","达州":"四川","巴中":"四川","遂宁":"四川","内江":"四川","乐山":"四川","资阳":"四川","宜宾":"四川","自贡":"四川","泸州":"四川","攀枝花":"四川","雅安":"四川","眉山":"四川","西昌":"四川",
        // 贵州
        "贵阳":"贵州","遵义":"贵州","六盘水":"贵州","安顺":"贵州","毕节":"贵州","铜仁":"贵州","凯里":"贵州","都匀":"贵州","兴义":"贵州",
        // 云南
        "昆明":"云南","曲靖":"云南","玉溪":"云南","大理":"云南","丽江":"云南","昭通":"云南","保山":"云南","普洱":"云南","临沧":"云南","楚雄":"云南","红河":"云南","文山":"云南","西双版纳":"云南","德宏":"云南",
        // 西藏
        "拉萨":"西藏","日喀则":"西藏","林芝":"西藏","昌都":"西藏","那曲":"西藏",
        // 陕西
        "西安":"陕西","宝鸡":"陕西","咸阳":"陕西","渭南":"陕西","汉中":"陕西","安康":"陕西","商洛":"陕西","延安":"陕西","榆林":"陕西","铜川":"陕西",
        // 甘肃
        "兰州":"甘肃","天水":"甘肃","白银":"甘肃","武威":"甘肃","张掖":"甘肃","酒泉":"甘肃","平凉":"甘肃","庆阳":"甘肃","定西":"甘肃","陇南":"甘肃","嘉峪关":"甘肃","金昌":"甘肃",
        // 青海
        "西宁":"青海","海东":"青海","格尔木":"青海","德令哈":"青海",
        // 宁夏
        "银川":"宁夏","石嘴山":"宁夏","吴忠":"宁夏","中卫":"宁夏","固原":"宁夏",
        // 新疆
        "乌鲁木齐":"新疆","克拉玛依":"新疆","吐鲁番":"新疆","哈密":"新疆","伊宁":"新疆","库尔勒":"新疆","阿克苏":"新疆","喀什":"新疆","和田":"新疆","阿勒泰":"新疆","塔城":"新疆","石河子":"新疆"
    };
    // ECharts 中国地图省份名（GeoJSON 用的是"新疆"、"内蒙古"等）
    const provinceNameMap = {
        "北京":"北京市","天津":"天津市","上海":"上海市","重庆":"重庆市",
        "河北":"河北省","山西":"山西省","内蒙古":"内蒙古自治区",
        "辽宁":"辽宁省","吉林":"吉林省","黑龙江":"黑龙江省",
        "江苏":"江苏省","浙江":"浙江省","安徽":"安徽省","福建":"福建省","江西":"江西省","山东":"山东省",
        "河南":"河南省","湖北":"湖北省","湖南":"湖南省",
        "广东":"广东省","广西":"广西壮族自治区","海南":"海南省",
        "四川":"四川省","贵州":"贵州省","云南":"云南省","西藏":"西藏自治区",
        "陕西":"陕西省","甘肃":"甘肃省","青海":"青海省","宁夏":"宁夏回族自治区","新疆":"新疆维吾尔自治区",
        "香港":"香港特别行政区","澳门":"澳门特别行政区"
    };

    // 处理筛选：飞机 / 火车 / 汽车
    let showPlane = true, showTrain = true, showCar = true;
    let __filterState = { showPlane, showTrain, showCar };

    function filterTickets(list, f) {
        return list.filter(t => {
            if (t.type === 'PLANE') return f.showPlane;
            if (t.type === 'TRAIN') return f.showTrain;
            if (t.type === 'CAR') return f.showCar;
            return true;
        });
    }

    // 基础统计（不依赖筛选）
    const allCities = new Set();
    const allProvinces = new Set();
    tickets.forEach(t => {
        ['from_name','to_name'].forEach(k => {
            const city = STATION_GEO.resolveCity(t[k]);
            if (city) {
                allCities.add(city);
                const prov = cityToProvince[city];
                if (prov) allProvinces.add(prov);
            }
        });
    });
    console.log('👣 allCities:', allCities.size, [...allCities]);
    console.log('👣 allProvinces:', allProvinces.size, [...allProvinces]);
    console.log('👣 resolveCity 测试:', {
        '上海虹桥': STATION_GEO.resolveCity('上海虹桥'),
        '云梦东': STATION_GEO.resolveCity('云梦东'),
        '汉口': STATION_GEO.resolveCity('汉口'),
        '长安西': STATION_GEO.resolveCity('长安西'),
        '深圳宝安': STATION_GEO.resolveCity('深圳宝安'),
        '乌鲁木齐': STATION_GEO.resolveCity('乌鲁木齐'),
        '武汉': STATION_GEO.resolveCity('武汉'),
    });

    const totalKm = transport.reduce((s,t) => s + (+t.distance_km || 0), 0);
    const years = [...new Set(tickets.map(t => t.travel_date?.slice(0,4)).filter(Boolean))].sort();

    view.innerHTML = `
    <div class="mb-5 flex items-center justify-between">
        <div>
            <h1 class="text-2xl font-bold text-gray-800">🗺️ 我的足迹</h1>
            <p class="text-gray-400 text-sm mt-1">${allCities.size} 个城市 · ${allProvinces.size} 个省份 · 总里程 ${formatKm(totalKm)} km</p>
        </div>
        <div class="flex gap-2 text-sm">
            <button id="fpPlaneBtn" class="fp-filter px-3 py-1.5 rounded-full border border-teal-200 text-teal-700 bg-teal-50 font-medium" data-type="plane">✈️ 飞机</button>
            <button id="fpTrainBtn" class="fp-filter px-3 py-1.5 rounded-full border border-blue-200 text-blue-700 bg-blue-50 font-medium" data-type="train">🚄 火车</button>
            <button id="fpCarBtn" class="fp-filter px-3 py-1.5 rounded-full border border-amber-200 text-amber-700 bg-amber-50 font-medium" data-type="car">🚗 汽车</button>
        </div>
    </div>

    <!-- 地图主区（全宽） -->
    <div class="bg-white rounded-2xl border border-gray-100 p-4 mb-4">
        <div id="footprintMap" style="width:100%;height:680px;"></div>
    </div>

    <!-- 统计面板（三栏横排） -->
    <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
        <!-- 省份统计 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="text-xs text-gray-400 font-semibold mb-3">🗺️ 已点亮省份 (${allProvinces.size}/34)</div>
            <div class="flex flex-wrap gap-1.5">
                ${[...allProvinces].sort().map(p => `<span class="text-[11px] px-2 py-0.5 bg-emerald-50 text-emerald-700 rounded border border-emerald-200">${p}</span>`).join('')}
            </div>
        </div>
        <!-- 热门城市 TOP -->
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="text-xs text-gray-400 font-semibold mb-3">🏙️ 热门到访 TOP10</div>
            ${renderTopCities(tickets)}
        </div>
        <!-- 年份范围 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="text-xs text-gray-400 font-semibold mb-3">⏱️ 行程跨度</div>
            <div class="text-sm font-semibold text-gray-800">${years.length ? years[0]+' — '+years[years.length-1] : '—'}</div>
            <div class="text-xs text-gray-400 mt-1">共 ${years.length} 个年份 · ${transport.length} 段交通 · ${allCities.size} 个城市</div>
        </div>
    </div>
    `;

    // 初始化 ECharts 地图
    if (!window.echarts) {
        view.innerHTML += '<div class="text-center py-20 text-gray-400">地图库加载中，请稍候刷新...</div>';
        return;
    }

    // 先异步加载中国 GeoJSON 并注册（必须在 init 之前）
    try {
        const geoJson = await fetch('https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json').then(r => r.json());
        echarts.registerMap('china', geoJson);
    } catch(err) {
        view.innerHTML += '<div class="text-center py-20 text-gray-400">地图数据加载失败，请检查网络连接</div>';
        return;
    }

    const chartDom = $('#footprintMap');
    __footprintChart = echarts.init(chartDom);

    function buildOption() {
        const filtered = filterTickets(transport, __filterState);

        // 收集弧线轨迹
        const linesData = [];
        const fromToPairs = new Set(); // 去重
        filtered.forEach(t => {
            const from = STATION_GEO.resolve(t.from_name);
            const to = STATION_GEO.resolve(t.to_name);
            if (!from || !to) return;
            const pairKey = `${t.from_name}→${t.to_name}`;
            if (fromToPairs.has(pairKey)) return;
            fromToPairs.add(pairKey);
            const lineColor = t.type === 'PLANE' ? '#0d9488' : t.type === 'TRAIN' ? '#1d4ed8' : '#f59e0b';
            const pathData = buildCurvePath(from[0], from[1], to[0], to[1]);
            linesData.push({
                coords: [[from[0], from[1]], [to[0], to[1]]],
                lineStyle: { color: lineColor, opacity: 0.45 },
                type: t.type,
                pathData: pathData,
                pairKey
            });
        });

        // 收集城市点
        const cityMap = new Map(); // city -> { name, value:[lng,lat], count }
        filtered.forEach(t => {
            ['from_name','to_name'].forEach(k => {
                const name = t[k];
                const city = STATION_GEO.resolveCity(name);
                const coords = STATION_GEO.resolve(name);
                if (!city || !coords) return;
                if (!cityMap.has(city)) cityMap.set(city, { name: city, value: coords, count: 0 });
                cityMap.get(city).count++;
            });
        });
        const scatterData = [...cityMap.values()];

        // 收集省份数据
        const provCount = new Map();
        scatterData.forEach(c => {
            const prov = cityToProvince[c.name];
            if (prov) provCount.set(prov, (provCount.get(prov) || 0) + 1);
        });
        const mapData = [...provCount.entries()].map(([p, c]) => ({
            name: provinceNameMap[p] || p,
            value: c
        }));

        return {
            backgroundColor: 'transparent',
            tooltip: {
                trigger: 'item',
                backgroundColor: 'rgba(255,255,255,0.95)',
                borderColor: '#e5e7eb',
                textStyle: { color: '#111827', fontSize: 13 },
                formatter: function(p) {
                    if (p.seriesType === 'map') return `<b>${p.name}</b><br/>到访城市：${p.value || 0} 个`;
                    if (p.seriesType === 'effectScatter') return `<b>📍 ${p.data.name}</b><br/>经过 ${p.data.count} 次`;
                    if (p.seriesType === 'lines') {
                        const t = p.data.type;
                        const label = t === 'PLANE' ? '✈️ 飞机' : t === 'TRAIN' ? '🚄 火车' : '🚗 汽车';
                        return `<b>${label}</b><br/>${p.data.pairKey}`;
                    }
                    return p.name;
                }
            },
            visualMap: {
                show: false,
                min: 0,
                max: 5,
                inRange: { color: ['#f0fdf4', '#bbf7d0', '#86efac', '#4ade80', '#22c55e'] }
            },
            geo: {
                map: 'china',
                roam: true,
                layoutCenter: ['50%', '52%'],
                layoutSize: '100%',
                zoom: 1.2,
                label: { show: false },
                itemStyle: {
                    areaColor: '#f3f4f6',
                    borderColor: '#e5e7eb',
                    borderWidth: 1
                },
                emphasis: {
                    label: { show: true, color: '#059669', fontSize: 12 },
                    itemStyle: { areaColor: '#d1fae5' }
                },
                regions: mapData.map(d => ({
                    name: d.name,
                    itemStyle: { areaColor: pickProvinceColor(d.value) }
                }))
            },
            series: [
                // 弧线轨迹
                {
                    name: '轨迹',
                    type: 'lines',
                    coordinateSystem: 'geo',
                    zlevel: 2,
                    effect: {
                        show: true,
                        period: 5,
                        trailLength: 0.12,
                        symbol: 'arrow',
                        symbolSize: 5
                    },
                    lineStyle: {
                        width: 1.2,
                        curveness: 0.25
                    },
                    data: linesData.map(d => ({ coords: d.coords, lineStyle: d.lineStyle, type: d.type, pairKey: d.pairKey }))
                },
                // 城市气泡
                {
                    name: '城市',
                    type: 'effectScatter',
                    coordinateSystem: 'geo',
                    zlevel: 1,
                    rippleEffect: { brushType: 'stroke', scale: 3 },
                    symbolSize: function(val) { return Math.max(6, Math.min(18, 6 + val[2] * 1.5)); },
                    itemStyle: { color: '#ef4444', shadowBlur: 8, shadowColor: 'rgba(239,68,68,0.4)' },
                    label: {
                        show: true,
                        position: 'right',
                        formatter: function(p) { return p.data.name; },
                        fontSize: 11,
                        color: '#374151',
                        textBorderColor: '#ffffff',
                        textBorderWidth: 2
                    },
                    data: scatterData.map(c => ({ name: c.name, value: [...c.value, c.count], count: c.count }))
                }
            ]
        };
    }

    function pickProvinceColor(count) {
        if (!count || count === 0) return '#f3f4f6';
        if (count === 1) return '#dcfce7';
        if (count === 2) return '#bbf7d0';
        if (count <= 4) return '#86efac';
        return '#22c55e';
    }

    // 简单弧线：用贝塞尔曲线控制点
    function buildCurvePath(lon1, lat1, lon2, lat2) {
        const dLon = lon2 - lon1;
        const dLat = lat2 - lat1;
        const midLon = (lon1 + lon2) / 2;
        const midLat = (lat1 + lat2) / 2;
        // 垂直方向偏移（北半球向上凸）
        const offset = Math.sqrt(dLon*dLon + dLat*dLat) * 0.22;
        const cLon = midLon - dLat * 0.05;
        const cLat = midLat + offset;
        return `M ${lon1} ${lat1} Q ${cLon} ${cLat} ${lon2} ${lat2}`;
    }

    __footprintChart.setOption(buildOption(), true);

    // 筛选按钮事件
    $('#fpPlaneBtn').addEventListener('click', () => {
        __filterState.showPlane = !__filterState.showPlane;
        $('#fpPlaneBtn').className = 'fp-filter px-3 py-1.5 rounded-full border ' + (__filterState.showPlane ? 'border-teal-200 text-teal-700 bg-teal-50 font-medium' : 'border-gray-200 text-gray-400 bg-white');
        __footprintChart.setOption(buildOption(), true);
    });
    $('#fpTrainBtn').addEventListener('click', () => {
        __filterState.showTrain = !__filterState.showTrain;
        $('#fpTrainBtn').className = 'fp-filter px-3 py-1.5 rounded-full border ' + (__filterState.showTrain ? 'border-blue-200 text-blue-700 bg-blue-50 font-medium' : 'border-gray-200 text-gray-400 bg-white');
        __footprintChart.setOption(buildOption(), true);
    });
    $('#fpCarBtn').addEventListener('click', () => {
        __filterState.showCar = !__filterState.showCar;
        $('#fpCarBtn').className = 'fp-filter px-3 py-1.5 rounded-full border ' + (__filterState.showCar ? 'border-amber-200 text-amber-700 bg-amber-50 font-medium' : 'border-gray-200 text-gray-400 bg-white');
        __footprintChart.setOption(buildOption(), true);
    });

    window.addEventListener('resize', () => __footprintChart && __footprintChart.resize());
}

function renderTopCities(tickets) {
    const cityCount = new Map();
    tickets.forEach(t => {
        ['from_name','to_name'].forEach(k => {
            const city = STATION_GEO.resolveCity(t[k]);
            if (city) cityCount.set(city, (cityCount.get(city) || 0) + 1);
        });
    });
    const top = [...cityCount.entries()].sort((a,b)=>b[1]-a[1]).slice(0, 10);
    if (!top.length) return '<div class="text-xs text-gray-400">暂无数据</div>';
    const max = top[0][1];
    return top.map(([city, cnt]) => {
        const pct = Math.round(cnt / max * 100);
        return `<div class="flex items-center gap-2 mb-1.5">
            <span class="text-xs text-gray-700 w-12 shrink-0">${city}</span>
            <div class="flex-1 h-2 bg-gray-100 rounded overflow-hidden">
                <div class="h-full bg-gradient-to-r from-emerald-400 to-teal-500 rounded" style="width:${pct}%"></div>
            </div>
            <span class="text-xs text-gray-500 w-6 text-right">${cnt}</span>
        </div>`;
    }).join('');
}

// ========== EMR 健康档案 ==========

function relIcon(rel) {
    return ({'Self':'🧑','Father':'👨','Mother':'👩','Spouse':'💑','Child':'🧒'})[rel] || '👤';
}
function relLabel(rel) {
    return ({'Self':'本人','Father':'父亲','Mother':'母亲','Spouse':'配偶','Child':'子女'})[rel] || rel;
}
function fmtMoney(v) { return v == null ? '0' : Number(v).toFixed(2); }
function fmtDateEmr(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}

// ========== EMR 图片「姓名：xxx」自动马赛克 ==========
let _emrOcrWorkerPromise = null;

function emrOcrStatus(text) {
    let el = document.getElementById('emr-ocr-toast');
    if (!text) { if (el) el.remove(); return; }
    if (!el) {
        el = document.createElement('div');
        el.id = 'emr-ocr-toast';
        el.className = 'fixed bottom-6 left-1/2 -translate-x-1/2 z-[60] bg-gray-900/85 text-white text-xs px-4 py-2 rounded-lg shadow-lg';
        document.body.appendChild(el);
    }
    el.textContent = text;
}

function emrLoadScript(src) {
    return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = resolve;
        s.onerror = () => reject(new Error('OCR 引擎下载失败，请检查网络'));
        document.head.appendChild(s);
    });
}

async function getEmrOcrWorker() {
    if (!_emrOcrWorkerPromise) {
        _emrOcrWorkerPromise = (async () => {
            if (!window.Tesseract) {
                emrOcrStatus('正在加载 OCR 引擎...');
                await emrLoadScript('/ocr/tesseract.min.js');
            }
            const worker = await Tesseract.createWorker({
                workerPath: new URL('/ocr/worker.min.js', location.origin).href,
                corePath: new URL('/ocr', location.origin).href,
                langPath: new URL('/ocr', location.origin).href,
                workerBlobURL: false,
                cacheMethod: 'none',
                logger: (m) => {
                    if (m.status === 'loading language traineddata') {
                        emrOcrStatus(`加载中文识别模型 ${Math.round((m.progress || 0) * 100)}%`);
                    } else if (m.status === 'recognizing text') {
                        emrOcrStatus(`识别文字 ${Math.round((m.progress || 0) * 100)}%`);
                    }
                },
            });
            await worker.loadLanguage('chi_sim');
            await worker.initialize('chi_sim', 1);
            await worker.setParameters({
                tessedit_pageseg_mode: '3',
                preserve_interword_spaces: '1',
            });
            return worker;
        })().catch(err => { _emrOcrWorkerPromise = null; throw err; });
    }
    return _emrOcrWorkerPromise;
}

// 健康档案图片预览 + 手动马赛克编辑器
// opts: { imageIds?: number[], onSave?: (idx, blob)=>void, recordId?: number }
//   imageIds: 已有图片的后端 id（保存时调 replace 接口）
//   onSave:    表单内新文件的回调（保存时用 blob 替换原 File）
function openEmrImageEditor(urls, startIdx = 0, opts = {}) {
    const list = Array.isArray(urls) ? urls : [urls];
    const ids = opts.imageIds || [];
    let cur = startIdx;

    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-[100] bg-black/85 flex items-center justify-center p-4';
    document.body.appendChild(overlay);

    // 画布层（用于马赛克绘制）
    let mainCanvas = null;
    let ctx = null;
    let imgEl = null;
    let drawState = { drawing: false, editMode: false, lastX: 0, lastY: 0, undoStack: [], historyLimit: 10 };
    let brushSize = 40; // 马赛克画笔直径
    let mosaicSize = 12; // 马赛克方块大小

    const close = () => {
        document.removeEventListener('keydown', onKey);
        if (mainCanvas) { mainCanvas.removeEventListener('mousedown', onDrawDown); mainCanvas.removeEventListener('mousemove', onDrawMove); mainCanvas.removeEventListener('mouseup', onDrawUp); mainCanvas.removeEventListener('mouseleave', onDrawUp); }
        overlay.remove();
    };

    const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); close(); }
        else if (e.key === 'ArrowLeft' && list.length > 1 && !drawState.editMode) { e.preventDefault(); cur = (cur-1+list.length) % list.length; render(); }
        else if (e.key === 'ArrowRight' && list.length > 1 && !drawState.editMode) { e.preventDefault(); cur = (cur+1) % list.length; render(); }
        else if ((e.key === 'z' || e.key === 'Z') && (e.ctrlKey || e.metaKey) && drawState.editMode) { e.preventDefault(); undoMosaic(); }
    };

    const saveHistory = () => {
        if (!mainCanvas) return;
        const snapshot = ctx.getImageData(0, 0, mainCanvas.width, mainCanvas.height);
        drawState.undoStack.push(snapshot);
        if (drawState.undoStack.length > drawState.historyLimit) drawState.undoStack.shift();
    };

    const undoMosaic = () => {
        if (!drawState.undoStack.length) return;
        const prev = drawState.undoStack.pop();
        ctx.putImageData(prev, 0, 0);
    };

    // 马赛克化指定圆形区域
    const applyMosaicCircle = (cx, cy) => {
        if (!mainCanvas) return;
        const r = brushSize / 2;
        // 只对圆形区域内的像素处理
        const x0 = Math.max(0, Math.floor((cx - r) / mosaicSize) * mosaicSize);
        const y0 = Math.max(0, Math.floor((cy - r) / mosaicSize) * mosaicSize);
        const x1 = Math.min(mainCanvas.width, Math.ceil((cx + r) / mosaicSize) * mosaicSize);
        const y1 = Math.min(mainCanvas.height, Math.ceil((cy + r) / mosaicSize) * mosaicSize);

        for (let bx = x0; bx < x1; bx += mosaicSize) {
            for (let by = y0; by < y1; by += mosaicSize) {
                const bcx = bx + mosaicSize / 2, bcy = by + mosaicSize / 2;
                // 跳过圆形外的方块
                if ((bcx - cx) ** 2 + (bcy - cy) ** 2 > r * r) continue;
                // 取方块中心颜色
                const data = ctx.getImageData(bx, by, mosaicSize, mosaicSize).data;
                let sr = 0, sg = 0, sb = 0, sa = 0, cnt = 0;
                for (let i = 0; i < data.length; i += 4) {
                    sr += data[i]; sg += data[i + 1]; sb += data[i + 2]; sa += data[i + 3]; cnt++;
                }
                if (!cnt) continue;
                ctx.fillStyle = `rgba(${sr / cnt | 0},${sg / cnt | 0},${sb / cnt | 0},${sa / cnt / 255})`;
                ctx.fillRect(bx, by, mosaicSize, mosaicSize);
            }
        }
    };

    const getCanvasPos = (e) => {
        const rect = mainCanvas.getBoundingClientRect();
        const scaleX = mainCanvas.width / rect.width;
        const scaleY = mainCanvas.height / rect.height;
        return { x: (e.clientX - rect.left) * scaleX, y: (e.clientY - rect.top) * scaleY };
    };

    const onDrawDown = (e) => {
        if (!drawState.editMode || e.button !== 0) return;
        e.preventDefault();
        drawState.drawing = true;
        const pos = getCanvasPos(e);
        saveHistory();
        applyMosaicCircle(pos.x, pos.y);
        drawState.lastX = pos.x; drawState.lastY = pos.y;
    };
    const onDrawMove = (e) => {
        if (!drawState.drawing) return;
        const pos = getCanvasPos(e);
        // 两点间插值，避免画笔跳跃
        const steps = Math.max(1, Math.round(Math.hypot(pos.x - drawState.lastX, pos.y - drawState.lastY) / 4));
        for (let i = 1; i <= steps; i++) {
            const t = i / steps;
            applyMosaicCircle(drawState.lastX + (pos.x - drawState.lastX) * t, drawState.lastY + (pos.y - drawState.lastY) * t);
        }
        drawState.lastX = pos.x; drawState.lastY = pos.y;
    };
    const onDrawUp = () => { drawState.drawing = false; };

    const enterEditMode = () => {
        drawState.editMode = true;
        drawState.undoStack = [];
        // 把当前 canvas 状态作为第一个历史（这样撤销第一次能回到原始状态）
        saveHistory();
        // 重建 canvas 事件
        mainCanvas.style.cursor = 'crosshair';
        updateToolbar();
    };

    const exitEditMode = () => {
        if (drawState.undoStack.length > 0) {
            if (!confirm('退出编辑模式？未保存的马赛克将丢失。')) return;
        }
        drawState.editMode = false;
        drawState.undoStack = [];
        // 重新加载原图
        loadImageToCanvas(list[cur]);
        updateToolbar();
    };

    const loadImageToCanvas = async (src) => {
        const img = await emrLoadImage(src);
        mainCanvas.width = img.naturalWidth;
        mainCanvas.height = img.naturalHeight;
        ctx.drawImage(img, 0, 0);
    };

    const saveMosaic = async () => {
        const btn = overlay.querySelector('[data-act="save"]');
        btn.disabled = true; btn.textContent = '保存中...';
        try {
            const blob = await new Promise(r => mainCanvas.toBlob(r, 'image/jpeg', 0.92));
            const imageId = ids[cur];
            if (imageId) {
                // 已有图片 → POST replace（直接用 fetch，因为需要 FormData）
                const fd = new FormData();
                fd.append('file', blob, 'masked.jpg');
                const res = await fetch(`/api/emr/images/${imageId}/replace`, { method: 'POST', body: fd });
                if (!res.ok) {
                    const t = await res.text();
                    throw new Error(t || ('HTTP ' + res.status));
                }
                alert('✅ 马赛克已保存！刷新页面查看效果');
            } else if (opts.onSave) {
                // 表单新文件 → 回调替换
                opts.onSave(cur, blob);
                alert('✅ 马赛克已应用到当前图片');
            } else {
                alert('没有可保存的目标');
            }
            drawState.editMode = false;
            drawState.undoStack = [];
            updateToolbar();
        } catch (err) {
            alert('保存失败：' + (err.message || err));
        } finally {
            btn.disabled = false; btn.textContent = '💾 保存';
        }
    };

    const updateToolbar = () => {
        const bar = overlay.querySelector('[data-toolbar]');
        if (!bar) return;
        if (drawState.editMode) {
            bar.innerHTML = `
                <div class="flex items-center gap-3 text-white">
                    <label class="flex items-center gap-1.5 text-xs">
                        🖌️ 画笔 <input type="range" min="20" max="100" value="${brushSize}" data-range="brush" class="w-24">
                    </label>
                    <label class="flex items-center gap-1.5 text-xs">
                        📐 块大小 <input type="range" min="4" max="30" value="${mosaicSize}" data-range="mosaic" class="w-20">
                    </label>
                    <button data-act="undo" class="px-3 py-1.5 bg-white/20 hover:bg-white/30 rounded-lg text-sm">↩️ 撤销 (Ctrl+Z)</button>
                    <button data-act="exit-edit" class="px-3 py-1.5 bg-white/20 hover:bg-white/30 rounded-lg text-sm">✕ 放弃</button>
                    <button data-act="save" class="px-3 py-1.5 bg-green-600 hover:bg-green-500 rounded-lg text-sm font-semibold">💾 保存</button>
                </div>`;
            bar.querySelectorAll('input[type=range]').forEach(r => r.oninput = (e) => {
                if (e.target.dataset.range === 'brush') brushSize = +e.target.value;
                else if (e.target.dataset.range === 'mosaic') mosaicSize = +e.target.value;
            });
            bar.querySelector('[data-act="undo"]').onclick = undoMosaic;
            bar.querySelector('[data-act="exit-edit"]').onclick = exitEditMode;
            bar.querySelector('[data-act="save"]').onclick = saveMosaic;
        } else {
            bar.innerHTML = `
                <div class="flex items-center gap-3 text-white">
                    <span class="text-xs text-white/60">💡 点击 ✏️ 对图片敏感区域手动打码</span>
                    <button data-act="enter-edit" class="px-3 py-1.5 bg-amber-500 hover:bg-amber-400 rounded-lg text-sm font-semibold">✏️ 手动打码</button>
                </div>`;
            bar.querySelector('[data-act="enter-edit"]').onclick = enterEditMode;
        }
    };

    const render = async () => {
        overlay.innerHTML = '';
        drawState.editMode = false;
        drawState.undoStack = [];
        drawState.drawing = false;

        const wrap = document.createElement('div');
        wrap.className = 'relative w-full h-full flex items-center justify-center';
        wrap.innerHTML = `
            <button data-act="close" class="absolute top-4 right-5 text-white text-3xl leading-none z-10">✕</button>
            ${list.length > 1 ? `
            <button data-act="prev" class="absolute left-4 top-1/2 -translate-y-1/2 px-4 py-2 bg-white/90 rounded-lg z-10">◀</button>
            <button data-act="next" class="absolute right-4 top-1/2 -translate-y-1/2 px-4 py-2 bg-white/90 rounded-lg z-10">▶</button>
            <span class="absolute top-5 left-1/2 -translate-x-1/2 text-white/80 text-sm bg-black/40 px-3 py-1 rounded z-10">${cur+1} / ${list.length}</span>` : ''}
            <div data-toolbar class="absolute bottom-5 left-1/2 -translate-x-1/2 z-10"></div>
            <div id="canvasWrap" class="relative max-w-full max-h-full flex items-center justify-center"></div>`;
        overlay.appendChild(wrap);

        wrap.onclick = (e) => {
            const act = e.target.dataset && e.target.dataset.act;
            if (act === 'close') { close(); return; }
            if (act === 'prev') { cur = (cur-1+list.length) % list.length; render(); }
            if (act === 'next') { cur = (cur+1) % list.length; render(); }
        };

        updateToolbar();

        // 加载图片到 canvas
        const cw = wrap.querySelector('#canvasWrap');
        mainCanvas = document.createElement('canvas');
        mainCanvas.style.cssText = 'max-width:100%; max-height:calc(100vh - 160px); object-contain; border-radius:8px;';
        cw.appendChild(mainCanvas);
        ctx = mainCanvas.getContext('2d');
        mainCanvas.addEventListener('mousedown', onDrawDown);
        mainCanvas.addEventListener('mousemove', onDrawMove);
        mainCanvas.addEventListener('mouseup', onDrawUp);
        mainCanvas.addEventListener('mouseleave', onDrawUp);

        try { await loadImageToCanvas(list[cur]); }
        catch (err) { cw.innerHTML = `<div class="text-red-400">图片加载失败: ${err.message}</div>`; }
    };

    document.addEventListener('keydown', onKey);
    render();
}

function emrLoadImage(src) {
    return new Promise((resolve, reject) => {
        const isBlob = typeof Blob !== 'undefined' && src instanceof Blob;
        const url = isBlob ? URL.createObjectURL(src) : src;
        const img = new Image();
        img.onload = () => { if (isBlob) URL.revokeObjectURL(url); resolve(img); };
        img.onerror = () => { if (isBlob) URL.revokeObjectURL(url); reject(new Error('图片加载失败')); };
        img.src = url;
    });
}

function emrMimeForName(name, fallbackType) {
    const n = String(name || '').toLowerCase();
    if (n.endsWith('.png')) return 'image/png';
    if (n.endsWith('.jpg') || n.endsWith('.jpeg')) return 'image/jpeg';
    if (n.endsWith('.webp')) return 'image/webp';
    if (fallbackType && fallbackType.startsWith('image/')) return fallbackType;
    return 'image/png';
}

// 按字符区间估算 bbox（中文近似等宽；词边界按比例切分）
function emrPickBbox(line, start, end) {
    let pos = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    (line.words || []).forEach(w => {
        const wt = (w.text || '').replace(/\s/g, '');
        if (!wt) return;
        const ws = pos, we = pos + wt.length;
        pos = we;
        if (we <= start || ws >= end) return;
        const bw = w.bbox.x1 - w.bbox.x0;
        const localStart = Math.max(start, ws) - ws;
        const localEnd = Math.min(end, we) - ws;
        x0 = Math.min(x0, w.bbox.x0 + bw * localStart / wt.length);
        y0 = Math.min(y0, w.bbox.y0);
        x1 = Math.max(x1, w.bbox.x0 + bw * localEnd / wt.length);
        y1 = Math.max(y1, w.bbox.y1);
    });
    return x0 === Infinity ? null : { x0, y0, x1, y1 };
}

// 找出图片中「姓名」「身份证号/证件号」等敏感信息区域（坐标已换算回原图像素）
async function emrDetectSensitiveBoxes(source, { names = [] } = {}) {
    const img = await emrLoadImage(source);
    // 档案中的真实姓名：OCR 把「姓名」标签识别错时仍能兜底定位
    const knownNames = (names || []).map(n => String(n || '').replace(/\s/g, '')).filter(n => n.length >= 2);
    // 小字照片适当放大，提高姓名和证件号的识别率
    const scale = Math.min(3, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
    const sw = Math.max(1, Math.round(img.naturalWidth * scale));
    const sh = Math.max(1, Math.round(img.naturalHeight * scale));
    const worker = await getEmrOcrWorker();

    // 未找到敏感信息时尝试其他方向，兼容手机横拍、侧拍的照片
    for (const angle of [0, -1, 90, 270, 180]) {
        const headerOnly = angle === -1;
        const canvas = document.createElement('canvas');
        const quarterTurn = angle === 90 || angle === 270;
        if (headerOnly) {
            // 页眉单独放大识别，兼顾手机照片中报告单占比小、姓名行很小的情况
            canvas.width = Math.min(2000, Math.min(2400, img.naturalWidth));
            canvas.height = Math.max(1, Math.round(canvas.width * 0.4 * sh / sw));
        } else {
            canvas.width = quarterTurn ? sh : sw;
            canvas.height = quarterTurn ? sw : sh;
        }
        // 该画布像素 → 原图像素的换算系数
        const backMul = headerOnly ? img.naturalWidth / canvas.width : 1 / scale;
        const ctx = canvas.getContext('2d');
        await worker.setParameters({ tessedit_pageseg_mode: headerOnly ? '6' : '3' });
        if (angle === 90) { ctx.translate(sh, 0); ctx.rotate(Math.PI / 2); }
        else if (angle === 270) { ctx.translate(0, sw); ctx.rotate(-Math.PI / 2); }
        else if (angle === 180) { ctx.translate(sw, sh); ctx.rotate(Math.PI); }
        if (headerOnly) {
            // 先按 EXIF 方向画到中间画布，避免直接裁切手机照片时坐标错位；再放大页眉并增强对比度
            const baseW = Math.min(3200, img.naturalWidth);
            const baseH = Math.max(1, Math.round(img.naturalHeight * baseW / img.naturalWidth));
            const base = document.createElement('canvas');
            base.width = baseW;
            base.height = baseH;
            base.getContext('2d').drawImage(img, 0, 0, baseW, baseH);
            ctx.filter = 'grayscale(1) contrast(1.6)';
            ctx.drawImage(base, 0, 0, baseW, Math.round(baseH * 0.4), 0, 0, canvas.width, canvas.height);
        } else {
            ctx.drawImage(img, 0, 0, sw, sh);
        }

        emrOcrStatus('识别文字 0%');
        const { data } = await worker.recognize(canvas);
        emrOcrStatus('');

        const boxes = [];
        const pushBox = (line, start, end) => {
            if (start < 0 || end <= start) return;
            const box = emrPickBbox(line, start, end) || line.bbox;
            if (box) boxes.push(box);
        };
        // 从标签后取值；姓名最多取四个字，遇到下一个资料标签即停止
        const pushLabelValue = (line, text, index, labelLen, isName = false) => {
            let start = -1;
            for (let i = index + labelLen; i < Math.min(index + labelLen + 3, text.length); i++) {
                if (text[i] === '：' || text[i] === ':') { start = i + 1; break; }
            }
            if (start < 0) start = index + labelLen;
            let end = text.length;
            if (isName) {
                const tail = text.slice(start);
                const nextLabel = tail.search(/性别|年龄|科室|门诊号|住院号|检查号|样本类型|标本状态|床号|条码号|临床诊断|检验目的|放射学检查号码/);
                end = nextLabel >= 0 ? start + nextLabel : Math.min(text.length, start + 4);
            }
            pushBox(line, start, end);
        };

        let lines = data.lines || [];
        if (!lines.length) {
            (data.blocks || []).forEach(b => (b.paragraphs || []).forEach(p => (p.lines || []).forEach(l => lines.push(l))));
        }
        lines.forEach(line => {
            const text = (line.text || '').replace(/\s/g, '');
            if (!text) return;

            // 姓名标签常被误识别为「姑名」「妤名」等，一并兼容
            const nameRe = /(?:患者|病人)?[姓姑妤如好]名/g;
            let m;
            while ((m = nameRe.exec(text)) !== null) {
                pushLabelValue(line, text, m.index, m[0].length, true);
            }

            const idLabelRe = /(?:身份证号码|身份证号|身份证|证件号码|证件号)/g;
            while ((m = idLabelRe.exec(text)) !== null) {
                pushLabelValue(line, text, m.index, m[0].length);
            }

            // 无标签的 18 位身份证号（单独成串）
            const bareRe = /\d[\dXx]{17}/g;
            while ((m = bareRe.exec(text)) !== null) {
                const s = m.index, e = m.index + m[0].length;
                const prev = s > 0 ? text[s - 1] : '';
                const next = e < text.length ? text[e] : '';
                if (/\d/.test(prev) || /\d/.test(next)) continue;
                pushBox(line, s, e);
            }

            // 已知姓名兜底：不依赖「姓名」标签是否被识别正确
            knownNames.forEach(name => {
                let idx = text.indexOf(name);
                while (idx >= 0) {
                    pushBox(line, idx, idx + name.length);
                    idx = text.indexOf(name, idx + name.length);
                }
            });
        });
        if (!boxes.length) continue;

        // 将旋转画布中的识别坐标换算回原图坐标
        const originalBoxes = boxes.map(b => {
            let x0 = b.x0, y0 = b.y0, x1 = b.x1, y1 = b.y1;
            if (angle === 90) { x0 = b.y0; y0 = sh - b.x1; x1 = b.y1; y1 = sh - b.x0; }
            else if (angle === 270) { x0 = sw - b.y1; y0 = b.x0; x1 = sw - b.y0; y1 = b.x1; }
            else if (angle === 180) { x0 = sw - b.x1; y0 = sh - b.y1; x1 = sw - b.x0; y1 = sh - b.y0; }
            return { x0: x0 * backMul, y0: y0 * backMul, x1: x1 * backMul, y1: y1 * backMul };
        });
        return { img, boxes: originalBoxes };
    }
    return { img, boxes: [] };
}

function emrMosaic(ctx, x, y, w, h) {
    const block = Math.max(8, Math.round(h / 2));
    const sw = Math.max(1, Math.floor(w / block));
    const sh = Math.max(1, Math.floor(h / block));
    const tmp = document.createElement('canvas');
    tmp.width = sw;
    tmp.height = sh;
    tmp.getContext('2d').drawImage(ctx.canvas, x, y, w, h, 0, 0, sw, sh);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(tmp, 0, 0, sw, sh, x, y, w, h);
    ctx.restore();
}

// 返回打码后的 Blob；未检测到姓名/证件号时返回 null
async function emrMaskSensitiveInImage(source, mime, opts = {}) {
    const { img, boxes } = await emrDetectSensitiveBoxes(source, opts);
    if (!boxes.length) return null;
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    boxes.forEach(b => {
        const boxH = Math.max(1, b.y1 - b.y0);
        const padX = Math.max(6, Math.round(boxH * 0.8));
        const padY = Math.max(3, Math.round(boxH * 0.25));
        const x = Math.max(0, Math.floor(b.x0) - padX);
        const y = Math.max(0, Math.floor(b.y0) - padY);
        const w = Math.min(canvas.width - x, Math.ceil(b.x1 - b.x0) + padX * 2);
        const h = Math.min(canvas.height - y, Math.ceil(b.y1 - b.y0) + padY * 2);
        if (w > 0 && h > 0) emrMosaic(ctx, x, y, w, h);
    });
    return new Promise(resolve => canvas.toBlob(resolve, mime || 'image/png', 0.92));
}

// 健康档案照片打码：只处理健康档案模块，处理一次后写入 masked 标记
const _emrMaskAttempted = new Set();

function emrMaskableImageUrl(url) {
    const clean = String(url || '').split('?')[0].toLowerCase();
    return ['.jpg', '.jpeg', '.png', '.webp'].some(ext => clean.endsWith(ext));
}

function emrMarkImageMasked(id) {
    return api('POST', `/api/emr/images/${id}/masked`, {});
}

// 处理单张已入库照片；返回 masked / clean / unsupported / failed / skipped
async function emrMaskImageEntry(entry, opts = {}) {
    const id = Number(entry.id);
    if (Number(entry.masked) === 1) return 'skipped';
    if (_emrMaskAttempted.has(id)) return 'skipped';
    _emrMaskAttempted.add(id);
    try {
        if (emrMediaKind(entry.url) !== 'image') {
            await emrMarkImageMasked(id);
            return 'unsupported';
        }
        if (!emrMaskableImageUrl(entry.url)) {
            // 格式无法可靠识别（如 bmp/heic/gif），直接标记，避免每次重复处理
            await emrMarkImageMasked(id);
            return 'unsupported';
        }
        const cleanUrl = String(entry.url).split('?')[0];
        const ext = cleanUrl.split('.').pop().toLowerCase();
        const mime = emrMimeForName(cleanUrl);
        const blob = await emrMaskSensitiveInImage(entry.url, mime, opts);
        if (blob) {
            const fd = new FormData();
            const outExt = ext === 'jpeg' ? 'jpg' : ext;
            fd.append('file', blob, 'masked.' + (outExt === 'jpg' ? 'jpg' : outExt));
            const resp = await fetch(`/api/emr/images/${id}/replace`, { method: 'POST', body: fd });
            if (!resp.ok) throw new Error(await resp.text());
        }
        await emrMarkImageMasked(id);
        return blob ? 'masked' : 'clean';
    } catch (err) {
        // 原文件已丢失时没有可泄漏的图片，直接标记，避免每次打开页面都卡住重试
        if (err && err.message === '图片加载失败') {
            await emrMarkImageMasked(id);
            return 'missing';
        }
        _emrMaskAttempted.delete(id); // 其他失败允许刷新后重试
        throw err;
    }
}

// 批量处理照片，逐张进度回调；单张失败不影响其他照片
async function emrMaskImageEntries(entries, { onProgress, names } = {}) {
    const todo = entries.filter(x => Number(x.masked) !== 1 && !_emrMaskAttempted.has(Number(x.id)));
    let done = 0, failed = 0, changed = 0;
    for (const entry of todo) {
        onProgress?.(++done, todo.length);
        try {
            const state = await emrMaskImageEntry(entry, { names });
            if (state === 'masked') changed++;
        } catch (err) {
            failed++;
            console.warn('健康档案照片打码失败', entry.id, err);
        }
    }
    return { total: todo.length, failed, changed };
}

async function renderEmrPatients() {
    const view = $('#view');
    const [patients, stats] = await Promise.all([
        api('GET','/api/emr/patients').catch(() => []),
        api('GET','/api/emr/stats').catch(() => ({})),
    ]);

    if (!patients.length) {
        view.innerHTML = `
        <div class="mb-5">
            <h1 class="text-2xl font-bold text-gray-800">👨‍⚕️ 健康档案</h1>
            <p class="text-gray-400 text-sm mt-1">管理本人及家属的就诊记录、化验单、诊断报告</p>
        </div>
        <div class="bg-white rounded-2xl border border-gray-100 p-16 text-center">
            <div class="text-6xl mb-4">📋</div>
            <h2 class="text-lg font-semibold text-gray-700 mb-2">还没有健康档案</h2>
            <p class="text-gray-400 text-sm mb-6">在手机端健康档案模块添加患者档案和就诊记录后，网页端会自动同步显示</p>
            <a href="#/emr/stats" class="inline-block px-5 py-2.5 bg-blue-500 text-white rounded-lg hover:bg-blue-600 text-sm">先看看健康统计 →</a>
        </div>`;
        return;
    }

    view.innerHTML = `
    <div class="mb-5 flex items-start justify-between gap-4">
        <div>
            <h1 class="text-2xl font-bold text-gray-800">👨‍⚕️ 健康档案</h1>
            <p class="text-gray-400 text-sm mt-1">${stats.patients || patients.length} 位档案 · ${stats.records || 0} 条就诊记录 · 总费用 ¥${fmtMoney(stats.total_cost || 0)}</p>
        </div>
        <button id="emr-new-btn" class="px-4 py-2 bg-blue-500 text-white rounded-lg hover:bg-blue-600 text-sm font-medium shrink-0">+ 新建记录</button>
    </div>

    <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        ${patients.map(p => {
            const lastDate = p.last_date ? fmtDateEmr(p.last_date) : '—';
            return `
            <a href="#/emr/patient/${p.id}" class="bg-white rounded-2xl border border-gray-100 p-5 hover:shadow-md hover:border-blue-200 transition">
                <div class="flex items-start gap-3">
                    <div class="w-12 h-12 rounded-full bg-gradient-to-br from-rose-400 to-pink-500 flex items-center justify-center text-white text-2xl shrink-0">${relIcon(p.relationship)}</div>
                    <div class="flex-1 min-w-0">
                        <div class="flex items-center gap-2">
                            <h3 class="font-semibold text-gray-800">${p.name}</h3>
                            <span class="text-[10px] px-2 py-0.5 bg-gray-100 text-gray-500 rounded">${relLabel(p.relationship)}</span>
                            ${p.is_hidden ? '<span class="text-[10px] text-gray-400">🔒</span>' : ''}
                        </div>
                        <div class="text-xs text-gray-400 mt-1">最近就诊：${lastDate}</div>
                        <div class="flex items-center gap-3 mt-3 text-xs">
                            <span class="text-gray-600">📋 <b class="text-gray-800">${p.record_count}</b> 条记录</span>
                        </div>
                    </div>
                </div>
            </a>`;
        }).join('')}
    </div>`;

    $('#emr-new-btn').onclick = () => openEmrRecordForm();
}

async function renderEmrPatientRecords(id) {
    const view = $('#view');
    const [records, patient, generalImages, savedReports, allImages] = await Promise.all([
        api('GET',`/api/emr/records?patient_id=${id}`).catch(() => []),
        api('GET',`/api/emr/patients/${id}`).catch(() => null),
        api('GET',`/api/emr/images?patient_id=${id}`).catch(() => []),
        api('GET',`/api/emr/ai/reports?patient_id=${id}`).catch(() => []),
        api('GET',`/api/emr/images?patient_id=${id}&all=1`).catch(() => []),
    ]);

    const pname = patient?.name || '患者';
    const rel = patient ? relLabel(patient.relationship) : '';
    const totalCost = records.reduce((s,r) => s + (+r.total_cost || 0), 0);
    // 搜索/标签筛选用的标签集合（按出现顺序去重）
    const allTags = [...new Set(records.flatMap(r => String(r.tags || '').split(',').map(t => t.trim()).filter(Boolean)))];

    // 按年份分组（年份降序，年内保持原顺序）
    const byYear = {};
    records.forEach(r => {
        const y = new Date(r.date).getFullYear() || 0;
        (byYear[y] = byYear[y] || []).push(r);
    });
    const years = Object.keys(byYear).map(Number).sort((a,b) => b-a);

    view.innerHTML = `
    <div class="mb-5 flex items-start justify-between gap-4">
        <div>
            <a href="#/emr" class="text-xs text-blue-500 hover:underline">← 返回档案列表</a>
            <h1 class="text-2xl font-bold text-gray-800 mt-1">${relIcon(patient?.relationship || 'Self')} ${pname}</h1>
            <p class="text-gray-400 text-sm mt-1">${rel} · ${records.length} 条就诊记录 · 累计花费 ¥${fmtMoney(totalCost)}</p>
        </div>
        <div class="flex items-start gap-2 shrink-0">
            <button id="emr-ai-btn" class="px-4 py-2 bg-violet-600 text-white rounded-lg hover:bg-violet-700 disabled:opacity-50 disabled:cursor-not-allowed text-sm font-medium">AI 分析</button>
            <button id="emr-new-btn" class="px-4 py-2 bg-blue-500 text-white rounded-lg hover:bg-blue-600 text-sm font-medium">+ 新建记录</button>
        </div>
    </div>

    ${records.length ? `
    <div class="mb-4 flex flex-wrap items-center gap-2">
        <div class="relative flex-1 min-w-[200px]">
            <input id="emr-rec-search" type="search" placeholder="搜索标题、医院、诊断、症状、备注..." class="w-full pl-8 pr-3 py-2 text-sm bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-100 focus:border-blue-300">
            <span class="absolute left-2.5 top-2 text-gray-400 text-sm">🔍</span>
        </div>
        <select id="emr-rec-tag" class="px-3 py-2 text-sm bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-100">
            <option value="">全部标签</option>
            ${allTags.map(t => `<option value="${emrEscapeHtml(t)}">#${emrEscapeHtml(t)}</option>`).join('')}
        </select>
        <span id="emr-rec-count" class="text-xs text-gray-400">共 ${records.length} 条</span>
    </div>

    <div id="emr-ai-panel" class="mb-6 rounded-2xl border border-violet-100 bg-violet-50/50 p-4 hidden">
        <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
                <div class="text-sm font-semibold text-gray-700">选择就诊记录进行单次或多次综合分析</div>
                <div id="emr-ai-selection" class="text-xs text-gray-500 mt-1">勾选记录卡片左侧的复选框，单次最多 30 条</div>
            </div>
            <div class="flex gap-2">
                <button id="emr-ai-select-all" class="px-3 py-1.5 border border-violet-200 text-violet-700 bg-white rounded-lg hover:bg-violet-50 text-xs">全选</button>
                <button id="emr-ai-clear" class="px-3 py-1.5 border border-gray-200 text-gray-600 bg-white rounded-lg hover:bg-gray-50 text-xs">清空</button>
            </div>
        </div>
        <div id="emr-ai-result"></div>
    </div>` : ''}

    ${generalImages.length ? `
    <div class="mb-6">
        <div class="flex items-center gap-2 mb-3">
            <span class="text-lg">📁</span>
            <h2 class="text-sm font-semibold text-gray-700">家属资料档案</h2>
            <span class="text-xs text-gray-400">${generalImages.length} 张</span>
        </div>
        <div class="grid grid-cols-3 md:grid-cols-5 lg:grid-cols-6 gap-2">
            ${generalImages.map(img => `
            <img src="${img.url}" data-emr-gi="${img.url}" loading="lazy" class="aspect-square w-full object-cover rounded-lg bg-gray-100 cursor-zoom-in hover:ring-2 hover:ring-blue-400 transition" onerror="this.style.display='none'">
            `).join('')}
        </div>
    </div>` : ''}

    ${records.length ? `
    <div class="space-y-6">
        ${years.map(y => `
        <div class="emr-year-group">
            <div class="flex items-center gap-2 mb-3">
                <h2 class="text-base font-bold text-gray-700">${y} 年</h2>
                <span class="text-xs text-gray-400">${byYear[y].length} 条</span>
                <div class="flex-1 border-t border-gray-100"></div>
            </div>
            <div class="space-y-3">
                ${byYear[y].map(r => {
                    const recTags = String(r.tags || '').split(',').map(t => t.trim()).filter(Boolean);
                    const searchText = [r.title, r.hospital_name, r.department, r.diagnosis, r.symptoms, r.notes, recTags.join(' ')]
                        .filter(Boolean).join(' ').toLowerCase();
                    return `
                <div class="emr-ai-record-card bg-white rounded-xl border border-gray-100 p-4 hover:shadow hover:border-blue-200 transition flex items-start gap-3" data-search="${emrEscapeHtml(searchText)}" data-tags="${emrEscapeHtml(recTags.join(','))}">
                    <input type="checkbox" class="emr-ai-check hidden mt-1 w-4 h-4 accent-violet-600 cursor-pointer shrink-0" data-record-id="${r.id}" aria-label="选择 ${emrEscapeHtml(r.title || r.hospital_name || '就诊记录')}用于 AI 分析">
                    <a href="#/emr/detail/${r.id}" class="flex-1 min-w-0 block">
                        <div class="flex items-start justify-between gap-3">
                            <div class="flex-1 min-w-0">
                                <div class="text-sm font-semibold text-gray-800 mb-1">${r.title || r.hospital_name || '未填医院'}</div>
                                <div class="flex items-center gap-2 mb-1">
                                    <span class="text-xs text-gray-400">${fmtDateEmr(r.date)}</span>
                                    ${r.hospital_name && r.title ? `<span class="text-xs text-gray-500">${r.hospital_name}${r.department ? ' · ' + r.department : ''}</span>` : ''}
                                    ${r.department && !r.title ? `<span class="text-[10px] px-1.5 py-0.5 bg-blue-50 text-blue-600 rounded">${r.department}</span>` : ''}
                                </div>
                                ${r.diagnosis ? `<div class="text-xs text-gray-700 mt-2 truncate">诊断：${r.diagnosis}</div>` : ''}
                                ${r.symptoms ? `<div class="text-xs text-gray-400 mt-0.5 truncate">症状：${r.symptoms}</div>` : ''}
                                ${r.tags ? `<div class="flex flex-wrap gap-1 mt-2">${r.tags.split(',').filter(Boolean).map(t=>`<span class="text-[10px] px-1.5 py-0.5 ${emrTagColor(t.trim())} rounded">#${t.trim()}</span>`).join('')}</div>` : ''}
                            </div>
                            <div class="text-right shrink-0">
                                ${r.total_cost > 0 ? `
                                <div class="text-sm font-semibold text-gray-800">¥${fmtMoney(r.total_cost)}</div>
                                ${r.insurance_paid > 0 ? `<div class="text-[10px] text-gray-400">医保 ¥${fmtMoney(r.insurance_paid)} · 自付 ¥${fmtMoney(r.self_paid)}</div>` : ''}
                                ` : '<div class="text-xs text-gray-400">未记录费用</div>'}
                            </div>
                        </div>
                    </a>
                </div>`}).join('')}
            </div>
        </div>`).join('')}
    </div>
    <div id="emr-rec-empty" class="hidden bg-white rounded-2xl border border-gray-100 p-8 text-center text-gray-400 text-sm">
        没有匹配的就诊记录
    </div>` : `
    <div class="bg-white rounded-2xl border border-gray-100 p-12 text-center text-gray-400 text-sm">
        暂无就诊记录
    </div>`}

    <section class="mt-8">
        <div class="flex items-center gap-2 mb-3">
            <h2 class="text-base font-bold text-gray-700">已保存 AI 分析</h2>
            <span class="text-xs text-gray-400">仅主动保存的结果会保留</span>
        </div>
        <div id="emr-ai-reports-list" class="space-y-3">${emrSavedReportsHtml(savedReports)}</div>
    </section>`;

    $('#emr-new-btn').onclick = () => openEmrRecordForm(patient?.id);
    const aiBtn = $('#emr-ai-btn');
    let aiMasking = false;
    let refreshAI = () => {};
    if (!records.length) {
        aiBtn.disabled = true;
    } else {
        const selected = new Set();
        let aiRunning = false;
        let aiSelectMode = false;
        const updateSelection = () => {
            aiBtn.disabled = aiRunning || aiMasking || (aiSelectMode && selected.size === 0);
            aiBtn.textContent = aiRunning ? '正在分析...' : (aiMasking ? '正在打码照片...' : (selected.size ? `AI 分析（${selected.size} 条）` : 'AI 分析'));
            $('#emr-ai-selection').textContent = selected.size
                ? `已选择 ${selected.size} 条；可继续勾选其他年份的记录进行综合对比`
                : '勾选记录卡片左侧的复选框，单次最多 30 条';
        };
        refreshAI = updateSelection;
        $$('.emr-ai-check').forEach(cb => {
            cb.onchange = () => {
                const recordId = Number(cb.dataset.recordId);
                if (cb.checked && selected.size >= 30) {
                    cb.checked = false;
                    alert('单次最多分析 30 条就诊记录');
                    return;
                }
                if (cb.checked) selected.add(recordId); else selected.delete(recordId);
                cb.closest('.emr-ai-record-card').classList.toggle('border-violet-300', cb.checked);
                cb.closest('.emr-ai-record-card').classList.toggle('bg-violet-50/30', cb.checked);
                updateSelection();
            };
        });
        $('#emr-ai-select-all').onclick = () => {
            selected.clear();
            // 只全选当前搜索结果中可见的记录
            const visibleCbs = $$('.emr-ai-check').filter(cb => cb.closest('.emr-ai-record-card').style.display !== 'none');
            visibleCbs.forEach((cb, idx) => {
                cb.checked = idx < 30;
                if (cb.checked) selected.add(Number(cb.dataset.recordId));
                cb.closest('.emr-ai-record-card').classList.toggle('border-violet-300', cb.checked);
                cb.closest('.emr-ai-record-card').classList.toggle('bg-violet-50/30', cb.checked);
            });
            if (visibleCbs.length > 30) alert('单次最多分析 30 条，已选择当前筛选结果的前 30 条');
            updateSelection();
        };
        $('#emr-ai-clear').onclick = () => {
            selected.clear();
            $$('.emr-ai-check').forEach(cb => {
                cb.checked = false;
                cb.closest('.emr-ai-record-card').classList.remove('border-violet-300', 'bg-violet-50/30');
            });
            updateSelection();
        };
        aiBtn.onclick = async () => {
            if (aiRunning || aiMasking) return;
            if (!aiSelectMode) {
                aiSelectMode = true;
                $('#emr-ai-panel').classList.remove('hidden');
                $$('.emr-ai-check').forEach(cb => cb.classList.remove('hidden'));
                updateSelection();
                return;
            }
            if (!selected.size) return;
            const ids = [...selected];
            const picked = records.filter(r => selected.has(Number(r.id)));
            const title = ids.length === 1
                ? `${picked[0]?.title || fmtDateEmr(picked[0]?.date)} · AI 分析`
                : `AI 综合分析（${ids.length} 条就诊记录）`;
            aiRunning = true;
            updateSelection();
            await runEmrAIAnalysis({
                patientId: Number(id), recordIds: ids, title,
                button: aiBtn, resultBox: $('#emr-ai-result'),
                onSaved: report => {
                    const list = $('#emr-ai-reports-list');
                    list.querySelector('[data-emr-ai-reports-empty]')?.remove();
                    list.insertAdjacentHTML('afterbegin', emrSavedReportHtml(report));
                },
                onFinally: () => { aiRunning = false; updateSelection(); },
            });
        };
        updateSelection();
    }

    // 就诊记录搜索 + 标签筛选
    const recSearch = $('#emr-rec-search');
    const recTag = $('#emr-rec-tag');
    if (recSearch && recTag) {
        const applyRecFilter = () => {
            const q = recSearch.value.trim().toLowerCase();
            const tag = recTag.value;
            let visible = 0;
            $$('.emr-ai-record-card').forEach(card => {
                const matchQ = !q || (card.dataset.search || '').includes(q);
                const matchTag = !tag || (card.dataset.tags || '').split(',').includes(tag);
                const show = matchQ && matchTag;
                card.style.display = show ? '' : 'none';
                if (show) visible++;
            });
            $$('.emr-year-group').forEach(g => {
                const any = [...g.querySelectorAll('.emr-ai-record-card')].some(c => c.style.display !== 'none');
                g.style.display = any ? '' : 'none';
            });
            $('#emr-rec-empty')?.classList.toggle('hidden', visible > 0);
            const count = $('#emr-rec-count');
            if (count) count.textContent = visible === records.length ? `共 ${records.length} 条` : `匹配 ${visible} / ${records.length} 条`;
        };
        recSearch.oninput = applyRecFilter;
        recTag.onchange = applyRecFilter;
    }

    $('#emr-ai-reports-list').onclick = async e => {
        const btn = e.target.closest('[data-emr-report-delete]');
        if (!btn) return;
        if (!confirm('确定删除这份已保存的 AI 分析？就诊记录和病历附件不会受影响。')) return;
        btn.disabled = true;
        try {
            await api('DELETE', `/api/emr/ai/reports/${btn.dataset.emrReportDelete}`);
            btn.closest('details')?.remove();
            const list = $('#emr-ai-reports-list');
            if (!list.querySelector('details')) list.innerHTML = emrSavedReportsHtml([]);
        } catch (err) {
            alert('删除失败：' + (err.message || err));
            btn.disabled = false;
        }
    };

    // 家属档案图灯箱（跟就诊记录详情页的 openImagePreview 复用）
    const giUrls = generalImages.map(i => i.url);
    $$('[data-emr-gi]').forEach((el, idx) => { el.onclick = () => openImagePreview(giUrls, idx); });

}

function emrEscapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

async function runEmrAIAnalysis({patientId, recordIds, title, button, resultBox, onSaved, onFinally}) {
    if (!confirm(`将把所选 ${recordIds.length} 条就诊记录的文字及最多 8 张病历图片发送至已配置的 AI 服务，资料可能包含敏感信息。\n\n确定继续分析吗？`)) {
        onFinally?.();
        return;
    }
    const oldText = button.textContent;
    button.disabled = true;
    button.textContent = '正在分析...';
    resultBox.innerHTML = `<div class="mt-4 rounded-xl border border-violet-100 bg-white p-5 text-sm text-violet-700 flex items-center gap-3">
        <span class="w-4 h-4 border-2 border-violet-200 border-t-violet-600 rounded-full animate-spin"></span>
        正在整理完整病历资料并分析，请勿重复提交...
    </div>`;
    try {
        const result = await api('POST', '/api/emr/ai/analyze', {record_ids: recordIds});
        const coverage = result.coverage || {};
        resultBox.innerHTML = `
        <div class="mt-4 rounded-xl border border-violet-200 bg-white overflow-hidden">
            <div class="px-4 py-3 bg-violet-50 flex flex-wrap items-center justify-between gap-3">
                <div>
                    <div class="text-sm font-semibold text-violet-800">AI 分析结果</div>
                    <div class="text-[11px] text-gray-500 mt-0.5">模型：${emrEscapeHtml(result.model || '未返回')}</div>
                </div>
                <button id="emr-ai-save-result" class="px-3 py-1.5 bg-violet-600 text-white rounded-lg hover:bg-violet-700 disabled:opacity-50 text-xs font-medium">保存结果</button>
            </div>
            <div class="p-4">
                <div class="emr-ai-unsaved text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2 mb-3">尚未保存，离开或刷新页面后本次结果将丢失。</div>
                <div class="text-xs text-gray-500 mb-3">实际覆盖：${Number(coverage.record_count) || recordIds.length} 条记录 · ${Number(coverage.image_count) || 0} 张图片 · ${Number(coverage.audio_video_count) || 0} 个音视频未理解 · ${(coverage.skipped || []).length} 项限制说明</div>
                <div class="whitespace-pre-wrap text-sm text-gray-700 leading-6">${emrEscapeHtml(result.content || '')}</div>
            </div>
        </div>`;
        const saveBtn = $('#emr-ai-save-result');
        saveBtn.onclick = async () => {
            if (saveBtn.disabled) return;
            saveBtn.disabled = true;
            saveBtn.textContent = '保存中...';
            try {
                const saved = await api('POST', '/api/emr/ai/reports', {
                    patient_id: result.patient_id,
                    record_ids: result.record_ids,
                    title,
                    content: result.content,
                    model: result.model,
                });
                saveBtn.textContent = '已保存';
                const notice = resultBox.querySelector('.emr-ai-unsaved');
                notice.textContent = '已保存到本患者的“已保存 AI 分析”中。';
                notice.className = 'emr-ai-unsaved text-xs text-green-700 bg-green-50 border border-green-100 rounded-lg px-3 py-2 mb-3';
                onSaved?.(saved);
            } catch (err) {
                alert('保存失败：' + (err.message || err));
                saveBtn.disabled = false;
                saveBtn.textContent = '保存结果';
            }
        };
    } catch (err) {
        resultBox.innerHTML = `<div class="mt-4 rounded-xl border border-red-100 bg-red-50 p-4">
            <div class="text-sm font-semibold text-red-700 mb-1">分析失败</div>
            <div class="text-xs text-red-600 whitespace-pre-wrap">${emrEscapeHtml(err.message || String(err))}</div>
            <div class="text-xs text-gray-500 mt-2">可检查配置或网络后，点击上方按钮手动重试。</div>
        </div>`;
    } finally {
        button.disabled = false;
        button.textContent = oldText;
        onFinally?.();
    }
}

function emrSavedReportsHtml(reports) {
    if (!reports.length) return '<div data-emr-ai-reports-empty class="bg-gray-50 border border-dashed border-gray-200 rounded-xl p-6 text-center text-xs text-gray-400">暂无已保存的 AI 分析</div>';
    return reports.map(emrSavedReportHtml).join('');
}

function emrSavedReportHtml(report) {
    const ids = Array.isArray(report.record_ids) ? report.record_ids.join(', ') : '';
    return `<details class="bg-white rounded-xl border border-gray-200 overflow-hidden" data-emr-report="${report.id}">
        <summary class="cursor-pointer px-4 py-3 hover:bg-gray-50">
            <div class="flex items-center justify-between gap-3">
                <span class="text-sm font-medium text-gray-700">${emrEscapeHtml(report.title || 'AI 分析')}</span>
                <span class="text-[11px] text-gray-400 shrink-0">${fmtTime(report.created_at)}</span>
            </div>
        </summary>
        <div class="border-t border-gray-100 p-4">
            <div class="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div class="text-[11px] text-gray-400">模型：${emrEscapeHtml(report.model || '未记录')} · 记录 ID：${emrEscapeHtml(ids)}</div>
                <button data-emr-report-delete="${report.id}" class="px-2.5 py-1 text-xs text-red-500 border border-red-100 rounded-lg hover:bg-red-50 disabled:opacity-50">删除报告</button>
            </div>
            <div class="whitespace-pre-wrap text-sm text-gray-700 leading-6">${emrEscapeHtml(report.content)}</div>
        </div>
    </details>`;
}

// 按扩展名判断 EMR 媒体类型（图片/音频/视频）
function emrMediaKind(name) {
    const ext = String(name || '').split('?')[0].split('.').pop().toLowerCase();
    if (['mp4','mov','webm','avi','mkv','m4v','3gp'].includes(ext)) return 'video';
    if (['mp3','wav','m4a','aac','ogg','flac','amr'].includes(ext)) return 'audio';
    return 'image';
}

// 标签配色：同一标签名固定一种颜色，不同标签区分开（高亮浅色底 + 深色字）
const EMR_TAG_COLORS = [
    'bg-red-100 text-red-700',
    'bg-orange-100 text-orange-700',
    'bg-amber-100 text-amber-700',
    'bg-green-100 text-green-700',
    'bg-emerald-100 text-emerald-700',
    'bg-teal-100 text-teal-700',
    'bg-cyan-100 text-cyan-700',
    'bg-blue-100 text-blue-700',
    'bg-indigo-100 text-indigo-700',
    'bg-violet-100 text-violet-700',
    'bg-purple-100 text-purple-700',
    'bg-pink-100 text-pink-700',
    'bg-rose-100 text-rose-700',
];
function emrTagColor(name) {
    let h = 0;
    const s = String(name || '');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return EMR_TAG_COLORS[h % EMR_TAG_COLORS.length];
}

// 新建/编辑就诊记录表单（字段与手机端 AddRecordScreen 保持一致）
async function openEmrRecordForm(presetPatientId, existing) {
    const [patients, tags] = await Promise.all([
        api('GET','/api/emr/patients').catch(() => []),
        api('GET','/api/emr/tags').catch(() => []),
    ]);
    if (!patients.length) {
        alert('还没有患者档案，请先在手机端添加');
        return;
    }

    const isEdit = !!existing;
    const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const selectedTags = new Set(isEdit && existing.tags ? existing.tags.split(',').map(t => t.trim()).filter(Boolean) : []);
    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
    const dateInit = isEdit ? fmtDateEmr(existing.date) : todayStr;
    const defaultPatientId = isEdit ? existing.patient_id : (presetPatientId || (patients.find(p => p.relationship === 'Self') || patients[0]).id);
    let existingImages = isEdit ? await api('GET', `/api/emr/records/${existing.id}/images`).catch(() => []) : [];

    const inputCls = 'w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-blue-400';
    const labelCls = 'block text-xs font-semibold text-gray-500 mb-1';
    const root = $('#modalRoot');
    root.innerHTML = `
    <div class="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4" id="emr-form-backdrop">
        <div class="bg-white rounded-2xl shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            <div class="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
                <h3 class="text-lg font-semibold text-gray-800">${isEdit ? '编辑就诊记录' : '新建就诊记录'}</h3>
                <button id="emr-form-close" class="text-gray-400 hover:text-gray-600 text-xl leading-none">✕</button>
            </div>
            <div class="px-6 py-4 space-y-4">
                <div>
                    <label class="${labelCls}">档案</label>
                    <select id="emr-f-patient" class="${inputCls}">
                        ${patients.map(p => `<option value="${p.id}" ${p.id === defaultPatientId ? 'selected' : ''}>${p.name}（${relLabel(p.relationship)}）</option>`).join('')}
                    </select>
                </div>

                <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div>
                        <label class="${labelCls}">就诊日期</label>
                        <input type="date" id="emr-f-date" value="${dateInit}" class="${inputCls}">
                    </div>
                    <div class="md:col-span-2">
                        <label class="${labelCls}">标题（可选）</label>
                        <input type="text" id="emr-f-title" value="${escHtml(isEdit ? existing.title : '')}" class="${inputCls}" placeholder="如：感冒发烧、年度体检">
                    </div>
                </div>

                <div>
                    <label class="${labelCls}">医院名称</label>
                    <input type="text" id="emr-f-hospital" value="${escHtml(isEdit ? existing.hospital_name : '')}" class="${inputCls}" placeholder="如：上海市第一人民医院">
                </div>

                <div>
                    <label class="${labelCls}">科室</label>
                    <input type="text" id="emr-f-dept" value="${escHtml(isEdit ? existing.department : '')}" class="${inputCls}" placeholder="如：内科、骨科">
                </div>

                <div>
                    <label class="${labelCls}">标签</label>
                    <div id="emr-f-tags" class="flex flex-wrap gap-2">
                        ${tags.length
                            ? tags.map(t => { const on = selectedTags.has(t.name); return `<button type="button" data-tag="${escHtml(t.name)}" class="emr-tag px-3 py-1 rounded-full border text-xs ${on ? 'bg-blue-500 text-white border-blue-500' : 'text-gray-600 border-gray-200 hover:border-blue-300'}">${escHtml(t.name)}</button>`; }).join('')
                            : '<span class="text-xs text-gray-400">暂无标签，可在手机端“我的 - 标签管理”中添加</span>'}
                    </div>
                </div>

                <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div>
                        <label class="${labelCls}">总费用</label>
                        <input type="number" step="0.01" min="0" id="emr-f-total" value="${isEdit && existing.total_cost ? existing.total_cost : ''}" class="${inputCls}" placeholder="0.00">
                    </div>
                    <div>
                        <label class="${labelCls}">医保支付</label>
                        <input type="number" step="0.01" min="0" id="emr-f-insurance" value="${isEdit && existing.insurance_paid ? existing.insurance_paid : ''}" class="${inputCls}" placeholder="0.00">
                    </div>
                    <div>
                        <label class="${labelCls}">自付金额</label>
                        <input type="number" step="0.01" min="0" id="emr-f-self" value="${isEdit && existing.self_paid ? existing.self_paid : ''}" class="${inputCls}" placeholder="0.00">
                    </div>
                </div>

                <div>
                    <label class="${labelCls}">诊断结果</label>
                    <textarea id="emr-f-diagnosis" rows="2" class="${inputCls}" placeholder="医生诊断结果">${escHtml(isEdit ? existing.diagnosis : '')}</textarea>
                </div>
                <div>
                    <label class="${labelCls}">症状描述</label>
                    <textarea id="emr-f-symptoms" rows="2" class="${inputCls}" placeholder="就诊时的症状">${escHtml(isEdit ? existing.symptoms : '')}</textarea>
                </div>
                <div>
                    <label class="${labelCls}">备注信息</label>
                    <textarea id="emr-f-notes" rows="2" class="${inputCls}" placeholder="其他需要记录的内容">${escHtml(isEdit ? existing.notes : '')}</textarea>
                </div>

                <div>
                    <label class="${labelCls}">照片</label>
                    <input type="file" id="emr-f-images" accept="image/*" multiple class="hidden">
                    <button type="button" id="emr-f-pick" class="px-4 py-2 border border-blue-200 text-blue-600 rounded-lg hover:bg-blue-50 text-sm">＋ 选择照片</button>
                    <span class="text-xs text-gray-400 ml-2">支持多选，保存记录后自动上传</span>
                    <div id="emr-f-images-preview" class="flex flex-wrap gap-2 mt-2"></div>
                </div>

                <div>
                    <label class="${labelCls}">音频 / 视频</label>
                    <input type="file" id="emr-f-media" accept="audio/*,video/*" multiple class="hidden">
                    <button type="button" id="emr-f-pick-media" class="px-4 py-2 border border-purple-200 text-purple-600 rounded-lg hover:bg-purple-50 text-sm">＋ 选择音频/视频</button>
                    <span class="text-xs text-gray-400 ml-2">支持多选，保存记录后自动上传</span>
                    <div id="emr-f-media-preview" class="flex flex-wrap gap-2 mt-2"></div>
                </div>
            </div>
            <div class="px-6 py-3 bg-gray-50 flex justify-end gap-2 rounded-b-2xl">
                <button id="emr-form-cancel" class="px-4 py-2 border rounded-lg text-gray-600 hover:bg-white text-sm">取消</button>
                <button id="emr-form-save" class="px-4 py-2 bg-blue-500 text-white rounded-lg hover:bg-blue-600 text-sm font-medium">保存</button>
            </div>
        </div>
    </div>`;

    const close = () => { root.innerHTML = ''; };
    $('#emr-form-close').onclick = close;
    $('#emr-form-cancel').onclick = close;
    $('#emr-form-backdrop').onclick = (e) => { if (e.target.id === 'emr-form-backdrop') close(); };

    $$('#emr-f-tags .emr-tag').forEach(btn => {
        btn.onclick = () => {
            const name = btn.dataset.tag;
            const on = !selectedTags.has(name);
            if (on) selectedTags.add(name); else selectedTags.delete(name);
            btn.classList.toggle('bg-blue-500', on);
            btn.classList.toggle('text-white', on);
            btn.classList.toggle('border-blue-500', on);
            btn.classList.toggle('text-gray-600', !on);
            btn.classList.toggle('border-gray-200', !on);
        };
    });

    // 照片选择与预览（支持对预览图自动给「姓名：xxx」打码）
    let selectedFiles = [];
    const renderImagePreviews = () => {
        const box = $('#emr-f-images-preview');
        box.innerHTML = '';
        const photoImgs = existingImages.filter(x => emrMediaKind(x.url) === 'image');
        photoImgs.forEach((img, imgIdx) => {
            const wrap = document.createElement('div');
            wrap.className = 'relative w-20 h-20';
            wrap.innerHTML = `
                <img src="${img.url}" class="cursor-zoom-in w-20 h-20 object-cover rounded-lg border border-gray-100">
                <button type="button" class="absolute -top-1.5 -right-1.5 w-5 h-5 bg-red-500 text-white rounded-full text-xs leading-none" title="删除照片">✕</button>`;
            wrap.querySelector('img').onclick = () => openEmrImageEditor(photoImgs.map(x => x.url), imgIdx, { imageIds: photoImgs.map(x => x.id) });
            wrap.querySelector('button').onclick = async () => {
                if (!confirm('删除这张照片？')) return;
                try {
                    await api('DELETE', `/api/emr/images/${img.id}`);
                    existingImages = existingImages.filter(x => x.id !== img.id);
                    renderImagePreviews();
                } catch (err) {
                    alert('删除失败：' + (err.message || err));
                }
            };
            box.appendChild(wrap);
        });
        const fileUrls = selectedFiles.map(f => URL.createObjectURL(f));
        selectedFiles.forEach((file, idx) => {
            const wrap = document.createElement('div');
            wrap.className = 'relative w-20 h-20';
            const localUrl = fileUrls[idx];
            wrap.innerHTML = `
                <img src="${localUrl}" class="cursor-zoom-in w-20 h-20 object-cover rounded-lg border border-gray-100">
                <button type="button" data-act="del" class="absolute -top-1.5 -right-1.5 w-5 h-5 bg-red-500 text-white rounded-full text-xs leading-none" title="移除">✕</button>
                <button type="button" data-act="blur" class="absolute inset-x-0 bottom-0 bg-black/60 text-white text-[10px] py-0.5 rounded-b-lg">🔒 敏感打码</button>`;
            wrap.querySelector('img').onclick = () => openEmrImageEditor(fileUrls, idx, { onSave: (i, blob) => {
                selectedFiles[i] = new File([blob], selectedFiles[i].name.replace(/\.[^.]+$/, '.jpg'), { type: 'image/jpeg' });
                renderImagePreviews();
            }});
            wrap.querySelector('[data-act="del"]').onclick = () => { selectedFiles.splice(idx, 1); renderImagePreviews(); };
            wrap.querySelector('[data-act="blur"]').onclick = async (e) => {
                const btn = e.currentTarget;
                btn.disabled = true;
                btn.textContent = '识别中...';
                try {
                    const curPatient = patients.find(p => p.id === Number($('#emr-f-patient').value));
                    const blob = await emrMaskSensitiveInImage(file, emrMimeForName(file.name, file.type), { names: [curPatient?.name] });
                    if (!blob) { alert('未检测到姓名或证件号'); return; }
                    selectedFiles[idx] = new File([blob], file.name, { type: blob.type });
                    renderImagePreviews();
                } catch (err) {
                    alert('打码失败：' + ((err && (err.message || String(err))) || '未知错误'));
                    btn.disabled = false;
                    btn.textContent = '敏感信息打码';
                }
            };
            box.appendChild(wrap);
        });
    };
    $('#emr-f-pick').onclick = () => $('#emr-f-images').click();
    $('#emr-f-images').onchange = (e) => {
        selectedFiles = selectedFiles.concat([...e.target.files]);
        e.target.value = '';
        renderImagePreviews();
    };
    renderImagePreviews();

    // 音频/视频选择与预览
    let selectedMedia = [];
    const renderMediaPreviews = () => {
        const box = $('#emr-f-media-preview');
        box.innerHTML = '';
        // 已存在的音视频（已保存，可删除）
        existingImages.filter(m => emrMediaKind(m.url) !== 'image').forEach(m => {
            const kind = emrMediaKind(m.url);
            const wrap = document.createElement('div');
            wrap.className = 'relative border border-gray-200 rounded-lg p-2 bg-gray-50';
            wrap.innerHTML = `
                ${kind === 'video'
                    ? `<video src="${m.url}" controls class="w-52 max-h-[104px] rounded"></video>`
                    : `<audio src="${m.url}" controls class="w-64"></audio>`}
                <button type="button" class="absolute -top-1.5 -right-1.5 w-5 h-5 bg-red-500 text-white rounded-full text-xs leading-none" title="删除">✕</button>`;
            wrap.querySelector('button').onclick = async () => {
                if (!confirm('删除这个' + (kind === 'video' ? '视频' : '音频') + '？')) return;
                try {
                    await api('DELETE', `/api/emr/images/${m.id}`);
                    existingImages = existingImages.filter(x => x.id !== m.id);
                    renderMediaPreviews();
                } catch (err) { alert('删除失败：' + (err.message || err)); }
            };
            box.appendChild(wrap);
        });
        // 新选的音视频（未保存，可移除）
        selectedMedia.forEach((file, idx) => {
            const localUrl = URL.createObjectURL(file);
            const isVideo = (file.type || '').startsWith('video') || emrMediaKind(file.name) === 'video';
            const wrap = document.createElement('div');
            wrap.className = 'relative border border-purple-200 rounded-lg p-2 bg-purple-50';
            wrap.innerHTML = `
                ${isVideo
                    ? `<video src="${localUrl}" controls class="w-52 max-h-[104px] rounded"></video>`
                    : `<audio src="${localUrl}" controls class="w-64"></audio>`}
                <button type="button" class="absolute -top-1.5 -right-1.5 w-5 h-5 bg-red-500 text-white rounded-full text-xs leading-none" title="移除">✕</button>`;
            wrap.querySelector('button').onclick = () => { selectedMedia.splice(idx, 1); renderMediaPreviews(); };
            box.appendChild(wrap);
        });
    };
    $('#emr-f-pick-media').onclick = () => $('#emr-f-media').click();
    $('#emr-f-media').onchange = (e) => {
        selectedMedia = selectedMedia.concat([...e.target.files]);
        e.target.value = '';
        renderMediaPreviews();
    };
    renderMediaPreviews();

    $('#emr-form-save').onclick = async () => {
        const dateStr = $('#emr-f-date').value;
        if (!dateStr) { alert('请选择就诊日期'); return; }
        const body = {
            patient_id: Number($('#emr-f-patient').value),
            date: new Date(dateStr + 'T00:00:00').getTime(),
            title: $('#emr-f-title').value.trim(),
            hospital_name: $('#emr-f-hospital').value.trim(),
            department: $('#emr-f-dept').value.trim(),
            total_cost: Number($('#emr-f-total').value) || 0,
            insurance_paid: Number($('#emr-f-insurance').value) || 0,
            self_paid: Number($('#emr-f-self').value) || 0,
            diagnosis: $('#emr-f-diagnosis').value.trim(),
            symptoms: $('#emr-f-symptoms').value.trim(),
            notes: $('#emr-f-notes').value.trim(),
            tags: [...selectedTags].join(','),
        };
        const saveBtn = $('#emr-form-save');
        saveBtn.disabled = true;
        saveBtn.textContent = '保存中...';
        try {
            const saved = isEdit
                ? await api('PUT', `/api/emr/records/${existing.id}`, body)
                : await api('POST','/api/emr/records', body);
            const recordId = saved.id;
            let uploadedImages = [];
            for (let i = 0; i < selectedFiles.length; i++) {
                saveBtn.textContent = `上传照片 ${i+1}/${selectedFiles.length}...`;
                const fd = new FormData();
                fd.append('file', selectedFiles[i]);
                const resp = await fetch(`/api/emr/records/${recordId}/images`, { method: 'POST', body: fd });
                if (!resp.ok) {
                    const txt = await resp.text();
                    throw new Error('照片上传失败：' + txt);
                }
                const out = await resp.json().catch(() => []);
                if (Array.isArray(out)) uploadedImages = uploadedImages.concat(out);
            }
            for (let i = 0; i < selectedMedia.length; i++) {
                saveBtn.textContent = `上传音视频 ${i+1}/${selectedMedia.length}...`;
                const fd = new FormData();
                fd.append('file', selectedMedia[i]);
                const resp = await fetch(`/api/emr/records/${recordId}/images`, { method: 'POST', body: fd });
                if (!resp.ok) {
                    const txt = await resp.text();
                    throw new Error('音视频上传失败：' + txt);
                }
            }
            close();
            if (isEdit) renderEmrRecordDetail(existing.id);
            else if (presetPatientId) renderEmrPatientRecords(presetPatientId);
            else renderEmrPatients();
        } catch (e) {
            const msg = (e instanceof TypeError || /fetch|network/i.test(e.message || ''))
                ? '无法连接服务器，请确认后端服务正在运行后重试'
                : e.message;
            alert('保存失败：' + msg);
            saveBtn.disabled = false;
            saveBtn.textContent = '保存';
        }
    };
}

async function renderEmrRecordDetail(id) {
    const view = $('#view');
    const [r, images] = await Promise.all([
        api('GET',`/api/emr/records/${id}`).catch(() => null),
        api('GET',`/api/emr/records/${id}/images`).catch(() => []),
    ]);
    if (!r) { view.innerHTML = '<div class="text-center py-20 text-gray-400">记录不存在</div>'; return; }

    const photos = images.filter(i => emrMediaKind(i.url) === 'image');
    const medias = images.filter(i => emrMediaKind(i.url) !== 'image');

    view.innerHTML = `
    <div class="mb-5 flex items-center justify-between">
        <a href="#/emr/patient/${r.patient_id}" class="text-xs text-blue-500 hover:underline">← 返回 ${r.patient_name || '患者'} 的记录</a>
        <div class="flex items-center gap-2">
            <button id="emr-detail-ai-btn" class="px-3 py-1.5 bg-violet-600 text-white rounded-lg hover:bg-violet-700 disabled:opacity-50 text-xs font-medium">AI 分析此记录</button>
            <button id="emr-edit-btn" class="px-3 py-1.5 bg-blue-500 text-white rounded-lg hover:bg-blue-600 text-xs font-medium">✏️ 编辑</button>
            <button id="emr-del-btn" class="px-3 py-1.5 bg-red-500 text-white rounded-lg hover:bg-red-600 text-xs font-medium">🗑️ 删除</button>
        </div>
    </div>

    <div id="emr-detail-ai-result" class="mb-5"></div>

    <div class="bg-white rounded-2xl border border-gray-100 overflow-hidden">
        <div class="bg-gradient-to-r from-rose-50 to-pink-50 border-b border-rose-100 p-6">
            <div class="flex items-start justify-between">
                <div>
                    <h2 class="text-xl font-bold text-gray-800">${r.title || r.hospital_name || '未填医院'}</h2>
                    <div class="flex items-center gap-2 mt-2 text-sm text-gray-600">
                        <span>${fmtDateEmr(r.date)}</span>
                        ${r.hospital_name && r.title ? `<span class="text-gray-300">·</span><span>${r.hospital_name}</span>` : ''}
                        ${r.department ? `<span class="text-gray-300">·</span><span>${r.department}</span>` : ''}
                        <span class="text-gray-300">·</span>
                        <span>${r.patient_name || '—'}</span>
                    </div>
                </div>
                ${r.total_cost > 0 ? `<div class="text-right"><div class="text-2xl font-bold text-rose-600">¥${fmtMoney(r.total_cost)}</div>
                    ${r.insurance_paid > 0 ? `<div class="text-xs text-gray-500 mt-1">医保 ¥${fmtMoney(r.insurance_paid)}  自付 ¥${fmtMoney(r.self_paid)}</div>` : ''}</div>` : ''}
            </div>
        </div>

        <div class="p-6 space-y-5">
            ${r.diagnosis ? `<div><div class="text-xs text-gray-400 font-semibold mb-2">🩺 诊断</div><div class="text-sm text-gray-700 leading-relaxed whitespace-pre-wrap">${r.diagnosis}</div></div>` : ''}
            ${r.symptoms ? `<div><div class="text-xs text-gray-400 font-semibold mb-2">😷 症状</div><div class="text-sm text-gray-700 leading-relaxed whitespace-pre-wrap">${r.symptoms}</div></div>` : ''}
            ${r.notes ? `<div><div class="text-xs text-gray-400 font-semibold mb-2">📝 备注</div><div class="text-sm text-gray-700 leading-relaxed whitespace-pre-wrap">${r.notes}</div></div>` : ''}
            ${r.tags ? `<div><div class="text-xs text-gray-400 font-semibold mb-2">🏷️ 标签</div><div class="flex flex-wrap gap-1.5">${r.tags.split(',').filter(Boolean).map(t=>`<span class="text-xs px-2 py-1 ${emrTagColor(t.trim())} rounded">#${t.trim()}</span>`).join('')}</div></div>` : ''}
            ${photos.length ? `<div><div class="text-xs text-gray-400 font-semibold mb-2">🖼️ 照片 <span class="text-white/40">（点击图片可手动打码敏感信息）</span></div><div class="flex flex-wrap gap-2">${photos.map(img => `
                <div class="relative group">
                    <img src="${img.url}" data-url="${img.url}" loading="lazy" class="emr-img-view cursor-zoom-in w-28 h-[104px] object-cover rounded-lg border border-gray-100 hover:opacity-90 transition" onerror="this.outerHTML='<div class=&quot;w-28 h-[104px] rounded-lg border border-dashed border-gray-300 bg-gray-50 text-gray-400 text-[10px] leading-5 flex items-center justify-center text-center p-2&quot;>原图片文件缺失<br>请重新上传</div>'">
                </div>`).join('')}</div></div>` : ''}
            ${medias.length ? `<div><div class="text-xs text-gray-400 font-semibold mb-2">🎬 音频 / 视频</div><div class="flex flex-wrap gap-3">${medias.map(m => emrMediaKind(m.url) === 'video'
                ? `<video src="${m.url}" controls class="w-72 max-h-48 rounded-lg border border-gray-100 bg-black"></video>`
                : `<audio src="${m.url}" controls class="w-full max-w-md"></audio>`).join('')}</div></div>` : ''}
            ${!r.diagnosis && !r.symptoms && !r.notes && !r.tags && !images.length ? '<div class="text-center text-gray-400 text-sm py-8">这条记录还没有详细内容</div>' : ''}
        </div>
    </div>`;

    $('#emr-detail-ai-btn').onclick = () => runEmrAIAnalysis({
        patientId: Number(r.patient_id),
        recordIds: [Number(r.id)],
        title: `${r.title || fmtDateEmr(r.date)} · AI 分析`,
        button: $('#emr-detail-ai-btn'),
        resultBox: $('#emr-detail-ai-result'),
    });
    $('#emr-edit-btn').onclick = () => openEmrRecordForm(null, r);
    $('#emr-del-btn').onclick = async () => {
        if (!confirm(`确定删除这条就诊记录？\n\n医院：${r.hospital_name || '未填医院'}\n日期：${fmtDateEmr(r.date)}\n\n关联照片将一并删除，且不可恢复。`)) return;
        try {
            await api('DELETE', `/api/emr/records/${r.id}`);
            location.hash = `#/emr/patient/${r.patient_id}`;
        } catch (e) {
            alert('删除失败：' + (e.message || e));
        }
    };
    $$('.emr-img-view').forEach(el => {
        const url = el.dataset.url;
        const idx = photos.findIndex(i => i.url === url);
        el.onclick = () => openEmrImageEditor(photos.map(i => i.url), idx, { imageIds: photos.map(i => i.id) });
    });



}

async function renderEmrTags() {
    const view = $('#view');
    const COLOR_PRESETS = [
        '#EF4444','#F97316','#F59E0B','#EAB308',
        '#84CC16','#22C55E','#10B981','#14B8A6',
        '#06B6D4','#0EA5E9','#3B82F6','#6366F1',
        '#8B5CF6','#A855F7','#D946EF','#EC4899',
        '#6B7280','#374151',
    ];
    let tags = await api('GET','/api/emr/tags').catch(() => []);
    // 顺便看看就诊记录里哪些标签名被引用了
    const records = await api('GET','/api/emr/records').catch(() => []);
    const tagUsage = {};
    records.forEach(r => {
        (r.tags || '').split(',').map(s => s.trim()).filter(Boolean).forEach(t => {
            tagUsage[t] = (tagUsage[t] || 0) + 1;
        });
    });

    const categoryNames = () => [...new Set(tags.map(t => (t.category || '').trim()).filter(Boolean))];
    const renderList = () => {
        if (!tags.length) {
            return `<div class="text-center py-10 text-gray-400 text-sm">
                <div class="text-5xl mb-3">🏷️</div>
                <div>还没有标签，点右上角"添加标签"开始吧</div>
            </div>`;
        }
        // 按分类分组，未分类排在最后
        const groupMap = new Map();
        tags.forEach(t => {
            const cat = (t.category || '').trim() || '未分类';
            if (!groupMap.has(cat)) groupMap.set(cat, []);
            groupMap.get(cat).push(t);
        });
        const cats = [...groupMap.keys()].sort((a, b) => (a === '未分类' ? 1 : 0) - (b === '未分类' ? 1 : 0));
        return cats.map(cat => `
        <div class="mb-6">
            <div class="flex items-center gap-2 mb-3">
                <h2 class="text-sm font-semibold text-gray-700">${emrEscapeHtml(cat)}</h2>
                <span class="text-xs text-gray-400">${groupMap.get(cat).length} 个标签</span>
                <div class="flex-1 border-t border-gray-100"></div>
            </div>
            <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                ${groupMap.get(cat).map(t => {
                    const used = tagUsage[t.name] || 0;
                    return `<div class="bg-white rounded-xl border border-gray-200 p-3 hover:shadow-md transition group" data-tag="${t.id}">
                        <div class="flex items-center gap-2">
                            <span class="w-3 h-3 rounded-full border border-white shadow shrink-0" style="background:${t.color || '#2196F3'}"></span>
                            <span class="font-medium text-gray-800 truncate flex-1" title="${emrEscapeHtml(t.name)}">${emrEscapeHtml(t.name)}</span>
                        </div>
                        <div class="flex items-center justify-between mt-2">
                            <span class="text-[11px] text-gray-400">${used ? `用于 ${used} 条记录` : '未使用'}</span>
                            <div class="opacity-0 group-hover:opacity-100 transition flex gap-1">
                                <button onclick="editTag(${t.id})" class="text-xs px-2 py-1 text-blue-600 hover:bg-blue-50 rounded">编辑</button>
                                <button onclick="deleteTag(${t.id})" class="text-xs px-2 py-1 text-red-500 hover:bg-red-50 rounded">删除</button>
                            </div>
                        </div>
                    </div>`;
                }).join('')}
            </div>
        </div>`).join('');
    };

    view.innerHTML = `
    <div class="flex items-center justify-between mb-5">
        <div>
            <h1 class="text-2xl font-bold text-gray-800">🏷️ 标签管理</h1>
            <p class="text-gray-400 text-sm mt-1">为就诊记录分类标记，与手机端数据同步</p>
        </div>
        <button onclick="showTagEditor()" class="bg-blue-500 text-white px-5 py-2 rounded-lg hover:bg-blue-600 text-sm font-medium shadow-sm">
            + 添加标签
        </button>
    </div>

    <div id="tagList">${renderList()}</div>

    <!-- 编辑器 Modal -->
    <div id="tagModal" class="hidden fixed inset-0 z-50 flex items-center justify-center modal-backdrop">
        <div class="bg-white rounded-2xl shadow-2xl w-96 max-w-[92vw]">
            <div class="px-5 py-4 border-b border-gray-100">
                <h3 id="tagModalTitle" class="font-semibold text-gray-800">添加标签</h3>
            </div>
            <div class="p-5 space-y-4">
                <div>
                    <label class="text-xs text-gray-500 mb-1 block">标签名称</label>
                    <input id="tagInputName" type="text" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-400 focus:outline-none" placeholder="如：体检 / 复诊 / 急诊">
                </div>
                <div>
                    <label class="text-xs text-gray-500 mb-1 block">所属分类</label>
                    <input id="tagInputCategory" list="tagCategoryOptions" type="text" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-400 focus:outline-none" placeholder="如：检查报告 / 慢性病；留空为未分类">
                    <datalist id="tagCategoryOptions">
                        ${categoryNames().map(c => `<option value="${emrEscapeHtml(c)}">`).join('')}
                    </datalist>
                </div>
                <div>
                    <label class="text-xs text-gray-500 mb-2 block">标签颜色</label>
                    <div class="flex flex-wrap gap-2">
                        ${COLOR_PRESETS.map((c,i) => `<button type="button" onclick="selectTagColor('${c}')" class="tag-color-swatch w-7 h-7 rounded-full border-2 border-white shadow hover:scale-110 transition" style="background:${c}"></button>`).join('')}
                    </div>
                    <div class="mt-2 flex items-center gap-2">
                        <input id="tagInputColor" type="color" value="#2196F3" class="w-10 h-8 rounded cursor-pointer border border-gray-200">
                        <span id="tagColorPreview" class="text-xs text-gray-500">#2196F3</span>
                    </div>
                </div>
            </div>
            <div class="px-5 py-4 border-t border-gray-100 flex gap-2 justify-end">
                <button onclick="closeTagEditor()" class="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg">取消</button>
                <button onclick="saveTag()" class="px-4 py-2 text-sm bg-blue-500 text-white rounded-lg hover:bg-blue-600">保存</button>
            </div>
        </div>
    </div>`;

    let editingId = null;
    let selectedColor = '#2196F3';

    window.showTagEditor = function(id) {
        editingId = id || null;
        document.getElementById('tagModalTitle').textContent = id ? '编辑标签' : '添加标签';
        const nameInput = document.getElementById('tagInputName');
        const catInput = document.getElementById('tagInputCategory');
        const colorInput = document.getElementById('tagInputColor');
        const datalist = document.getElementById('tagCategoryOptions');
        if (datalist) datalist.innerHTML = categoryNames().map(c => `<option value="${emrEscapeHtml(c)}">`).join('');
        if (id) {
            const t = tags.find(x => x.id === id);
            nameInput.value = t?.name || '';
            catInput.value = t?.category || '';
            selectedColor = t?.color || '#2196F3';
        } else {
            nameInput.value = '';
            catInput.value = '';
            selectedColor = '#2196F3';
        }
        colorInput.value = selectedColor;
        document.getElementById('tagColorPreview').textContent = selectedColor;
        document.getElementById('tagModal').classList.remove('hidden');
        setTimeout(() => nameInput.focus(), 50);
    };
    window.closeTagEditor = function() {
        document.getElementById('tagModal').classList.add('hidden');
    };
    window.selectTagColor = function(c) {
        selectedColor = c;
        document.getElementById('tagInputColor').value = c;
        document.getElementById('tagColorPreview').textContent = c;
    };
    window.saveTag = async function() {
        const name = document.getElementById('tagInputName').value.trim();
        if (!name) { alert('请输入标签名称'); return; }
        const category = document.getElementById('tagInputCategory').value.trim();
        const body = { name, color: selectedColor, category };
        try {
            if (editingId) {
                await api('PUT', `/api/emr/tags/${editingId}`, body);
            } else {
                await api('POST', '/api/emr/tags', body);
            }
            tags = await api('GET','/api/emr/tags').catch(() => []);
            document.getElementById('tagList').innerHTML = renderList();
            closeTagEditor();
        } catch(e) { alert('保存失败: ' + e.message); }
    };
    window.editTag = function(id) { showTagEditor(id); };
    window.deleteTag = async function(id) {
        const t = tags.find(x => x.id === id);
        const used = tagUsage[t.name] || 0;
        const msg = used
            ? `标签"${t.name}"在 ${used} 条就诊记录中使用中，删除后这些记录的标签字段仍会保留名字。确定删除？`
            : `确定删除标签"${t.name}"？`;
        if (!confirm(msg)) return;
        try {
            await api('DELETE', `/api/emr/tags/${id}`);
            tags = await api('GET','/api/emr/tags').catch(() => []);
            document.getElementById('tagList').innerHTML = renderList();
        } catch(e) { alert('删除失败: ' + e.message); }
    };
}

async function renderEmrStats() {
    const view = $('#view');
    const [patients, records, stats] = await Promise.all([
        api('GET','/api/emr/patients').catch(() => []),
        api('GET','/api/emr/records').catch(() => []),
        api('GET','/api/emr/stats').catch(() => ({})),
    ]);

    if (!stats.records) {
        view.innerHTML = `
        <div class="mb-5">
            <h1 class="text-2xl font-bold text-gray-800">📊 健康统计</h1>
            <p class="text-gray-400 text-sm mt-1">基于手机端 EMR 健康档案数据汇总</p>
        </div>
        <div class="bg-white rounded-2xl border border-gray-100 p-16 text-center">
            <div class="text-6xl mb-4">📊</div>
            <h2 class="text-lg font-semibold text-gray-700 mb-2">暂无健康档案数据</h2>
            <p class="text-gray-400 text-sm">先在手机端添加患者档案和就诊记录吧</p>
        </div>`;
        return;
    }

    const byHospital = {};
    records.forEach(r => { const h = r.hospital_name || '未填'; byHospital[h] = (byHospital[h] || 0) + 1; });
    const topHospitals = Object.entries(byHospital).sort((a,b)=>b[1]-a[1]).slice(0, 8);
    const maxH = topHospitals[0]?.[1] || 1;

    const byDept = {};
    records.forEach(r => { if (r.department) byDept[r.department] = (byDept[r.department] || 0) + 1; });
    const topDepts = Object.entries(byDept).sort((a,b)=>b[1]-a[1]).slice(0, 8);
    const maxD = topDepts[0]?.[1] || 1;

    const byYear = {};
    records.forEach(r => { const y = new Date(r.date).getFullYear(); byYear[y] = (byYear[y] || 0) + 1; });
    const years = Object.entries(byYear).sort((a,b)=>a[0]-b[0]);
    const maxY = Math.max(...years.map(y=>y[1]), 1);

    const byPatient = {};
    records.forEach(r => { const pname = r.patient_name || `#${r.patient_id}`; byPatient[pname] = (byPatient[pname] || 0) + 1; });

    view.innerHTML = `
    <div class="mb-5">
        <h1 class="text-2xl font-bold text-gray-800">📊 健康统计</h1>
        <p class="text-gray-400 text-sm mt-1">基于 EMR 健康档案的就诊数据汇总</p>
    </div>

    <div class="grid grid-cols-2 md:grid-cols-4 gap-4 mb-5">
        <div class="bg-rose-100 border border-rose-200 rounded-2xl p-5">
            <div class="text-xs text-rose-500 font-medium">档案人数</div>
            <div class="text-3xl font-extrabold mt-1 text-rose-700">${stats.patients}</div>
        </div>
        <div class="bg-blue-100 border border-blue-200 rounded-2xl p-5">
            <div class="text-xs text-blue-500 font-medium">就诊次数</div>
            <div class="text-3xl font-extrabold mt-1 text-blue-700">${stats.records}</div>
        </div>
        <div class="bg-emerald-100 border border-emerald-200 rounded-2xl p-5">
            <div class="text-xs text-emerald-600 font-medium">累计花费</div>
            <div class="text-3xl font-extrabold mt-1 text-emerald-700">¥${fmtMoney(stats.total_cost)}</div>
        </div>
        <div class="bg-amber-100 border border-amber-200 rounded-2xl p-5">
            <div class="text-xs text-amber-600 font-medium">涉及医院</div>
            <div class="text-3xl font-extrabold mt-1 text-amber-700">${Object.keys(byHospital).length}</div>
        </div>
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <h3 class="text-sm font-semibold text-gray-700 mb-3">🏥 热门医院 TOP</h3>
            ${topHospitals.map(([h, c]) => `
            <div class="flex items-center gap-2 mb-2">
                <div class="flex-1 text-xs text-gray-700 truncate">${h}</div>
                <div class="w-24 h-2 bg-gray-100 rounded overflow-hidden">
                    <div class="h-full bg-gradient-to-r from-rose-400 to-pink-500 rounded" style="width:${Math.round(c/maxH*100)}%"></div>
                </div>
                <div class="text-xs text-gray-500 w-6 text-right">${c}</div>
            </div>`).join('')}
        </div>

        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <h3 class="text-sm font-semibold text-gray-700 mb-3">🏥 就诊科室 TOP</h3>
            ${topDepts.length ? topDepts.map(([d, c]) => `
            <div class="flex items-center gap-2 mb-2">
                <div class="flex-1 text-xs text-gray-700 truncate">${d}</div>
                <div class="w-24 h-2 bg-gray-100 rounded overflow-hidden">
                    <div class="h-full bg-gradient-to-r from-blue-400 to-indigo-500 rounded" style="width:${Math.round(c/maxD*100)}%"></div>
                </div>
                <div class="text-xs text-gray-500 w-6 text-right">${c}</div>
            </div>`).join('') : '<div class="text-xs text-gray-400">暂无科室数据</div>'}
        </div>

        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <h3 class="text-sm font-semibold text-gray-700 mb-3">📅 年度就诊趋势</h3>
            ${years.length ? years.map(([y, c]) => `
            <div class="flex items-center gap-2 mb-2">
                <div class="w-12 text-xs text-gray-700">${y}</div>
                <div class="flex-1 h-2 bg-gray-100 rounded overflow-hidden">
                    <div class="h-full bg-gradient-to-r from-emerald-400 to-teal-500 rounded" style="width:${Math.round(c/maxY*100)}%"></div>
                </div>
                <div class="text-xs text-gray-500 w-6 text-right">${c}</div>
            </div>`).join('') : '<div class="text-xs text-gray-400">暂无数据</div>'}
        </div>

        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <h3 class="text-sm font-semibold text-gray-700 mb-3">👨‍⚕️ 各档案就诊次数</h3>
            ${Object.entries(byPatient).sort((a,b)=>b[1]-a[1]).map(([p, c]) => {
                const rec = records.find(r => r.patient_name === p);
                const pid = rec?.patient_id || '';
                return `<a href="#/emr/patient/${pid}" class="flex items-center gap-2 mb-2 hover:bg-gray-50 rounded px-1 -mx-1 py-1 transition">
                    <div class="flex-1 text-xs text-gray-700 truncate">${p}</div>
                    <div class="text-xs text-rose-600 font-semibold">${c} 次</div>
                </a>`;
            }).join('')}
        </div>
    </div>`;
}

// ========== 版本更新记录 ==========
const CHANGELOG = [
    { date: '2026-12-27', title: '📺 本地影院海报墙 + 约球自动入待办 + 工资核对表', items: [
        '📺 「阅读与影音」新增「本地影院」子模块（独立 cinema.db + 本地海报缓存 storage/cinema/art/），支持在不启动 Jellyfin 服务的情况下直接只读迁移本地 jellyfin.db 电影/剧集元数据、高分海报剧照与观看进度，卸载 Jellyfin 后重新扫描也完整保留已迁移数据',
        '🎞️ 本地影院提供精选横幅、继续观看断点续播、2:3 海报墙与多维筛选；支持 MP4 原画 Range 直连播放、MKV/AVI/RMVB/DTS 实时 FFmpeg 兼容转码（支持任意时刻拖拽）、一键调用本机播放器及「记入影音」联动',
        '✅ 网球约球计划自动同步到「待办清单」与仪表盘待办卡片：未来未取消的约球/陪练自动生成带日期与开始时间的「网球」待办，自动跟随改期/取消，结束后自动标为已完成并尊重手动删除',
        '📋 「收支统计」新增低调入口的 deayea 工资发放核对弹窗（位于月度明细「对应年月」列头及年度统计公司标签细分内），提供年×12月总览矩阵、未发清单一键复制、已发分笔明细，完整兼容隐私隐藏金额模式',
    ]},
    { date: '2026-12-26', title: '✍️ 日记编辑器升级富文本排版工具栏', items: [
        '✍️ 「我的日记」写日记/编辑页升级可视化富文本编辑器，新增撤销重做、字体大小、文字颜色、背景高亮、粗体、斜体、下划线、删除线、对齐、有序/无序列表、引用块、分割线与清除格式工具',
        '🛡️ 采用纯文本 content + 清洗后富文本 content_html 双字段存储，详情页还原富文本排版的同时，字数统计、全文检索、列表摘要、往年今日与 Markdown 导出均保持干净纯文本，并保留 Ctrl+S 保存与 Ctrl+V 粘贴上传配图',
    ]},
    { date: '2026-12-25', title: '🌐 全网调研 + 💹 投资与建议 + 🚌 公交提醒 + 🔍 全局搜索', items: [
        '🌐 概览区新增「全网调研」模块：聚合多平台热点榜单、感兴趣话题订阅与实时检索',
        '💹 新增「投资与建议」模块：支持东方财富交割单导入、持仓盈亏分析与 AI 复盘建议',
        '🚌 新增「公交实时提醒」模块与仪表盘早高峰班车倒计时卡片；日记模块新增「💡 零碎想法」闪念记录',
        '🔍 新增全站快捷搜索与仪表盘「✅ 待办清单」卡片（支持快捷录入与工位隐私模糊模式）',
    ]},
    { date: '2026-12-24', title: '📤 人生系统 v0.5.0：VPS 文件中转站', items: [
        '📤 侧边栏新增「文件中转」菜单，直接复用 sync.json 的 SSH 免密连接，在 VPS 独立使用 homeserver-transfer 目录，与日常数据同步完全隔离',
        '📂 支持拖拽文件、弹框多选与 Ctrl+V 粘贴上传，可填写可选备注并自动标记来源电脑；后端流式直传并校验字节完整性，同名自动编号防覆盖',
        '📥 内置上传队列、实时进度条与速率显示（支持中途取消），支持搜索排序、一键下载（完整支持中文文件名）、批量删除、一键清空与 VPS 剩余空间查看',
    ]},
    { date: '2026-12-23', title: '☁️ VPS 跨端同步 + 微信消息汇总 + 木木记账 + 周期简报', items: [
        '☁️ 新增「VPS 同步」模块（vpssync.exe + 网页端可视化操作）：基于 SSH 免密通道在公司与家里电脑之间增量同步，SQLite 采用 VACUUM INTO 安全快照，具备版本号防覆盖与自动备份，支持网页一键检查 / Push / 自动重启 Pull',
        '💬 概览区新增「微信消息」中心：双微信局域网只读通知汇总（独立 wechat.db），支持关键词过滤、重点提醒与侧边栏未读角标',
        '📒 「其他」分组新增「木木记账」深度分析模块：只读同步「日常生活」账本到独立 mumu.db，支持跨年对比、一二级分类下钻、标签榜、全年日历热力图、大额 Top 榜、物品日均成本与会员到期管理，并打通收支统计联动',
        '📰 「其他」分组新增「周期简报」模块（周报 / 月报存档与指标徽标），配套新增只读 MCP 服务 lifemcp 与简报保存工具 briefing-save（严格白名单隔离私密数据）',
        '🛠️ 修复网球记录字段透传与年度复盘聚合问题，优化标题展示与多项界面细节',
    ]},
    { date: '2026-12-21', title: '🎬 网球视频高光分析与智能剪辑升级', items: [
        '🎬 「专题管理 → 网球视频」升级音频与画面节奏分析，支持自动识别高光回合与一键智能剪辑导出',
        '🤖 支持调用多模态 AI 模型对网球高光回合进行动作拆解与教练点评，生成可复查的问答与分析报告',
        '🚀 start.bat 升级自动编译逻辑：检测到 Go 源码或前端更新时自动重新编译 homeserver.exe 再启动',
    ]},
    { date: '2026-12-20', title: '📚 阅读与影音 + 计划与待办 + 加密账单 + 本机模块显隐', items: [
        '📚 侧边栏新增「阅读与影音」分组（阅读 / 影音双子模块，独立 library.db），支持豆瓣 CSV/JSON 导入、RSS 同步与封面本地缓存',
        '✅ 侧边栏新增「计划与待办」分组（待办清单 / 待办日历 / 完成统计，独立 todo.db），支持 Todo 清单 .xls / CSV / JSON 导入',
        '🔐 「其他」分组新增「啊啊啊」私密加密账单模块：记录字段与图片/视频全部以 AES-256-GCM 加密落盘至 storage/aaa/，支持 Excel 导入与一键隐私脱敏',
        '🙈 新增 config.json 的 hidden_modules 本机模块显隐热更新：按电脑定制隐藏指定模块（改配置刷新网页即生效，前后端同步屏蔽）',
        '🖼️ 新增服务端通用图片缩略图缓存与饮食/网球图片旋转等体验优化',
    ]},
    { date: '2026-12-18', title: '🧩 人生系统 v0.4.0：收支统计 + 年度复盘', items: [
        '🧩 侧边栏新增「其他」分组，下设「💰 收支统计」与「✨ 年度复盘」两大网页端模块（独立 finance.db / review.db，不影响手机端同步）',
        '💰 收支统计支持月度/年度双维度与 ECharts 可视化：工资支持多笔入账、对应工资年月、发放日展示及公司标签；投资按「天天基金 / 东方财富」分列并支持负收益；贷款利息按「浦发银行 / 招商银行」支持逐笔记录余额、还本金、利息、还款日与提前还款',
        '🎾 网球陪练收入自动关联网球日志：进入页面自动同步当月最新金额（历史月份固定不变、尊重手动修改），2026年6月前统一以「-」替代 0 显示',
        '🏢 年度统计「历史累计总收入」新增「ⓘ」公司标签细分浮层（悬停/点击展示各公司起止年月、累计工资、笔数与占比，按时间倒序排列）；表格支持宽屏显示、固定首尾列、横向年份滑条与 👁️ 一键隐藏/显示金额隐私模式（自动记忆状态）',
        '📦 收支统计支持独立 JSON（合并/覆盖 + 预览）与 CSV 导入导出，方便公司与家里电脑跨端手动同步',
        '✨ 全站「年度复盘」自动聚合 8 大模块实时数据，支持随数据更新持续迭代复盘（版本差异追踪）、手写年度感悟与关键词、Markdown 导出及可选 AI 总结',
    ]},
    { date: '2026-12-16', title: '📔 新增「我的日记」与「🤝 人际关系」模块', items: [
        '📔 侧边栏新增「我的日记」一级分组，与健康饮食日志、网球日志等并列，含日记列表 / 日记日历 / 标签管理 / 日记统计',
        '✍️ 支持写日记与编辑：日期、心情、天气（一键获取当前天气）、地点、自定义标签、多图上传/粘贴/拖拽、置顶与收藏、实时字数统计与 Ctrl+S 快捷保存',
        '📅 新增日记日历视图：按月展示每日心情与记录数量，点击任意日期可查看当日日记或一键补写',
        '📊 新增日记统计与导出：累计篇数/字数/连续写作天数、ECharts 月度写作趋势与心情分布图、往年今日回忆，支持一键导出 Markdown / JSON',
        '🤝 侧边栏新增「人际关系」一级分组（独立 relations.db），含人物档案、亲密度分级、圈层分类、来往记录与关系洞察图表',
        '💾 后端独立 SQLite 库 diary.db / relations.db 与媒体存储目录，不影响手机端同步数据',
    ]},
    { date: '2026-12-13', title: '🧭 人生系统 v0.3.0', items: [
        '🧭 网页正式更名「人生系统」：浏览器标题、侧边栏、页脚同步更新',
        '🥗 健康饮食日志子菜单「记录列表」更名「饮食记录」',
        '⭐ 专题相册新增收藏：编辑弹窗内收藏/取消，首页「★ 收藏」按钮一键筛选，收藏专题名称带星标',
        '⚡ 专题缩略图改为磁盘缓存：重启服务后无需重新解码原图，大专题打开明显提速',
        'ℹ️ 图片预览信息面板新增拍摄日期 / 图片大小 / 拍摄设备（EXIF 解析并落库），小灰字展示',
        '🛠️ 修复专题条目字段补算时读事务中写库导致的 SQLITE_BUSY 锁库问题',
    ]},
    { date: '2026-12-06', title: '🔐 健康档案打码修复 + 就诊列表筛选', items: [
        '🩺 就诊记录支持音视频附件（上传、预览、删除）',
        '🔍 就诊列表新增搜索框 + 标签筛选，实时显示匹配条数，只保留有结果的年份分组',
        '🤖 AI 分析改为先点按钮再显示勾选框，勾选至少一项后再次点击才执行',
        '🖼️ 照片自动打码：按拍摄方向摆正 + 页眉放大识别 + 真实姓名兜底，修复横拍/小图漏打',
        '📁 就诊列表按年份分组；标签按名称固定配色，标签管理支持跳转过滤',
        '🏷️ 标签管理新增分类（网页端 + 手机端同步）：所有标签按分类分组展示，未设置分类的归入「未分类」',
        '🎾 约球记录增加性别图标；场地管理保留瀑布流，美食/网球照片改横向网格',
        '🧭 仪表盘增加返回按钮、周末表头高亮、最近出行同日取最晚一条、饮食用餐方式标签',
        '✈️ 旅行统计口径与手机端对齐；子页面统一「返回旅行统计」按钮',
        '🛠️ 修复场地/球友编辑后图片被清空；旧快照导入不再覆盖网页端图片关联与打码标记',
        '📁 专题管理改为源文件副本模式：添加时自动复制到专题库，历史文件已全部复制；移除条目只删副本，不影响原文件',
        '💾 工作区整体从 F 盘迁移到 E:\\myLifeWorkspace（含后端与安卓项目）',
    ]},
    { date: '2026-12-03', title: '🧬 EMR 健康档案', items: [
        '📋 新增健康档案模块 — 患者卡片、就诊记录列表、详情页、健康统计',
        '🔧 后端新增 emr.db + 4 张表（patients / medical_records / tags / medical_images）',
        '📱 Android myTrip / TennisLog HTTP 明文修复（INTERNET 权限 + usesCleartextTraffic + networkSecurityConfig）',
    ]},
    { date: '2026-12-03', title: '✈️ 旅行出行 + 仪表盘升级', items: [
        '🗺️ 新增我的足迹 — ECharts 中国地图 + 省份热力 + 城市气泡 + 类型筛选',
        '📊 旅行统计升级 — 渐变大卡 + 趋势图 + 退票改签页 + 5 类型可点击',
        '🎫 Go Scan NULL 修复 — CheckOutDate 改为 *string，恢复 84 条票根',
        '🏠 仪表盘 +✈️ 最近出行卡（飞机/火车/汽车各一条 + 时间/起终点）',
    ]},
    { date: '2026-12-03', title: '🖼️ 饮食照片墙', items: [
        '📷 后端新增 /api/diet/photos 从 image_uris 聚合',
        '🖼️ 前端按年月分组瀑布流 + 灯箱预览',
        '📱 Android DietPhotosScreen — 3 列网格 + 长按隐藏 + 大图缩放',
    ]},
    { date: '2026-12-03', title: '🎾 仪表盘修复 + UI 优化', items: [
        '🎯 约球日历缩小（aspect-square → h-9）',
        '📍 即将开始约球加时间 + 地点（courts API 映射）',
        '📱 TennisLog 照片墙修复 — content:// + 路径处理 + 加载状态',
        '📋 侧边栏去"新增记录"入口（保留列表顶部按钮）',
        '🔧 侧边栏可滚动（overflow-y-auto 修复展开过多）',
    ]},
    { date: '2026-12-02', title: '🏗️ myTrip 后端模块', items: [
        '✈️ 新建 internal/trip/trip.go + data.go',
        '📋 5 个 API：/api/trip/tickets / stats / snapshot / snapshot/latest',
        '📦 ImportSnapshotZip 解析 myTrip v3 BackupPayload',
    ]},
    { date: '2026-12-02', title: '🎨 侧边栏可折叠 + 3 大分组', items: [
        '🥗 健康饮食 / 🎾 网球 / ✈️ 旅行 三组独立折叠',
        '💾 localStorage 持久化展开/收起状态',
    ]},
    { date: '2026-12-01', title: '📅 TennisLog TennisMatchWatch + 仪表盘天气', items: [
        '🏀 新增观赛记录模块（列表/详情/AI总结）',
        '⛅ 仪表盘集成和风天气 API + 3 层缓存',
    ]},
    { date: '2026-11-30', title: '🚀 HomeServer v0.2.0 发布', items: [
        '🏠 后端 Go Fiber + SQLite（diet.db / tennis.db）',
        '🖥️ 前端 SPA（Hash 路由 + Tailwind CDN）',
        '📱 TennisLog Android 同步（ServerSync + Multipart zip 导入）',
        '📱 HealthyDietLog Android 同步',
    ]},
];

function renderChangelogPage() {
    const view = $('#view');
    view.innerHTML = `
    <div class="mb-6">
        <h1 class="text-2xl font-bold text-gray-800">📦 更新记录</h1>
        <p class="text-gray-400 text-sm mt-1">人生系统 v0.5.0 · 个人数据中心 · 持续迭代中</p>
    </div>
    <div class="space-y-5">
        ${CHANGELOG.map((v, idx) => `
        <div class="bg-white rounded-xl border border-gray-100 p-5">
            <div class="flex items-center gap-3 mb-3">
                <span class="w-2 h-2 rounded-full ${idx === 0 ? 'bg-green-500 animate-pulse' : 'bg-gray-300'}"></span>
                <span class="text-xs text-gray-400">${v.date}</span>
                ${idx === 0 ? '<span class="bg-green-100 text-green-700 text-[10px] px-2 py-0.5 rounded-full font-medium">最新</span>' : ''}
                <span class="text-base font-semibold text-gray-800 ml-auto">${v.title}</span>
            </div>
            <ul class="space-y-1.5 pl-5 border-l-2 border-gray-100">
                ${v.items.map(i => `<li class="text-sm text-gray-600 leading-relaxed">${i}</li>`).join('')}
            </ul>
        </div>`).join('')}
    </div>`;
}

// ========== 专题管理（仅网页端本地照片，不与手机端同步） ==========
let _topicEditID = null;

function escTopic(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// 视频封面：滚动到可见区域时才加载元数据，并用媒体片段定位到首帧，
// 避免一次性请求大量视频；元素需带 data-cover-video 属性。
function lazyVideoCovers(scope) {
    const els = (scope || document).querySelectorAll('video[data-cover-video]');
    if (!els.length) return;
    const loadCover = (v) => {
        if (v.getAttribute('src')) return;
        v.src = v.dataset.coverVideo + '#t=0.1';
        v.load();
    };
    if (!('IntersectionObserver' in window)) {
        els.forEach(loadCover);
        return;
    }
    const io = new IntersectionObserver((entries) => {
        entries.forEach(en => {
            if (!en.isIntersecting) return;
            io.unobserve(en.target);
            loadCover(en.target);
        });
    }, { rootMargin: '300px' });
    els.forEach(v => io.observe(v));
}

function topicEditorModal() {
    return `
    <div id="topicModal" class="hidden fixed inset-0 z-50 flex items-center justify-center modal-backdrop">
        <div class="bg-white rounded-2xl shadow-2xl w-96 max-w-[92vw]" onclick="event.stopPropagation()">
            <div class="px-5 py-4 border-b border-gray-100">
                <h3 id="topicModalTitle" class="font-semibold text-gray-800">新建专题</h3>
            </div>
            <div class="p-5 space-y-4">
                <div>
                    <label class="text-xs text-gray-500 mb-1 block">专题名称</label>
                    <input id="topicNameInput" type="text" maxlength="50" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-400 focus:outline-none" placeholder="如：家庭合照 / 装修记录">
                </div>
                <div>
                    <label class="text-xs text-gray-500 mb-1 block">描述（可选）</label>
                    <textarea id="topicDescInput" rows="2" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:ring-2 focus:ring-blue-400 focus:outline-none" placeholder="简单说明这个专题"></textarea>
                </div>
            </div>
            <div class="px-5 py-4 border-t border-gray-100 flex items-center justify-between gap-2">
                <button id="topicFav" class="px-3 py-2 text-sm rounded-lg border border-gray-200 text-gray-500 hover:bg-gray-50">☆ 收藏</button>
                <div class="flex gap-2">
                    <button id="topicCancel" class="px-4 py-2 text-sm text-gray-600 border border-gray-200 rounded-lg hover:bg-gray-50">取消</button>
                    <button id="topicSave" class="px-4 py-2 text-sm bg-blue-500 text-white rounded-lg hover:bg-blue-600">保存</button>
                </div>
            </div>
        </div>
    </div>`;
}

function showTopicEditor(id, name, desc, favorite) {
    _topicEditID = id || null;
    let fav = !!favorite;
    const m = $('#topicModal');
    if (!m) return;
    $('#topicModalTitle').textContent = id ? '编辑专题' : '新建专题';
    $('#topicNameInput').value = name || '';
    $('#topicDescInput').value = desc || '';
    const favBtn = $('#topicFav');
    const updateFavBtn = () => {
        favBtn.textContent = fav ? '★ 已收藏' : '☆ 收藏';
        favBtn.className = fav
            ? 'px-3 py-2 text-sm rounded-lg border border-amber-300 bg-amber-50 text-amber-600'
            : 'px-3 py-2 text-sm rounded-lg border border-gray-200 text-gray-500 hover:bg-gray-50';
    };
    updateFavBtn();
    favBtn.onclick = () => { fav = !fav; updateFavBtn(); };
    m.classList.remove('hidden');
    m.classList.add('flex');
    m.onclick = (e) => { if (e.target === m) { m.classList.add('hidden'); m.classList.remove('flex'); } };
    $('#topicCancel').onclick = () => { m.classList.add('hidden'); m.classList.remove('flex'); };
    $('#topicSave').onclick = async () => {
        const nm = $('#topicNameInput').value.trim();
        if (!nm) { alert('请填写专题名称'); return; }
        const body = { name: nm, description: $('#topicDescInput').value.trim(), favorite: fav };
        try {
            if (_topicEditID) await api('PUT', `/api/topics/${_topicEditID}`, body);
            else await api('POST', '/api/topics', body);
            m.classList.add('hidden');
            m.classList.remove('flex');
            route();
        } catch (err) {
            alert('保存失败：' + (err.message || err));
        }
    };
    setTimeout(() => $('#topicNameInput').focus(), 50);
}

async function renderTopics() {
    const view = $('#view');
    const topics = await api('GET', '/api/topics').catch(() => []) || [];
    const fmt = ts => ts ? new Date(ts * 1000).toLocaleDateString('zh-CN') : '';
    const mode = localStorage.getItem('topic-view-mode') || 'grid';
    const onlyFav = localStorage.getItem('topic-fav-only') === '1';
    const shown = onlyFav ? topics.filter(t => t.favorite) : topics;

    view.innerHTML = `
    <div class="flex items-start justify-between gap-4 mb-5">
        <div>
            <h1 class="text-2xl font-bold text-gray-800">📁 专题管理</h1>
            <p class="text-gray-400 text-sm mt-1">电脑端本地照片专题，仅保存在本服务器，不与手机端同步或恢复</p>
        </div>
        <div class="flex items-center gap-2 shrink-0">
            <div class="flex bg-gray-100 rounded-lg p-0.5">
                <button id="topic-view-grid" class="px-3 py-1.5 text-sm rounded-md ${mode === 'grid' ? 'bg-white shadow-sm text-blue-600' : 'text-gray-500 hover:text-gray-700'}" title="卡片模式">▦ 卡片</button>
                <button id="topic-view-list" class="px-3 py-1.5 text-sm rounded-md ${mode === 'list' ? 'bg-white shadow-sm text-blue-600' : 'text-gray-500 hover:text-gray-700'}" title="列表模式">☰ 列表</button>
            </div>
            <button id="topic-fav-filter" class="px-3 py-1.5 text-sm rounded-lg ${onlyFav ? 'bg-amber-100 text-amber-600 font-medium' : 'bg-gray-100 text-gray-500 hover:text-gray-700'}" title="${onlyFav ? '点击显示全部专题' : '只看收藏的专题'}">★ 收藏</button>
            <button id="topic-new" class="px-4 py-2 bg-blue-500 text-white rounded-lg hover:bg-blue-600 text-sm font-medium shrink-0">+ 新建专题</button>
        </div>
    </div>
    ${topics.length === 0 ? `
    <div class="bg-white rounded-2xl border border-gray-100 p-16 text-center">
        <div class="text-6xl mb-4">📁</div>
        <h2 class="text-lg font-semibold text-gray-700 mb-2">还没有专题</h2>
        <p class="text-gray-400 text-sm mb-6">新建一个专题，然后往里面添加照片</p>
        <button onclick="showTopicEditor()" class="inline-block px-5 py-2.5 bg-blue-500 text-white rounded-lg hover:bg-blue-600 text-sm">+ 新建专题</button>
    </div>` : shown.length === 0 ? `
    <div class="bg-white rounded-2xl border border-gray-100 p-16 text-center">
        <div class="text-6xl mb-4">★</div>
        <h2 class="text-lg font-semibold text-gray-700 mb-2">还没有收藏的专题</h2>
        <p class="text-gray-400 text-sm">编辑专题时点击「收藏」，即可在这里快速找到它</p>
    </div>` : mode === 'list' ? `
    <div class="bg-white rounded-xl border border-gray-100 divide-y divide-gray-100">
        ${shown.map(t => `
        <div class="group flex items-center gap-3 px-4 py-2.5 hover:bg-gray-50 cursor-pointer transition" onclick="location.hash='#/topic/detail/${t.id}'">
            <div class="w-12 h-12 rounded-lg bg-gray-100 overflow-hidden shrink-0 flex items-center justify-center relative">
                ${t.cover_url
                    ? (t.cover_kind === 'video'
                        ? `<span class="text-xl">🎬</span>`
                        : t.cover_kind === 'audio'
                        ? `<span class="text-xl">🎵</span><img src="${t.cover_url}?art=1" class="absolute inset-0 w-full h-full object-cover" loading="lazy" onerror="this.remove()">`
                        : `<img src="${t.cover_url}?thumb=1" class="w-full h-full object-cover" loading="lazy" decoding="async" onerror="this.style.display='none'">`)
                    : `<span class="text-xl text-gray-300">🖼️</span>`}
            </div>
            <div class="flex-1 min-w-0">
                <div class="flex items-center gap-2">
                    <h3 class="font-medium text-sm text-gray-800 truncate">${t.favorite ? '<span class="text-amber-400 mr-0.5">★</span>' : ''}${escTopic(t.name)}</h3>
                    <span class="text-[11px] text-gray-400 shrink-0">${t.item_count} 项</span>
                </div>
                <div class="text-[11px] text-gray-400 truncate">${t.description ? escTopic(t.description) : ''}</div>
            </div>
            <span class="text-[11px] text-gray-300 shrink-0 hidden sm:block">${fmt(t.created_at)}</span>
            <div class="flex gap-1 shrink-0 opacity-0 group-hover:opacity-100 transition">
                <button data-act="edit" data-id="${t.id}" data-name="${escTopic(t.name)}" data-desc="${escTopic(t.description || '')}" data-fav="${t.favorite ? 1 : 0}" class="text-xs px-2 py-1 text-blue-600 hover:bg-blue-50 rounded">编辑</button>
                <button data-act="del" data-id="${t.id}" data-name="${escTopic(t.name)}" class="text-xs px-2 py-1 text-red-500 hover:bg-red-50 rounded">删除</button>
            </div>
        </div>`).join('')}
    </div>` : `
    <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
        ${shown.map(t => `
        <div class="group bg-white rounded-2xl border border-gray-100 overflow-hidden hover:shadow-md transition cursor-pointer" onclick="location.hash='#/topic/detail/${t.id}'">
            <div class="aspect-[4/3] bg-gray-100 flex items-center justify-center overflow-hidden">
                ${t.cover_url
                    ? (t.cover_kind === 'video'
                        ? `<div class="relative w-full h-full bg-black">
                               <video data-cover-video="${t.cover_url}" muted playsinline preload="metadata" class="w-full h-full object-cover pointer-events-none"></video>
                               <span class="absolute inset-0 flex items-center justify-center pointer-events-none"><span class="w-11 h-11 rounded-full bg-black/45 text-white flex items-center justify-center text-base">▶</span></span>
                           </div>`
                        : t.cover_kind === 'audio'
                        ? `<div class="relative w-full h-full bg-gradient-to-br from-indigo-400 to-blue-500 flex items-center justify-center overflow-hidden">
                               <span class="text-5xl">🎵</span>
                               <img src="${t.cover_url}?art=1" class="absolute inset-0 w-full h-full object-cover" loading="lazy" onerror="this.remove()">
                               <span class="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/35 text-white text-[10px]">音频专题</span>
                           </div>`
                        : `<img src="${t.cover_url}?thumb=1" class="w-full h-full object-cover" loading="lazy" decoding="async" onerror="this.style.display='none'">`)
                    : `<span class="text-4xl text-gray-300">🖼️</span>`}
            </div>
            <div class="p-3">
                <div class="flex items-center gap-2">
                    <h3 class="font-semibold text-gray-800 truncate flex-1">${t.favorite ? '<span class="text-amber-400 mr-0.5">★</span>' : ''}${escTopic(t.name)}</h3>
                    <span class="text-[11px] text-gray-400 shrink-0">${t.item_count} 项</span>
                </div>
                <div class="text-[11px] text-gray-400 mt-1 truncate">${t.description ? escTopic(t.description) : '&nbsp;'}</div>
                <div class="flex items-center justify-between mt-2">
                    <span class="text-[11px] text-gray-300">${fmt(t.created_at)}</span>
                    <div class="flex gap-1 opacity-0 group-hover:opacity-100 transition">
                        <button data-act="edit" data-id="${t.id}" data-name="${escTopic(t.name)}" data-desc="${escTopic(t.description || '')}" data-fav="${t.favorite ? 1 : 0}" class="text-xs px-2 py-1 text-blue-600 hover:bg-blue-50 rounded">编辑</button>
                        <button data-act="del" data-id="${t.id}" data-name="${escTopic(t.name)}" class="text-xs px-2 py-1 text-red-500 hover:bg-red-50 rounded">删除</button>
                    </div>
                </div>
            </div>
        </div>`).join('')}
    </div>`}
    ${topicEditorModal()}`;

    lazyVideoCovers(view);
    $('#topic-new') && ($('#topic-new').onclick = () => showTopicEditor());
    const favFilter = $('#topic-fav-filter');
    if (favFilter) favFilter.onclick = () => { localStorage.setItem('topic-fav-only', onlyFav ? '0' : '1'); renderTopics(); };
    ['grid', 'list'].forEach(m => {
        const b = $('#topic-view-' + m);
        if (b) b.onclick = () => { localStorage.setItem('topic-view-mode', m); renderTopics(); };
    });
    $$('[data-act="edit"]').forEach(b => b.onclick = (e) => {
        e.stopPropagation();
        showTopicEditor(+b.dataset.id, b.dataset.name, b.dataset.desc, b.dataset.fav === '1');
    });
    $$('[data-act="del"]').forEach(b => b.onclick = async (e) => {
        e.stopPropagation();
        if (!confirm(`确定删除专题「${b.dataset.name}」？\n专题内所有照片将一并删除，且不可恢复。`)) return;
        try {
            await api('DELETE', `/api/topics/${b.dataset.id}`);
            renderTopics();
        } catch (err) {
            alert('删除失败：' + (err.message || err));
        }
    });
}

function topicAudioTitle(it) {
    if (it && it.title && String(it.title).trim()) return String(it.title).trim();
    const raw = String(it?.file_name || '');
    const noExt = raw.replace(/\.[^.]+$/, '');
    return noExt.replace(/_\d{13,22}$/, '').trim() || raw;
}

function topicAudioExt(it) {
    const fn = String(it?.file_name || '');
    const m = fn.match(/\.([^.]+)$/);
    return m ? m[1].toUpperCase() : 'AUDIO';
}

function fmtAudioTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '00:00';
    const s = Math.floor(sec);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function fmtAudioSampleRate(sr) {
    const n = Number(sr || 0);
    if (!n) return '';
    const khz = n / 1000;
    return (Number.isInteger(khz) ? String(khz) : khz.toFixed(1).replace(/\.0$/, '')) + 'kHz';
}

function fmtAudioSpecText(it) {
    const m = it && it.audio_meta;
    if (!m) return '';
    const parts = [];
    if (m.bit_depth > 0) parts.push(`${m.bit_depth}bit`);
    if (m.sample_rate > 0) parts.push(fmtAudioSampleRate(m.sample_rate));
    if (m.bitrate_kbps > 0) parts.push(`${m.bitrate_kbps}kbps`);
    return parts.join(' · ');
}

function audioQualityTag(it) {
    const m = it && it.audio_meta;
    const ext = topicAudioExt(it);
    if (m && m.lossless) {
        if (m.bit_depth >= 24 || m.sample_rate > 48000) {
            return { label: 'Hi-Res', cls: 'bg-amber-100 text-amber-800 border-amber-300' };
        }
        return { label: 'SQ 无损', cls: 'bg-amber-50 text-amber-700 border-amber-200' };
    }
    if (m && m.bitrate_kbps >= 300) {
        return { label: 'HQ 高品', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' };
    }
    if (ext === 'FLAC' || ext === 'WAV') {
        return { label: 'SQ 无损', cls: 'bg-amber-50 text-amber-700 border-amber-200' };
    }
    return null;
}

async function renderTopicDetail(id) {
    const view = $('#view');
    let topic, items;
    try {
        topic = await api('GET', `/api/topics/${id}`);
        items = await api('GET', `/api/topics/${id}/items`).catch(() => []) || [];
    } catch (e) {
        view.innerHTML = `<div class="text-center py-20 text-gray-400">
            <div class="text-5xl mb-3">📁</div>
            <div>专题不存在或已被删除</div>
            <a href="#/topic" class="inline-block mt-4 text-blue-500 text-sm hover:underline">← 返回专题列表</a>
        </div>`;
        return;
    }
    const imgItems = items.filter(i => i.kind === 'image' && i.exists);
    const imgUrls = imgItems.map(i => i.url);
    const videoCount = items.filter(i => i.kind === 'video').length;
    const audioItems = items.filter(i => i.kind === 'audio' && i.exists);
    const audioCount = items.filter(i => i.kind === 'audio').length;
    const isPureAudio = audioCount > 0 && imgItems.length === 0 && videoCount === 0;

    const viewPrefKey = `topic-detail-mode-${topic.id}`;
    const defaultMode = isPureAudio ? 'playlist' : 'grid';
    let detailMode = localStorage.getItem(viewPrefKey) || defaultMode;
    if (!audioCount) detailMode = 'grid';

    // 按拍摄时间（年-月）分组，未知日期单独归组
    const groups = {};
    items.forEach((it, i) => {
        let key = 'unknown';
        if (it.taken_at) {
            const d = new Date(it.taken_at * 1000);
            key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        }
        (groups[key] = groups[key] || []).push({ it, i });
    });
    const groupKeys = Object.keys(groups).sort((a, b) => {
        if (a === 'unknown') return 1;
        if (b === 'unknown') return -1;
        return b.localeCompare(a);
    });

    const tileHtml = (it, i) => {
        const displayTitle = it.kind === 'audio' ? topicAudioTitle(it) : (it.title || it.file_name);
        const specText = it.kind === 'audio' ? fmtAudioSpecText(it) : '';
        return `
        <div class="group relative bg-white rounded-xl border border-gray-100 overflow-hidden transition ${it.exists ? 'cursor-pointer hover:shadow-md' : 'opacity-60'}" data-idx="${i}" data-item-id="${it.id}">
            <div class="aspect-square bg-gray-100 flex items-center justify-center overflow-hidden">
                ${it.kind === 'image' && it.exists
                    ? `<img src="${it.url}?thumb=1" class="w-full h-full object-cover" loading="lazy">`
                    : it.kind === 'video' && it.exists
                    ? `<video data-cover-video="${it.url}" muted playsinline preload="metadata" class="w-full h-full object-cover bg-black pointer-events-none"></video>`
                    : it.kind === 'audio' && it.exists
                    ? `<div class="relative w-full h-full bg-gradient-to-br from-emerald-50 via-teal-50 to-indigo-50 pointer-events-none">
                           <div class="w-full h-full flex flex-col items-center justify-center gap-1"><span class="text-4xl">🎵</span><span class="text-[10px] font-medium text-emerald-600/80">${escTopic(topicAudioExt(it))}</span></div>
                           <img src="${it.url}?art=1" class="absolute inset-0 w-full h-full object-cover" loading="lazy" onerror="this.remove()">
                       </div>`
                    : `<div class="text-center text-gray-400"><div class="text-3xl">⚠️</div><div class="text-[11px] mt-1">文件缺失</div></div>`}
            </div>
            <div class="px-2 py-1.5 cursor-pointer" data-info="${i}" title="${escTopic(displayTitle)}${specText ? ' · ' + escTopic(specText) : ''}${it.note ? ' · ' + escTopic(it.note) : ''}">
                <div class="text-xs font-medium text-gray-700 truncate" data-item-title="${it.id}">${escTopic(displayTitle)}</div>
                ${specText ? `<div class="text-[10px] text-emerald-700/80 font-mono truncate mt-0.5">${escTopic(specText)}</div>` : ''}
                ${it.note ? `<div class="text-[11px] text-gray-400 leading-snug line-clamp-2 mt-0.5">${escTopic(it.note)}</div>` : ''}
            </div>
            <div class="absolute top-1 right-1 flex gap-1 opacity-0 group-hover:opacity-100 transition">
                <button data-edit="${it.id}" class="w-7 h-7 rounded-full bg-black/55 text-white text-xs" title="编辑标题/备注">✎</button>
                <button data-del="${it.id}" class="w-7 h-7 rounded-full bg-black/55 text-white text-xs" title="从专题移除">✕</button>
            </div>
            ${it.kind === 'video' && it.exists ? `<span class="absolute bottom-[46px] left-2 px-1.5 py-0.5 rounded bg-black/60 text-white text-[10px]">▶ 视频</span>` : ''}
            ${it.kind === 'audio' && it.exists ? `<span data-audio-badge="${it.id}" class="absolute bottom-[46px] left-2 px-1.5 py-0.5 rounded bg-black/60 text-white text-[10px]">🎵 ${escTopic(topicAudioExt(it))}</span>` : ''}
        </div>`;
    };

    const playlistRowsHtml = () => {
        const list = items.filter(it => it.kind === 'audio');
        return `
        <div class="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
            <div class="px-4 py-3 border-b border-gray-100 bg-gray-50/70 flex flex-wrap items-center justify-between gap-3">
                <div class="text-xs font-medium text-gray-500">🎵 歌单共 <span class="text-gray-800 font-semibold">${list.length}</span> 首 · 点击任意歌曲播放，自动连播下一首</div>
                <div class="relative w-56 max-w-full">
                    <input id="topicAudioSearch" type="text" placeholder="搜索歌名或备注..."
                        class="w-full pl-7 pr-3 py-1 text-xs border border-gray-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-emerald-200 focus:border-emerald-400">
                    <span class="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-xs">🔍</span>
                </div>
            </div>
            <div id="topicAudioListBody" class="divide-y divide-gray-100">
                ${list.map((it, rowIdx) => {
                    const displayTitle = topicAudioTitle(it);
                    const ext = topicAudioExt(it);
                    const specText = fmtAudioSpecText(it);
                    const qTag = audioQualityTag(it);
                    const durText = it.audio_meta && it.audio_meta.duration_sec > 0 ? fmtAudioTime(it.audio_meta.duration_sec) : '';
                    const extColor = ext === 'FLAC' || ext === 'WAV'
                        ? 'bg-amber-50 text-amber-700 border-amber-200'
                        : 'bg-gray-100 text-gray-600 border-gray-200';
                    const origIdx = items.indexOf(it);
                    return `
                    <div class="group flex items-center gap-3 px-4 py-2.5 transition ${it.exists ? 'cursor-pointer hover:bg-emerald-50/40' : 'opacity-50'}"
                         data-idx="${origIdx}" data-audio-row="${it.id}" data-search-text="${escTopic((displayTitle + ' ' + (it.note || '') + ' ' + ext + ' ' + specText).toLowerCase())}">
                        <div class="w-8 text-center shrink-0 flex items-center justify-center" data-row-num="${it.id}" data-orig-num="${rowIdx + 1}">
                            <span class="text-xs text-gray-400 font-mono group-hover:hidden">${String(rowIdx + 1).padStart(2, '0')}</span>
                            <span class="hidden group-hover:inline text-emerald-600 text-sm">▶</span>
                        </div>
                        <div class="relative w-10 h-10 rounded-lg overflow-hidden bg-gradient-to-br from-emerald-50 to-indigo-50 border border-gray-100 shrink-0 flex items-center justify-center">
                            <span class="text-lg">🎵</span>
                            ${it.exists ? `<img src="${it.url}?art=1" class="absolute inset-0 w-full h-full object-cover" loading="lazy" onerror="this.remove()">` : ''}
                        </div>
                        <div class="flex-1 min-w-0">
                            <div class="flex items-center gap-1.5 min-w-0">
                                <span class="text-sm font-medium text-gray-800 truncate" data-row-title="${it.id}">${escTopic(displayTitle)}</span>
                                ${qTag ? `<span class="text-[10px] font-semibold px-1.5 py-0.5 rounded border shrink-0 ${qTag.cls}">${escTopic(qTag.label)}</span>` : ''}
                            </div>
                            ${it.note ? `<div class="text-xs text-gray-400 truncate mt-0.5">${escTopic(it.note)}</div>` : ''}
                            ${specText ? `<div class="md:hidden text-[11px] text-gray-400 font-mono mt-0.5">${escTopic(ext)} · ${escTopic(specText)}${durText ? ' · ' + durText : ''}</div>` : ''}
                        </div>
                        ${specText ? `<span class="hidden md:inline-flex items-center px-2.5 py-0.5 rounded-full bg-gray-50 border border-gray-200/80 text-[11px] font-mono text-gray-600 shrink-0" title="位深 / 采样率 / 码率">${escTopic(specText)}</span>` : ''}
                        <span class="hidden sm:inline text-[10px] font-semibold px-2 py-0.5 rounded-full border shrink-0 ${extColor}">${escTopic(ext)}</span>
                        <span class="hidden sm:inline text-xs text-gray-500 w-12 text-right font-mono shrink-0">${durText || '-'}</span>
                        <span class="hidden lg:inline text-xs text-gray-400 w-16 text-right font-mono shrink-0">${it.size ? fmtSize(it.size) : '-'}</span>
                        <div class="flex items-center gap-1 shrink-0" onclick="event.stopPropagation()">
                            <button data-edit="${it.id}" class="p-1.5 rounded-lg text-gray-400 hover:text-blue-600 hover:bg-blue-50 opacity-0 group-hover:opacity-100 transition text-xs" title="编辑标题/备注">✎</button>
                            <button data-del="${it.id}" class="p-1.5 rounded-lg text-gray-400 hover:text-red-600 hover:bg-red-50 opacity-0 group-hover:opacity-100 transition text-xs" title="从专题移除">✕</button>
                        </div>
                    </div>`;
                }).join('')}
            </div>
        </div>`;
    };

    const nonAudioGroupsHtml = () => {
        const otherItems = items.filter(it => it.kind !== 'audio');
        if (!otherItems.length) return '';
        return `
        <div class="mt-6">
            <div class="flex items-center gap-2 mb-2.5">
                <h2 class="text-sm font-semibold text-gray-700">🖼️ 照片与视频</h2>
                <span class="text-[11px] text-gray-400">${otherItems.length} 项</span>
                <div class="flex-1 h-px bg-gray-100"></div>
            </div>
            <div class="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3">
                ${otherItems.map(it => tileHtml(it, items.indexOf(it))).join('')}
            </div>
        </div>`;
    };

    view.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-4 mb-5">
        <div class="flex items-center gap-3 min-w-0">
            <a href="#/topic" class="w-9 h-9 rounded-lg border border-gray-200 hover:bg-gray-50 text-gray-600 flex items-center justify-center shrink-0">←</a>
            <div class="min-w-0">
                <h1 class="text-2xl font-bold text-gray-800 truncate">${isPureAudio ? '🎵' : '📁'} ${escTopic(topic.name)}</h1>
                <p class="text-gray-400 text-sm mt-1">${items.length} 项（${imgItems.length} 图 / ${videoCount} 视频${audioCount ? ' / ' + audioCount + ' 音频' : ''}）${topic.description ? ' · ' + escTopic(topic.description) : ''}</p>
            </div>
        </div>
        <div class="flex items-center gap-2 flex-wrap shrink-0">
            ${audioItems.length ? `
            <button id="topic-play-all" class="px-4 py-2 bg-emerald-500 text-white rounded-lg hover:bg-emerald-600 text-sm font-medium shadow-sm flex items-center gap-1.5">
                <span>▶</span><span>播放全部</span>
            </button>
            <div class="flex bg-gray-100 rounded-lg p-0.5">
                <button id="topic-mode-playlist" class="px-2.5 py-1.5 text-xs rounded-md ${detailMode === 'playlist' ? 'bg-white shadow-sm text-emerald-600 font-medium' : 'text-gray-500 hover:text-gray-700'}">🎵 歌单</button>
                <button id="topic-mode-grid" class="px-2.5 py-1.5 text-xs rounded-md ${detailMode === 'grid' ? 'bg-white shadow-sm text-emerald-600 font-medium' : 'text-gray-500 hover:text-gray-700'}">▦ 卡片</button>
            </div>` : ''}
            <button id="topic-edit" class="px-4 py-2 border border-gray-200 text-gray-600 rounded-lg hover:bg-gray-50 text-sm">编辑</button>
            <button id="topic-add" class="px-4 py-2 bg-blue-500 text-white rounded-lg hover:bg-blue-600 text-sm font-medium">＋ 添加文件</button>
        </div>
    </div>
    ${items.length === 0 ? `
    <div class="bg-white rounded-2xl border border-gray-100 p-16 text-center">
        <div class="text-6xl mb-4">🖼️</div>
        <p class="text-gray-400 text-sm mb-1">这个专题还没有内容</p>
        <p class="text-gray-300 text-xs mb-6">添加时会复制一份到专题库，之后不再依赖原文件</p>
        <button id="topic-add2" class="px-5 py-2.5 bg-blue-500 text-white rounded-lg hover:bg-blue-600 text-sm">添加本地照片 / 视频 / 音频</button>
    </div>` : detailMode === 'playlist' && audioCount > 0 ? `
    ${playlistRowsHtml()}
    ${nonAudioGroupsHtml()}
    ` : `
    ${groupKeys.map(k => `
    <div class="mb-7">
        <div class="flex items-center gap-2 mb-2.5">
            <h2 class="text-sm font-semibold text-gray-700">${k === 'unknown' ? '📅 未识别日期' : '📅 ' + k.replace('-', ' 年 ') + ' 月'}</h2>
            <span class="text-[11px] text-gray-400">${groups[k].length} 项</span>
            <div class="flex-1 h-px bg-gray-100"></div>
        </div>
        <div class="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3">
            ${groups[k].map(g => tileHtml(g.it, g.i)).join('')}
        </div>
    </div>`).join('')}`}
    ${topicEditorModal()}`;

    const openPicker = () => openTopicFilePicker(topic.id);
    $('#topic-add').onclick = openPicker;
    if ($('#topic-add2')) $('#topic-add2').onclick = openPicker;
    $('#topic-edit').onclick = () => showTopicEditor(topic.id, topic.name, topic.description || '', topic.favorite);
    lazyVideoCovers(view);

    // 视图模式切换
    if ($('#topic-mode-playlist')) {
        $('#topic-mode-playlist').onclick = () => {
            localStorage.setItem(viewPrefKey, 'playlist');
            renderTopicDetail(id);
        };
    }
    if ($('#topic-mode-grid')) {
        $('#topic-mode-grid').onclick = () => {
            localStorage.setItem(viewPrefKey, 'grid');
            renderTopicDetail(id);
        };
    }

    // 歌单内搜索过滤
    const searchInp = $('#topicAudioSearch');
    if (searchInp) {
        searchInp.oninput = () => {
            const q = searchInp.value.trim().toLowerCase();
            $$('[data-audio-row]').forEach(row => {
                const hay = row.dataset.searchText || '';
                row.classList.toggle('hidden', !!q && !hay.includes(q));
            });
        };
    }

    // 根据当前视图构造播放队列顺序（歌单按原顺序，卡片按日期分组展示顺序）
    const orderedAudioPlaylist = detailMode === 'playlist'
        ? audioItems
        : groupKeys.flatMap(k => groups[k].map(g => g.it).filter(it => it.kind === 'audio' && it.exists));
    const topicMeta = { id: topic.id, name: topic.name };

    // 同步当前页面内正在播放曲目的高亮状态
    const syncPlayingHighlight = () => {
        const player = window.__topicMusicPlayer;
        const cur = player ? player.current() : null;
        const playing = player ? player.isPlaying() : false;
        const curId = cur ? String(cur.id) : '';

        // 顶部「播放全部」按钮状态
        const playAllBtn = $('#topic-play-all');
        if (playAllBtn) {
            const sameTopic = player && player.topic && String(player.topic.id) === String(topic.id) && cur;
            if (sameTopic && playing) {
                playAllBtn.innerHTML = '<span>⏸</span><span>暂停播放</span>';
            } else if (sameTopic && !playing) {
                playAllBtn.innerHTML = '<span>▶</span><span>继续播放</span>';
            } else {
                playAllBtn.innerHTML = '<span>▶</span><span>播放全部</span>';
            }
        }

        // 歌单行高亮
        $$('[data-audio-row]').forEach(row => {
            const rid = row.dataset.audioRow;
            const active = rid === curId;
            row.classList.toggle('bg-emerald-50/75', active);
            const titleEl = row.querySelector(`[data-row-title="${rid}"]`);
            if (titleEl) {
                titleEl.classList.toggle('text-emerald-700', active);
                titleEl.classList.toggle('font-semibold', active);
            }
            const numEl = row.querySelector(`[data-row-num="${rid}"]`);
            if (numEl) {
                if (active) {
                    numEl.innerHTML = `<span class="inline-flex items-end gap-[2px] h-3.5 ${playing ? '' : 'music-eq-paused'}"><span class="music-eq-bar"></span><span class="music-eq-bar"></span><span class="music-eq-bar"></span></span>`;
                } else {
                    const n = numEl.dataset.origNum || '';
                    numEl.innerHTML = `<span class="text-xs text-gray-400 font-mono group-hover:hidden">${String(n).padStart(2, '0')}</span><span class="hidden group-hover:inline text-emerald-600 text-sm">▶</span>`;
                }
            }
        });

        // 卡片视图高亮
        $$('[data-audio-badge]').forEach(badge => {
            const cid = badge.dataset.audioBadge;
            const active = cid === curId;
            const card = badge.closest('[data-item-id]');
            if (card) {
                card.classList.toggle('ring-2', active);
                card.classList.toggle('ring-emerald-400', active);
                card.classList.toggle('border-emerald-300', active);
            }
            if (active) {
                badge.textContent = playing ? '▶ 播放中' : '⏸ 已暂停';
                badge.classList.remove('bg-black/60');
                badge.classList.add('bg-emerald-600');
            } else {
                const it = items.find(x => String(x.id) === cid);
                badge.textContent = `🎵 ${it ? topicAudioExt(it) : '音频'}`;
                badge.classList.add('bg-black/60');
                badge.classList.remove('bg-emerald-600');
            }
        });
    };

    if ($('#topic-play-all')) {
        $('#topic-play-all').onclick = () => {
            const player = getTopicMusicPlayer();
            if (player.topic && String(player.topic.id) === String(topic.id) && player.current()) {
                player.togglePlay();
            } else if (orderedAudioPlaylist.length) {
                player.playList(orderedAudioPlaylist, 0, topicMeta);
            }
        };
    }

    // 绑定实时同步监听（替换旧页面监听防止堆积）
    if (window.__topicMusicSyncHandler) {
        window.removeEventListener('topic-music-change', window.__topicMusicSyncHandler);
    }
    window.__topicMusicSyncHandler = syncPlayingHighlight;
    window.addEventListener('topic-music-change', syncPlayingHighlight);
    syncPlayingHighlight();

    $$('[data-idx]').forEach(el => {
        el.onclick = (e) => {
            if (e.target.dataset.del || e.target.dataset.edit) return;
            const it = items[+el.dataset.idx];
            if (!it.exists) { alert('专题库中的文件已不存在：' + it.file_name); return; }
            if (it.kind === 'video') { openTopicVideo(it); return; }
            if (it.kind === 'audio') {
                const startIdx = orderedAudioPlaylist.findIndex(x => x.id === it.id);
                openTopicAudio(it, orderedAudioPlaylist, topicMeta, startIdx >= 0 ? startIdx : 0);
                return;
            }
            const metas = imgItems.map(x => ({ id: x.id, title: x.title || x.file_name, note: x.note, taken_at: x.taken_at, size: x.size, device: x.device }));
            openImagePreview(imgUrls, imgItems.findIndex(x => x.id === it.id), metas, (m) => {
                const target = imgItems.find(x => x.id === m.id);
                if (target) showTopicItemEditor(target);
            });
        };
    });
    $$('[data-edit]').forEach(b => b.onclick = (e) => {
        e.stopPropagation();
        const it = items.find(x => String(x.id) === b.dataset.edit);
        if (it) showTopicItemEditor(it);
    });
    $$('[data-del]').forEach(b => b.onclick = async (e) => {
        e.stopPropagation();
        if (!confirm('从专题中移除这一项？\n（会删除专题库中的副本，不影响原始文件）')) return;
        try {
            await api('DELETE', `/api/topic-items/${b.dataset.del}`);
            renderTopicDetail(id);
        } catch (err) {
            alert('移除失败：' + (err.message || err));
        }
    });
}

// 本地文件选择器：浏览磁盘目录，多选照片/视频，仅登记路径
function openTopicFilePicker(topicId) {
    const state = {
        dir: localStorage.getItem('topic-last-dir') || '',
        sel: new Set(),
        entries: [],
    };
    const wrap = document.createElement('div');
    wrap.className = 'fixed inset-0 z-[70] flex items-center justify-center modal-backdrop';
    wrap.innerHTML = `
    <div class="bg-white rounded-2xl shadow-2xl w-[880px] max-w-[96vw] h-[80vh] flex flex-col" onclick="event.stopPropagation()">
        <div class="flex items-center justify-between px-5 py-3 border-b border-gray-100 shrink-0">
            <div>
                <h3 class="font-semibold text-gray-800">添加本地照片 / 视频 / 音频</h3>
                <p class="text-[11px] text-gray-400 mt-0.5">选中后会复制到专题库，原文件可随意移动</p>
            </div>
            <button data-close class="text-gray-400 hover:text-gray-600 text-xl leading-none">✕</button>
        </div>
        <div class="px-4 py-2 border-b border-gray-100 flex items-center gap-2 shrink-0">
            <button data-up class="px-2.5 py-1.5 text-sm border border-gray-200 rounded-lg hover:bg-gray-50 shrink-0">← 上级</button>
            <input data-dir class="flex-1 px-3 py-1.5 text-xs border border-gray-200 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-blue-300" placeholder="可直接粘贴目录路径后回车，如 F:\Photos">
            <button data-select-all class="px-3 py-1.5 text-sm border border-gray-200 rounded-lg hover:bg-gray-50 shrink-0 disabled:opacity-40" disabled>全选</button>
        </div>
        <div data-list class="flex-1 overflow-y-auto p-2 text-sm"></div>
        <div class="px-4 py-3 border-t border-gray-100 flex items-center justify-between shrink-0">
            <span data-count class="text-xs text-gray-500">已选 0 项</span>
            <div class="flex gap-2">
                <button data-cancel class="px-4 py-2 text-sm border border-gray-200 rounded-lg hover:bg-gray-50">取消</button>
                <button data-ok class="px-4 py-2 text-sm bg-blue-500 text-white rounded-lg hover:bg-blue-600 disabled:opacity-40" disabled>添加</button>
            </div>
        </div>
    </div>`;
    wrap.onclick = (e) => { if (e.target === wrap) close(); };
    document.body.appendChild(wrap);

    const q = s => wrap.querySelector(s);
    const close = () => wrap.remove();

    const fmtSize = n => {
        if (!n) return '';
        if (n > 1024 * 1024 * 1024) return (n / 1073741824).toFixed(1) + ' GB';
        if (n > 1024 * 1024) return (n / 1048576).toFixed(1) + ' MB';
        return Math.max(1, Math.round(n / 1024)) + ' KB';
    };

    const syncFooter = () => {
        q('[data-count]').textContent = `已选 ${state.sel.size} 项`;
        q('[data-ok]').disabled = state.sel.size === 0;
    };

    // 当前目录下的照片/视频（不含文件夹）
    const fileEntries = () => state.entries.filter(e => !e.is_dir);

    // 同步「全选/取消全选」按钮的可用状态和文案
    const syncSelectAll = () => {
        const files = fileEntries();
        const btn = q('[data-select-all]');
        btn.disabled = files.length === 0;
        const all = files.length > 0 && files.every(e => state.sel.has(e.path));
        btn.textContent = all ? '取消全选' : '全选';
    };

    const renderList = () => {
        const box = q('[data-list]');
        const dirs = state.entries.filter(e => e.is_dir);
        const files = state.entries.filter(e => !e.is_dir);
        if (!dirs.length && !files.length) {
            box.innerHTML = `<div class="text-center text-gray-400 py-14 text-xs">该目录下没有子文件夹或支持的照片/视频/音频</div>`;
            syncSelectAll();
            return;
        }
        box.innerHTML = `
        ${dirs.length ? `
        <div class="px-2 pt-1 pb-1 text-[11px] text-gray-400">文件夹</div>
        <div class="space-y-0.5">
            ${dirs.map(e => `<div class="flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-gray-50 cursor-pointer" data-dir-open="${escTopic(e.path)}">
                <span>📁</span><span class="truncate text-gray-700">${escTopic(e.name)}</span>
            </div>`).join('')}
        </div>` : ''}
        ${files.length ? `
        <div class="px-2 pt-3 pb-1 text-[11px] text-gray-400">照片 / 视频 / 音频（点击卡片选择，可多选）</div>
        <div class="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2 p-1">
            ${files.map(e => {
                const on = state.sel.has(e.path);
                const src = `/api/fspick/file?path=${encodeURIComponent(e.path)}`;
                const thumb = `/api/fspick/thumb?path=${encodeURIComponent(e.path)}`;
                return `<div class="relative aspect-square rounded-lg overflow-hidden bg-gray-100 border-2 ${on ? 'border-blue-500' : 'border-transparent'} cursor-pointer select-none" data-tile="${escTopic(e.path)}" title="${escTopic(e.name)}">
                    ${e.kind === 'video'
                        ? `<video data-cover-video="${src}" muted playsinline preload="metadata" class="w-full h-full object-cover bg-black pointer-events-none"></video>`
                        : e.kind === 'audio'
                        ? `<div class="w-full h-full flex flex-col items-center justify-center gap-1 bg-gray-50 pointer-events-none"><span class="text-4xl">🎵</span><span class="text-[10px] text-gray-400">${escTopic((e.name.split('.').pop() || '').toUpperCase())}</span></div>`
                        : `<img src="${thumb}" class="w-full h-full object-cover" loading="lazy" decoding="async">`}
                    <span data-check class="absolute top-1.5 left-1.5 w-5 h-5 rounded-full flex items-center justify-center text-[11px] ${on ? 'bg-blue-500 text-white' : 'bg-black/40 text-transparent'}">✓</span>
                    ${e.kind === 'video' ? `<span class="absolute top-1.5 right-1.5 px-1 py-0.5 rounded bg-black/60 text-white text-[10px]">▶ 视频</span>` : ''}
                    ${e.kind === 'audio' ? `<span class="absolute top-1.5 right-1.5 px-1 py-0.5 rounded bg-black/60 text-white text-[10px]">🎵 音频</span>` : ''}
                    <div class="absolute bottom-0 inset-x-0 bg-black/55 px-1.5 py-1">
                        <div class="text-white text-[10px] truncate">${escTopic(e.name)}</div>
                        <div class="text-white/60 text-[10px]">${fmtSize(e.size)}</div>
                    </div>
                </div>`;
            }).join('')}
        </div>` : ''}`;

        box.querySelectorAll('[data-dir-open]').forEach(row => {
            row.onclick = () => { state.dir = row.dataset.dirOpen; refresh(); };
        });
        lazyVideoCovers(box);
        box.querySelectorAll('[data-tile]').forEach(tile => {
            const p = tile.dataset.tile;
            tile.onclick = () => {
                const on = !state.sel.has(p);
                if (on) state.sel.add(p); else state.sel.delete(p);
                tile.classList.toggle('border-blue-500', on);
                tile.classList.toggle('border-transparent', !on);
                const mk = tile.querySelector('[data-check]');
                mk.classList.toggle('bg-blue-500', on);
                mk.classList.toggle('text-white', on);
                mk.classList.toggle('bg-black/40', !on);
                mk.classList.toggle('text-transparent', !on);
                syncFooter();
                syncSelectAll();
            };
        });
        syncSelectAll();
    };

    const refresh = async () => {
        q('[data-dir]').value = state.dir;
        q('[data-list]').innerHTML = `<div class="text-center text-gray-400 py-14 text-xs">加载中...</div>`;
        try {
            const d = await api('GET', `/api/fspick/list?dir=${encodeURIComponent(state.dir)}`);
            state.dir = d.dir || '';
            state.entries = d.entries || [];
            q('[data-dir]').value = state.dir;
            q('[data-up]').disabled = !d.parent && state.dir === '';
            q('[data-up]').dataset.parent = d.parent || '';
            if (state.dir) localStorage.setItem('topic-last-dir', state.dir);
            renderList();
        } catch (err) {
            q('[data-list]').innerHTML = `<div class="text-center text-red-500 py-14 text-xs">${escTopic(err.message || String(err))}</div>`;
        }
    };

    q('[data-close]').onclick = close;
    q('[data-cancel]').onclick = close;
    q('[data-up]').onclick = () => {
        const p = q('[data-up]').dataset.parent;
        if (p !== undefined && p !== null) { state.dir = p; refresh(); }
    };
    q('[data-dir]').onkeydown = (e) => {
        if (e.key === 'Enter') { state.dir = q('[data-dir]').value.trim(); refresh(); }
    };
    q('[data-select-all]').onclick = () => {
        const files = fileEntries();
        if (!files.length) return;
        const all = files.every(e => state.sel.has(e.path));
        files.forEach(e => { if (all) state.sel.delete(e.path); else state.sel.add(e.path); });
        renderList();
        syncFooter();
    };
    q('[data-ok]').onclick = async () => {
        if (!state.sel.size) return;
        const btn = q('[data-ok]');
        btn.disabled = true;
        btn.textContent = '添加中...';
        try {
            const res = await api('POST', `/api/topics/${topicId}/items`, { paths: Array.from(state.sel) });
            close();
            route();
            if (res && res.length === 0) alert('所选文件都已在专题中，未重复添加');
        } catch (err) {
            alert('添加失败：' + (err.message || err));
            btn.disabled = false;
            btn.textContent = '添加';
        }
    };
    syncFooter();
    refresh();
}

// 视频播放浮层
function openTopicVideo(item) {
    const el = document.createElement('div');
    el.className = 'fixed inset-0 z-[70] bg-black/90 flex items-center justify-center';
    el.innerHTML = `
    <div class="relative max-w-[95vw]">
        <video src="${item.url}" controls autoplay class="max-w-[95vw] max-h-[84vh] rounded" style="background:#000"></video>
        <div class="text-white/85 text-sm text-center mt-2">${escTopic(item.title || item.file_name)}</div>
        <button data-close class="absolute -top-3 -right-3 w-9 h-9 rounded-full bg-white text-gray-700">✕</button>
    </div>`;
    const close = () => { el.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    el.onclick = (e) => { if (e.target === el) close(); };
    el.querySelector('[data-close]').onclick = close;
    document.addEventListener('keydown', onKey);
    document.body.appendChild(el);
}

// 全局常驻简易音乐播放器（支持自动连播下一首、列表循环/单曲循环/随机、进度拖拽、音量、歌单抽屉、跨页不中断）
function getTopicMusicPlayer() {
    if (window.__topicMusicPlayer) return window.__topicMusicPlayer;

    const MODES = [
        { key: 'list', icon: '🔁', label: '列表循环' },
        { key: 'single', icon: '🔂', label: '单曲循环' },
        { key: 'shuffle', icon: '🔀', label: '随机播放' },
    ];
    const audio = new Audio();
    audio.preload = 'metadata';

    const savedVol = parseFloat(localStorage.getItem('topic-music-volume'));
    audio.volume = Number.isFinite(savedVol) ? Math.max(0, Math.min(1, savedVol)) : 0.85;

    let savedMode = localStorage.getItem('topic-music-mode') || 'list';
    if (!MODES.some(m => m.key === savedMode)) savedMode = 'list';

    const state = {
        playlist: [],
        index: -1,
        topic: null,
        mode: savedMode,
        drawerOpen: false,
        seeking: false,
        errorMsg: '',
        lastVolume: audio.volume > 0 ? audio.volume : 0.85,
    };

    const bar = document.createElement('div');
    bar.id = 'topicMusicBar';
    bar.className = 'hidden fixed bottom-0 left-0 md:left-64 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-gray-200 shadow-[0_-4px_24px_rgba(0,0,0,0.08)]';
    document.body.appendChild(bar);

    const setBodyPadding = (show) => {
        const v = $('#view');
        if (v) v.classList.toggle('pb-24', show);
    };

    const emitChange = () => {
        window.dispatchEvent(new CustomEvent('topic-music-change'));
    };

    const current = () => (state.index >= 0 && state.index < state.playlist.length) ? state.playlist[state.index] : null;

    const updateMediaSession = (item) => {
        if (!('mediaSession' in navigator) || !item) return;
        try {
            navigator.mediaSession.metadata = new MediaMetadata({
                title: topicAudioTitle(item),
                artist: state.topic ? state.topic.name : '我的音乐',
                artwork: [{ src: item.url + '?art=1' }],
            });
            navigator.mediaSession.setActionHandler('play', () => audio.play().catch(() => {}));
            navigator.mediaSession.setActionHandler('pause', () => audio.pause());
            navigator.mediaSession.setActionHandler('previoustrack', () => apiObj.prev());
            navigator.mediaSession.setActionHandler('nexttrack', () => apiObj.next(true));
        } catch (_) {}
    };

    const updateProgressUI = () => {
        if (state.seeking) return;
        const curEl = bar.querySelector('#mpCurTime');
        const durEl = bar.querySelector('#mpDurTime');
        const rangeEl = bar.querySelector('#mpSeek');
        const fillEl = bar.querySelector('#mpSeekFill');
        const ct = audio.currentTime || 0;
        const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
        if (curEl) curEl.textContent = fmtAudioTime(ct);
        if (durEl) durEl.textContent = fmtAudioTime(dur);
        const pct = dur > 0 ? Math.min(100, (ct / dur) * 100) : 0;
        if (rangeEl) rangeEl.value = String(pct);
        if (fillEl) fillEl.style.width = `${pct}%`;
    };

    const renderBar = () => {
        const item = current();
        if (!item) {
            bar.classList.add('hidden');
            setBodyPadding(false);
            emitChange();
            return;
        }
        bar.classList.remove('hidden');
        setBodyPadding(true);

        const playing = !audio.paused && !audio.ended;
        const modeMeta = MODES.find(m => m.key === state.mode) || MODES[0];
        const title = topicAudioTitle(item);
        const ext = topicAudioExt(item);
        const specText = fmtAudioSpecText(item);
        const qTag = audioQualityTag(item);
        const volPct = audio.muted ? 0 : Math.round(audio.volume * 100);
        const volIcon = volPct === 0 ? '🔇' : volPct < 50 ? '🔉' : '🔊';
        const dur = Number.isFinite(audio.duration) ? audio.duration : (item.audio_meta?.duration_sec || 0);
        const ct = audio.currentTime || 0;
        const pct = dur > 0 ? Math.min(100, (ct / dur) * 100) : 0;

        bar.innerHTML = `
        <div class="relative max-w-7xl mx-auto px-4 py-2.5">
            <!-- 歌单抽屉 -->
            ${state.drawerOpen ? `
            <div id="mpDrawer" class="absolute bottom-full right-4 mb-2 w-[400px] max-w-[calc(100vw-2rem)] max-h-[58vh] bg-white rounded-2xl border border-gray-200 shadow-2xl flex flex-col overflow-hidden">
                <div class="px-4 py-3 border-b border-gray-100 flex items-center justify-between bg-gray-50/80">
                    <div class="text-xs font-semibold text-gray-700">🎵 播放列表（${state.index + 1} / ${state.playlist.length}）</div>
                    <button id="mpDrawerClose" class="text-gray-400 hover:text-gray-600 text-base leading-none px-1">✕</button>
                </div>
                <div class="overflow-y-auto divide-y divide-gray-100 flex-1">
                    ${state.playlist.map((it, idx) => {
                        const active = idx === state.index;
                        const rowSpec = fmtAudioSpecText(it);
                        return `
                        <div data-mp-pick="${idx}" class="flex items-center gap-2.5 px-3.5 py-2 cursor-pointer transition ${active ? 'bg-emerald-50 text-emerald-700' : 'hover:bg-gray-50 text-gray-700'}">
                            <span class="w-5 text-center text-[11px] font-mono shrink-0 ${active ? 'text-emerald-600 font-bold' : 'text-gray-400'}">${active ? (playing ? '▶' : '⏸') : String(idx + 1).padStart(2, '0')}</span>
                            <div class="flex-1 min-w-0">
                                <div class="text-xs truncate ${active ? 'font-semibold' : ''}">${escTopic(topicAudioTitle(it))}</div>
                                ${rowSpec ? `<div class="text-[10px] text-gray-400 font-mono truncate">${escTopic(topicAudioExt(it))} · ${escTopic(rowSpec)}</div>` : ''}
                            </div>
                            <span class="text-[10px] font-mono text-gray-400 shrink-0">${it.audio_meta?.duration_sec ? fmtAudioTime(it.audio_meta.duration_sec) : escTopic(topicAudioExt(it))}</span>
                        </div>`;
                    }).join('')}
                </div>
            </div>` : ''}

            <div class="flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-4">
                <!-- 左：封面与歌名 -->
                <div class="flex items-center gap-3 sm:w-72 md:w-80 min-w-0 shrink-0">
                    <div class="relative w-11 h-11 rounded-full overflow-hidden bg-gradient-to-br from-emerald-500 to-indigo-500 border-2 border-emerald-100 shadow-sm shrink-0 flex items-center justify-center music-spin ${playing ? '' : 'music-spin-paused'}">
                        <span class="text-lg text-white">🎵</span>
                        <img src="${item.url}?art=1" class="absolute inset-0 w-full h-full object-cover" onerror="this.remove()">
                        <span class="w-2.5 h-2.5 rounded-full bg-white/90 border border-gray-200 absolute"></span>
                    </div>
                    <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-1.5">
                            <span class="text-sm font-semibold text-gray-800 truncate" title="${escTopic(title)}">${escTopic(title)}</span>
                            ${qTag ? `<span class="text-[10px] px-1.5 py-0.5 rounded border font-semibold shrink-0 ${qTag.cls}">${escTopic(qTag.label)}</span>` : `<span class="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-500 font-medium shrink-0">${escTopic(ext)}</span>`}
                        </div>
                        <div class="flex items-center gap-1.5 text-[11px] text-gray-400 mt-0.5 truncate">
                            ${state.errorMsg
                                ? `<span class="text-red-500">${escTopic(state.errorMsg)}</span>`
                                : `${specText ? `<span class="font-mono text-emerald-700/85 shrink-0">${escTopic(ext)} · ${escTopic(specText)}</span>` : ''}
                                   ${state.topic ? `<a href="#/topic/detail/${state.topic.id}" class="hover:text-emerald-600 truncate">· ${escTopic(state.topic.name)}</a>` : ''}`}
                        </div>
                    </div>
                </div>

                <!-- 中：播放控制 + 进度条 -->
                <div class="flex-1 flex flex-col items-center gap-1 min-w-0">
                    <div class="flex items-center gap-3">
                        <button id="mpMode" class="p-1.5 rounded-lg text-sm text-gray-500 hover:bg-gray-100 hover:text-emerald-600 transition" title="播放模式：${modeMeta.label}（点击切换）">${modeMeta.icon}</button>
                        <button id="mpPrev" class="w-8 h-8 rounded-full hover:bg-gray-100 text-gray-700 flex items-center justify-center text-sm transition" title="上一首">⏮</button>
                        <button id="mpPlay" class="w-9 h-9 rounded-full bg-emerald-500 hover:bg-emerald-600 text-white shadow-sm flex items-center justify-center text-sm transition" title="${playing ? '暂停' : '播放'}">${playing ? '⏸' : '▶'}</button>
                        <button id="mpNext" class="w-8 h-8 rounded-full hover:bg-gray-100 text-gray-700 flex items-center justify-center text-sm transition" title="下一首">⏭</button>
                        <span class="hidden lg:inline text-[11px] text-gray-400 w-14">${modeMeta.label}</span>
                    </div>
                    <div class="w-full max-w-xl flex items-center gap-2">
                        <span id="mpCurTime" class="text-[11px] font-mono text-gray-400 w-10 text-right shrink-0">${fmtAudioTime(ct)}</span>
                        <div class="relative flex-1 h-4 flex items-center group">
                            <div class="w-full h-1.5 bg-gray-200 rounded-full overflow-hidden">
                                <div id="mpSeekFill" class="h-full bg-emerald-500 rounded-full transition-[width] duration-75" style="width:${pct}%"></div>
                            </div>
                            <input id="mpSeek" type="range" min="0" max="100" step="0.1" value="${pct}"
                                class="absolute inset-0 w-full h-full opacity-0 cursor-pointer">
                        </div>
                        <span id="mpDurTime" class="text-[11px] font-mono text-gray-400 w-10 shrink-0">${fmtAudioTime(dur)}</span>
                    </div>
                </div>

                <!-- 右：音量 + 播放列表 + 关闭 -->
                <div class="flex items-center justify-end gap-2 sm:w-48 shrink-0">
                    <button id="mpMute" class="p-1.5 rounded-lg text-sm text-gray-500 hover:bg-gray-100" title="${audio.muted ? '取消静音' : '静音'}">${volIcon}</button>
                    <input id="mpVol" type="range" min="0" max="100" value="${volPct}" class="w-20 accent-emerald-500 cursor-pointer" title="音量 ${volPct}%">
                    <button id="mpDrawerToggle" class="px-2 py-1.5 rounded-lg text-xs border transition ${state.drawerOpen ? 'bg-emerald-50 border-emerald-300 text-emerald-700' : 'border-gray-200 text-gray-600 hover:bg-gray-50'}" title="播放列表">☰ ${state.playlist.length}</button>
                    <button id="mpClose" class="p-1.5 rounded-lg text-gray-400 hover:text-red-500 hover:bg-red-50 text-sm" title="关闭播放器">✕</button>
                </div>
            </div>
        </div>`;

        bar.querySelector('#mpPlay').onclick = () => apiObj.togglePlay();
        bar.querySelector('#mpPrev').onclick = () => apiObj.prev();
        bar.querySelector('#mpNext').onclick = () => apiObj.next(true);
        bar.querySelector('#mpMode').onclick = () => {
            const idx = MODES.findIndex(m => m.key === state.mode);
            state.mode = MODES[(idx + 1) % MODES.length].key;
            localStorage.setItem('topic-music-mode', state.mode);
            renderBar();
        };
        bar.querySelector('#mpMute').onclick = () => {
            if (audio.muted || audio.volume === 0) {
                audio.muted = false;
                audio.volume = state.lastVolume || 0.85;
            } else {
                state.lastVolume = audio.volume;
                audio.muted = true;
            }
            renderBar();
        };
        bar.querySelector('#mpVol').oninput = (e) => {
            const v = Math.max(0, Math.min(1, Number(e.target.value) / 100));
            audio.muted = v === 0;
            audio.volume = v;
            if (v > 0) state.lastVolume = v;
            localStorage.setItem('topic-music-volume', String(v));
            const iconBtn = bar.querySelector('#mpMute');
            if (iconBtn) iconBtn.textContent = v === 0 ? '🔇' : v < 0.5 ? '🔉' : '🔊';
        };

        const seekEl = bar.querySelector('#mpSeek');
        const fillEl = bar.querySelector('#mpSeekFill');
        const curEl = bar.querySelector('#mpCurTime');
        seekEl.oninput = () => {
            state.seeking = true;
            const p = Number(seekEl.value);
            if (fillEl) fillEl.style.width = `${p}%`;
            if (curEl && Number.isFinite(audio.duration)) {
                curEl.textContent = fmtAudioTime((p / 100) * audio.duration);
            }
        };
        seekEl.onchange = () => {
            if (Number.isFinite(audio.duration) && audio.duration > 0) {
                audio.currentTime = (Number(seekEl.value) / 100) * audio.duration;
            }
            state.seeking = false;
            updateProgressUI();
        };

        bar.querySelector('#mpDrawerToggle').onclick = () => {
            state.drawerOpen = !state.drawerOpen;
            renderBar();
        };
        if (bar.querySelector('#mpDrawerClose')) {
            bar.querySelector('#mpDrawerClose').onclick = () => {
                state.drawerOpen = false;
                renderBar();
            };
        }
        bar.querySelectorAll('[data-mp-pick]').forEach(row => {
            row.onclick = () => {
                apiObj.playAt(parseInt(row.dataset.mpPick, 10));
            };
        });
        bar.querySelector('#mpClose').onclick = () => apiObj.close();

        emitChange();
    };

    audio.addEventListener('timeupdate', updateProgressUI);
    audio.addEventListener('loadedmetadata', updateProgressUI);
    audio.addEventListener('play', renderBar);
    audio.addEventListener('pause', renderBar);
    audio.addEventListener('ended', () => {
        if (!state.playlist.length) return;
        if (state.mode === 'single') {
            audio.currentTime = 0;
            audio.play().catch(() => {});
            return;
        }
        apiObj.next(false);
    });
    audio.addEventListener('error', () => {
        if (!current()) return;
        state.errorMsg = '当前音频格式浏览器暂不支持播放';
        renderBar();
    });

    const apiObj = {
        get topic() { return state.topic; },
        current,
        isPlaying: () => !!current() && !audio.paused && !audio.ended,
        playList(list, startIndex = 0, topicMeta = null) {
            state.playlist = Array.isArray(list) ? list.filter(x => x && x.exists !== false) : [];
            state.topic = topicMeta || state.topic;
            if (!state.playlist.length) return;
            this.playAt(Math.max(0, Math.min(startIndex, state.playlist.length - 1)));
        },
        playAt(idx) {
            if (!state.playlist.length) return;
            state.index = ((idx % state.playlist.length) + state.playlist.length) % state.playlist.length;
            state.errorMsg = '';
            const item = current();
            if (!item) return;
            audio.src = item.url;
            audio.currentTime = 0;
            updateMediaSession(item);
            renderBar();
            audio.play().catch(() => { renderBar(); });
        },
        togglePlay() {
            if (!current()) return;
            if (audio.paused) audio.play().catch(() => {});
            else audio.pause();
        },
        next(manual = false) {
            if (!state.playlist.length) return;
            if (state.mode === 'shuffle' && state.playlist.length > 1) {
                let nextIdx = state.index;
                while (nextIdx === state.index) {
                    nextIdx = Math.floor(Math.random() * state.playlist.length);
                }
                this.playAt(nextIdx);
                return;
            }
            if (!manual && state.mode === 'single') {
                this.playAt(state.index);
                return;
            }
            this.playAt(state.index + 1);
        },
        prev() {
            if (!state.playlist.length) return;
            if (audio.currentTime > 3) {
                audio.currentTime = 0;
                return;
            }
            if (state.mode === 'shuffle' && state.playlist.length > 1) {
                let prevIdx = state.index;
                while (prevIdx === state.index) {
                    prevIdx = Math.floor(Math.random() * state.playlist.length);
                }
                this.playAt(prevIdx);
                return;
            }
            this.playAt(state.index - 1);
        },
        close() {
            audio.pause();
            audio.removeAttribute('src');
            audio.load();
            state.playlist = [];
            state.index = -1;
            state.drawerOpen = false;
            state.errorMsg = '';
            renderBar();
        },
    };

    window.__topicMusicPlayer = apiObj;
    return apiObj;
}

// 音频播放入口：接入全局常驻简易音乐播放器
function openTopicAudio(item, playlist, topicMeta, startIndex = 0) {
    const player = getTopicMusicPlayer();
    const list = (Array.isArray(playlist) && playlist.length) ? playlist : [item];
    const idx = list.findIndex(x => x && item && x.id === item.id);
    // 如果点的是当前正在播放的同一首歌，直接切换播放/暂停
    const cur = player.current();
    if (cur && item && cur.id === item.id) {
        player.togglePlay();
        return;
    }
    player.playList(list, idx >= 0 ? idx : startIndex, topicMeta || null);
}

// 单项标题/备注编辑
function showTopicItemEditor(item) {
    const el = document.createElement('div');
    el.className = 'fixed inset-0 z-[70] flex items-center justify-center modal-backdrop';
    el.innerHTML = `
    <div class="bg-white rounded-2xl shadow-2xl w-[420px] max-w-[92vw]" onclick="event.stopPropagation()">
        <div class="px-5 py-4 border-b border-gray-100">
            <h3 class="font-semibold text-gray-800">编辑信息</h3>
            <p class="text-[11px] text-gray-400 mt-0.5 break-all">${escTopic(item.file_name)}</p>
        </div>
        <div class="p-5 space-y-4">
            <div>
                <label class="text-xs text-gray-500 mb-1 block">标题</label>
                <input data-title type="text" maxlength="80" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-300" value="${escTopic(item.title || '')}" placeholder="给这张照片/视频起个标题">
            </div>
            <div>
                <label class="text-xs text-gray-500 mb-1 block">备注</label>
                <textarea data-note rows="3" maxlength="500" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-300" placeholder="补充说明">${escTopic(item.note || '')}</textarea>
            </div>
        </div>
        <div class="px-5 py-4 border-t border-gray-100 flex justify-end gap-2">
            <button data-cancel class="px-4 py-2 text-sm text-gray-600 border border-gray-200 rounded-lg hover:bg-gray-50">取消</button>
            <button data-save class="px-4 py-2 text-sm bg-blue-500 text-white rounded-lg hover:bg-blue-600">保存</button>
        </div>
    </div>`;
    const close = () => el.remove();
    el.onclick = (e) => { if (e.target === el) close(); };
    el.querySelector('[data-cancel]').onclick = close;
    el.querySelector('[data-save]').onclick = async () => {
        try {
            await api('PUT', `/api/topic-items/${item.id}`, {
                title: el.querySelector('[data-title]').value,
                note: el.querySelector('[data-note]').value,
            });
            close();
            route();
        } catch (err) {
            alert('保存失败：' + (err.message || err));
        }
    };
    document.body.appendChild(el);
    setTimeout(() => el.querySelector('[data-title]').focus(), 50);
}

// ========== 启动 ==========
// 先拉一次 /api/health 应用本机 hidden_modules（防止被隐藏模块闪烁），再进入路由
api('GET','/api/health').then(d => {
    const root = $('#statusBar');
    if (d && d.status === 'ok') {
        root.innerHTML = `✅ 已连接 v${d.version}`;
        if (Array.isArray(d.hidden_modules)) applyHiddenModules(d.hidden_modules);
    } else {
        root.innerHTML = '⚠️ 服务异常';
    }
    try { route(); } catch(e) { console.error('route init error:', e); }
    try { if (typeof window.startWeChatLive === 'function') window.startWeChatLive(); } catch(e) {}
    try { if (typeof window.startBatteryLive === 'function') window.startBatteryLive(); } catch(e) {}
try { if (typeof window.startBusLive === 'function') window.startBusLive(); } catch(e) {}
}).catch(() => {
    $('#statusBar').innerHTML = '❌ 服务器未连接';
    try { route(); } catch(e) { console.error('route init error:', e); }
});
// 网球视频专题已独立拆分至 web/tennis_video.js

