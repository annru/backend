// ========== 🤝 人际关系模块（独立网页端模块，支持人物档案/亲密度/多维分类/来往记录/关系洞察） ==========

const REL_TIERS = [
    { key: 'core',         min: 85, max: 100, icon: '❤️', label: '挚友至亲', color: '#ef4444', bar: 'bg-rose-500',    badge: 'bg-rose-50 text-rose-700 border-rose-200' },
    { key: 'close',        min: 65, max: 84,  icon: '💛', label: '亲密来往', color: '#f59e0b', bar: 'bg-amber-500',   badge: 'bg-amber-50 text-amber-700 border-amber-200' },
    { key: 'familiar',     min: 45, max: 64,  icon: '💚', label: '熟悉朋友', color: '#10b981', bar: 'bg-emerald-500', badge: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    { key: 'acquaintance', min: 25, max: 44,  icon: '💙', label: '点头之交', color: '#3b82f6', bar: 'bg-blue-500',    badge: 'bg-blue-50 text-blue-700 border-blue-200' },
    { key: 'distant',      min: 1,  max: 24,  icon: '🩶', label: '渐行渐远', color: '#6b7280', bar: 'bg-gray-400',    badge: 'bg-gray-100 text-gray-600 border-gray-200' },
];

const REL_CATEGORIES = [
    { name: '家人亲戚', icon: '🏡' },
    { name: '挚友闺蜜', icon: '🫂' },
    { name: '同事同行', icon: '💼' },
    { name: '球友搭子', icon: '🎾' },
    { name: '同学发小', icon: '🎓' },
    { name: '合作伙伴', icon: '🤝' },
    { name: '兴趣同好', icon: '🎯' },
    { name: '生活服务', icon: '🛠️' },
    { name: '其他',     icon: '👤' },
];

const REL_INDUSTRIES = [
    '互联网/IT', '金融/投资', '医疗/健康', '教育/科研', '体育/健身',
    '制造/实业', '消费/零售', '文创/传媒', '体制/公职', '法律/咨询',
    '房产/建筑', '自由职业/创业', '餐饮/生活', '其他',
];

const REL_INTERESTS_PRESET = [
    '网球', '跑步', '健身', '篮球', '手冲咖啡', '美食探店',
    '音乐', '旅行', '读书', '股票投资', '数码科技', '摄影',
    '电影', '露营徒步', '烹饪做饭', '自驾游',
];

const REL_TAGS_PRESET = [
    '靠谱', '热心肠', '高能量', '资源广', '专业大牛', '同城', '善倾听', '幽默', '值得深交',
];

const REL_INTERACTION_KINDS = [
    { name: '聚餐吃饭',   icon: '🍽️' },
    { name: '打球运动',   icon: '🎾' },
    { name: '微信/电话',  icon: '💬' },
    { name: '喝咖啡聊天', icon: '☕' },
    { name: '送礼/人情',  icon: '🎁' },
    { name: '帮忙/协作',  icon: '🤝' },
    { name: '旅行同行',   icon: '✈️' },
    { name: '拜访/偶遇',  icon: '🏠' },
    { name: '其他',       icon: '📝' },
];

const REL_AVATAR_GRADS = [
    'from-emerald-400 to-teal-500',
    'from-blue-400 to-indigo-500',
    'from-rose-400 to-pink-500',
    'from-amber-400 to-orange-500',
    'from-violet-400 to-purple-500',
    'from-cyan-400 to-sky-500',
];

function escRel(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function relTodayStr() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function relHashParams() {
    const raw = (location.hash || '').split('?')[1] || '';
    return new URLSearchParams(raw);
}

function relTierMeta(score) {
    const n = Number(score || 0);
    return REL_TIERS.find(t => n >= t.min && n <= t.max) || REL_TIERS[2];
}

function relCatIcon(name) {
    const found = REL_CATEGORIES.find(c => c.name === name);
    return found ? found.icon : '👤';
}

function relKindIcon(name) {
    const found = REL_INTERACTION_KINDS.find(k => k.name === name);
    return found ? found.icon : '📝';
}

function relDaysAgo(dateStr) {
    if (!dateStr || dateStr.length < 10) return null;
    const t = new Date(dateStr.slice(0, 10) + 'T00:00:00');
    if (isNaN(t.getTime())) return null;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.round((today - t) / 86400000);
}

function relLastContactText(person) {
    if (!person.last_contact_at) return '暂无来往记录';
    const d = relDaysAgo(person.last_contact_at);
    if (d === null) return person.last_contact_at;
    if (d <= 0) return '今天联系过';
    if (d === 1) return '昨天联系过';
    if (d < 30) return `${d} 天前联系`;
    if (d < 365) return `${Math.floor(d / 30)} 个月前联系`;
    return `${(d / 365).toFixed(1)} 年前联系`;
}

function relIsOverdue(person) {
    const th = person.remind_days > 0 ? person.remind_days : (person.is_favorite ? 45 : 0);
    if (!th) return false;
    const d = relDaysAgo(person.last_contact_at);
    if (d === null) {
        if (!person.created_at) return false;
        return Math.floor((Date.now() - person.created_at) / 86400000) >= th;
    }
    return d >= th;
}

function relAvatarHtml(person, sizeCls = 'w-12 h-12 text-base') {
    if (person && person.avatar) {
        return `<img src="${escRel(mediaUrl(person.avatar))}" class="${sizeCls} rounded-full object-cover border border-gray-200 shrink-0" loading="lazy">`;
    }
    const name = String(person?.name || '?').trim();
    let hash = 0;
    for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
    const grad = REL_AVATAR_GRADS[Math.abs(hash) % REL_AVATAR_GRADS.length];
    const ch = name.slice(0, 1) || '?';
    return `<div class="${sizeCls} rounded-full bg-gradient-to-br ${grad} text-white font-bold flex items-center justify-center shadow-sm shrink-0 select-none">${escRel(ch)}</div>`;
}

// ========== 快捷弹窗：记一笔来往互动 ==========
async function openRelationInteractionModal(peopleList, preselectedPersonId, onSaved) {
    let people = Array.isArray(peopleList) ? peopleList : null;
    if (!people) {
        people = await api('GET', '/api/relation/people').catch(() => []);
    }
    if (!people || !people.length) {
        alert('请先添加至少一位联系人，再记录来往互动。');
        return;
    }
    const root = $('#modalRoot');
    const selectedId = preselectedPersonId ? String(preselectedPersonId) : String(people[0].id);
    let deltaVal = 3;

    const close = () => { root.innerHTML = ''; };
    root.innerHTML = `
    <div id="relInterOverlay" class="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
        <div class="bg-white rounded-2xl shadow-xl border border-gray-100 w-full max-w-lg overflow-hidden">
            <div class="flex items-center justify-between px-6 py-4 border-b border-gray-100">
                <div>
                    <h2 class="text-base font-bold text-gray-800">💬 记一笔来往互动</h2>
                    <p class="text-xs text-gray-400 mt-0.5">记录互动细节并同步更新亲密度与最近联系日期</p>
                </div>
                <button id="relInterClose" class="text-gray-400 hover:text-gray-600 text-2xl leading-none px-1">&times;</button>
            </div>

            <div class="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <label class="block text-xs font-medium text-gray-500 mb-1">人物 *</label>
                        <select id="ri_person" class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-emerald-200">
                            ${people.map(p => `<option value="${p.id}" ${String(p.id) === selectedId ? 'selected' : ''}>${escRel(p.name)}${p.nickname ? '（' + escRel(p.nickname) + '）' : ''} · 亲密度 ${p.intimacy}</option>`).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="block text-xs font-medium text-gray-500 mb-1">日期</label>
                        <input id="ri_date" type="date" value="${relTodayStr()}" class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200">
                    </div>
                </div>

                <div>
                    <label class="block text-xs font-medium text-gray-500 mb-1.5">来往方式</label>
                    <div id="ri_kinds" class="flex flex-wrap gap-1.5">
                        ${REL_INTERACTION_KINDS.map((k, idx) => `
                            <button type="button" data-ri-kind="${escRel(k.name)}" class="chip ${idx === 0 ? 'chip-active' : 'chip-normal'} !text-xs !py-1 !px-2.5">${k.icon} ${escRel(k.name)}</button>
                        `).join('')}
                    </div>
                </div>

                <div>
                    <label class="block text-xs font-medium text-gray-500 mb-1">主题 *</label>
                    <input id="ri_title" type="text" maxlength="100" placeholder="例如：一起打双打 / 聚餐聊近况 / 帮忙介绍资源"
                        class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200">
                </div>

                <div>
                    <label class="block text-xs font-medium text-gray-500 mb-1">互动详情 / 值得记住的细节</label>
                    <textarea id="ri_content" rows="3" placeholder="聊了什么？对方最近状态、喜好、约定下次做什么..."
                        class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200 resize-y"></textarea>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <label class="block text-xs font-medium text-gray-500 mb-1">地点（可选）</label>
                        <input id="ri_location" type="text" placeholder="如：仙霞网球中心 / 静安寺"
                            class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200">
                    </div>
                    <div>
                        <label class="block text-xs font-medium text-gray-500 mb-1">人情 / 开销备注（可选）</label>
                        <input id="ri_gift" type="text" placeholder="如：我请喝咖啡 / 随礼 500"
                            class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200">
                    </div>
                </div>

                <div class="p-3.5 rounded-xl bg-gray-50 border border-gray-100">
                    <div class="flex items-center justify-between mb-2">
                        <label class="text-xs font-medium text-gray-600">❤️ 亲密度变化</label>
                        <span id="ri_deltaLabel" class="text-xs font-bold text-emerald-600">+3 升温</span>
                    </div>
                    <div class="flex flex-wrap gap-1.5">
                        ${[-5, -2, 0, 2, 3, 5, 10].map(v => `
                            <button type="button" data-ri-delta="${v}"
                                class="px-2.5 py-1 text-xs rounded-lg border transition ${v === deltaVal ? 'bg-emerald-500 text-white border-emerald-500 font-medium' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-100'}">
                                ${v > 0 ? '+' + v : v}
                            </button>
                        `).join('')}
                    </div>
                </div>
            </div>

            <div class="px-6 py-3.5 border-t border-gray-100 bg-gray-50/70 flex items-center justify-end gap-2">
                <button id="relInterCancel" class="px-4 py-2 text-xs text-gray-600 bg-white border border-gray-200 rounded-xl hover:bg-gray-50">取消</button>
                <button id="relInterSave" class="px-5 py-2 text-xs text-white bg-emerald-500 rounded-xl hover:bg-emerald-600 font-medium shadow-sm">💾 保存互动</button>
            </div>
        </div>
    </div>`;

    let selectedKind = REL_INTERACTION_KINDS[0].name;
    $$('[data-ri-kind]').forEach(btn => {
        btn.onclick = () => {
            selectedKind = btn.dataset.riKind;
            $$('[data-ri-kind]').forEach(b => {
                b.classList.toggle('chip-active', b.dataset.riKind === selectedKind);
                b.classList.toggle('chip-normal', b.dataset.riKind !== selectedKind);
            });
        };
    });

    const syncDeltaUI = () => {
        const lbl = $('#ri_deltaLabel');
        if (deltaVal > 0) {
            lbl.textContent = `+${deltaVal} 升温`;
            lbl.className = 'text-xs font-bold text-emerald-600';
        } else if (deltaVal < 0) {
            lbl.textContent = `${deltaVal} 降温`;
            lbl.className = 'text-xs font-bold text-rose-500';
        } else {
            lbl.textContent = '0 保持不变';
            lbl.className = 'text-xs font-medium text-gray-500';
        }
        $$('[data-ri-delta]').forEach(b => {
            const active = parseInt(b.dataset.riDelta, 10) === deltaVal;
            b.className = `px-2.5 py-1 text-xs rounded-lg border transition ${active ? (deltaVal < 0 ? 'bg-rose-500 text-white border-rose-500 font-medium' : 'bg-emerald-500 text-white border-emerald-500 font-medium') : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-100'}`;
        });
    };
    $$('[data-ri-delta]').forEach(btn => {
        btn.onclick = () => {
            deltaVal = parseInt(btn.dataset.riDelta, 10) || 0;
            syncDeltaUI();
        };
    });

    $('#relInterClose').onclick = close;
    $('#relInterCancel').onclick = close;
    $('#relInterOverlay').onclick = (e) => { if (e.target.id === 'relInterOverlay') close(); };

    $('#relInterSave').onclick = async () => {
        const pid = parseInt($('#ri_person').value, 10);
        const title = $('#ri_title').value.trim();
        const content = $('#ri_content').value.trim();
        if (!title && !content) {
            alert('主题或互动详情至少填写一项');
            return;
        }
        const btn = $('#relInterSave');
        btn.disabled = true;
        btn.textContent = '保存中...';
        try {
            await api('POST', `/api/relation/people/${pid}/interactions`, {
                event_date: $('#ri_date').value || relTodayStr(),
                kind: selectedKind,
                title,
                content,
                location: $('#ri_location').value.trim(),
                gift_note: $('#ri_gift').value.trim(),
                intimacy_delta: deltaVal,
            });
            close();
            if (onSaved) onSaved();
        } catch (err) {
            alert('保存失败：' + err.message);
            btn.disabled = false;
            btn.textContent = '💾 保存互动';
        }
    };
    setTimeout(() => $('#ri_title')?.focus(), 60);
}

// ========== 1. 人物档案列表页 (#/relation) ==========
window._relFilter = window._relFilter || {
    q: '',
    category: '',
    industry: '',
    interest: '',
    tier: '',
    favorite: false,
    overdue: false,
    sort: 'intimacy',
    viewMode: localStorage.getItem('rel-view-mode') || 'card',
};

async function renderRelationList() {
    const view = $('#view');
    const params = relHashParams();
    if (params.has('category')) window._relFilter.category = params.get('category') || '';
    if (params.has('industry')) window._relFilter.industry = params.get('industry') || '';
    if (params.has('interest')) window._relFilter.interest = params.get('interest') || '';
    if (params.has('tier')) window._relFilter.tier = params.get('tier') || '';
    if (params.has('overdue')) window._relFilter.overdue = params.get('overdue') === '1';

    const [allPeople, stats] = await Promise.all([
        api('GET', '/api/relation/people').catch(() => []),
        api('GET', '/api/relation/stats').catch(() => null),
    ]);

    const industries = [...new Set((allPeople || []).map(p => p.industry).filter(Boolean))].sort();
    const interests = [...new Set((allPeople || []).flatMap(p => p.interests || []).filter(Boolean))].sort();
    const categories = [...new Set([
        ...REL_CATEGORIES.map(c => c.name),
        ...(allPeople || []).map(p => p.category).filter(Boolean),
    ])].filter(c => (allPeople || []).some(p => p.category === c));

    const draw = () => {
        const f = window._relFilter;
        const qLower = (f.q || '').trim().toLowerCase();
        let filtered = (allPeople || []).filter(p => {
            if (f.favorite && !p.is_favorite) return false;
            if (f.overdue && !relIsOverdue(p)) return false;
            if (f.category && p.category !== f.category) return false;
            if (f.industry && p.industry !== f.industry) return false;
            if (f.interest && !(p.interests || []).includes(f.interest)) return false;
            if (f.tier && relTierMeta(p.intimacy).key !== f.tier) return false;
            if (qLower) {
                const hay = [
                    p.name, p.nickname, p.category, p.industry, p.company, p.role,
                    p.city, p.met_way, p.notes, (p.interests || []).join(' '), (p.tags || []).join(' '),
                ].join(' ').toLowerCase();
                if (!hay.includes(qLower)) return false;
            }
            return true;
        });

        filtered = [...filtered].sort((a, b) => {
            if (a.is_pinned !== b.is_pinned) return b.is_pinned - a.is_pinned;
            if (f.sort === 'recent') {
                return (b.last_contact_at || '').localeCompare(a.last_contact_at || '') || (b.intimacy - a.intimacy);
            }
            if (f.sort === 'cold') {
                const la = a.last_contact_at || '0000-00-00';
                const lb = b.last_contact_at || '0000-00-00';
                return la.localeCompare(lb) || (b.intimacy - a.intimacy);
            }
            if (f.sort === 'name') {
                return (a.name || '').localeCompare(b.name || '', 'zh-CN');
            }
            return (b.intimacy - a.intimacy) || (b.contact_count - a.contact_count);
        });

        const hasFilter = !!(f.q || f.category || f.industry || f.interest || f.tier || f.favorite || f.overdue);
        const overdueCnt = stats?.overdue_list?.length || 0;
        const bdayCnt = stats?.upcoming_birthdays?.length || 0;

        const renderPersonCard = (p) => {
            const tier = relTierMeta(p.intimacy);
            const overdue = relIsOverdue(p);
            const lastText = relLastContactText(p);

            if (f.viewMode === 'list') {
                return `
                <div class="group flex items-center gap-3 px-4 py-3 hover:bg-gray-50/80 transition cursor-pointer" data-open-person="${p.id}">
                    ${relAvatarHtml(p, 'w-10 h-10 text-sm')}
                    <div class="flex-1 min-w-0">
                        <div class="flex items-center gap-2 flex-wrap">
                            ${p.is_pinned ? '<span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-600 font-medium">置顶</span>' : ''}
                            <span class="font-semibold text-sm text-gray-800">${escRel(p.name)}</span>
                            ${p.nickname ? `<span class="text-xs text-gray-400">(${escRel(p.nickname)})</span>` : ''}
                            ${p.category ? `<span class="text-[11px] px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">${relCatIcon(p.category)} ${escRel(p.category)}</span>` : ''}
                            ${p.industry ? `<span class="text-[11px] px-2 py-0.5 rounded-full bg-sky-50 text-sky-700">${escRel(p.industry)}</span>` : ''}
                        </div>
                        <div class="text-xs text-gray-400 truncate mt-0.5">
                            ${[p.company, p.role, p.city ? '📍' + p.city : ''].filter(Boolean).join(' · ') || (p.interests || []).slice(0, 4).map(x => '#' + x).join(' ')}
                        </div>
                    </div>
                    <div class="hidden sm:flex items-center gap-2 w-32 shrink-0">
                        <div class="flex-1 h-1.5 bg-gray-100 rounded-full overflow-hidden">
                            <div class="h-full ${tier.bar} rounded-full" style="width:${p.intimacy}%"></div>
                        </div>
                        <span class="text-xs font-bold w-7 text-right" style="color:${tier.color}">${p.intimacy}</span>
                    </div>
                    <div class="hidden md:block text-xs w-28 text-right shrink-0 ${overdue ? 'text-rose-500 font-medium' : 'text-gray-400'}">
                        ${overdue ? '⏰ ' : ''}${escRel(lastText)}
                    </div>
                    <div class="flex items-center gap-1 shrink-0" onclick="event.stopPropagation()">
                        <button data-quick-inter="${p.id}" class="px-2 py-1 text-xs rounded-lg bg-emerald-50 text-emerald-700 hover:bg-emerald-100">💬 记来往</button>
                        <button data-toggle-pfav="${p.id}" data-val="${p.is_favorite ? '1' : '0'}" class="p-1.5 rounded-lg ${p.is_favorite ? 'text-amber-500' : 'text-gray-300 hover:text-amber-400'}">${p.is_favorite ? '★' : '☆'}</button>
                    </div>
                </div>`;
            }

            return `
            <div class="bg-white rounded-2xl border ${p.is_pinned ? 'border-emerald-200 ring-1 ring-emerald-50' : 'border-gray-100'} p-5 hover:shadow-md hover:border-emerald-200 transition cursor-pointer group flex flex-col justify-between" data-open-person="${p.id}">
                <div>
                    <div class="flex items-start gap-3.5">
                        ${relAvatarHtml(p, 'w-12 h-12 text-base')}
                        <div class="flex-1 min-w-0">
                            <div class="flex items-center justify-between gap-2">
                                <div class="flex items-center gap-1.5 min-w-0">
                                    ${p.is_pinned ? '<span class="text-xs" title="已置顶">📌</span>' : ''}
                                    <h3 class="font-bold text-base text-gray-800 group-hover:text-emerald-700 transition truncate">${escRel(p.name)}</h3>
                                    ${p.nickname ? `<span class="text-xs text-gray-400 truncate">(${escRel(p.nickname)})</span>` : ''}
                                </div>
                                <div class="flex items-center gap-1 shrink-0" onclick="event.stopPropagation()">
                                    <button data-toggle-pfav="${p.id}" data-val="${p.is_favorite ? '1' : '0'}" class="p-1 rounded-lg text-sm ${p.is_favorite ? 'text-amber-500 bg-amber-50' : 'text-gray-300 hover:text-amber-500 hover:bg-amber-50'}" title="${p.is_favorite ? '取消重点关注' : '重点关注'}">${p.is_favorite ? '★' : '☆'}</button>
                                    <button data-edit-person="${p.id}" class="p-1 rounded-lg text-xs text-gray-400 hover:text-blue-600 hover:bg-blue-50 opacity-0 group-hover:opacity-100 transition" title="编辑">✏️</button>
                                </div>
                            </div>
                            <div class="flex items-center gap-1.5 flex-wrap mt-1">
                                ${p.category ? `<span class="text-[11px] px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">${relCatIcon(p.category)} ${escRel(p.category)}</span>` : ''}
                                ${p.industry ? `<span class="text-[11px] px-2 py-0.5 rounded-full bg-sky-50 text-sky-700 border border-sky-100">${escRel(p.industry)}</span>` : ''}
                                ${p.city ? `<span class="text-[11px] text-gray-400">📍${escRel(p.city)}</span>` : ''}
                            </div>
                        </div>
                    </div>

                    <!-- 亲密度条 -->
                    <div class="mt-3.5 p-2.5 rounded-xl bg-gray-50/80 border border-gray-100">
                        <div class="flex items-center justify-between text-xs mb-1.5">
                            <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-medium ${tier.badge}">${tier.icon} ${tier.label}</span>
                            <span class="font-bold text-sm" style="color:${tier.color}">${p.intimacy} <span class="text-[10px] font-normal text-gray-400">/ 100</span></span>
                        </div>
                        <div class="h-1.5 bg-gray-200/80 rounded-full overflow-hidden">
                            <div class="h-full ${tier.bar} rounded-full transition-all" style="width:${p.intimacy}%"></div>
                        </div>
                    </div>

                    ${(p.company || p.role) ? `<div class="text-xs text-gray-500 mt-2.5 truncate">🏢 ${escRel([p.company, p.role].filter(Boolean).join(' · '))}</div>` : ''}

                    ${(p.interests && p.interests.length) ? `
                    <div class="flex items-center gap-1 flex-wrap mt-2.5" onclick="event.stopPropagation()">
                        ${p.interests.slice(0, 5).map(inName => `
                            <button data-chip-interest="${escRel(inName)}" class="text-[11px] px-2 py-0.5 rounded-full bg-emerald-50/70 text-emerald-700 hover:bg-emerald-100 transition">#${escRel(inName)}</button>
                        `).join('')}
                        ${p.interests.length > 5 ? `<span class="text-[10px] text-gray-400">+${p.interests.length - 5}</span>` : ''}
                    </div>` : ''}

                    ${p.notes ? `<p class="text-xs text-gray-400 mt-2 line-clamp-2 leading-relaxed">${escRel(p.notes)}</p>` : ''}
                </div>

                <div class="mt-3.5 pt-3 border-t border-gray-100 flex items-center justify-between text-xs" onclick="event.stopPropagation()">
                    <span class="${overdue ? 'text-rose-500 font-medium' : 'text-gray-400'}">
                        ${overdue ? '⏰ ' : '🕒 '}${escRel(lastText)}${p.contact_count ? ` · ${p.contact_count}次` : ''}
                    </span>
                    <button data-quick-inter="${p.id}" class="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-medium transition">+ 记来往</button>
                </div>
            </div>`;
        };

        view.innerHTML = `
        <div class="flex flex-wrap items-start justify-between gap-4 mb-5">
            <div>
                <h1 class="text-2xl font-bold text-gray-800">🤝 人际关系</h1>
                <p class="text-sm text-gray-400 mt-1">
                    共 ${stats ? stats.total_people : allPeople.length} 位联系人 ·
                    核心挚友 ${stats ? stats.core_count : 0} 位 ·
                    本月互动 ${stats ? stats.this_month_interactions : 0} 次 ·
                    平均亲密度 ${stats ? stats.avg_intimacy : 0}
                </p>
            </div>
            <div class="flex items-center gap-2 flex-wrap">
                <div class="flex bg-gray-100 rounded-lg p-0.5">
                    <button id="rel-mode-card" class="px-3 py-1.5 text-xs rounded-md ${f.viewMode === 'card' ? 'bg-white shadow-sm text-emerald-600 font-medium' : 'text-gray-500 hover:text-gray-700'}">▦ 卡片</button>
                    <button id="rel-mode-list" class="px-3 py-1.5 text-xs rounded-md ${f.viewMode === 'list' ? 'bg-white shadow-sm text-emerald-600 font-medium' : 'text-gray-500 hover:text-gray-700'}">☰ 列表</button>
                </div>
                <a href="/api/relation/export?format=md" class="px-3 py-2 text-xs text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50">⬇️ 导出 MD</a>
                <button id="relQuickInterBtn" class="px-3.5 py-2 text-xs bg-white border border-emerald-300 text-emerald-700 rounded-lg hover:bg-emerald-50 font-medium">💬 记一笔来往</button>
                <a href="#/relation/new" class="px-4 py-2 bg-emerald-500 text-white rounded-lg hover:bg-emerald-600 text-sm font-medium shadow-sm">+ 添加人物</a>
            </div>
        </div>

        ${(overdueCnt > 0 || bdayCnt > 0) ? `
        <div class="mb-4 flex flex-wrap items-center gap-2.5">
            ${overdueCnt > 0 ? `
            <button id="relOverdueBanner" class="flex items-center gap-2 px-3.5 py-2 rounded-xl border text-xs transition ${f.overdue ? 'bg-rose-500 text-white border-rose-500' : 'bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-100'}">
                <span>⏰ 有 <b>${overdueCnt}</b> 位联系人已久未联系，点击${f.overdue ? '取消' : ''}筛选</span>
            </button>` : ''}
            ${bdayCnt > 0 ? `
            <a href="#/relation/stats" class="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 hover:bg-amber-100 text-xs transition">
                <span>🎂 未来 30 天内有 <b>${bdayCnt}</b> 位好友生日 → 查看</span>
            </a>` : ''}
        </div>` : ''}

        <!-- 多维筛选栏 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-4 mb-5 space-y-3">
            <div class="flex flex-wrap items-center gap-2.5">
                <div class="relative flex-1 min-w-[200px]">
                    <input id="relSearchInput" type="text" value="${escRel(f.q)}" placeholder="搜索姓名、备注、行业、公司、兴趣、标签或城市..."
                        class="w-full pl-9 pr-8 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200 focus:border-emerald-400">
                    <span class="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm">🔍</span>
                    ${f.q ? '<button id="relSearchClear" class="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-sm">✕</button>' : ''}
                </div>
                <select id="relIndustrySel" class="px-3 py-2 text-xs border border-gray-200 rounded-xl bg-white text-gray-700">
                    <option value="">全部行业</option>
                    ${industries.map(ind => `<option value="${escRel(ind)}" ${f.industry === ind ? 'selected' : ''}>🏢 ${escRel(ind)}</option>`).join('')}
                </select>
                <select id="relInterestSel" class="px-3 py-2 text-xs border border-gray-200 rounded-xl bg-white text-gray-700">
                    <option value="">全部兴趣</option>
                    ${interests.map(inName => `<option value="${escRel(inName)}" ${f.interest === inName ? 'selected' : ''}>🎯 ${escRel(inName)}</option>`).join('')}
                </select>
                <select id="relSortSel" class="px-3 py-2 text-xs border border-gray-200 rounded-xl bg-white text-gray-700">
                    <option value="intimacy" ${f.sort === 'intimacy' ? 'selected' : ''}>按亲密度排序</option>
                    <option value="recent" ${f.sort === 'recent' ? 'selected' : ''}>按最近联系</option>
                    <option value="cold" ${f.sort === 'cold' ? 'selected' : ''}>按久未联系</option>
                    <option value="name" ${f.sort === 'name' ? 'selected' : ''}>按姓名排序</option>
                </select>
                <button id="relFavToggle" class="px-3 py-2 text-xs rounded-xl border transition ${f.favorite ? 'bg-amber-50 border-amber-300 text-amber-600 font-medium' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'}">
                    ${f.favorite ? '★ 重点关注' : '☆ 重点'}
                </button>
                ${hasFilter ? '<button id="relResetFilter" class="px-2.5 py-2 text-xs text-gray-500 hover:text-red-500">清空筛选</button>' : ''}
            </div>

            <!-- 亲密圈层筛选 -->
            <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-xs text-gray-400 mr-1">亲密度:</span>
                <button data-filter-tier="" class="chip ${!f.tier ? 'chip-active' : 'chip-normal'} !text-xs !py-1 !px-2.5">全部</button>
                ${REL_TIERS.map(t => `
                    <button data-filter-tier="${t.key}" class="chip ${f.tier === t.key ? 'chip-active' : 'chip-normal'} !text-xs !py-1 !px-2.5">${t.icon} ${t.label}</button>
                `).join('')}
            </div>

            <!-- 关系分类筛选 -->
            ${categories.length ? `
            <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-xs text-gray-400 mr-1">分类:</span>
                <button data-filter-cat="" class="chip ${!f.category ? 'chip-active' : 'chip-normal'} !text-xs !py-1 !px-2.5">全部</button>
                ${categories.map(c => `
                    <button data-filter-cat="${escRel(c)}" class="chip ${f.category === c ? 'chip-active' : 'chip-normal'} !text-xs !py-1 !px-2.5">${relCatIcon(c)} ${escRel(c)}</button>
                `).join('')}
            </div>` : ''}
        </div>

        ${hasFilter ? `<div class="text-xs text-gray-400 mb-3 px-1">当前筛选匹配 <span class="font-semibold text-gray-700">${filtered.length}</span> / ${allPeople.length} 位联系人</div>` : ''}

        ${allPeople.length === 0 ? `
        <div class="bg-white rounded-2xl border border-gray-100 p-16 text-center">
            <div class="text-6xl mb-4">🤝</div>
            <h2 class="text-lg font-semibold text-gray-700 mb-2">建立你的专属人际关系图谱</h2>
            <p class="text-gray-400 text-sm mb-6 max-w-md mx-auto">记录身边的朋友、同行、球友与贵人——管理亲密度、行业与共同兴趣、来往细节与联系提醒，让每段值得珍惜的关系都有温度。</p>
            <a href="#/relation/new" class="inline-block px-5 py-2.5 bg-emerald-500 text-white rounded-xl hover:bg-emerald-600 text-sm font-medium">+ 添加第一位联系人</a>
        </div>` : filtered.length === 0 ? `
        <div class="bg-white rounded-2xl border border-gray-100 p-14 text-center">
            <div class="text-5xl mb-3">🔍</div>
            <h2 class="text-base font-semibold text-gray-700 mb-1">没有符合条件的联系人</h2>
            <p class="text-gray-400 text-sm mb-4">试试切换筛选条件或搜索词</p>
            <button id="relEmptyReset" class="px-4 py-2 text-sm bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200">查看全部人物</button>
        </div>` : f.viewMode === 'list' ? `
        <div class="bg-white rounded-2xl border border-gray-100 divide-y divide-gray-100 overflow-hidden">
            ${filtered.map(renderPersonCard).join('')}
        </div>` : `
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            ${filtered.map(renderPersonCard).join('')}
        </div>`}`;

        const searchEl = $('#relSearchInput');
        if (searchEl) {
            searchEl.oninput = () => {
                window._relFilter.q = searchEl.value;
                draw();
                const next = $('#relSearchInput');
                if (next) { next.focus(); next.setSelectionRange(next.value.length, next.value.length); }
            };
        }
        $('#relSearchClear')?.addEventListener('click', () => { window._relFilter.q = ''; draw(); });
        $('#relIndustrySel')?.addEventListener('change', (e) => { window._relFilter.industry = e.target.value; draw(); });
        $('#relInterestSel')?.addEventListener('change', (e) => { window._relFilter.interest = e.target.value; draw(); });
        $('#relSortSel')?.addEventListener('change', (e) => { window._relFilter.sort = e.target.value; draw(); });
        $('#relFavToggle')?.addEventListener('click', () => { window._relFilter.favorite = !window._relFilter.favorite; draw(); });
        $('#relOverdueBanner')?.addEventListener('click', () => { window._relFilter.overdue = !window._relFilter.overdue; draw(); });

        const resetAll = () => {
            window._relFilter = { ...window._relFilter, q: '', category: '', industry: '', interest: '', tier: '', favorite: false, overdue: false };
            if (location.hash.includes('?')) history.replaceState(null, '', '#/relation');
            draw();
        };
        $('#relResetFilter')?.addEventListener('click', resetAll);
        $('#relEmptyReset')?.addEventListener('click', resetAll);

        $('#rel-mode-card')?.addEventListener('click', () => { window._relFilter.viewMode = 'card'; localStorage.setItem('rel-view-mode', 'card'); draw(); });
        $('#rel-mode-list')?.addEventListener('click', () => { window._relFilter.viewMode = 'list'; localStorage.setItem('rel-view-mode', 'list'); draw(); });
        $('#relQuickInterBtn')?.addEventListener('click', () => openRelationInteractionModal(allPeople, null, () => renderRelationList()));

        $$('[data-filter-tier]').forEach(b => b.onclick = () => { window._relFilter.tier = b.dataset.filterTier; draw(); });
        $$('[data-filter-cat]').forEach(b => b.onclick = () => { window._relFilter.category = b.dataset.filterCat; draw(); });
        $$('[data-chip-interest]').forEach(b => b.onclick = () => {
            const v = b.dataset.chipInterest;
            window._relFilter.interest = window._relFilter.interest === v ? '' : v;
            draw();
        });
        $$('[data-open-person]').forEach(el => el.onclick = () => { location.hash = `#/relation/detail/${el.dataset.openPerson}`; });
        $$('[data-edit-person]').forEach(b => b.onclick = () => { location.hash = `#/relation/edit/${b.dataset.editPerson}`; });
        $$('[data-quick-inter]').forEach(b => b.onclick = () => openRelationInteractionModal(allPeople, b.dataset.quickInter, () => renderRelationList()));
        $$('[data-toggle-pfav]').forEach(b => b.onclick = async () => {
            const pid = b.dataset.togglePfav;
            const nextVal = b.dataset.val !== '1';
            try {
                const updated = await api('PATCH', `/api/relation/people/${pid}`, { is_favorite: nextVal });
                const target = allPeople.find(x => String(x.id) === String(pid));
                if (target) Object.assign(target, updated);
                draw();
            } catch (err) { alert('操作失败：' + err.message); }
        });
    };

    draw();
}

// ========== 2. 新建 / 编辑人物页 (#/relation/new, #/relation/edit/:id) ==========
async function renderRelationEditor(id) {
    const view = $('#view');
    const isEdit = !!id;
    let person = null;
    if (isEdit) {
        const res = await api('GET', `/api/relation/people/${id}`);
        person = res?.person || res;
    }

    const state = {
        name: person?.name || '',
        nickname: person?.nickname || '',
        avatar: person?.avatar || '',
        gender: person?.gender || '',
        intimacy: person?.intimacy || 60,
        category: person?.category || '挚友闺蜜',
        industry: person?.industry || '',
        company: person?.company || '',
        role: person?.role || '',
        city: person?.city || '',
        interests: [...(person?.interests || [])],
        tags: [...(person?.tags || [])],
        phone: person?.phone || '',
        wechat: person?.wechat || '',
        birthday: person?.birthday || '',
        met_way: person?.met_way || '',
        met_date: person?.met_date || '',
        remind_days: person?.remind_days || 0,
        notes: person?.notes || '',
        is_favorite: !!person?.is_favorite,
        is_pinned: !!person?.is_pinned,
    };

    const backHref = isEdit ? `#/relation/detail/${id}` : '#/relation';
    const allInterestChoices = [...new Set([...REL_INTERESTS_PRESET, ...state.interests])];
    const allTagChoices = [...new Set([...REL_TAGS_PRESET, ...state.tags])];

    view.innerHTML = `
    <div class="max-w-4xl mx-auto">
        <div class="flex items-center justify-between mb-5">
            <div class="flex items-center gap-3">
                <a href="${backHref}" class="px-3 py-1.5 text-sm text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50">← 返回</a>
                <h1 class="text-xl font-bold text-gray-800">${isEdit ? '✏️ 编辑人物档案' : '➕ 添加联系人'}</h1>
            </div>
            <button id="relSaveTop" class="px-5 py-2 bg-emerald-500 text-white rounded-xl hover:bg-emerald-600 text-sm font-medium shadow-sm">💾 保存档案</button>
        </div>

        <div class="bg-white rounded-2xl border border-gray-100 p-6 space-y-6 shadow-sm">
            <!-- 基本资料 + 头像 -->
            <div class="flex flex-col sm:flex-row items-start gap-5">
                <div class="flex flex-col items-center gap-2 shrink-0">
                    <div id="relAvatarPreview">${relAvatarHtml(state, 'w-20 h-20 text-2xl')}</div>
                    <div class="flex items-center gap-1.5">
                        <label class="px-2.5 py-1 text-xs bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg cursor-pointer">
                            上传头像
                            <input id="relAvatarInput" type="file" accept="image/*" class="hidden">
                        </label>
                        <button id="relAvatarClear" type="button" class="px-2 py-1 text-xs text-gray-400 hover:text-red-500 ${state.avatar ? '' : 'hidden'}">清除</button>
                    </div>
                </div>
                <div class="flex-1 grid grid-cols-1 sm:grid-cols-3 gap-4 w-full">
                    <div>
                        <label class="block text-xs font-medium text-gray-500 mb-1">姓名 *</label>
                        <input id="rf_name" type="text" maxlength="40" value="${escRel(state.name)}" placeholder="真实姓名或常用称呼"
                            class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200">
                    </div>
                    <div>
                        <label class="block text-xs font-medium text-gray-500 mb-1">备注名 / 昵称</label>
                        <input id="rf_nickname" type="text" maxlength="40" value="${escRel(state.nickname)}" placeholder="如：老王 / 网球群群主"
                            class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200">
                    </div>
                    <div>
                        <label class="block text-xs font-medium text-gray-500 mb-1">性别</label>
                        <select id="rf_gender" class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl bg-white">
                            <option value="" ${!state.gender ? 'selected' : ''}>未填</option>
                            <option value="male" ${state.gender === 'male' ? 'selected' : ''}>男</option>
                            <option value="female" ${state.gender === 'female' ? 'selected' : ''}>女</option>
                        </select>
                    </div>
                </div>
            </div>

            <!-- 亲密度滑块 -->
            <div class="p-4 rounded-xl bg-gray-50 border border-gray-100">
                <div class="flex items-center justify-between mb-2">
                    <label class="text-xs font-semibold text-gray-600">❤️ 当前亲密度</label>
                    <div id="rf_intimacyBadge" class="flex items-center gap-2"></div>
                </div>
                <input id="rf_intimacy" type="range" min="1" max="100" value="${state.intimacy}" class="w-full accent-emerald-500 cursor-pointer">
                <div class="flex justify-between text-[10px] text-gray-400 mt-1">
                    <span>1 渐行渐远</span><span>35 点头之交</span><span>55 熟悉朋友</span><span>75 亲密来往</span><span>100 挚友至亲</span>
                </div>
            </div>

            <!-- 关系分类 -->
            <div>
                <label class="block text-xs font-medium text-gray-500 mb-2">👥 关系分类</label>
                <div id="rf_catChips" class="flex flex-wrap gap-1.5 mb-2"></div>
                <input id="rf_category" type="text" maxlength="20" value="${escRel(state.category)}" placeholder="可直接点选上方分类，或输入自定义分类"
                    class="w-full sm:w-72 px-3 py-1.5 text-xs border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-200">
            </div>

            <!-- 行业与职业 -->
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                <div>
                    <label class="block text-xs font-medium text-gray-500 mb-1">🏢 所属行业</label>
                    <input id="rf_industry" type="text" list="rf_indList" value="${escRel(state.industry)}" placeholder="如：互联网/IT、金融"
                        class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200">
                    <datalist id="rf_indList">${REL_INDUSTRIES.map(i => `<option value="${escRel(i)}">`).join('')}</datalist>
                </div>
                <div>
                    <label class="block text-xs font-medium text-gray-500 mb-1">公司 / 机构</label>
                    <input id="rf_company" type="text" value="${escRel(state.company)}" placeholder="所在公司或组织"
                        class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200">
                </div>
                <div>
                    <label class="block text-xs font-medium text-gray-500 mb-1">职位 / 擅长领域</label>
                    <input id="rf_role" type="text" value="${escRel(state.role)}" placeholder="如：架构师 / 网球教练"
                        class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200">
                </div>
                <div>
                    <label class="block text-xs font-medium text-gray-500 mb-1">📍 所在城市</label>
                    <input id="rf_city" type="text" value="${escRel(state.city)}" placeholder="如：上海"
                        class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200">
                </div>
            </div>

            <!-- 兴趣爱好 -->
            <div>
                <label class="block text-xs font-medium text-gray-500 mb-2">🎯 兴趣爱好（可多选，便于按兴趣圈子筛选）</label>
                <div id="rf_interestChips" class="flex flex-wrap gap-1.5 mb-2"></div>
                <div class="flex items-center gap-2 max-w-sm">
                    <input id="rf_newInterest" type="text" maxlength="20" placeholder="输入自定义兴趣后按回车添加"
                        class="flex-1 px-3 py-1.5 text-xs border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-200">
                    <button id="rf_addInterestBtn" type="button" class="px-3 py-1.5 text-xs bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg">+ 添加</button>
                </div>
            </div>

            <!-- 特征标签 -->
            <div>
                <label class="block text-xs font-medium text-gray-500 mb-2">🏷️ 印象与特征标签</label>
                <div id="rf_tagChips" class="flex flex-wrap gap-1.5 mb-2"></div>
                <div class="flex items-center gap-2 max-w-sm">
                    <input id="rf_newTag" type="text" maxlength="20" placeholder="输入自定义标签后按回车添加"
                        class="flex-1 px-3 py-1.5 text-xs border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-200">
                    <button id="rf_addTagBtn" type="button" class="px-3 py-1.5 text-xs bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg">+ 添加</button>
                </div>
            </div>

            <!-- 联系信息 & 维系提醒 -->
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                <div>
                    <label class="block text-xs font-medium text-gray-500 mb-1">📱 手机号</label>
                    <input id="rf_phone" type="text" value="${escRel(state.phone)}" placeholder="可选"
                        class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl">
                </div>
                <div>
                    <label class="block text-xs font-medium text-gray-500 mb-1">💬 微信号</label>
                    <input id="rf_wechat" type="text" value="${escRel(state.wechat)}" placeholder="可选"
                        class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl">
                </div>
                <div>
                    <label class="block text-xs font-medium text-gray-500 mb-1">🎂 生日（YYYY-MM-DD 或 MM-DD）</label>
                    <input id="rf_birthday" type="text" value="${escRel(state.birthday)}" placeholder="如：1990-08-15 或 08-15"
                        class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl">
                </div>
                <div>
                    <label class="block text-xs font-medium text-gray-500 mb-1">🌱 认识契机 / 途径</label>
                    <input id="rf_metWay" type="text" value="${escRel(state.met_way)}" placeholder="如：网球群 / 前公司同事 / 朋友介绍"
                        class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl">
                </div>
                <div>
                    <label class="block text-xs font-medium text-gray-500 mb-1">📅 认识日期</label>
                    <input id="rf_metDate" type="date" value="${escRel(state.met_date)}"
                        class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl">
                </div>
                <div>
                    <label class="block text-xs font-medium text-gray-500 mb-1">⏰ 联系提醒周期</label>
                    <select id="rf_remind" class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl bg-white">
                        <option value="0" ${state.remind_days === 0 ? 'selected' : ''}>不提醒</option>
                        <option value="14" ${state.remind_days === 14 ? 'selected' : ''}>每 14 天提醒一次</option>
                        <option value="30" ${state.remind_days === 30 ? 'selected' : ''}>每 30 天提醒一次</option>
                        <option value="60" ${state.remind_days === 60 ? 'selected' : ''}>每 60 天提醒一次</option>
                        <option value="90" ${state.remind_days === 90 ? 'selected' : ''}>每 90 天提醒一次</option>
                        <option value="180" ${state.remind_days === 180 ? 'selected' : ''}>每半年提醒一次</option>
                    </select>
                </div>
            </div>

            <!-- 备注 -->
            <div>
                <label class="block text-xs font-medium text-gray-500 mb-1">📝 个人备注（性格特点 / 饮食忌讳 / 送礼灵感 / 家庭近况）</label>
                <textarea id="rf_notes" rows="4" placeholder="记下对方在意的事、喜欢的礼物、聊天雷区等细节..."
                    class="w-full px-3.5 py-2.5 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200 resize-y">${escRel(state.notes)}</textarea>
            </div>

            <div class="pt-3 border-t border-gray-100 flex flex-wrap items-center justify-between gap-3">
                <div class="flex items-center gap-5">
                    <label class="inline-flex items-center gap-2 text-sm text-gray-600 cursor-pointer">
                        <input id="rf_fav" type="checkbox" ${state.is_favorite ? 'checked' : ''} class="rounded text-amber-500">
                        <span>⭐ 重点关注（超 45 天未联系自动提醒）</span>
                    </label>
                    <label class="inline-flex items-center gap-2 text-sm text-gray-600 cursor-pointer">
                        <input id="rf_pin" type="checkbox" ${state.is_pinned ? 'checked' : ''} class="rounded text-emerald-500">
                        <span>📌 列表置顶</span>
                    </label>
                </div>
                <div class="flex items-center gap-2">
                    <a href="${backHref}" class="px-4 py-2 text-sm text-gray-600 border border-gray-200 rounded-xl hover:bg-gray-50">取消</a>
                    <button id="relSaveBottom" class="px-5 py-2 bg-emerald-500 text-white rounded-xl hover:bg-emerald-600 text-sm font-medium">💾 保存档案</button>
                </div>
            </div>
        </div>
    </div>`;

    const syncIntimacy = () => {
        const val = parseInt($('#rf_intimacy').value, 10) || 50;
        state.intimacy = val;
        const tier = relTierMeta(val);
        $('#rf_intimacyBadge').innerHTML = `
            <span class="px-2.5 py-0.5 rounded-full border text-xs font-medium ${tier.badge}">${tier.icon} ${tier.label}</span>
            <span class="text-base font-bold" style="color:${tier.color}">${val}</span>`;
    };
    $('#rf_intimacy').oninput = syncIntimacy;
    syncIntimacy();

    const renderCatChips = () => {
        const cur = $('#rf_category').value.trim();
        $('#rf_catChips').innerHTML = REL_CATEGORIES.map(c => `
            <button type="button" data-pick-rcat="${escRel(c.name)}" class="chip ${cur === c.name ? 'chip-active' : 'chip-normal'} !text-xs !py-1 !px-2.5">${c.icon} ${escRel(c.name)}</button>
        `).join('');
        $$('[data-pick-rcat]').forEach(b => b.onclick = () => {
            $('#rf_category').value = b.dataset.pickRcat;
            renderCatChips();
        });
    };
    $('#rf_category').oninput = renderCatChips;
    renderCatChips();

    const renderInterestChips = () => {
        $('#rf_interestChips').innerHTML = allInterestChoices.map(name => `
            <button type="button" data-pick-int="${escRel(name)}" class="chip ${state.interests.includes(name) ? 'chip-active' : 'chip-normal'} !text-xs !py-1 !px-2.5">🎯 ${escRel(name)}</button>
        `).join('');
        $$('[data-pick-int]').forEach(b => b.onclick = () => {
            const v = b.dataset.pickInt;
            if (state.interests.includes(v)) state.interests = state.interests.filter(x => x !== v);
            else state.interests.push(v);
            renderInterestChips();
        });
    };
    renderInterestChips();

    const addCustomInterest = () => {
        const inp = $('#rf_newInterest');
        const v = inp.value.trim();
        if (!v) return;
        if (!allInterestChoices.includes(v)) allInterestChoices.push(v);
        if (!state.interests.includes(v)) state.interests.push(v);
        inp.value = '';
        renderInterestChips();
    };
    $('#rf_addInterestBtn').onclick = addCustomInterest;
    $('#rf_newInterest').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); addCustomInterest(); } };

    const renderTagChips = () => {
        $('#rf_tagChips').innerHTML = allTagChoices.map(name => `
            <button type="button" data-pick-rtag="${escRel(name)}" class="chip ${state.tags.includes(name) ? 'chip-active' : 'chip-normal'} !text-xs !py-1 !px-2.5"># ${escRel(name)}</button>
        `).join('');
        $$('[data-pick-rtag]').forEach(b => b.onclick = () => {
            const v = b.dataset.pickRtag;
            if (state.tags.includes(v)) state.tags = state.tags.filter(x => x !== v);
            else state.tags.push(v);
            renderTagChips();
        });
    };
    renderTagChips();

    const addCustomTag = () => {
        const inp = $('#rf_newTag');
        const v = inp.value.trim();
        if (!v) return;
        if (!allTagChoices.includes(v)) allTagChoices.push(v);
        if (!state.tags.includes(v)) state.tags.push(v);
        inp.value = '';
        renderTagChips();
    };
    $('#rf_addTagBtn').onclick = addCustomTag;
    $('#rf_newTag').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); addCustomTag(); } };

    // 头像上传
    $('#relAvatarInput').onchange = async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const fd = new FormData();
        fd.append('file', file);
        try {
            const res = await fetch('/api/relation/avatar/upload', { method: 'POST', body: fd });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || '上传失败');
            state.avatar = data.path;
            $('#relAvatarPreview').innerHTML = relAvatarHtml({ ...state, name: $('#rf_name').value || state.name }, 'w-20 h-20 text-2xl');
            $('#relAvatarClear').classList.remove('hidden');
        } catch (err) {
            alert('头像上传失败：' + err.message);
        }
        e.target.value = '';
    };
    $('#relAvatarClear').onclick = () => {
        state.avatar = '';
        $('#relAvatarPreview').innerHTML = relAvatarHtml({ ...state, name: $('#rf_name').value || '?' }, 'w-20 h-20 text-2xl');
        $('#relAvatarClear').classList.add('hidden');
    };
    $('#rf_name').oninput = () => {
        if (!state.avatar) {
            $('#relAvatarPreview').innerHTML = relAvatarHtml({ ...state, name: $('#rf_name').value || '?' }, 'w-20 h-20 text-2xl');
        }
    };

    const doSave = async () => {
        const name = $('#rf_name').value.trim();
        if (!name) { alert('请填写姓名'); return; }
        const payload = {
            name,
            nickname: $('#rf_nickname').value.trim(),
            avatar: state.avatar,
            gender: $('#rf_gender').value,
            intimacy: parseInt($('#rf_intimacy').value, 10) || 50,
            category: $('#rf_category').value.trim(),
            industry: $('#rf_industry').value.trim(),
            company: $('#rf_company').value.trim(),
            role: $('#rf_role').value.trim(),
            city: $('#rf_city').value.trim(),
            interests: state.interests,
            tags: state.tags,
            phone: $('#rf_phone').value.trim(),
            wechat: $('#rf_wechat').value.trim(),
            birthday: $('#rf_birthday').value.trim(),
            met_way: $('#rf_metWay').value.trim(),
            met_date: $('#rf_metDate').value,
            remind_days: parseInt($('#rf_remind').value, 10) || 0,
            notes: $('#rf_notes').value,
            is_favorite: $('#rf_fav').checked,
            is_pinned: $('#rf_pin').checked,
        };
        try {
            const saved = isEdit
                ? await api('PUT', `/api/relation/people/${id}`, payload)
                : await api('POST', '/api/relation/people', payload);
            location.hash = `#/relation/detail/${saved.id}`;
        } catch (err) {
            alert('保存失败：' + err.message);
        }
    };
    $('#relSaveTop').onclick = doSave;
    $('#relSaveBottom').onclick = doSave;
}

// ========== 3. 人物详情页 (#/relation/detail/:id) ==========
async function renderRelationDetail(id) {
    const view = $('#view');
    const data = await api('GET', `/api/relation/people/${id}`);
    const p = data.person;
    const interactions = data.interactions || [];
    const tier = relTierMeta(p.intimacy);
    const overdue = relIsOverdue(p);

    const genderText = p.gender === 'male' ? '男' : p.gender === 'female' ? '女' : '';

    view.innerHTML = `
    <div class="max-w-4xl mx-auto space-y-5">
        <div class="flex flex-wrap items-center justify-between gap-3">
            <a href="#/relation" class="px-3 py-1.5 text-sm text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50">← 返回人物档案</a>
            <div class="flex items-center gap-2 flex-wrap">
                <button id="rdInterBtn" class="px-3.5 py-1.5 text-sm bg-emerald-500 text-white rounded-lg hover:bg-emerald-600 font-medium shadow-sm">💬 记一笔来往</button>
                <button id="rdFavBtn" class="px-3 py-1.5 text-sm rounded-lg border ${p.is_favorite ? 'bg-amber-50 border-amber-300 text-amber-600' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'}">
                    ${p.is_favorite ? '★ 重点关注' : '☆ 重点'}
                </button>
                <a href="#/relation/edit/${p.id}" class="px-3.5 py-1.5 text-sm bg-blue-500 text-white rounded-lg hover:bg-blue-600">✏️ 编辑</a>
                <button id="rdDelBtn" class="px-3 py-1.5 text-sm text-red-600 bg-white border border-red-200 rounded-lg hover:bg-red-50">删除</button>
            </div>
        </div>

        <!-- 人物名片 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-6 shadow-sm">
            <div class="flex flex-col sm:flex-row items-start gap-5">
                ${relAvatarHtml(p, 'w-20 h-20 text-2xl')}
                <div class="flex-1 min-w-0 w-full">
                    <div class="flex flex-wrap items-center gap-2">
                        <h1 class="text-2xl font-bold text-gray-900">${escRel(p.name)}</h1>
                        ${p.nickname ? `<span class="text-sm text-gray-400">(${escRel(p.nickname)})</span>` : ''}
                        ${genderText ? `<span class="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-500">${genderText}</span>` : ''}
                        ${p.category ? `<a href="#/relation?category=${encodeURIComponent(p.category)}" class="text-xs px-2.5 py-0.5 rounded-full bg-gray-100 hover:bg-emerald-50 hover:text-emerald-700 text-gray-600">${relCatIcon(p.category)} ${escRel(p.category)}</a>` : ''}
                        ${p.industry ? `<a href="#/relation?industry=${encodeURIComponent(p.industry)}" class="text-xs px-2.5 py-0.5 rounded-full bg-sky-50 text-sky-700 border border-sky-100">🏢 ${escRel(p.industry)}</a>` : ''}
                    </div>
                    <div class="text-sm text-gray-500 mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
                        ${(p.company || p.role) ? `<span>💼 ${escRel([p.company, p.role].filter(Boolean).join(' · '))}</span>` : ''}
                        ${p.city ? `<span>📍 ${escRel(p.city)}</span>` : ''}
                        <span class="${overdue ? 'text-rose-500 font-medium' : ''}">${overdue ? '⏰ ' : '🕒 '}${escRel(relLastContactText(p))}（共 ${p.contact_count || 0} 次）</span>
                    </div>

                    <!-- 亲密度仪表盘 + 快捷微调 -->
                    <div class="mt-4 p-3.5 rounded-xl bg-gray-50 border border-gray-100">
                        <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
                            <div class="flex items-center gap-2">
                                <span class="px-2.5 py-0.5 rounded-full border text-xs font-medium ${tier.badge}">${tier.icon} ${tier.label}</span>
                                <span class="text-lg font-bold" style="color:${tier.color}">${p.intimacy} <span class="text-xs font-normal text-gray-400">/ 100</span></span>
                            </div>
                            <div class="flex items-center gap-1">
                                <span class="text-[11px] text-gray-400 mr-1">快捷微调:</span>
                                ${[-5, -1, 1, 5].map(d => `
                                    <button data-nudge-int="${d}" class="px-2 py-0.5 text-xs rounded-lg bg-white border border-gray-200 hover:border-emerald-300 ${d > 0 ? 'text-emerald-600' : 'text-rose-500'}">${d > 0 ? '+' + d : d}</button>
                                `).join('')}
                            </div>
                        </div>
                        <div class="h-2 bg-gray-200 rounded-full overflow-hidden">
                            <div class="h-full ${tier.bar} rounded-full transition-all" style="width:${p.intimacy}%"></div>
                        </div>
                    </div>
                </div>
            </div>

            <!-- 详细信息网格 -->
            <div class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 mt-5 pt-5 border-t border-gray-100 text-xs">
                ${p.phone ? `<div class="p-2.5 rounded-lg bg-gray-50"><span class="text-gray-400">📱 手机：</span><span class="text-gray-700 font-medium select-all">${escRel(p.phone)}</span></div>` : ''}
                ${p.wechat ? `<div class="p-2.5 rounded-lg bg-gray-50"><span class="text-gray-400">💬 微信：</span><span class="text-gray-700 font-medium select-all">${escRel(p.wechat)}</span></div>` : ''}
                ${p.birthday ? `<div class="p-2.5 rounded-lg bg-gray-50"><span class="text-gray-400">🎂 生日：</span><span class="text-gray-700 font-medium">${escRel(p.birthday)}</span></div>` : ''}
                ${p.met_way ? `<div class="p-2.5 rounded-lg bg-gray-50"><span class="text-gray-400">🌱 认识途径：</span><span class="text-gray-700">${escRel(p.met_way)}</span></div>` : ''}
                ${p.met_date ? `<div class="p-2.5 rounded-lg bg-gray-50"><span class="text-gray-400">📅 认识日期：</span><span class="text-gray-700">${escRel(p.met_date)}</span></div>` : ''}
                ${p.remind_days > 0 ? `<div class="p-2.5 rounded-lg bg-gray-50"><span class="text-gray-400">⏰ 联系提醒：</span><span class="text-gray-700">每 ${p.remind_days} 天</span></div>` : ''}
            </div>

            ${(p.interests && p.interests.length) || (p.tags && p.tags.length) ? `
            <div class="mt-4 space-y-2">
                ${p.interests && p.interests.length ? `
                <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="text-xs text-gray-400">🎯 兴趣：</span>
                    ${p.interests.map(x => `<a href="#/relation?interest=${encodeURIComponent(x)}" class="text-xs px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 hover:bg-emerald-100">#${escRel(x)}</a>`).join('')}
                </div>` : ''}
                ${p.tags && p.tags.length ? `
                <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="text-xs text-gray-400">🏷️ 印象：</span>
                    ${p.tags.map(x => `<span class="text-xs px-2.5 py-0.5 rounded-full bg-gray-100 text-gray-600">${escRel(x)}</span>`).join('')}
                </div>` : ''}
            </div>` : ''}

            ${p.notes ? `
            <div class="mt-4 pt-4 border-t border-gray-100">
                <div class="text-xs text-gray-400 mb-1.5">📝 个人备注</div>
                <div class="text-sm text-gray-700 leading-7 whitespace-pre-wrap">${escRel(p.notes)}</div>
            </div>` : ''}
        </div>

        ${interactions.length >= 2 ? `
        <div class="bg-white rounded-2xl border border-gray-100 p-5 shadow-sm">
            <div class="text-sm font-semibold text-gray-700 mb-2">📈 亲密度变化轨迹</div>
            <div id="rdIntimacyChart" style="height:200px;"></div>
        </div>` : ''}

        <!-- 来往互动记录 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-6 shadow-sm">
            <div class="flex items-center justify-between mb-4">
                <h2 class="text-base font-bold text-gray-800">💬 来往互动记录（${interactions.length}）</h2>
                <button id="rdInterBtn2" class="px-3 py-1.5 text-xs bg-emerald-50 text-emerald-700 hover:bg-emerald-100 rounded-lg font-medium">+ 记录一次来往</button>
            </div>
            ${interactions.length === 0 ? `
            <div class="text-center py-10 text-gray-400 text-sm">
                <div class="text-3xl mb-2">☕</div>
                <div>还没有与 ${escRel(p.name)} 的来往记录，点右上角记下第一次互动吧</div>
            </div>` : `
            <div class="space-y-3">
                ${interactions.map(it => `
                <div class="p-4 rounded-xl bg-gray-50/70 border border-gray-100 hover:border-emerald-200 transition group">
                    <div class="flex items-start justify-between gap-2">
                        <div class="flex items-center gap-2 flex-wrap">
                            <span class="text-xs font-semibold text-gray-700 font-mono">📅 ${escRel(it.event_date)}</span>
                            <span class="text-xs px-2 py-0.5 rounded-full bg-white border border-gray-200 text-gray-600">${relKindIcon(it.kind)} ${escRel(it.kind)}</span>
                            ${it.intimacy_delta !== 0 ? `<span class="text-xs font-semibold px-2 py-0.5 rounded-full ${it.intimacy_delta > 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-600'}">${it.intimacy_delta > 0 ? '+' + it.intimacy_delta + ' 升温' : it.intimacy_delta + ' 降温'}</span>` : ''}
                            ${it.location ? `<span class="text-xs text-gray-400">📍 ${escRel(it.location)}</span>` : ''}
                            ${it.gift_note ? `<span class="text-xs text-amber-600">🎁 ${escRel(it.gift_note)}</span>` : ''}
                        </div>
                        <button data-del-inter="${it.id}" class="text-xs text-gray-300 hover:text-red-500 opacity-0 group-hover:opacity-100 transition">删除</button>
                    </div>
                    ${it.title ? `<div class="text-sm font-semibold text-gray-800 mt-1.5">${escRel(it.title)}</div>` : ''}
                    ${it.content ? `<div class="text-sm text-gray-600 mt-1 whitespace-pre-wrap leading-relaxed">${escRel(it.content)}</div>` : ''}
                </div>`).join('')}
            </div>`}
        </div>
    </div>`;

    const openAdd = () => openRelationInteractionModal([p], p.id, () => renderRelationDetail(id));
    $('#rdInterBtn').onclick = openAdd;
    $('#rdInterBtn2').onclick = openAdd;

    $$('[data-nudge-int]').forEach(btn => {
        btn.onclick = async () => {
            const nextVal = Math.max(1, Math.min(100, p.intimacy + parseInt(btn.dataset.nudgeInt, 10)));
            try {
                await api('PATCH', `/api/relation/people/${p.id}`, { intimacy: nextVal });
                renderRelationDetail(id);
            } catch (err) { alert('更新失败：' + err.message); }
        };
    });

    $('#rdFavBtn').onclick = async () => {
        try {
            await api('PATCH', `/api/relation/people/${p.id}`, { is_favorite: !p.is_favorite });
            renderRelationDetail(id);
        } catch (err) { alert('操作失败：' + err.message); }
    };

    $('#rdDelBtn').onclick = async () => {
        const ok = typeof confirmDialog === 'function'
            ? await confirmDialog(`确定删除「${p.name}」及其全部来往记录吗？`, '删除', true)
            : confirm(`确定删除「${p.name}」及其全部来往记录吗？`);
        if (!ok) return;
        try {
            await api('DELETE', `/api/relation/people/${p.id}`);
            location.hash = '#/relation';
        } catch (err) { alert('删除失败：' + err.message); }
    };

    $$('[data-del-inter]').forEach(btn => {
        btn.onclick = async () => {
            if (!confirm('删除这条来往记录？')) return;
            try {
                await api('DELETE', `/api/relation/interactions/${btn.dataset.delInter}`);
                renderRelationDetail(id);
            } catch (err) { alert('删除失败：' + err.message); }
        };
    });

    // 渲染亲密度走势图
    if (interactions.length >= 2 && typeof echarts !== 'undefined' && $('#rdIntimacyChart')) {
        const ordered = [...interactions].reverse();
        const chart = echarts.init($('#rdIntimacyChart'));
        chart.setOption({
            tooltip: { trigger: 'axis' },
            grid: { left: 36, right: 20, top: 18, bottom: 28 },
            xAxis: { type: 'category', data: ordered.map(x => x.event_date), axisLabel: { fontSize: 11, color: '#9ca3af' } },
            yAxis: { type: 'value', min: 0, max: 100, axisLabel: { fontSize: 11, color: '#9ca3af' } },
            series: [{
                name: '亲密度',
                type: 'line',
                smooth: true,
                data: ordered.map(x => x.intimacy_after || p.intimacy),
                lineStyle: { color: '#10b981', width: 2.5 },
                itemStyle: { color: '#10b981' },
                areaStyle: { color: 'rgba(16,185,129,0.12)' },
            }],
        });
    }
}

// ========== 4. 圈层与分类视图 (#/relation/groups) ==========
async function renderRelationGroups() {
    const view = $('#view');
    const people = await api('GET', '/api/relation/people').catch(() => []);
    let activeTab = sessionStorage.getItem('rel-groups-tab') || 'category';

    const draw = () => {
        const groups = [];
        const addGroup = (key, title, icon, filterParam, list) => {
            if (!list.length) return;
            const avg = Math.round(list.reduce((s, p) => s + (p.intimacy || 0), 0) / list.length);
            groups.push({ key, title, icon, filterParam, list, avg });
        };

        if (activeTab === 'category') {
            const map = {};
            people.forEach(p => {
                const k = p.category || '未分类';
                (map[k] = map[k] || []).push(p);
            });
            Object.entries(map).sort((a, b) => b[1].length - a[1].length).forEach(([k, list]) => {
                addGroup(k, k, relCatIcon(k), k === '未分类' ? '' : `category=${encodeURIComponent(k)}`, list);
            });
        } else if (activeTab === 'industry') {
            const map = {};
            people.forEach(p => {
                const k = p.industry || '未填行业';
                (map[k] = map[k] || []).push(p);
            });
            Object.entries(map).sort((a, b) => b[1].length - a[1].length).forEach(([k, list]) => {
                addGroup(k, k, '🏢', k === '未填行业' ? '' : `industry=${encodeURIComponent(k)}`, list);
            });
        } else if (activeTab === 'interest') {
            const map = {};
            people.forEach(p => {
                (p.interests || []).forEach(inName => {
                    (map[inName] = map[inName] || []).push(p);
                });
            });
            Object.entries(map).sort((a, b) => b[1].length - a[1].length).forEach(([k, list]) => {
                addGroup(k, k, '🎯', `interest=${encodeURIComponent(k)}`, list);
            });
        } else if (activeTab === 'tier') {
            REL_TIERS.forEach(t => {
                const list = people.filter(p => relTierMeta(p.intimacy).key === t.key);
                addGroup(t.key, `${t.label}（${t.min}-${t.max}）`, t.icon, `tier=${t.key}`, list);
            });
        }

        const tabs = [
            { key: 'category', label: '👥 按关系分类' },
            { key: 'industry', label: '🏢 按行业分布' },
            { key: 'interest', label: '🎯 按兴趣圈子' },
            { key: 'tier',     label: '❤️ 按亲密圈层' },
        ];

        view.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-4 mb-5">
            <div>
                <h1 class="text-2xl font-bold text-gray-800">🎯 圈层与分类</h1>
                <p class="text-sm text-gray-400 mt-1">从关系、行业、共同兴趣和亲密度四个维度俯瞰你的人际网络</p>
            </div>
            <a href="#/relation/new" class="px-4 py-2 bg-emerald-500 text-white rounded-lg hover:bg-emerald-600 text-sm font-medium">+ 添加人物</a>
        </div>

        <div class="flex items-center gap-2 flex-wrap mb-5">
            ${tabs.map(t => `
                <button data-rg-tab="${t.key}" class="px-4 py-2 text-sm rounded-xl border transition ${activeTab === t.key ? 'bg-emerald-500 text-white border-emerald-500 font-medium shadow-sm' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'}">${t.label}</button>
            `).join('')}
        </div>

        ${groups.length === 0 ? `
        <div class="bg-white rounded-2xl border border-gray-100 p-16 text-center text-gray-400">
            <div class="text-5xl mb-3">🌐</div>
            <div class="text-sm">当前维度还没有分组数据，先去添加联系人并填写行业/兴趣吧</div>
        </div>` : `
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            ${groups.map(g => `
            <div class="bg-white rounded-2xl border border-gray-100 p-5 shadow-sm hover:border-emerald-200 transition">
                <div class="flex items-center justify-between gap-2 mb-3.5">
                    <div class="flex items-center gap-2">
                        <span class="text-xl">${g.icon}</span>
                        <h3 class="font-bold text-gray-800">${escRel(g.title)}</h3>
                        <span class="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 font-medium">${g.list.length} 人</span>
                    </div>
                    <div class="flex items-center gap-3 text-xs">
                        <span class="text-gray-400">均亲密度 <b class="text-emerald-600">${g.avg}</b></span>
                        ${g.filterParam ? `<a href="#/relation?${g.filterParam}" class="text-emerald-600 hover:underline">筛选 →</a>` : ''}
                    </div>
                </div>
                <div class="flex flex-wrap gap-2">
                    ${g.list.map(p => {
                        const t = relTierMeta(p.intimacy);
                        return `
                        <a href="#/relation/detail/${p.id}" class="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-gray-50 hover:bg-emerald-50 border border-gray-100 hover:border-emerald-200 transition">
                            ${relAvatarHtml(p, 'w-7 h-7 text-xs')}
                            <div class="text-xs">
                                <span class="font-medium text-gray-800">${escRel(p.name)}</span>
                                <span class="ml-1 font-bold" style="color:${t.color}">${p.intimacy}</span>
                            </div>
                        </a>`;
                    }).join('')}
                </div>
            </div>`).join('')}
        </div>`}`;

        $$('[data-rg-tab]').forEach(btn => {
            btn.onclick = () => {
                activeTab = btn.dataset.rgTab;
                sessionStorage.setItem('rel-groups-tab', activeTab);
                draw();
            };
        });
    };

    draw();
}

// ========== 5. 全量来往记录时间线 (#/relation/interactions) ==========
async function renderRelationInteractions() {
    const view = $('#view');
    const [interactions, people] = await Promise.all([
        api('GET', '/api/relation/interactions').catch(() => []),
        api('GET', '/api/relation/people').catch(() => []),
    ]);

    let filterKind = '';
    let filterPerson = '';
    let q = '';

    const draw = () => {
        const qLower = q.trim().toLowerCase();
        const filtered = (interactions || []).filter(it => {
            if (filterKind && it.kind !== filterKind) return false;
            if (filterPerson && String(it.person_id) !== filterPerson) return false;
            if (qLower) {
                const hay = [it.person_name, it.title, it.content, it.location, it.kind, it.gift_note].join(' ').toLowerCase();
                if (!hay.includes(qLower)) return false;
            }
            return true;
        });

        const groups = [];
        const gMap = {};
        filtered.forEach(it => {
            const ym = (it.event_date || '').slice(0, 7) || '未知日期';
            if (!gMap[ym]) { gMap[ym] = { ym, items: [] }; groups.push(gMap[ym]); }
            gMap[ym].items.push(it);
        });

        view.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-4 mb-5">
            <div>
                <h1 class="text-2xl font-bold text-gray-800">💬 来往记录</h1>
                <p class="text-sm text-gray-400 mt-1">共记录 ${interactions.length} 次人际互动，沉淀每一次值得回味的见面与交流</p>
            </div>
            <button id="riAddTop" class="px-4 py-2 bg-emerald-500 text-white rounded-lg hover:bg-emerald-600 text-sm font-medium shadow-sm">+ 记一笔来往</button>
        </div>

        <div class="bg-white rounded-2xl border border-gray-100 p-4 mb-5 space-y-3">
            <div class="flex flex-wrap items-center gap-2.5">
                <div class="relative flex-1 min-w-[200px]">
                    <input id="riSearch" type="text" value="${escRel(q)}" placeholder="搜索人物、主题、地点或互动内容..."
                        class="w-full pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200">
                    <span class="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm">🔍</span>
                </div>
                <select id="riPersonSel" class="px-3 py-2 text-xs border border-gray-200 rounded-xl bg-white text-gray-700">
                    <option value="">全部人物</option>
                    ${people.map(p => `<option value="${p.id}" ${filterPerson === String(p.id) ? 'selected' : ''}>${escRel(p.name)}</option>`).join('')}
                </select>
            </div>
            <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-xs text-gray-400 mr-1">方式:</span>
                <button data-rik="" class="chip ${!filterKind ? 'chip-active' : 'chip-normal'} !text-xs !py-1 !px-2.5">全部</button>
                ${REL_INTERACTION_KINDS.map(k => `
                    <button data-rik="${escRel(k.name)}" class="chip ${filterKind === k.name ? 'chip-active' : 'chip-normal'} !text-xs !py-1 !px-2.5">${k.icon} ${escRel(k.name)}</button>
                `).join('')}
            </div>
        </div>

        ${filtered.length === 0 ? `
        <div class="bg-white rounded-2xl border border-gray-100 p-16 text-center text-gray-400">
            <div class="text-5xl mb-3">💬</div>
            <div class="text-sm mb-4">还没有符合条件的来往记录</div>
            <button id="riAddEmpty" class="px-4 py-2 bg-emerald-500 text-white rounded-xl text-sm hover:bg-emerald-600">+ 记第一笔来往</button>
        </div>` : groups.map(g => `
        <div class="mb-6">
            <div class="text-xs font-semibold text-gray-400 mb-2.5 flex items-center justify-between px-1">
                <span>${escRel(g.ym.replace('-', '年') + '月')}</span>
                <span>${g.items.length} 次</span>
            </div>
            <div class="space-y-3">
                ${g.items.map(it => `
                <div class="bg-white rounded-2xl border border-gray-100 p-4 hover:border-emerald-200 transition group">
                    <div class="flex items-start gap-3">
                        <a href="#/relation/detail/${it.person_id}" class="shrink-0">
                            ${relAvatarHtml({ name: it.person_name || '?', avatar: it.person_avatar }, 'w-10 h-10 text-sm')}
                        </a>
                        <div class="flex-1 min-w-0">
                            <div class="flex items-center justify-between gap-2">
                                <div class="flex items-center gap-2 flex-wrap">
                                    <a href="#/relation/detail/${it.person_id}" class="font-bold text-sm text-gray-800 hover:text-emerald-700">${escRel(it.person_name || '未知人物')}</a>
                                    <span class="text-xs text-gray-400 font-mono">${escRel(it.event_date)}</span>
                                    <span class="text-[11px] px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">${relKindIcon(it.kind)} ${escRel(it.kind)}</span>
                                    ${it.intimacy_delta !== 0 ? `<span class="text-[11px] font-semibold px-2 py-0.5 rounded-full ${it.intimacy_delta > 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-600'}">${it.intimacy_delta > 0 ? '+' + it.intimacy_delta : it.intimacy_delta}</span>` : ''}
                                    ${it.location ? `<span class="text-xs text-gray-400">📍 ${escRel(it.location)}</span>` : ''}
                                    ${it.gift_note ? `<span class="text-xs text-amber-600">🎁 ${escRel(it.gift_note)}</span>` : ''}
                                </div>
                                <button data-del-timeline="${it.id}" class="text-xs text-gray-300 hover:text-red-500 opacity-0 group-hover:opacity-100 transition">删除</button>
                            </div>
                            ${it.title ? `<div class="text-sm font-semibold text-gray-800 mt-1">${escRel(it.title)}</div>` : ''}
                            ${it.content ? `<div class="text-sm text-gray-600 mt-1 whitespace-pre-wrap leading-relaxed">${escRel(it.content)}</div>` : ''}
                        </div>
                    </div>
                </div>`).join('')}
            </div>
        </div>`).join('')}`;

        const sEl = $('#riSearch');
        if (sEl) {
            sEl.oninput = () => {
                q = sEl.value;
                draw();
                const n = $('#riSearch');
                if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); }
            };
        }
        $('#riPersonSel')?.addEventListener('change', (e) => { filterPerson = e.target.value; draw(); });
        $$('[data-rik]').forEach(b => b.onclick = () => { filterKind = b.dataset.rik; draw(); });
        const openAdd = () => openRelationInteractionModal(people, filterPerson || null, () => renderRelationInteractions());
        $('#riAddTop')?.addEventListener('click', openAdd);
        $('#riAddEmpty')?.addEventListener('click', openAdd);
        $$('[data-del-timeline]').forEach(b => b.onclick = async () => {
            if (!confirm('删除这条来往记录？')) return;
            await api('DELETE', `/api/relation/interactions/${b.dataset.delTimeline}`);
            renderRelationInteractions();
        });
    };

    draw();
}

// ========== 6. 关系洞察与统计 (#/relation/stats) ==========
async function renderRelationStats() {
    const view = $('#view');
    const stats = await api('GET', '/api/relation/stats').catch(() => null);
    if (!stats) {
        view.innerHTML = `<div class="text-center py-20 text-gray-400">加载统计失败</div>`;
        return;
    }

    const overdue = stats.overdue_list || [];
    const bdays = stats.upcoming_birthdays || [];
    const topActive = (stats.top_active || []).filter(p => p.contact_count > 0);
    const byInterest = (stats.by_interest || []).slice(0, 14);

    view.innerHTML = `
    <div class="space-y-5">
        <div class="flex items-center justify-between">
            <div>
                <h1 class="text-2xl font-bold text-gray-800">📊 关系洞察</h1>
                <p class="text-sm text-gray-400 mt-1">人际圈层结构、维系提醒与互动频次全景分析</p>
            </div>
            <a href="#/relation" class="px-3.5 py-2 text-xs bg-white border border-gray-200 rounded-lg text-gray-600 hover:bg-gray-50">← 返回人物档案</a>
        </div>

        <!-- 4 张核心指标卡 -->
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div class="bg-white rounded-2xl border border-gray-100 p-5">
                <div class="text-xs text-gray-400">👥 联系人总数</div>
                <div class="text-2xl font-bold text-gray-800 mt-1">${stats.total_people}</div>
                <div class="text-xs text-gray-400 mt-1">重点关注 ${stats.favorite_count} 位</div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-5">
                <div class="text-xs text-gray-400">❤️ 核心挚友圈（≥85）</div>
                <div class="text-2xl font-bold text-rose-500 mt-1">${stats.core_count}</div>
                <div class="text-xs text-gray-400 mt-1">平均亲密度 ${stats.avg_intimacy}</div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-5">
                <div class="text-xs text-gray-400">💬 累计来往互动</div>
                <div class="text-2xl font-bold text-emerald-600 mt-1">${stats.total_interactions}</div>
                <div class="text-xs text-gray-400 mt-1">本月互动 ${stats.this_month_interactions} 次</div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-5">
                <div class="text-xs text-gray-400">⏰ 待维系提醒</div>
                <div class="text-2xl font-bold ${overdue.length ? 'text-amber-500' : 'text-gray-800'} mt-1">${overdue.length}</div>
                <div class="text-xs text-gray-400 mt-1">30天内生日 ${bdays.length} 位</div>
            </div>
        </div>

        <!-- 维系行动提醒：久未联系 & 近期生日 -->
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div class="bg-white rounded-2xl border border-gray-100 p-5">
                <div class="flex items-center justify-between mb-3">
                    <h2 class="text-sm font-bold text-gray-800">⏰ 久未联系提醒</h2>
                    <span class="text-xs text-gray-400">${overdue.length} 人</span>
                </div>
                ${overdue.length === 0 ? `<div class="text-center py-8 text-xs text-gray-400">🎉 大家最近都保持着不错的联系！</div>` : `
                <div class="space-y-2.5 max-h-64 overflow-y-auto pr-1">
                    ${overdue.map(item => `
                    <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-rose-50/50 border border-rose-100">
                        <a href="#/relation/detail/${item.person.id}" class="flex items-center gap-2.5 min-w-0">
                            ${relAvatarHtml(item.person, 'w-9 h-9 text-xs')}
                            <div class="min-w-0">
                                <div class="text-sm font-semibold text-gray-800 truncate">${escRel(item.person.name)}</div>
                                <div class="text-[11px] text-rose-500">已 ${item.days_passed} 天未联系（周期 ${item.threshold} 天）</div>
                            </div>
                        </a>
                        <button data-stat-inter="${item.person.id}" class="px-2.5 py-1 text-xs bg-white border border-rose-200 text-rose-600 hover:bg-rose-500 hover:text-white rounded-lg shrink-0 transition">记一次联系</button>
                    </div>`).join('')}
                </div>`}
            </div>

            <div class="bg-white rounded-2xl border border-gray-100 p-5">
                <div class="flex items-center justify-between mb-3">
                    <h2 class="text-sm font-bold text-gray-800">🎂 近期生日提醒（30 天内）</h2>
                    <span class="text-xs text-gray-400">${bdays.length} 人</span>
                </div>
                ${bdays.length === 0 ? `<div class="text-center py-8 text-xs text-gray-400">未来 30 天暂无记录的生日</div>` : `
                <div class="space-y-2.5 max-h-64 overflow-y-auto pr-1">
                    ${bdays.map(item => `
                    <a href="#/relation/detail/${item.person.id}" class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-amber-50/50 border border-amber-100 hover:border-amber-300 transition">
                        <div class="flex items-center gap-2.5 min-w-0">
                            ${relAvatarHtml(item.person, 'w-9 h-9 text-xs')}
                            <div class="min-w-0">
                                <div class="text-sm font-semibold text-gray-800 truncate">${escRel(item.person.name)}</div>
                                <div class="text-[11px] text-gray-500">生日 ${escRel(item.md)}${item.person.category ? ' · ' + escRel(item.person.category) : ''}</div>
                            </div>
                        </div>
                        <span class="text-xs font-bold px-2.5 py-1 rounded-full ${item.days_until === 0 ? 'bg-rose-500 text-white' : 'bg-amber-100 text-amber-700'} shrink-0">
                            ${item.days_until === 0 ? '🎉 就是今天' : `${item.days_until} 天后`}
                        </span>
                    </a>`).join('')}
                </div>`}
            </div>
        </div>

        <!-- ECharts 图表行 -->
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div class="bg-white rounded-2xl border border-gray-100 p-5">
                <h2 class="text-sm font-bold text-gray-800 mb-3">❤️ 亲密圈层分布</h2>
                <div id="relTierChart" style="height:240px;"></div>
            </div>
            <div class="bg-white rounded-2xl border border-gray-100 p-5">
                <h2 class="text-sm font-bold text-gray-800 mb-3">🏢 行业 & 关系分类分布</h2>
                <div id="relIndChart" style="height:240px;"></div>
            </div>
        </div>

        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <h2 class="text-sm font-bold text-gray-800 mb-3">📈 近 12 个月来往互动趋势</h2>
            <div id="relTrendChart" style="height:220px;"></div>
        </div>

        <!-- 底部双栏：最常联系 & 共同兴趣圈 -->
        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div class="bg-white rounded-2xl border border-gray-100 p-5">
                <h2 class="text-sm font-bold text-gray-800 mb-3">🔥 最常联系人物</h2>
                ${topActive.length === 0 ? `<div class="text-xs text-gray-400 py-6 text-center">暂无互动记录</div>` : `
                <div class="space-y-2">
                    ${topActive.map((p, idx) => `
                    <a href="#/relation/detail/${p.id}" class="flex items-center gap-3 p-2 rounded-xl hover:bg-gray-50 transition">
                        <span class="w-5 text-center text-xs font-bold ${idx < 3 ? 'text-emerald-600' : 'text-gray-400'}">${idx + 1}</span>
                        ${relAvatarHtml(p, 'w-8 h-8 text-xs')}
                        <div class="flex-1 min-w-0">
                            <div class="text-sm font-medium text-gray-800 truncate">${escRel(p.name)}</div>
                            <div class="text-[11px] text-gray-400">${escRel(p.category || '')}${p.industry ? ' · ' + escRel(p.industry) : ''}</div>
                        </div>
                        <span class="text-xs font-semibold text-emerald-600">${p.contact_count} 次</span>
                    </a>`).join('')}
                </div>`}
            </div>

            <div class="bg-white rounded-2xl border border-gray-100 p-5">
                <h2 class="text-sm font-bold text-gray-800 mb-3">🎯 热门共同兴趣圈</h2>
                ${byInterest.length === 0 ? `<div class="text-xs text-gray-400 py-6 text-center">暂未给联系人添加兴趣标签</div>` : `
                <div class="flex flex-wrap gap-2">
                    ${byInterest.map(it => `
                        <a href="#/relation?interest=${encodeURIComponent(it.name)}" class="px-3 py-1.5 rounded-full bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-medium transition">
                            🎯 ${escRel(it.name)} <span class="opacity-65 ml-1">${it.count}</span>
                        </a>
                    `).join('')}
                </div>`}
            </div>
        </div>
    </div>`;

    $$('[data-stat-inter]').forEach(btn => {
        btn.onclick = () => {
            const target = overdue.find(x => String(x.person.id) === btn.dataset.statInter)?.person;
            openRelationInteractionModal(target ? [target] : null, btn.dataset.statInter, () => renderRelationStats());
        };
    });

    if (typeof echarts !== 'undefined') {
        const tierChart = echarts.init($('#relTierChart'));
        tierChart.setOption({
            tooltip: { trigger: 'item', formatter: '{b}: {c}人 ({d}%)' },
            legend: { bottom: 0, textStyle: { fontSize: 11 } },
            series: [{
                type: 'pie',
                radius: ['42%', '70%'],
                center: ['50%', '44%'],
                itemStyle: { borderRadius: 6, borderColor: '#fff', borderWidth: 2 },
                data: REL_TIERS.map(t => ({
                    name: `${t.icon} ${t.label}`,
                    value: (stats.tier_counts && stats.tier_counts[t.key]) || 0,
                    itemStyle: { color: t.color },
                })),
            }],
        });

        const distSource = (stats.by_industry && stats.by_industry.length) ? stats.by_industry.slice(0, 8) : (stats.by_category || []).slice(0, 8);
        const indChart = echarts.init($('#relIndChart'));
        indChart.setOption({
            tooltip: { trigger: 'axis' },
            grid: { left: 86, right: 20, top: 10, bottom: 24 },
            xAxis: { type: 'value', minInterval: 1, axisLabel: { fontSize: 11, color: '#9ca3af' } },
            yAxis: { type: 'category', inverse: true, data: distSource.map(x => x.name), axisLabel: { fontSize: 11, color: '#4b5563' } },
            series: [{
                type: 'bar',
                data: distSource.map(x => x.count),
                barWidth: 14,
                itemStyle: { color: '#3b82f6', borderRadius: [0, 6, 6, 0] },
            }],
        });

        const trend = stats.monthly_trend || [];
        const trendChart = echarts.init($('#relTrendChart'));
        trendChart.setOption({
            tooltip: { trigger: 'axis' },
            grid: { left: 36, right: 20, top: 16, bottom: 26 },
            xAxis: { type: 'category', data: trend.map(x => x.month), axisLabel: { fontSize: 11, color: '#9ca3af' } },
            yAxis: { type: 'value', minInterval: 1, axisLabel: { fontSize: 11, color: '#9ca3af' } },
            series: [{
                name: '互动次数',
                type: 'line',
                smooth: true,
                data: trend.map(x => x.count),
                lineStyle: { color: '#10b981', width: 2.5 },
                itemStyle: { color: '#10b981' },
                areaStyle: { color: 'rgba(16,185,129,0.12)' },
            }],
        });
    }
}
