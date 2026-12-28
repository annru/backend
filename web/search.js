// ========== 🔍 全站快捷搜索（干净极简：输入前不罗列列表，输入后按意图展示可能想做的操作 / 子菜单 / 站内内容） ==========
(function () {
    const esc = (s) => String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    // 常见中文别名 / 意图表，用于精准匹配子菜单
    const MENU_ALIASES = {
        'home': '仪表盘 首页 天气 公交 提醒 dashboard',
        'radar': '全网调研 热点 资讯 调研 搜全网 github youtube reddit x',
        'wechat': '微信 消息 通知 聊天 转发',
        'diet': '饮食 记录 吃饭 美食 外卖 做饭',
        'diet-photos': '美食 照片 图片 饮食相册',
        'diet-tags': '饮食 标签',
        'diet-shops': '商家 餐馆 店铺 餐厅 探店',
        'diet-recipes': '菜谱 食谱 做菜',
        'diet-ingredients': '库存 食材 消耗 过期 冰箱 买菜',
        'diet-snapshots': '饮食 快照 备份 同步',
        'tennis': '网球 约球 陪练 打球 比赛',
        'tennis-courts': '球场 场地 网球场',
        'tennis-partners': '球友 搭子 陪练',
        'tennis-stats': '网球 统计 教练 分析 图表',
        'tennis-tags': '网球 标签',
        'tennis-match-watching': '观赛 门票 大师赛 看球',
        'tennis-gear': '装备 球拍 穿线 网球线 消耗品',
        'tennis-photos': '网球 照片 相册',
        'tennis-ai-reports': '网球 ai 报告 复盘',
        'tennis-storage': '网球 备份 快照 存储',
        'trip': '出行 票根 火车 高铁 机票 航班 酒店 机票',
        'trip-calendar': '行程 日历 出行日历',
        'trip-footprint': '足迹 地图 城市 旅行',
        'trip-stats': '出行 统计 里程 费用',
        'trip-snapshots': '出行 快照 备份',
        'emr': '病历 看病 医院 体检 挂号 医疗 健康',
        'emr-tags': '病历 标签',
        'emr-stats': '病历 统计 健康分析',
        'diary': '日记 随笔 心情 日志',
        'diary-ideas': '零碎想法 灵感 闪念 笔记 随手记',
        'diary-calendar': '日记 日历',
        'diary-tags': '日记 标签',
        'diary-stats': '日记 统计 情绪',
        'library-reading': '阅读 读书 书籍 豆瓣 书单',
        'library-watching': '影音 电影 电视剧 综艺 纪录片 豆瓣 看电影',
        'todo': '待办 清单 任务 计划 逾期 人生清单',
        'todo-calendar': '待办 日历 计划',
        'todo-stats': '待办 统计 完成率',
        'relation': '人际 关系 人物 档案 朋友 通讯录',
        'relation-interactions': '来往 记录 互动 见面 送礼',
        'relation-groups': '圈层 分类 分组',
        'relation-stats': '关系 洞察 统计',
        'topic': '专题 相册 照片 归档',
        'topic-tennis-videos': '网球 视频 动作 分析 集锦',
        'invest': '投资 实时 行情 股票 基金 大盘',
        'invest-portfolio': '持仓 盈亏 收益 仓位',
        'invest-trades': '买卖 流水 交割 交易',
        'invest-import': '导入 交割单 东方财富',
        'invest-advice': '投资 诊断 建议 ai 复盘',
        'other-finance': '收支 统计 财务 资产 存款 工资',
        'other-mumu': '木木 记账 消费 花销 账单 日常开支',
        'other-review': '年度 复盘 总结 回顾',
        'other-briefings': '周期 简报 周报 月报 报告',
        'other-aaa': '啊啊啊 加密 账单 私密',
        'transfer': '文件 中转 传输 互传 上传 下载',
        'vpssync': 'vps 同步 云端 跨端 备份',
        'changelog': '更新 记录 版本 日志',
    };

    const searchState = {
        open: false,
        query: '',
        showAllContents: false,
        activeIdx: 0,
        loadingContent: false,
        contentLoadedAt: 0,
        contentItems: [],
        renderedFlat: [],
    };

    function isHiddenSafe(group, route) {
        try {
            if (group && typeof isModuleGroupHidden === 'function' && isModuleGroupHidden(group)) return true;
            if (route && typeof isRouteHidden === 'function' && isRouteHidden(route, '')) return true;
        } catch (_) {}
        return false;
    }

    function collectMenuItems() {
        const links = Array.from(document.querySelectorAll('#sidebar-scroll a.sidebar-item[data-route]:not([data-recent-item])'));
        const seen = new Set();
        const items = [];
        for (const a of links) {
            if (a.classList.contains('hidden') || a.closest('.hidden')) continue;
            const href = a.getAttribute('href') || '';
            const route = a.dataset.route || '';
            if (!href || seen.has(href)) continue;
            seen.add(href);

            const spans = a.querySelectorAll('span');
            const icon = spans[0] ? spans[0].textContent.trim() : '📄';
            const label = spans[1] ? spans[1].textContent.trim() : a.textContent.trim();

            let groupName = '';
            const groupNav = a.closest('nav[data-group-items]');
            if (groupNav) {
                const gKey = groupNav.dataset.groupItems;
                const toggleBtn = document.querySelector(`#sidebar-scroll button.group-toggle[data-group="${gKey}"] span`);
                if (toggleBtn) groupName = toggleBtn.textContent.trim();
            } else if (route === 'home' || route === 'radar' || route === 'wechat') {
                groupName = '📊 概览';
            } else if (route === 'transfer' || route === 'vpssync' || route === 'changelog') {
                groupName = '🛠️ 系统';
            }

            const aliases = MENU_ALIASES[route] || '';
            items.push({
                kind: 'menu',
                id: 'menu:' + route,
                icon,
                title: label,
                subtitle: groupName ? `进入「${groupName}」→ ${label}` : `进入 ${label}`,
                badge: '页面',
                badgeCls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
                href,
                route,
                searchText: `${label} ${groupName} ${route} ${aliases}`.toLowerCase(),
            });
        }
        return items;
    }

    // 根据输入内容动态推断“你可能想做什么”（动作级意图）
    function buildActionIntents(rawQuery) {
        const q = rawQuery.trim();
        if (!q) return [];
        const lq = q.toLowerCase();
        const actions = [];

        const pushIf = (cond, item) => { if (cond) actions.push(item); };

        // 写日记
        pushIf(!isHiddenSafe('diary', '') && /(写日记|记日记|新日记|新增日记|发日记)/.test(q), {
            kind: 'action',
            icon: '✍️',
            title: '写一篇新日记',
            subtitle: '直接打开日记编辑器开始记录',
            badge: '快捷操作',
            badgeCls: 'bg-indigo-50 text-indigo-700 border-indigo-200',
            href: '#/diary/new',
        });

        // 记饮食
        pushIf(!isHiddenSafe('diet', '') && /(记饮食|记一餐|新增饮食|记吃饭|记录饮食)/.test(q), {
            kind: 'action',
            icon: '🥗',
            title: '新增一条饮食记录',
            subtitle: '记录今天吃了什么、商家与照片',
            badge: '快捷操作',
            badgeCls: 'bg-indigo-50 text-indigo-700 border-indigo-200',
            href: '#/diet/new',
        });

        // 新建待办（支持“新建待办 xxx”或“提醒我 xxx”）
        const todoMatch = q.match(/^(?:新建待办|添加待办|加待办|记待办|待办|提醒我?|todo)\s*(.*)$/i);
        if (!isHiddenSafe('todo', '') && todoMatch && (/(新建|添加|加|记|提醒)/.test(q) || todoMatch[1])) {
            const presetTitle = (todoMatch[1] || '').trim();
            actions.push({
                kind: 'action',
                icon: '✅',
                title: presetTitle ? `新建待办：「${presetTitle}」` : '新建一条待办事项',
                subtitle: '打开待办弹窗设置日期与优先级',
                badge: '快捷操作',
                badgeCls: 'bg-indigo-50 text-indigo-700 border-indigo-200',
                action: () => {
                    if (typeof openTodoEditorModal === 'function') {
                        const today = typeof todoTodayStr === 'function' ? todoTodayStr() : '';
                        openTodoEditorModal({ title: presetTitle, due_date: today }, null, () => {
                            if (location.hash === '#/home' || !location.hash) {
                                if (typeof renderDashboard === 'function') {
                                    if (window.__dashboardCache) window.__dashboardCache.at = 0;
                                    renderDashboard();
                                }
                            } else if (typeof renderTodoListPage === 'function') {
                                renderTodoListPage();
                            }
                        });
                    } else {
                        location.hash = '#/todo';
                    }
                },
            });
        }

        // 新建人物
        pushIf(!isHiddenSafe('relation', '') && /(新建人物|加人物|新增联系人|添加朋友)/.test(q), {
            kind: 'action',
            icon: '🤝',
            title: '新建人物档案',
            subtitle: '在人际关系模块录入新联系人',
            badge: '快捷操作',
            badgeCls: 'bg-indigo-50 text-indigo-700 border-indigo-200',
            href: '#/relation/new',
        });

        // 知识星球直达
        if (/(知识星球|星球|zsxq)/i.test(lq)) {
            let zsxqUrl = 'https://wx.zsxq.com/';
            let zsxqLabel = '知识星球';
            try {
                const saved = JSON.parse(localStorage.getItem('radar_zsxq_link') || 'null');
                if (saved && saved.url) zsxqUrl = saved.url;
                if (saved && saved.label) zsxqLabel = saved.label;
            } catch (_) {}
            actions.push({
                kind: 'action',
                icon: '🪐',
                title: `打开 ${zsxqLabel}`,
                subtitle: `在新标签页访问 ${zsxqUrl}`,
                badge: '外部入口',
                badgeCls: 'bg-teal-50 text-teal-700 border-teal-200',
                href: zsxqUrl,
                external: true,
            });
        }

        // 小红书直达
        if (/(小红书|xhs)/i.test(lq)) {
            const kw = q.replace(/小红书|xhs/ig, '').trim();
            const url = kw
                ? 'https://www.xiaohongshu.com/search_result?keyword=' + encodeURIComponent(kw)
                : 'https://www.xiaohongshu.com/explore';
            actions.push({
                kind: 'action',
                icon: '📕',
                title: kw ? `去小红书搜「${kw}」` : '打开小红书网页版',
                subtitle: '在新标签页打开小红书官方页面',
                badge: '外部入口',
                badgeCls: 'bg-red-50 text-red-600 border-red-200',
                href: url,
                external: true,
            });
        }

        return actions;
    }

    function fmtDateTs(ts) {
        if (!ts) return '';
        const d = new Date(Number(ts));
        if (isNaN(d.getTime())) return '';
        const p = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    }

    function snippet(text, max = 64) {
        const clean = String(text || '').replace(/\s+/g, ' ').trim();
        if (!clean) return '';
        return clean.length > max ? clean.slice(0, max) + '…' : clean;
    }

    function highlightText(raw, tokens) {
        const s = esc(raw);
        if (!tokens || !tokens.length) return s;
        const uniq = Array.from(new Set(tokens.filter(Boolean))).sort((a, b) => b.length - a.length);
        if (!uniq.length) return s;
        const pattern = uniq.map(tk => esc(tk).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
        try {
            return s.replace(new RegExp(`(${pattern})`, 'gi'), '<mark class="bg-amber-100 text-amber-900 rounded px-0.5">$1</mark>');
        } catch (_) {
            return s;
        }
    }

    function matchesTokens(text, tokens) {
        if (!tokens.length) return false;
        const hay = String(text || '').toLowerCase();
        for (const tk of tokens) {
            if (!hay.includes(tk)) return false;
        }
        return true;
    }

    async function loadContentIndex(force = false) {
        if (searchState.loadingContent) return;
        if (!force && searchState.contentLoadedAt && Date.now() - searchState.contentLoadedAt < 120000) return;

        searchState.loadingContent = true;

        const dash = (window.__dashboardCache && window.__dashboardCache.data) || {};
        const safeGet = (url, fallback) => api('GET', url).catch(() => fallback);

        const hideTodo = isHiddenSafe('todo', '');
        const hideDiary = isHiddenSafe('diary', '');
        const hideDiet = isHiddenSafe('diet', '');
        const hideTennis = isHiddenSafe('tennis', '');
        const hideTrip = isHiddenSafe('trip', '');
        const hideEmr = isHiddenSafe('emr', '');
        const hideLib = isHiddenSafe('library', '');
        const hideRel = isHiddenSafe('relation', '');
        const hideTopic = isHiddenSafe('topic', '');
        const hideOther = isHiddenSafe('other', '');
        const hideRadar = isHiddenSafe('', 'radar');

        try {
            const [
                todoRes, diaryRes, ideasRes, dietRes,
                tennisRes, courtsRes, partnersRes, tripRes,
                emrRes, libRes, relRes, topicsRes,
                briefingsRes, radarRes,
            ] = await Promise.all([
                hideTodo ? Promise.resolve(null) : safeGet('/api/todo/tasks?status=all', null),
                hideDiary ? Promise.resolve([]) : (Array.isArray(dash.diary) && !force ? Promise.resolve(dash.diary) : safeGet('/api/diary/entries', [])),
                hideDiary ? Promise.resolve(null) : safeGet('/api/diary/ideas', null),
                hideDiet ? Promise.resolve([]) : (Array.isArray(dash.diet) && !force ? Promise.resolve(dash.diet) : safeGet('/api/diet/records', [])),
                hideTennis ? Promise.resolve([]) : (Array.isArray(dash.tennis) && !force ? Promise.resolve(dash.tennis) : safeGet('/api/tennis/records', [])),
                hideTennis ? Promise.resolve([]) : (Array.isArray(dash.courts) && !force ? Promise.resolve(dash.courts) : safeGet('/api/tennis/courts', [])),
                hideTennis ? Promise.resolve([]) : (Array.isArray(dash.partners) && !force ? Promise.resolve(dash.partners) : safeGet('/api/tennis/partners', [])),
                hideTrip ? Promise.resolve([]) : (Array.isArray(dash.trip) && !force ? Promise.resolve(dash.trip) : safeGet('/api/trip/tickets', [])),
                hideEmr ? Promise.resolve([]) : safeGet('/api/emr/records', []),
                hideLib ? Promise.resolve(null) : safeGet('/api/library/items', null),
                hideRel ? Promise.resolve([]) : safeGet('/api/relation/people', []),
                hideTopic ? Promise.resolve([]) : safeGet('/api/topics', []),
                hideOther ? Promise.resolve(null) : safeGet('/api/review/briefings', null),
                hideRadar ? Promise.resolve(null) : safeGet('/api/radar/feed?limit=120', null),
            ]);

            const list = [];

            for (const t of (Array.isArray(todoRes?.tasks) ? todoRes.tasks : [])) {
                const tagsStr = Array.isArray(t.tags) ? t.tags.join(' ') : '';
                list.push({
                    kind: 'content',
                    icon: t.is_done ? '☑️' : '✅',
                    title: t.title || '(无标题待办)',
                    subtitle: [t.is_done ? '已完成' : '待办中', t.category, t.due_date || '长期', snippet(t.description, 36)].filter(Boolean).join(' · '),
                    badge: '待办',
                    badgeCls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
                    href: '#/todo',
                    action: () => {
                        if (typeof __todoState === 'object' && __todoState) {
                            __todoState.status = t.is_done ? 'done' : 'open';
                            __todoState.q = t.title || '';
                        }
                    },
                    sortDate: t.due_date || fmtDateTs(t.updated_at || t.created_at),
                    searchText: `${t.title || ''} ${t.description || ''} ${t.category || ''} ${tagsStr} ${t.due_date || ''}`.toLowerCase(),
                });
            }

            const diaries = Array.isArray(diaryRes) ? diaryRes : (diaryRes?.entries || []);
            for (const d of diaries) {
                const tagsStr = Array.isArray(d.tags) ? d.tags.join(' ') : String(d.tags || '');
                list.push({
                    kind: 'content',
                    icon: '📝',
                    title: d.title || `${d.diary_date || ''} 日记`,
                    subtitle: [d.diary_date, d.location, snippet(d.content, 52)].filter(Boolean).join(' · '),
                    badge: '日记',
                    badgeCls: 'bg-amber-50 text-amber-700 border-amber-200',
                    href: `#/diary/detail/${d.id}`,
                    sortDate: d.diary_date || '',
                    searchText: `${d.title || ''} ${d.content || ''} ${d.diary_date || ''} ${d.location || ''} ${tagsStr}`.toLowerCase(),
                });
            }

            const ideas = Array.isArray(ideasRes?.ideas) ? ideasRes.ideas : (Array.isArray(ideasRes) ? ideasRes : []);
            for (const it of ideas) {
                const tagsStr = Array.isArray(it.tags) ? it.tags.join(' ') : String(it.tags || '');
                list.push({
                    kind: 'content',
                    icon: '💡',
                    title: snippet(it.content, 48) || '(零碎想法)',
                    subtitle: [fmtDateTs(it.created_at), tagsStr].filter(Boolean).join(' · '),
                    badge: '想法',
                    badgeCls: 'bg-yellow-50 text-yellow-700 border-yellow-200',
                    href: '#/diary/ideas',
                    sortDate: fmtDateTs(it.created_at),
                    searchText: `${it.content || ''} ${tagsStr}`.toLowerCase(),
                });
            }

            for (const b of (Array.isArray(briefingsRes?.briefings) ? briefingsRes.briefings : [])) {
                list.push({
                    kind: 'content',
                    icon: '📰',
                    title: b.title || b.period_key,
                    subtitle: [b.period_key, `${b.start_date || ''}~${b.end_date || ''}`, snippet(b.summary, 44)].filter(Boolean).join(' · '),
                    badge: b.kind === 'monthly' ? '月报' : '周报',
                    badgeCls: 'bg-teal-50 text-teal-700 border-teal-200',
                    href: '#/other/briefings',
                    action: () => {
                        if (typeof __briefingState === 'object' && __briefingState) {
                            __briefingState.selectedId = b.id;
                            __briefingState.kind = 'all';
                        }
                    },
                    sortDate: b.end_date || '',
                    searchText: `${b.title || ''} ${b.period_key || ''} ${b.summary || ''} ${b.content_md || ''}`.toLowerCase(),
                });
            }

            for (const r of (Array.isArray(dietRes) ? dietRes : [])) {
                const dt = fmtDateTs(r.timestamp);
                const dishesStr = typeof r.dishes === 'string' ? r.dishes : '';
                list.push({
                    kind: 'content',
                    icon: '🥗',
                    title: r.title || r.shop_name || '饮食记录',
                    subtitle: [dt, r.meal_type, r.meal_scene, r.shop_name, snippet(r.notes, 36)].filter(Boolean).join(' · '),
                    badge: '饮食',
                    badgeCls: 'bg-lime-50 text-lime-700 border-lime-200',
                    href: `#/diet/detail/${r.id}`,
                    sortDate: dt,
                    searchText: `${r.title || ''} ${r.shop_name || ''} ${dishesStr} ${r.notes || ''} ${r.tags || ''} ${r.meal_type || ''} ${dt}`.toLowerCase(),
                });
            }

            const courtMap = Object.fromEntries((Array.isArray(courtsRes) ? courtsRes : []).map(c => [c.id, c.name || '']));
            for (const r of (Array.isArray(tennisRes) ? tennisRes : [])) {
                if (r.is_cancelled) continue;
                const dt = fmtDateTs(r.timestamp);
                const court = r.court_name_custom || courtMap[r.court_id] || '';
                list.push({
                    kind: 'content',
                    icon: '🎾',
                    title: `${r.partner || '网球活动'}${court ? ' @ ' + court : ''}`,
                    subtitle: [dt, r.appoint_type, r.duration_minutes ? `${r.duration_minutes}分钟` : '', r.score, snippet(r.notes, 34)].filter(Boolean).join(' · '),
                    badge: '网球',
                    badgeCls: 'bg-green-50 text-green-700 border-green-200',
                    href: `#/tennis/detail/${r.id}`,
                    sortDate: dt,
                    searchText: `${r.partner || ''} ${court} ${r.appoint_type || ''} ${r.score || ''} ${r.notes || ''} ${r.tags || ''} ${dt}`.toLowerCase(),
                });
            }
            for (const p of (Array.isArray(partnersRes) ? partnersRes : [])) {
                list.push({
                    kind: 'content',
                    icon: '🧑',
                    title: p.name || '球友',
                    subtitle: [p.level, p.notes].filter(Boolean).join(' · ') || '网球球友',
                    badge: '球友',
                    badgeCls: 'bg-green-50 text-green-700 border-green-200',
                    href: '#/tennis/partners',
                    sortDate: '',
                    searchText: `${p.name || ''} ${p.level || ''} ${p.notes || ''} 球友`.toLowerCase(),
                });
            }

            for (const t of (Array.isArray(tripRes) ? tripRes : [])) {
                const routeText = t.to_name ? `${t.from_name || ''} → ${t.to_name}` : (t.from_name || '出行记录');
                list.push({
                    kind: 'content',
                    icon: '✈️',
                    title: routeText,
                    subtitle: [t.travel_date, t.number, t.type, snippet(t.notes, 34)].filter(Boolean).join(' · '),
                    badge: '出行',
                    badgeCls: 'bg-sky-50 text-sky-700 border-sky-200',
                    href: `#/trip/detail/${t.id}`,
                    sortDate: t.travel_date || '',
                    searchText: `${t.from_name || ''} ${t.to_name || ''} ${t.number || ''} ${t.travel_date || ''} ${t.type || ''} ${t.notes || ''}`.toLowerCase(),
                });
            }

            const emrs = Array.isArray(emrRes) ? emrRes : (emrRes?.records || []);
            for (const e of emrs) {
                const dt = e.record_date || e.visit_date || fmtDateTs(e.timestamp);
                list.push({
                    kind: 'content',
                    icon: '🏥',
                    title: e.title || e.diagnosis || e.hospital || '病历记录',
                    subtitle: [dt, e.hospital, e.department, snippet(e.diagnosis || e.notes, 36)].filter(Boolean).join(' · '),
                    badge: '病历',
                    badgeCls: 'bg-rose-50 text-rose-700 border-rose-200',
                    href: `#/emr/detail/${e.id}`,
                    sortDate: dt,
                    searchText: `${e.title || ''} ${e.hospital || ''} ${e.department || ''} ${e.diagnosis || ''} ${e.chief_complaint || ''} ${e.notes || ''} ${dt}`.toLowerCase(),
                });
            }

            const libItems = Array.isArray(libRes?.items) ? libRes.items : (Array.isArray(libRes) ? libRes : []);
            for (const it of libItems) {
                const isRead = it.kind === 'reading';
                list.push({
                    kind: 'content',
                    icon: isRead ? '📖' : '🎬',
                    title: it.title || '(未命名)',
                    subtitle: [it.creator, it.subtype, it.year, it.rating ? `★${it.rating}` : '', snippet(it.comment, 34)].filter(Boolean).join(' · '),
                    badge: isRead ? '阅读' : '影音',
                    badgeCls: 'bg-purple-50 text-purple-700 border-purple-200',
                    href: isRead ? '#/library/reading' : '#/library/watching',
                    sortDate: it.date || '',
                    searchText: `${it.title || ''} ${it.original_title || ''} ${it.creator || ''} ${it.subtype || ''} ${it.comment || ''} ${it.notes || ''}`.toLowerCase(),
                });
            }

            const people = Array.isArray(relRes) ? relRes : (relRes?.people || []);
            for (const p of people) {
                list.push({
                    kind: 'content',
                    icon: '🤝',
                    title: p.name + (p.nickname ? `（${p.nickname}）` : ''),
                    subtitle: [p.category || p.relation_type, p.company, p.role, snippet(p.notes, 34)].filter(Boolean).join(' · '),
                    badge: '人物',
                    badgeCls: 'bg-indigo-50 text-indigo-700 border-indigo-200',
                    href: `#/relation/detail/${p.id}`,
                    sortDate: '',
                    searchText: `${p.name || ''} ${p.nickname || ''} ${p.company || ''} ${p.role || ''} ${p.category || ''} ${p.notes || ''}`.toLowerCase(),
                });
            }

            for (const tp of (Array.isArray(topicsRes) ? topicsRes : [])) {
                list.push({
                    kind: 'content',
                    icon: '📁',
                    title: tp.name || '专题相册',
                    subtitle: snippet(tp.description, 48) || '本地专题相册',
                    badge: '专题',
                    badgeCls: 'bg-orange-50 text-orange-700 border-orange-200',
                    href: `#/topic/detail/${tp.id}`,
                    sortDate: '',
                    searchText: `${tp.name || ''} ${tp.description || ''}`.toLowerCase(),
                });
            }

            for (const it of (Array.isArray(radarRes?.items) ? radarRes.items : [])) {
                list.push({
                    kind: 'content',
                    icon: it.is_starred ? '⭐' : '🌐',
                    title: it.title || '',
                    subtitle: [it.platform?.toUpperCase(), it.topic_name, it.author, it.published_at].filter(Boolean).join(' · '),
                    badge: '调研',
                    badgeCls: 'bg-cyan-50 text-cyan-700 border-cyan-200',
                    href: it.url || '#/radar',
                    external: !!it.url,
                    sortDate: (it.published_at || '').slice(0, 10),
                    searchText: `${it.title || ''} ${it.summary || ''} ${it.author || ''} ${it.topic_name || ''} ${it.platform || ''}`.toLowerCase(),
                });
            }

            searchState.contentItems = list;
            searchState.contentLoadedAt = Date.now();
        } finally {
            searchState.loadingContent = false;
            if (searchState.open && searchState.query.trim()) renderModalResults();
        }
    }

    function executeItem(item) {
        if (!item) return;
        const fromHome = !location.hash || location.hash === '#/home' || location.hash === '#/';
        closeGlobalSearch();
        if (fromHome && !item.external && item.href) {
            const page = item.href.replace(/^#\/?/, '').split(/[/?]/)[0];
            if (page && page !== 'home') window.__dashboardFrom = page;
        }
        if (typeof item.action === 'function') {
            try { item.action(); } catch (_) {}
        }
        if (item.external && item.href) {
            window.open(item.href, '_blank', 'noopener,noreferrer');
            return;
        }
        if (item.href) {
            if (location.hash === item.href && typeof route === 'function') {
                route();
            } else {
                location.hash = item.href;
            }
        }
    }

    function buildIntents() {
        const rawQ = searchState.query.trim();
        if (!rawQ) return null;
        const q = rawQ.toLowerCase();
        const tokens = q.split(/\s+/).filter(Boolean);

        const actions = buildActionIntents(rawQ);
        const allMenus = collectMenuItems();
        const matchedMenus = allMenus
            .filter(m => matchesTokens(m.searchText, tokens))
            .sort((a, b) => {
                const aExact = a.title.toLowerCase() === q ? 0 : (a.title.toLowerCase().includes(q) ? 1 : 2);
                const bExact = b.title.toLowerCase() === q ? 0 : (b.title.toLowerCase().includes(q) ? 1 : 2);
                return aExact - bExact;
            })
            .slice(0, 6);

        const allMatchedContents = searchState.contentItems
            .filter(c => matchesTokens(c.searchText, tokens))
            .sort((a, b) => {
                const aTitle = a.title.toLowerCase().includes(q) ? 0 : 1;
                const bTitle = b.title.toLowerCase().includes(q) ? 0 : 1;
                if (aTitle !== bTitle) return aTitle - bTitle;
                return (b.sortDate || '').localeCompare(a.sortDate || '');
            });

        const contentLimit = searchState.showAllContents ? 30 : 8;
        const matchedContents = allMatchedContents.slice(0, contentLimit);
        const hiddenContentCount = Math.max(0, allMatchedContents.length - matchedContents.length);

        const fallbacks = [];
        if (!isHiddenSafe('', 'radar')) {
            fallbacks.push({
                kind: 'fallback',
                icon: '🌐',
                title: `去「全网调研」搜索「${rawQ}」`,
                subtitle: '跨 Google / YouTube / Reddit / X / GitHub 实时检索',
                badge: '全网搜',
                badgeCls: 'bg-sky-50 text-sky-700 border-sky-200',
                href: '#/radar',
                action: () => {
                    setTimeout(() => {
                        const inp = document.getElementById('radarSearchInput');
                        const btn = document.getElementById('radarSearchBtn');
                        if (inp) {
                            inp.value = rawQ;
                            inp.dispatchEvent(new Event('input'));
                        }
                        if (btn) btn.click();
                    }, 180);
                },
            });
        }

        return { rawQ, tokens, actions, matchedMenus, matchedContents, hiddenContentCount, fallbacks };
    }

    function renderModalResults() {
        const body = document.getElementById('gsResultsBody');
        if (!body) return;
        const res = buildIntents();

        // 输入前：完全空白收起，不罗列任何列表
        if (!res) {
            searchState.renderedFlat = [];
            searchState.activeIdx = 0;
            body.className = 'hidden';
            body.innerHTML = '';
            return;
        }

        body.className = 'p-3 overflow-y-auto flex-1 border-t border-gray-100';
        const { tokens, actions, matchedMenus, matchedContents, hiddenContentCount, fallbacks } = res;
        const flat = [...actions, ...matchedMenus, ...matchedContents, ...fallbacks];
        searchState.renderedFlat = flat;
        if (searchState.activeIdx >= flat.length) searchState.activeIdx = Math.max(0, flat.length - 1);

        let idxCursor = 0;
        const renderRow = (it) => {
            const idx = idxCursor++;
            const isActive = idx === searchState.activeIdx;
            return `
            <button type="button" data-gs-idx="${idx}"
                class="w-full text-left px-3.5 py-2.5 rounded-xl flex items-center gap-3 transition cursor-pointer ${isActive ? 'bg-emerald-50 text-emerald-950 ring-1 ring-emerald-200' : 'hover:bg-gray-50 text-gray-800'}">
                <span class="text-lg shrink-0 w-6 text-center">${it.icon}</span>
                <div class="flex-1 min-w-0">
                    <div class="text-sm font-medium truncate">${highlightText(it.title, tokens)}</div>
                    ${it.subtitle ? `<div class="text-xs text-gray-400 truncate mt-0.5">${highlightText(it.subtitle, tokens)}</div>` : ''}
                </div>
                <span class="text-[10px] px-2 py-0.5 rounded-full border shrink-0 ${it.badgeCls}">${esc(it.badge)}</span>
                ${it.external ? '<span class="text-xs text-gray-400 shrink-0">↗</span>' : (isActive ? '<span class="text-xs text-emerald-600 shrink-0">↵</span>' : '')}
            </button>`;
        };

        let html = '';
        if (actions.length) {
            html += `
            <div class="mb-2.5">
                <div class="px-2 py-1 text-[11px] font-semibold text-indigo-500">⚡ 你可能想做</div>
                <div class="space-y-1 mt-0.5">${actions.map(renderRow).join('')}</div>
            </div>`;
        }
        if (matchedMenus.length) {
            html += `
            <div class="mb-2.5">
                <div class="px-2 py-1 text-[11px] font-semibold text-gray-400">🧭 进入页面</div>
                <div class="space-y-1 mt-0.5">${matchedMenus.map(renderRow).join('')}</div>
            </div>`;
        }
        if (matchedContents.length) {
            html += `
            <div class="mb-2.5">
                <div class="px-2 py-1 text-[11px] font-semibold text-gray-400 flex items-center justify-between">
                    <span>📄 相关内容</span>
                    ${searchState.loadingContent ? '<span class="text-emerald-600 font-normal">⏳ 更新中...</span>' : ''}
                </div>
                <div class="space-y-1 mt-0.5">${matchedContents.map(renderRow).join('')}</div>
                ${hiddenContentCount > 0 ? `<button type="button" id="gsMoreContentBtn" class="w-full mt-1.5 py-1.5 text-xs text-gray-400 hover:text-emerald-600 transition cursor-pointer">展开更多匹配内容（还有 ${hiddenContentCount} 条）▾</button>` : ''}
            </div>`;
        } else if (searchState.loadingContent) {
            html += `<div class="py-3 text-center text-xs text-gray-400">⏳ 正在检索站内相关内容...</div>`;
        }
        if (fallbacks.length) {
            html += `
            <div class="${(actions.length || matchedMenus.length || matchedContents.length) ? 'pt-2 border-t border-gray-100' : ''}">
                <div class="space-y-1">${fallbacks.map(renderRow).join('')}</div>
            </div>`;
        }

        body.innerHTML = html;

        const moreBtn = document.getElementById('gsMoreContentBtn');
        if (moreBtn) {
            moreBtn.onclick = () => {
                searchState.showAllContents = true;
                renderModalResults();
            };
        }

        body.querySelectorAll('[data-gs-idx]').forEach(btn => {
            btn.onclick = () => executeItem(searchState.renderedFlat[Number(btn.dataset.gsIdx)]);
            btn.onmouseenter = () => {
                const i = Number(btn.dataset.gsIdx);
                if (i !== searchState.activeIdx) {
                    searchState.activeIdx = i;
                    updateActiveHighlight();
                }
            };
        });
    }

    function updateActiveHighlight() {
        const body = document.getElementById('gsResultsBody');
        if (!body) return;
        body.querySelectorAll('[data-gs-idx]').forEach(btn => {
            const i = Number(btn.dataset.gsIdx);
            const active = i === searchState.activeIdx;
            btn.className = `w-full text-left px-3.5 py-2.5 rounded-xl flex items-center gap-3 transition cursor-pointer ${active ? 'bg-emerald-50 text-emerald-950 ring-1 ring-emerald-200' : 'hover:bg-gray-50 text-gray-800'}`;
            if (active) {
                try { btn.scrollIntoView({ block: 'nearest' }); } catch (_) {}
            }
        });
    }

    function openGlobalSearch(initialQuery = '') {
        searchState.open = true;
        searchState.query = initialQuery;
        searchState.showAllContents = false;
        searchState.activeIdx = 0;

        let wrap = document.getElementById('globalSearchOverlay');
        if (!wrap) {
            wrap = document.createElement('div');
            wrap.id = 'globalSearchOverlay';
            document.body.appendChild(wrap);
        }

        wrap.innerHTML = `
        <div id="gsBackdrop" class="fixed inset-0 z-[70] modal-backdrop flex items-start justify-center pt-[14vh] px-4">
            <div class="bg-white rounded-2xl shadow-2xl border border-gray-200 w-full max-w-xl overflow-hidden flex flex-col max-h-[72vh]">
                <div class="px-4 py-3.5 flex items-center gap-2.5">
                    <span class="text-lg text-gray-400">🔍</span>
                    <input id="gsInput" type="text" value="${esc(searchState.query)}" autocomplete="off"
                        placeholder="想干什么？输入页面名、操作或关键词（如：写日记、周报、伟劲、小红书）..."
                        class="flex-1 text-sm text-gray-800 placeholder-gray-400 focus:outline-none bg-transparent">
                    <button type="button" id="gsCloseBtn" class="px-2 py-1 text-xs text-gray-400 hover:text-gray-700 hover:bg-gray-100 rounded-lg transition cursor-pointer">ESC</button>
                </div>
                <div id="gsResultsBody" class="hidden"></div>
            </div>
        </div>`;

        const input = document.getElementById('gsInput');
        document.getElementById('gsCloseBtn').onclick = closeGlobalSearch;
        document.getElementById('gsBackdrop').onclick = (e) => {
            if (e.target.id === 'gsBackdrop') closeGlobalSearch();
        };

        input.oninput = () => {
            searchState.query = input.value;
            searchState.showAllContents = false;
            searchState.activeIdx = 0;
            renderModalResults();
        };
        input.onkeydown = (e) => {
            const total = searchState.renderedFlat.length;
            if (e.key === 'Escape') {
                e.preventDefault();
                closeGlobalSearch();
            } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (total > 0) {
                    searchState.activeIdx = (searchState.activeIdx + 1) % total;
                    updateActiveHighlight();
                }
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (total > 0) {
                    searchState.activeIdx = (searchState.activeIdx - 1 + total) % total;
                    updateActiveHighlight();
                }
            } else if (e.key === 'Enter') {
                e.preventDefault();
                if (total > 0) executeItem(searchState.renderedFlat[searchState.activeIdx]);
            }
        };

        renderModalResults();
        setTimeout(() => input && input.focus(), 10);
        // 静默预热站内索引（不在输入前展示）
        loadContentIndex(false);
    }

    function closeGlobalSearch() {
        searchState.open = false;
        const wrap = document.getElementById('globalSearchOverlay');
        if (wrap) wrap.innerHTML = '';
    }

    document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
            e.preventDefault();
            if (searchState.open) closeGlobalSearch();
            else openGlobalSearch();
        }
    });

    window.openGlobalSearch = openGlobalSearch;
    window.closeGlobalSearch = closeGlobalSearch;
})();
