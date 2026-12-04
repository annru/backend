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
function parseMediaList(raw) {
    return String(raw || '').split('\n').map(s => s.trim()).filter(Boolean).map(mediaUrl);
}
function renderThumb(url) {
    return `<img src="${url}" class="w-20 h-20 object-cover rounded-lg flex-shrink-0" loading="lazy" onerror="this.style.display='none'">`;
}

async function api(m, p, body=null) {
    const o = {method: m, headers: {}};
    if (body !== null) { o.headers['Content-Type']='application/json'; o.body=JSON.stringify(body); }
    const r = await fetch(p, o);
    const t = await r.text();
    const d = t ? JSON.parse(t) : null;
    if (!r.ok) throw new Error((d&&d.error)||'HTTP '+r.status);
    return d;
}

// ========== 路由 ==========
const MEAL_TYPES = ['早餐','午餐','晚餐','加餐','夜宵'];
const MEAL_SCENES = ['堂食','外卖','在家做','食堂','聚餐'];

async function route() {
    const hash = (location.hash || '#/home').replace(/^#/, '');
    const view = $('#view');
    view.innerHTML = '<div class="text-gray-400 py-20 text-center">加载中...</div>';
    $$('.sidebar-item').forEach(a => a.classList.remove('active'));

    // 高亮（两级匹配：diet / diet-tags / tennis-partners）
    const parts = hash.split('/').filter(Boolean);
    let key = parts[0] || 'diet';          // 默认只取第一级
    if (parts.length >= 2) key = parts.slice(0, 2).join('-'); // 两级拼接
    const active = $(`.sidebar-item[data-route="${key}"]`);
    if (active) {
        active.classList.add('active');
    } else {
        // 子页面（detail/edit）没有对应菜单项，高亮父级
        const parent = $(`.sidebar-item[data-route="${parts[0]}"]`);
        if (parent) parent.classList.add('active');
    }

    const page = parts[0] || 'home';
    const sub = parts[1];
    const id = parts[2];

    try {
        if (page === 'home' || page === '') { _tennisMonthOffset = 0; return renderDashboard(); }
        if (page === 'diet') {
            if (sub === 'photos') return renderDietPhotos();
            if (sub === 'tags') return renderTags();
            if (sub === 'shops') return renderShops();
            if (sub === 'recipes') return renderRecipes();
            if (sub === 'ingredients') return renderIngredients();
            if (sub === 'snapshots') return renderDietSnapshots();
            if (sub === 'new') return renderRecordForm(null);
            if (sub === 'edit') return renderRecordForm(id);
            if (sub === 'detail') return renderRecordDetail(id);
            return renderRecords();
        }
        if (page === 'tennis') {
            if (sub === 'courts') return renderTennisCourts();
            if (sub === 'partners') return renderTennisPartners();
            if (sub === 'tags') return renderTennisTags();
            if (sub === 'match-watching') return renderMatchWatching();
            if (sub === 'match-watching-detail') return renderMatchWatchingDetail(id);
            if (sub === 'photos') return renderTennisPhotos();
            if (sub === 'ai-reports') return renderAIReports();
            if (sub === 'storage') return renderTennisStorage();
            if (sub === 'detail') return renderTennisDetail(id);
            return renderTennisRecords();
        }
        if (page === 'trip') {
            if (sub === 'stats') {
                if (id === 'trend') return renderTripStatsTrend();
                if (id === 'fees') return renderTripStatsFees();
                return renderTripStats();
            }
            if (sub === 'type') return renderTripTypeList(id);
            if (sub === 'calendar') return renderTripCalendar();
            if (sub === 'footprint') return renderTripFootprint();
            if (sub === 'snapshots') return renderTripSnapshots();
            if (sub === 'detail') return renderTripDetail(id);
            return renderTripList();
        }
        if (page === 'emr') {
            if (sub === 'stats') return renderEmrStats();
            if (sub === 'tags') return renderEmrTags();
            if (sub === 'patient') return renderEmrPatientRecords(id);
            if (sub === 'detail') return renderEmrRecordDetail(id);
            return renderEmrPatients();
        }
        if (page === 'changelog') return renderChangelogPage();
        view.innerHTML = '<div class="text-gray-400 py-20 text-center">页面不存在</div>';
    } catch(e) {
        console.error('[route] error:', e);
        view.innerHTML = '<div class="bg-red-50 text-red-700 py-10 text-center rounded-xl m-6 border border-red-200"><div class="text-lg font-bold mb-2">❌ 加载失败</div><div class="font-mono text-sm">' + e.message + '</div><div class="text-xs mt-2 text-red-400">按 F12 打开 Console 查看完整堆栈</div></div>';
    }

    // 根据当前路由自动展开对应分组
    const activeGroup = page === 'diet' ? 'diet' : page === 'tennis' ? 'tennis' : page === 'trip' ? 'trip' : page === 'emr' ? 'emr' : null;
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
})();

window.addEventListener('hashchange', route);

// ========== ✈️ 我的旅行 ==========

const TRIP_TYPE_META = {
    TRAIN:  { icon:'🚄', label:'火车',   color:'bg-blue-100 text-blue-700' },
    PLANE:  { icon:'✈️', label:'飞机',   color:'bg-sky-100 text-sky-700' },
    CAR:    { icon:'🚗', label:'汽车',   color:'bg-emerald-100 text-emerald-700' },
    HOTEL:  { icon:'🏨', label:'酒店',   color:'bg-purple-100 text-purple-700' },
    TICKET: { icon:'🎟️', label:'门票',   color:'bg-amber-100 text-amber-700' },
};

function tripTypeMeta(t) { return TRIP_TYPE_META[t] || { icon:'🎫', label:t, color:'bg-gray-100 text-gray-700' }; }

// myTrip 同样的 actualCost 逻辑
function actualCost(t) {
    if (t.is_points_exchange) return 0;
    if (t.refund_fee_percent != null) return roundRailwayFee(t.price * t.refund_fee_percent / 100);
    if (t.rebook_fee_percent != null) return roundRailwayFee(t.price * t.rebook_fee_percent / 100);
    return t.price;
}
function roundRailwayFee(v) { if (v<=0) return 0; return Math.max(Math.round(v*2)/2, 2); }
function isRefundedOrRebooked(t) { 
    const r = t.refund_fee_percent; 
    const b = t.rebook_fee_percent; 
    return (r != null && r > 0) || (b != null && b > 0); 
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
    const valid = tickets.filter(t => !t.is_archived);
    const refund = valid.filter(isRefundedOrRebooked);
    const travel = valid.filter(t => !isRefundedOrRebooked(t) && t.type !== 'HOTEL' && t.type !== 'TICKET');
    const hotel = valid.filter(t => t.type === 'HOTEL' && !isRefundedOrRebooked(t));
    const ticket = valid.filter(t => t.type === 'TICKET' && !isRefundedOrRebooked(t));
    const transport = valid.filter(t => !isRefundedOrRebooked(t) && ['TRAIN','PLANE','CAR'].includes(t.type));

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
        totalDistanceKm: sumKm(transport),
        totalDurationMin: sumDur(transport),
        totalSpending: sumCost(valid),
        feeCount: refund.length,
        totalFee: sumCost(refund),
        hotelNights: hotel.reduce((s,t) => {
            if (!t.check_out_date) return s;
            const d1 = new Date(t.travel_date); const d2 = new Date(t.check_out_date);
            return s + Math.max(1, Math.round((d2 - d1)/86400000));
        }, 0),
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
    <div class="mb-5 flex items-center justify-between">
        <div>
            <h1 class="text-2xl font-bold text-gray-800">${meta ? `${meta.icon} ${meta.label}票根` : '🎫 票务记录'}</h1>
            <p class="text-gray-400 text-sm mt-1">${filtered.length} 条票务${typeFilter ? ` · 全部 ${tickets.length}` : ''}</p>
        </div>
        ${typeFilter ? `<a href="#/trip" class="text-sm text-blue-500 hover:underline">← 查看全部</a>` : ''}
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
    return `
    <div data-tid="${t.id}" class="trip-card bg-white rounded-xl border border-gray-100 hover:shadow-md transition p-4 cursor-pointer">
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
    view.innerHTML = `
    <div class="mb-5 flex items-center gap-3">
        <button onclick="location.hash='#/trip'" class="w-9 h-9 rounded-lg border border-gray-200 hover:bg-gray-50 text-gray-600">←</button>
        <h1 class="text-2xl font-bold text-gray-800">${meta.icon} ${meta.label}</h1>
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
    </div>`;
}

// ========== 统计首页 ==========
async function renderTripStats() {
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
        const isHotelOrTicket = type === 'HOTEL' || type === 'TICKET';
        const display = isHotelOrTicket ? `${t.count} ${type==='HOTEL'?'晚':'张'}` : `${formatKm(t.km)} km · ${t.validCount} 次`;
        return `<div class="flex items-center justify-between p-4 bg-gray-50 rounded-xl cursor-pointer hover:bg-gray-100 transition" onclick="location.hash='#/trip/type/${type}'">
            <div class="flex items-center gap-3">
                <div class="text-2xl">${meta.icon}</div>
                <div>
                    <div class="font-semibold text-gray-800">${meta.label}</div>
                    <div class="text-xs text-gray-500">¥${formatMoney(t.cost)}</div>
                </div>
            </div>
            <div class="text-sm text-gray-600">${display}</div>
            <div class="text-gray-300">›</div>
        </div>`;
    }).join('');

    view.innerHTML = `
    <div class="mb-5"><h1 class="text-2xl font-bold text-gray-800">📊 旅行统计</h1><p class="text-gray-400 text-sm mt-1">共 ${s.totalTickets} 条票务</p></div>

    <!-- 大卡：累计里程 + 历时 + 花费 -->
    <div class="bg-gradient-to-br from-amber-50 via-orange-50 to-rose-50 border border-amber-200 rounded-2xl p-6 mb-4 cursor-pointer hover:shadow-lg transition" onclick="location.hash='#/trip'">
        <div class="text-xs text-amber-700 font-medium">累计里程</div>
        <div class="text-4xl font-bold mt-1 text-gray-800">${formatKm(s.totalDistanceKm)} <span class="text-lg font-normal text-gray-500">公里</span></div>
        <div class="text-sm mt-1 text-gray-600">共 ${s.totalTrips} 段旅程${s.hotelNights ? ` · ${s.hotelNights} 晚酒店` : ''}</div>
        <div class="grid grid-cols-2 gap-4 mt-4 pt-4 border-t border-amber-200">
            <div><div class="text-xs text-amber-700">总历时</div><div class="text-xl font-semibold text-gray-800">${formatDuration(s.totalDurationMin)}</div></div>
            <div><div class="text-xs text-amber-700">总花费</div><div class="text-xl font-semibold text-gray-800">¥${formatMoney(s.totalSpending)}</div></div>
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
    <div class="mb-5 flex items-center gap-3">
        <button onclick="location.hash='#/trip/stats'" class="w-9 h-9 rounded-lg border border-gray-200 hover:bg-gray-50 text-gray-600">←</button>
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
        el.value = y; renderChartOnly(tickets, 'month', y, currentChartType());
    });
    $('#nextYear')?.addEventListener('click', () => {
        const el = $('#trendYear'); const y = parseInt(el.value) + 1;
        el.value = y; renderChartOnly(tickets, 'month', y, currentChartType());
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
        <div class="text-lg font-semibold text-gray-700">${selectedYear} 年</div>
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
    const valid = tickets.filter(t => !isRefundedOrRebooked(t) && !t.is_archived);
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
    const monthTop = Array.prototype.groupBy.call(valid, t => t.travel_date?.slice(5,7))
        .sort((a,b) => b.length - a.length)[0];
    if (monthTop && monthTop.length >= 2) out.push(['你最喜欢哪个月出行？', `${parseInt(monthTop[0])} 月（${monthTop.length} 次）`]);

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
        <div class="mb-5 flex items-center gap-3">
            <button onclick="location.hash='#/trip/stats'" class="w-9 h-9 rounded-lg border border-gray-200 hover:bg-gray-50 text-gray-600">←</button>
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
    <div class="mb-5 flex items-center gap-3">
        <button onclick="location.hash='#/trip/stats'" class="w-9 h-9 rounded-lg border border-gray-200 hover:bg-gray-50 text-gray-600">←</button>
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
async function renderTripCalendar() {
    const view = $('#view');
    const tickets = await api('GET','/api/trip/tickets').catch(() => []) || [];
    view.innerHTML = `
    <div class="mb-5"><h1 class="text-2xl font-bold text-gray-800">📅 行程日历</h1><p class="text-gray-400 text-sm mt-1">共 ${tickets.length} 条行程</p></div>
    <div class="bg-white rounded-xl border border-gray-100 p-4">${tripMonthGrid(tickets)}</div>
    <p class="text-xs text-gray-400 mt-3">当前显示最近一个有行程的月份，更多年份待后续支持</p>`;
}

function tripMonthGrid(tickets) {
    if (!tickets.length) return '<div class="text-center text-gray-400 py-10">暂无行程</div>';
    const dates = tickets.map(t => t.travel_date).filter(Boolean).sort();
    const year = dates[dates.length-1].slice(0,4)|0;
    const month = dates[dates.length-1].slice(5,7)|0 - 1;
    return tripMonthGridForYearMonth(tickets, year, month);
}
function tripMonthGridForYearMonth(tickets, year, month) {
    const first = new Date(year, month, 1);
    const daysInMonth = new Date(year, month+1, 0).getDate();
    const startDow = first.getDay();
    const byDay = {};
    tickets.forEach(t => { if (t.travel_date) byDay[t.travel_date] = (byDay[t.travel_date]||0)+1; });
    const wk = ['日','一','二','三','四','五','六'];
    let h = `<div class="flex items-center justify-between mb-2">
        <button class="w-8 h-8 rounded-lg border border-gray-200 hover:bg-gray-50" onclick="alert('翻月待续')">‹</button>
        <div class="text-sm font-semibold">${year} 年 ${month+1} 月</div>
        <button class="w-8 h-8 rounded-lg border border-gray-200 hover:bg-gray-50" onclick="alert('翻月待续')">›</button>
    </div>`;
    h += `<div class="grid grid-cols-7 text-center text-xs text-gray-400 mb-1">${wk.map(x=>`<div>${x}</div>`).join('')}</div>`;
    h += '<div class="grid grid-cols-7 gap-1">';
    for (let i=0;i<startDow;i++) h += '<div></div>';
    for (let d=1; d<=daysInMonth; d++) {
        const key = `${year}-${String(month+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
        const c = byDay[key] || 0;
        h += `<div class="aspect-square flex flex-col items-center justify-center rounded-lg ${c?'bg-blue-50 text-blue-700 font-semibold cursor-pointer hover:bg-blue-100':'text-gray-300'}"><div>${d}</div>${c?`<div class="text-[10px]">${c}</div>`:''}</div>`;
    }
    h += '</div>';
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
                (newData.diet?.length ?? 0) !== (oldD.diet?.length ?? 0)) {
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
    const [health, weather, tennisAll, dietAll, courts, tripAll] = await Promise.all([
        api('GET','/api/health').catch(() => null),
        api('GET','/api/weather').catch(() => null),
        api('GET','/api/tennis/records').catch(() => []),
        api('GET','/api/diet/records').catch(() => []),
        api('GET','/api/tennis/courts').catch(() => []),
        api('GET','/api/trip/tickets').catch(() => []),
    ]);
    return { health, weather, tennis: tennisAll, diet: dietAll, courts, trip: tripAll };
}

function renderDashboardInner({ health, weather, tennis: tennisAll, diet: dietAll, courts, trip: tripAll }) {

    const today = new Date();
    // 根据 offset 计算实际渲染的年月（允许翻到过去 24 个月 / 未来 24 个月）
    const todayMonth = today.getFullYear() * 12 + today.getMonth();
    const offsetMonth = Math.max(-24, Math.min(24, _tennisMonthOffset));
    const targetMonth = todayMonth + offsetMonth;
    const y = Math.floor(targetMonth / 12);
    const m = targetMonth % 12;
    const showingCurrentMonth = offsetMonth === 0;

    // === 卡片 1: 天气 ===
    const weatherHtml = renderWeatherCard(weather);

    // === 卡片 2: 网球月历 ===
    const tennisCards = renderTennisMonthCard(tennisAll, y, m, courts);

    // === 卡片 3: 最近饮食 ===
    const dietHtml = renderRecentDietCard(dietAll);

    // === 卡片 4: 服务器状态 ===
    const statusHtml = renderServerStatusCard(health, tennisAll, dietAll);

    // === 卡片 5: 旅行出行 ===
    const tripHtml = renderTripCard(tripAll);

    view.innerHTML = `
    <!-- 顶部欢迎 -->
    <div class="mb-6">
        <h1 class="text-2xl font-bold text-gray-800">🏠 仪表盘</h1>
        <p class="text-gray-400 text-sm mt-1">${new Date().toLocaleDateString('zh-CN', {weekday:'long', year:'numeric', month:'long', day:'numeric'})}</p>
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <!-- 左列 2 个 -->
        <div class="space-y-5 lg:col-span-2">
            ${weatherHtml}
            ${tennisCards}
        </div>
        <!-- 右列 3 个 -->
        <div class="space-y-5">
            ${tripHtml}
            ${dietHtml}
            ${statusHtml}
        </div>
    </div>

    <!-- 可扩展区域：未来新卡片加在这里 -->
    <div id="dashboard-extra" class="mt-5"></div>`;

    // 月历点击 → 跳到该天的约球记录（搜索日期关键词）
    $$('[data-day]').forEach(el => {
        el.onclick = () => {
            const d = el.dataset.day;
            if (!d) return;
            location.hash = '#/tennis';
            setTimeout(() => {
                const input = $('#searchInput');
                if (input) { input.value = `${y}-${String(m+1).padStart(2,'0')}-${d}`; input.dispatchEvent(new Event('input')); }
            }, 50);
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

// 天气卡片（Open-Meteo JSON）
function renderWeatherCard(w) {
    if (!w || !w.current || !w.daily || !w.daily.time?.length) {
        return `<div class="bg-white rounded-2xl border border-gray-100 p-5"><div class="text-gray-400 text-sm">🌤️ 天气暂不可用</div></div>`;
    }
    const cur = w.current;
    const ck = wmo(cur.weather_code);

    // daily 数组里，w.daily.time[0] 是昨天，中间的是今天，后面是未来
    const daily = w.daily.time.map((dateStr, i) => ({
        dateStr, date: new Date(dateStr + 'T00:00:00'),
        max: w.daily.temperature_2m_max[i], min: w.daily.temperature_2m_min[i],
        code: w.daily.weather_code[i]
    }));
    const weekDays = ['周日','周一','周二','周三','周四','周五','周六'];
    const todayKey = new Date().toISOString().slice(0,10);
    const forecastHtml = daily.map((d, i) => {
        const label = d.dateStr === todayKey ? '今天' : weekDays[d.date.getDay()];
        const w2 = wmo(d.code);
        const isToday = d.dateStr === todayKey;
        return `<div class="text-center px-1 py-2 rounded-lg ${isToday?'bg-blue-50 ring-1 ring-blue-200':'bg-gray-50'}">
            <div class="text-xs ${isToday?'text-blue-600 font-semibold':'text-gray-500'}">${label}</div>
            <div class="text-2xl my-1">${w2.icon}</div>
            <div class="text-xs text-gray-400 leading-tight">${w2.d}</div>
            <div class="text-sm font-semibold text-gray-800 mt-1">${Math.round(d.max)}°</div>
            <div class="text-xs text-gray-400">${Math.round(d.min)}°</div>
        </div>`;
    }).join('');

    return `
    <div class="bg-white rounded-2xl border border-gray-100 p-5">
        <div class="flex items-center justify-between mb-4">
            <div>
                <div class="text-xs text-gray-400">🌤️ 上海</div>
                <div class="flex items-baseline gap-3 mt-1">
                    <span class="text-5xl font-bold text-gray-800">${Math.round(cur.temperature_2m)}°</span>
                    <div>
                        <div class="text-sm text-gray-700 font-medium">${ck.icon} ${ck.d}</div>
                        <div class="text-xs text-gray-400 mt-0.5">体感 ${Math.round(cur.apparent_temperature)}° · 💨 ${Math.round(cur.wind_speed_10m)} km/h · 💧 ${cur.relative_humidity_2m}%</div>
                    </div>
                </div>
            </div>
        </div>
        <div class="grid grid-cols-6 gap-1.5">${forecastHtml}</div>
    </div>`;
}

// 网球月历卡片
function renderTennisMonthCard(records, year, month, courts) {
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
            return `<span class="${atCls} w-1.5 h-1.5 rounded-full inline-block mx-[2px]"></span>`;
        }).join('');
        cells += `
        <div data-day="${d}" class="h-11 rounded-md ${isToday?'ring-2 ring-blue-400 bg-blue-50':'hover:bg-gray-50'} cursor-pointer transition flex flex-col items-center justify-center relative">
            <span class="text-xs ${isToday?'text-blue-600 font-bold':'text-gray-600'}">${d}</span>
            ${list.length ? `<div class="mt-1 flex items-center">${eventsHtml}${list.length>maxDots?`<span class="text-[9px] text-gray-400 ml-0.5">+${list.length-maxDots}</span>`:''}</div>` : ''}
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
            return `<div class="flex items-start gap-2 text-sm py-1">
                <span class="text-base font-bold text-gray-800 w-14 shrink-0 tabular-nums">${rhhmm}</span>
                <span class="${atCls} text-[10px] px-1.5 py-0.5 rounded shrink-0">${r.appoint_type}</span>
                <span class="truncate text-gray-700 flex-1 min-w-0">${r.partner || '自由活动'}</span>
                <span class="truncate text-xs text-gray-400 shrink-0 max-w-[120px]">📍 ${venue.split(' · ')[0]}</span>
            </div>`;
        }).join('');
        return header + rows;
    }).join('') : `<div class="text-xs text-gray-400 py-2 text-center">暂无 upcoming 约球</div>`;

    return `
    <div class="bg-white rounded-2xl border border-gray-100 p-5">
        <div class="flex items-center justify-between mb-4">
            <div class="flex items-center gap-1">
                <button data-cal-prev class="w-7 h-7 flex items-center justify-center rounded-lg hover:bg-gray-100 text-gray-500 text-lg transition" title="上个月">‹</button>
                <h2 class="font-bold text-gray-800 flex items-center gap-2 px-1">🎾 ${year}年${month+1}月</h2>
                <button data-cal-next class="w-7 h-7 flex items-center justify-center rounded-lg hover:bg-gray-100 text-gray-500 text-lg transition" title="下个月">›</button>
                ${!showingCurrentMonth ? `<button data-cal-today class="ml-1 text-[11px] text-blue-500 hover:underline underline">回到今天</button>` : ''}
            </div>
            <a href="#/tennis" class="text-xs text-blue-500 hover:underline">全部记录 →</a>
        </div>
        <div class="grid grid-cols-7 gap-1 mb-2">
            ${dayNames.map(n => `<div class="text-center text-xs text-gray-400 py-1">${n}</div>`).join('')}
            ${cells}
        </div>
        <div class="mt-4 pt-3 border-t border-gray-100">
            <div class="text-xs text-gray-400 mb-2">📍 即将开始</div>
            ${upcomingHtml}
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
        if (!cur || (t.travel_date || '') > (cur.travel_date || '')) latestByType[t.type] = t;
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

    if (!hasAny) {
        return `
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="flex items-center justify-between mb-3">
                <h3 class="text-sm font-semibold text-gray-700 flex items-center gap-1.5">✈️ 最近出行</h3>
                <a href="#/trip" class="text-[11px] text-blue-500 hover:underline">我的旅行 →</a>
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
                summaryHtml = `<div class="mb-3 px-3 py-2 rounded-xl bg-gradient-to-r from-indigo-50 to-sky-50 flex items-center justify-between">
                    <div>
                        <div class="text-[10px] text-indigo-400 uppercase tracking-wide font-semibold">上次出行</div>
                        <div class="text-xs text-gray-500 mt-0.5">${newest.type === 'PLANE' ? '✈️' : newest.type === 'TRAIN' ? '🚄' : '🚗'} ${desc}</div>
                    </div>
                    <div class="text-right">
                        <div class="text-lg font-bold text-indigo-600 tabular-nums">${ago}<span class="text-[10px] font-normal ml-0.5">天前</span></div>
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
            <a href="#/trip" class="text-[11px] text-blue-500 hover:underline">全部票根 →</a>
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
                    if (diff < 0) { diffLabel = `${-diff} 天前`; diffCls = 'text-gray-500'; }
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
                            ${diffLabel ? `<div class="text-[11px] ${diffCls} font-semibold">${diffLabel}</div>` : ''}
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
        const meal = ({'早餐':'🌅','午餐':'☀️','晚餐':'🌙','加餐':'🍎','夜宵':'🌃'}[r.meal_type] || '🍽️');
        const title = r.title || (r.shop_name || '未命名');
        return `<a href="#/diet/detail/${r.id}" class="flex items-start gap-3 py-2 border-b border-gray-50 last:border-0 hover:bg-gray-50 rounded px-1 -mx-1 transition">
            <div class="text-xl">${meal}</div>
            <div class="flex-1 min-w-0">
                <div class="text-sm font-medium text-gray-800 truncate">${title}</div>
                <div class="text-xs text-gray-400 mt-0.5">${time}${r.meal_scene ? ' · '+r.meal_scene : ''}${r.shop_name && r.title !== r.shop_name ? ' · '+r.shop_name : ''}</div>
            </div>
        </a>`;
    }).join('');

    return `
    <div class="bg-white rounded-2xl border border-gray-100 p-5">
        <div class="flex items-center justify-between mb-3">
            <h2 class="font-bold text-gray-800 flex items-center gap-2">🥗 最近饮食</h2>
            <a href="#/diet" class="text-xs text-blue-500 hover:underline">全部 →</a>
        </div>
        ${listHtml}
    </div>`;
}

// 服务器状态卡片
function renderServerStatusCard(health, tennisRecords, dietRecords) {
    const tennisTotal = (tennisRecords || []).length;
    const tennisValid = (tennisRecords || []).filter(r => r.is_cancelled === 0).length;
    const dietTotal = (dietRecords || []).length;

    const now = new Date();
    const bootHtml = health?.status === 'ok'
        ? `<div class="flex items-center gap-2"><div class="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></div><span class="text-xs text-emerald-600">在线 v${health.version || '?'}</span></div>`
        : `<div class="flex items-center gap-2"><div class="w-2 h-2 rounded-full bg-red-400"></div><span class="text-xs text-red-600">离线</span></div>`;

    return `
    <div class="bg-white rounded-2xl border border-gray-100 p-5">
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
            <div class="text-center pt-2">
                <a href="#/tennis" class="inline-block text-xs text-blue-500 hover:underline">→ 进入约球记录</a>
                <span class="text-gray-300 mx-2">|</span>
                <a href="#/diet" class="inline-block text-xs text-blue-500 hover:underline">→ 进入饮食记录</a>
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
async function renderRecords() {
    const view = $('#view');
    const records = await api('GET','/api/diet/records');
    const tags = await api('GET','/api/diet/tags').catch(() => []);
    const tagColorMap = Object.fromEntries(tags.map(t => [t.name, t.colorHex]));

    // 按日期分组
    const groups = {};
    records.forEach(r => {
        const d = fmtDate(r.timestamp);
        (groups[d] = groups[d] || []).push(r);
    });
    const dates = Object.keys(groups).sort((a,b) => b.localeCompare(a));

    view.innerHTML = `
    <div class="flex items-center justify-between mb-6">
        <div>
            <h1 class="text-2xl font-bold">📋 饮食记录</h1>
            <p class="text-gray-500 text-sm mt-1">共 ${records.length} 条记录</p>
        </div>
        <a href="#/diet/new" class="px-4 py-2 bg-primary text-white rounded-lg hover:opacity-90 font-medium">+ 新增记录</a>
    </div>
    ${dates.map(d => `
        <div class="mb-6">
            <div class="text-sm font-semibold text-gray-400 mb-2 px-1">${d}</div>
            <div class="space-y-2">
                ${groups[d].map(r => recordCard(r, tagColorMap)).join('')}
            </div>
        </div>
    `).join('') || '<div class="text-center text-gray-400 py-20">暂无记录，去手机 App 添加一条吧</div>'}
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
                    <span class="badge" style="background:${sceneColor}20;color:${sceneColor}">${r.mealScene||''}</span>
                </div>
                <div class="font-medium">${r.title || '(无标题)'}</div>
                ${shopLine ? `<div class="text-sm text-gray-500 mt-0.5">${shopLine}</div>` : ''}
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

// 标签 badge：和手机端一致（圆角、半透明底色、同色描边）
function tagPill(name, colorMap) {
    const c = colorMap?.[name] || '#9CA3AF';
    return `<span class="text-xs font-medium rounded-md px-2 py-0.5"
        style="background:${c}20;color:${c};border:1px solid ${c}40">${name}</span>`;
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
    <div class="mb-4 flex items-center gap-2">
        <a href="#/diet" class="text-gray-400 hover:text-gray-600">← 返回列表</a>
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
    let r = null;
    if (isEdit) r = await api('GET','/api/diet/records/'+id);
    // 图片路径列表（保留旧值或从编辑记录读取）
    const imagePaths = String(r?.imageUris || '').split('\n').filter(s=>s.trim());
    const videoPaths = String(r?.videoUris || '').split('\n').filter(s=>s.trim());

    view.innerHTML = `
    <div class="mb-4 flex items-center gap-2">
        <a href="#/diet" class="text-gray-400 hover:text-gray-600">← 返回列表</a>
    </div>
    <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 max-w-2xl">
        <h1 class="text-xl font-bold mb-5">${isEdit?'编辑':'新增'}饮食记录</h1>

        <div class="space-y-4">
            <div>
                <label class="text-xs text-gray-500">标题</label>
                <input id="f_title" value="${(r?.title||'').replace(/"/g,'&quot;')}" class="w-full mt-1 px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-primary" placeholder="例如：肯德基午餐">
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
            <div>
                <label class="text-xs text-gray-500">商家名称（可选）</label>
                <input id="f_shopName" value="${(r?.shopName||'').replace(/"/g,'&quot;')}" class="w-full mt-1 px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-primary" placeholder="例如：肯德基 · 朝阳店">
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

            <div>
                <label class="text-xs text-gray-500">标签（换行分隔）</label>
                <textarea id="f_tags" rows="2" class="w-full mt-1 px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-primary" placeholder="高蛋白&#10;低碳水">${r?.tags||''}</textarea>
            </div>
            <div>
                <label class="text-xs text-gray-500">描述</label>
                <textarea id="f_desc" rows="3" class="w-full mt-1 px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-primary" placeholder="今天吃了...">${r?.description||''}</textarea>
            </div>
            <div>
                <label class="text-xs text-gray-500">备注</label>
                <textarea id="f_notes" rows="2" class="w-full mt-1 px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-primary">${r?.notes||''}</textarea>
            </div>

            <div class="flex gap-2 pt-3">
                <button id="f_save" class="px-5 py-2 bg-primary text-white rounded-lg hover:opacity-90 font-medium">保存</button>
                <a href="#/diet" class="px-5 py-2 border rounded-lg text-gray-600 hover:bg-gray-50">取消</a>
            </div>
        </div>
    </div>`;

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
        const body = {
            id: isEdit ? parseInt(id) : Date.now(),
            timestamp: r?.timestamp || Date.now(),
            title, mealType: $('#f_mealType').value, mealScene: $('#f_mealScene').value,
            shopName: $('#f_shopName').value.trim(),
            tags: $('#f_tags').value.trim(),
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
    <div class="flex items-center justify-between mb-6">
        <h1 class="text-2xl font-bold">🏪 商家管理</h1>
        <button id="_addShop" class="px-4 py-2 bg-primary text-white rounded-lg hover:opacity-90">+ 新增商家</button>
    </div>
    <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
        ${shops.length === 0 ? '<div class="text-center text-gray-400 py-10">暂无商家</div>' : `
        <div class="space-y-3">
            ${shops.map(s => `
            <div class="shop-card flex items-center gap-3 p-3 border border-gray-100 rounded-xl hover:border-emerald-300 transition" data-id="${s.id}">
                ${imageThumbHtml(s.imageUris||'', 'shrink-0', 56)}
                <div class="flex-1 min-w-0">
                    <div class="font-medium text-gray-800">${s.name}${s.branch ? ` · <span class="text-gray-400 text-sm">${s.branch}</span>` : ''}</div>
                    <div class="text-xs text-gray-500 mt-0.5 flex items-center gap-2">
                        <span class="badge bg-primary/10 text-primary">去过 ${s.visitCount} 次</span>
                        ${s.address ? `<span class="text-gray-400 truncate">📍 ${s.address}</span>` : ''}
                    </div>
                </div>
                <div class="flex gap-1 opacity-0 hover:opacity-100 transition">
                    <button data-sedit="${s.id}" class="text-gray-400 hover:text-emerald-500 p-1" title="编辑">✏️</button>
                    <button data-sdel="${s.id}" class="text-gray-400 hover:text-red-500 p-1" title="删除">🗑️</button>
                </div>
            </div>`).join('')}
        </div>`}
    </div>`;
    $('#_addShop').onclick = () => openShopForm(null, renderShops);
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
function mediaUrl(path) {
    if (!path) return '';
    return `/api/media/stored/${path}`;
}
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

async function renderIngredients() {
    const view = $('#view');
    const [ingredients, purchases] = await Promise.all([
        api('GET','/api/diet/ingredients').catch(() => []),
        api('GET','/api/diet/purchases').catch(() => []),
    ]);
    view.innerHTML = `
    <div class="mb-5 flex items-center justify-between">
        <div>
            <h1 class="text-2xl font-bold text-gray-800">🥬 食材管理</h1>
            <p class="text-sm text-gray-500 mt-1">食材库 · 采购记录（${ingredients.length} 种食材 · ${purchases.length} 条购买）</p>
        </div>
        <button id="add-ingredient-btn" class="px-4 py-2 bg-emerald-500 text-white rounded-lg hover:bg-emerald-600 text-sm font-medium">+ 新增食材</button>
    </div>

    <!-- Tab 切换 -->
    <div class="flex gap-1 mb-4 bg-gray-100 p-1 rounded-lg w-fit">
        <button id="tab-ing" class="tab-btn px-4 py-1.5 rounded-md text-sm font-medium bg-white text-emerald-600 shadow-sm">食材库</button>
        <button id="tab-pur" class="tab-btn px-4 py-1.5 rounded-md text-sm font-medium text-gray-500 hover:text-gray-700">采购记录</button>
    </div>

    <div id="pane-ing">
        ${ingredients.length ? `
        <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
            ${groupBy(ingredients, 'category').map(([cat, list]) => `
            <div class="col-span-full">
                <h3 class="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2 mt-2">${cat} · ${list.length}</h3>
            </div>
            ${list.map(ing => `
            <div class="ing-card bg-white rounded-xl border border-gray-100 p-3 hover:border-emerald-300 transition flex gap-3" data-id="${ing.id}">
                ${imageThumbHtml(ing.imageUris||'', 'shrink-0', 60)}
                <div class="flex-1 min-w-0">
                    <div class="flex items-start justify-between">
                        <div class="font-medium text-gray-800 truncate">${ing.name}</div>
                        <div class="flex gap-1 opacity-0 hover:opacity-100 transition">
                            <button class="ing-edit-btn text-gray-400 hover:text-emerald-500 p-1" title="编辑">✏️</button>
                            <button class="ing-del-btn text-gray-400 hover:text-red-500 p-1" title="删除">🗑️</button>
                        </div>
                    </div>
                    <div class="text-xs text-gray-400 mt-0.5">默认 ${ing.defaultUnit}</div>
                    ${ing.note ? `<div class="text-xs text-gray-500 mt-1 line-clamp-2">${ing.note}</div>` : ''}
                </div>
            </div>
            `).join('')}
            `).join('')}
        </div>
        ` : '<div class="text-center text-gray-400 py-16">还没有食材，点右上角 + 新增吧</div>'}
    </div>

    <div id="pane-pur" hidden>
        <div class="mb-3 flex justify-end">
            <button id="add-pur-btn" class="px-4 py-2 bg-emerald-500 text-white rounded-lg hover:bg-emerald-600 text-sm font-medium">+ 新增采购</button>
        </div>
        ${purchases.length ? `
        <div class="space-y-2">
            ${purchases.map(p => {
                const d = new Date(p.purchaseDate);
                const dateStr = d.toLocaleDateString('zh-CN', {month:'2-digit',day:'2-digit'});
                const weekday = ['日','一','二','三','四','五','六'][d.getDay()];
                return `
                <div class="pur-card bg-white rounded-xl border border-gray-100 p-4 flex items-center gap-3 hover:border-emerald-300 transition" data-id="${p.id}">
                    ${imageThumbHtml(p.imageUris||'', 'shrink-0', 50)}
                    <div class="shrink-0 w-14 text-center">
                        <div class="text-lg font-bold text-gray-700">${dateStr}</div>
                        <div class="text-xs text-gray-400">周${weekday}</div>
                    </div>
                    <div class="flex-1 min-w-0">
                        <div class="font-medium text-gray-800 truncate">${p.ingredientName}</div>
                        <div class="text-xs text-gray-500 mt-0.5">
                            ${p.quantity} ${p.unit}
                            ${p.pricePerUnit > 0 ? ` · ¥${p.pricePerUnit}/${p.unit}` : ''}
                            ${p.place ? ` · ${p.place}` : ''}
                        </div>
                        ${p.note ? `<div class="text-xs text-gray-400 mt-1 truncate">${p.note}</div>` : ''}
                    </div>
                    <div class="shrink-0 text-right">
                        <div class="font-bold text-emerald-600">¥${Number(p.totalPrice).toFixed(2)}</div>
                        ${p.expiresDate ? `<div class="text-xs text-amber-500 mt-0.5">保质期 ${new Date(p.expiresDate).toLocaleDateString('zh-CN')}</div>` : ''}
                    </div>
                    <div class="flex gap-1 opacity-0 hover:opacity-100 transition">
                        <button class="pur-edit-btn text-gray-400 hover:text-emerald-500 p-1" title="编辑">✏️</button>
                        <button class="pur-del-btn text-gray-400 hover:text-red-500 p-1" title="删除">🗑️</button>
                    </div>
                </div>`;
            }).join('')}
        </div>
        ` : '<div class="text-center text-gray-400 py-16">还没有采购记录</div>'}
    </div>`;

    // Tab 切换
    $('#tab-ing').onclick = () => {
        $('#pane-ing').hidden = false; $('#pane-pur').hidden = true;
        $('#tab-ing').className = 'tab-btn px-4 py-1.5 rounded-md text-sm font-medium bg-white text-emerald-600 shadow-sm';
        $('#tab-pur').className = 'tab-btn px-4 py-1.5 rounded-md text-sm font-medium text-gray-500 hover:text-gray-700';
    };
    $('#tab-pur').onclick = () => {
        $('#pane-ing').hidden = true; $('#pane-pur').hidden = false;
        $('#tab-pur').className = 'tab-btn px-4 py-1.5 rounded-md text-sm font-medium bg-white text-emerald-600 shadow-sm';
        $('#tab-ing').className = 'tab-btn px-4 py-1.5 rounded-md text-sm font-medium text-gray-500 hover:text-gray-700';
    };

    // 食材 CRUD
    $('#add-ingredient-btn').onclick = () => openIngredientForm(null, ingredients);
    $$('.ing-edit-btn').forEach(b => b.onclick = async () => {
        const id = b.closest('.ing-card').dataset.id;
        openIngredientForm(ingredients.find(i => String(i.id) === id), ingredients);
    });
    $$('.ing-del-btn').forEach(b => b.onclick = async () => {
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

// ========== 食材表单 ==========
function openIngredientForm(existing, allIngredients) {
    const isEdit = !!existing;
    const i = existing || { name:'', category:'其他', defaultUnit:'g', note:'', imageUris:'' };
    const imagePaths = String(i.imageUris || '').split('\n').filter(s=>s.trim());
    const root = $('#modalRoot');
    root.innerHTML = `
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" id="_if">
        <div class="bg-white rounded-2xl w-full max-w-md p-5">
            <h3 class="text-lg font-bold mb-4">${isEdit ? '编辑食材' : '新增食材'}</h3>
            <div class="space-y-3">
                <div>
                    <label class="text-xs text-gray-500">名称 *</label>
                    <input id="_if_name" value="${i.name}" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm focus:border-emerald-500 focus:outline-none" placeholder="如：五花肉">
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="text-xs text-gray-500">分类</label>
                        <select id="_if_cat" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm">
                            ${INGREDIENT_CATEGORIES.map(c => `<option ${c===i.category?'selected':''}>${c}</option>`).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="text-xs text-gray-500">默认单位</label>
                        <select id="_if_unit" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm">
                            ${INGREDIENT_UNITS.map(u => `<option ${u===i.defaultUnit?'selected':''}>${u}</option>`).join('')}
                        </select>
                    </div>
                </div>
                <div>
                    <label class="text-xs text-gray-500">备注</label>
                    <input id="_if_note" value="${i.note||''}" class="w-full mt-1 px-3 py-2 border rounded-lg text-sm" placeholder="可选">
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
        const body = {
            id: isEdit ? i.id : undefined,
            name,
            category: $('#_if_cat').value,
            defaultUnit: $('#_if_unit').value,
            note: $('#_if_note').value,
            imageUris: imagePaths.join('\n'),
        };
        const url = isEdit ? `/api/diet/ingredients/${i.id}` : '/api/diet/ingredients';
        await api(isEdit ? 'PUT' : 'POST', url, body);
        close(); renderIngredients();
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
        close(); renderIngredients();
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

// 约球记录列表（按日期分组 + 搜索 + 筛选）
async function renderTennisRecords() {
    const view = $('#view');
    const records = await api('GET','/api/tennis/records').catch(() => []);
    const courts = await api('GET','/api/tennis/courts').catch(() => []);
    const courtMap = Object.fromEntries(courts.map(c => [c.id, c.name]));

    // 状态持久化
    const state = window.__tennisRecordsState || (window.__tennisRecordsState = {
        keyword: '',           // 搜索关键词
        appoint_type: '全部',  // 全部 / 约球 / 陪练
        showCancelled: false,
    });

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

    view.innerHTML = `
    <div class="mb-6">
        <div class="flex items-center justify-between mb-4">
            <div>
                <h1 class="text-2xl font-bold">🎾 约球记录</h1>
                <div class="text-sm text-gray-500 mt-1">
                    ${displayRecs.length} / ${activeRecs.length} 场活跃${cancelledCount > 0 ? ` · <span class="text-gray-400">已取消 ${cancelledCount} 场</span>` : ''}
                </div>
            </div>
        </div>

        <!-- 筛选工具栏 -->
        <div class="bg-white rounded-xl border border-gray-100 p-4">
            <div class="flex flex-wrap gap-4 items-end">
                <!-- 搜索框 -->
                <div class="flex-1 min-w-[260px]">
                    <div class="text-xs text-gray-500 mb-1.5">搜索</div>
                    <div class="relative">
                        <span class="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400">🔍</span>
                        <input id="recSearch" type="text" value="${state.keyword}" placeholder="搜索球友、场地、备注、比分..."
                            class="w-full pl-9 pr-9 py-2 border border-gray-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-gray-200">
                        ${state.keyword ? '<button id="recClear" class="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-gray-200 hover:bg-gray-300 text-gray-500 text-xs flex items-center justify-center transition">✕</button>' : ''}
                    </div>
                </div>
                <!-- 类型筛选 -->
                <div>
                    <div class="text-xs text-gray-500 mb-1.5">类型</div>
                    <select id="recType" class="px-3 py-2 border border-gray-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-gray-200 min-w-[100px]">
                        ${typeOptions.map(t => `<option value="${t}" ${state.appoint_type === t ? 'selected' : ''}>${t}</option>`).join('')}
                    </select>
                </div>
                <!-- 显示已取消 -->
                ${cancelledCount > 0 ? `
                <label class="flex items-center gap-2 text-sm text-gray-600 cursor-pointer select-none pb-1">
                    <input type="checkbox" id="toggleCancelled" ${state.showCancelled ? 'checked' : ''} class="rounded border-gray-300">
                    包含已取消
                </label>` : ''}
                <!-- 重置 -->
                ${(state.keyword || state.appoint_type !== '全部' || state.showCancelled) ? `
                <button id="recReset" class="text-sm text-gray-400 hover:text-gray-600 transition pb-1">
                    清除筛选
                </button>` : ''}
            </div>
        </div>
    </div>

    ${displayRecs.length === 0 ? `
    <div class="text-center text-gray-400 py-20">
        <div class="text-5xl mb-3">🎾</div>
        <div>${kw || state.appoint_type !== '全部' ? '没有匹配的约球记录' : '暂无约球记录'}</div>
        ${kw || state.appoint_type !== '全部' ? '<button id="recReset2" class="mt-3 text-sm text-gray-500 hover:text-gray-700 underline">清除筛选条件</button>' : ''}
    </div>` : sortedDates.map(date => `
    <div class="mb-6">
        <div class="text-sm font-semibold text-gray-500 mb-3">${date} <span class="text-gray-300 font-normal">· ${groups[date].length}场</span></div>
        <div class="space-y-2">
            ${groups[date].map(r => tennisRecordCard(r, courtMap)).join('')}
        </div>
    </div>`).join('')}`;

    // 绑定点击
    $$('[data-trid]').forEach(a => a.onclick = e => {
        e.preventDefault();
        location.hash = '#/tennis/detail/' + a.dataset.trid;
    });

    // 搜索框（实时 + 回车）
    const searchInput = $('#recSearch');
    if (searchInput) {
        let debounce;
        searchInput.addEventListener('input', e => {
            clearTimeout(debounce);
            debounce = setTimeout(() => {
                state.keyword = e.target.value;
                renderTennisRecords();
            }, 250);
        });
        searchInput.addEventListener('keydown', e => {
            if (e.key === 'Enter') {
                clearTimeout(debounce);
                state.keyword = e.target.value;
                renderTennisRecords();
            }
        });
    }

    // 清除搜索
    const clearBtn = $('#recClear');
    if (clearBtn) clearBtn.onclick = () => {
        state.keyword = '';
        renderTennisRecords();
    };

    // 类型筛选
    const typeSel = $('#recType');
    if (typeSel) typeSel.onchange = e => {
        state.appoint_type = e.target.value;
        renderTennisRecords();
    };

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
        state.showCancelled = false;
        renderTennisRecords();
    };
    ['recReset', 'recReset2'].forEach(id => {
        const b = $('#' + id);
        if (b) b.onclick = doReset;
    });
}

function tennisRecordCard(r, courtMap) {
    const t = new Date(r.timestamp);
    const timeStr = String(t.getHours()).padStart(2,'0')+':'+String(t.getMinutes()).padStart(2,'0');
    const courtName = r.court_name_custom || courtMap[r.court_id] || '未知球场';
    // 约球类型（appoint_type）badge：陪练=琥珀 约球=翠绿
    const atCls = r.appoint_type === '陪练'
        ? 'bg-amber-50 text-amber-600'
        : 'bg-emerald-50 text-emerald-600';
    const atBadge = r.appoint_type ? `<span class="text-xs rounded px-1.5 py-0.5 ${atCls}">${r.appoint_type}</span>` : '';
    const score = r.score || '';
    // 费用：按折扣后显示，如有折扣标原价划线
    const rawFee = r.fee || 0;
    const disc = r.discount_percentage;
    const finalFee = disc && disc < 100 ? Math.round(rawFee * disc / 100) : rawFee;
    const fee = rawFee > 0 ? (disc && disc < 100
        ? `<span class="text-gray-400 line-through text-xs">¥${rawFee}</span> ¥${finalFee}`
        : `¥${rawFee}`) : '';
    const scoreParts = score.split(',').map(s => s.trim()).filter(s => s.includes('-'));
    const scoreDisplay = scoreParts.length ? scoreParts.join(' · ') : '';
    const cancelled = r.is_cancelled;
    const cardCls = cancelled ? 'bg-gray-50 text-gray-400' : 'bg-white hover:shadow-sm';

    return `
    <a href="#" data-trid="${r.id}" class="block ${cardCls} rounded-xl border border-gray-100 p-4 transition cursor-pointer">
        <div class="flex items-start gap-3">
            <div class="flex flex-col items-center text-xs ${cancelled ? 'text-gray-300' : 'text-gray-400'} w-12 shrink-0">
                <div class="text-2xl leading-none">${cancelled ? '🚫' : '🎾'}</div>
                <div class="mt-1">${timeStr}</div>
            </div>
            <div class="flex-1 min-w-0 ${cancelled ? 'opacity-60' : ''}">
                <div class="flex items-center gap-2 mb-1">
                    ${atBadge}
                    <span class="text-sm font-medium truncate ${cancelled ? 'line-through text-gray-400' : 'text-gray-700'}">${r.partner || courtName + ' 约球'}</span>
                    ${cancelled ? '<span class="text-xs bg-red-50 text-red-500 px-1.5 rounded">已取消</span>' : ''}
                </div>
                <div class="text-sm ${cancelled ? 'text-gray-400' : 'text-gray-500'} truncate">
                    🏟️ ${courtName} ${r.duration_minutes ? `· ${r.duration_minutes}分钟` : ''} ${fee ? `· ${fee}` : ''}
                </div>
                ${scoreDisplay ? `<div class="text-sm font-mono mt-1.5 ${cancelled ? 'text-gray-400' : 'text-gray-700'}">${scoreDisplay}</div>` : ''}
                ${r.notes ? `<div class="text-xs mt-1 line-clamp-1 ${cancelled ? 'text-gray-300' : 'text-gray-400'}">${r.notes}</div>` : ''}
            </div>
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
    const scoreParts = (r.score||'').split(',').map(s => s.trim()).filter(s => s.includes('-'));

    view.innerHTML = `
    <div class="mb-4"><a href="#/tennis" class="text-gray-400 hover:text-gray-600 text-sm">← 返回列表</a></div>
    <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
        <div class="flex items-center gap-3 mb-4">
            <div class="text-4xl">🎾</div>
            <div>
                <h1 class="text-xl font-bold">${r.partner || courtName}</h1>
                <div class="text-sm text-gray-500">${timeStr}</div>
            </div>
        </div>

        <div class="grid grid-cols-2 gap-3 mb-5 text-sm">
            <div class="bg-gray-50 rounded-lg p-3"><div class="text-gray-400 text-xs mb-1">场地</div><div>${courtName}</div></div>
            <div class="bg-gray-50 rounded-lg p-3"><div class="text-gray-400 text-xs mb-1">类型</div><div>${r.type || '-'}</div></div>
            <div class="bg-gray-50 rounded-lg p-3"><div class="text-gray-400 text-xs mb-1">时长</div><div>${r.duration_minutes || 0} 分钟</div></div>
            <div class="bg-gray-50 rounded-lg p-3"><div class="text-gray-400 text-xs mb-1">费用</div><div>${(() => { const f = r.fee||0; const d = r.discount_percentage; const fin = d && d<100 ? Math.round(f*d/100):f; return d && d<100 ? `<span class="text-gray-400 line-through text-xs">¥${f}</span> ¥${fin}` : `¥${fin}`; })()}</div></div>
            ${r.appoint_type ? `<div class="bg-gray-50 rounded-lg p-3"><div class="text-gray-400 text-xs mb-1">约球类型</div><div>${r.appoint_type}</div></div>` : ''}
            ${r.match_result ? `<div class="bg-gray-50 rounded-lg p-3"><div class="text-gray-400 text-xs mb-1">约球结果</div><div>${r.match_result}</div></div>` : ''}
        </div>

        ${scoreParts.length ? `
        <div class="mb-5">
            <div class="text-xs text-gray-400 mb-1">比分</div>
            <div class="text-sm font-mono bg-gray-50 rounded-lg p-3">${scoreParts.join('  ')}</div>
        </div>` : ''}

        ${imgs.length ? `
        <div class="mb-5">
            <div class="text-xs text-gray-400 mb-2">图片</div>
            <div class="grid grid-cols-3 md:grid-cols-4 gap-2">
                ${imgs.map((p,i) => {
                    const url = '/api/media/stored/' + p;
                    return `<img src="${url}" class="w-full aspect-square object-cover rounded-lg border border-gray-100" style="cursor:pointer" data-pv="${i}">`;
                }).join('')}
            </div>
        </div>` : ''}

        ${r.notes ? `<div class="mb-4"><div class="text-xs text-gray-400 mb-1">备注</div><div class="bg-gray-50 rounded-lg p-3 text-sm whitespace-pre-wrap">${r.notes}</div></div>` : ''}
    </div>`;

    // 图片预览
    if (imgs.length) {
        $$('[data-pv]').forEach(img => img.onclick = () => openImagePreview(imgs, parseInt(img.dataset.pv)));
    }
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
        if (g === 'hot') return { bg: 'bg-gradient-to-br from-amber-400 to-orange-500', text: 'text-white', ring: 'ring-amber-200', size: 'text-base font-semibold', emoji: '🔥' };
        if (g === 'warm') return { bg: 'bg-gradient-to-br from-emerald-400 to-teal-500', text: 'text-white', ring: 'ring-emerald-200', size: 'text-sm font-medium', emoji: '✨' };
        return { bg: 'bg-gradient-to-br from-sky-100 to-sky-200', text: 'text-sky-700', ring: 'ring-sky-200', size: 'text-sm', emoji: '🏷️' };
    };

    // 标签云按钮
    const cloudHtml = tags.map(t => {
        const s = tagStyle(t.count);
        const badgeCls = s.text === 'text-white' ? 'text-white/90' : 'text-sky-600';
        return `<button data-tname="${t.name}"
            class="group flex items-center gap-2 px-4 py-2.5 rounded-2xl ${s.bg} ${s.text} ${s.size} ring-1 ring-offset-1 ${s.ring} hover:shadow-lg hover:-translate-y-0.5 active:translate-y-0 transition-all duration-200">
            <span class="opacity-70 group-hover:opacity-100 transition">${s.emoji}</span>
            <span>${t.name}</span>
            <span class="px-1.5 py-0.5 rounded-full bg-black/10 ${badgeCls} text-xs font-bold leading-none">${t.count}</span>
        </button>`;
    }).join('');

    // 统计表行
    const statsHtml = tags.map((t, i) => {
        const pct = Math.round(t.count / maxCount * 100);
        return `<div class="flex items-center gap-4 px-4 py-2.5 hover:bg-gray-50 transition cursor-pointer" data-tname2="${t.name}">
            <div class="w-8 text-xs text-gray-400 shrink-0">#${i + 1}</div>
            <div class="w-24 text-sm font-medium text-gray-700">${t.name}</div>
            <div class="flex-1 h-2 bg-gray-100 rounded-full overflow-hidden">
                <div class="h-full bg-gradient-to-r from-sky-400 to-indigo-500 rounded-full transition-all" style="width:${pct}%"></div>
            </div>
            <div class="w-16 text-right text-sm text-gray-500 shrink-0">${t.count} 场</div>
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
    <div class="mb-6">
        <h1 class="text-2xl font-bold mb-1">🏷️ 标签管理</h1>
        <div class="text-sm text-gray-500">
            从 <span class="font-semibold text-gray-700">${activeCount}</span> 场约球记录自动聚合
            · 共 <span class="font-semibold text-gray-700">${tags.length}</span> 个标签
        </div>
    </div>
    ` + (tags.length === 0 ? emptyHtml : `
    <div class="flex items-center gap-4 mb-5 text-xs text-gray-500">
        <span class="flex items-center gap-1"><span class="inline-block w-3 h-3 rounded bg-gradient-to-br from-amber-400 to-orange-500"></span>高频使用</span>
        <span class="flex items-center gap-1"><span class="inline-block w-3 h-3 rounded bg-gradient-to-br from-emerald-400 to-teal-500"></span>中频</span>
        <span class="flex items-center gap-1"><span class="inline-block w-3 h-3 rounded bg-gradient-to-br from-sky-100 to-sky-200"></span>低频</span>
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

    // 绑定点击 → 跳转到约球记录并自动搜索该标签
    const goSearch = name => {
        window.__tennisRecordsState = window.__tennisRecordsState || {};
        window.__tennisRecordsState.keyword = name;
        location.hash = '#/tennis';
    };
    $$('[data-tname]').forEach(b => b.onclick = () => goSearch(b.dataset.tname));
    $$('[data-tname2]').forEach(b => b.onclick = () => goSearch(b.dataset.tname2));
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
            coverHtml = `<img src="${mediaUrl(imgFiles[0])}" class="w-full h-full object-cover">`;
        } else if (hasVideo) {
            coverHtml = `<video src="${mediaUrl(vidFiles[0])}" preload="metadata" muted class="w-full h-full object-cover pointer-events-none"></video>`;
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
        topCover = `<img src="${mediaUrl(imgFiles[0])}" class="w-full h-64 object-cover">`;
    } else if (vidFiles.length) {
        topCover = `<video src="${mediaUrl(vidFiles[0])}" preload="metadata" muted class="w-full h-64 object-cover pointer-events-none"></video>`;
    }

    // 视频播放器区
    const videosHtml = vidFiles.length ? vidFiles.map(p => {
        const u = mediaUrl(p);
        return `<div class="bg-black rounded-xl overflow-hidden"><video src="${u}" controls preload="metadata" class="w-full max-h-[480px] bg-black"></video></div>`;
    }).join('') : '';

    // 图片画廊
    const imgsHtml = imgFiles.length ? `<div class="grid grid-cols-2 sm:grid-cols-3 gap-2">${imgFiles.map(p => {
        const u = mediaUrl(p);
        return `<img src="${u}" class="w-full rounded-xl hover:opacity-90 cursor-pointer" onclick="window.open('${u}','_blank')">`;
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
        ${topCover || '<div class="h-32 bg-gradient-to-r from-blue-400 to-purple-400"></div>'}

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
}

// ========== 网球照片 ==========
async function renderTennisPhotos() {
    const view = $('#view');
    const photos = await api('GET','/api/tennis/photos').catch(() => []) || [];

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
    </div>
    <div class="columns-2 sm:columns-3 lg:columns-4 gap-3 space-y-3" id="photoGrid">
        ${photos.map((p, i) => {
            const url = mediaUrl(p.path);
            return `
            <div class="break-inside-avoid bg-white rounded-xl overflow-hidden border border-gray-100 hover:shadow-md transition cursor-pointer group" data-pidx="${i}">
                <img src="${url}" class="w-full block" loading="lazy" onerror="this.parentElement.style.display='none'">
                <div class="p-2 bg-gray-50 text-xs">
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
    </div>
    ${months.map(m => `
        <div class="mb-4">
            <div class="text-xs font-semibold text-gray-500 mb-2 flex items-center gap-2">
                <span class="w-1 h-4 bg-gradient-to-b from-orange-400 to-amber-500 rounded"></span>
                ${m.replace('-',' 年 ')} 月
                <span class="text-gray-400 font-normal">· ${byMonth[m].length} 张</span>
            </div>
            <div class="columns-2 sm:columns-3 lg:columns-4 gap-3 space-y-3">
                ${byMonth[m].map((p, i) => {
                    const url = mediaUrl(p.path);
                    const globalIdx = photos.indexOf(p);
                    return `
                    <div class="break-inside-avoid bg-white rounded-xl overflow-hidden border border-gray-100 hover:shadow-md transition cursor-pointer group" data-pidx="${globalIdx}">
                        <img src="${url}" class="w-full block" loading="lazy" onerror="this.parentElement.style.display='none'">
                        <div class="p-2 bg-gray-50 text-xs">
                            ${p.meal_type ? `<span class="mr-1">${mealIcon(p.meal_type)}</span>` : ''}
                            ${p.caption ? `<span class="text-gray-700">${p.caption}</span>` : ''}
                            ${p.timestamp ? `<div class="text-gray-400 mt-1">${fmtDate(p.timestamp)}</div>` : ''}
                        </div>
                    </div>`;
                }).join('')}
            </div>
        </div>
    `).join('')}
    <!-- 灯箱 -->
    <div id="dietLightbox" class="fixed inset-0 bg-black/90 z-50 hidden items-center justify-center p-4" onclick="this.classList.add('hidden'); this.classList.remove('flex')">
        <img id="dietLightboxImg" class="max-w-full max-h-full object-contain">
        <button class="absolute top-4 right-4 text-white text-2xl bg-black/50 w-10 h-10 rounded-full" onclick="this.closest('#dietLightbox').classList.add('hidden'); this.closest('#dietLightbox').classList.remove('flex')">✕</button>
    </div>`;

    // 点击图片灯箱
    const lb = $('#dietLightbox');
    const lbImg = $('#dietLightboxImg');
    $$('[data-pidx]').forEach(el => {
        el.onclick = () => {
            const p = photos[+el.dataset.pidx];
            lbImg.src = mediaUrl(p.path);
            lb.classList.remove('hidden');
            lb.classList.add('flex');
        };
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

// 场地管理
async function renderTennisCourts() {
    const view = $('#view');
    const courts = await api('GET','/api/tennis/courts').catch(() => []);
    view.innerHTML = `
    <div class="flex items-center justify-between mb-6">
        <h1 class="text-2xl font-bold">🏟️ 场地管理</h1>
    </div>
    ${courts.length === 0 ? '<div class="text-center text-gray-400 py-20">暂无场地</div>' : `
    <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
        ${courts.map(c => `
        <div class="bg-white rounded-xl border border-gray-100 p-4 hover:shadow-sm transition">
            <div class="flex items-start gap-3">
                <div class="text-2xl">🎾</div>
                <div class="flex-1 min-w-0">
                    <div class="font-medium">${c.name}</div>
                    <div class="text-sm text-gray-500 mt-0.5">${c.location || '-'}</div>
                    <div class="text-xs text-gray-400 mt-1 flex flex-wrap gap-1">
                        ${c.type ? `<span class="bg-blue-50 text-blue-500 px-1.5 rounded">${c.type}</span>` : ''}
                        ${c.rating ? `<span class="bg-amber-50 text-amber-600 px-1.5 rounded">⭐ ${c.rating}</span>` : ''}
                    </div>
                </div>
            </div>
        </div>`).join('')}
    </div>`}`;
}

// 球友管理（筛选 + 排序 + 统计）
async function renderTennisPartners() {
    const view = $('#view');
    const [partners, statsRaw, allRecords, allCourts] = await Promise.all([
        api('GET','/api/tennis/partners').catch(() => []),
        api('GET','/api/tennis/partners/stats').catch(() => []),
        api('GET','/api/tennis/records').catch(() => []),
        api('GET','/api/tennis/courts').catch(() => []),
    ]);
    window.__tennisRecords = allRecords; // 给抽屉用
    window.__tennisCourtMap = Object.fromEntries(allCourts.map(c => [c.id, c.name]));

    // 合并统计：stats 按 name 匹配 partners（都 trim + 去引号 + 小写，处理脏数据）
    const norm = s => (s || '').trim().replace(/['"`]+$/, '').replace(/^['"`]+/, '').trim().toLowerCase();
    const statsMap = {};
    statsRaw.forEach(s => { statsMap[norm(s.name)] = s; });
    const pmerged = partners.map(p => {
        const s = statsMap[norm(p.name)] || { total: 0, last_at: 0 };
        return { ...p, total: s.total, last_at: s.last_at };
    });

    // 状态持久化
    const state = window.__tennisPartnerState || (window.__tennisPartnerState = {
        gender: '全部',      // 全部/男/女/未知
        sort: 'type',        // type(默认分组) / total(次数) / recent(最近) / name
    });

    const genderOptions = ['全部', '男', '女', '未知'];
    const sortOptions = [
        { v: 'type',     label: '按类型分组' },
        { v: 'total',    label: '约球次数多→少' },
        { v: 'recent',   label: '最近约球' },
        { v: 'name',     label: '按名字' },
    ];

    // 筛选
    let filtered = pmerged;
    if (state.gender === '未知') {
        filtered = filtered.filter(p => !p.gender);
    } else if (state.gender !== '全部') {
        filtered = filtered.filter(p => p.gender === state.gender);
    }

    // 排序
    if (state.sort === 'total') {
        filtered.sort((a,b) => b.total - a.total);
    } else if (state.sort === 'recent') {
        filtered.sort((a,b) => b.last_at - a.last_at);
    } else if (state.sort === 'name') {
        filtered.sort((a,b) => a.name.localeCompare(b.name, 'zh'));
    }

    const formatDate = ts => {
        if (!ts) return '从未';
        const d = new Date(ts);
        const now = new Date();
        const diffDays = Math.floor((now - d) / 86400000);
        if (diffDays === 0) return '今天';
        if (diffDays === 1) return '昨天';
        if (diffDays < 30) return diffDays + '天前';
        if (diffDays < 365) return Math.floor(diffDays/30) + '月前';
        return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    };

    // 渲染函数：单个球友卡片
    const genderIcon = g => g === '男' ? '♂' : g === '女' ? '♀' : '';
    const genderColor = g => g === '男' ? 'bg-blue-50 text-blue-500' : g === '女' ? 'bg-pink-50 text-pink-500' : 'bg-gray-50 text-gray-400';
    const partnerCard = p => `
    <div data-pclick="${p.id}" class="bg-white rounded-xl border border-gray-100 p-4 hover:shadow-md transition cursor-pointer group relative">
        <!-- hover 操作按钮 -->
        <div class="absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition flex gap-1">
            <button data-pedit="${p.id}" title="编辑" class="w-7 h-7 rounded bg-gray-100 hover:bg-blue-50 hover:text-blue-600 text-gray-500 flex items-center justify-center text-sm transition">✎</button>
            <button data-pdel="${p.id}" title="删除" class="w-7 h-7 rounded bg-gray-100 hover:bg-red-50 hover:text-red-600 text-gray-500 flex items-center justify-center text-sm transition">✕</button>
        </div>
        <div class="flex items-center gap-3">
            <div class="w-10 h-10 rounded-full bg-gray-100 flex items-center justify-center font-bold text-gray-600 shrink-0">
                ${p.name.charAt(0)}
            </div>
            <div class="flex-1 min-w-0">
                <div class="font-medium truncate">${p.name}</div>
                <div class="flex items-center gap-2 mt-1 flex-wrap">
                    ${p.gender ? `<span class="text-xs rounded px-1.5 py-0.5 ${genderColor(p.gender)}">${genderIcon(p.gender)} ${p.gender}</span>` : ''}
                    ${p.partner_type ? `<span class="text-xs rounded px-1.5 py-0.5 ${p.partner_type === '陪练' ? 'bg-amber-50 text-amber-600' : 'bg-emerald-50 text-emerald-600'}">${p.partner_type}</span>` : ''}
                </div>
                <div class="flex items-center gap-3 mt-1.5 text-xs text-gray-400">
                    <span>🏸 ${p.total}场</span>
                    <span>🕐 ${formatDate(p.last_at)}</span>
                </div>
                ${p.note ? `<div class="text-xs text-gray-400 mt-1 truncate">${p.note}</div>` : ''}
            </div>
        </div>
    </div>`;

    let contentHtml;
    if (filtered.length === 0) {
        contentHtml = '<div class="text-center text-gray-400 py-20">没有匹配的球友</div>';
    } else if (state.sort === 'type') {
        // 按类型分组
        const groups = {};
        filtered.forEach(p => {
            const type = p.partner_type || '约球';
            (groups[type] = groups[type] || []).push(p);
        });
        contentHtml = Object.keys(groups).map(type => `
        <div class="mb-6">
            <div class="flex items-center gap-2 mb-3">
                <span class="text-lg">${type === '陪练' ? '💰' : '🎾'}</span>
                <span class="text-sm font-semibold ${type === '陪练' ? 'text-amber-600' : 'text-emerald-600'}">${type}球友</span>
                <span class="text-xs text-gray-300 font-normal">· ${groups[type].length}人</span>
            </div>
            <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                ${groups[type].map(partnerCard).join('')}
            </div>
        </div>`).join('');
    } else {
        // 平铺
        contentHtml = `
        <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
            ${filtered.map(partnerCard).join('')}
        </div>`;
    }

    view.innerHTML = `
    <div class="mb-6">
        <div class="flex items-center justify-between mb-4">
            <h1 class="text-2xl font-bold">👥 球友管理</h1>
            <div class="flex items-center gap-3">
                <span class="text-sm text-gray-500">
                    显示 <span class="font-semibold text-gray-700">${filtered.length}</span> / ${partners.length}
                </span>
                <button data-partner-add class="px-3 py-1.5 text-sm rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white font-medium transition">
                    + 新增球友
                </button>
            </div>
        </div>
        <div class="bg-white rounded-xl border border-gray-100 p-4 flex flex-wrap gap-4 items-end">
            <!-- 性别筛选 -->
            <div>
                <div class="text-xs text-gray-500 mb-1.5">性别</div>
                <div class="inline-flex rounded-lg border border-gray-200 overflow-hidden">
                    ${genderOptions.map(g => `
                    <button data-gender="${g}" class="px-3 py-1.5 text-sm transition ${state.gender === g ? 'bg-gray-900 text-white' : 'text-gray-600 hover:bg-gray-50'}">${g}</button>
                    `).join('')}
                </div>
            </div>
            <!-- 排序 -->
            <div class="flex-1 min-w-[200px]">
                <div class="text-xs text-gray-500 mb-1.5">排序</div>
                <select id="sortSelect" class="w-full px-3 py-1.5 border border-gray-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-gray-200">
                    ${sortOptions.map(s => `<option value="${s.v}" ${state.sort === s.v ? 'selected' : ''}>${s.label}</option>`).join('')}
                </select>
            </div>
        </div>
    </div>
    ${contentHtml}`;

    // 绑定筛选
    $$('[data-gender]').forEach(btn => {
        btn.onclick = () => {
            state.gender = btn.dataset.gender;
            renderTennisPartners();
        };
    });
    const sortSel = $('#sortSelect');
    if (sortSel) sortSel.onchange = e => {
        state.sort = e.target.value;
        renderTennisPartners();
    };

    // 绑定编辑/删除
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

    // 顶部加「新增球友」按钮
    const addBtn = $(`[data-partner-add]`);
    if (addBtn) addBtn.onclick = () => showPartnerModal({ id: 0, name: '', gender: '', partner_type: '约球', note: '' });

    // 点击球友卡片 → 右侧抽屉显示约球/陪练记录
    $$('[data-pclick]').forEach(card => {
        card.onclick = () => {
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
    const modal = document.createElement('div');
    modal.className = 'modal-backdrop fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4';
    modal.innerHTML = `
    <div class="bg-white rounded-2xl shadow-xl w-full max-w-md" onclick="event.stopPropagation()">
        <div class="flex items-center justify-between px-6 py-4 border-b border-gray-100">
            <h2 class="text-lg font-semibold">${isNew ? '新增球友' : '编辑球友'}</h2>
            <button class="text-gray-400 hover:text-gray-600 text-xl" onclick="this.closest('.modal-backdrop').remove()">✕</button>
        </div>
        <form id="partnerForm" class="p-6 space-y-4">
            <div>
                <label class="text-sm text-gray-600 block mb-1">姓名 <span class="text-red-400">*</span></label>
                <input name="name" value="${p.name || ''}" required class="w-full px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-200 focus:border-emerald-400">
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
function openImagePreview(urls, startIdx=0) {
    let cur = startIdx;
    const root = $('#modalRoot');
    const close = () => { document.removeEventListener('keydown', onKey); root.innerHTML = ''; };
    const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); close(); }
        else if (e.key === 'ArrowLeft' && urls.length > 1) { e.preventDefault(); cur = (cur-1+urls.length) % urls.length; render(); }
        else if (e.key === 'ArrowRight' && urls.length > 1) { e.preventDefault(); cur = (cur+1) % urls.length; render(); }
    };
    const render = () => {
        root.innerHTML = `
        <div id="_pp_backdrop" class="modal-backdrop fixed inset-0 z-50 flex items-center justify-center">
            <div class="relative max-w-[95vw] max-h-[95vh]">
                <img src="${urls[cur]}" class="max-w-[95vw] max-h-[90vh] object-contain" style="background:#000">
                <div class="absolute bottom-0 left-0 right-0 flex items-center justify-center gap-3 py-3">
                    ${urls.length > 1 ? `<button id="_pp_prev" class="px-4 py-1.5 bg-white/90 rounded-lg">◀</button>` : ''}
                    <span class="text-white/80 text-sm bg-black/40 px-3 py-1 rounded">${cur+1} / ${urls.length}</span>
                    ${urls.length > 1 ? `<button id="_pp_next" class="px-4 py-1.5 bg-white/90 rounded-lg">▶</button>` : ''}
                </div>
                <button id="_pp_close" class="absolute top-2 right-2 w-9 h-9 rounded-full bg-white/90 text-gray-700 text-lg">✕</button>
            </div>
        </div>`;
        $('#_pp_backdrop').onclick = (e) => { if (e.target.id === '_pp_backdrop') close(); };
        $('#_pp_close').onclick = close;
        if ($('#_pp_prev')) $('#_pp_prev').onclick = () => { cur = (cur-1+urls.length) % urls.length; render(); };
        if ($('#_pp_next')) $('#_pp_next').onclick = () => { cur = (cur+1) % urls.length; render(); };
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
            return Tesseract.createWorker('chi_sim', 1, {
                workerPath: '/ocr/worker.min.js',
                corePath: '/ocr',
                langPath: '/ocr',
                logger: (m) => {
                    if (m.status === 'loading language traineddata') {
                        emrOcrStatus(`加载中文识别模型 ${Math.round((m.progress || 0) * 100)}%`);
                    } else if (m.status === 'recognizing text') {
                        emrOcrStatus(`识别文字 ${Math.round((m.progress || 0) * 100)}%`);
                    }
                },
            });
        })().catch(err => { _emrOcrWorkerPromise = null; throw err; });
    }
    return _emrOcrWorkerPromise;
}

// 编辑表单内的图片预览（独立挂载，避免覆盖 modalRoot 中的表单），支持多图、方向键和 Esc
function openEmrImagePreview(urls, startIdx = 0) {
    const list = Array.isArray(urls) ? urls : [urls];
    let cur = startIdx;
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 z-[100] bg-black/85 flex items-center justify-center p-4';
    const close = () => { document.removeEventListener('keydown', onKey); overlay.remove(); };
    const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); close(); }
        else if (e.key === 'ArrowLeft' && list.length > 1) { e.preventDefault(); cur = (cur-1+list.length) % list.length; render(); }
        else if (e.key === 'ArrowRight' && list.length > 1) { e.preventDefault(); cur = (cur+1) % list.length; render(); }
    };
    const render = () => {
        overlay.innerHTML = `
            <button data-act="close" class="absolute top-4 right-5 text-white text-3xl leading-none" title="关闭">✕</button>
            <img src="${list[cur]}" class="max-w-full max-h-full object-contain rounded">
            ${list.length > 1 ? `
            <button data-act="prev" class="absolute left-4 top-1/2 -translate-y-1/2 px-4 py-2 bg-white/90 rounded-lg">◀</button>
            <button data-act="next" class="absolute right-4 top-1/2 -translate-y-1/2 px-4 py-2 bg-white/90 rounded-lg">▶</button>
            <span class="absolute bottom-5 left-1/2 -translate-x-1/2 text-white/80 text-sm bg-black/40 px-3 py-1 rounded">${cur+1} / ${list.length}</span>` : ''}`;
    };
    overlay.onclick = (e) => {
        const act = e.target.dataset && e.target.dataset.act;
        if (e.target === overlay || act === 'close') { close(); return; }
        if (act === 'prev') { cur = (cur-1+list.length) % list.length; render(); }
        if (act === 'next') { cur = (cur+1) % list.length; render(); }
    };
    document.addEventListener('keydown', onKey);
    render();
    document.body.appendChild(overlay);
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

// 找出图片中「姓名：xxx」的 xxx 区域（坐标已换算回原图像素）
async function emrDetectNameBoxes(source) {
    const img = await emrLoadImage(source);
    const scale = Math.min(1, 1600 / img.naturalWidth);
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(img, 0, 0, w, h);

    const worker = await getEmrOcrWorker();
    emrOcrStatus('识别文字 0%');
    const { data } = await worker.recognize(canvas);
    emrOcrStatus('');

    const boxes = [];
    let lines = data.lines || [];
    if (!lines.length) {
        (data.blocks || []).forEach(b => (b.paragraphs || []).forEach(p => (p.lines || []).forEach(l => lines.push(l))));
    }
    lines.forEach(line => {
        const text = (line.text || '').replace(/\s/g, '');
        const idx = text.indexOf('姓名');
        if (idx < 0) return;
        let start = -1;
        for (let i = idx + 2; i < Math.min(idx + 4, text.length); i++) {
            if (text[i] === '：' || text[i] === ':') { start = i + 1; break; }
        }
        if (start < 0) start = idx + 2;
        const box = emrPickBbox(line, start, text.length) || line.bbox;
        if (box) boxes.push(box);
    });

    return {
        img,
        boxes: boxes.map(b => ({ x0: b.x0 / scale, y0: b.y0 / scale, x1: b.x1 / scale, y1: b.y1 / scale })),
    };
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

// 返回打码后的 Blob；未检测到「姓名」时返回 null
async function emrBlurNameInImage(source, mime) {
    const { img, boxes } = await emrDetectNameBoxes(source);
    if (!boxes.length) return null;
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const pad = Math.max(4, Math.round(canvas.width / 500));
    boxes.forEach(b => {
        const x = Math.max(0, Math.floor(b.x0) - pad);
        const y = Math.max(0, Math.floor(b.y0) - pad);
        const w = Math.min(canvas.width - x, Math.ceil(b.x1 - b.x0) + pad * 2);
        const h = Math.min(canvas.height - y, Math.ceil(b.y1 - b.y0) + pad * 2);
        if (w > 0 && h > 0) emrMosaic(ctx, x, y, w, h);
    });
    return new Promise(resolve => canvas.toBlob(resolve, mime || 'image/png', 0.92));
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
    const [records, patient, generalImages] = await Promise.all([
        api('GET',`/api/emr/records?patient_id=${id}`).catch(() => []),
        api('GET',`/api/emr/patients/${id}`).catch(() => null),
        api('GET',`/api/emr/images?patient_id=${id}`).catch(() => []),
    ]);

    const pname = patient?.name || '患者';
    const rel = patient ? relLabel(patient.relationship) : '';
    const totalCost = records.reduce((s,r) => s + (+r.total_cost || 0), 0);

    view.innerHTML = `
    <div class="mb-5 flex items-start justify-between gap-4">
        <div>
            <a href="#/emr" class="text-xs text-blue-500 hover:underline">← 返回档案列表</a>
            <h1 class="text-2xl font-bold text-gray-800 mt-1">${relIcon(patient?.relationship || 'Self')} ${pname}</h1>
            <p class="text-gray-400 text-sm mt-1">${rel} · ${records.length} 条就诊记录 · 累计花费 ¥${fmtMoney(totalCost)}</p>
        </div>
        <button id="emr-new-btn" class="px-4 py-2 bg-blue-500 text-white rounded-lg hover:bg-blue-600 text-sm font-medium shrink-0">+ 新建记录</button>
    </div>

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
    <div class="space-y-3">
        ${records.map(r => `
        <a href="#/emr/detail/${r.id}" class="bg-white rounded-xl border border-gray-100 p-4 hover:shadow hover:border-blue-200 transition block">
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
                    ${r.tags ? `<div class="flex flex-wrap gap-1 mt-2">${r.tags.split(',').filter(Boolean).map(t=>`<span class="text-[10px] px-1.5 py-0.5 bg-gray-100 text-gray-500 rounded">#${t.trim()}</span>`).join('')}</div>` : ''}
                </div>
                <div class="text-right shrink-0">
                    ${r.total_cost > 0 ? `
                    <div class="text-sm font-semibold text-gray-800">¥${fmtMoney(r.total_cost)}</div>
                    ${r.insurance_paid > 0 ? `<div class="text-[10px] text-gray-400">医保 ¥${fmtMoney(r.insurance_paid)} · 自付 ¥${fmtMoney(r.self_paid)}</div>` : ''}
                    ` : '<div class="text-xs text-gray-400">未记录费用</div>'}
                </div>
            </div>
        </a>`).join('')}
    </div>` : `
    <div class="bg-white rounded-2xl border border-gray-100 p-12 text-center text-gray-400 text-sm">
        暂无就诊记录
    </div>`}`;

    $('#emr-new-btn').onclick = () => openEmrRecordForm(patient?.id);
    // 家属档案图灯箱（跟就诊记录详情页的 openImagePreview 复用）
    const giUrls = generalImages.map(i => i.url);
    $$('[data-emr-gi]').forEach((el, idx) => { el.onclick = () => openImagePreview(giUrls, idx); });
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
        existingImages.forEach((img, imgIdx) => {
            const wrap = document.createElement('div');
            wrap.className = 'relative w-20 h-20';
            wrap.innerHTML = `
                <img src="${img.url}" class="cursor-zoom-in w-20 h-20 object-cover rounded-lg border border-gray-100">
                <button type="button" class="absolute -top-1.5 -right-1.5 w-5 h-5 bg-red-500 text-white rounded-full text-xs leading-none" title="删除照片">✕</button>`;
            wrap.querySelector('img').onclick = () => openEmrImagePreview(existingImages.map(x => x.url), imgIdx);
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
                <button type="button" data-act="blur" hidden class="absolute inset-x-0 bottom-0 bg-black/60 text-white text-[10px] py-0.5 rounded-b-lg">姓名打码</button>`;
            wrap.querySelector('img').onclick = () => openEmrImagePreview(fileUrls, idx);
            wrap.querySelector('[data-act="del"]').onclick = () => { selectedFiles.splice(idx, 1); renderImagePreviews(); };
            wrap.querySelector('[data-act="blur"]').onclick = async (e) => {
                const btn = e.currentTarget;
                btn.disabled = true;
                btn.textContent = '识别中...';
                try {
                    const blob = await emrBlurNameInImage(file, emrMimeForName(file.name, file.type));
                    if (!blob) { alert('未检测到「姓名：...」文字'); return; }
                    selectedFiles[idx] = new File([blob], file.name, { type: blob.type });
                    renderImagePreviews();
                } catch (err) {
                    alert('打码失败：' + ((err && (err.message || String(err))) || '未知错误'));
                    btn.disabled = false;
                    btn.textContent = '姓名打码';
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
            for (let i = 0; i < selectedFiles.length; i++) {
                saveBtn.textContent = `上传照片 ${i+1}/${selectedFiles.length}...`;
                const fd = new FormData();
                fd.append('file', selectedFiles[i]);
                const resp = await fetch(`/api/emr/records/${recordId}/images`, { method: 'POST', body: fd });
                if (!resp.ok) {
                    const txt = await resp.text();
                    throw new Error('照片上传失败：' + txt);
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

    view.innerHTML = `
    <div class="mb-5 flex items-center justify-between">
        <a href="#/emr/patient/${r.patient_id}" class="text-xs text-blue-500 hover:underline">← 返回 ${r.patient_name || '患者'} 的记录</a>
        <div class="flex items-center gap-2">
            <button id="emr-edit-btn" class="px-3 py-1.5 bg-blue-500 text-white rounded-lg hover:bg-blue-600 text-xs font-medium">✏️ 编辑</button>
            <button id="emr-del-btn" class="px-3 py-1.5 bg-red-500 text-white rounded-lg hover:bg-red-600 text-xs font-medium">🗑️ 删除</button>
        </div>
    </div>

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
            ${r.tags ? `<div><div class="text-xs text-gray-400 font-semibold mb-2">🏷️ 标签</div><div class="flex flex-wrap gap-1.5">${r.tags.split(',').filter(Boolean).map(t=>`<span class="text-xs px-2 py-1 bg-gray-100 text-gray-600 rounded">#${t.trim()}</span>`).join('')}</div></div>` : ''}
            ${images.length ? `<div><div class="text-xs text-gray-400 font-semibold mb-2">🖼️ 照片</div><div class="flex flex-wrap gap-2">${images.map(img => `
                <div class="relative group">
                    <img src="${img.url}" data-url="${img.url}" loading="lazy" class="emr-img-view cursor-zoom-in w-28 h-28 object-cover rounded-lg border border-gray-100 hover:opacity-90 transition">
                    <button hidden class="emr-blur-btn absolute inset-x-1 bottom-1 bg-black/60 text-white text-[10px] py-1 rounded" data-img-id="${img.id}">姓名打码</button>
                </div>`).join('')}</div></div>` : ''}
            ${!r.diagnosis && !r.symptoms && !r.notes && !r.tags && !images.length ? '<div class="text-center text-gray-400 text-sm py-8">这条记录还没有详细内容</div>' : ''}
        </div>
    </div>`;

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
    $$('.emr-img-view').forEach((el, idx) => { el.onclick = () => openImagePreview(images.map(i => i.url), idx); });

    $$('.emr-blur-btn').forEach(btn => {
        btn.onclick = async (e) => {
            e.preventDefault();
            const entry = images.find(x => String(x.id) === btn.dataset.imgId);
            if (!entry) return;
            const oldText = btn.textContent;
            btn.disabled = true;
            btn.textContent = '识别中...';
            try {
                const mime = emrMimeForName(entry.url.split('?')[0]);
                const blob = await emrBlurNameInImage(entry.url, mime);
                if (!blob) { alert('未检测到「姓名：...」文字'); return; }
                const fd = new FormData();
                fd.append('file', blob, 'blurred.' + (mime === 'image/png' ? 'png' : 'jpg'));
                const resp = await fetch(`/api/emr/images/${entry.id}/replace`, { method: 'POST', body: fd });
                if (!resp.ok) throw new Error(await resp.text());
                await renderEmrRecordDetail(r.id);
            } catch (err) {
                alert('打码失败：' + ((err && (err.message || String(err))) || '未知错误'));
                btn.disabled = false;
                btn.textContent = oldText;
            }
        };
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

    const renderList = () => `
    <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
        ${tags.map(t => {
            const used = tagUsage[t.name] || 0;
            return `<div class="bg-white rounded-xl border border-gray-200 p-3 hover:shadow-md transition group" data-tag="${t.id}">
                <div class="flex items-center gap-2">
                    <span class="w-3 h-3 rounded-full border border-white shadow shrink-0" style="background:${t.color || '#2196F3'}"></span>
                    <span class="font-medium text-gray-800 truncate flex-1" title="${t.name}">${t.name}</span>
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
        ${tags.length === 0 ? `<div class="col-span-full text-center py-10 text-gray-400 text-sm">
            <div class="text-5xl mb-3">🏷️</div>
            <div>还没有标签，点右上角"添加标签"开始吧</div>
        </div>` : ''}
    </div>`;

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
        const colorInput = document.getElementById('tagInputColor');
        if (id) {
            const t = tags.find(x => x.id === id);
            nameInput.value = t?.name || '';
            selectedColor = t?.color || '#2196F3';
        } else {
            nameInput.value = '';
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
        const body = { name, color: selectedColor };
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
        <p class="text-gray-400 text-sm mt-1">HomeServer v0.2.0 · 个人数据中心 · 持续迭代中</p>
    </div>
    <div class="space-y-5">
        ${CHANGELOG.map((v, idx) => `
        <div class="bg-white rounded-xl border border-gray-100 p-5">
            <div class="flex items-center gap-3 mb-3">
                <span class="w-2 h-2 rounded-full ${idx === 0 ? 'bg-green-500 animate-pulse' : 'bg-gray-300'}"></span>
                <span class="text-xs text-gray-400">${v.date}</span>
                ${idx === 0 ? '<span class="bg-green-100 text-green-700 text-[10px] px-2 py-0.5 rounded-full font-medium">今日</span>' : ''}
                <span class="text-base font-semibold text-gray-800 ml-auto">${v.title}</span>
            </div>
            <ul class="space-y-1.5 pl-5 border-l-2 border-gray-100">
                ${v.items.map(i => `<li class="text-sm text-gray-600 leading-relaxed">${i}</li>`).join('')}
            </ul>
        </div>`).join('')}
    </div>`;
}

// ========== 启动 ==========
try { route(); } catch(e) { console.error('route init error:', e); }
// 健康检查
api('GET','/api/health').then(d => {
    const root = $('#statusBar');
    if (d && d.status === 'ok') root.innerHTML = `✅ 已连接 v${d.version}`;
    else root.innerHTML = '⚠️ 服务异常';
}).catch(() => { $('#statusBar').innerHTML = '❌ 服务器未连接'; });
