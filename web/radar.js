// ========== 🌐 全网调研（多平台热点聚合 + 感兴趣话题推送 + 实时全网搜索） ==========
(function () {
    const esc = (s) => String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const PLATFORMS = [
        { id: 'google', label: 'Google', icon: '🔍', badge: 'bg-blue-50 text-blue-700 border-blue-200' },
        { id: 'gfinance', label: 'Google财经', icon: '💹', badge: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
        { id: 'youtube', label: 'YouTube', icon: '▶️', badge: 'bg-rose-50 text-rose-700 border-rose-200' },
        { id: 'reddit', label: 'Reddit', icon: '👽', badge: 'bg-orange-50 text-orange-700 border-orange-200' },
        { id: 'x', label: 'X', icon: '𝕏', badge: 'bg-slate-100 text-slate-800 border-slate-300' },
        { id: 'github', label: 'GitHub', icon: '🐙', badge: 'bg-purple-50 text-purple-700 border-purple-200' },
    ];

    const PLAT_MAP = Object.fromEntries(PLATFORMS.map(p => [p.id, p]));

    const ZSXQ_STORAGE_KEY = 'radar_zsxq_link';
    const DEFAULT_ZSXQ = { label: '知识星球', url: 'https://wx.zsxq.com/' };

    function normalizeExternalUrl(raw) {
        const u = String(raw || '').trim();
        if (!u) return DEFAULT_ZSXQ.url;
        if (/^https?:\/\//i.test(u)) return u;
        if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(u)) return DEFAULT_ZSXQ.url;
        return 'https://' + u;
    }

    function getZsxqLink() {
        try {
            const saved = JSON.parse(localStorage.getItem(ZSXQ_STORAGE_KEY) || 'null');
            if (saved && typeof saved === 'object') {
                return {
                    label: String(saved.label || '').trim() || DEFAULT_ZSXQ.label,
                    url: normalizeExternalUrl(saved.url),
                };
            }
        } catch (_) {}
        return { ...DEFAULT_ZSXQ };
    }

    function saveZsxqLink(label, url) {
        const data = {
            label: String(label || '').trim() || DEFAULT_ZSXQ.label,
            url: normalizeExternalUrl(url),
        };
        try {
            localStorage.setItem(ZSXQ_STORAGE_KEY, JSON.stringify(data));
        } catch (_) {}
        return data;
    }

    const state = {
        mode: 'feed', // 'feed' | 'search'
        filterTab: 'all', // 'all' | 'hot' | 'starred' | 'topic:<id>'
        platformFilter: 'all',
        searchQuery: '',
        searchPlatforms: PLATFORMS.map(p => p.id),
        items: [],
        topics: [],
        lastRefreshAt: '',
        starredCount: 0,
        platformStatus: null,
        loading: false,
        refreshing: false,
        aiSummary: '',
        aiLoading: false,
        lastError: '',
    };

    function fmtTimeMs(msStr) {
        const ms = Number(msStr);
        if (!ms) return '尚未抓取';
        const d = new Date(ms);
        const pad = (n) => String(n).padStart(2, '0');
        return `${d.getMonth() + 1}-${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    async function loadFeed() {
        state.loading = true;
        state.lastError = '';
        render();
        try {
            const params = new URLSearchParams();
            if (state.platformFilter !== 'all') params.set('platform', state.platformFilter);
            if (state.filterTab === 'hot') params.set('hot', '1');
            else if (state.filterTab === 'starred') params.set('starred', '1');
            else if (state.filterTab.startsWith('topic:')) {
                params.set('topic_id', state.filterTab.slice(6));
            }
            const res = await api('GET', '/api/radar/feed?' + params.toString());
            state.items = res.items || [];
            state.topics = res.topics || [];
            state.lastRefreshAt = res.last_refresh_at || '';
            state.starredCount = res.starred_count || 0;
        } catch (e) {
            state.lastError = e.message || String(e);
        } finally {
            state.loading = false;
            render();
        }
    }

    async function runLiveSearch() {
        const q = state.searchQuery.trim();
        if (!q) {
            state.mode = 'feed';
            state.platformStatus = null;
            return await loadFeed();
        }
        state.mode = 'search';
        state.loading = true;
        state.lastError = '';
        state.aiSummary = '';
        render();
        try {
            const plats = state.searchPlatforms.length ? state.searchPlatforms.join(',') : 'all';
            const res = await api('GET', `/api/radar/search?q=${encodeURIComponent(q)}&platforms=${encodeURIComponent(plats)}&limit=8`);
            state.items = res.items || [];
            state.platformStatus = res.platform_status || null;
        } catch (e) {
            state.lastError = e.message || String(e);
            state.items = [];
        } finally {
            state.loading = false;
            render();
        }
    }

    async function refreshFeed(mode = 'all', topicId = 0) {
        if (state.refreshing) return;
        state.refreshing = true;
        state.lastError = '';
        render();
        try {
            const res = await api('POST', '/api/radar/refresh', {
                mode,
                topic_id: topicId,
            });
            state.platformStatus = res.platform_status || null;
            state.lastRefreshAt = res.last_refresh_at || state.lastRefreshAt;
            state.mode = 'feed';
            await loadFeed();
        } catch (e) {
            state.lastError = e.message || String(e);
            state.refreshing = false;
            render();
        } finally {
            state.refreshing = false;
            render();
        }
    }

    async function toggleStar(idx) {
        const it = state.items[idx];
        if (!it) return;
        try {
            const res = await api('POST', '/api/radar/items/star', {
                item_key: it.item_key,
                platform: it.platform,
                title: it.title,
                summary: it.summary,
                url: it.url,
                author: it.author,
                score: it.score,
                published_at: it.published_at,
                topic_name: it.topic_name || (state.mode === 'search' ? state.searchQuery : ''),
            });
            it.is_starred = !!res.is_starred;
            state.starredCount += it.is_starred ? 1 : -1;
            if (state.starredCount < 0) state.starredCount = 0;
            render();
        } catch (e) {
            alert('收藏操作失败: ' + (e.message || e));
        }
    }

    async function generateAISummary() {
        if (state.aiLoading || !state.items.length) return;
        state.aiLoading = true;
        state.aiSummary = '';
        render();
        try {
            const topicLabel = state.mode === 'search'
                ? state.searchQuery
                : (state.filterTab.startsWith('topic:')
                    ? (state.topics.find(t => String(t.id) === state.filterTab.slice(6))?.name || '')
                    : '全网热点与关注话题');
            const res = await api('POST', '/api/radar/summarize', {
                topic: topicLabel,
                items: state.items.slice(0, 20),
            });
            state.aiSummary = res.summary || '';
        } catch (e) {
            state.aiSummary = '❌ 生成简报失败：' + (e.message || e);
        } finally {
            state.aiLoading = false;
            render();
        }
    }

    function openZsxqModal() {
        const root = document.getElementById('modalRoot');
        const cur = getZsxqLink();
        root.innerHTML = `
        <div class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4" id="radarZsxqModalBg">
            <div class="bg-white rounded-2xl shadow-xl max-w-lg w-full p-6 border border-gray-100">
                <div class="flex items-center justify-between mb-4">
                    <h3 class="text-lg font-bold text-gray-800">🪐 设置知识星球入口链接</h3>
                    <button type="button" id="rzModalClose" class="text-gray-400 hover:text-gray-600 text-xl leading-none cursor-pointer">&times;</button>
                </div>
                <div class="space-y-4">
                    <div>
                        <label class="block text-xs font-medium text-gray-600 mb-1">入口名称</label>
                        <input id="rzLabel" type="text" value="${esc(cur.label)}" placeholder="例如：知识星球、某个付费星球名" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/30 focus:border-teal-500">
                    </div>
                    <div>
                        <label class="block text-xs font-medium text-gray-600 mb-1">直达网址（默认官方网页版，也可粘贴某个星球的直达链接）</label>
                        <input id="rzUrl" type="url" value="${esc(cur.url)}" placeholder="https://wx.zsxq.com/" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-teal-500/30 focus:border-teal-500">
                    </div>
                </div>
                <div class="flex items-center justify-between mt-6 pt-4 border-t border-gray-100">
                    <button type="button" id="rzResetBtn" class="px-3 py-1.5 text-xs text-gray-500 hover:bg-gray-100 rounded-lg cursor-pointer">恢复默认</button>
                    <div class="flex gap-2">
                        <button type="button" id="rzCancelBtn" class="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg cursor-pointer">取消</button>
                        <button type="button" id="rzSaveBtn" class="px-4 py-2 text-sm bg-teal-600 hover:bg-teal-700 text-white rounded-lg font-medium cursor-pointer">保存</button>
                    </div>
                </div>
            </div>
        </div>`;

        const close = () => { root.innerHTML = ''; };
        document.getElementById('rzModalClose').onclick = close;
        document.getElementById('rzCancelBtn').onclick = close;
        document.getElementById('radarZsxqModalBg').onclick = (e) => { if (e.target.id === 'radarZsxqModalBg') close(); };
        document.getElementById('rzResetBtn').onclick = () => {
            saveZsxqLink(DEFAULT_ZSXQ.label, DEFAULT_ZSXQ.url);
            close();
            render();
        };
        document.getElementById('rzSaveBtn').onclick = () => {
            const label = document.getElementById('rzLabel').value.trim();
            const url = document.getElementById('rzUrl').value.trim();
            saveZsxqLink(label, url);
            close();
            render();
        };
    }

    function openTopicModal(editTopic = null) {
        const root = document.getElementById('modalRoot');
        const selPlats = new Set(editTopic ? (editTopic.platforms || []) : PLATFORMS.map(p => p.id));
        root.innerHTML = `
        <div class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4" id="radarTopicModalBg">
            <div class="bg-white rounded-2xl shadow-xl max-w-lg w-full p-6 border border-gray-100">
                <div class="flex items-center justify-between mb-4">
                    <h3 class="text-lg font-bold text-gray-800">${editTopic ? '✏️ 编辑关注话题' : '➕ 添加关注话题'}</h3>
                    <button type="button" id="radarModalClose" class="text-gray-400 hover:text-gray-600 text-xl leading-none cursor-pointer">&times;</button>
                </div>
                <div class="space-y-4">
                    <div>
                        <label class="block text-xs font-medium text-gray-600 mb-1">话题名称</label>
                        <input id="rtName" type="text" value="${esc(editTopic?.name || '')}" placeholder="例如：AI Agent、网球装备、量化交易" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500">
                    </div>
                    <div>
                        <label class="block text-xs font-medium text-gray-600 mb-1">检索关键词（英文/中文，支持空格组合）</label>
                        <input id="rtQuery" type="text" value="${esc(editTopic?.query || '')}" placeholder="留空则默认使用话题名称" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500">
                    </div>
                    <div>
                        <label class="block text-xs font-medium text-gray-600 mb-2">抓取平台</label>
                        <div class="flex flex-wrap gap-2">
                            ${PLATFORMS.map(p => `
                                <label class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs cursor-pointer select-none ${selPlats.has(p.id) ? 'bg-emerald-50 border-emerald-300 text-emerald-700' : 'bg-gray-50 border-gray-200 text-gray-600'}">
                                    <input type="checkbox" class="rt-plat accent-emerald-600" value="${p.id}" ${selPlats.has(p.id) ? 'checked' : ''}>
                                    <span>${p.icon} ${p.label}</span>
                                </label>
                            `).join('')}
                        </div>
                    </div>
                </div>
                <div class="flex items-center justify-between mt-6 pt-4 border-t border-gray-100">
                    ${editTopic ? `<button type="button" id="rtDeleteBtn" class="px-3 py-1.5 text-xs text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer">删除话题</button>` : '<div></div>'}
                    <div class="flex gap-2">
                        <button type="button" id="rtCancelBtn" class="px-4 py-2 text-sm text-gray-600 hover:bg-gray-100 rounded-lg cursor-pointer">取消</button>
                        <button type="button" id="rtSaveBtn" class="px-4 py-2 text-sm bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-medium cursor-pointer">保存</button>
                    </div>
                </div>
            </div>
        </div>`;

        const close = () => { root.innerHTML = ''; };
        document.getElementById('radarModalClose').onclick = close;
        document.getElementById('rtCancelBtn').onclick = close;
        document.getElementById('radarTopicModalBg').onclick = (e) => { if (e.target.id === 'radarTopicModalBg') close(); };

        document.querySelectorAll('.rt-plat').forEach(cb => {
            cb.addEventListener('change', () => {
                const lbl = cb.closest('label');
                if (cb.checked) {
                    lbl.className = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs cursor-pointer select-none bg-emerald-50 border-emerald-300 text-emerald-700';
                } else {
                    lbl.className = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs cursor-pointer select-none bg-gray-50 border-gray-200 text-gray-600';
                }
            });
        });

        document.getElementById('rtSaveBtn').onclick = async () => {
            const name = document.getElementById('rtName').value.trim();
            const query = document.getElementById('rtQuery').value.trim();
            const platforms = Array.from(document.querySelectorAll('.rt-plat:checked')).map(el => el.value);
            if (!name) return alert('请输入话题名称');
            if (!platforms.length) return alert('请至少选择一个平台');
            try {
                if (editTopic) {
                    await api('PUT', '/api/radar/topics', { id: editTopic.id, name, query, platforms, enabled: true });
                } else {
                    await api('POST', '/api/radar/topics', { name, query, platforms });
                }
                close();
                await loadFeed();
            } catch (e) {
                alert('保存失败: ' + (e.message || e));
            }
        };

        if (editTopic) {
            document.getElementById('rtDeleteBtn').onclick = async () => {
                if (!confirm(`确定删除话题「${editTopic.name}」吗？`)) return;
                try {
                    await api('DELETE', `/api/radar/topics?id=${editTopic.id}`);
                    if (state.filterTab === `topic:${editTopic.id}`) state.filterTab = 'all';
                    close();
                    await loadFeed();
                } catch (e) {
                    alert('删除失败: ' + (e.message || e));
                }
            };
        }
    }

    function renderPlatformStatusBar() {
        if (!state.platformStatus) return '';
        const pills = PLATFORMS.map(p => {
            const st = state.platformStatus[p.id];
            if (!st) return '';
            if (st.ok) {
                return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-emerald-50 text-emerald-700 border border-emerald-200">${p.icon} ${p.label} ${st.count}条</span>`;
            }
            return `<span title="${esc(st.error || '请求失败')}" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-amber-50 text-amber-700 border border-amber-200">${p.icon} ${p.label} 暂不可用</span>`;
        }).filter(Boolean).join('');
        if (!pills) return '';
        return `<div class="flex flex-wrap items-center gap-1.5 mt-2">${pills}</div>`;
    }

    function render() {
        const view = document.getElementById('view');
        if (!view) return;

        const isSearch = state.mode === 'search';
        const zsxq = getZsxqLink();
        const filteredItems = isSearch && state.platformFilter !== 'all'
            ? state.items.filter(it => it.platform === state.platformFilter)
            : state.items;

        view.innerHTML = `
        <div class="space-y-4">
            <!-- 顶部标题与操作栏 -->
            <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-5">
                <div class="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <h1 class="text-xl font-bold text-gray-800 flex items-center gap-2">
                            <span>🌐</span><span>全网调研</span>
                            <span class="text-xs font-normal px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">Google · Google财经 · YouTube · Reddit · X · GitHub</span>
                        </h1>
                        <p class="text-xs text-gray-400 mt-1">集中推送近 7 天全网热点与关注话题，支持多平台实时并行检索 · 最近同步：${esc(fmtTimeMs(state.lastRefreshAt))}</p>
                    </div>
                    <div class="flex flex-wrap items-center gap-2">
                        <a href="${state.searchQuery.trim() ? 'https://www.google.com/finance/?q=' + encodeURIComponent(state.searchQuery.trim()) : 'https://www.google.com/finance/'}" target="_blank" rel="noopener noreferrer" title="在浏览器打开 Google 财经（使用你的 AI 会员深度搜索权限）" class="px-3 py-2 rounded-xl text-xs font-medium border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 transition inline-flex items-center gap-1">
                            <span>💹</span><span>Google财经 AI</span><span class="text-[10px] opacity-70">↗</span>
                        </a>
                        <a href="https://www.xiaohongshu.com/explore" target="_blank" rel="noopener noreferrer" title="在浏览器中打开小红书网页版" class="px-3 py-2 rounded-xl text-xs font-medium border border-red-200 bg-red-50 text-red-600 hover:bg-red-100 transition inline-flex items-center gap-1">
                            <span>📕</span><span>小红书</span><span class="text-[10px] opacity-70">↗</span>
                        </a>
                        <div class="inline-flex items-center rounded-xl border border-teal-200 bg-teal-50 text-teal-700 overflow-hidden">
                            <a id="radarZsxqLink" href="${esc(zsxq.url)}" target="_blank" rel="noopener noreferrer" title="在浏览器中打开：${esc(zsxq.url)}" class="px-3 py-2 text-xs font-medium hover:bg-teal-100 transition inline-flex items-center gap-1">
                                <span>🪐</span><span>${esc(zsxq.label)}</span><span class="text-[10px] opacity-70">↗</span>
                            </a>
                            <button type="button" id="radarEditZsxqBtn" title="自定义知识星球直达链接" class="px-2 py-2 text-xs text-teal-600 hover:bg-teal-100 border-l border-teal-200/80 transition cursor-pointer">✎</button>
                        </div>
                        <button type="button" id="radarAiBtn" ${state.aiLoading || !filteredItems.length ? 'disabled' : ''} class="px-3 py-2 rounded-xl text-xs font-medium border border-purple-200 bg-purple-50 text-purple-700 hover:bg-purple-100 disabled:opacity-50 transition cursor-pointer">
                            ${state.aiLoading ? '⏳ AI 总结中...' : '✨ AI 调研简报'}
                        </button>
                        <button type="button" id="radarAddTopicBtn" class="px-3 py-2 rounded-xl text-xs font-medium border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 transition cursor-pointer">
                            ➕ 添加话题
                        </button>
                        <button type="button" id="radarRefreshBtn" ${state.refreshing ? 'disabled' : ''} class="px-4 py-2 rounded-xl text-xs font-medium bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-60 transition cursor-pointer shadow-sm">
                            ${state.refreshing ? '⏳ 正在抓取全网...' : '🔄 抓取最新推送'}
                        </button>
                    </div>
                </div>

                <!-- 实时全网搜索框 -->
                <div class="mt-4 pt-4 border-t border-gray-100">
                    <div class="flex flex-wrap gap-2">
                        <div class="relative flex-1 min-w-[240px]">
                            <input id="radarSearchInput" type="text" value="${esc(state.searchQuery)}" placeholder="输入关键词实时全网搜索（如：Claude Code、MCP、AI Agent、网球拍评测）..." class="w-full pl-9 pr-3 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-sm focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500">
                            <span class="absolute left-3 top-2.5 text-gray-400">🔍</span>
                        </div>
                        <button type="button" id="radarSearchBtn" class="px-5 py-2.5 rounded-xl bg-gray-900 hover:bg-gray-800 text-white text-sm font-medium transition cursor-pointer">
                            实时搜索
                        </button>
                        ${isSearch ? `<button type="button" id="radarBackFeedBtn" class="px-4 py-2.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-sm font-medium transition cursor-pointer">返回推送流</button>` : ''}
                    </div>
                    <div class="flex flex-wrap items-center gap-2 mt-2.5 text-xs text-gray-500">
                        <span>搜索平台：</span>
                        ${PLATFORMS.map(p => {
                            const checked = state.searchPlatforms.includes(p.id);
                            return `<label class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border cursor-pointer select-none ${checked ? 'bg-emerald-50 border-emerald-200 text-emerald-700 font-medium' : 'bg-gray-50 border-gray-200 text-gray-500'}">
                                <input type="checkbox" class="radar-search-plat hidden" value="${p.id}" ${checked ? 'checked' : ''}>
                                <span>${p.icon} ${p.label}</span>
                            </label>`;
                        }).join('')}
                    </div>
                    ${renderPlatformStatusBar()}
                </div>
            </div>

            ${state.lastError ? `<div class="bg-rose-50 border border-rose-200 text-rose-700 px-4 py-3 rounded-xl text-sm">⚠️ ${esc(state.lastError)}</div>` : ''}

            <!-- AI 调研简报展示 -->
            ${state.aiSummary ? `
            <div class="bg-gradient-to-br from-purple-50 via-white to-emerald-50 rounded-2xl border border-purple-200 p-5 shadow-sm">
                <div class="flex items-center justify-between mb-2">
                    <div class="font-bold text-purple-900 text-sm flex items-center gap-1.5"><span>✨</span><span>AI 全网调研简报</span></div>
                    <button type="button" id="radarCloseAiBtn" class="text-xs text-gray-400 hover:text-gray-600 cursor-pointer">收起</button>
                </div>
                <div class="text-sm text-gray-700 whitespace-pre-wrap leading-relaxed">${esc(state.aiSummary)}</div>
            </div>` : ''}

            <!-- 话题与平台筛选条 -->
            <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-4 space-y-3">
                ${!isSearch ? `
                <div class="flex flex-wrap items-center gap-2">
                    <span class="text-xs font-semibold text-gray-400 mr-1">频道话题：</span>
                    <button type="button" data-tab="all" class="radar-tab chip ${state.filterTab === 'all' ? 'chip-active' : 'chip-normal'}">🌐 全部推送</button>
                    <button type="button" data-tab="hot" class="radar-tab chip ${state.filterTab === 'hot' ? 'chip-active' : 'chip-normal'}">🔥 全网热点</button>
                    <button type="button" data-tab="starred" class="radar-tab chip ${state.filterTab === 'starred' ? 'chip-active' : 'chip-normal'}">⭐ 我的收藏 (${state.starredCount})</button>
                    ${state.topics.map(t => `
                        <div class="inline-flex items-center">
                            <button type="button" data-tab="topic:${t.id}" class="radar-tab chip ${state.filterTab === 'topic:' + t.id ? 'chip-active' : 'chip-normal'}">
                                📌 ${esc(t.name)}
                            </button>
                            <button type="button" data-edit-topic="${t.id}" title="编辑话题" class="ml-0.5 text-gray-300 hover:text-gray-600 text-xs px-1 cursor-pointer">✎</button>
                        </div>
                    `).join('')}
                </div>` : `
                <div class="flex items-center justify-between text-sm">
                    <div class="font-medium text-gray-700">🔍 实时搜索结果：<span class="text-emerald-700 font-bold">「${esc(state.searchQuery)}」</span>（共 ${filteredItems.length} 条）</div>
                </div>`}

                <div class="flex flex-wrap items-center gap-2 pt-2 border-t border-gray-50">
                    <span class="text-xs font-semibold text-gray-400 mr-1">按平台：</span>
                    <button type="button" data-plat="all" class="radar-plat-filter chip ${state.platformFilter === 'all' ? 'chip-active' : 'chip-normal'}">全部平台</button>
                    ${PLATFORMS.map(p => `
                        <button type="button" data-plat="${p.id}" class="radar-plat-filter chip ${state.platformFilter === p.id ? 'chip-active' : 'chip-normal'}">${p.icon} ${p.label}</button>
                    `).join('')}
                </div>
            </div>

            <!-- 内容列表 -->
            ${state.loading ? `
                <div class="bg-white rounded-2xl border border-gray-100 p-12 text-center text-gray-400 text-sm">
                    ⏳ 正在加载全网资讯...
                </div>
            ` : filteredItems.length === 0 ? `
                <div class="bg-white rounded-2xl border border-gray-100 p-12 text-center space-y-3">
                    <div class="text-3xl">📡</div>
                    <div class="text-gray-600 font-medium">${isSearch ? '未搜索到相关结果，请尝试更换关键词或勾选更多平台' : '暂无推送内容'}</div>
                    <div class="text-xs text-gray-400">${isSearch ? '提示：如果部分平台受网络限制，请确认本机代理已开启' : '点击下方按钮立即从 Google / YouTube / Reddit / X / GitHub 抓取近 7 天热点与关注话题'}</div>
                    ${!isSearch ? `<button type="button" id="radarEmptyRefreshBtn" class="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-medium cursor-pointer">🔄 立即抓取全网资讯</button>` : ''}
                </div>
            ` : `
                <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    ${filteredItems.map((it, idx) => {
                        const pm = PLAT_MAP[it.platform] || { label: it.platform, icon: '🌐', badge: 'bg-gray-50 text-gray-700 border-gray-200' };
                        return `
                        <div class="bg-white rounded-2xl border border-gray-100 p-4 shadow-sm hover:shadow-md hover:border-emerald-200 transition flex flex-col justify-between">
                            <div>
                                <div class="flex items-center justify-between gap-2 mb-2">
                                    <div class="flex items-center gap-1.5 min-w-0">
                                        <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border ${pm.badge}">${pm.icon} ${pm.label}</span>
                                        ${it.topic_name ? `<span class="text-[11px] px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 truncate max-w-[120px]">${esc(it.topic_name)}</span>` : ''}
                                    </div>
                                    <button type="button" data-star-idx="${idx}" title="${it.is_starred ? '取消收藏' : '收藏'}" class="radar-star-btn text-lg leading-none cursor-pointer ${it.is_starred ? 'text-amber-400' : 'text-gray-300 hover:text-amber-400'}">
                                        ${it.is_starred ? '★' : '☆'}
                                    </button>
                                </div>
                                <a href="${esc(it.url)}" target="_blank" rel="noopener noreferrer" class="block font-semibold text-gray-800 hover:text-emerald-700 text-sm leading-snug line-clamp-2 mb-1.5">
                                    ${esc(it.title)}
                                </a>
                                ${it.summary ? `<p class="text-xs text-gray-500 leading-relaxed line-clamp-3 mb-2">${esc(it.summary)}</p>` : ''}
                            </div>
                            <div class="pt-2.5 mt-2 border-t border-gray-50 flex items-center justify-between gap-2 text-[11px] text-gray-400">
                                <span class="truncate max-w-[55%]">${esc(it.author || '')}</span>
                                <div class="flex items-center gap-2 shrink-0">
                                    ${it.score ? `<span class="text-emerald-600 font-medium">${esc(it.score)}</span>` : ''}
                                    ${it.published_at ? `<span>${esc(it.published_at)}</span>` : ''}
                                </div>
                            </div>
                        </div>`;
                    }).join('')}
                </div>
            `}
        </div>`;

        bindEvents(filteredItems);
    }

    function bindEvents(filteredItems) {
        const searchInput = document.getElementById('radarSearchInput');
        if (searchInput) {
            searchInput.addEventListener('input', () => { state.searchQuery = searchInput.value; });
            searchInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') runLiveSearch();
            });
        }
        document.getElementById('radarSearchBtn')?.addEventListener('click', runLiveSearch);
        document.getElementById('radarBackFeedBtn')?.addEventListener('click', () => {
            state.mode = 'feed';
            state.platformStatus = null;
            loadFeed();
        });

        document.querySelectorAll('.radar-search-plat').forEach(cb => {
            cb.addEventListener('change', () => {
                state.searchPlatforms = Array.from(document.querySelectorAll('.radar-search-plat:checked')).map(el => el.value);
                render();
            });
        });

        document.getElementById('radarRefreshBtn')?.addEventListener('click', () => {
            if (state.filterTab.startsWith('topic:')) {
                refreshFeed('topic', Number(state.filterTab.slice(6)));
            } else if (state.filterTab === 'hot') {
                refreshFeed('hot', 0);
            } else {
                refreshFeed('all', 0);
            }
        });
        document.getElementById('radarEmptyRefreshBtn')?.addEventListener('click', () => refreshFeed('all', 0));
        document.getElementById('radarEditZsxqBtn')?.addEventListener('click', openZsxqModal);
        document.getElementById('radarAddTopicBtn')?.addEventListener('click', () => openTopicModal(null));
        document.getElementById('radarAiBtn')?.addEventListener('click', generateAISummary);
        document.getElementById('radarCloseAiBtn')?.addEventListener('click', () => { state.aiSummary = ''; render(); });

        document.querySelectorAll('.radar-tab').forEach(btn => {
            btn.addEventListener('click', () => {
                state.filterTab = btn.dataset.tab;
                loadFeed();
            });
        });

        document.querySelectorAll('[data-edit-topic]').forEach(btn => {
            btn.addEventListener('click', () => {
                const tid = Number(btn.dataset.editTopic);
                const t = state.topics.find(x => x.id === tid);
                if (t) openTopicModal(t);
            });
        });

        document.querySelectorAll('.radar-plat-filter').forEach(btn => {
            btn.addEventListener('click', () => {
                state.platformFilter = btn.dataset.plat;
                if (state.mode === 'search') render();
                else loadFeed();
            });
        });

        document.querySelectorAll('.radar-star-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const idx = Number(btn.dataset.starIdx);
                const targetItem = filteredItems[idx];
                const realIdx = state.items.indexOf(targetItem);
                if (realIdx >= 0) toggleStar(realIdx);
            });
        });
    }

    window.renderRadarPage = async function () {
        if (state.mode === 'search' && state.searchQuery.trim()) {
            render();
            return;
        }
        await loadFeed();
    };
})();
