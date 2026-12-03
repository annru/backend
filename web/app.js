// ========== 工具 ==========
const $ = (s, c = document) => c.querySelector(s);
const $$ = (s, c = document) => [...c.querySelectorAll(s)];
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
    const o = {m, headers: {}};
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

function route() {
    const hash = (location.hash || '#/diet').replace(/^#/, '');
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

    const page = parts[0] || 'diet';
    const sub = parts[1];
    const id = parts[2];

    try {
        if (page === 'diet') {
            if (sub === 'tags') return renderTags();
            if (sub === 'shops') return renderShops();
            if (sub === 'recipes') return renderRecipes();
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
            if (sub === 'storage') return renderTennisStorage();
            if (sub === 'detail') return renderTennisDetail(id);
            return renderTennisRecords();
        }
        view.innerHTML = '<div class="text-gray-400 py-20 text-center">页面不存在</div>';
    } catch(e) {
        view.innerHTML = '<div class="text-red-500 py-20 text-center">加载失败: '+e.message+'</div>';
    }
}
window.addEventListener('hashchange', route);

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

    $('#f_save').onclick = async () => {
        const title = $('#f_title').value.trim();
        const body = {
            id: isEdit ? parseInt(id) : Date.now(),
            timestamp: r?.timestamp || Date.now(),
            title, mealType: $('#f_mealType').value, mealScene: $('#f_mealScene').value,
            shopName: $('#f_shopName').value.trim(),
            tags: $('#f_tags').value.trim(),
            description: $('#f_desc').value.trim(), notes: $('#f_notes').value.trim(),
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
        <table class="w-full text-sm">
            <thead class="text-gray-400 border-b border-gray-100">
                <tr><th class="text-left py-2">名称</th><th class="text-left py-2">备注</th><th class="text-right py-2">到访</th><th class="py-2"></th></tr>
            </thead>
            <tbody>
                ${shops.map(s => `
                <tr class="border-b border-gray-50">
                    <td class="py-3 font-medium">${s.name}</td>
                    <td class="py-3 text-gray-500">${s.note||''}</td>
                    <td class="py-3 text-right">
                        <span class="badge bg-primary/10 text-primary">${s.visitCount}</span>
                    </td>
                    <td class="py-3 text-right">
                        <button data-sdel="${s.id}" class="text-xs text-red-400 hover:text-red-600">删除</button>
                    </td>
                </tr>`).join('')}
            </tbody>
        </table>`}
    </div>`;
    $('#_addShop').onclick = async () => {
        const name = prompt('商家名称');
        if (!name) return;
        await api('POST','/api/diet/shops/'+Date.now(), { id: Date.now(), name, createdAt: Math.floor(Date.now()/1000) });
        route();
    };
    $$('[data-sdel]').forEach(b => b.onclick = async () => {
        if (!(await confirmDialog('删除此商家？','删除',true))) return;
        await api('DELETE','/api/diet/shops/'+b.dataset.sdel);
        route();
    });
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
    const fee = r.fee ? `¥${r.fee.toFixed(0)}` : '';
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
            <div class="bg-gray-50 rounded-lg p-3"><div class="text-gray-400 text-xs mb-1">费用</div><div>¥${(r.fee||0).toFixed(2)}</div></div>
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

// 图片预览（和 diet 页面共用）
function openImagePreview(urls, startIdx=0) {
    let cur = startIdx;
    const root = $('#modalRoot');
    const render = () => {
        root.innerHTML = `
        <div class="modal-backdrop fixed inset-0 z-50 flex items-center justify-center" onclick="if(event.target===this)this.remove()">
            <div class="relative max-w-[95vw] max-h-[95vh]" onclick="event.stopPropagation()">
                <img src="${urls[cur]}" class="max-w-[95vw] max-h-[90vh] object-contain" style="background:#000">
                <div class="absolute bottom-0 left-0 right-0 flex items-center justify-center gap-3 py-3">
                    ${urls.length > 1 ? `<button id="_pp_prev" class="px-4 py-1.5 bg-white/90 rounded-lg">◀</button>` : ''}
                    <span class="text-white/80 text-sm bg-black/40 px-3 py-1 rounded">${cur+1} / ${urls.length}</span>
                    ${urls.length > 1 ? `<button id="_pp_next" class="px-4 py-1.5 bg-white/90 rounded-lg">▶</button>` : ''}
                </div>
                <button onclick="this.closest('.modal-backdrop').remove()" class="absolute top-2 right-2 w-9 h-9 rounded-full bg-white/90 text-gray-700 text-lg">✕</button>
            </div>
        </div>`;
        if ($('#_pp_prev')) $('#_pp_prev').onclick = () => { cur = (cur-1+urls.length) % urls.length; render(); };
        if ($('#_pp_next')) $('#_pp_next').onclick = () => { cur = (cur+1) % urls.length; render(); };
    };
    render();
}

// ========== 启动 ==========
route();
// 健康检查
api('GET','/api/health').then(d => {
    const root = $('#statusBar');
    if (d && d.status === 'ok') root.innerHTML = `✅ 已连接 v${d.version}`;
    else root.innerHTML = '⚠️ 服务异常';
}).catch(() => { $('#statusBar').innerHTML = '❌ 服务器未连接'; });
