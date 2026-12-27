// ========== 📔 我的日记模块（独立网页端模块，支持列表/日历/标签/统计/编辑器/详情） ==========

const DIARY_MOODS = [
    { key: 'happy',    icon: '😊', label: '开心', color: '#10b981', badge: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
    { key: 'calm',     icon: '😌', label: '平静', color: '#3b82f6', badge: 'bg-blue-50 text-blue-700 border-blue-200' },
    { key: 'excited',  icon: '🤩', label: '兴奋', color: '#f59e0b', badge: 'bg-amber-50 text-amber-700 border-amber-200' },
    { key: 'grateful', icon: '🙏', label: '感恩', color: '#ec4899', badge: 'bg-pink-50 text-pink-700 border-pink-200' },
    { key: 'tired',    icon: '😮‍💨', label: '疲惫', color: '#6b7280', badge: 'bg-gray-100 text-gray-700 border-gray-200' },
    { key: 'sad',      icon: '😢', label: '低落', color: '#6366f1', badge: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
    { key: 'anxious',  icon: '😰', label: '焦虑', color: '#8b5cf6', badge: 'bg-purple-50 text-purple-700 border-purple-200' },
    { key: 'angry',    icon: '😤', label: '烦躁', color: '#ef4444', badge: 'bg-red-50 text-red-700 border-red-200' },
];

const DIARY_WEATHERS = ['☀️ 晴', '⛅ 多云', '☁️ 阴', '🌦️ 小雨', '🌧️ 大雨', '⛈️ 雷阵雨', '❄️ 雪', '🌫️ 雾霾', '💨 大风'];

const DIARY_TAG_COLORS = ['#10b981', '#3b82f6', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#06b6d4', '#84cc16', '#6b7280'];
const DIARY_TAG_ICONS = ['🏷️', '🌿', '💡', '💼', '🏃', '📚', '✈️', '🍽️', '🎵', '🎬', '❤️', '🌙', '☕', '🎯', '📝'];

const DIARY_WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

const DIARY_FONT_SIZES = [
    { label: '小号', size: '13px' },
    { label: '正文', size: '15px' },
    { label: '中号', size: '18px' },
    { label: '大号', size: '22px' },
    { label: '特大', size: '28px' },
];

const DIARY_TEXT_COLORS = [
    { name: '默认灰黑', value: '#374151' },
    { name: '纯黑', value: '#111827' },
    { name: '浅灰', value: '#6b7280' },
    { name: '砖红', value: '#dc2626' },
    { name: '珊瑚橙', value: '#ea580c' },
    { name: '琥珀黄', value: '#d97706' },
    { name: '翠绿', value: '#059669' },
    { name: '湖青', value: '#0891b2' },
    { name: '宝蓝', value: '#2563eb' },
    { name: '靛蓝', value: '#4f46e5' },
    { name: '紫罗兰', value: '#9333ea' },
    { name: '玫红', value: '#db2777' },
];

const DIARY_BG_COLORS = [
    { name: '无高亮', value: 'transparent' },
    { name: '柠檬黄', value: '#fef08a' },
    { name: '薄荷绿', value: '#bbf7d0' },
    { name: '天空蓝', value: '#bfdbfe' },
    { name: '樱花粉', value: '#fbcfe8' },
    { name: '薰衣草紫', value: '#e9d5ff' },
    { name: '杏子橙', value: '#fed7aa' },
    { name: '浅灰', value: '#e5e7eb' },
];

let _diaryCalOffset = 0; // 日记日历相对当前月的偏移
let _diarySelectedDate = ''; // 日记日历选中日期 YYYY-MM-DD
let _diaryEditorKeyHandler = null;
let _diaryEditorSelectionHandler = null;
let _diaryEditorDocClickHandler = null;

function escDiary(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function diaryMoodMeta(key) {
    return DIARY_MOODS.find(m => m.key === key) || null;
}

function diaryMoodLabel(key) {
    const m = diaryMoodMeta(key);
    return m ? `${m.icon} ${m.label}` : (key || '');
}

function diaryTodayStr() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function diaryWeekday(dateStr) {
    if (!dateStr) return '';
    const d = new Date(dateStr.slice(0, 10) + 'T12:00:00');
    return isNaN(d.getTime()) ? '' : DIARY_WEEKDAYS[d.getDay()];
}

function diaryHashParams() {
    const raw = (location.hash || '').split('?')[1] || '';
    return new URLSearchParams(raw);
}

function diaryCountWords(str) {
    return String(str || '').replace(/\s+/g, '').length;
}

function invalidateDiaryDashboardCache() {
    if (window.__dashboardCache) window.__dashboardCache.at = 0;
}

function cleanupDiaryEditorShortcuts() {
    if (_diaryEditorKeyHandler) {
        window.removeEventListener('keydown', _diaryEditorKeyHandler);
        _diaryEditorKeyHandler = null;
    }
    if (_diaryEditorSelectionHandler) {
        document.removeEventListener('selectionchange', _diaryEditorSelectionHandler);
        _diaryEditorSelectionHandler = null;
    }
    if (_diaryEditorDocClickHandler) {
        document.removeEventListener('click', _diaryEditorDocClickHandler);
        _diaryEditorDocClickHandler = null;
    }
}

// 富文本颜色字符串转 Hex（供色板高亮与 <input type="color"> 同步）
function rgbToHexDiary(colorStr) {
    if (!colorStr) return '';
    const s = String(colorStr).trim();
    if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
    if (/^#[0-9a-f]{3}$/i.test(s)) {
        return ('#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toLowerCase();
    }
    const m = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
    if (!m) return '';
    if (m[4] !== undefined && parseFloat(m[4]) === 0) return 'transparent';
    const hex = n => Math.max(0, Math.min(255, parseInt(n, 10) || 0)).toString(16).padStart(2, '0');
    return `#${hex(m[1])}${hex(m[2])}${hex(m[3])}`;
}

// 白名单清洗日记富文本 HTML，防止 XSS 与外部垃圾样式
function sanitizeDiaryHtml(rawHtml) {
    if (!rawHtml || !String(rawHtml).trim()) return '';
    const doc = new DOMParser().parseFromString(String(rawHtml), 'text/html');
    const DROP_TAGS = new Set(['script', 'style', 'iframe', 'object', 'embed', 'noscript', 'link', 'meta', 'form', 'input', 'button', 'textarea', 'select']);
    const ALLOWED_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'sub', 'sup', 'span', 'mark', 'code', 'p', 'div', 'br', 'ul', 'ol', 'li', 'blockquote', 'hr', 'h1', 'h2', 'h3', 'h4', 'a']);
    const FONT_SIZE_LEGACY = { '1': '12px', '2': '13px', '3': '15px', '4': '18px', '5': '22px', '6': '26px', '7': '30px' };

    const isSafeColor = (v) => {
        if (!v) return false;
        const s = String(v).trim().toLowerCase();
        if (!s || s === 'inherit' || s === 'initial' || s === 'unset' || s === 'transparent' || s === 'rgba(0, 0, 0, 0)') return false;
        return /^#[0-9a-f]{3,8}$/i.test(s) || /^rgba?\(\s*[\d.,\s%]+\)$/i.test(s) || /^[a-z]{3,20}$/i.test(s);
    };

    const sanitizeStyle = (srcEl, extraStyles = {}) => {
        const out = [];
        const st = srcEl.style;
        const color = extraStyles.color || (st && st.color);
        if (isSafeColor(color)) out.push(`color:${color.trim()}`);

        const bg = extraStyles.backgroundColor || (st && st.backgroundColor);
        if (isSafeColor(bg)) out.push(`background-color:${bg.trim()}`);

        const fs = extraStyles.fontSize || (st && st.fontSize);
        if (fs) {
            const mPx = String(fs).trim().match(/^(\d+(?:\.\d+)?)px$/i);
            if (mPx) {
                const px = Math.max(10, Math.min(48, Math.round(parseFloat(mPx[1]))));
                out.push(`font-size:${px}px`);
            } else if (/^\d+(?:\.\d+)?(em|rem)$/i.test(String(fs).trim())) {
                out.push(`font-size:${String(fs).trim()}`);
            }
        }

        const fw = st && st.fontWeight;
        if (fw && /^(bold|bolder|normal|[4-9]00)$/i.test(String(fw).trim())) {
            out.push(`font-weight:${String(fw).trim()}`);
        }

        const fst = st && st.fontStyle;
        if (fst && /^(italic|normal)$/i.test(String(fst).trim())) {
            out.push(`font-style:${String(fst).trim()}`);
        }

        const td = (st && (st.textDecorationLine || st.textDecoration)) || '';
        if (td) {
            const parts = String(td).toLowerCase().split(/\s+/).filter(p => p === 'underline' || p === 'line-through');
            if (parts.length) out.push(`text-decoration:${[...new Set(parts)].join(' ')}`);
        }

        const ta = st && st.textAlign;
        if (ta && /^(left|center|right|justify)$/i.test(String(ta).trim())) {
            out.push(`text-align:${String(ta).trim().toLowerCase()}`);
        }

        return out.join(';');
    };

    const cleanNode = (node) => {
        if (node.nodeType === Node.TEXT_NODE) {
            const txt = (node.nodeValue || '').replace(/\u200B/g, '');
            return txt ? document.createTextNode(txt) : null;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return null;

        let tag = node.tagName.toLowerCase();
        if (DROP_TAGS.has(tag)) return null;

        const extraStyles = {};
        if (tag === 'font') {
            tag = 'span';
            const attrColor = node.getAttribute('color');
            if (attrColor) extraStyles.color = attrColor;
            const attrSize = node.getAttribute('size');
            if (attrSize && FONT_SIZE_LEGACY[attrSize]) extraStyles.fontSize = FONT_SIZE_LEGACY[attrSize];
        }

        if (!ALLOWED_TAGS.has(tag)) {
            const frag = document.createDocumentFragment();
            Array.from(node.childNodes).forEach(ch => {
                const c = cleanNode(ch);
                if (c) frag.appendChild(c);
            });
            return frag;
        }

        const el = document.createElement(tag);
        const safeStyle = sanitizeStyle(node, extraStyles);
        if (safeStyle) el.setAttribute('style', safeStyle);

        if (tag === 'a') {
            const href = (node.getAttribute('href') || '').trim();
            if (/^(https?:|mailto:)/i.test(href)) {
                el.setAttribute('href', href);
                el.setAttribute('target', '_blank');
                el.setAttribute('rel', 'noopener noreferrer');
            }
        }

        Array.from(node.childNodes).forEach(ch => {
            const c = cleanNode(ch);
            if (c) el.appendChild(c);
        });

        // 解包没有任何样式的冗余 span
        if (tag === 'span' && !el.getAttribute('style')) {
            const frag = document.createDocumentFragment();
            while (el.firstChild) frag.appendChild(el.firstChild);
            return frag;
        }

        return el;
    };

    const out = document.createElement('div');
    Array.from(doc.body.childNodes).forEach(ch => {
        const c = cleanNode(ch);
        if (c) out.appendChild(c);
    });
    return out.innerHTML.trim();
}

// 判断清洗后的 HTML 是否真的包含富文本格式（若仅为纯文本换行则返回 false）
function hasDiaryRichFormatting(sanitizedHtml) {
    if (!sanitizedHtml || !String(sanitizedHtml).trim()) return false;
    const doc = new DOMParser().parseFromString(String(sanitizedHtml), 'text/html');
    if (doc.body.querySelector('b,strong,i,em,u,s,strike,del,sub,sup,span,mark,code,ul,ol,li,blockquote,hr,h1,h2,h3,h4,a')) {
        return true;
    }
    if (doc.body.querySelector('[style]')) {
        return true;
    }
    return false;
}

// 纯文本转初始富文本 HTML（兼容历史纯文本日记进入编辑器）
function diaryPlainTextToHtml(text) {
    const raw = String(text || '').replace(/\r\n/g, '\n');
    if (!raw) return '';
    return raw.split('\n').map(line => (line === '' ? '<div><br></div>' : `<div>${escDiary(line)}</div>`)).join('');
}

// 从富文本编辑器提取干净纯文本（用于字数统计、列表摘要、全文搜索、Markdown 导出）
function extractDiaryPlainText(el) {
    if (!el) return '';
    const txt = (el.innerText || '')
        .replace(/\u200B/g, '')
        .replace(/\u00A0/g, ' ')
        .replace(/\r\n/g, '\n')
        .replace(/[ \t\r\n]+$/, '');
    return txt;
}

function diaryWeatherFromApi(weatherData) {
    const cur = weatherData && weatherData.current;
    if (!cur) return '';
    const raw = cur._raw_text || '';
    const temp = cur.temperature_2m != null ? `${Math.round(cur.temperature_2m)}°C` : '';
    if (raw) {
        const matched = DIARY_WEATHERS.find(w => w.includes(raw));
        const base = matched || raw;
        return temp ? `${base} ${temp}` : base;
    }
    const code = cur.weather_code;
    let label = '☀️ 晴';
    if (code >= 95) label = '⛈️ 雷阵雨';
    else if (code >= 71) label = '❄️ 雪';
    else if (code >= 61) label = '🌧️ 大雨';
    else if (code >= 51) label = '🌦️ 小雨';
    else if (code >= 45) label = '🌫️ 雾霾';
    else if (code >= 3) label = '☁️ 阴';
    else if (code >= 1) label = '⛅ 多云';
    return temp ? `${label} ${temp}` : label;
}

// 通用图片灯箱（支持左右切换与 Esc 关闭）
function openDiaryLightbox(images, startIndex = 0) {
    if (!images || !images.length) return;
    let idx = Math.max(0, Math.min(startIndex, images.length - 1));
    const root = $('#modalRoot');

    const render = () => {
        const url = mediaUrl(images[idx]);
        root.innerHTML = `
        <div id="diaryLightbox" class="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4 select-none">
            <button id="lbClose" class="absolute top-4 right-5 text-white/80 hover:text-white text-3xl leading-none px-2">&times;</button>
            ${images.length > 1 ? `<button id="lbPrev" class="absolute left-4 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-white/15 hover:bg-white/25 text-white text-2xl flex items-center justify-center">‹</button>` : ''}
            <div class="max-w-[90vw] max-h-[88vh] flex flex-col items-center">
                <img src="${escDiary(url)}" class="max-w-[90vw] max-h-[82vh] object-contain rounded-lg shadow-2xl">
                <div class="text-white/75 text-xs mt-3">${idx + 1} / ${images.length}</div>
            </div>
            ${images.length > 1 ? `<button id="lbNext" class="absolute right-4 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-white/15 hover:bg-white/25 text-white text-2xl flex items-center justify-center">›</button>` : ''}
        </div>`;

        const close = () => {
            window.removeEventListener('keydown', onKey);
            root.innerHTML = '';
        };
        const prev = () => { idx = (idx - 1 + images.length) % images.length; render(); };
        const next = () => { idx = (idx + 1) % images.length; render(); };
        const onKey = (e) => {
            if (e.key === 'Escape') close();
            else if (e.key === 'ArrowLeft' && images.length > 1) prev();
            else if (e.key === 'ArrowRight' && images.length > 1) next();
        };

        window.removeEventListener('keydown', onKey);
        window.addEventListener('keydown', onKey);
        $('#diaryLightbox').onclick = (e) => { if (e.target.id === 'diaryLightbox') close(); };
        $('#lbClose').onclick = close;
        if ($('#lbPrev')) $('#lbPrev').onclick = (e) => { e.stopPropagation(); prev(); };
        if ($('#lbNext')) $('#lbNext').onclick = (e) => { e.stopPropagation(); next(); };
    };
    render();
}

// 图片上传辅助（走 /api/diary/media/upload）
async function uploadDiaryImages(fileList) {
    const files = Array.from(fileList || []).filter(f => f && f.type.startsWith('image/'));
    if (!files.length) return [];
    const fd = new FormData();
    files.forEach(f => fd.append('file', f));
    const res = await fetch('/api/diary/media/upload', { method: 'POST', body: fd });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) {}
    if (!res.ok) throw new Error((data && data.error) || '图片上传失败');
    return (data || []).map(item => item.path).filter(Boolean);
}

// 附件与录音上传辅助（走 /api/diary/attachments/upload）
async function uploadDiaryAttachments(fileList) {
    const files = Array.from(fileList || []).filter(Boolean);
    if (!files.length) return [];
    const fd = new FormData();
    files.forEach(f => fd.append('file', f));
    const res = await fetch('/api/diary/attachments/upload', { method: 'POST', body: fd });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) {}
    if (!res.ok) throw new Error((data && data.error) || '附件上传失败');
    return Array.isArray(data) ? data : [];
}

function fmtDiarySize(bytes) {
    const n = Number(bytes || 0);
    if (!n || n <= 0) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function isDiaryAudioAtt(att) {
    if (!att) return false;
    if (att.kind === 'audio') return true;
    return /\.(m4a|mp3|wav|ogg|aac|flac|webm|opus)$/i.test(att.name || att.path || '');
}

// eDiary 批量导入弹窗（支持先预览解析结果，再确认导入）
function openEDiaryImportModal(onImported) {
    const root = $('#modalRoot');
    let previewData = null;

    const close = () => { root.innerHTML = ''; };

    const render = (busyText = '', errorMsg = '', doneData = null) => {
        const dirVal = ($('#ediaryDirInput')?.value ?? 'E:\\eDiary_export');
        const incDocs = $('#ediaryIncludeDocs') ? $('#ediaryIncludeDocs').checked : true;
        const addTag = $('#ediaryAddSourceTag') ? $('#ediaryAddSourceTag').checked : true;

        root.innerHTML = `
        <div id="ediaryImportOverlay" class="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
            <div class="bg-white rounded-2xl shadow-xl border border-gray-100 w-full max-w-2xl max-h-[88vh] flex flex-col overflow-hidden">
                <div class="flex items-center justify-between px-6 py-4 border-b border-gray-100">
                    <div>
                        <h2 class="text-base font-bold text-gray-800">📥 导入 eDiary 日记</h2>
                        <p class="text-xs text-gray-400 mt-0.5">支持 eDiary 导出的 HTML 目录（自动提取日期、时间、地点、天气、图片、录音与附件，重复导入自动去重）</p>
                    </div>
                    <button id="ediaryCloseBtn" class="text-gray-400 hover:text-gray-600 text-2xl leading-none px-1">&times;</button>
                </div>

                <div class="p-6 space-y-4 overflow-y-auto flex-1">
                    <div>
                        <label class="block text-xs font-medium text-gray-600 mb-1.5">本地 eDiary 导出目录路径</label>
                        <input id="ediaryDirInput" type="text" value="${escDiary(dirVal)}" placeholder="例如：E:\\eDiary_export"
                            class="w-full px-3.5 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200 focus:border-emerald-400">
                    </div>

                    <div class="flex flex-wrap items-center gap-5 text-sm text-gray-600">
                        <label class="inline-flex items-center gap-2 cursor-pointer">
                            <input id="ediaryIncludeDocs" type="checkbox" ${incDocs ? 'checked' : ''} class="rounded text-emerald-500">
                            <span>同时导入「文档」目录（按文件夹自动打标签）</span>
                        </label>
                        <label class="inline-flex items-center gap-2 cursor-pointer">
                            <input id="ediaryAddSourceTag" type="checkbox" ${addTag ? 'checked' : ''} class="rounded text-emerald-500">
                            <span>统一添加「eDiary」标签</span>
                        </label>
                    </div>

                    ${errorMsg ? `<div class="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">⚠️ ${escDiary(errorMsg)}</div>` : ''}
                    ${busyText ? `<div class="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-700">⏳ ${escDiary(busyText)}</div>` : ''}

                    ${doneData ? `
                    <div class="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-2">
                        <div class="text-sm font-semibold text-emerald-800">✅ 导入完成！</div>
                        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs text-emerald-700">
                            <div class="bg-white/80 rounded-lg p-2">新增篇数：<b class="text-sm">${doneData.imported}</b></div>
                            <div class="bg-white/80 rounded-lg p-2">去重跳过：<b class="text-sm">${doneData.skipped}</b></div>
                            <div class="bg-white/80 rounded-lg p-2">保存图片：<b class="text-sm">${doneData.images_saved}</b></div>
                            <div class="bg-white/80 rounded-lg p-2">保存附件：<b class="text-sm">${doneData.attachments_saved}</b>（含 ${doneData.audio_saved} 录音）</div>
                        </div>
                        ${doneData.errors && doneData.errors.length ? `<div class="text-xs text-amber-700 mt-1">部分异常（${doneData.errors.length} 条）：${escDiary(doneData.errors.slice(0, 3).join('；'))}</div>` : ''}
                    </div>` : ''}

                    ${previewData && !doneData ? `
                    <div class="p-4 rounded-xl bg-gray-50 border border-gray-200 space-y-3">
                        <div class="flex items-center justify-between">
                            <span class="text-xs font-semibold text-gray-700">🔍 预览统计（尚未写入数据库）</span>
                            <span class="text-xs text-gray-400">${escDiary(previewData.earliest_date || '')} ～ ${escDiary(previewData.latest_date || '')}</span>
                        </div>
                        <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs text-gray-600">
                            <div class="bg-white rounded-lg p-2 border border-gray-100">待导入：<b class="text-emerald-600 text-sm">${previewData.imported}</b> 篇</div>
                            <div class="bg-white rounded-lg p-2 border border-gray-100">日记 / 文档：<b>${previewData.imported_diaries}</b> / <b>${previewData.imported_docs}</b></div>
                            <div class="bg-white rounded-lg p-2 border border-gray-100">图片：<b>${previewData.images_saved}</b> 张</div>
                            <div class="bg-white rounded-lg p-2 border border-gray-100">录音 / 文件：<b>${previewData.audio_saved}</b> / <b>${previewData.files_saved}</b></div>
                        </div>
                        ${previewData.skipped > 0 ? `<div class="text-xs text-amber-600">ℹ️ 检测到 ${previewData.skipped} 篇已导入过，将自动跳过不重复入库。</div>` : ''}
                        ${(previewData.samples && previewData.samples.length) ? `
                        <div class="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                            <div class="text-[11px] text-gray-400">解析样例：</div>
                            ${previewData.samples.slice(0, 8).map(s => `
                                <div class="bg-white rounded-lg px-3 py-2 border border-gray-100 text-xs">
                                    <div class="flex items-center gap-2 flex-wrap">
                                        <span class="px-1.5 py-0.5 rounded text-[10px] ${s.kind === 'doc' ? 'bg-sky-50 text-sky-700' : 'bg-emerald-50 text-emerald-700'}">${s.kind === 'doc' ? '文档' : '日记'}</span>
                                        <span class="font-medium text-gray-700">${escDiary(s.diary_date)}</span>
                                        <span class="font-semibold text-gray-800 truncate max-w-[220px]">${escDiary(s.title || '(无标题)')}</span>
                                        ${s.location ? `<span class="text-gray-400">📍${escDiary(s.location)}</span>` : ''}
                                        ${s.weather ? `<span class="text-sky-600">${escDiary(s.weather)}</span>` : ''}
                                        ${s.image_count ? `<span class="text-gray-400">🖼️${s.image_count}</span>` : ''}
                                        ${s.attach_count ? `<span class="text-gray-400">📎${s.attach_count}</span>` : ''}
                                    </div>
                                    <div class="text-[11px] text-gray-400 truncate mt-0.5">${escDiary(s.excerpt || '')}</div>
                                </div>
                            `).join('')}
                        </div>` : ''}
                    </div>` : ''}
                </div>

                <div class="px-6 py-3.5 border-t border-gray-100 bg-gray-50/70 flex items-center justify-end gap-2">
                    <button id="ediaryCancelBtn" class="px-4 py-2 text-xs text-gray-600 bg-white border border-gray-200 rounded-xl hover:bg-gray-50">${doneData ? '关闭并刷新' : '取消'}</button>
                    ${!doneData ? `
                    <button id="ediaryPreviewBtn" ${busyText ? 'disabled' : ''} class="px-4 py-2 text-xs text-gray-700 bg-white border border-gray-300 rounded-xl hover:bg-gray-100 disabled:opacity-50">🔍 预览扫描</button>
                    <button id="ediaryConfirmBtn" ${busyText ? 'disabled' : ''} class="px-4 py-2 text-xs text-white bg-emerald-500 rounded-xl hover:bg-emerald-600 font-medium disabled:opacity-50">📥 立即导入</button>
                    ` : ''}
                </div>
            </div>
        </div>`;

        $('#ediaryCloseBtn').onclick = () => { close(); if (doneData && onImported) onImported(); };
        $('#ediaryCancelBtn').onclick = () => { close(); if (doneData && onImported) onImported(); };
        $('#ediaryImportOverlay').onclick = (e) => { if (e.target.id === 'ediaryImportOverlay') { close(); if (doneData && onImported) onImported(); } };

        const run = async (dryRun) => {
            const payload = {
                source_dir: ($('#ediaryDirInput').value || '').trim(),
                include_docs: $('#ediaryIncludeDocs').checked,
                add_source_tag: $('#ediaryAddSourceTag').checked,
                dry_run: dryRun,
            };
            if (!payload.source_dir) {
                render('', '请先填写导出目录路径');
                return;
            }
            render(dryRun ? '正在扫描解析导出目录，请稍候...' : '正在导入日记、图片与附件，请稍候...');
            try {
                const res = await api('POST', '/api/diary/import/ediary', payload);
                if (dryRun) {
                    previewData = res;
                    render('');
                } else {
                    invalidateDiaryDashboardCache();
                    render('', '', res);
                }
            } catch (err) {
                render('', err.message || '导入失败');
            }
        };

        if ($('#ediaryPreviewBtn')) $('#ediaryPreviewBtn').onclick = () => run(true);
        if ($('#ediaryConfirmBtn')) $('#ediaryConfirmBtn').onclick = () => run(false);
    };

    render();
}

// ========== 1. 日记列表页 (#/diary) ==========
window._diaryFilter = window._diaryFilter || {
    q: '',
    mood: '',
    tag: '',
    month: '',
    favorite: false,
    viewMode: localStorage.getItem('diary-view-mode') || 'card',
};

async function renderDiaryList() {
    cleanupDiaryEditorShortcuts();
    const view = $('#view');

    // 支持从标签管理/其它页面带 ?tag=xxx 或 ?month=YYYY-MM 跳入
    const params = diaryHashParams();
    if (params.has('tag')) window._diaryFilter.tag = params.get('tag') || '';
    if (params.has('month')) window._diaryFilter.month = params.get('month') || '';
    if (params.has('mood')) window._diaryFilter.mood = params.get('mood') || '';

    const [allEntries, tags, stats] = await Promise.all([
        api('GET', '/api/diary/entries').catch(() => []),
        api('GET', '/api/diary/tags').catch(() => []),
        api('GET', '/api/diary/stats').catch(() => null),
    ]);

    const tagMap = Object.fromEntries((tags || []).map(t => [t.name, t]));
    const months = [...new Set((allEntries || []).map(e => (e.diary_date || '').slice(0, 7)).filter(Boolean))].sort().reverse();

    const draw = () => {
        const f = window._diaryFilter;
        const qLower = (f.q || '').trim().toLowerCase();
        const filtered = (allEntries || []).filter(e => {
            if (f.favorite && !e.is_favorite) return false;
            if (f.mood && e.mood !== f.mood) return false;
            if (f.tag && !(e.tags || []).includes(f.tag)) return false;
            if (f.month && !(e.diary_date || '').startsWith(f.month)) return false;
            if (qLower) {
                const hay = [e.title, e.content, e.location, e.weather, (e.tags || []).join(' ')].join(' ').toLowerCase();
                if (!hay.includes(qLower)) return false;
            }
            return true;
        });

        // 按置顶优先 + 年月分组
        const pinned = filtered.filter(e => e.is_pinned);
        const normal = filtered.filter(e => !e.is_pinned);
        const groups = [];
        const groupMap = {};
        normal.forEach(e => {
            const ym = (e.diary_date || '').slice(0, 7) || '未知日期';
            if (!groupMap[ym]) {
                groupMap[ym] = { ym, items: [] };
                groups.push(groupMap[ym]);
            }
            groupMap[ym].items.push(e);
        });

        const hasFilter = !!(f.q || f.mood || f.tag || f.month || f.favorite);
        const backDashboard = window.__dashboardFrom === 'diary'
            ? `<a href="#/home" class="inline-flex items-center gap-1 text-xs text-gray-500 hover:text-emerald-600 mb-2">← 返回仪表盘</a>`
            : '';

        const renderEntryCard = (e) => {
            const mood = diaryMoodMeta(e.mood);
            const dt = (e.diary_date || '').slice(0, 10);
            const dayNum = dt.slice(8, 10) || '--';
            const ymLabel = dt.slice(0, 7);
            const wd = diaryWeekday(dt);
            const excerpt = String(e.content || '').trim();
            const imgs = e.images || [];
            const atts = e.attachments || [];
            const audioCount = atts.filter(isDiaryAudioAtt).length;
            const fileCount = atts.length - audioCount;
            const titleText = e.title || (excerpt ? excerpt.split('\n')[0].slice(0, 36) : '无题日记');

            if (f.viewMode === 'list') {
                return `
                <div class="group flex items-center gap-3 px-4 py-3 hover:bg-gray-50/80 transition cursor-pointer" data-open-diary="${e.id}">
                    <div class="w-16 shrink-0 text-center">
                        <div class="text-sm font-bold text-gray-800">${escDiary(dt.slice(5) || dt)}</div>
                        <div class="text-[11px] text-gray-400">${escDiary(wd)}</div>
                    </div>
                    <div class="w-8 text-center text-lg shrink-0" title="${mood ? escDiary(mood.label) : ''}">${mood ? mood.icon : '📝'}</div>
                    <div class="flex-1 min-w-0">
                        <div class="flex items-center gap-2">
                            ${e.is_pinned ? '<span class="text-[11px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-600 font-medium shrink-0">置顶</span>' : ''}
                            <h3 class="font-medium text-sm text-gray-800 truncate">${escDiary(titleText)}</h3>
                            ${imgs.length ? `<span class="text-[11px] text-gray-400 shrink-0">🖼️ ${imgs.length}</span>` : ''}
                            ${audioCount ? `<span class="text-[11px] text-indigo-500 shrink-0">🎙️ ${audioCount}</span>` : ''}
                            ${fileCount ? `<span class="text-[11px] text-gray-400 shrink-0">📎 ${fileCount}</span>` : ''}
                        </div>
                        <div class="text-xs text-gray-400 truncate mt-0.5">${escDiary(excerpt.replace(/\s+/g, ' ').slice(0, 90))}</div>
                    </div>
                    <div class="hidden md:flex items-center gap-1.5 shrink-0">
                        ${(e.tags || []).slice(0, 3).map(t => `<span class="text-[11px] px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">#${escDiary(t)}</span>`).join('')}
                    </div>
                    <div class="text-xs text-gray-400 shrink-0 w-14 text-right">${e.word_count || 0} 字</div>
                    <div class="flex items-center gap-1 shrink-0" onclick="event.stopPropagation()">
                        <button data-toggle-fav="${e.id}" data-val="${e.is_favorite ? '1' : '0'}" class="p-1.5 rounded-lg hover:bg-amber-50 ${e.is_favorite ? 'text-amber-500' : 'text-gray-300 hover:text-amber-400'}" title="${e.is_favorite ? '取消收藏' : '收藏'}">${e.is_favorite ? '★' : '☆'}</button>
                        <button data-edit-diary="${e.id}" class="p-1.5 rounded-lg text-gray-400 hover:text-blue-600 hover:bg-blue-50 text-xs" title="编辑">✏️</button>
                    </div>
                </div>`;
            }

            return `
            <div class="bg-white rounded-2xl border ${e.is_pinned ? 'border-emerald-200 ring-1 ring-emerald-50' : 'border-gray-100'} p-5 hover:shadow-md hover:border-emerald-200 transition cursor-pointer group" data-open-diary="${e.id}">
                <div class="flex items-start gap-4">
                    <!-- 日期角标 -->
                    <div class="w-14 shrink-0 rounded-xl ${e.is_pinned ? 'bg-emerald-50 text-emerald-700' : 'bg-gray-50 text-gray-700'} py-2 text-center border border-gray-100">
                        <div class="text-xl font-bold leading-none">${escDiary(dayNum)}</div>
                        <div class="text-[11px] text-gray-400 mt-1">${escDiary(wd)}</div>
                        <div class="text-[10px] text-gray-400">${escDiary(ymLabel)}</div>
                    </div>

                    <!-- 主内容 -->
                    <div class="flex-1 min-w-0">
                        <div class="flex items-start justify-between gap-2">
                            <div class="flex items-center gap-2 flex-wrap min-w-0">
                                ${e.is_pinned ? '<span class="badge bg-emerald-100 text-emerald-700">📌 置顶</span>' : ''}
                                <h3 class="font-semibold text-base text-gray-800 group-hover:text-emerald-700 transition truncate">${escDiary(titleText)}</h3>
                            </div>
                            <div class="flex items-center gap-1 shrink-0" onclick="event.stopPropagation()">
                                <button data-toggle-pin="${e.id}" data-val="${e.is_pinned ? '1' : '0'}" class="px-2 py-1 rounded-lg text-xs ${e.is_pinned ? 'text-emerald-600 bg-emerald-50' : 'text-gray-300 hover:text-gray-600 hover:bg-gray-100 opacity-0 group-hover:opacity-100'} transition" title="${e.is_pinned ? '取消置顶' : '置顶'}">📌</button>
                                <button data-toggle-fav="${e.id}" data-val="${e.is_favorite ? '1' : '0'}" class="px-2 py-1 rounded-lg text-sm ${e.is_favorite ? 'text-amber-500 bg-amber-50' : 'text-gray-300 hover:text-amber-500 hover:bg-amber-50'} transition" title="${e.is_favorite ? '取消收藏' : '收藏'}">${e.is_favorite ? '★' : '☆'}</button>
                                <button data-edit-diary="${e.id}" class="px-2 py-1 rounded-lg text-xs text-gray-400 hover:text-blue-600 hover:bg-blue-50 opacity-0 group-hover:opacity-100 transition" title="编辑">编辑</button>
                                <button data-del-diary="${e.id}" class="px-2 py-1 rounded-lg text-xs text-gray-400 hover:text-red-600 hover:bg-red-50 opacity-0 group-hover:opacity-100 transition" title="删除">删除</button>
                            </div>
                        </div>

                        <!-- 元信息：心情 / 天气 / 地点 -->
                        <div class="flex items-center gap-2 flex-wrap mt-1.5 text-xs">
                            ${mood ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border ${mood.badge}">${mood.icon} ${escDiary(mood.label)}</span>` : ''}
                            ${e.weather ? `<span class="inline-flex items-center px-2 py-0.5 rounded-full bg-sky-50 text-sky-700 border border-sky-100">${escDiary(e.weather)}</span>` : ''}
                            ${e.location ? `<span class="inline-flex items-center gap-0.5 text-gray-400">📍 ${escDiary(e.location)}</span>` : ''}
                            ${audioCount ? `<span class="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-600 border border-indigo-100">🎙️ ${audioCount} 录音</span>` : ''}
                            ${fileCount ? `<span class="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">📎 ${fileCount} 附件</span>` : ''}
                            <span class="text-gray-400 ml-auto">${e.word_count || 0} 字</span>
                        </div>

                        ${excerpt ? `<p class="text-sm text-gray-600 mt-2.5 leading-relaxed whitespace-pre-line line-clamp-3">${escDiary(excerpt)}</p>` : ''}

                        ${imgs.length ? `
                        <div class="flex items-center gap-2 mt-3 flex-wrap" onclick="event.stopPropagation()">
                            ${imgs.slice(0, 4).map((p, i) => `
                                <div class="relative w-20 h-20 rounded-xl overflow-hidden border border-gray-100 cursor-zoom-in" data-lb-entry="${e.id}" data-lb-idx="${i}">
                                    <img src="${escDiary(mediaUrl(p))}" class="w-full h-full object-cover hover:scale-105 transition" loading="lazy">
                                    ${i === 3 && imgs.length > 4 ? `<div class="absolute inset-0 bg-black/50 text-white text-sm font-semibold flex items-center justify-center">+${imgs.length - 4}</div>` : ''}
                                </div>
                            `).join('')}
                        </div>` : ''}

                        ${(e.tags && e.tags.length) ? `
                        <div class="flex items-center gap-1.5 flex-wrap mt-3" onclick="event.stopPropagation()">
                            ${e.tags.map(tName => {
                                const tm = tagMap[tName];
                                const icon = tm ? tm.icon : '🏷️';
                                return `<button data-chip-tag="${escDiary(tName)}" class="text-xs px-2.5 py-0.5 rounded-full bg-gray-100 hover:bg-emerald-50 hover:text-emerald-700 text-gray-600 transition">${icon} ${escDiary(tName)}</button>`;
                            }).join('')}
                        </div>` : ''}
                    </div>
                </div>
            </div>`;
        };

        const renderSection = (title, items) => {
            if (!items.length) return '';
            if (f.viewMode === 'list') {
                return `
                <div class="mb-5">
                    <div class="text-xs font-semibold text-gray-400 mb-2 flex items-center justify-between px-1">
                        <span>${escDiary(title)}</span>
                        <span>${items.length} 篇</span>
                    </div>
                    <div class="bg-white rounded-2xl border border-gray-100 divide-y divide-gray-100 overflow-hidden">
                        ${items.map(renderEntryCard).join('')}
                    </div>
                </div>`;
            }
            return `
            <div class="mb-6">
                <div class="text-xs font-semibold text-gray-400 mb-2.5 flex items-center justify-between px-1">
                    <span>${escDiary(title)}</span>
                    <span>${items.length} 篇</span>
                </div>
                <div class="space-y-3">
                    ${items.map(renderEntryCard).join('')}
                </div>
            </div>`;
        };

        view.innerHTML = `
        ${backDashboard}
        <div class="flex flex-wrap items-start justify-between gap-4 mb-5">
            <div>
                <h1 class="text-2xl font-bold text-gray-800">📔 我的日记</h1>
                <p class="text-sm text-gray-400 mt-1">
                    共 ${stats ? stats.total_entries : allEntries.length} 篇 ·
                    ${stats ? stats.total_words.toLocaleString() : 0} 字 ·
                    ${stats && stats.current_streak > 0 ? `🔥 已连续记录 ${stats.current_streak} 天` : '记录每天的想法、心情与生活点滴'}
                </p>
            </div>
            <div class="flex items-center gap-2 flex-wrap">
                <div class="flex bg-gray-100 rounded-lg p-0.5">
                    <button id="diary-mode-card" class="px-3 py-1.5 text-xs rounded-md ${f.viewMode === 'card' ? 'bg-white shadow-sm text-emerald-600 font-medium' : 'text-gray-500 hover:text-gray-700'}">▦ 卡片</button>
                    <button id="diary-mode-list" class="px-3 py-1.5 text-xs rounded-md ${f.viewMode === 'list' ? 'bg-white shadow-sm text-emerald-600 font-medium' : 'text-gray-500 hover:text-gray-700'}">☰ 列表</button>
                </div>
                <button id="diaryImportEDiaryBtn" class="px-3 py-2 text-xs text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50" title="从 eDiary HTML 导出目录批量导入">📥 导入 eDiary</button>
                <a href="/api/diary/export?format=md" class="px-3 py-2 text-xs text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50" title="导出全部日记为 Markdown">⬇️ 导出 MD</a>
                <a href="#/diary/new" class="px-4 py-2 bg-emerald-500 text-white rounded-lg hover:bg-emerald-600 text-sm font-medium shadow-sm">+ 写日记</a>
            </div>
        </div>

        <!-- 搜索与筛选栏 -->
        <div class="bg-white rounded-2xl border border-gray-100 p-4 mb-5 space-y-3">
            <div class="flex flex-wrap items-center gap-2.5">
                <div class="relative flex-1 min-w-[200px]">
                    <input id="diarySearchInput" type="text" value="${escDiary(f.q)}" placeholder="搜索标题、正文、地点或标签..."
                        class="w-full pl-9 pr-8 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200 focus:border-emerald-400">
                    <span class="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm">🔍</span>
                    ${f.q ? '<button id="diarySearchClear" class="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 text-sm">✕</button>' : ''}
                </div>
                <select id="diaryMonthSelect" class="px-3 py-2 text-sm border border-gray-200 rounded-xl bg-white text-gray-700 focus:outline-none focus:ring-2 focus:ring-emerald-200">
                    <option value="">全部月份</option>
                    ${months.map(m => `<option value="${escDiary(m)}" ${f.month === m ? 'selected' : ''}>${escDiary(m)}</option>`).join('')}
                </select>
                <button id="diaryFavToggle" class="px-3 py-2 text-sm rounded-xl border transition ${f.favorite ? 'bg-amber-50 border-amber-300 text-amber-600 font-medium' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'}">
                    ${f.favorite ? '★ 只看收藏' : '☆ 收藏'}
                </button>
                ${hasFilter ? '<button id="diaryResetFilter" class="px-3 py-2 text-xs text-gray-500 hover:text-red-500">清空筛选</button>' : ''}
            </div>

            <!-- 心情筛选 -->
            <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-xs text-gray-400 mr-1">心情:</span>
                <button data-filter-mood="" class="chip ${!f.mood ? 'chip-active' : 'chip-normal'} !text-xs !py-1 !px-2.5">全部</button>
                ${DIARY_MOODS.map(m => `
                    <button data-filter-mood="${m.key}" class="chip ${f.mood === m.key ? 'chip-active' : 'chip-normal'} !text-xs !py-1 !px-2.5">${m.icon} ${m.label}</button>
                `).join('')}
            </div>

            <!-- 标签筛选 -->
            ${tags.length ? `
            <div class="flex items-center gap-1.5 flex-wrap">
                <span class="text-xs text-gray-400 mr-1">标签:</span>
                <button data-filter-tag="" class="chip ${!f.tag ? 'chip-active' : 'chip-normal'} !text-xs !py-1 !px-2.5">全部</button>
                ${tags.map(t => `
                    <button data-filter-tag="${escDiary(t.name)}" class="chip ${f.tag === t.name ? 'chip-active' : 'chip-normal'} !text-xs !py-1 !px-2.5">
                        ${escDiary(t.icon || '🏷️')} ${escDiary(t.name)}${t.count ? `<span class="ml-1 opacity-60">${t.count}</span>` : ''}
                    </button>
                `).join('')}
            </div>` : ''}
        </div>

        ${hasFilter ? `<div class="text-xs text-gray-400 mb-3 px-1">当前筛选匹配 <span class="font-semibold text-gray-700">${filtered.length}</span> / ${allEntries.length} 篇日记</div>` : ''}

        ${allEntries.length === 0 ? `
        <div class="bg-white rounded-2xl border border-gray-100 p-16 text-center">
            <div class="text-6xl mb-4">📔</div>
            <h2 class="text-lg font-semibold text-gray-700 mb-2">还没有写过日记</h2>
            <p class="text-gray-400 text-sm mb-6">记下今天的心情、发生的小事或灵光一现的想法吧</p>
            <a href="#/diary/new" class="inline-block px-5 py-2.5 bg-emerald-500 text-white rounded-xl hover:bg-emerald-600 text-sm font-medium">+ 写第一篇日记</a>
        </div>` : filtered.length === 0 ? `
        <div class="bg-white rounded-2xl border border-gray-100 p-14 text-center">
            <div class="text-5xl mb-3">🔍</div>
            <h2 class="text-base font-semibold text-gray-700 mb-1">没有找到符合条件的日记</h2>
            <p class="text-gray-400 text-sm mb-4">试试切换筛选条件或关键词</p>
            <button id="diaryEmptyReset" class="px-4 py-2 text-sm bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200">查看全部日记</button>
        </div>` : `
            ${renderSection('📌 置顶日记', pinned)}
            ${groups.map(g => renderSection(g.ym.replace('-', '年') + '月', g.items)).join('')}
        `}`;

        // 绑定交互事件
        const searchEl = $('#diarySearchInput');
        if (searchEl) {
            searchEl.oninput = () => {
                window._diaryFilter.q = searchEl.value;
                draw();
                const next = $('#diarySearchInput');
                if (next) {
                    next.focus();
                    next.setSelectionRange(next.value.length, next.value.length);
                }
            };
        }
        $('#diarySearchClear')?.addEventListener('click', () => { window._diaryFilter.q = ''; draw(); });
        $('#diaryMonthSelect')?.addEventListener('change', (ev) => { window._diaryFilter.month = ev.target.value; draw(); });
        $('#diaryFavToggle')?.addEventListener('click', () => { window._diaryFilter.favorite = !window._diaryFilter.favorite; draw(); });
        const resetAll = () => {
            window._diaryFilter = { ...window._diaryFilter, q: '', mood: '', tag: '', month: '', favorite: false };
            if (location.hash.includes('?')) history.replaceState(null, '', '#/diary');
            draw();
        };
        $('#diaryResetFilter')?.addEventListener('click', resetAll);
        $('#diaryEmptyReset')?.addEventListener('click', resetAll);

        $('#diaryImportEDiaryBtn')?.addEventListener('click', () => {
            openEDiaryImportModal(() => renderDiaryList());
        });
        $('#diary-mode-card')?.addEventListener('click', () => {
            window._diaryFilter.viewMode = 'card';
            localStorage.setItem('diary-view-mode', 'card');
            draw();
        });
        $('#diary-mode-list')?.addEventListener('click', () => {
            window._diaryFilter.viewMode = 'list';
            localStorage.setItem('diary-view-mode', 'list');
            draw();
        });

        $$('[data-filter-mood]').forEach(btn => {
            btn.onclick = () => { window._diaryFilter.mood = btn.dataset.filterMood; draw(); };
        });
        $$('[data-filter-tag]').forEach(btn => {
            btn.onclick = () => { window._diaryFilter.tag = btn.dataset.filterTag; draw(); };
        });
        $$('[data-chip-tag]').forEach(btn => {
            btn.onclick = () => {
                const t = btn.dataset.chipTag;
                window._diaryFilter.tag = window._diaryFilter.tag === t ? '' : t;
                draw();
            };
        });

        $$('[data-open-diary]').forEach(el => {
            el.onclick = () => { location.hash = `#/diary/detail/${el.dataset.openDiary}`; };
        });
        $$('[data-edit-diary]').forEach(btn => {
            btn.onclick = () => { location.hash = `#/diary/edit/${btn.dataset.editDiary}`; };
        });
        $$('[data-toggle-fav]').forEach(btn => {
            btn.onclick = async () => {
                const id = btn.dataset.toggleFav;
                const nextVal = btn.dataset.val !== '1';
                try {
                    const updated = await api('PATCH', `/api/diary/entries/${id}`, { is_favorite: nextVal });
                    const target = allEntries.find(x => String(x.id) === String(id));
                    if (target) Object.assign(target, updated);
                    invalidateDiaryDashboardCache();
                    draw();
                } catch (err) { alert('操作失败：' + err.message); }
            };
        });
        $$('[data-toggle-pin]').forEach(btn => {
            btn.onclick = async () => {
                const id = btn.dataset.togglePin;
                const nextVal = btn.dataset.val !== '1';
                try {
                    const updated = await api('PATCH', `/api/diary/entries/${id}`, { is_pinned: nextVal });
                    const target = allEntries.find(x => String(x.id) === String(id));
                    if (target) Object.assign(target, updated);
                    allEntries.sort((a, b) => (b.is_pinned - a.is_pinned) || b.diary_date.localeCompare(a.diary_date) || (b.created_at - a.created_at));
                    draw();
                } catch (err) { alert('操作失败：' + err.message); }
            };
        });
        $$('[data-del-diary]').forEach(btn => {
            btn.onclick = async () => {
                const id = btn.dataset.delDiary;
                const ok = typeof confirmDialog === 'function'
                    ? await confirmDialog('确定删除这篇日记吗？删除后无法恢复。', '删除', true)
                    : confirm('确定删除这篇日记吗？删除后无法恢复。');
                if (!ok) return;
                try {
                    await api('DELETE', `/api/diary/entries/${id}`);
                    invalidateDiaryDashboardCache();
                    renderDiaryList();
                } catch (err) { alert('删除失败：' + err.message); }
            };
        });
        $$('[data-lb-entry]').forEach(el => {
            el.onclick = () => {
                const entry = allEntries.find(x => String(x.id) === String(el.dataset.lbEntry));
                if (entry && entry.images) openDiaryLightbox(entry.images, parseInt(el.dataset.lbIdx) || 0);
            };
        });
    };

    draw();
}

// ========== 2. 写日记 / 编辑日记 (#/diary/new, #/diary/edit/:id) ==========
async function renderDiaryEditor(id) {
    cleanupDiaryEditorShortcuts();
    const view = $('#view');
    const isEdit = !!id;
    const params = diaryHashParams();

    const [entry, allTags] = await Promise.all([
        isEdit ? api('GET', `/api/diary/entries/${id}`) : Promise.resolve(null),
        api('GET', '/api/diary/tags').catch(() => []),
    ]);

    const state = {
        diary_date: entry?.diary_date || params.get('date') || diaryTodayStr(),
        title: entry?.title || '',
        content: entry?.content || '',
        content_html: entry?.content_html || '',
        mood: entry?.mood || 'calm',
        weather: entry?.weather || '',
        location: entry?.location || '',
        tags: [...(entry?.tags || [])],
        images: [...(entry?.images || [])],
        attachments: [...(entry?.attachments || [])],
        is_favorite: !!entry?.is_favorite,
        is_pinned: !!entry?.is_pinned,
    };

    const availableTags = [...(allTags || [])];
    state.tags.forEach(tName => {
        if (!availableTags.some(t => t.name === tName)) {
            availableTags.push({ name: tName, icon: '🏷️', color: '#10b981' });
        }
    });

    const backHref = isEdit ? `#/diary/detail/${id}` : (params.get('from') === 'calendar' ? '#/diary/calendar' : '#/diary');

    view.innerHTML = `
    <div class="max-w-4xl mx-auto">
        <div class="flex items-center justify-between mb-5">
            <div class="flex items-center gap-3">
                <a href="${backHref}" class="px-3 py-1.5 text-sm text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50">← 返回</a>
                <h1 class="text-xl font-bold text-gray-800">${isEdit ? '✏️ 编辑日记' : '✍️ 写一篇新日记'}</h1>
            </div>
            <div class="flex items-center gap-2">
                <span id="diaryWordCounter" class="text-xs text-gray-400 mr-1">${diaryCountWords(state.title) + diaryCountWords(state.content)} 字</span>
                <button id="diarySaveBtn" class="px-5 py-2 bg-emerald-500 text-white rounded-xl hover:bg-emerald-600 text-sm font-medium shadow-sm">💾 保存日记</button>
            </div>
        </div>

        <div class="bg-white rounded-2xl border border-gray-100 p-6 space-y-5 shadow-sm">
            <!-- 基本信息行：日期、天气、地点 -->
            <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                    <label class="block text-xs font-medium text-gray-500 mb-1.5">📅 日期</label>
                    <input id="diaryDateInput" type="date" value="${escDiary(state.diary_date)}"
                        class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200 focus:border-emerald-400">
                </div>
                <div>
                    <label class="flex items-center justify-between text-xs font-medium text-gray-500 mb-1.5">
                        <span>⛅ 天气</span>
                        <button id="diaryFetchWeatherBtn" type="button" class="text-[11px] text-emerald-600 hover:underline">自动获取当前天气</button>
                    </label>
                    <div class="flex gap-1.5">
                        <input id="diaryWeatherInput" type="text" list="diaryWeatherList" value="${escDiary(state.weather)}" placeholder="如：☀️ 晴 22°C"
                            class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200 focus:border-emerald-400">
                        <datalist id="diaryWeatherList">
                            ${DIARY_WEATHERS.map(w => `<option value="${escDiary(w)}">`).join('')}
                        </datalist>
                    </div>
                </div>
                <div>
                    <label class="block text-xs font-medium text-gray-500 mb-1.5">📍 地点（可选）</label>
                    <input id="diaryLocationInput" type="text" value="${escDiary(state.location)}" placeholder="如：上海 · 家 / 咖啡馆"
                        class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200 focus:border-emerald-400">
                </div>
            </div>

            <!-- 心情选择 -->
            <div>
                <label class="block text-xs font-medium text-gray-500 mb-2">💭 今日心情</label>
                <div id="diaryMoodPicker" class="grid grid-cols-4 sm:grid-cols-8 gap-2"></div>
            </div>

            <!-- 标题与正文 -->
            <div>
                <input id="diaryTitleInput" type="text" maxlength="120" value="${escDiary(state.title)}"
                    placeholder="给这篇日记起个标题（可选）..."
                    class="w-full px-4 py-2.5 text-lg font-semibold text-gray-800 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200 focus:border-emerald-400">
            </div>

            <div>
                <div class="border border-gray-200 rounded-xl bg-white focus-within:ring-2 focus-within:ring-emerald-200 focus-within:border-emerald-400 transition">
                    <!-- 富文本工具栏 -->
                    <div id="diaryEditorToolbar" class="flex flex-wrap items-center gap-0.5 px-2.5 py-1.5 bg-gray-50/90 border-b border-gray-200 rounded-t-xl">
                        <button type="button" data-cmd="undo" class="diary-tb-btn" title="撤销 (Ctrl+Z)">↩</button>
                        <button type="button" data-cmd="redo" class="diary-tb-btn" title="重做 (Ctrl+Y)">↪</button>
                        <span class="diary-tb-sep"></span>

                        <!-- 字体大小下拉 -->
                        <div class="relative" id="diaryFontSizeWrap">
                            <button type="button" id="diaryFontSizeBtn" class="diary-tb-btn gap-1 px-2 text-xs font-medium" title="字体大小">
                                <span id="diaryFontSizeLabel">正文</span>
                                <span class="text-[10px] text-gray-400">▾</span>
                            </button>
                            <div id="diaryFontSizeMenu" class="hidden absolute left-0 top-full mt-1 z-30 bg-white border border-gray-200 rounded-xl shadow-lg py-1 min-w-[128px]">
                                ${DIARY_FONT_SIZES.map(fs => `
                                    <button type="button" data-font-size="${fs.size}" class="w-full px-3 py-1.5 text-left hover:bg-emerald-50 hover:text-emerald-700 flex items-center justify-between gap-3 transition">
                                        <span style="font-size:${fs.size}; line-height:1.3;">${fs.label}</span>
                                        <span class="text-[11px] text-gray-400">${fs.size}</span>
                                    </button>
                                `).join('')}
                            </div>
                        </div>
                        <span class="diary-tb-sep"></span>

                        <!-- 粗体 / 斜体 / 下划线 / 删除线 -->
                        <button type="button" data-cmd="bold" class="diary-tb-btn font-bold" title="粗体 (Ctrl+B)">B</button>
                        <button type="button" data-cmd="italic" class="diary-tb-btn italic font-serif" title="斜体 (Ctrl+I)">I</button>
                        <button type="button" data-cmd="underline" class="diary-tb-btn underline" title="下划线 (Ctrl+U)">U</button>
                        <button type="button" data-cmd="strikeThrough" class="diary-tb-btn line-through" title="删除线 (Ctrl+Shift+X)">S</button>
                        <span class="diary-tb-sep"></span>

                        <!-- 字体颜色 -->
                        <div class="relative" id="diaryForeColorWrap">
                            <button type="button" id="diaryForeColorBtn" class="diary-tb-btn flex-col !gap-0 px-1.5" title="字体颜色">
                                <span class="text-xs font-bold leading-none">A</span>
                                <span id="diaryForeColorBar" class="w-4 h-1 rounded-full mt-0.5" style="background:#374151"></span>
                            </button>
                            <div id="diaryForeColorMenu" class="hidden absolute left-0 top-full mt-1 z-30 bg-white border border-gray-200 rounded-xl shadow-lg p-2.5 w-52">
                                <div class="text-[11px] text-gray-400 mb-1.5">字体颜色</div>
                                <div class="grid grid-cols-6 gap-1.5 mb-2">
                                    ${DIARY_TEXT_COLORS.map(c => `
                                        <button type="button" data-fore-color="${c.value}" title="${c.name}"
                                            class="w-6 h-6 rounded-md border border-gray-200 hover:scale-110 transition cursor-pointer" style="background:${c.value}"></button>
                                    `).join('')}
                                </div>
                                <div class="flex items-center justify-between pt-2 border-t border-gray-100 gap-2">
                                    <label class="inline-flex items-center gap-1.5 text-xs text-gray-600 cursor-pointer hover:text-emerald-700">
                                        <input id="diaryForeColorCustom" type="color" value="#374151" class="w-5 h-5 p-0 border-0 rounded cursor-pointer bg-transparent">
                                        <span>自定义</span>
                                    </label>
                                    <button type="button" data-fore-color="default" class="text-xs text-gray-500 hover:text-emerald-600 px-1.5 py-0.5 rounded hover:bg-gray-100">恢复默认</button>
                                </div>
                            </div>
                        </div>

                        <!-- 文字背景高亮 -->
                        <div class="relative" id="diaryBgColorWrap">
                            <button type="button" id="diaryBgColorBtn" class="diary-tb-btn flex-col !gap-0 px-1.5" title="文字高亮背景色">
                                <span class="text-[11px] leading-none">🖍️</span>
                                <span id="diaryBgColorBar" class="w-4 h-1 rounded-full mt-0.5 border border-gray-200" style="background:#fef08a"></span>
                            </button>
                            <div id="diaryBgColorMenu" class="hidden absolute left-0 top-full mt-1 z-30 bg-white border border-gray-200 rounded-xl shadow-lg p-2.5 w-52">
                                <div class="text-[11px] text-gray-400 mb-1.5">文字高亮</div>
                                <div class="grid grid-cols-4 gap-1.5 mb-2">
                                    ${DIARY_BG_COLORS.map(c => `
                                        <button type="button" data-bg-color="${c.value}" title="${c.name}"
                                            class="h-6 rounded-md border border-gray-200 hover:scale-105 transition cursor-pointer flex items-center justify-center text-[10px] text-gray-500"
                                            style="background:${c.value === 'transparent' ? '#ffffff' : c.value}">${c.value === 'transparent' ? '无' : ''}</button>
                                    `).join('')}
                                </div>
                                <div class="flex items-center justify-between pt-2 border-t border-gray-100 gap-2">
                                    <label class="inline-flex items-center gap-1.5 text-xs text-gray-600 cursor-pointer hover:text-emerald-700">
                                        <input id="diaryBgColorCustom" type="color" value="#fef08a" class="w-5 h-5 p-0 border-0 rounded cursor-pointer bg-transparent">
                                        <span>自定义</span>
                                    </label>
                                    <button type="button" data-bg-color="transparent" class="text-xs text-gray-500 hover:text-emerald-600 px-1.5 py-0.5 rounded hover:bg-gray-100">清除高亮</button>
                                </div>
                            </div>
                        </div>
                        <span class="diary-tb-sep"></span>

                        <!-- 对齐 -->
                        <button type="button" data-cmd="justifyLeft" class="diary-tb-btn" title="左对齐">
                            <svg class="w-3.5 h-3.5" viewBox="0 0 16 16" fill="currentColor"><rect x="1" y="2" width="14" height="1.6" rx="0.8"/><rect x="1" y="6" width="9" height="1.6" rx="0.8"/><rect x="1" y="10" width="12" height="1.6" rx="0.8"/><rect x="1" y="14" width="7" height="1.6" rx="0.8"/></svg>
                        </button>
                        <button type="button" data-cmd="justifyCenter" class="diary-tb-btn" title="居中对齐">
                            <svg class="w-3.5 h-3.5" viewBox="0 0 16 16" fill="currentColor"><rect x="1" y="2" width="14" height="1.6" rx="0.8"/><rect x="3.5" y="6" width="9" height="1.6" rx="0.8"/><rect x="2" y="10" width="12" height="1.6" rx="0.8"/><rect x="4.5" y="14" width="7" height="1.6" rx="0.8"/></svg>
                        </button>
                        <button type="button" data-cmd="justifyRight" class="diary-tb-btn" title="右对齐">
                            <svg class="w-3.5 h-3.5" viewBox="0 0 16 16" fill="currentColor"><rect x="1" y="2" width="14" height="1.6" rx="0.8"/><rect x="6" y="6" width="9" height="1.6" rx="0.8"/><rect x="3" y="10" width="12" height="1.6" rx="0.8"/><rect x="8" y="14" width="7" height="1.6" rx="0.8"/></svg>
                        </button>
                        <span class="diary-tb-sep"></span>

                        <!-- 列表 / 引用 / 分割线 -->
                        <button type="button" data-cmd="insertUnorderedList" class="diary-tb-btn" title="无序列表">
                            <svg class="w-3.5 h-3.5" viewBox="0 0 16 16" fill="currentColor"><circle cx="2.5" cy="3.5" r="1.2"/><rect x="5.5" y="2.7" width="9.5" height="1.6" rx="0.8"/><circle cx="2.5" cy="8" r="1.2"/><rect x="5.5" y="7.2" width="9.5" height="1.6" rx="0.8"/><circle cx="2.5" cy="12.5" r="1.2"/><rect x="5.5" y="11.7" width="9.5" height="1.6" rx="0.8"/></svg>
                        </button>
                        <button type="button" data-cmd="insertOrderedList" class="diary-tb-btn" title="有序列表">
                            <svg class="w-3.5 h-3.5" viewBox="0 0 16 16" fill="currentColor"><text x="1" y="5" font-size="5" font-weight="bold">1</text><rect x="5.5" y="2.7" width="9.5" height="1.6" rx="0.8"/><text x="1" y="9.5" font-size="5" font-weight="bold">2</text><rect x="5.5" y="7.2" width="9.5" height="1.6" rx="0.8"/><text x="1" y="14" font-size="5" font-weight="bold">3</text><rect x="5.5" y="11.7" width="9.5" height="1.6" rx="0.8"/></svg>
                        </button>
                        <button type="button" id="diaryQuoteBtn" class="diary-tb-btn text-sm" title="引用块">❝</button>
                        <button type="button" data-cmd="insertHorizontalRule" class="diary-tb-btn text-xs" title="插入分割线">―</button>
                        <span class="diary-tb-sep"></span>

                        <!-- 清除格式 -->
                        <button type="button" id="diaryClearFmtBtn" class="diary-tb-btn text-xs px-1.5" title="清除选中文字格式">T<span class="text-[10px] align-sub">×</span></button>
                    </div>

                    <!-- 可编辑富文本正文区 -->
                    <div class="relative">
                        <div id="diaryContentEditor" contenteditable="true" spellcheck="false"
                            data-placeholder="记录今天发生的事、此刻的心情或想对自己说的话...（支持 Ctrl+S 快捷保存，Ctrl+B/I/U 快捷排版，Ctrl+V 可直接粘贴上传配图）"
                            class="diary-rich-content diary-rich-editor px-4 py-3.5"></div>
                    </div>
                </div>
            </div>

            <!-- 标签选择 -->
            <div>
                <label class="block text-xs font-medium text-gray-500 mb-2">🏷️ 标签</label>
                <div id="diaryTagPicker" class="flex items-center gap-2 flex-wrap mb-2.5"></div>
                <div class="flex items-center gap-2 max-w-sm">
                    <input id="diaryNewTagInput" type="text" maxlength="20" placeholder="输入新标签名后按回车添加"
                        class="flex-1 px-3 py-1.5 text-xs border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-200">
                    <button id="diaryAddTagBtn" type="button" class="px-3 py-1.5 text-xs bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg">+ 添加</button>
                </div>
            </div>

            <!-- 图片上传 -->
            <div>
                <div class="flex items-center justify-between mb-2">
                    <label class="text-xs font-medium text-gray-500">🖼️ 配图（支持多选、拖拽或 Ctrl+V 粘贴图片）</label>
                    <span id="diaryUploadStatus" class="text-xs text-emerald-600"></span>
                </div>
                <div id="diaryImageGrid" class="flex items-center gap-3 flex-wrap"></div>
                <input id="diaryFileInput" type="file" accept="image/*" multiple class="hidden">
            </div>

            <!-- 附件与录音上传 -->
            <div>
                <div class="flex items-center justify-between mb-2">
                    <label class="text-xs font-medium text-gray-500">📎 附件与录音（支持 m4a / mp3 / wav 录音及 doc / pdf / txt 等文档）</label>
                    <div class="flex items-center gap-2">
                        <span id="diaryAttUploadStatus" class="text-xs text-emerald-600"></span>
                        <button type="button" id="diaryAddAttBtn" class="px-2.5 py-1 text-xs bg-gray-100 hover:bg-emerald-50 hover:text-emerald-700 text-gray-600 rounded-lg border border-gray-200 transition">+ 添加附件/录音</button>
                    </div>
                </div>
                <div id="diaryAttachmentList" class="space-y-2"></div>
                <input id="diaryAttFileInput" type="file" accept=".m4a,.mp3,.wav,.ogg,.aac,.flac,.webm,.opus,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.md,.csv,.rtf,.zip,.rar,.7z" multiple class="hidden">
            </div>

            <!-- 底部选项 -->
            <div class="pt-3 border-t border-gray-100 flex flex-wrap items-center justify-between gap-3">
                <div class="flex items-center gap-5">
                    <label class="inline-flex items-center gap-2 text-sm text-gray-600 cursor-pointer">
                        <input id="diaryFavCheck" type="checkbox" ${state.is_favorite ? 'checked' : ''} class="rounded text-amber-500">
                        <span>⭐ 收藏这篇日记</span>
                    </label>
                    <label class="inline-flex items-center gap-2 text-sm text-gray-600 cursor-pointer">
                        <input id="diaryPinCheck" type="checkbox" ${state.is_pinned ? 'checked' : ''} class="rounded text-emerald-500">
                        <span>📌 列表置顶</span>
                    </label>
                </div>
                <div class="flex items-center gap-2">
                    <a href="${backHref}" class="px-4 py-2 text-sm text-gray-600 border border-gray-200 rounded-xl hover:bg-gray-50">取消</a>
                    <button id="diarySaveBtnBottom" class="px-5 py-2 bg-emerald-500 text-white rounded-xl hover:bg-emerald-600 text-sm font-medium">💾 保存日记</button>
                </div>
            </div>
        </div>
    </div>`;

    const renderMoodPicker = () => {
        $('#diaryMoodPicker').innerHTML = DIARY_MOODS.map(m => {
            const active = state.mood === m.key;
            return `
            <button type="button" data-pick-mood="${m.key}"
                class="flex flex-col items-center justify-center py-2 px-1 rounded-xl border text-xs transition ${active ? 'bg-emerald-50 border-emerald-400 text-emerald-700 font-medium shadow-sm scale-[1.02]' : 'bg-gray-50/70 border-gray-100 text-gray-600 hover:bg-gray-100'}">
                <span class="text-xl mb-0.5">${m.icon}</span>
                <span>${m.label}</span>
            </button>`;
        }).join('');
        $$('[data-pick-mood]').forEach(b => {
            b.onclick = () => {
                state.mood = state.mood === b.dataset.pickMood ? '' : b.dataset.pickMood;
                renderMoodPicker();
            };
        });
    };

    const renderTagPicker = () => {
        $('#diaryTagPicker').innerHTML = availableTags.map(t => {
            const active = state.tags.includes(t.name);
            return `
            <button type="button" data-pick-tag="${escDiary(t.name)}"
                class="chip ${active ? 'chip-active' : 'chip-normal'} !text-xs !py-1 !px-3">
                ${escDiary(t.icon || '🏷️')} ${escDiary(t.name)}
            </button>`;
        }).join('');
        $$('[data-pick-tag]').forEach(b => {
            b.onclick = () => {
                const name = b.dataset.pickTag;
                if (state.tags.includes(name)) state.tags = state.tags.filter(x => x !== name);
                else state.tags.push(name);
                renderTagPicker();
            };
        });
    };

    const renderImageGrid = () => {
        const grid = $('#diaryImageGrid');
        grid.innerHTML = state.images.map((p, i) => `
            <div class="relative group w-24 h-24 rounded-xl overflow-hidden border border-gray-200 bg-gray-50">
                <img src="${escDiary(mediaUrl(p))}" class="w-full h-full object-cover cursor-zoom-in" data-preview-img="${i}">
                <button type="button" data-rm-img="${i}"
                    class="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/65 text-white text-xs flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-red-500 transition">×</button>
            </div>
        `).join('') + `
            <button type="button" id="diaryAddImgBox"
                class="w-24 h-24 rounded-xl border-2 border-dashed border-gray-200 hover:border-emerald-400 hover:bg-emerald-50/40 text-gray-400 hover:text-emerald-600 flex flex-col items-center justify-center gap-1 transition">
                <span class="text-xl">+</span>
                <span class="text-[11px]">添加图片</span>
            </button>`;

        $('#diaryAddImgBox').onclick = () => $('#diaryFileInput').click();
        $$('[data-rm-img]').forEach(b => {
            b.onclick = (e) => {
                e.stopPropagation();
                state.images.splice(parseInt(b.dataset.rmImg), 1);
                renderImageGrid();
            };
        });
        $$('[data-preview-img]').forEach(img => {
            img.onclick = () => openDiaryLightbox(state.images, parseInt(img.dataset.previewImg) || 0);
        });
    };

    const handleUploadFiles = async (fileList) => {
        if (!fileList || !fileList.length) return;
        const status = $('#diaryUploadStatus');
        status.textContent = '上传图片中...';
        try {
            const paths = await uploadDiaryImages(fileList);
            if (paths.length) {
                state.images.push(...paths);
                renderImageGrid();
                status.textContent = `已上传 ${paths.length} 张`;
                setTimeout(() => { if ($('#diaryUploadStatus')) $('#diaryUploadStatus').textContent = ''; }, 2500);
            } else {
                status.textContent = '';
            }
        } catch (err) {
            status.textContent = '';
            alert('上传失败：' + err.message);
        }
    };

    const renderAttachmentList = () => {
        const box = $('#diaryAttachmentList');
        if (!state.attachments.length) {
            box.innerHTML = `<div class="text-xs text-gray-400">暂无附件</div>`;
            return;
        }
        box.innerHTML = state.attachments.map((att, i) => {
            const isAudio = isDiaryAudioAtt(att);
            const url = mediaUrl(att.path);
            return `
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3 py-2.5 rounded-xl border border-gray-200 bg-gray-50/70">
                <div class="flex items-center gap-2 min-w-0">
                    <span class="text-base shrink-0">${isAudio ? '🎙️' : '📄'}</span>
                    <a href="${escDiary(url)}" target="_blank" class="text-xs font-medium text-gray-700 hover:text-emerald-700 truncate">${escDiary(att.name || att.path)}</a>
                    ${att.size ? `<span class="text-[11px] text-gray-400 shrink-0">${escDiary(fmtDiarySize(att.size))}</span>` : ''}
                </div>
                <div class="flex items-center gap-2 shrink-0">
                    ${isAudio ? `<audio controls preload="none" src="${escDiary(url)}" class="h-8 max-w-[220px]"></audio>` : ''}
                    <button type="button" data-rm-att="${i}" class="px-2 py-1 text-xs text-red-500 hover:bg-red-50 rounded-lg">移除</button>
                </div>
            </div>`;
        }).join('');
        $$('[data-rm-att]').forEach(b => {
            b.onclick = () => {
                state.attachments.splice(parseInt(b.dataset.rmAtt), 1);
                renderAttachmentList();
            };
        });
    };

    const handleUploadAttachments = async (fileList) => {
        if (!fileList || !fileList.length) return;
        const status = $('#diaryAttUploadStatus');
        status.textContent = '上传附件中...';
        try {
            const uploaded = await uploadDiaryAttachments(fileList);
            if (uploaded.length) {
                state.attachments.push(...uploaded);
                renderAttachmentList();
                status.textContent = `已上传 ${uploaded.length} 个`;
                setTimeout(() => { if ($('#diaryAttUploadStatus')) $('#diaryAttUploadStatus').textContent = ''; }, 2500);
            } else {
                status.textContent = '';
            }
        } catch (err) {
            status.textContent = '';
            alert('附件上传失败：' + err.message);
        }
    };

    // 新建日记且天气为空时，悄悄预填当前天气（不覆盖已有值）
    if (!isEdit && !state.weather) {
        api('GET', '/api/weather').then(w => {
            const text = diaryWeatherFromApi(w);
            const inp = $('#diaryWeatherInput');
            if (text && inp && !inp.value.trim()) {
                inp.value = text;
                state.weather = text;
            }
        }).catch(() => {});
    }

    renderMoodPicker();
    renderTagPicker();
    renderImageGrid();
    renderAttachmentList();

    // 初始化富文本编辑器内容与工具栏交互
    const editorEl = $('#diaryContentEditor');
    editorEl.innerHTML = state.content_html
        ? sanitizeDiaryHtml(state.content_html)
        : diaryPlainTextToHtml(state.content);

    let savedRange = null;
    const isRangeInsideEditor = (range) => {
        if (!range) return false;
        return editorEl === range.commonAncestorContainer || editorEl.contains(range.commonAncestorContainer);
    };
    const saveSelection = () => {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
            const r = sel.getRangeAt(0);
            if (isRangeInsideEditor(r)) savedRange = r.cloneRange();
        }
    };
    const restoreSelection = () => {
        editorEl.focus();
        if (savedRange && isRangeInsideEditor(savedRange)) {
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(savedRange);
            return true;
        }
        return false;
    };

    const closeAllToolbarMenus = () => {
        $('#diaryFontSizeMenu')?.classList.add('hidden');
        $('#diaryForeColorMenu')?.classList.add('hidden');
        $('#diaryBgColorMenu')?.classList.add('hidden');
    };

    const syncEmptyPlaceholder = () => {
        const plain = extractDiaryPlainText(editorEl);
        const hasVisualBlock = !!editorEl.querySelector('hr, li');
        editorEl.classList.toggle('is-empty', !plain.trim() && !hasVisualBlock);
    };

    const updateCounter = () => {
        syncEmptyPlaceholder();
        const wc = diaryCountWords($('#diaryTitleInput').value) + diaryCountWords(extractDiaryPlainText(editorEl));
        $('#diaryWordCounter').textContent = `${wc} 字`;
    };

    const syncToolbarState = () => {
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0 || !isRangeInsideEditor(sel.getRangeAt(0))) return;
        saveSelection();

        const cmds = ['bold', 'italic', 'underline', 'strikeThrough', 'justifyLeft', 'justifyCenter', 'justifyRight', 'insertUnorderedList', 'insertOrderedList'];
        cmds.forEach(cmd => {
            const btn = $(`#diaryEditorToolbar [data-cmd="${cmd}"]`);
            if (!btn) return;
            let active = false;
            try { active = document.queryCommandState(cmd); } catch (_) {}
            btn.classList.toggle('active', !!active);
        });

        // 检查当前光标所在元素样式（引用、字号、颜色）
        let node = sel.anchorNode;
        if (node && node.nodeType === Node.TEXT_NODE) node = node.parentElement;
        if (node && editorEl.contains(node)) {
            const inQuote = !!node.closest('blockquote');
            $('#diaryQuoteBtn')?.classList.toggle('active', inQuote);

            const cs = window.getComputedStyle(node);
            const px = Math.round(parseFloat(cs.fontSize) || 15);
            const matchedSize = DIARY_FONT_SIZES.find(f => parseInt(f.size, 10) === px);
            const fsLabel = $('#diaryFontSizeLabel');
            if (fsLabel) fsLabel.textContent = matchedSize ? matchedSize.label : `${px}px`;

            const fgHex = rgbToHexDiary(cs.color);
            if (fgHex && fgHex !== 'transparent') {
                const bar = $('#diaryForeColorBar');
                if (bar) bar.style.background = fgHex;
                const customFg = $('#diaryForeColorCustom');
                if (customFg && document.activeElement !== customFg) customFg.value = fgHex;
            }
            const bgHex = rgbToHexDiary(cs.backgroundColor);
            if (bgHex && bgHex !== 'transparent' && bgHex !== '#ffffff') {
                const bar = $('#diaryBgColorBar');
                if (bar) bar.style.background = bgHex;
            }
        }
    };

    const applyFontSize = (sizeStr) => {
        restoreSelection();
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return;
        const range = sel.getRangeAt(0);
        if (!isRangeInsideEditor(range)) return;

        if (range.collapsed) {
            const span = document.createElement('span');
            span.style.fontSize = sizeStr;
            const zw = document.createTextNode('\u200B');
            span.appendChild(zw);
            range.insertNode(span);
            const newRange = document.createRange();
            newRange.setStart(zw, 1);
            newRange.collapse(true);
            sel.removeAllRanges();
            sel.addRange(newRange);
        } else {
            document.execCommand('styleWithCSS', false, false);
            document.execCommand('fontSize', false, '7');
            const fonts = Array.from(editorEl.querySelectorAll('font[size="7"]'));
            const created = [];
            fonts.forEach(fontEl => {
                const span = document.createElement('span');
                span.style.fontSize = sizeStr;
                while (fontEl.firstChild) {
                    const ch = fontEl.firstChild;
                    if (ch.nodeType === Node.ELEMENT_NODE && ch.style && ch.style.fontSize) {
                        ch.style.removeProperty('font-size');
                    }
                    span.appendChild(ch);
                }
                fontEl.parentNode.replaceChild(span, fontEl);
                created.push(span);
            });
            if (created.length) {
                const newRange = document.createRange();
                newRange.setStartBefore(created[0]);
                newRange.setEndAfter(created[created.length - 1]);
                sel.removeAllRanges();
                sel.addRange(newRange);
            }
        }
        saveSelection();
        updateCounter();
        syncToolbarState();
    };

    const applyForeColor = (color) => {
        restoreSelection();
        const val = color === 'default' ? '#374151' : color;
        document.execCommand('styleWithCSS', false, true);
        document.execCommand('foreColor', false, val);
        const bar = $('#diaryForeColorBar');
        if (bar) bar.style.background = val;
        const customFg = $('#diaryForeColorCustom');
        if (customFg && /^#[0-9a-f]{6}$/i.test(val) && document.activeElement !== customFg) {
            customFg.value = val;
        }
        saveSelection();
        syncToolbarState();
    };

    const applyBgColor = (color) => {
        restoreSelection();
        document.execCommand('styleWithCSS', false, true);
        const ok = document.execCommand('hiliteColor', false, color);
        if (!ok) {
            try { document.execCommand('backColor', false, color); } catch (_) {}
        }
        const bar = $('#diaryBgColorBar');
        if (bar) bar.style.background = color === 'transparent' ? '#ffffff' : color;
        saveSelection();
        syncToolbarState();
    };

    // 阻止工具栏按钮抢走正文选区（排除 color input 及其 label 自身）
    $('#diaryEditorToolbar').addEventListener('mousedown', (e) => {
        if (e.target.tagName === 'INPUT' || e.target.closest('label')) {
            saveSelection();
            return;
        }
        e.preventDefault();
    });

    // 基础 execCommand 按钮
    $$('#diaryEditorToolbar [data-cmd]').forEach(btn => {
        btn.onclick = () => {
            closeAllToolbarMenus();
            restoreSelection();
            const cmd = btn.dataset.cmd;
            document.execCommand('styleWithCSS', false, false);
            document.execCommand(cmd, false, null);
            saveSelection();
            updateCounter();
            syncToolbarState();
        };
    });

    // 引用块切换
    $('#diaryQuoteBtn').onclick = () => {
        closeAllToolbarMenus();
        restoreSelection();
        const sel = window.getSelection();
        let node = sel && sel.anchorNode;
        if (node && node.nodeType === Node.TEXT_NODE) node = node.parentElement;
        const inQuote = !!(node && editorEl.contains(node) && node.closest('blockquote'));
        document.execCommand('formatBlock', false, inQuote ? 'div' : 'blockquote');
        saveSelection();
        updateCounter();
        syncToolbarState();
    };

    // 清除格式
    $('#diaryClearFmtBtn').onclick = () => {
        closeAllToolbarMenus();
        restoreSelection();
        document.execCommand('removeFormat', false, null);
        // 同时清理选区可能残留的块级引用/标题与内联字号
        const sel = window.getSelection();
        let node = sel && sel.anchorNode;
        if (node && node.nodeType === Node.TEXT_NODE) node = node.parentElement;
        if (node && editorEl.contains(node) && node.closest('blockquote, h1, h2, h3, h4')) {
            document.execCommand('formatBlock', false, 'div');
        }
        if (sel && sel.rangeCount > 0 && !sel.getRangeAt(0).collapsed) {
            const range = sel.getRangeAt(0);
            const spans = Array.from(editorEl.querySelectorAll('span[style]'));
            spans.forEach(sp => {
                if (range.intersectsNode(sp)) {
                    sp.removeAttribute('style');
                }
            });
        }
        saveSelection();
        updateCounter();
        syncToolbarState();
    };

    // 字体大小菜单
    $('#diaryFontSizeBtn').onclick = (e) => {
        e.stopPropagation();
        saveSelection();
        const menu = $('#diaryFontSizeMenu');
        const willOpen = menu.classList.contains('hidden');
        closeAllToolbarMenus();
        if (willOpen) menu.classList.remove('hidden');
    };
    $$('#diaryFontSizeMenu [data-font-size]').forEach(btn => {
        btn.onclick = (e) => {
            e.stopPropagation();
            closeAllToolbarMenus();
            applyFontSize(btn.dataset.fontSize);
        };
    });

    // 字体颜色菜单
    $('#diaryForeColorBtn').onclick = (e) => {
        e.stopPropagation();
        saveSelection();
        const menu = $('#diaryForeColorMenu');
        const willOpen = menu.classList.contains('hidden');
        closeAllToolbarMenus();
        if (willOpen) menu.classList.remove('hidden');
    };
    $$('#diaryForeColorMenu [data-fore-color]').forEach(btn => {
        btn.onclick = (e) => {
            e.stopPropagation();
            closeAllToolbarMenus();
            applyForeColor(btn.dataset.foreColor);
        };
    });
    $('#diaryForeColorCustom').addEventListener('input', (e) => {
        applyForeColor(e.target.value);
    });
    $('#diaryForeColorCustom').addEventListener('change', (e) => {
        applyForeColor(e.target.value);
        closeAllToolbarMenus();
    });

    // 背景高亮菜单
    $('#diaryBgColorBtn').onclick = (e) => {
        e.stopPropagation();
        saveSelection();
        const menu = $('#diaryBgColorMenu');
        const willOpen = menu.classList.contains('hidden');
        closeAllToolbarMenus();
        if (willOpen) menu.classList.remove('hidden');
    };
    $$('#diaryBgColorMenu [data-bg-color]').forEach(btn => {
        btn.onclick = (e) => {
            e.stopPropagation();
            closeAllToolbarMenus();
            applyBgColor(btn.dataset.bgColor);
        };
    });
    $('#diaryBgColorCustom').addEventListener('input', (e) => {
        applyBgColor(e.target.value);
    });
    $('#diaryBgColorCustom').addEventListener('change', (e) => {
        applyBgColor(e.target.value);
        closeAllToolbarMenus();
    });

    _diaryEditorDocClickHandler = (e) => {
        if (!e.target.closest('#diaryFontSizeWrap, #diaryForeColorWrap, #diaryBgColorWrap')) {
            closeAllToolbarMenus();
        }
    };
    document.addEventListener('click', _diaryEditorDocClickHandler);

    _diaryEditorSelectionHandler = () => syncToolbarState();
    document.addEventListener('selectionchange', _diaryEditorSelectionHandler);

    $('#diaryTitleInput').addEventListener('input', updateCounter);
    editorEl.addEventListener('input', () => { updateCounter(); syncToolbarState(); });
    editorEl.addEventListener('keyup', syncToolbarState);
    editorEl.addEventListener('mouseup', syncToolbarState);
    editorEl.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'x') {
            e.preventDefault();
            document.execCommand('strikeThrough', false, null);
            syncToolbarState();
        } else if (e.key === 'Escape') {
            closeAllToolbarMenus();
        }
    });

    // 编辑器内部复制时标记来源，便于粘贴时保留富文本；外部粘贴则转为干净纯文本
    editorEl.addEventListener('copy', (e) => {
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
        const container = document.createElement('div');
        container.appendChild(sel.getRangeAt(0).cloneContents());
        e.clipboardData.setData('text/plain', sel.toString());
        e.clipboardData.setData('text/html', sanitizeDiaryHtml(container.innerHTML));
        e.clipboardData.setData('application/x-diary-rich', '1');
        e.preventDefault();
    });

    updateCounter();

    $('#diaryFetchWeatherBtn').onclick = async () => {
        const btn = $('#diaryFetchWeatherBtn');
        btn.textContent = '获取中...';
        try {
            const w = await api('GET', '/api/weather');
            const text = diaryWeatherFromApi(w);
            if (text) {
                $('#diaryWeatherInput').value = text;
                state.weather = text;
            } else {
                alert('未能获取到天气数据');
            }
        } catch (err) {
            alert('获取天气失败：' + err.message);
        } finally {
            btn.textContent = '自动获取当前天气';
        }
    };

    const addCustomTag = () => {
        const inp = $('#diaryNewTagInput');
        const name = inp.value.trim();
        if (!name) return;
        if (!availableTags.some(t => t.name === name)) {
            availableTags.push({ name, icon: '🏷️', color: '#10b981' });
        }
        if (!state.tags.includes(name)) state.tags.push(name);
        inp.value = '';
        renderTagPicker();
    };
    $('#diaryAddTagBtn').onclick = addCustomTag;
    $('#diaryNewTagInput').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); addCustomTag(); }
    });

    $('#diaryFileInput').addEventListener('change', (e) => {
        handleUploadFiles(e.target.files);
        e.target.value = '';
    });
    $('#diaryAddAttBtn').onclick = () => $('#diaryAttFileInput').click();
    $('#diaryAttFileInput').addEventListener('change', (e) => {
        handleUploadAttachments(e.target.files);
        e.target.value = '';
    });

    // 支持粘贴上传图片 & 干净文本/内部富文本粘贴
    editorEl.addEventListener('paste', (e) => {
        const cd = e.clipboardData;
        if (!cd) return;
        const items = cd.items;
        const files = [];
        if (items) {
            for (const it of items) {
                if (it.kind === 'file' && it.type.startsWith('image/')) {
                    const f = it.getAsFile();
                    if (f) files.push(f);
                }
            }
        }
        if (files.length) {
            e.preventDefault();
            handleUploadFiles(files);
            return;
        }
        e.preventDefault();
        if (cd.getData('application/x-diary-rich') === '1') {
            const clean = sanitizeDiaryHtml(cd.getData('text/html'));
            if (clean) {
                document.execCommand('insertHTML', false, clean);
                updateCounter();
                return;
            }
        }
        const plain = cd.getData('text/plain');
        if (plain) {
            document.execCommand('insertText', false, plain);
            updateCounter();
        }
    });
    const gridWrap = $('#diaryImageGrid');
    gridWrap.addEventListener('dragover', (e) => { e.preventDefault(); gridWrap.classList.add('ring-2', 'ring-emerald-300', 'rounded-xl'); });
    gridWrap.addEventListener('dragleave', () => { gridWrap.classList.remove('ring-2', 'ring-emerald-300', 'rounded-xl'); });
    gridWrap.addEventListener('drop', (e) => {
        e.preventDefault();
        gridWrap.classList.remove('ring-2', 'ring-emerald-300', 'rounded-xl');
        if (e.dataTransfer && e.dataTransfer.files) handleUploadFiles(e.dataTransfer.files);
    });

    let saving = false;
    const doSave = async () => {
        if (saving) return;
        const plainContent = extractDiaryPlainText(editorEl);
        const sanitizedHtml = sanitizeDiaryHtml(editorEl.innerHTML);
        const richHtml = hasDiaryRichFormatting(sanitizedHtml) ? sanitizedHtml : '';
        const payload = {
            diary_date: $('#diaryDateInput').value || diaryTodayStr(),
            title: $('#diaryTitleInput').value.trim(),
            content: plainContent,
            content_html: richHtml,
            mood: state.mood,
            weather: $('#diaryWeatherInput').value.trim(),
            location: $('#diaryLocationInput').value.trim(),
            tags: state.tags,
            images: state.images,
            attachments: state.attachments,
            is_favorite: $('#diaryFavCheck').checked,
            is_pinned: $('#diaryPinCheck').checked,
        };
        if (!payload.title && !payload.content.trim() && !payload.content_html && !payload.images.length && !payload.attachments.length) {
            alert('标题、正文、配图或附件至少填写一项');
            return;
        }
        saving = true;
        const b1 = $('#diarySaveBtn');
        const b2 = $('#diarySaveBtnBottom');
        if (b1) b1.textContent = '保存中...';
        if (b2) b2.textContent = '保存中...';
        try {
            const saved = isEdit
                ? await api('PUT', `/api/diary/entries/${id}`, payload)
                : await api('POST', '/api/diary/entries', payload);
            invalidateDiaryDashboardCache();
            cleanupDiaryEditorShortcuts();
            location.hash = `#/diary/detail/${saved.id}`;
        } catch (err) {
            alert('保存失败：' + err.message);
            if (b1) b1.textContent = '💾 保存日记';
            if (b2) b2.textContent = '💾 保存日记';
        } finally {
            saving = false;
        }
    };

    $('#diarySaveBtn').onclick = doSave;
    $('#diarySaveBtnBottom').onclick = doSave;

    _diaryEditorKeyHandler = (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            doSave();
        }
    };
    window.addEventListener('keydown', _diaryEditorKeyHandler);
}

// ========== 3. 日记详情页 (#/diary/detail/:id) ==========
async function renderDiaryDetail(id) {
    cleanupDiaryEditorShortcuts();
    const view = $('#view');
    const [entry, allEntries, tags] = await Promise.all([
        api('GET', `/api/diary/entries/${id}`),
        api('GET', '/api/diary/entries').catch(() => []),
        api('GET', '/api/diary/tags').catch(() => []),
    ]);

    const tagMap = Object.fromEntries((tags || []).map(t => [t.name, t]));
    const mood = diaryMoodMeta(entry.mood);
    const dt = (entry.diary_date || '').slice(0, 10);
    const wd = diaryWeekday(dt);

    const idx = (allEntries || []).findIndex(x => String(x.id) === String(entry.id));
    const prevEntry = idx > 0 ? allEntries[idx - 1] : null;
    const nextEntry = idx >= 0 && idx < allEntries.length - 1 ? allEntries[idx + 1] : null;

    const prevHash = window.__routePrevHash || '';
    const backHref = prevHash.startsWith('/home') ? '#/home'
        : prevHash.startsWith('/diary/calendar') ? '#/diary/calendar'
        : prevHash.startsWith('/diary/stats') ? '#/diary/stats'
        : '#/diary';
    const backText = prevHash.startsWith('/home') ? '← 返回仪表盘'
        : prevHash.startsWith('/diary/calendar') ? '← 返回日记日历'
        : prevHash.startsWith('/diary/stats') ? '← 返回日记统计'
        : '← 返回日记列表';

    view.innerHTML = `
    <div class="max-w-4xl mx-auto">
        <div class="flex flex-wrap items-center justify-between gap-3 mb-5">
            <a href="${backHref}" class="px-3 py-1.5 text-sm text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50">${backText}</a>
            <div class="flex items-center gap-2">
                <button id="detailPinBtn" class="px-3 py-1.5 text-sm rounded-lg border ${entry.is_pinned ? 'bg-emerald-50 border-emerald-300 text-emerald-700' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'}">
                    ${entry.is_pinned ? '📌 已置顶' : '📌 置顶'}
                </button>
                <button id="detailFavBtn" class="px-3 py-1.5 text-sm rounded-lg border ${entry.is_favorite ? 'bg-amber-50 border-amber-300 text-amber-600' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'}">
                    ${entry.is_favorite ? '★ 已收藏' : '☆ 收藏'}
                </button>
                <a href="#/diary/edit/${entry.id}" class="px-3.5 py-1.5 text-sm bg-blue-500 text-white rounded-lg hover:bg-blue-600">✏️ 编辑</a>
                <button id="detailDelBtn" class="px-3 py-1.5 text-sm text-red-600 bg-white border border-red-200 rounded-lg hover:bg-red-50">删除</button>
            </div>
        </div>

        <article class="bg-white rounded-2xl border border-gray-100 p-6 md:p-8 shadow-sm">
            <!-- 日期与元信息 -->
            <div class="flex flex-wrap items-center gap-2 text-xs text-gray-500 mb-3">
                <span class="font-semibold text-gray-700 text-sm">📅 ${escDiary(dt)} ${escDiary(wd)}</span>
                ${mood ? `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border ${mood.badge}">${mood.icon} ${escDiary(mood.label)}</span>` : ''}
                ${entry.weather ? `<span class="inline-flex items-center px-2.5 py-0.5 rounded-full bg-sky-50 text-sky-700 border border-sky-100">${escDiary(entry.weather)}</span>` : ''}
                ${entry.location ? `<span class="inline-flex items-center gap-0.5 text-gray-500">📍 ${escDiary(entry.location)}</span>` : ''}
            </div>

            ${entry.title ? `<h1 class="text-2xl font-bold text-gray-900 mb-4 leading-snug">${escDiary(entry.title)}</h1>` : ''}

            ${entry.content_html
                ? `<div class="diary-rich-content">${sanitizeDiaryHtml(entry.content_html)}</div>`
                : (entry.content ? `<div class="diary-rich-content whitespace-pre-wrap">${escDiary(entry.content)}</div>` : '')}

            ${(entry.images && entry.images.length) ? `
            <div class="mt-6 pt-5 border-t border-gray-100">
                <div class="text-xs text-gray-400 mb-3">🖼️ 配图（${entry.images.length} 张，点击查看大图）</div>
                <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                    ${entry.images.map((p, i) => `
                        <div class="aspect-square rounded-xl overflow-hidden border border-gray-100 bg-gray-50 cursor-zoom-in group" data-detail-img="${i}">
                            <img src="${escDiary(mediaUrl(p))}" class="w-full h-full object-cover group-hover:scale-105 transition" loading="lazy">
                        </div>
                    `).join('')}
                </div>
            </div>` : ''}

            ${(entry.attachments && entry.attachments.length) ? `
            <div class="mt-6 pt-5 border-t border-gray-100">
                <div class="text-xs text-gray-400 mb-3">📎 附件与录音（${entry.attachments.length} 个）</div>
                <div class="space-y-2.5">
                    ${entry.attachments.map(att => {
                        const isAudio = isDiaryAudioAtt(att);
                        const url = mediaUrl(att.path);
                        if (isAudio) {
                            return `
                            <div class="p-3.5 rounded-xl bg-indigo-50/40 border border-indigo-100 space-y-2">
                                <div class="flex items-center justify-between gap-2">
                                    <div class="flex items-center gap-2 min-w-0">
                                        <span class="text-base shrink-0">🎙️</span>
                                        <span class="text-sm font-medium text-gray-800 truncate">${escDiary(att.name || att.path)}</span>
                                        ${att.size ? `<span class="text-xs text-gray-400 shrink-0">${escDiary(fmtDiarySize(att.size))}</span>` : ''}
                                    </div>
                                    <a href="${escDiary(url)}" download="${escDiary(att.name || '')}" class="text-xs text-indigo-600 hover:underline shrink-0">⬇️ 下载</a>
                                </div>
                                <audio controls preload="metadata" src="${escDiary(url)}" class="w-full h-9"></audio>
                            </div>`;
                        }
                        return `
                        <div class="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-gray-50 border border-gray-100 hover:border-emerald-200 transition">
                            <div class="flex items-center gap-2.5 min-w-0">
                                <span class="text-lg shrink-0">📄</span>
                                <div class="min-w-0">
                                    <div class="text-sm font-medium text-gray-800 truncate">${escDiary(att.name || att.path)}</div>
                                    ${att.size ? `<div class="text-[11px] text-gray-400">${escDiary(fmtDiarySize(att.size))}</div>` : ''}
                                </div>
                            </div>
                            <a href="${escDiary(url)}" download="${escDiary(att.name || '')}" target="_blank" class="px-3 py-1.5 text-xs bg-white border border-gray-200 text-gray-700 hover:border-emerald-300 hover:text-emerald-700 rounded-lg shrink-0">打开 / 下载</a>
                        </div>`;
                    }).join('')}
                </div>
            </div>` : ''}

            ${(entry.tags && entry.tags.length) ? `
            <div class="mt-6 flex items-center gap-2 flex-wrap">
                ${entry.tags.map(tName => {
                    const tm = tagMap[tName];
                    return `<a href="#/diary?tag=${encodeURIComponent(tName)}" class="text-xs px-3 py-1 rounded-full bg-gray-100 hover:bg-emerald-50 hover:text-emerald-700 text-gray-600 transition">${escDiary(tm?.icon || '🏷️')} ${escDiary(tName)}</a>`;
                }).join('')}
            </div>` : ''}

            <div class="mt-6 pt-4 border-t border-gray-100 flex flex-wrap items-center justify-between text-xs text-gray-400 gap-2">
                <span>字数：${entry.word_count || 0} 字</span>
                <span>创建于 ${fmtTime(entry.created_at)} · 更新于 ${fmtTime(entry.updated_at)}</span>
            </div>
        </article>

        <!-- 上一篇 / 下一篇 -->
        <div class="grid grid-cols-2 gap-3 mt-4">
            <div>
                ${prevEntry ? `<a href="#/diary/detail/${prevEntry.id}" class="block bg-white rounded-xl border border-gray-100 p-3.5 hover:border-emerald-200 transition">
                    <div class="text-[11px] text-gray-400">← 上一篇 · ${escDiary(prevEntry.diary_date)}</div>
                    <div class="text-sm font-medium text-gray-700 truncate mt-0.5">${escDiary(prevEntry.title || prevEntry.content.slice(0, 28) || '无题日记')}</div>
                </a>` : ''}
            </div>
            <div>
                ${nextEntry ? `<a href="#/diary/detail/${nextEntry.id}" class="block bg-white rounded-xl border border-gray-100 p-3.5 hover:border-emerald-200 transition text-right">
                    <div class="text-[11px] text-gray-400">${escDiary(nextEntry.diary_date)} · 下一篇 →</div>
                    <div class="text-sm font-medium text-gray-700 truncate mt-0.5">${escDiary(nextEntry.title || nextEntry.content.slice(0, 28) || '无题日记')}</div>
                </a>` : ''}
            </div>
        </div>
    </div>`;

    $$('[data-detail-img]').forEach(el => {
        el.onclick = () => openDiaryLightbox(entry.images, parseInt(el.dataset.detailImg) || 0);
    });

    $('#detailFavBtn').onclick = async () => {
        try {
            await api('PATCH', `/api/diary/entries/${entry.id}`, { is_favorite: !entry.is_favorite });
            invalidateDiaryDashboardCache();
            renderDiaryDetail(id);
        } catch (err) { alert('操作失败：' + err.message); }
    };
    $('#detailPinBtn').onclick = async () => {
        try {
            await api('PATCH', `/api/diary/entries/${entry.id}`, { is_pinned: !entry.is_pinned });
            renderDiaryDetail(id);
        } catch (err) { alert('操作失败：' + err.message); }
    };
    $('#detailDelBtn').onclick = async () => {
        const ok = typeof confirmDialog === 'function'
            ? await confirmDialog('确定删除这篇日记吗？删除后无法恢复。', '删除', true)
            : confirm('确定删除这篇日记吗？删除后无法恢复。');
        if (!ok) return;
        try {
            await api('DELETE', `/api/diary/entries/${entry.id}`);
            invalidateDiaryDashboardCache();
            location.hash = '#/diary';
        } catch (err) { alert('删除失败：' + err.message); }
    };
}

// ========== 4. 日记日历页 (#/diary/calendar) ==========
async function renderDiaryCalendar() {
    cleanupDiaryEditorShortcuts();
    const view = $('#view');
    const allEntries = await api('GET', '/api/diary/entries').catch(() => []);

    const byDate = {};
    (allEntries || []).forEach(e => {
        const d = (e.diary_date || '').slice(0, 10);
        if (!d) return;
        if (!byDate[d]) byDate[d] = [];
        byDate[d].push(e);
    });

    const todayStr = diaryTodayStr();
    if (!_diarySelectedDate) _diarySelectedDate = todayStr;

    const draw = () => {
        const now = new Date();
        const base = new Date(now.getFullYear(), now.getMonth() + _diaryCalOffset, 1);
        const y = base.getFullYear();
        const m = base.getMonth();
        const ym = `${y}-${String(m + 1).padStart(2, '0')}`;
        const firstDay = new Date(y, m, 1).getDay(); // 0=Sun..6=Sat
        const startOffset = (firstDay + 6) % 7; // Mon=0..Sun=6
        const daysInMonth = new Date(y, m + 1, 0).getDate();

        const monthEntries = (allEntries || []).filter(e => (e.diary_date || '').startsWith(ym));
        const monthDays = new Set(monthEntries.map(e => (e.diary_date || '').slice(0, 10))).size;
        const monthWords = monthEntries.reduce((s, e) => s + (e.word_count || 0), 0);

        const cells = [];
        for (let i = 0; i < startOffset; i++) {
            cells.push(`<div class="h-20 rounded-xl bg-gray-50/40"></div>`);
        }
        for (let d = 1; d <= daysInMonth; d++) {
            const ds = `${ym}-${String(d).padStart(2, '0')}`;
            const list = byDate[ds] || [];
            const isToday = ds === todayStr;
            const isSelected = ds === _diarySelectedDate;
            const moods = list.map(e => diaryMoodMeta(e.mood)?.icon).filter(Boolean).slice(0, 2).join('');
            cells.push(`
            <button type="button" data-cal-date="${ds}"
                class="h-20 p-2 rounded-xl border text-left flex flex-col justify-between transition
                ${isSelected ? 'border-emerald-400 bg-emerald-50/70 ring-2 ring-emerald-200' : list.length ? 'border-emerald-100 bg-white hover:border-emerald-300' : 'border-gray-100 bg-white hover:bg-gray-50'}">
                <div class="flex items-center justify-between w-full">
                    <span class="text-xs font-semibold ${isToday ? 'px-1.5 py-0.5 rounded-full bg-emerald-500 text-white' : 'text-gray-700'}">${d}</span>
                    ${list.length ? `<span class="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-700 font-medium">${list.length}</span>` : ''}
                </div>
                <div class="flex items-center justify-between w-full">
                    <span class="text-base leading-none">${moods || (list.length ? '📝' : '')}</span>
                    ${list.some(x => x.is_favorite) ? '<span class="text-xs text-amber-400">★</span>' : ''}
                </div>
            </button>`);
        }

        const selList = byDate[_diarySelectedDate] || [];

        view.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-4 mb-5">
            <div>
                <h1 class="text-2xl font-bold text-gray-800">📅 日记日历</h1>
                <p class="text-sm text-gray-400 mt-1">${y}年${m + 1}月 · 记录 ${monthDays} 天 · 共 ${monthEntries.length} 篇 · ${monthWords.toLocaleString()} 字</p>
            </div>
            <div class="flex items-center gap-2">
                <button id="diaryCalPrev" class="px-3 py-1.5 text-sm bg-white border border-gray-200 rounded-lg hover:bg-gray-50">‹ 上月</button>
                <button id="diaryCalToday" class="px-3 py-1.5 text-sm bg-white border border-gray-200 rounded-lg hover:bg-gray-50">今天</button>
                <button id="diaryCalNext" class="px-3 py-1.5 text-sm bg-white border border-gray-200 rounded-lg hover:bg-gray-50">下月 ›</button>
                <a href="#/diary/new?date=${encodeURIComponent(_diarySelectedDate)}&from=calendar" class="px-4 py-1.5 bg-emerald-500 text-white rounded-lg hover:bg-emerald-600 text-sm font-medium">+ 写日记</a>
            </div>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-3 gap-5">
            <div class="lg:col-span-2 bg-white rounded-2xl border border-gray-100 p-5">
                <div class="grid grid-cols-7 gap-2 mb-2 text-center text-xs font-medium text-gray-400">
                    <div>周一</div><div>周二</div><div>周三</div><div>周四</div><div>周五</div><div class="text-amber-500">周六</div><div class="text-amber-500">周日</div>
                </div>
                <div class="grid grid-cols-7 gap-2">
                    ${cells.join('')}
                </div>
            </div>

            <div class="bg-white rounded-2xl border border-gray-100 p-5 flex flex-col">
                <div class="flex items-center justify-between pb-3 border-b border-gray-100 mb-3">
                    <div>
                        <div class="font-bold text-gray-800">${escDiary(_diarySelectedDate)}</div>
                        <div class="text-xs text-gray-400">${escDiary(diaryWeekday(_diarySelectedDate))} · ${selList.length} 篇日记</div>
                    </div>
                    <a href="#/diary/new?date=${encodeURIComponent(_diarySelectedDate)}&from=calendar" class="px-3 py-1.5 text-xs bg-emerald-50 text-emerald-700 hover:bg-emerald-100 rounded-lg font-medium">+ 写这一天</a>
                </div>

                ${selList.length === 0 ? `
                <div class="flex-1 flex flex-col items-center justify-center py-12 text-center">
                    <div class="text-4xl mb-2">📝</div>
                    <div class="text-sm text-gray-500 mb-3">这一天还没有日记</div>
                    <a href="#/diary/new?date=${encodeURIComponent(_diarySelectedDate)}&from=calendar" class="px-4 py-2 text-xs bg-emerald-500 text-white rounded-lg hover:bg-emerald-600">补写这一天</a>
                </div>` : `
                <div class="space-y-3 overflow-y-auto max-h-[520px]">
                    ${selList.map(e => {
                        const mood = diaryMoodMeta(e.mood);
                        const title = e.title || (e.content || '').split('\n')[0].slice(0, 28) || '无题日记';
                        return `
                        <a href="#/diary/detail/${e.id}" class="block p-3.5 rounded-xl border border-gray-100 hover:border-emerald-200 hover:bg-emerald-50/20 transition">
                            <div class="flex items-center justify-between gap-2">
                                <span class="font-medium text-sm text-gray-800 truncate">${escDiary(title)}</span>
                                <span class="text-base shrink-0">${mood ? mood.icon : '📝'}</span>
                            </div>
                            ${e.content ? `<p class="text-xs text-gray-500 mt-1.5 line-clamp-3 leading-relaxed">${escDiary(e.content)}</p>` : ''}
                            <div class="flex items-center gap-2 mt-2 text-[11px] text-gray-400">
                                ${e.weather ? `<span>${escDiary(e.weather)}</span>` : ''}
                                <span>${e.word_count || 0} 字</span>
                                ${e.images && e.images.length ? `<span>🖼️ ${e.images.length}</span>` : ''}
                            </div>
                        </a>`;
                    }).join('')}
                </div>`}
            </div>
        </div>`;

        $('#diaryCalPrev').onclick = () => { _diaryCalOffset--; draw(); };
        $('#diaryCalNext').onclick = () => { _diaryCalOffset++; draw(); };
        $('#diaryCalToday').onclick = () => { _diaryCalOffset = 0; _diarySelectedDate = diaryTodayStr(); draw(); };
        $$('[data-cal-date]').forEach(btn => {
            btn.onclick = () => { _diarySelectedDate = btn.dataset.calDate; draw(); };
        });
    };

    draw();
}

// ========== 5. 标签管理页 (#/diary/tags) ==========
async function renderDiaryTags() {
    cleanupDiaryEditorShortcuts();
    const view = $('#view');
    const tags = await api('GET', '/api/diary/tags').catch(() => []);

    const showTagModal = (tag = null) => {
        const root = $('#modalRoot');
        let pickedColor = tag?.color || DIARY_TAG_COLORS[0];
        let pickedIcon = tag?.icon || '🏷️';

        root.innerHTML = `
        <div id="diaryTagModal" class="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
            <div class="bg-white rounded-2xl shadow-2xl w-[420px] max-w-[94vw] overflow-hidden" onclick="event.stopPropagation()">
                <div class="px-5 py-4 border-b border-gray-100 font-semibold text-gray-800">${tag ? '编辑标签' : '新建日记标签'}</div>
                <div class="p-5 space-y-4">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1">标签名称</label>
                        <input id="dtName" type="text" maxlength="20" value="${escDiary(tag?.name || '')}" placeholder="如：灵感 / 家庭 / 复盘"
                            class="w-full px-3 py-2 text-sm border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-200">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1.5">选择图标</label>
                        <div id="dtIcons" class="flex flex-wrap gap-1.5">
                            ${DIARY_TAG_ICONS.map(ic => `<button type="button" data-ic="${ic}" class="w-9 h-9 rounded-lg border text-lg flex items-center justify-center ${ic === pickedIcon ? 'border-emerald-400 bg-emerald-50' : 'border-gray-100 hover:bg-gray-50'}">${ic}</button>`).join('')}
                        </div>
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1.5">标签颜色</label>
                        <div id="dtColors" class="flex flex-wrap gap-2">
                            ${DIARY_TAG_COLORS.map(c => `<button type="button" data-col="${c}" class="w-7 h-7 rounded-full border-2 ${c === pickedColor ? 'border-gray-800 scale-110' : 'border-transparent'}" style="background:${c}"></button>`).join('')}
                        </div>
                    </div>
                </div>
                <div class="px-5 py-3.5 border-t border-gray-100 flex justify-end gap-2">
                    <button id="dtCancel" class="px-4 py-2 text-sm text-gray-600 border border-gray-200 rounded-xl hover:bg-gray-50">取消</button>
                    <button id="dtSave" class="px-4 py-2 text-sm bg-emerald-500 text-white rounded-xl hover:bg-emerald-600">保存</button>
                </div>
            </div>
        </div>`;

        const close = () => { root.innerHTML = ''; };
        $('#diaryTagModal').onclick = (e) => { if (e.target.id === 'diaryTagModal') close(); };
        $('#dtCancel').onclick = close;
        $$('#dtIcons [data-ic]').forEach(b => {
            b.onclick = () => {
                pickedIcon = b.dataset.ic;
                $$('#dtIcons [data-ic]').forEach(x => x.className = 'w-9 h-9 rounded-lg border text-lg flex items-center justify-center ' + (x.dataset.ic === pickedIcon ? 'border-emerald-400 bg-emerald-50' : 'border-gray-100 hover:bg-gray-50'));
            };
        });
        $$('#dtColors [data-col]').forEach(b => {
            b.onclick = () => {
                pickedColor = b.dataset.col;
                $$('#dtColors [data-col]').forEach(x => x.className = 'w-7 h-7 rounded-full border-2 ' + (x.dataset.col === pickedColor ? 'border-gray-800 scale-110' : 'border-transparent'));
            };
        });
        $('#dtSave').onclick = async () => {
            const name = $('#dtName').value.trim();
            if (!name) { alert('请填写标签名称'); return; }
            try {
                if (tag) await api('PUT', `/api/diary/tags/${tag.id}`, { name, icon: pickedIcon, color: pickedColor });
                else await api('POST', '/api/diary/tags', { name, icon: pickedIcon, color: pickedColor });
                close();
                renderDiaryTags();
            } catch (err) { alert('保存失败：' + err.message); }
        };
        setTimeout(() => $('#dtName')?.focus(), 30);
    };

    view.innerHTML = `
    <div class="flex items-center justify-between gap-4 mb-5">
        <div>
            <h1 class="text-2xl font-bold text-gray-800">🏷️ 日记标签管理</h1>
            <p class="text-sm text-gray-400 mt-1">共 ${tags.length} 个标签 · 点击标签可查看该标签下的所有日记</p>
        </div>
        <button id="diaryNewTagBtn" class="px-4 py-2 bg-emerald-500 text-white rounded-xl hover:bg-emerald-600 text-sm font-medium">+ 新建标签</button>
    </div>

    ${tags.length === 0 ? `
    <div class="bg-white rounded-2xl border border-gray-100 p-16 text-center">
        <div class="text-5xl mb-3">🏷️</div>
        <div class="text-gray-600 font-medium mb-2">还没有任何标签</div>
        <button id="diaryEmptyNewTag" class="px-4 py-2 bg-emerald-500 text-white rounded-xl text-sm">+ 创建第一个标签</button>
    </div>` : `
    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        ${tags.map(t => `
        <div class="bg-white rounded-2xl border border-gray-100 p-4 hover:shadow-sm hover:border-emerald-200 transition flex items-center justify-between gap-3">
            <a href="#/diary?tag=${encodeURIComponent(t.name)}" class="flex items-center gap-3 min-w-0 flex-1">
                <div class="w-11 h-11 rounded-xl flex items-center justify-center text-xl shrink-0" style="background:${escDiary(t.color || '#10b981')}18; color:${escDiary(t.color || '#10b981')}">
                    ${escDiary(t.icon || '🏷️')}
                </div>
                <div class="min-w-0">
                    <div class="font-semibold text-gray-800 truncate flex items-center gap-1.5">
                        <span class="w-2 h-2 rounded-full shrink-0" style="background:${escDiary(t.color || '#10b981')}"></span>
                        <span class="truncate">${escDiary(t.name)}</span>
                    </div>
                    <div class="text-xs text-gray-400 mt-0.5">${t.count || 0} 篇日记</div>
                </div>
            </a>
            <div class="flex items-center gap-1 shrink-0">
                <button data-edit-tag="${t.id}" class="px-2.5 py-1 text-xs text-gray-500 hover:text-blue-600 hover:bg-blue-50 rounded-lg">编辑</button>
                <button data-del-tag="${t.id}" class="px-2.5 py-1 text-xs text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg">删除</button>
            </div>
        </div>`).join('')}
    </div>`}`;

    $('#diaryNewTagBtn').onclick = () => showTagModal(null);
    $('#diaryEmptyNewTag')?.addEventListener('click', () => showTagModal(null));
    $$('[data-edit-tag]').forEach(btn => {
        btn.onclick = () => {
            const t = tags.find(x => String(x.id) === String(btn.dataset.editTag));
            if (t) showTagModal(t);
        };
    });
    $$('[data-del-tag]').forEach(btn => {
        btn.onclick = async () => {
            const t = tags.find(x => String(x.id) === String(btn.dataset.delTag));
            if (!t) return;
            const msg = t.count > 0
                ? `标签「${t.name}」已关联 ${t.count} 篇日记，删除后会同步从这些日记中移除该标签，确定删除吗？`
                : `确定删除标签「${t.name}」吗？`;
            const ok = typeof confirmDialog === 'function' ? await confirmDialog(msg, '删除', true) : confirm(msg);
            if (!ok) return;
            try {
                await api('DELETE', `/api/diary/tags/${t.id}`);
                renderDiaryTags();
            } catch (err) { alert('删除失败：' + err.message); }
        };
    });
}

// ========== 6. 日记统计页 (#/diary/stats) ==========
async function renderDiaryStats() {
    cleanupDiaryEditorShortcuts();
    const view = $('#view');
    const stats = await api('GET', '/api/diary/stats');

    const avgWords = stats.total_entries > 0 ? Math.round(stats.total_words / stats.total_entries) : 0;

    view.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-4 mb-5">
        <div>
            <h1 class="text-2xl font-bold text-gray-800">📊 日记统计</h1>
            <p class="text-sm text-gray-400 mt-1">写作习惯、心情轨迹与往年今日回忆</p>
        </div>
        <div class="flex items-center gap-2">
            <a href="/api/diary/export?format=json" class="px-3 py-2 text-xs text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50">⬇️ 导出 JSON</a>
            <a href="/api/diary/export?format=md" class="px-3 py-2 text-xs text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50">⬇️ 导出 Markdown</a>
            <a href="#/diary/new" class="px-4 py-2 bg-emerald-500 text-white rounded-lg hover:bg-emerald-600 text-sm font-medium">+ 写日记</a>
        </div>
    </div>

    <!-- KPI 卡片 -->
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-5">
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="text-xs text-gray-400">📝 累计日记</div>
            <div class="text-3xl font-bold text-gray-800 mt-1">${stats.total_entries || 0} <span class="text-sm font-normal text-gray-400">篇</span></div>
            <div class="text-xs text-emerald-600 mt-1">本月新增 ${stats.this_month_count || 0} 篇 · 收藏 ${stats.favorite_count || 0} 篇</div>
        </div>
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="text-xs text-gray-400">✍️ 累计字数</div>
            <div class="text-3xl font-bold text-gray-800 mt-1">${(stats.total_words || 0).toLocaleString()} <span class="text-sm font-normal text-gray-400">字</span></div>
            <div class="text-xs text-gray-400 mt-1">平均每篇 ${avgWords} 字 · 本月 ${(stats.this_month_words || 0).toLocaleString()} 字</div>
        </div>
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="text-xs text-gray-400">📅 记录天数</div>
            <div class="text-3xl font-bold text-gray-800 mt-1">${stats.active_days || 0} <span class="text-sm font-normal text-gray-400">天</span></div>
            <div class="text-xs text-gray-400 mt-1">留下足迹的每一天</div>
        </div>
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <div class="text-xs text-gray-400">🔥 连续记录</div>
            <div class="text-3xl font-bold text-emerald-600 mt-1">${stats.current_streak || 0} <span class="text-sm font-normal text-gray-400">天</span></div>
            <div class="text-xs text-gray-400 mt-1">历史最长连续 ${stats.longest_streak || 0} 天</div>
        </div>
    </div>

    <!-- 图表区 -->
    <div class="grid grid-cols-1 lg:grid-cols-3 gap-5 mb-5">
        <div class="lg:col-span-2 bg-white rounded-2xl border border-gray-100 p-5">
            <h2 class="font-semibold text-gray-800 mb-3">📈 近 12 个月写作趋势</h2>
            <div id="diaryTrendChart" class="w-full h-72"></div>
        </div>
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <h2 class="font-semibold text-gray-800 mb-3">💭 心情分布</h2>
            <div id="diaryMoodChart" class="w-full h-72"></div>
        </div>
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <h2 class="font-semibold text-gray-800 mb-3">🗓️ 星期写作分布</h2>
            <div id="diaryWeekdayChart" class="w-full h-60"></div>
        </div>
        <div class="bg-white rounded-2xl border border-gray-100 p-5">
            <h2 class="font-semibold text-gray-800 mb-3">🏷️ 常用标签 Top 10</h2>
            ${(stats.top_tags && stats.top_tags.length) ? `
            <div class="space-y-2.5">
                ${stats.top_tags.slice(0, 10).map(t => {
                    const max = stats.top_tags[0].count || 1;
                    const pct = Math.max(8, Math.round(t.count / max * 100));
                    return `
                    <a href="#/diary?tag=${encodeURIComponent(t.name)}" class="block group">
                        <div class="flex items-center justify-between text-xs mb-1">
                            <span class="text-gray-700 group-hover:text-emerald-600 font-medium"># ${escDiary(t.name)}</span>
                            <span class="text-gray-400">${t.count} 篇</span>
                        </div>
                        <div class="w-full h-2 bg-gray-100 rounded-full overflow-hidden">
                            <div class="h-full bg-emerald-400 rounded-full" style="width:${pct}%"></div>
                        </div>
                    </a>`;
                }).join('')}
            </div>` : '<div class="text-sm text-gray-400 py-14 text-center">暂无标签数据</div>'}
        </div>
    </div>

    ${(stats.on_this_day && stats.on_this_day.length) ? `
    <div class="mt-5 bg-white rounded-2xl border border-emerald-100 p-5">
        <h2 class="font-semibold text-gray-800 mb-3">🕰️ 往年今日的日记</h2>
        <div class="space-y-3">
            ${stats.on_this_day.map(e => `
            <a href="#/diary/detail/${e.id}" class="block p-4 rounded-xl bg-emerald-50/40 hover:bg-emerald-50 border border-emerald-100 transition">
                <div class="flex items-center justify-between text-xs text-gray-500 mb-1">
                    <span class="font-semibold text-emerald-700">${escDiary(e.diary_date)}</span>
                    <span>${diaryMoodLabel(e.mood)}</span>
                </div>
                <div class="font-medium text-gray-800 text-sm">${escDiary(e.title || e.content.slice(0, 40) || '无题日记')}</div>
                ${e.content ? `<p class="text-xs text-gray-600 mt-1 line-clamp-2">${escDiary(e.content)}</p>` : ''}
            </a>`).join('')}
        </div>
    </div>` : ''}`;

    // 渲染 ECharts
    if (typeof echarts !== 'undefined') {
        const trendData = stats.monthly_trend || [];
        const trendChart = echarts.init($('#diaryTrendChart'));
        trendChart.setOption({
            tooltip: { trigger: 'axis' },
            legend: { data: ['日记篇数', '字数'], bottom: 0, textStyle: { fontSize: 12 } },
            grid: { top: 24, left: 42, right: 48, bottom: 40 },
            xAxis: { type: 'category', data: trendData.map(x => x.month.slice(2)), axisLabel: { fontSize: 11 } },
            yAxis: [
                { type: 'value', name: '篇数', minInterval: 1, splitLine: { lineStyle: { color: '#f3f4f6' } } },
                { type: 'value', name: '字数', splitLine: { show: false } },
            ],
            series: [
                { name: '日记篇数', type: 'bar', data: trendData.map(x => x.count), itemStyle: { color: '#10b981', borderRadius: [4, 4, 0, 0] }, barMaxWidth: 26 },
                { name: '字数', type: 'line', yAxisIndex: 1, smooth: true, data: trendData.map(x => x.words), itemStyle: { color: '#3b82f6' } },
            ],
        });

        const moodData = DIARY_MOODS
            .map(m => ({ name: `${m.icon} ${m.label}`, value: (stats.mood_counts && stats.mood_counts[m.key]) || 0, itemStyle: { color: m.color } }))
            .filter(x => x.value > 0);
        const moodEl = $('#diaryMoodChart');
        if (moodData.length) {
            const moodChart = echarts.init(moodEl);
            moodChart.setOption({
                tooltip: { trigger: 'item', formatter: '{b}: {c} 篇 ({d}%)' },
                legend: { bottom: 0, textStyle: { fontSize: 11 } },
                series: [{
                    type: 'pie',
                    radius: ['42%', '70%'],
                    center: ['50%', '44%'],
                    label: { show: false },
                    data: moodData,
                }],
            });
        } else {
            moodEl.innerHTML = '<div class="h-full flex items-center justify-center text-sm text-gray-400">暂无心情数据</div>';
        }

        const wdChart = echarts.init($('#diaryWeekdayChart'));
        wdChart.setOption({
            tooltip: { trigger: 'axis' },
            grid: { top: 18, left: 36, right: 16, bottom: 28 },
            xAxis: { type: 'category', data: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] },
            yAxis: { type: 'value', minInterval: 1, splitLine: { lineStyle: { color: '#f3f4f6' } } },
            series: [{
                type: 'bar',
                data: stats.weekday_counts || [0, 0, 0, 0, 0, 0, 0],
                itemStyle: { color: '#34d399', borderRadius: [6, 6, 0, 0] },
                barMaxWidth: 32,
            }],
        });
    }
}

// ========== 💡 零碎想法（快速捕捉灵感与碎片念头） ==========
const _ideaState = {
    q: '',
    tag: '',
    pinnedOnly: false,
    archived: false,
    ideas: [],
    tags: [],
};

function fmtIdeaTime(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function parseIdeaTagsInput(str) {
    return String(str || '')
        .split(/[\s,，;；]+/)
        .map(s => s.replace(/^#+/, '').trim())
        .filter(Boolean);
}

async function renderDiaryIdeas() {
    cleanupDiaryEditorShortcuts();
    const view = $('#view');

    async function fetchIdeas() {
        const params = new URLSearchParams();
        if (_ideaState.q.trim()) params.set('q', _ideaState.q.trim());
        if (_ideaState.tag) params.set('tag', _ideaState.tag);
        if (_ideaState.pinnedOnly) params.set('pinned', '1');
        if (_ideaState.archived) params.set('archived', '1');
        const res = await api('GET', '/api/diary/ideas?' + params.toString());
        _ideaState.ideas = res.ideas || [];
        _ideaState.tags = res.tags || [];
    }

    function openEditIdeaModal(idea) {
        const root = $('#modalRoot');
        root.innerHTML = `
        <div class="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-4" id="ideaModalBg">
            <div class="bg-white rounded-2xl shadow-xl max-w-lg w-full p-5 border border-gray-100">
                <div class="flex items-center justify-between mb-3">
                    <h3 class="text-base font-bold text-gray-800">✏️ 编辑想法</h3>
                    <button type="button" id="ideaModalClose" class="text-gray-400 hover:text-gray-600 text-xl leading-none cursor-pointer">&times;</button>
                </div>
                <textarea id="ideaEditContent" rows="5" class="w-full px-3 py-2.5 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500">${escDiary(idea.content)}</textarea>
                <div class="mt-3">
                    <label class="block text-xs text-gray-500 mb-1">标签（空格或逗号分隔）</label>
                    <input id="ideaEditTags" type="text" value="${escDiary((idea.tags || []).join(' '))}" placeholder="如：灵感 产品 生活" class="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:border-emerald-500">
                </div>
                <div class="flex justify-end gap-2 mt-4 pt-3 border-t border-gray-100">
                    <button type="button" id="ideaEditCancel" class="px-4 py-1.5 text-sm text-gray-600 hover:bg-gray-100 rounded-lg cursor-pointer">取消</button>
                    <button type="button" id="ideaEditSave" class="px-4 py-1.5 text-sm bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-medium cursor-pointer">保存</button>
                </div>
            </div>
        </div>`;
        const close = () => { root.innerHTML = ''; };
        $('#ideaModalClose').onclick = close;
        $('#ideaEditCancel').onclick = close;
        $('#ideaModalBg').onclick = (e) => { if (e.target.id === 'ideaModalBg') close(); };
        $('#ideaEditSave').onclick = async () => {
            const content = ($('#ideaEditContent').value || '').trim();
            if (!content) return alert('内容不能为空');
            const tags = parseIdeaTagsInput($('#ideaEditTags').value);
            await api('PUT', '/api/diary/ideas/' + idea.id, { content, tags, has_tags: true });
            close();
            await fetchIdeas();
            draw();
        };
    }

    function draw() {
        const presetTags = ['灵感', '产品', '工作', '阅读', '生活', '待探索'];
        view.innerHTML = `
        <div class="space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h1 class="text-2xl font-bold text-gray-800 flex items-center gap-2"><span>💡</span><span>零碎想法</span></h1>
                    <p class="text-xs text-gray-400 mt-1">随时记下突发灵感与碎片念头，无需标题与格式（Ctrl + Enter 快速发送）</p>
                </div>
                <div class="flex items-center gap-2">
                    <button type="button" id="ideaArchiveToggle" class="px-3 py-1.5 rounded-xl text-xs border ${_ideaState.archived ? 'bg-amber-50 border-amber-200 text-amber-700 font-medium' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'} cursor-pointer">
                        ${_ideaState.archived ? '📦 查看进行中' : '📦 查看已归档'}
                    </button>
                    <a href="#/diary" class="px-3 py-1.5 rounded-xl text-xs border border-gray-200 bg-white text-gray-600 hover:bg-gray-50">📝 返回日记列表</a>
                </div>
            </div>

            <!-- 快速记录区 -->
            <div class="bg-white rounded-2xl shadow-sm border border-emerald-100 p-4 space-y-3">
                <textarea id="ideaQuickInput" rows="3" placeholder="此刻想到了什么？写下你的灵感、金句或点子..." class="w-full px-3.5 py-2.5 bg-gray-50 focus:bg-white border border-gray-200 rounded-xl text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-500 resize-y"></textarea>
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex flex-wrap items-center gap-2 flex-1 min-w-[220px]">
                        <input id="ideaQuickTags" type="text" placeholder="#标签（空格分隔，可选）" class="px-3 py-1.5 bg-gray-50 border border-gray-200 rounded-lg text-xs w-48 focus:bg-white focus:outline-none focus:border-emerald-500">
                        <div class="flex flex-wrap items-center gap-1">
                            ${presetTags.map(t => `<button type="button" data-preset-tag="${t}" class="idea-preset-tag px-2 py-0.5 rounded-full text-[11px] bg-gray-100 hover:bg-emerald-50 text-gray-600 hover:text-emerald-700 cursor-pointer">#${t}</button>`).join('')}
                        </div>
                    </div>
                    <button type="button" id="ideaSubmitBtn" class="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-medium shadow-sm cursor-pointer">
                        💡 记录想法
                    </button>
                </div>
            </div>

            <!-- 搜索与标签筛选 -->
            <div class="bg-white rounded-2xl shadow-sm border border-gray-100 p-4 space-y-2.5">
                <div class="flex flex-wrap items-center gap-2">
                    <div class="relative flex-1 min-w-[200px]">
                        <input id="ideaSearchInput" type="text" value="${escDiary(_ideaState.q)}" placeholder="搜索想法内容或标签..." class="w-full pl-8 pr-3 py-1.5 bg-gray-50 border border-gray-200 rounded-lg text-sm focus:bg-white focus:outline-none focus:border-emerald-500">
                        <span class="absolute left-2.5 top-1.5 text-gray-400 text-sm">🔍</span>
                    </div>
                    <button type="button" id="ideaPinFilter" class="chip ${_ideaState.pinnedOnly ? 'chip-active' : 'chip-normal'}">📌 只看置顶</button>
                    ${_ideaState.tag || _ideaState.q || _ideaState.pinnedOnly ? `<button type="button" id="ideaClearFilter" class="text-xs text-gray-400 hover:text-gray-600 px-2 cursor-pointer">重置筛选</button>` : ''}
                </div>
                ${_ideaState.tags.length ? `
                <div class="flex flex-wrap items-center gap-1.5 pt-2 border-t border-gray-50">
                    <span class="text-xs text-gray-400 mr-1">标签：</span>
                    <button type="button" data-filter-tag="" class="idea-tag-chip chip ${!_ideaState.tag ? 'chip-active' : 'chip-normal'}">全部</button>
                    ${_ideaState.tags.map(t => `
                        <button type="button" data-filter-tag="${escDiary(t.name)}" class="idea-tag-chip chip ${_ideaState.tag === t.name ? 'chip-active' : 'chip-normal'}">#${escDiary(t.name)} <span class="ml-1 opacity-60">${t.count}</span></button>
                    `).join('')}
                </div>` : ''}
            </div>

            <!-- 想法卡片列表 -->
            ${_ideaState.ideas.length === 0 ? `
                <div class="bg-white rounded-2xl border border-gray-100 p-12 text-center text-gray-400 text-sm">
                    ${_ideaState.archived ? '暂无已归档的想法' : '还没有零碎想法，在上方输入框记下第一条灵感吧 💡'}
                </div>
            ` : `
                <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    ${_ideaState.ideas.map(it => `
                        <div class="bg-white rounded-2xl border ${it.is_pinned ? 'border-amber-300 bg-amber-50/20' : 'border-gray-100'} p-4 shadow-sm hover:shadow-md transition flex flex-col justify-between gap-3">
                            <div>
                                <div class="flex items-center justify-between gap-2 mb-2 text-[11px] text-gray-400">
                                    <span class="flex items-center gap-1.5">
                                        ${it.is_pinned ? '<span class="text-amber-500 font-medium">📌 置顶</span>' : ''}
                                        <span>${fmtIdeaTime(it.created_at)}</span>
                                    </span>
                                    <div class="flex items-center gap-1">
                                        <button type="button" data-idea-pin="${it.id}" title="${it.is_pinned ? '取消置顶' : '置顶'}" class="p-1 rounded hover:bg-gray-100 cursor-pointer ${it.is_pinned ? 'text-amber-500' : 'text-gray-400'}">📌</button>
                                        <button type="button" data-idea-edit="${it.id}" title="编辑" class="p-1 rounded hover:bg-gray-100 text-gray-400 hover:text-emerald-600 cursor-pointer">✏️</button>
                                        <button type="button" data-idea-arch="${it.id}" title="${it.is_archived ? '恢复' : '归档'}" class="p-1 rounded hover:bg-gray-100 text-gray-400 hover:text-amber-600 cursor-pointer">${it.is_archived ? '♻️' : '📦'}</button>
                                        <button type="button" data-idea-del="${it.id}" title="删除" class="p-1 rounded hover:bg-gray-100 text-gray-400 hover:text-rose-600 cursor-pointer">🗑️</button>
                                    </div>
                                </div>
                                <div class="text-sm text-gray-800 whitespace-pre-wrap leading-relaxed break-words">${escDiary(it.content)}</div>
                            </div>
                            ${(it.tags && it.tags.length) ? `
                            <div class="flex flex-wrap gap-1.5 pt-2 border-t border-gray-50">
                                ${it.tags.map(tg => `<button type="button" data-filter-tag="${escDiary(tg)}" class="idea-tag-chip px-2 py-0.5 rounded-full text-[11px] bg-emerald-50 text-emerald-700 hover:bg-emerald-100 cursor-pointer">#${escDiary(tg)}</button>`).join('')}
                            </div>` : ''}
                        </div>
                    `).join('')}
                </div>
            `}
        </div>`;

        const submitIdea = async () => {
            const input = $('#ideaQuickInput');
            const content = (input?.value || '').trim();
            if (!content) return input?.focus();
            const tags = parseIdeaTagsInput($('#ideaQuickTags')?.value);
            await api('POST', '/api/diary/ideas', { content, tags });
            await fetchIdeas();
            draw();
            $('#ideaQuickInput')?.focus();
        };

        $('#ideaSubmitBtn')?.addEventListener('click', submitIdea);
        $('#ideaQuickInput')?.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                submitIdea();
            }
        });

        $$('.idea-preset-tag').forEach(btn => {
            btn.addEventListener('click', () => {
                const inp = $('#ideaQuickTags');
                const cur = parseIdeaTagsInput(inp.value);
                const t = btn.dataset.presetTag;
                if (!cur.includes(t)) cur.push(t);
                inp.value = cur.join(' ');
            });
        });

        let searchTimer = null;
        $('#ideaSearchInput')?.addEventListener('input', (e) => {
            _ideaState.q = e.target.value;
            clearTimeout(searchTimer);
            searchTimer = setTimeout(async () => { await fetchIdeas(); draw(); }, 250);
        });
        $('#ideaPinFilter')?.addEventListener('click', async () => {
            _ideaState.pinnedOnly = !_ideaState.pinnedOnly;
            await fetchIdeas();
            draw();
        });
        $('#ideaArchiveToggle')?.addEventListener('click', async () => {
            _ideaState.archived = !_ideaState.archived;
            await fetchIdeas();
            draw();
        });
        $('#ideaClearFilter')?.addEventListener('click', async () => {
            _ideaState.q = '';
            _ideaState.tag = '';
            _ideaState.pinnedOnly = false;
            await fetchIdeas();
            draw();
        });

        $$('.idea-tag-chip').forEach(btn => {
            btn.addEventListener('click', async () => {
                _ideaState.tag = btn.dataset.filterTag || '';
                await fetchIdeas();
                draw();
            });
        });

        $$('[data-idea-pin]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = Number(btn.dataset.ideaPin);
                const it = _ideaState.ideas.find(x => x.id === id);
                if (!it) return;
                await api('PUT', '/api/diary/ideas/' + id, { is_pinned: !it.is_pinned });
                await fetchIdeas();
                draw();
            });
        });

        $$('[data-idea-edit]').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = Number(btn.dataset.ideaEdit);
                const it = _ideaState.ideas.find(x => x.id === id);
                if (it) openEditIdeaModal(it);
            });
        });

        $$('[data-idea-arch]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = Number(btn.dataset.ideaArch);
                const it = _ideaState.ideas.find(x => x.id === id);
                if (!it) return;
                await api('PUT', '/api/diary/ideas/' + id, { is_archived: !it.is_archived });
                await fetchIdeas();
                draw();
            });
        });

        $$('[data-idea-del]').forEach(btn => {
            btn.addEventListener('click', async () => {
                if (!(await confirmDialog('确定删除这条想法吗？', '删除', true))) return;
                await api('DELETE', '/api/diary/ideas/' + btn.dataset.ideaDel);
                await fetchIdeas();
                draw();
            });
        });
    }

    await fetchIdeas();
    draw();
}
