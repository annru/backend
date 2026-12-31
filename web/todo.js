// ========== ✅ 计划与待办模块（待办清单 / 待办日历 / 完成统计，支持 Todo清单 .xls / CSV / JSON 导入） ==========

const TODO_PRESET_CATEGORIES = ['网球', '生活', '学习', '书影音', '工作', '出行', '人生清单'];

const TODO_CAT_STYLE = {
    '网球':   'bg-emerald-50 text-emerald-700 border-emerald-200',
    '生活':   'bg-sky-50 text-sky-700 border-sky-200',
    '学习':   'bg-indigo-50 text-indigo-700 border-indigo-200',
    '书影音': 'bg-purple-50 text-purple-700 border-purple-200',
    '工作':   'bg-amber-50 text-amber-700 border-amber-200',
    '出行':   'bg-cyan-50 text-cyan-700 border-cyan-200',
    '人生清单': 'bg-rose-50 text-rose-700 border-rose-200',
};

const TODO_PRIORITIES = {
    1: { label: '低',   badge: 'bg-gray-100 text-gray-500' },
    2: { label: '中',   badge: 'bg-sky-50 text-sky-600' },
    3: { label: '高',   badge: 'bg-amber-50 text-amber-700' },
    4: { label: '紧急', badge: 'bg-rose-50 text-rose-600 font-semibold' },
};

const __todoState = {
    status: 'open', // 'open' | 'all' | 'done' | 'nodate'
    category: 'all',
    tag: '',
    q: '',
    calMonth: null,
    calSelectedDate: '',
    statsChart: null,
    statsResizeHandler: null,
};

function escTodo(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function todoTodayStr() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function todoShiftDate(days) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function todoCatClass(cat) {
    return TODO_CAT_STYLE[cat] || 'bg-gray-100 text-gray-600 border-gray-200';
}

function todoToast(msg, type = 'success') {
    const el = document.createElement('div');
    const cls = type === 'error'
        ? 'bg-rose-600 text-white'
        : type === 'info'
            ? 'bg-gray-800 text-white'
            : 'bg-emerald-600 text-white';
    el.className = `fixed bottom-6 right-6 z-[80] px-4 py-2.5 rounded-xl shadow-lg text-sm font-medium transition-opacity duration-300 ${cls}`;
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; }, 2600);
    setTimeout(() => { el.remove(); }, 3000);
}

function todoDisposeChart() {
    if (__todoState.statsChart) {
        try { __todoState.statsChart.dispose(); } catch (_) {}
        __todoState.statsChart = null;
    }
    if (__todoState.statsResizeHandler) {
        window.removeEventListener('resize', __todoState.statsResizeHandler);
        __todoState.statsResizeHandler = null;
    }
}

// ========== 1. 待办清单主页面 ==========
async function renderTodoListPage() {
    todoDisposeChart();
    const view = $('#view');
    const st = __todoState;
    const today = todoTodayStr();

    const params = new URLSearchParams();
    if (st.status && st.status !== 'all') params.set('status', st.status);
    if (st.category && st.category !== 'all') params.set('category', st.category);
    if (st.tag) params.set('tag', st.tag);
    if (st.q) params.set('q', st.q);

    const data = await api('GET', '/api/todo/tasks?' + params.toString());
    const tasks = data.tasks || [];
    const stats = data.stats || {};
    const categories = stats.categories || [];
    const catNames = Array.from(new Set([
        ...TODO_PRESET_CATEGORIES,
        ...categories.map(c => c.name).filter(c => c !== '未分类'),
    ]));

    const renderDueBadge = (t) => {
        if (!t.due_date) {
            return `<span class="px-2 py-0.5 rounded-full text-[11px] bg-purple-50 text-purple-600">📌 长期/无日期</span>`;
        }
        if (t.is_done) {
            return `<span class="font-mono text-xs text-gray-400">📅 ${escTodo(t.due_date)}</span>`;
        }
        if (t.due_date < today) {
            return `<span class="px-2 py-0.5 rounded-full text-[11px] font-mono bg-rose-50 text-rose-600 font-medium">⚠️ 已逾期 ${escTodo(t.due_date)}</span>`;
        }
        if (t.due_date === today) {
            return `<span class="px-2 py-0.5 rounded-full text-[11px] font-mono bg-emerald-50 text-emerald-700 font-medium">🎯 今天 ${escTodo(t.due_date)}</span>`;
        }
        return `<span class="px-2 py-0.5 rounded-full text-[11px] font-mono bg-gray-100 text-gray-600">📅 ${escTodo(t.due_date)}</span>`;
    };

    const renderTaskRow = (t) => {
        const prio = TODO_PRIORITIES[t.priority] || TODO_PRIORITIES[2];
        const catLabel = t.category || '未分类';
        const subs = Array.isArray(t.subtasks) ? t.subtasks : [];
        const subDoneCount = subs.filter(s => s.done).length;

        return `
        <div class="group bg-white rounded-xl border ${t.is_done ? 'border-gray-100 bg-gray-50/40' : 'border-gray-100 hover:border-emerald-200 hover:shadow-sm'} transition p-4">
            <div class="flex items-start gap-3">
                <button type="button" data-todo-toggle="${t.id}" title="${t.is_done ? '标为未完成' : '标为已完成'}"
                    class="mt-0.5 w-5 h-5 rounded-md border-2 flex items-center justify-center shrink-0 transition ${t.is_done ? 'bg-emerald-500 border-emerald-500 text-white' : 'border-gray-300 hover:border-emerald-500 bg-white text-transparent'}">
                    <span class="text-xs font-bold leading-none">✓</span>
                </button>
                <div class="flex-1 min-w-0">
                    <div class="flex items-start justify-between gap-2">
                        <div data-todo-edit="${t.id}" class="cursor-pointer flex-1 min-w-0">
                            <div class="text-sm font-semibold leading-snug ${t.is_done ? 'line-through text-gray-400' : 'text-gray-800 group-hover:text-emerald-700'} transition">${escTodo(t.title)}</div>
                        </div>
                        <div class="flex items-center gap-1 shrink-0 opacity-80 group-hover:opacity-100">
                            <button type="button" data-todo-edit="${t.id}" class="px-2 py-1 rounded-lg text-xs text-gray-500 hover:bg-gray-100 hover:text-gray-700">编辑</button>
                            <button type="button" data-todo-del="${t.id}" class="px-2 py-1 rounded-lg text-xs text-gray-400 hover:bg-rose-50 hover:text-rose-600">删除</button>
                        </div>
                    </div>

                    ${t.description ? `<div class="text-xs text-gray-500 mt-1.5 whitespace-pre-line leading-relaxed bg-gray-50/80 rounded-lg px-3 py-2">${escTodo(t.description)}</div>` : ''}

                    ${subs.length > 0 ? `
                    <div class="mt-2.5 pl-1 space-y-1">
                        <div class="text-[11px] text-gray-400 mb-1">子任务（${subDoneCount}/${subs.length}）</div>
                        ${subs.map((s, idx) => `
                        <label class="flex items-center gap-2 text-xs cursor-pointer py-0.5">
                            <input type="checkbox" data-todo-sub="${t.id}" data-sub-idx="${idx}" ${s.done ? 'checked' : ''} class="rounded text-emerald-500 focus:ring-emerald-400">
                            <span class="${s.done ? 'line-through text-gray-400' : 'text-gray-700'}">${escTodo(s.title)}</span>
                        </label>`).join('')}
                    </div>` : ''}

                    <div class="flex flex-wrap items-center gap-2 mt-2.5 text-xs">
                        <button type="button" data-todo-cat-pick="${escTodo(catLabel)}" class="px-2 py-0.5 rounded-md border text-[11px] font-medium ${todoCatClass(t.category)}">${escTodo(catLabel)}</button>
                        ${t.source === 'tennis_sync' ? `<span class="px-2 py-0.5 rounded-full text-[11px] bg-teal-50 text-teal-700 border border-teal-200/80" title="来自网球日志约球计划，自动保持同步">🎾 自动同步</span>` : ''}
                        ${renderDueBadge(t)}
                        ${t.reminder_time ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-mono bg-amber-50 text-amber-700">⏰ ${escTodo(t.reminder_time)}</span>` : ''}
                        ${t.priority >= 3 ? `<span class="px-2 py-0.5 rounded-full text-[11px] ${prio.badge}">${prio.label}优先级</span>` : ''}
                        ${(t.tags || []).map(tg => `<button type="button" data-todo-tag-pick="${escTodo(tg)}" class="px-2 py-0.5 rounded-full text-[11px] bg-gray-100 hover:bg-emerald-50 hover:text-emerald-700 text-gray-500 transition">#${escTodo(tg)}</button>`).join('')}
                    </div>
                </div>
            </div>
        </div>`;
    };

    view.innerHTML = `
    ${window.__dashboardFrom === 'todo' ? `<a href="#/home" class="inline-flex items-center gap-1 text-sm text-gray-400 hover:text-gray-600 mb-3">← 返回仪表盘</a>` : ''}
    <!-- 顶栏 -->
    <div class="flex flex-wrap items-start justify-between gap-4 mb-5">
        <div>
            <h1 class="text-2xl font-bold text-gray-800 flex items-center gap-2">📋 待办清单</h1>
            <p class="text-sm text-gray-400 mt-1">管理日常计划、待办事项、子任务与长期愿望清单</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
            <button id="todoAddBtn" type="button" class="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-medium shadow-sm transition">＋ 新建待办</button>
            <button id="todoImportBtn" type="button" class="px-3.5 py-2 rounded-xl bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-200 text-sm font-medium transition">📥 导入（.xls / CSV / JSON）</button>
            <a href="/api/todo/export" class="px-3.5 py-2 rounded-xl bg-white hover:bg-gray-50 text-gray-600 border border-gray-200 text-sm font-medium transition">📤 导出备份</a>
        </div>
    </div>

    <!-- KPI 卡片 -->
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <button type="button" data-todo-status="open" class="text-left bg-white rounded-2xl border ${st.status === 'open' ? 'border-emerald-300 ring-2 ring-emerald-100' : 'border-gray-100 hover:border-emerald-200'} p-4 transition">
            <div class="text-xs text-gray-400">待办中</div>
            <div class="text-2xl font-bold text-emerald-600 mt-1">${stats.open || 0} <span class="text-sm font-normal text-gray-400">项</span></div>
            <div class="text-xs text-gray-400 mt-1">今日 ${stats.today_open || 0} 项${stats.overdue > 0 ? ` · <span class="text-rose-500 font-medium">逾期 ${stats.overdue} 项</span>` : ''}</div>
        </button>
        <button type="button" data-todo-status="done" class="text-left bg-white rounded-2xl border ${st.status === 'done' ? 'border-sky-300 ring-2 ring-sky-100' : 'border-gray-100 hover:border-sky-200'} p-4 transition">
            <div class="text-xs text-gray-400">已完成</div>
            <div class="text-2xl font-bold text-gray-800 mt-1">${stats.done || 0} <span class="text-sm font-normal text-gray-400">项</span></div>
            <div class="text-xs text-emerald-600 mt-1">总完成率 ${stats.completion_rate || 0}%</div>
        </button>
        <button type="button" data-todo-status="nodate" class="text-left bg-white rounded-2xl border ${st.status === 'nodate' ? 'border-purple-300 ring-2 ring-purple-100' : 'border-gray-100 hover:border-purple-200'} p-4 transition">
            <div class="text-xs text-gray-400">长期 / 无日期清单</div>
            <div class="text-2xl font-bold text-purple-600 mt-1">${stats.no_date || 0} <span class="text-sm font-normal text-gray-400">项</span></div>
            <div class="text-xs text-gray-400 mt-1">随时想做、人生清单与灵感</div>
        </button>
        <button type="button" data-todo-status="all" class="text-left bg-white rounded-2xl border ${st.status === 'all' ? 'border-amber-300 ring-2 ring-amber-100' : 'border-gray-100 hover:border-amber-200'} p-4 transition">
            <div class="text-xs text-gray-400">全部事项</div>
            <div class="text-2xl font-bold text-gray-800 mt-1">${stats.total || 0} <span class="text-sm font-normal text-gray-400">项</span></div>
            <div class="text-xs text-gray-400 mt-1">共 ${categories.length} 个分类</div>
        </button>
    </div>

    <!-- 快速添加栏 -->
    <div class="bg-white rounded-2xl border border-gray-100 p-3.5 mb-5 flex flex-wrap items-center gap-2.5 shadow-sm">
        <input id="todoQuickTitle" type="text" placeholder="快速添加一条待办（支持 #标签，按回车直接创建）..."
            class="flex-1 min-w-[220px] px-3.5 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:border-emerald-400">
        <select id="todoQuickCat" class="px-3 py-2 text-xs border border-gray-200 rounded-xl bg-white text-gray-600">
            <option value="">无分类</option>
            ${catNames.map(c => `<option value="${escTodo(c)}" ${st.category === c ? 'selected' : ''}>${escTodo(c)}</option>`).join('')}
        </select>
        <input id="todoQuickDate" type="date" value="${today}" title="计划日期（清空则为长期/无日期）"
            class="px-3 py-2 text-xs border border-gray-200 rounded-xl text-gray-600">
        <select id="todoQuickPrio" class="px-2.5 py-2 text-xs border border-gray-200 rounded-xl bg-white text-gray-600">
            <option value="2" selected>中优先级</option>
            <option value="3">高优先级</option>
            <option value="4">紧急</option>
            <option value="1">低优先级</option>
        </select>
        <button id="todoQuickSubmit" type="button" class="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-medium transition">添加</button>
    </div>

    <!-- 筛选栏 -->
    <div class="bg-white rounded-2xl border border-gray-100 p-4 mb-5 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex flex-wrap items-center gap-1.5">
                ${[
                    { k: 'open',   label: '待办中', count: stats.open || 0 },
                    { k: 'all',    label: '全部',   count: stats.total || 0 },
                    { k: 'done',   label: '已完成', count: stats.done || 0 },
                    { k: 'nodate', label: '长期/无日期', count: stats.no_date || 0 },
                ].map(tab => `
                    <button type="button" data-todo-status="${tab.k}" class="px-3 py-1.5 rounded-full text-xs font-medium border transition ${st.status === tab.k ? 'bg-emerald-500 text-white border-emerald-500' : 'bg-white text-gray-600 border-gray-200 hover:border-emerald-300'}">${tab.label} <span class="opacity-75">${tab.count}</span></button>
                `).join('')}
            </div>
            <div class="relative">
                <input id="todoSearchInput" type="text" value="${escTodo(st.q)}" placeholder="搜索标题、描述、子任务、#标签..."
                    class="w-60 sm:w-72 pl-8 pr-3 py-1.5 text-xs border border-gray-200 rounded-lg focus:outline-none focus:border-emerald-400">
                <span class="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-xs">🔍</span>
            </div>
        </div>

        <!-- 分类胶囊 -->
        <div class="flex flex-wrap items-center gap-1.5 pt-2 border-t border-gray-100">
            <span class="text-[11px] text-gray-400 mr-1">📂 分类：</span>
            <button type="button" data-todo-cat="all" class="px-2.5 py-1 rounded-full text-xs border transition ${st.category === 'all' ? 'bg-gray-800 text-white border-gray-800' : 'bg-white text-gray-600 border-gray-200 hover:border-gray-400'}">全部 ${stats.total || 0}</button>
            ${categories.map(c => `
                <button type="button" data-todo-cat="${escTodo(c.name)}" class="px-2.5 py-1 rounded-full text-xs border transition ${st.category === c.name ? 'bg-emerald-500 text-white border-emerald-500' : 'bg-gray-50 text-gray-600 border-gray-200 hover:border-emerald-300'}">${escTodo(c.name)} <span class="opacity-70">${c.total}</span></button>
            `).join('')}
        </div>

        ${(stats.tags || []).length > 0 ? `
        <div class="flex flex-wrap items-center gap-1.5 pt-2 border-t border-gray-100">
            <span class="text-[11px] text-gray-400 mr-1">🏷️ 标签：</span>
            ${st.tag ? `<button type="button" data-todo-tag="" class="px-2 py-0.5 rounded-full text-[11px] bg-gray-200 text-gray-700 hover:bg-gray-300">✕ 清除「#${escTodo(st.tag)}」</button>` : ''}
            ${(stats.tags || []).slice(0, 16).map(tg => `
                <button type="button" data-todo-tag="${escTodo(tg.name)}" class="px-2 py-0.5 rounded-full text-[11px] border transition ${st.tag === tg.name ? 'bg-emerald-500 text-white border-emerald-500' : 'bg-gray-50 text-gray-600 border-gray-200 hover:border-emerald-300'}">#${escTodo(tg.name)} <span class="opacity-65">${tg.total}</span></button>
            `).join('')}
        </div>` : ''}
    </div>

    <!-- 任务列表 -->
    ${tasks.length === 0 ? `
    <div class="bg-white rounded-2xl border border-gray-100 py-14 text-center">
        <div class="text-4xl mb-2">✅</div>
        <div class="text-sm font-medium text-gray-600">${st.status === 'open' && (stats.total || 0) > 0 ? '当前筛选下没有待办事项，太棒了！' : '暂无符合条件的事项'}</div>
        ${(st.category !== 'all' || st.tag || st.q) ? `<button id="todoResetBtn" type="button" class="mt-3 px-4 py-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-xs text-gray-700">重置筛选</button>` : ''}
    </div>` : `
    <div class="space-y-2.5">
        ${tasks.map(renderTaskRow).join('')}
    </div>`}`;

    // ---- 事件绑定 ----
    const taskMap = Object.fromEntries(tasks.map(t => [String(t.id), t]));
    $('#todoAddBtn').onclick = () => openTodoEditorModal(null, catNames);
    $('#todoImportBtn').onclick = () => openTodoImportModal();
    $('#todoResetBtn') && ($('#todoResetBtn').onclick = () => {
        Object.assign(st, { status: 'all', category: 'all', tag: '', q: '' });
        renderTodoListPage();
    });

    const submitQuick = async () => {
        const input = $('#todoQuickTitle');
        const title = (input.value || '').trim();
        if (!title) { input.focus(); return; }
        try {
            await api('POST', '/api/todo/tasks', {
                title,
                category: $('#todoQuickCat').value,
                due_date: $('#todoQuickDate').value,
                priority: parseInt($('#todoQuickPrio').value, 10) || 2,
                is_done: false,
            });
            input.value = '';
            todoToast(`已添加「${title}」`);
            renderTodoListPage();
        } catch (err) {
            todoToast('添加失败：' + err.message, 'error');
        }
    };
    $('#todoQuickSubmit').onclick = submitQuick;
    $('#todoQuickTitle').onkeydown = (e) => { if (e.key === 'Enter') submitQuick(); };

    $$('[data-todo-status]').forEach(btn => {
        btn.onclick = () => { st.status = btn.dataset.todoStatus; renderTodoListPage(); };
    });
    $$('[data-todo-cat]').forEach(btn => {
        btn.onclick = () => { st.category = btn.dataset.todoCat; renderTodoListPage(); };
    });
    $$('[data-todo-cat-pick]').forEach(btn => {
        btn.onclick = () => { st.category = btn.dataset.todoCatPick; renderTodoListPage(); };
    });
    $$('[data-todo-tag]').forEach(btn => {
        btn.onclick = () => {
            const tg = btn.dataset.todoTag;
            st.tag = st.tag === tg ? '' : tg;
            renderTodoListPage();
        };
    });
    $$('[data-todo-tag-pick]').forEach(btn => {
        btn.onclick = () => { st.tag = btn.dataset.todoTagPick; renderTodoListPage(); };
    });

    const searchInput = $('#todoSearchInput');
    if (searchInput) {
        let timer = null;
        searchInput.oninput = () => {
            clearTimeout(timer);
            timer = setTimeout(() => { st.q = searchInput.value.trim(); renderTodoListPage(); }, 280);
        };
        searchInput.onkeydown = (e) => {
            if (e.key === 'Enter') { clearTimeout(timer); st.q = searchInput.value.trim(); renderTodoListPage(); }
        };
    }

    $$('[data-todo-toggle]').forEach(btn => {
        btn.onclick = async () => {
            const t = taskMap[btn.dataset.todoToggle];
            if (!t) return;
            try {
                await api('PUT', `/api/todo/tasks/${t.id}`, { ...t, is_done: !t.is_done });
                renderTodoListPage();
            } catch (err) {
                todoToast('更新失败：' + err.message, 'error');
            }
        };
    });
    $$('[data-todo-sub]').forEach(cb => {
        cb.onchange = async () => {
            const t = taskMap[cb.dataset.todoSub];
            const idx = parseInt(cb.dataset.subIdx, 10);
            if (!t || !Array.isArray(t.subtasks) || !t.subtasks[idx]) return;
            const nextSubs = t.subtasks.map((s, i) => i === idx ? { ...s, done: cb.checked } : s);
            try {
                await api('PUT', `/api/todo/tasks/${t.id}`, { ...t, subtasks: nextSubs });
                renderTodoListPage();
            } catch (err) {
                todoToast('更新子任务失败：' + err.message, 'error');
            }
        };
    });
    $$('[data-todo-edit]').forEach(btn => {
        btn.onclick = () => {
            const t = taskMap[btn.dataset.todoEdit];
            if (t) openTodoEditorModal(t, catNames);
        };
    });
    $$('[data-todo-del]').forEach(btn => {
        btn.onclick = async () => {
            const t = taskMap[btn.dataset.todoDel];
            if (!t) return;
            if (!confirm(`确定删除待办「${t.title}」吗？`)) return;
            try {
                await api('DELETE', `/api/todo/tasks/${t.id}`);
                todoToast('已删除', 'info');
                renderTodoListPage();
            } catch (err) {
                todoToast('删除失败：' + err.message, 'error');
            }
        };
    });
}

// ========== 2. 待办日历 ==========
async function renderTodoCalendarPage() {
    todoDisposeChart();
    const view = $('#view');
    const st = __todoState;
    const today = new Date();
    const todayStr = todoTodayStr();
    if (!st.calMonth) st.calMonth = new Date(today.getFullYear(), today.getMonth(), 1);

    const y = st.calMonth.getFullYear();
    const m = st.calMonth.getMonth();
    const monthStr = `${y}-${String(m + 1).padStart(2, '0')}`;

    const data = await api('GET', `/api/todo/tasks?month=${encodeURIComponent(monthStr)}`);
    const tasks = data.tasks || [];
    const stats = data.stats || {};
    const catNames = Array.from(new Set([...TODO_PRESET_CATEGORIES, ...(stats.categories || []).map(c => c.name).filter(c => c !== '未分类')]));

    const byDay = {};
    let mDone = 0, mOpen = 0;
    tasks.forEach(t => {
        if (!t.due_date) return;
        if (!byDay[t.due_date]) byDay[t.due_date] = [];
        byDay[t.due_date].push(t);
        if (t.is_done) mDone++; else mOpen++;
    });

    const startW = new Date(y, m, 1).getDay();
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    if (!st.calSelectedDate || !st.calSelectedDate.startsWith(monthStr)) {
        st.calSelectedDate = todayStr.startsWith(monthStr) ? todayStr : `${monthStr}-01`;
    }

    const cells = [];
    for (let i = 0; i < startW; i++) cells.push('<div class="min-h-[108px] rounded-xl bg-gray-50/60"></div>');
    for (let d = 1; d <= daysInMonth; d++) {
        const ds = `${monthStr}-${String(d).padStart(2, '0')}`;
        const list = byDay[ds] || [];
        const isToday = ds === todayStr;
        const isSel = ds === st.calSelectedDate;
        const dow = new Date(y, m, d).getDay();
        const isWeekend = dow === 0 || dow === 6;

        cells.push(`
        <div data-cal-day="${ds}" class="min-h-[108px] rounded-xl border p-2 flex flex-col cursor-pointer transition ${isSel ? 'border-emerald-400 ring-2 ring-emerald-200 bg-emerald-50/30' : isToday ? 'border-blue-300 bg-blue-50/50' : list.length ? 'border-gray-200 bg-white hover:border-emerald-300' : 'border-gray-100 bg-white hover:border-gray-200'}">
            <div class="flex items-center justify-between mb-1">
                <span class="text-sm font-medium ${isToday ? 'text-blue-600 font-bold' : isWeekend ? 'text-rose-400' : 'text-gray-500'}">${d}</span>
                ${list.length ? `<span class="text-[10px] px-1.5 py-0.2 rounded-full bg-gray-100 text-gray-500 font-mono">${list.length}</span>` : ''}
            </div>
            <div class="space-y-1 flex-1 overflow-hidden">
                ${list.slice(0, 3).map(t => `
                <div class="text-[11px] truncate px-1.5 py-0.5 rounded ${t.is_done ? 'bg-emerald-50/80 text-emerald-700 line-through opacity-75' : 'bg-amber-50 text-amber-800 font-medium'}" title="${escTodo(t.title)}">
                    ${t.is_done ? '✓' : '•'} ${escTodo(t.title)}
                </div>`).join('')}
                ${list.length > 3 ? `<div class="text-[10px] text-gray-400 pl-1">+${list.length - 3} 项...</div>` : ''}
            </div>
        </div>`);
    }

    const selList = byDay[st.calSelectedDate] || [];

    view.innerHTML = `
    <div class="flex flex-wrap items-start justify-between gap-4 mb-5">
        <div>
            <h1 class="text-2xl font-bold text-gray-800">📅 待办日历</h1>
            <p class="text-sm text-gray-400 mt-1">按日期回溯与安排计划，点击日期查看当日明细或直接新增</p>
        </div>
        <a href="#/todo" class="px-3.5 py-2 rounded-xl bg-white hover:bg-gray-50 border border-gray-200 text-sm text-gray-600 transition">← 返回待办清单</a>
    </div>

    <div class="bg-white rounded-2xl border border-gray-100 p-5 mb-5">
        <div class="flex items-center justify-between flex-wrap gap-2 mb-4">
            <div class="flex items-center gap-3">
                <button id="todoCalPrev" type="button" class="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-500 text-lg">‹</button>
                <div class="text-lg font-semibold text-gray-800">${y} 年 ${m + 1} 月</div>
                <button id="todoCalNext" type="button" class="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-500 text-lg">›</button>
                <button id="todoCalToday" type="button" class="text-xs text-blue-500 hover:underline">回到本月</button>
            </div>
            <div class="text-sm text-gray-500">本月共 <span class="font-semibold text-gray-800">${tasks.length}</span> 项 · 已完成 <span class="font-semibold text-emerald-600">${mDone}</span> · 待办 <span class="font-semibold text-amber-600">${mOpen}</span></div>
        </div>
        <div class="grid grid-cols-7 gap-1.5 mb-1.5 text-center text-xs text-gray-400">
            ${['日','一','二','三','四','五','六'].map((w, i) => `<div class="py-1 ${i === 0 || i === 6 ? 'text-rose-400 font-semibold' : ''}">周${w}</div>`).join('')}
        </div>
        <div class="grid grid-cols-7 gap-1.5">${cells.join('')}</div>
    </div>

    <!-- 当日明细面板 -->
    <div class="bg-white rounded-2xl border border-gray-100 p-5">
        <div class="flex items-center justify-between mb-3">
            <h2 class="text-base font-bold text-gray-800">📌 ${escTodo(st.calSelectedDate)} 的事项（${selList.length}）</h2>
            <button id="todoCalAddDay" type="button" class="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-medium transition">＋ 在该日新建待办</button>
        </div>
        ${selList.length === 0 ? `<div class="text-xs text-gray-400 py-8 text-center">该日暂无安排</div>` : `
        <div class="space-y-2">
            ${selList.map(t => `
            <div class="flex items-center justify-between gap-3 p-3 rounded-xl border border-gray-100 hover:bg-gray-50/70">
                <div class="flex items-center gap-3 min-w-0">
                    <button type="button" data-cal-toggle="${t.id}" class="w-5 h-5 rounded-md border-2 flex items-center justify-center shrink-0 ${t.is_done ? 'bg-emerald-500 border-emerald-500 text-white' : 'border-gray-300 bg-white text-transparent'}"><span class="text-xs font-bold">✓</span></button>
                    <div class="min-w-0">
                        <div class="text-sm font-medium ${t.is_done ? 'line-through text-gray-400' : 'text-gray-800'} truncate">${escTodo(t.title)}</div>
                        ${t.description ? `<div class="text-xs text-gray-400 truncate mt-0.5">${escTodo(t.description)}</div>` : ''}
                    </div>
                </div>
                <div class="flex items-center gap-2 shrink-0">
                    ${t.category ? `<span class="px-2 py-0.5 rounded border text-[11px] ${todoCatClass(t.category)}">${escTodo(t.category)}</span>` : ''}
                    ${t.reminder_time ? `<span class="text-xs font-mono text-amber-600">⏰ ${escTodo(t.reminder_time)}</span>` : ''}
                    <button type="button" data-cal-edit="${t.id}" class="text-xs text-gray-500 hover:text-emerald-600 px-2 py-1">编辑</button>
                </div>
            </div>`).join('')}
        </div>`}
    </div>`;

    const taskMap = Object.fromEntries(tasks.map(t => [String(t.id), t]));
    $('#todoCalPrev').onclick = () => { st.calMonth = new Date(y, m - 1, 1); renderTodoCalendarPage(); };
    $('#todoCalNext').onclick = () => { st.calMonth = new Date(y, m + 1, 1); renderTodoCalendarPage(); };
    $('#todoCalToday').onclick = () => { st.calMonth = new Date(today.getFullYear(), today.getMonth(), 1); st.calSelectedDate = todayStr; renderTodoCalendarPage(); };
    $$('[data-cal-day]').forEach(cell => {
        cell.onclick = () => { st.calSelectedDate = cell.dataset.calDay; renderTodoCalendarPage(); };
    });
    $('#todoCalAddDay').onclick = () => openTodoEditorModal({ due_date: st.calSelectedDate, priority: 2, is_done: false }, catNames, () => renderTodoCalendarPage());
    $$('[data-cal-toggle]').forEach(btn => {
        btn.onclick = async () => {
            const t = taskMap[btn.dataset.calToggle];
            if (!t) return;
            await api('PUT', `/api/todo/tasks/${t.id}`, { ...t, is_done: !t.is_done });
            renderTodoCalendarPage();
        };
    });
    $$('[data-cal-edit]').forEach(btn => {
        btn.onclick = () => {
            const t = taskMap[btn.dataset.calEdit];
            if (t) openTodoEditorModal(t, catNames, () => renderTodoCalendarPage());
        };
    });
}

// ========== 3. 完成统计 ==========
async function renderTodoStatsPage() {
    todoDisposeChart();
    const view = $('#view');
    const data = await api('GET', '/api/todo/stats');
    const stats = data.stats || {};
    const cats = stats.categories || [];
    const tags = stats.tags || [];
    const months = stats.months || [];

    view.innerHTML = `
    <div class="flex flex-wrap items-start justify-between gap-4 mb-5">
        <div>
            <h1 class="text-2xl font-bold text-gray-800">📊 完成统计</h1>
            <p class="text-sm text-gray-400 mt-1">统计计划执行率、月度趋势、分类构成与高频标签</p>
        </div>
        <a href="#/todo" class="px-3.5 py-2 rounded-xl bg-white hover:bg-gray-50 border border-gray-200 text-sm text-gray-600 transition">← 返回待办清单</a>
    </div>

    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <div class="bg-white rounded-2xl border border-gray-100 p-4">
            <div class="text-xs text-gray-400">累计记录</div>
            <div class="text-2xl font-bold text-gray-800 mt-1">${stats.total || 0} <span class="text-sm font-normal text-gray-400">项</span></div>
            <div class="text-xs text-gray-400 mt-1">覆盖 ${months.length} 个月份</div>
        </div>
        <div class="bg-white rounded-2xl border border-gray-100 p-4">
            <div class="text-xs text-gray-400">总完成率</div>
            <div class="text-2xl font-bold text-emerald-600 mt-1">${stats.completion_rate || 0}%</div>
            <div class="text-xs text-gray-400 mt-1">已完成 ${stats.done || 0} 项</div>
        </div>
        <div class="bg-white rounded-2xl border border-gray-100 p-4">
            <div class="text-xs text-gray-400">待办中</div>
            <div class="text-2xl font-bold text-amber-600 mt-1">${stats.open || 0} <span class="text-sm font-normal text-gray-400">项</span></div>
            <div class="text-xs text-gray-400 mt-1">${stats.overdue > 0 ? `其中逾期 ${stats.overdue} 项` : '暂无逾期事项'}</div>
        </div>
        <div class="bg-white rounded-2xl border border-gray-100 p-4">
            <div class="text-xs text-gray-400">长期 / 无日期</div>
            <div class="text-2xl font-bold text-purple-600 mt-1">${stats.no_date || 0} <span class="text-sm font-normal text-gray-400">项</span></div>
            <div class="text-xs text-gray-400 mt-1">愿望与长期备忘</div>
        </div>
    </div>

    <!-- 月度趋势图 -->
    <div class="bg-white rounded-2xl border border-gray-100 p-5 mb-5">
        <h2 class="text-sm font-bold text-gray-800 mb-3">📈 月度事项与完成趋势</h2>
        <div id="todoStatsMonthChart" class="w-full" style="height:280px;"></div>
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="flex items-center justify-between mb-3">
                <h2 class="text-sm font-bold text-gray-800">📂 分类分布</h2>
                <span class="text-xs text-gray-400">共 ${cats.length} 类</span>
            </div>
            <div class="space-y-3">
                ${cats.map(c => {
                    const max = cats[0]?.total || 1;
                    const pct = Math.max(4, Math.round((c.total / max) * 100));
                    const rate = c.total > 0 ? Math.round((c.done / c.total) * 100) : 0;
                    return `
                    <div data-stat-cat="${escTodo(c.name)}" class="cursor-pointer group">
                        <div class="flex items-center justify-between text-xs mb-1">
                            <span class="font-medium text-gray-700 group-hover:text-emerald-600">${escTodo(c.name)}</span>
                            <span class="font-mono text-gray-500">${c.total} 项（完成 ${c.done} · ${rate}%）</span>
                        </div>
                        <div class="h-2 bg-gray-100 rounded-full overflow-hidden">
                            <div class="h-full bg-emerald-400 rounded-full" style="width:${pct}%"></div>
                        </div>
                    </div>`;
                }).join('')}
            </div>
        </div>

        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="flex items-center justify-between mb-3">
                <h2 class="text-sm font-bold text-gray-800">🏷️ 高频标签</h2>
                <span class="text-xs text-gray-400">共 ${tags.length} 个标签</span>
            </div>
            ${tags.length === 0 ? `<div class="text-xs text-gray-400 py-8 text-center">暂无标签</div>` : `
            <div class="flex flex-wrap gap-2">
                ${tags.slice(0, 30).map(tg => `
                <button type="button" data-stat-tag="${escTodo(tg.name)}" class="px-3 py-1.5 rounded-full text-xs bg-gray-50 hover:bg-emerald-50 text-gray-700 hover:text-emerald-700 border border-gray-200 hover:border-emerald-200 transition">
                    #${escTodo(tg.name)} <span class="font-mono text-gray-400 ml-1">${tg.total}</span>
                </button>`).join('')}
            </div>`}
        </div>
    </div>`;

    $$('[data-stat-cat]').forEach(el => {
        el.onclick = () => {
            __todoState.status = 'all';
            __todoState.category = el.dataset.statCat;
            __todoState.tag = '';
            location.hash = '#/todo';
        };
    });
    $$('[data-stat-tag]').forEach(el => {
        el.onclick = () => {
            __todoState.status = 'all';
            __todoState.category = 'all';
            __todoState.tag = el.dataset.statTag;
            location.hash = '#/todo';
        };
    });

    const chartEl = document.getElementById('todoStatsMonthChart');
    if (chartEl && typeof echarts !== 'undefined' && months.length > 0) {
        const chart = echarts.init(chartEl);
        __todoState.statsChart = chart;
        chart.setOption({
            tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
            legend: { data: ['已完成', '待办中'], bottom: 4, textStyle: { color: '#6b7280', fontSize: 12 } },
            grid: { left: 42, right: 20, top: 24, bottom: 46 },
            xAxis: { type: 'category', data: months.map(x => x.month), axisLabel: { color: '#6b7280', fontSize: 11 } },
            yAxis: { type: 'value', minInterval: 1, axisLabel: { color: '#6b7280', fontSize: 11 }, splitLine: { lineStyle: { color: '#f3f4f6' } } },
            series: [
                { name: '已完成', type: 'bar', stack: 'total', barMaxWidth: 28, itemStyle: { color: '#10b981', borderRadius: [0, 0, 0, 0] }, data: months.map(x => x.done) },
                { name: '待办中', type: 'bar', stack: 'total', barMaxWidth: 28, itemStyle: { color: '#f59e0b', borderRadius: [4, 4, 0, 0] }, data: months.map(x => x.open) },
            ],
        });
        __todoState.statsResizeHandler = () => { if (__todoState.statsChart) __todoState.statsChart.resize(); };
        window.addEventListener('resize', __todoState.statsResizeHandler);
    }
}

// ========== 新增 / 编辑待办弹窗 ==========
function openTodoEditorModal(task, catNames, onSaved) {
    const isEdit = !!(task && task.id);
    const root = $('#modalRoot');
    const init = {
        category: task?.category || '',
        title: task?.title || '',
        description: task?.description || '',
        subtasks: Array.isArray(task?.subtasks) ? task.subtasks.map(s => ({ ...s })) : [],
        due_date: task?.due_date || '',
        reminder_time: task?.reminder_time || '',
        priority: task?.priority || 2,
        tags: Array.isArray(task?.tags) ? [...task.tags] : [],
        is_done: !!task?.is_done,
    };

    const renderSubEditor = () => {
        const box = $('#tf_sub_list');
        if (!box) return;
        box.innerHTML = init.subtasks.map((s, idx) => `
        <div class="flex items-center gap-2">
            <input type="checkbox" data-ed-sub-cb="${idx}" ${s.done ? 'checked' : ''} class="rounded text-emerald-500">
            <input type="text" data-ed-sub-txt="${idx}" value="${escTodo(s.title)}" class="flex-1 px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg">
            <button type="button" data-ed-sub-del="${idx}" class="px-2 py-1 text-xs text-gray-400 hover:text-rose-500">✕</button>
        </div>`).join('');
        box.querySelectorAll('[data-ed-sub-cb]').forEach(cb => {
            cb.onchange = () => { init.subtasks[Number(cb.dataset.edSubCb)].done = cb.checked; };
        });
        box.querySelectorAll('[data-ed-sub-txt]').forEach(inp => {
            inp.oninput = () => { init.subtasks[Number(inp.dataset.edSubTxt)].title = inp.value; };
        });
        box.querySelectorAll('[data-ed-sub-del]').forEach(btn => {
            btn.onclick = () => { init.subtasks.splice(Number(btn.dataset.edSubDel), 1); renderSubEditor(); };
        });
    };

    root.innerHTML = `
    <div id="todoModalBg" class="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
        <div class="bg-white rounded-2xl shadow-2xl border border-gray-100 w-full max-w-xl max-h-[90vh] flex flex-col overflow-hidden">
            <div class="px-6 py-4 border-b border-gray-100 flex items-center justify-between shrink-0">
                <h2 class="text-base font-bold text-gray-800">✅ ${isEdit ? '编辑待办' : '新建待办'}</h2>
                <button id="todoModalClose" type="button" class="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-400 text-lg">✕</button>
            </div>
            <div class="p-6 overflow-y-auto space-y-4 text-sm">
                <div>
                    <label class="block text-xs text-gray-500 mb-1">事件内容 <span class="text-rose-500">*</span></label>
                    <input id="tf_title" type="text" value="${escTodo(init.title)}" placeholder="输入待办标题（可含 #标签）"
                        class="w-full px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-emerald-400">
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">分类（可选或手动输入）</label>
                        <input id="tf_cat" list="todoCatDatalist" type="text" value="${escTodo(init.category)}" placeholder="如：网球 / 生活 / 学习"
                            class="w-full px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-emerald-400">
                        <datalist id="todoCatDatalist">
                            ${(catNames || TODO_PRESET_CATEGORIES).map(c => `<option value="${escTodo(c)}"></option>`).join('')}
                        </datalist>
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">优先级</label>
                        <select id="tf_prio" class="w-full px-3 py-2 border border-gray-200 rounded-lg bg-white">
                            <option value="1" ${init.priority === 1 ? 'selected' : ''}>低</option>
                            <option value="2" ${init.priority === 2 ? 'selected' : ''}>中</option>
                            <option value="3" ${init.priority === 3 ? 'selected' : ''}>高</option>
                            <option value="4" ${init.priority === 4 ? 'selected' : ''}>紧急</option>
                        </select>
                    </div>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <div class="flex items-center justify-between mb-1">
                            <label class="text-xs text-gray-500">计划日期（留空为长期）</label>
                            <div class="flex gap-1.5 text-[11px]">
                                <button id="tf_date_today" type="button" class="text-emerald-600 hover:underline">今天</button>
                                <button id="tf_date_tmrw" type="button" class="text-sky-600 hover:underline">明天</button>
                                <button id="tf_date_clear" type="button" class="text-gray-400 hover:underline">清空</button>
                            </div>
                        </div>
                        <input id="tf_date" type="date" value="${escTodo(init.due_date)}"
                            class="w-full px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-emerald-400">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">提醒时间（可选）</label>
                        <input id="tf_rem" type="time" value="${escTodo(init.reminder_time)}"
                            class="w-full px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-emerald-400">
                    </div>
                </div>

                <div>
                    <label class="block text-xs text-gray-500 mb-1">标签（空格或逗号分隔）</label>
                    <input id="tf_tags" type="text" value="${escTodo(init.tags.join(' '))}" placeholder="如：YT长盘赛 早餐"
                        class="w-full px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-emerald-400">
                </div>

                <div>
                    <label class="block text-xs text-gray-500 mb-1">详细描述 / 备忘</label>
                    <textarea id="tf_desc" rows="3" placeholder="补充地点、注意事项或备忘..."
                        class="w-full px-3 py-2 border border-gray-200 rounded-lg focus:outline-none focus:border-emerald-400 resize-y">${escTodo(init.description)}</textarea>
                </div>

                <div>
                    <div class="flex items-center justify-between mb-1.5">
                        <label class="text-xs text-gray-500">子任务</label>
                        <button id="tf_sub_add" type="button" class="text-xs text-emerald-600 hover:underline">＋ 添加子任务</button>
                    </div>
                    <div id="tf_sub_list" class="space-y-1.5"></div>
                </div>

                <label class="inline-flex items-center gap-2 text-xs text-gray-600 cursor-pointer pt-1">
                    <input id="tf_done" type="checkbox" ${init.is_done ? 'checked' : ''} class="rounded text-emerald-500">
                    <span>标记为已完成</span>
                </label>
            </div>
            <div class="px-6 py-4 border-t border-gray-100 bg-gray-50/70 flex items-center justify-end gap-2 shrink-0">
                <button id="todoModalCancel" type="button" class="px-4 py-2 rounded-xl border border-gray-200 bg-white text-gray-600 text-sm">取消</button>
                <button id="todoModalSave" type="button" class="px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-medium">保存</button>
            </div>
        </div>
    </div>`;

    const close = () => { root.innerHTML = ''; };
    $('#todoModalClose').onclick = close;
    $('#todoModalCancel').onclick = close;
    $('#todoModalBg').onclick = (e) => { if (e.target.id === 'todoModalBg') close(); };
    $('#tf_date_today').onclick = () => { $('#tf_date').value = todoTodayStr(); };
    $('#tf_date_tmrw').onclick = () => { $('#tf_date').value = todoShiftDate(1); };
    $('#tf_date_clear').onclick = () => { $('#tf_date').value = ''; };
    $('#tf_sub_add').onclick = () => { init.subtasks.push({ title: '', done: false }); renderSubEditor(); };
    renderSubEditor();

    $('#todoModalSave').onclick = async () => {
        const title = ($('#tf_title').value || '').trim();
        if (!title) { todoToast('请填写事件内容', 'error'); $('#tf_title').focus(); return; }
        const tagsRaw = ($('#tf_tags').value || '').trim();
        const tags = tagsRaw ? tagsRaw.split(/[\s,，、;；]+/).map(s => s.trim()).filter(Boolean) : [];
        const payload = {
            category: ($('#tf_cat').value || '').trim(),
            title,
            description: ($('#tf_desc').value || '').trim(),
            subtasks: init.subtasks.filter(s => s.title.trim() !== ''),
            due_date: ($('#tf_date').value || '').trim(),
            reminder_time: ($('#tf_rem').value || '').trim(),
            priority: parseInt($('#tf_prio').value, 10) || 2,
            tags,
            is_done: $('#tf_done').checked,
        };
        try {
            if (isEdit) {
                await api('PUT', `/api/todo/tasks/${task.id}`, payload);
                todoToast('已保存修改');
            } else {
                await api('POST', '/api/todo/tasks', payload);
                todoToast('已新建待办');
            }
            close();
            if (typeof onSaved === 'function') onSaved();
            else renderTodoListPage();
        } catch (err) {
            todoToast('保存失败：' + err.message, 'error');
        }
    };
}

// ========== 导入弹窗（支持 Todo清单 .xls / CSV / JSON） ==========
function openTodoImportModal() {
    const root = $('#modalRoot');
    let pickedFile = null;

    root.innerHTML = `
    <div id="todoImpBg" class="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
        <div class="bg-white rounded-2xl shadow-2xl border border-gray-100 w-full max-w-lg overflow-hidden">
            <div class="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
                <h2 class="text-base font-bold text-gray-800">📥 导入计划与待办</h2>
                <button id="todoImpClose" type="button" class="w-8 h-8 rounded-lg hover:bg-gray-100 text-gray-400 text-lg">✕</button>
            </div>
            <div class="p-6 space-y-4 text-sm">
                <div class="bg-sky-50/70 border border-sky-100 rounded-xl p-3.5 text-xs text-sky-900 space-y-1 leading-relaxed">
                    <div class="font-semibold">支持以下文件直接上传：</div>
                    <div>• <b>Todo清单 App 导出的 .xls 文件</b>（原生解析 taskId / 日期 / 分类 / 事件内容 / 描述 / 子任务 / 是否完成 / 工作量 / 提醒时间，并自动提取 #标签 与去重）</div>
                    <div>• <b>CSV 表格</b> 或 <b>本系统导出的 JSON 备份</b></div>
                </div>
                <label class="block border-2 border-dashed border-gray-200 hover:border-emerald-400 rounded-xl p-6 text-center cursor-pointer bg-gray-50/50 transition">
                    <input id="todoImpFile" type="file" accept=".xls,.csv,.tsv,.json" class="hidden">
                    <div class="text-2xl mb-1">📂</div>
                    <div id="todoImpLabel" class="text-sm font-medium text-gray-700">点击选择 .xls / .csv / .json 文件</div>
                </label>
                <div class="grid grid-cols-3 gap-2 text-xs">
                    <label class="flex items-center gap-1.5 p-2.5 rounded-lg border border-gray-200 cursor-pointer has-[:checked]:border-emerald-400 has-[:checked]:bg-emerald-50/40">
                        <input type="radio" name="todoImpMode" value="merge" checked><span>合并更新</span>
                    </label>
                    <label class="flex items-center gap-1.5 p-2.5 rounded-lg border border-gray-200 cursor-pointer has-[:checked]:border-emerald-400 has-[:checked]:bg-emerald-50/40">
                        <input type="radio" name="todoImpMode" value="skip"><span>跳过已有</span>
                    </label>
                    <label class="flex items-center gap-1.5 p-2.5 rounded-lg border border-gray-200 cursor-pointer has-[:checked]:border-rose-300 has-[:checked]:bg-rose-50/40">
                        <input type="radio" name="todoImpMode" value="replace"><span>清空替换</span>
                    </label>
                </div>
                <div id="todoImpRes"></div>
            </div>
            <div class="px-6 py-4 border-t border-gray-100 bg-gray-50/70 flex items-center justify-end gap-2">
                <button id="todoImpCancel" type="button" class="px-4 py-2 rounded-xl border border-gray-200 bg-white text-gray-600 text-sm">关闭</button>
                <button id="todoImpSubmit" type="button" class="px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-sm font-medium">开始导入</button>
            </div>
        </div>
    </div>`;

    const close = () => { root.innerHTML = ''; };
    $('#todoImpClose').onclick = close;
    $('#todoImpCancel').onclick = close;
    $('#todoImpBg').onclick = (e) => { if (e.target.id === 'todoImpBg') close(); };
    $('#todoImpFile').onchange = (e) => {
        pickedFile = e.target.files && e.target.files[0];
        if (pickedFile) $('#todoImpLabel').textContent = `${pickedFile.name}（${(pickedFile.size / 1024).toFixed(1)} KB）`;
    };
    $('#todoImpSubmit').onclick = async () => {
        if (!pickedFile) { todoToast('请先选择文件', 'error'); return; }
        const mode = document.querySelector('input[name="todoImpMode"]:checked')?.value || 'merge';
        if (mode === 'replace' && !confirm('确定清空现有全部待办后再导入吗？')) return;
        const btn = $('#todoImpSubmit');
        btn.disabled = true;
        btn.textContent = '导入中...';
        try {
            const fd = new FormData();
            fd.append('file', pickedFile);
            fd.append('mode', mode);
            const resp = await fetch('/api/todo/import', { method: 'POST', body: fd });
            const d = await resp.json();
            if (!resp.ok) throw new Error(d.error || '导入失败');
            $('#todoImpRes').innerHTML = `<div class="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">导入完成：共解析 ${d.total} 条（新增 ${d.inserted}，更新 ${d.updated}，跳过 ${d.skipped}）</div>`;
            todoToast(`成功导入 ${d.inserted + d.updated} 条待办`);
            renderTodoListPage();
        } catch (err) {
            $('#todoImpRes').innerHTML = `<div class="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-700">${escTodo(err.message)}</div>`;
        } finally {
            btn.disabled = false;
            btn.textContent = '开始导入';
        }
    };
}

// ========== 🏠 仪表盘待办清单面板（位于天气卡片下方） ==========
const __todoDashState = {
    expanded: false,
    rawTasks: [],
    tasks: [],
    stats: {},
    get privacy() {
        try { return localStorage.getItem('todo_dash_privacy') === '1'; } catch (_) { return false; }
    },
    set privacy(v) {
        try { localStorage.setItem('todo_dash_privacy', v ? '1' : '0'); } catch (_) {}
    },
};

function sortDashboardTodos(tasks, today) {
    return [...(tasks || [])].filter(t => !t.is_done && Boolean(String(t.due_date || '').trim())).sort((a, b) => {
        const rank = (t) => {
            if (t.due_date < today) return 0; // 已逾期最优先
            if (t.due_date === today) return 1; // 今天到期
            return 2; // 未来有日期
        };
        const ra = rank(a), rb = rank(b);
        if (ra !== rb) return ra - rb;
        if (a.due_date !== b.due_date) {
            return a.due_date.localeCompare(b.due_date);
        }
        const ta = String(a.reminder_time || ''), tb = String(b.reminder_time || '');
        if (ta !== tb) {
            if (!ta) return 1;
            if (!tb) return -1;
            return ta.localeCompare(tb);
        }
        if ((b.priority || 2) !== (a.priority || 2)) {
            return (b.priority || 2) - (a.priority || 2);
        }
        return (b.id || 0) - (a.id || 0);
    });
}

window.renderTodoDashboardCard = function (todoData) {
    const today = todoTodayStr();
    const rawTasks = Array.isArray(todoData?.tasks) ? todoData.tasks : [];
    const stats = todoData?.stats || {};
    const openTasks = sortDashboardTodos(rawTasks, today);
    const noDateCount = rawTasks.filter(t => !t.is_done && !String(t.due_date || '').trim()).length;
    const privacy = __todoDashState.privacy;
    const blurCls = privacy ? 'blur-sm group-hover:blur-none transition-all duration-150 select-none' : '';

    __todoDashState.rawTasks = rawTasks;
    __todoDashState.tasks = openTasks;
    __todoDashState.stats = stats;

    const overdueCount = openTasks.filter(t => t.due_date < today).length;
    const todayCount = openTasks.filter(t => t.due_date === today).length;
    const defaultLimit = 8;
    const visibleTasks = __todoDashState.expanded ? openTasks : openTasks.slice(0, defaultLimit);
    const hasMore = openTasks.length > defaultLimit;

    const renderDue = (t) => {
        const shortD = t.due_date.slice(5);
        if (t.due_date < today) return `<span class="text-[11px] text-rose-600 bg-rose-50 px-1.5 py-0.5 rounded font-medium font-mono shrink-0">⚠️ 逾期 ${escTodo(shortD)}</span>`;
        if (t.due_date === today) return `<span class="text-[11px] text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded font-medium shrink-0">🎯 今天</span>`;
        return `<span class="text-[11px] text-gray-500 bg-gray-100 px-1.5 py-0.5 rounded font-mono shrink-0">📅 ${escTodo(shortD)}</span>`;
    };

    const itemsHtml = visibleTasks.length === 0
        ? `<div class="py-6 text-center text-sm text-gray-400">🎉 当前没有设定日期的未完成待办${noDateCount > 0 ? `<span class="text-xs text-gray-400 ml-1">（全部待办中另有 ${noDateCount} 项无日期事项）</span>` : ''}</div>`
        : `<div class="grid grid-cols-1 md:grid-cols-2 gap-2">
            ${visibleTasks.map(t => {
                const isOverdue = !!(t.due_date && t.due_date < today);
                const prio = TODO_PRIORITIES[t.priority || 2] || TODO_PRIORITIES[2];
                const subs = Array.isArray(t.subtasks) ? t.subtasks : [];
                const subDone = subs.filter(s => s.done).length;
                return `
                <div class="group flex items-start gap-2.5 px-3 py-2.5 rounded-xl border transition ${isOverdue ? 'bg-rose-50/40 border-rose-200/80 hover:border-rose-300' : 'bg-gray-50/70 border-gray-100 hover:bg-white hover:border-emerald-200'}">
                    <button type="button" data-dash-todo-done="${t.id}" title="标记完成"
                        class="mt-0.5 w-4 h-4 rounded-full border-2 shrink-0 flex items-center justify-center transition cursor-pointer ${isOverdue ? 'border-rose-400 hover:bg-rose-500 hover:text-white' : 'border-gray-300 hover:border-emerald-500 hover:bg-emerald-500 hover:text-white'} text-transparent text-[10px] leading-none">✓</button>
                    <div class="flex-1 min-w-0">
                        <div class="flex items-center justify-between gap-1.5">
                            <button type="button" data-dash-todo-edit="${t.id}" title="${privacy ? '点击编辑' : escTodo(t.title)}"
                                class="text-left text-sm font-medium text-gray-800 hover:text-emerald-700 truncate cursor-pointer flex-1 min-w-0 ${blurCls}">${escTodo(t.title)}</button>
                            ${renderDue(t)}
                        </div>
                        <div class="flex flex-wrap items-center gap-1.5 mt-1">
                            ${t.category ? `<span class="text-[10px] px-1.5 py-0.5 rounded border ${todoCatClass(t.category)}">${escTodo(t.category)}</span>` : ''}
                            ${t.source === 'tennis_sync' ? `<span class="text-[10px] px-1.5 py-0.5 rounded bg-teal-50 text-teal-700 border border-teal-200/80" title="来自网球日志约球计划自动同步">🎾 自动同步</span>` : ''}
                            ${t.reminder_time ? `<span class="text-[10px] px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 font-mono">⏰ ${escTodo(t.reminder_time)}</span>` : ''}
                            ${(t.priority || 2) >= 3 ? `<span class="text-[10px] px-1.5 py-0.5 rounded ${prio.badge}">${prio.label}优先</span>` : ''}
                            ${subs.length ? `<span class="text-[10px] text-gray-400">子任务 ${subDone}/${subs.length}</span>` : ''}
                            ${t.description ? `<span class="text-[11px] text-gray-400 truncate max-w-[180px] ${blurCls}">${escTodo(t.description)}</span>` : ''}
                        </div>
                    </div>
                </div>`;
            }).join('')}
        </div>`;

    return `
    <div class="relative overflow-hidden bg-gradient-to-br from-indigo-50/85 via-white/90 to-sky-50/75 backdrop-blur-md rounded-3xl border border-indigo-200/60 p-5 shadow-sm">
        <div class="pointer-events-none absolute -top-12 -right-12 w-40 h-40 rounded-full bg-indigo-300/20 blur-2xl"></div>
        <div class="relative z-10">
        <div class="flex flex-wrap items-center justify-between gap-2 mb-3.5">
            <div class="flex flex-wrap items-center gap-2">
                <h2 class="text-base font-bold text-gray-800 flex items-center gap-1.5"><span>✅</span><span>待办清单</span></h2>
                <span class="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 font-medium">${openTasks.length} 项日程待办</span>
                ${overdueCount > 0 ? `<span class="text-xs px-2 py-0.5 rounded-full bg-rose-50 text-rose-600 border border-rose-200 font-medium">⚠️ ${overdueCount} 项逾期</span>` : ''}
                ${todayCount > 0 ? `<span class="text-xs px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">🎯 ${todayCount} 项今日</span>` : ''}
            </div>
            <div class="flex items-center gap-1.5 text-xs">
                <button type="button" data-todo-dash-privacy class="px-2 py-1 rounded-lg text-xs border border-gray-200 hover:bg-gray-50 text-gray-600 cursor-pointer" title="切换工位隐私模糊模式">${privacy ? '🙈 已模糊' : '👁️ 明文'}</button>
                <button type="button" id="dashTodoNewBtn" class="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 font-medium transition cursor-pointer">＋ 新建</button>
                <a href="#/todo" data-from-dashboard="todo" class="text-gray-400 hover:text-emerald-600 transition ml-0.5">全部待办 →</a>
            </div>
        </div>

        <div class="flex items-center gap-2 mb-3">
            <input id="dashTodoQuickInput" type="text" placeholder="快速新增一条今日待办，回车直接保存（支持 #标签）..."
                class="flex-1 px-3 py-1.5 text-sm bg-gray-50 border border-gray-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-400">
            <button type="button" id="dashTodoQuickAddBtn" class="px-3.5 py-1.5 text-xs font-medium rounded-xl bg-gray-900 hover:bg-gray-800 text-white transition cursor-pointer shrink-0">添加</button>
        </div>

        ${itemsHtml}

        ${hasMore ? `
        <div class="mt-3 text-center">
            <button type="button" id="dashTodoToggleMore" class="text-xs text-gray-400 hover:text-emerald-600 transition cursor-pointer">
                ${__todoDashState.expanded ? '收起部分待办 ▴' : `展开全部待办（还有 ${openTasks.length - defaultLimit} 项）▾`}
            </button>
        </div>` : ''}
        </div>
    </div>`;
};

window.bindDashboardTodoEvents = function (slotEl) {
    if (!slotEl) return;

    const refreshSlot = async () => {
        try {
            const fresh = await api('GET', '/api/todo/tasks?status=open');
            if (window.__dashboardCache && window.__dashboardCache.data) {
                window.__dashboardCache.data.todoData = fresh;
                window.__dashboardCache.at = Date.now();
            }
            slotEl.innerHTML = window.renderTodoDashboardCard(fresh);
            window.bindDashboardTodoEvents(slotEl);
        } catch (err) {
            todoToast('刷新待办失败：' + (err.message || err), 'error');
        }
    };

    const categories = (__todoDashState.stats && __todoDashState.stats.categories) || [];
    const catNames = Array.from(new Set([
        ...TODO_PRESET_CATEGORIES,
        ...categories.map(c => c.name).filter(c => c && c !== '未分类'),
    ]));

    // 快速回车新增（默认归到今天，新增后立即可见）
    const quickInput = slotEl.querySelector('#dashTodoQuickInput');
    const quickBtn = slotEl.querySelector('#dashTodoQuickAddBtn');
    const doQuickAdd = async () => {
        const title = (quickInput?.value || '').trim();
        if (!title) return;
        if (quickBtn) quickBtn.disabled = true;
        try {
            await api('POST', '/api/todo/tasks', {
                title,
                category: '',
                due_date: todoTodayStr(),
                priority: 2,
            });
            todoToast('已添加今日待办');
            await refreshSlot();
        } catch (err) {
            todoToast('添加失败：' + (err.message || err), 'error');
            if (quickBtn) quickBtn.disabled = false;
        }
    };
    if (quickBtn) quickBtn.onclick = doQuickAdd;
    if (quickInput) {
        quickInput.onkeydown = (e) => { if (e.key === 'Enter') doQuickAdd(); };
    }

    // 详细新建弹窗（默认预填今天日期，可自行修改）
    const newBtn = slotEl.querySelector('#dashTodoNewBtn');
    if (newBtn) {
        newBtn.onclick = () => openTodoEditorModal({ due_date: todoTodayStr() }, catNames, refreshSlot);
    }

    // 勾选完成
    slotEl.querySelectorAll('[data-dash-todo-done]').forEach(btn => {
        btn.onclick = async () => {
            const id = Number(btn.dataset.dashTodoDone);
            const task = __todoDashState.tasks.find(x => x.id === id);
            if (!task) return;
            btn.disabled = true;
            try {
                await api('PUT', `/api/todo/tasks/${id}`, { ...task, is_done: true });
                todoToast(`已完成「${task.title}」`);
                await refreshSlot();
            } catch (err) {
                todoToast('操作失败：' + (err.message || err), 'error');
                btn.disabled = false;
            }
        };
    });

    // 点击标题编辑
    slotEl.querySelectorAll('[data-dash-todo-edit]').forEach(btn => {
        btn.onclick = () => {
            const id = Number(btn.dataset.dashTodoEdit);
            const task = __todoDashState.tasks.find(x => x.id === id);
            if (task) openTodoEditorModal(task, catNames, refreshSlot);
        };
    });

    // 隐私模糊切换（同微信消息中心）
    const privacyBtn = slotEl.querySelector('[data-todo-dash-privacy]');
    if (privacyBtn) {
        privacyBtn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            __todoDashState.privacy = !__todoDashState.privacy;
            slotEl.innerHTML = window.renderTodoDashboardCard({
                tasks: __todoDashState.rawTasks,
                stats: __todoDashState.stats,
            });
            window.bindDashboardTodoEvents(slotEl);
        };
    }

    // 展开 / 收起
    const toggleBtn = slotEl.querySelector('#dashTodoToggleMore');
    if (toggleBtn) {
        toggleBtn.onclick = () => {
            __todoDashState.expanded = !__todoDashState.expanded;
            slotEl.innerHTML = window.renderTodoDashboardCard({
                tasks: __todoDashState.rawTasks,
                stats: __todoDashState.stats,
            });
            window.bindDashboardTodoEvents(slotEl);
        };
    }

    // 记录来自仪表盘
    slotEl.querySelectorAll('[data-from-dashboard]').forEach(a => {
        a.onclick = () => { window.__dashboardFrom = a.dataset.fromDashboard; };
    });
};
