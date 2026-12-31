// ========== 💬 微信消息中心（双微信局域网只读汇总 + 过滤 + 重点提醒） ==========
(function () {
    const wxEsc = (s) => String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const wxTimeShort = (ms) => {
        if (!ms) return '';
        const d = new Date(ms);
        const now = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
        if (d.toDateString() === now.toDateString()) return hm;
        const yest = new Date(now);
        yest.setDate(yest.getDate() - 1);
        if (d.toDateString() === yest.toDateString()) return `昨天 ${hm}`;
        return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
    };

    const wxRelTime = (ms) => {
        if (!ms) return '从未连接';
        const diff = Math.max(0, Math.floor((Date.now() - ms) / 1000));
        if (diff < 60) return '刚刚';
        if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
        if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
        return wxTimeShort(ms);
    };

    const wxAccountStyle = (accId) => {
        if (accId === 'dual') {
            return {
                dot: 'bg-sky-500',
                badge: 'bg-sky-50 text-sky-700 border-sky-200',
                bar: 'border-l-sky-500',
                short: '微信2',
            };
        }
        return {
            dot: 'bg-emerald-500',
            badge: 'bg-emerald-50 text-emerald-700 border-emerald-200',
            bar: 'border-l-emerald-500',
            short: '微信1',
        };
    };

    // 本地 UI 偏好
    const wxPref = {
        get privacy() { return localStorage.getItem('wx_privacy') === '1'; },
        set privacy(v) { localStorage.setItem('wx_privacy', v ? '1' : '0'); },
        get sound() { return localStorage.getItem('wx_sound') !== '0'; },
        set sound(v) { localStorage.setItem('wx_sound', v ? '1' : '0'); },
        get viewMode() { return localStorage.getItem('wx_view_mode') || 'timeline'; },
        set viewMode(v) { localStorage.setItem('wx_view_mode', v); },
    };

    // 本地浏览器语音朗读（Web Speech API，纯本机合成，零外网调用）
    const TTS_STORAGE_KEY = 'wx_tts_cfg_v1';
    function loadTtsConfig() {
        const def = {
            mode: 'off', // off | all | important | targets
            targets: [], // 指定的微信好友或群名
            account: 'all', // all | main | dual
            rate: 1.1,
            volume: 1.0,
            voiceURI: '',
            speakAccount: false,
            pauseInPrivacy: true,
            repeatUnread: true, // 白名单好友未读时循环朗读提醒
            repeatMinutes: 5,   // 默认每 5 分钟循环一次
        };
        try {
            const raw = JSON.parse(localStorage.getItem(TTS_STORAGE_KEY) || '{}');
            const repMin = Number(raw.repeatMinutes);
            return {
                ...def,
                ...raw,
                targets: Array.isArray(raw.targets) ? raw.targets.map(s => String(s).trim()).filter(Boolean) : [],
                rate: Number(raw.rate) >= 0.5 && Number(raw.rate) <= 2 ? Number(raw.rate) : 1.1,
                volume: Number(raw.volume) >= 0.1 && Number(raw.volume) <= 1 ? Number(raw.volume) : 1.0,
                repeatUnread: raw.repeatUnread !== false,
                repeatMinutes: repMin >= 1 && repMin <= 120 ? repMin : 5,
            };
        } catch (_) {
            return def;
        }
    }
    function saveTtsConfig(cfg) {
        localStorage.setItem(TTS_STORAGE_KEY, JSON.stringify(cfg));
    }
    let ttsCfg = loadTtsConfig();
    let ttsQueue = [];
    let ttsSpeaking = false;

    function isTtsSupported() {
        return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
    }

    function getZhVoices() {
        if (!isTtsSupported()) return [];
        const voices = window.speechSynthesis.getVoices() || [];
        const zh = voices.filter(v => /zh|chinese|cmn|yue/i.test(v.lang || '') || /chinese|中文|普通话|xiaoxiao|huihui|kangkang|yaoyao/i.test(v.name || ''));
        return zh.length ? zh : voices;
    }

    function pickBestVoice(preferredURI) {
        const voices = getZhVoices();
        if (!voices.length) return null;
        if (preferredURI) {
            const exact = voices.find(v => v.voiceURI === preferredURI);
            if (exact) return exact;
        }
        return voices.find(v => /xiaoxiao|yunxi|natural/i.test(v.name || ''))
            || voices.find(v => /zh[-_]?cn/i.test(v.lang || ''))
            || voices[0];
    }

    function formatSpeakText(msg, cfg) {
        let body = String(msg.content || '').trim();
        body = body.replace(/https?:\/\/\S+/gi, '一条链接');
        body = body.replace(/^\[有人@我\]\s*/, '有人艾特你，');
        if (body.length > 140) {
            body = body.slice(0, 140) + '，后面省略';
        }
        const parts = [];
        if (cfg.speakAccount && msg.account_label) {
            parts.push(msg.account_label.replace(/[（(].*?[）)]/g, '').trim());
        }
        const chat = String(msg.chat_title || '').trim();
        const sender = String(msg.sender || '').trim();
        if (msg.is_group && sender && sender !== chat) {
            parts.push(`${chat}里，${sender}说`);
        } else if (chat) {
            parts.push(`${chat}说`);
        }
        parts.push(body);
        return parts.filter(Boolean).join('，');
    }

    function isTargetWatched(chatTitle) {
        const t = String(chatTitle || '').trim().toLowerCase();
        if (!t) return false;
        return (ttsCfg.targets || []).some(item => String(item).trim().toLowerCase() === t);
    }

    function isMsgInWhitelist(msg) {
        const list = ttsCfg.targets || [];
        if (!list.length || !msg) return false;
        const chat = String(msg.chat_title || '').toLowerCase();
        const sender = String(msg.sender || '').toLowerCase();
        return list.some(raw => {
            const k = String(raw || '').trim().toLowerCase();
            return k && (chat === k || sender === k || chat.includes(k) || sender.includes(k));
        });
    }

    function shouldAutoSpeak(msg) {
        if (!isTtsSupported()) return false;
        if (!msg || msg.level === 'muted') return false;
        if (ttsCfg.mode === 'off') return false;
        if (ttsCfg.pauseInPrivacy && wxPref.privacy) return false;
        if (ttsCfg.account && ttsCfg.account !== 'all' && msg.account_id !== ttsCfg.account) return false;

        if (ttsCfg.mode === 'all') return true;
        if (ttsCfg.mode === 'important') return msg.level === 'important';
        if (ttsCfg.mode === 'targets') {
            return isMsgInWhitelist(msg);
        }
        return false;
    }

    function updateSpeakingIndicator() {
        const stopBtn = document.getElementById('wxBtnStopTts');
        if (stopBtn) {
            if (ttsSpeaking || ttsQueue.length > 0) {
                stopBtn.classList.remove('hidden');
            } else {
                stopBtn.classList.add('hidden');
            }
        }
    }

    function pumpTtsQueue() {
        if (!isTtsSupported()) return;
        if (ttsSpeaking || ttsQueue.length === 0) {
            updateSpeakingIndicator();
            return;
        }
        const text = ttsQueue.shift();
        if (!text) {
            pumpTtsQueue();
            return;
        }
        try {
            const u = new SpeechSynthesisUtterance(text);
            u.lang = 'zh-CN';
            u.rate = ttsCfg.rate || 1.1;
            u.volume = ttsCfg.volume ?? 1.0;
            const v = pickBestVoice(ttsCfg.voiceURI);
            if (v) u.voice = v;
            ttsSpeaking = true;
            updateSpeakingIndicator();
            u.onend = () => {
                ttsSpeaking = false;
                pumpTtsQueue();
            };
            u.onerror = () => {
                ttsSpeaking = false;
                pumpTtsQueue();
            };
            window.speechSynthesis.speak(u);
        } catch (_) {
            ttsSpeaking = false;
            updateSpeakingIndicator();
        }
    }

    function speakTextNow(text, interrupt = false) {
        if (!isTtsSupported()) {
            alert('当前浏览器不支持语音朗读（speechSynthesis）');
            return;
        }
        if (interrupt) {
            stopAllSpeech();
        }
        if (ttsQueue.length >= 10) {
            ttsQueue = ttsQueue.slice(-9);
        }
        ttsQueue.push(text);
        pumpTtsQueue();
    }

    function stopAllSpeech() {
        ttsQueue = [];
        ttsSpeaking = false;
        try {
            if (isTtsSupported()) window.speechSynthesis.cancel();
        } catch (_) {}
        updateSpeakingIndicator();
    }

    // 白名单好友未读循环朗读状态（chatKey -> 上次播报时间戳 ms）
    const repeatLastAt = new Map();
    let repeatTimer = null;
    let repeatChecking = false;

    function msgChatKey(msg) {
        return `${msg.account_id || 'main'}::${msg.chat_title || ''}`;
    }

    function maybeAutoSpeak(msg) {
        if (!shouldAutoSpeak(msg)) return;
        const text = formatSpeakText(msg, ttsCfg);
        if (text) {
            repeatLastAt.set(msgChatKey(msg), Date.now());
            speakTextNow(text, false);
        }
    }

    async function checkWhitelistUnreadRepeat() {
        if (repeatChecking) return;
        if (!isTtsSupported()) return;
        if (ttsCfg.mode === 'off' || !ttsCfg.repeatUnread) return;
        if (!ttsCfg.targets || ttsCfg.targets.length === 0) return;
        if (ttsCfg.pauseInPrivacy && wxPref.privacy) return;
        if (typeof isRouteHidden === 'function' && isRouteHidden('wechat', '')) return;

        repeatChecking = true;
        try {
            const res = await api('GET', '/api/wechat/messages?level=unread&limit=150');
            const unreadList = (res && Array.isArray(res.messages)) ? res.messages : [];

            // 按会话聚合属于白名单且满足账号过滤的未读消息
            const groups = new Map();
            for (const m of unreadList) {
                if (m.is_read || m.level === 'muted') continue;
                if (ttsCfg.account && ttsCfg.account !== 'all' && m.account_id !== ttsCfg.account) continue;
                if (!isMsgInWhitelist(m)) continue;
                const key = msgChatKey(m);
                if (!groups.has(key)) groups.set(key, []);
                groups.get(key).push(m);
            }

            // 清除已经已读的会话记录，确保已读后彻底停止循环
            for (const key of Array.from(repeatLastAt.keys())) {
                if (!groups.has(key)) {
                    repeatLastAt.delete(key);
                }
            }

            const intervalMs = Math.max(1, Number(ttsCfg.repeatMinutes) || 5) * 60 * 1000;
            const now = Date.now();

            for (const [key, list] of groups.entries()) {
                // 接口已按 msg_time DESC, id DESC 排序，list[0] 即最新一条未读
                const latest = list[0];
                const latestAt = Math.max(Number(latest.received_at) || 0, Number(latest.msg_time) || 0);
                const lastReminded = repeatLastAt.get(key) || latestAt;
                if (now - lastReminded >= intervalMs) {
                    repeatLastAt.set(key, now);
                    const core = formatSpeakText(latest, ttsCfg);
                    const prefix = list.length > 1
                        ? `未读提醒，${latest.chat_title}有 ${list.length} 条未读消息，最新一条，`
                        : '未读提醒，';
                    speakTextNow(prefix + core, false);
                }
            }
        } catch (_) {
        } finally {
            repeatChecking = false;
        }
    }

    function startUnreadRepeatLoop() {
        if (repeatTimer) return;
        repeatTimer = setInterval(checkWhitelistUnreadRepeat, 20000);
    }

    function toggleWatchTarget(chatTitle) {
        const name = String(chatTitle || '').trim();
        if (!name) return;
        const lower = name.toLowerCase();
        const exists = ttsCfg.targets.some(t => t.toLowerCase() === lower);
        if (exists) {
            ttsCfg.targets = ttsCfg.targets.filter(t => t.toLowerCase() !== lower);
        } else {
            ttsCfg.targets = [...ttsCfg.targets, name];
            if (ttsCfg.mode === 'off') {
                ttsCfg.mode = 'targets';
            }
        }
        saveTtsConfig(ttsCfg);
        syncToolbarButtons();
        renderWeChatBody();
    }

    function ttsButtonLabel() {
        if (!isTtsSupported()) return '🗣️ 浏览器不支持朗读';
        switch (ttsCfg.mode) {
            case 'all': return '🗣️ 自动朗读：全部';
            case 'important': return '🗣️ 自动朗读：仅重点';
            case 'targets': return `🗣️ 自动朗读：指定 ${ttsCfg.targets.length} 人`;
            default: return '🗣️ 语音朗读：关';
        }
    }

    // 页面状态
    const wxState = {
        account: 'all',
        level: 'main', // main | important | unread | starred | muted
        search: '',
        viewMode: wxPref.viewMode, // timeline | chats
        selectedChat: null, // { account_id, chat_title }
        summary: null,
        settings: null,
        messages: [],
        chats: [],
        activePage: false,
    };

    // 使用 WebAudio 播放清脆柔和的两声提示音（零外部资源依赖）
    function playAlertBeep() {
        if (!wxPref.sound) return;
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return;
            const ctx = new Ctx();
            const now = ctx.currentTime;
            [880, 1174.66].forEach((freq, idx) => {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = 'sine';
                osc.frequency.value = freq;
                gain.gain.setValueAtTime(0.001, now + idx * 0.14);
                gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.14 + 0.02);
                gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.18);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start(now + idx * 0.14);
                osc.stop(now + idx * 0.14 + 0.2);
            });
            setTimeout(() => { try { ctx.close(); } catch (_) {} }, 600);
        } catch (_) {}
    }

    function sendDesktopNotification(msg) {
        if (!('Notification' in window) || Notification.permission !== 'granted') return;
        try {
            const body = wxPref.privacy
                ? '收到一条重点消息（已开启隐私模式，点击查看）'
                : (msg.is_group && msg.sender ? `${msg.sender}: ${msg.content}` : msg.content);
            const n = new Notification(`⭐ ${msg.chat_title} · ${msg.account_label}`, {
                body,
                tag: `wx-${msg.id}`,
            });
            n.onclick = () => {
                window.focus();
                location.hash = '#/wechat';
                n.close();
            };
        } catch (_) {}
    }

    let wxFlashMode = localStorage.getItem('wx_flash_mode') || 'all'; // 'all' | 'important' | 'off'
    let wxHasNewAlert = false;

    function setRedFavicon(active) {
        let link = document.getElementById('wxAlertFavicon');
        if (!active) {
            if (link) link.remove();
            return;
        }
        if (!link) {
            link = document.createElement('link');
            link.id = 'wxAlertFavicon';
            link.rel = 'icon';
            document.head.appendChild(link);
        }
        link.href = 'data:image/svg+xml,' + encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#ef4444"/><circle cx="32" cy="32" r="12" fill="#ffffff"/></svg>'
        );
    }

    function shouldFlashForMsg(msg) {
        if (!msg || wxFlashMode === 'off') return false;
        if (msg.level === 'muted') return false;
        if (wxFlashMode === 'important') return msg.level === 'important';
        return true;
    }

    function triggerTaskbarFlash(msg) {
        if (!shouldFlashForMsg(msg)) return;
        if (!document.hidden && document.hasFocus()) return;
        wxHasNewAlert = true;
        setRedFavicon(true);
        updateDocumentTitleBadge((wxState.summary && wxState.summary.important_unread) || 0);
        fetch('/api/wechat/flash', { method: 'POST' }).catch(() => {});
    }

    function clearNewAlertIfVisible() {
        if (!document.hidden) {
            wxHasNewAlert = false;
            setRedFavicon(false);
            updateDocumentTitleBadge((wxState.summary && wxState.summary.important_unread) || 0);
        }
    }
    document.addEventListener('visibilitychange', clearNewAlertIfVisible);
    window.addEventListener('focus', clearNewAlertIfVisible);

    function updateDocumentTitleBadge(importantUnread) {
        if (wxHasNewAlert && document.hidden) {
            document.title = importantUnread > 0 ? `🔴 [${importantUnread}条重点] 人生系统` : '🔴 [新微信] 人生系统';
        } else if (importantUnread > 0) {
            document.title = `[${importantUnread}条重点] 人生系统`;
        } else {
            document.title = '人生系统';
        }
        const badgeEl = document.getElementById('sidebarWechatBadge');
        if (badgeEl) {
            if (importantUnread > 0) {
                badgeEl.textContent = importantUnread > 99 ? '99+' : String(importantUnread);
                badgeEl.classList.remove('hidden');
            } else {
                badgeEl.classList.add('hidden');
            }
        }
    }

    // 全局 SSE 实时连接管理器
    let sseSource = null;
    let refreshTimer = null;

    function scheduleLiveRefresh() {
        if (refreshTimer) clearTimeout(refreshTimer);
        refreshTimer = setTimeout(async () => {
            refreshTimer = null;
            try {
                const sum = await api('GET', '/api/wechat/summary');
                wxState.summary = sum;
                updateDocumentTitleBadge(sum.important_unread || 0);
                // 若在仪表盘，局部更新微信卡片
                const dashSlot = document.getElementById('dashboard-wechat-slot');
                if (dashSlot && typeof window.renderWeChatDashboardCard === 'function') {
                    dashSlot.innerHTML = window.renderWeChatDashboardCard(sum);
                    bindDashboardWeChatEvents(dashSlot);
                }
                // 若在微信完整页，刷新当前数据
                if (location.hash.replace(/^#/, '').startsWith('/wechat')) {
                    await refreshWeChatContentOnly();
                }
            } catch (_) {}
        }, 250);
    }

    function initWeChatLiveStream() {
        if (sseSource) return;
        if (typeof isRouteHidden === 'function' && isRouteHidden('wechat', '')) return;
        try {
            sseSource = new EventSource('/api/wechat/stream');
            sseSource.onmessage = (ev) => {
                try {
                    const parsed = JSON.parse(ev.data);
                    if (parsed.type === 'message' && parsed.data) {
                        const msg = parsed.data;
                        if (msg.level === 'important') {
                            if (msg.sound) playAlertBeep();
                            if (msg.desktop_notify) sendDesktopNotification(msg);
                        }
                        triggerTaskbarFlash(msg);
                        maybeAutoSpeak(msg);
                        scheduleLiveRefresh();
                    } else if (parsed.type === 'battery' && parsed.data) {
                        if (typeof window.onWeChatBatteryUpdate === 'function') {
                            window.onWeChatBatteryUpdate(parsed.data);
                        }
                        if (wxState.summary) {
                            wxState.summary.battery = parsed.data;
                        }
                    } else if (parsed.type === 'refresh' || parsed.type === 'heartbeat') {
                        if (parsed.type === 'heartbeat' && parsed.data?.battery && typeof window.onWeChatBatteryUpdate === 'function') {
                            window.onWeChatBatteryUpdate(parsed.data.battery);
                        }
                        if (parsed.type === 'refresh' && parsed.data?.reason === 'read') {
                            // 标记已读后立即检查并清理已读会话的循环提醒
                            checkWhitelistUnreadRepeat();
                        }
                        scheduleLiveRefresh();
                    }
                } catch (_) {}
            };
            sseSource.onerror = () => {
                // EventSource 会自动重连，无需手动重建
            };
        } catch (_) {}
    }

    // 首次静默拉取角标并启动实时监听
    window.startWeChatLive = function () {
        if (typeof isRouteHidden === 'function' && isRouteHidden('wechat', '')) return;
        initWeChatLiveStream();
        startUnreadRepeatLoop();
        api('GET', '/api/wechat/summary').then((sum) => {
            wxState.summary = sum;
            updateDocumentTitleBadge(sum?.important_unread || 0);
            if (sum?.battery && typeof window.onWeChatBatteryUpdate === 'function') {
                window.onWeChatBatteryUpdate(sum.battery);
            }
        }).catch(() => {});
    };

    // ========== 🏠 仪表盘入口卡片 ==========
    window.renderWeChatDashboardCard = function (summary) {
        const s = summary || {
            today_count: 0, unread_count: 0, important_unread: 0,
            online: false, last_heartbeat: 0, accounts: [], previews: [],
        };
        const privacy = wxPref.privacy;
        const accounts = Array.isArray(s.accounts) ? s.accounts : [];
        const previews = Array.isArray(s.previews) ? s.previews : [];

        const statusBadge = s.online
            ? `<span class="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>手机在线</span>`
            : `<span class="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-gray-100 text-gray-500"><span class="w-1.5 h-1.5 rounded-full bg-gray-400"></span>${s.last_heartbeat ? '上次 ' + wxEsc(wxRelTime(s.last_heartbeat)) : '等待连接'}</span>`;

        const accHtml = accounts.map(a => {
            const st = wxAccountStyle(a.account_id);
            return `
            <div class="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-gray-50 border border-gray-100 text-xs">
                <div class="flex items-center gap-1.5 min-w-0">
                    <span class="w-2 h-2 rounded-full ${st.dot} shrink-0"></span>
                    <span class="font-medium text-gray-700 truncate">${wxEsc(a.account_label)}</span>
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                    <span class="text-gray-400">今日 ${a.today_count || 0}</span>
                    ${a.important_count > 0 ? `<span class="px-1.5 py-0.2 rounded-full bg-rose-500 text-white text-[10px] font-bold">⭐${a.important_count}</span>` : (a.unread_count > 0 ? `<span class="px-1.5 py-0.2 rounded-full bg-emerald-100 text-emerald-700 text-[10px] font-semibold">${a.unread_count}</span>` : '')}
                </div>
            </div>`;
        }).join('');

        let previewHtml = '';
        if (previews.length === 0) {
            previewHtml = `
            <div class="text-center py-5 px-3 bg-gray-50/70 rounded-xl border border-dashed border-gray-200">
                <div class="text-xs text-gray-500">暂无微信消息</div>
                <div class="text-[11px] text-gray-400 mt-1">进入完整页可查看局域网连接口令与配置手机转发器</div>
            </div>`;
        } else {
            previewHtml = `<div class="space-y-2">` + previews.slice(0, 3).map(m => {
                const st = wxAccountStyle(m.account_id);
                const isImp = m.level === 'important';
                const blurCls = privacy ? 'blur-sm hover:blur-none transition-all duration-150 select-none' : '';
                const text = m.is_group && m.sender && m.sender !== m.chat_title
                    ? `${m.sender}: ${m.content}` : m.content;
                return `
                <a href="#/wechat" data-from-dashboard="wechat" class="block p-2.5 rounded-xl border transition ${isImp ? 'bg-rose-50/70 border-rose-200 hover:bg-rose-50' : 'bg-gray-50/70 border-gray-100 hover:bg-gray-100/70'}">
                    <div class="flex items-center justify-between gap-2 text-xs">
                        <div class="flex items-center gap-1.5 min-w-0">
                            <span class="w-1.5 h-1.5 rounded-full ${st.dot} shrink-0"></span>
                            ${isImp ? '<span class="text-rose-600 font-bold shrink-0">⭐</span>' : ''}
                            <span class="font-semibold text-gray-800 truncate">${wxEsc(m.chat_title)}</span>
                            ${!m.is_read ? '<span class="w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0"></span>' : ''}
                        </div>
                        <span class="text-[11px] text-gray-400 shrink-0">${wxEsc(wxTimeShort(m.msg_time))}</span>
                    </div>
                    <div class="text-xs text-gray-600 mt-1 line-clamp-1 ${blurCls}">${wxEsc(text)}</div>
                </a>`;
            }).join('') + `</div>`;
        }

        return `
        <div class="relative overflow-hidden bg-gradient-to-br from-emerald-50/80 via-white/90 to-teal-50/65 backdrop-blur-md rounded-3xl shadow-sm border border-emerald-200/70 p-5">
            <div class="pointer-events-none absolute -top-10 -right-10 w-36 h-36 rounded-full bg-emerald-300/20 blur-2xl"></div>
            <div class="relative z-10">
            <div class="flex items-center justify-between gap-2 mb-3">
                <div class="flex items-center gap-2 min-w-0">
                    <span class="text-lg">💬</span>
                    <h2 class="font-bold text-gray-800 text-base truncate">微信消息中心</h2>
                    ${s.important_unread > 0 ? `<span class="px-2 py-0.5 rounded-full bg-rose-500 text-white text-[11px] font-bold shrink-0">${s.important_unread} 重点</span>` : ''}
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                    <button type="button" data-wx-dash-privacy class="px-2 py-1 rounded-lg text-xs border border-gray-200 hover:bg-gray-50 text-gray-600 cursor-pointer" title="切换工位隐私模糊模式">${privacy ? '🙈 已模糊' : '👁️ 明文'}</button>
                    <a href="#/wechat" data-from-dashboard="wechat" class="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-medium transition">完整页 →</a>
                </div>
            </div>
            <div class="flex items-center justify-between text-xs text-gray-400 mb-3 gap-2 flex-wrap">
                <div>今日 <span class="font-semibold text-gray-700">${s.today_count || 0}</span> · 未读 <span class="font-semibold text-gray-700">${s.unread_count || 0}</span></div>
                <div class="flex items-center gap-1.5 flex-wrap">
                    <span data-battery-pill-host>${typeof window.renderBatteryMiniPill === 'function' ? window.renderBatteryMiniPill(s.battery) : ''}</span>
                    ${statusBadge}
                </div>
            </div>
            <div class="grid grid-cols-2 gap-2 mb-3">${accHtml}</div>
            ${previewHtml}
            </div>
        </div>`;
    };

    function bindDashboardWeChatEvents(root) {
        const btn = root.querySelector('[data-wx-dash-privacy]');
        if (btn) {
            btn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                wxPref.privacy = !wxPref.privacy;
                root.innerHTML = window.renderWeChatDashboardCard(wxState.summary);
                bindDashboardWeChatEvents(root);
            };
        }
        root.querySelectorAll('[data-battery-open-cfg]').forEach(b => {
            b.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (typeof window.openBatterySettingsModal === 'function') {
                    window.openBatterySettingsModal();
                }
            };
        });
        root.querySelectorAll('[data-from-dashboard]').forEach(a => {
            a.onclick = () => { window.__dashboardFrom = a.dataset.fromDashboard; };
        });
    }
    window.bindDashboardWeChatEvents = bindDashboardWeChatEvents;

    // ========== 💬 完整微信消息汇总页 (#/wechat) ==========
    window.renderWeChatPage = async function () {
        initWeChatLiveStream();
        startUnreadRepeatLoop();
        const view = document.getElementById('view');
        view.innerHTML = `<div class="text-gray-400 py-20 text-center">加载微信消息中心...</div>`;

        try {
            const [sum, settings] = await Promise.all([
                api('GET', '/api/wechat/summary'),
                api('GET', '/api/wechat/settings'),
            ]);
            wxState.summary = sum;
            wxState.settings = settings;
            updateDocumentTitleBadge(sum.important_unread || 0);
        } catch (e) {
            view.innerHTML = `<div class="bg-red-50 text-red-600 p-6 rounded-xl">加载微信模块失败：${wxEsc(e.message)}</div>`;
            return;
        }

        renderWeChatShell();
        await refreshWeChatContentOnly();
    };

    function renderWeChatShell() {
        const view = document.getElementById('view');
        const fromDash = window.__dashboardFrom === 'wechat';
        const labels = wxState.settings?.account_labels || { main: '微信 1（主号）', dual: '微信 2（分身）' };
        const notifPerm = ('Notification' in window) ? Notification.permission : 'unsupported';

        view.innerHTML = `
        <div class="space-y-4">
            <!-- 顶栏 -->
            <div class="bg-white rounded-2xl border border-gray-100 shadow-sm p-4 sm:p-5 space-y-4">
                <div class="flex flex-wrap items-center justify-between gap-3">
                    <div class="flex items-center gap-3 flex-wrap">
                        ${fromDash ? `<a href="#/home" class="px-2.5 py-1.5 rounded-lg border border-gray-200 hover:bg-gray-50 text-xs text-gray-600">← 仪表盘</a>` : ''}
                        <div>
                            <div class="flex items-center gap-2">
                                <h1 class="text-xl sm:text-2xl font-bold text-gray-800">💬 微信消息中心</h1>
                                <span id="wxOnlinePill"></span>
                                <span data-battery-pill-host>${typeof window.renderBatteryMiniPill === 'function' ? window.renderBatteryMiniPill(wxState.summary?.battery) : ''}</span>
                            </div>
                            <p class="text-xs text-gray-400 mt-0.5">纯只读通知汇总 · 零封号风险 · 数据独立存本地 wechat.db</p>
                        </div>
                    </div>

                    <div class="flex flex-wrap items-center gap-2">
                        <button id="wxBtnTts" class="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition"></button>
                        <button id="wxBtnStopTts" class="hidden px-2.5 py-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-medium cursor-pointer transition">⏹ 停止朗读</button>
                        <button id="wxBtnPrivacy" class="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition"></button>
                        <button id="wxBtnSound" class="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition"></button>
                        <button id="wxBtnDesktopNotif" class="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition ${notifPerm === 'granted' ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'}">
                            ${notifPerm === 'granted' ? '🔔 桌面提醒已开' : (notifPerm === 'denied' ? '🔕 浏览器已禁通知' : '🔔 开启桌面提醒')}
                        </button>
                        <button id="wxBtnTaskbarFlash" class="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition"></button>
                        <button id="wxBtnMarkAllRead" class="px-3 py-1.5 rounded-lg border border-gray-200 bg-white hover:bg-gray-50 text-xs font-medium text-gray-700 cursor-pointer">✅ 全部已读</button>
                        <button id="wxBtnSettings" class="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium cursor-pointer shadow-sm">⚙️ 规则 & 配置</button>
                    </div>
                </div>

                <!-- 筛选条 -->
                <div class="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-gray-100">
                    <div class="flex flex-wrap items-center gap-2">
                        <!-- 账号筛选 -->
                        <div class="inline-flex bg-gray-100 p-1 rounded-xl gap-1" id="wxAccountTabs">
                            <button data-acc="all" class="px-3 py-1 rounded-lg text-xs font-medium cursor-pointer transition">全部微信</button>
                            <button data-acc="main" class="px-3 py-1 rounded-lg text-xs font-medium cursor-pointer transition flex items-center gap-1.5"><span class="w-2 h-2 rounded-full bg-emerald-500"></span>${wxEsc(labels.main || '微信 1')}</button>
                            <button data-acc="dual" class="px-3 py-1 rounded-lg text-xs font-medium cursor-pointer transition flex items-center gap-1.5"><span class="w-2 h-2 rounded-full bg-sky-500"></span>${wxEsc(labels.dual || '微信 2')}</button>
                        </div>

                        <!-- 级别筛选 -->
                        <div class="flex flex-wrap items-center gap-1.5" id="wxLevelTabs">
                            <button data-lvl="main" class="chip">📩 全部正常</button>
                            <button data-lvl="important" class="chip">⭐ 重点提醒 <span id="wxImpCountChip" class="ml-1 hidden px-1.5 rounded-full bg-rose-500 text-white text-[10px]"></span></button>
                            <button data-lvl="unread" class="chip">🔴 未读 <span id="wxUnreadCountChip" class="ml-1 hidden px-1.5 rounded-full bg-gray-700 text-white text-[10px]"></span></button>
                            <button data-lvl="starred" class="chip">🌟 已收藏</button>
                            <button data-lvl="muted" class="chip">🔇 已过滤</button>
                        </div>
                    </div>

                    <div class="flex items-center gap-2 flex-wrap">
                        <!-- 搜索 -->
                        <div class="relative">
                            <input id="wxSearchInput" type="search" value="${wxEsc(wxState.search)}" placeholder="搜索联系人 / 群 / 消息内容..."
                                class="w-56 sm:w-64 pl-8 pr-3 py-1.5 text-xs border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-300 bg-gray-50 focus:bg-white">
                            <span class="absolute left-2.5 top-1.5 text-gray-400 text-xs">🔍</span>
                        </div>
                        <!-- 视图模式 -->
                        <div class="inline-flex bg-gray-100 p-1 rounded-lg gap-0.5" id="wxViewTabs">
                            <button data-mode="timeline" class="px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer">📜 时间线</button>
                            <button data-mode="chats" class="px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer">🗂️ 会话</button>
                        </div>
                    </div>
                </div>
            </div>

            <!-- 统计摘要条 -->
            <div id="wxStatsStrip" class="grid grid-cols-2 sm:grid-cols-4 gap-3"></div>

            <!-- 主内容区 -->
            <div id="wxBodyArea"></div>
        </div>`;

        syncToolbarButtons();

        view.querySelectorAll('[data-battery-open-cfg]').forEach(b => {
            b.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (typeof window.openBatterySettingsModal === 'function') {
                    window.openBatterySettingsModal();
                }
            };
        });

        document.getElementById('wxBtnTts').onclick = () => openWeChatSettingsModal('tts');
        document.getElementById('wxBtnStopTts').onclick = () => stopAllSpeech();
        document.getElementById('wxBtnPrivacy').onclick = () => {
            wxPref.privacy = !wxPref.privacy;
            syncToolbarButtons();
            renderWeChatBody();
        };
        document.getElementById('wxBtnSound').onclick = () => {
            wxPref.sound = !wxPref.sound;
            syncToolbarButtons();
            if (wxPref.sound) playAlertBeep();
        };
        document.getElementById('wxBtnDesktopNotif').onclick = async () => {
            if (!('Notification' in window)) {
                alert('当前浏览器不支持桌面通知');
                return;
            }
            const perm = await Notification.requestPermission();
            renderWeChatShell();
            await refreshWeChatContentOnly();
            if (perm === 'granted') {
                new Notification('✅ 微信重点提醒已开启', { body: '命中重点规则的消息将自动弹窗提醒' });
            }
        };
        document.getElementById('wxBtnTaskbarFlash').onclick = () => {
            const order = ['all', 'important', 'off'];
            wxFlashMode = order[(order.indexOf(wxFlashMode) + 1) % order.length];
            localStorage.setItem('wx_flash_mode', wxFlashMode);
            syncToolbarButtons();
        };
        document.getElementById('wxBtnMarkAllRead').onclick = async () => {
            await api('POST', '/api/wechat/messages/read', {
                account_id: wxState.account === 'all' ? '' : wxState.account,
            });
            await refreshWeChatContentOnly();
        };
        document.getElementById('wxBtnSettings').onclick = () => openWeChatSettingsModal('rules');

        document.querySelectorAll('#wxAccountTabs button').forEach(btn => {
            btn.onclick = async () => {
                wxState.account = btn.dataset.acc;
                wxState.selectedChat = null;
                syncToolbarButtons();
                await refreshWeChatContentOnly();
            };
        });
        document.querySelectorAll('#wxLevelTabs button').forEach(btn => {
            btn.onclick = async () => {
                wxState.level = btn.dataset.lvl;
                syncToolbarButtons();
                await refreshWeChatContentOnly();
            };
        });
        document.querySelectorAll('#wxViewTabs button').forEach(btn => {
            btn.onclick = async () => {
                wxState.viewMode = btn.dataset.mode;
                wxPref.viewMode = wxState.viewMode;
                syncToolbarButtons();
                await refreshWeChatContentOnly();
            };
        });

        let searchDebounce = null;
        document.getElementById('wxSearchInput').oninput = (e) => {
            wxState.search = e.target.value.trim();
            if (searchDebounce) clearTimeout(searchDebounce);
            searchDebounce = setTimeout(() => refreshWeChatContentOnly(), 220);
        };
    }

    function syncToolbarButtons() {
        const ttsBtn = document.getElementById('wxBtnTts');
        if (ttsBtn) {
            ttsBtn.textContent = ttsButtonLabel();
            const on = ttsCfg.mode !== 'off';
            ttsBtn.className = `px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition ${on ? 'bg-indigo-50 border-indigo-300 text-indigo-700 hover:bg-indigo-100' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'}`;
        }
        updateSpeakingIndicator();
        const pBtn = document.getElementById('wxBtnPrivacy');
        if (pBtn) {
            pBtn.textContent = wxPref.privacy ? '🙈 隐私模糊：开' : '👁️ 隐私模糊：关';
            pBtn.className = `px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition ${wxPref.privacy ? 'bg-amber-50 border-amber-300 text-amber-800' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'}`;
        }
        const sBtn = document.getElementById('wxBtnSound');
        if (sBtn) {
            sBtn.textContent = wxPref.sound ? '🔊 提示音：开' : '🔇 提示音：关';
            sBtn.className = `px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition ${wxPref.sound ? 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50' : 'bg-gray-100 border-gray-200 text-gray-400'}`;
        }
        const fBtn = document.getElementById('wxBtnTaskbarFlash');
        if (fBtn) {
            if (wxFlashMode === 'all') {
                fBtn.textContent = '🔴 任务栏变红：全部消息';
                fBtn.className = 'px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition bg-rose-50 border-rose-300 text-rose-700 hover:bg-rose-100';
            } else if (wxFlashMode === 'important') {
                fBtn.textContent = '🔴 任务栏变红：仅重点';
                fBtn.className = 'px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition bg-amber-50 border-amber-300 text-amber-800 hover:bg-amber-100';
            } else {
                fBtn.textContent = '⚪ 任务栏变红：关';
                fBtn.className = 'px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition bg-gray-100 border-gray-200 text-gray-400 hover:bg-gray-200';
            }
        }
        document.querySelectorAll('#wxAccountTabs button').forEach(b => {
            const active = b.dataset.acc === wxState.account;
            b.className = `px-3 py-1 rounded-lg text-xs font-medium cursor-pointer transition flex items-center gap-1.5 ${active ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-800'}`;
        });
        document.querySelectorAll('#wxLevelTabs button').forEach(b => {
            const active = b.dataset.lvl === wxState.level;
            b.className = `chip ${active ? 'chip-active' : 'chip-normal'}`;
        });
        document.querySelectorAll('#wxViewTabs button').forEach(b => {
            const active = b.dataset.mode === wxState.viewMode;
            b.className = `px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition ${active ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-800'}`;
        });
    }

    async function refreshWeChatContentOnly() {
        const params = new URLSearchParams();
        if (wxState.account !== 'all') params.set('account', wxState.account);
        if (wxState.level && wxState.level !== 'main') params.set('level', wxState.level);
        if (wxState.search) params.set('q', wxState.search);
        params.set('limit', '150');

        try {
            const reqs = [
                api('GET', '/api/wechat/summary'),
                api('GET', `/api/wechat/messages?${params.toString()}`),
            ];
            if (wxState.viewMode === 'chats') {
                const cp = new URLSearchParams();
                if (wxState.account !== 'all') cp.set('account', wxState.account);
                if (wxState.level === 'muted') cp.set('include_muted', '1');
                reqs.push(api('GET', `/api/wechat/chats?${cp.toString()}`));
            }
            const [sum, msgRes, chatRes] = await Promise.all(reqs);
            wxState.summary = sum;
            wxState.messages = msgRes.messages || [];
            if (chatRes) wxState.chats = chatRes.chats || [];

            updateDocumentTitleBadge(sum.important_unread || 0);
            renderWeChatHeaderStats(sum);
            renderWeChatBody();
        } catch (e) {
            const area = document.getElementById('wxBodyArea');
            if (area) area.innerHTML = `<div class="bg-red-50 text-red-600 p-4 rounded-xl text-sm">刷新失败：${wxEsc(e.message)}</div>`;
        }
    }

    function renderWeChatHeaderStats(sum) {
        const pill = document.getElementById('wxOnlinePill');
        if (pill) {
            pill.innerHTML = sum.online
                ? `<span class="inline-flex items-center gap-1 text-xs px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200"><span class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>手机在线${sum.last_device_info ? ' · ' + wxEsc(sum.last_device_info) : ''}</span>`
                : `<span class="inline-flex items-center gap-1 text-xs px-2.5 py-0.5 rounded-full bg-gray-100 text-gray-500"><span class="w-2 h-2 rounded-full bg-gray-400"></span>${sum.last_heartbeat ? '上次心跳 ' + wxEsc(wxRelTime(sum.last_heartbeat)) : '等待三星手机接入'}</span>`;
        }
        const impChip = document.getElementById('wxImpCountChip');
        if (impChip) {
            if (sum.important_unread > 0) {
                impChip.textContent = sum.important_unread;
                impChip.classList.remove('hidden');
            } else impChip.classList.add('hidden');
        }
        const unrChip = document.getElementById('wxUnreadCountChip');
        if (unrChip) {
            if (sum.unread_count > 0) {
                unrChip.textContent = sum.unread_count;
                unrChip.classList.remove('hidden');
            } else unrChip.classList.add('hidden');
        }

        const strip = document.getElementById('wxStatsStrip');
        if (!strip) return;
        const accs = sum.accounts || [];
        const a0 = accs[0] || { account_label: '微信 1（主号）', today_count: 0, unread_count: 0, important_count: 0 };
        const a1 = accs[1] || { account_label: '微信 2（分身）', today_count: 0, unread_count: 0, important_count: 0 };
        strip.innerHTML = `
            <div class="bg-white rounded-xl border border-gray-100 p-3.5 shadow-sm flex items-center justify-between">
                <div>
                    <div class="text-xs text-gray-400">未读重点提醒</div>
                    <div class="text-xl font-bold ${sum.important_unread > 0 ? 'text-rose-600' : 'text-gray-800'} mt-0.5">${sum.important_unread || 0}</div>
                </div>
                <div class="text-2xl">⭐</div>
            </div>
            <div class="bg-white rounded-xl border border-gray-100 p-3.5 shadow-sm flex items-center justify-between">
                <div>
                    <div class="text-xs text-gray-400">今日汇总 / 已静默</div>
                    <div class="text-xl font-bold text-gray-800 mt-0.5">${sum.today_count || 0} <span class="text-xs font-normal text-gray-400">/ 🔇 ${sum.muted_today || 0}</span></div>
                </div>
                <div class="text-2xl">📨</div>
            </div>
            <div class="bg-white rounded-xl border border-gray-100 p-3.5 shadow-sm flex items-center justify-between">
                <div class="min-w-0">
                    <div class="text-xs text-gray-400 flex items-center gap-1.5"><span class="w-2 h-2 rounded-full bg-emerald-500"></span><span class="truncate">${wxEsc(a0.account_label)}</span></div>
                    <div class="text-lg font-bold text-gray-800 mt-0.5">今日 ${a0.today_count || 0} <span class="text-xs font-normal text-gray-400">· 未读 ${a0.unread_count || 0}</span></div>
                </div>
            </div>
            <div class="bg-white rounded-xl border border-gray-100 p-3.5 shadow-sm flex items-center justify-between">
                <div class="min-w-0">
                    <div class="text-xs text-gray-400 flex items-center gap-1.5"><span class="w-2 h-2 rounded-full bg-sky-500"></span><span class="truncate">${wxEsc(a1.account_label)}</span></div>
                    <div class="text-lg font-bold text-gray-800 mt-0.5">今日 ${a1.today_count || 0} <span class="text-xs font-normal text-gray-400">· 未读 ${a1.unread_count || 0}</span></div>
                </div>
            </div>`;
    }

    function renderWeChatBody() {
        const area = document.getElementById('wxBodyArea');
        if (!area) return;

        if (wxState.viewMode === 'chats') {
            renderChatsSplitView(area);
            return;
        }
        renderTimelineView(area, wxState.messages);
    }

    function renderMessageCard(m) {
        const st = wxAccountStyle(m.account_id);
        const isImp = m.level === 'important';
        const isMuted = m.level === 'muted';
        const blurCls = wxPref.privacy ? 'blur-sm hover:blur-none transition-all duration-150 select-none' : '';
        const cardCls = isImp
            ? 'bg-rose-50/60 border-rose-200 border-l-4 border-l-rose-500'
            : (isMuted
                ? 'bg-gray-50/70 border-gray-200 border-l-4 border-l-gray-300 opacity-80'
                : `bg-white border-gray-100 border-l-4 ${st.bar}`);

        const showSender = m.is_group && m.sender && m.sender !== m.chat_title;

        return `
        <div class="rounded-xl border shadow-sm p-3.5 transition hover:shadow ${cardCls}" data-msg-id="${m.id}">
            <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2 min-w-0 flex-wrap">
                    <span class="px-2 py-0.5 rounded-full text-[11px] font-medium border ${st.badge} shrink-0">${wxEsc(m.account_label)}</span>
                    ${m.is_group ? '<span class="text-[11px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-500 shrink-0">群</span>' : ''}
                    <span class="font-bold text-sm text-gray-800 truncate">${wxEsc(m.chat_title)}</span>
                    ${showSender ? `<span class="text-xs text-gray-500">· ${wxEsc(m.sender)}</span>` : ''}
                    ${isImp ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-500 text-white">⭐ 重点${m.matched_rule_name ? ' · ' + wxEsc(m.matched_rule_name) : ''}</span>` : ''}
                    ${isMuted && m.matched_rule_name ? `<span class="px-2 py-0.5 rounded-full text-[11px] bg-gray-200 text-gray-600">🔇 ${wxEsc(m.matched_rule_name)}</span>` : ''}
                    ${!m.is_read ? '<span class="inline-block w-2 h-2 rounded-full bg-rose-500" title="未读"></span>' : ''}
                </div>
                <div class="flex items-center gap-1.5 text-xs text-gray-400 shrink-0">
                    <span>${wxEsc(wxTimeShort(m.msg_time))}</span>
                </div>
            </div>

            <div class="mt-2 text-sm text-gray-800 whitespace-pre-wrap break-words leading-relaxed ${blurCls}">${wxEsc(m.content)}</div>

            <div class="mt-2.5 pt-2 border-t border-black/5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div class="flex items-center gap-2.5">
                    ${!m.is_read ? `<button data-act="read" data-id="${m.id}" class="text-emerald-600 hover:underline cursor-pointer">标为已读</button>` : '<span class="text-gray-300">已读</span>'}
                    <button data-act="star" data-id="${m.id}" class="${m.is_starred ? 'text-amber-500 font-semibold' : 'text-gray-400 hover:text-amber-500'} cursor-pointer">${m.is_starred ? '★ 已收藏' : '☆ 收藏'}</button>
                    <button data-act="speak" data-id="${m.id}" class="text-indigo-600 hover:text-indigo-800 cursor-pointer" title="立即朗读这条消息">🔊 朗读</button>
                </div>
                <div class="flex items-center gap-2.5 text-gray-400">
                    <button data-act="watch-tts" data-chat="${wxEsc(m.chat_title)}" class="${isTargetWatched(m.chat_title) ? 'text-indigo-600 font-semibold' : 'hover:text-indigo-600'} cursor-pointer" title="将此微信好友/群加入或移出自动语音朗读名单">${isTargetWatched(m.chat_title) ? '🗣️ 自动朗读中' : '🗣️ 自动读TA'}</button>
                    <button data-act="quick-imp" data-acc="${wxEsc(m.account_id)}" data-chat="${wxEsc(m.chat_title)}" class="hover:text-rose-600 cursor-pointer" title="将此会话加入重点提醒规则">⭐ 设为重点</button>
                    <button data-act="quick-mute" data-acc="${wxEsc(m.account_id)}" data-chat="${wxEsc(m.chat_title)}" class="hover:text-gray-700 cursor-pointer" title="将此会话加入自动过滤规则">🔇 静默此会话</button>
                    <button data-act="del" data-id="${m.id}" class="hover:text-red-500 cursor-pointer">删除</button>
                </div>
            </div>
        </div>`;
    }

    function renderTimelineView(area, list) {
        if (!list || list.length === 0) {
            area.innerHTML = `
            <div class="bg-white rounded-2xl border border-gray-100 p-12 text-center space-y-3 shadow-sm">
                <div class="text-4xl">💬</div>
                <div class="text-gray-700 font-semibold">当前筛选条件下暂无消息</div>
                <p class="text-xs text-gray-400 max-w-md mx-auto">安装并打开三星 S24 上的「微信消息桥」App，填入本机局域网地址和口令后，两个微信的通知会自动实时汇总到这里。</p>
                <div class="pt-2 flex items-center justify-center gap-2">
                    <button id="wxEmptyOpenCfg" class="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium cursor-pointer">📱 查看手机连接配置</button>
                    <button id="wxEmptyTestMsg" class="px-4 py-2 rounded-lg border border-gray-200 hover:bg-gray-50 text-gray-700 text-xs font-medium cursor-pointer">🧪 发送模拟测试消息</button>
                </div>
            </div>`;
            const cfgBtn = document.getElementById('wxEmptyOpenCfg');
            if (cfgBtn) cfgBtn.onclick = () => openWeChatSettingsModal('connect');
            const testBtn = document.getElementById('wxEmptyTestMsg');
            if (testBtn) testBtn.onclick = sendMockTestMessage;
            return;
        }

        area.innerHTML = `<div class="space-y-2.5">${list.map(renderMessageCard).join('')}</div>`;
        bindMessageCardActions(area);
    }

    function renderChatsSplitView(area) {
        const chats = wxState.chats || [];
        if (chats.length === 0) {
            renderTimelineView(area, []);
            return;
        }
        if (!wxState.selectedChat || !chats.some(c => c.account_id === wxState.selectedChat.account_id && c.chat_title === wxState.selectedChat.chat_title)) {
            wxState.selectedChat = { account_id: chats[0].account_id, chat_title: chats[0].chat_title };
        }
        const cur = wxState.selectedChat;
        const chatMsgs = (wxState.messages || []).filter(m => m.account_id === cur.account_id && m.chat_title === cur.chat_title);

        const listHtml = chats.map(c => {
            const active = c.account_id === cur.account_id && c.chat_title === cur.chat_title;
            const st = wxAccountStyle(c.account_id);
            const blurCls = wxPref.privacy ? 'blur-sm' : '';
            return `
            <button data-select-chat-acc="${wxEsc(c.account_id)}" data-select-chat-title="${wxEsc(c.chat_title)}"
                class="w-full text-left p-3 border-b border-gray-100 transition cursor-pointer ${active ? 'bg-emerald-50/70 border-l-4 border-l-emerald-500' : 'hover:bg-gray-50 border-l-4 border-l-transparent'}">
                <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-1.5 min-w-0">
                        <span class="w-2 h-2 rounded-full ${st.dot} shrink-0"></span>
                        <span class="font-semibold text-sm text-gray-800 truncate">${wxEsc(c.chat_title)}</span>
                    </div>
                    <span class="text-[11px] text-gray-400 shrink-0">${wxEsc(wxTimeShort(c.last_msg_time))}</span>
                </div>
                <div class="flex items-center justify-between gap-2 mt-1">
                    <span class="text-xs text-gray-500 truncate ${blurCls}">${wxEsc(c.last_content)}</span>
                    <div class="flex items-center gap-1 shrink-0">
                        ${c.important_count > 0 ? `<span class="px-1.5 py-0.2 rounded-full bg-rose-500 text-white text-[10px] font-bold">⭐${c.important_count}</span>` : ''}
                        ${c.unread_count > 0 ? `<span class="px-1.5 py-0.2 rounded-full bg-emerald-600 text-white text-[10px]">${c.unread_count}</span>` : ''}
                    </div>
                </div>
            </button>`;
        }).join('');

        area.innerHTML = `
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div class="lg:col-span-4 bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden max-h-[72vh] overflow-y-auto">
                ${listHtml}
            </div>
            <div class="lg:col-span-8 space-y-3">
                <div class="bg-white rounded-xl border border-gray-100 shadow-sm px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                    <div class="font-bold text-gray-800 flex items-center gap-2">
                        <span class="w-2.5 h-2.5 rounded-full ${wxAccountStyle(cur.account_id).dot}"></span>
                        <span>${wxEsc(cur.chat_title)}</span>
                    </div>
                    <div class="flex items-center gap-2 text-xs flex-wrap">
                        <button id="wxChatWatchTts" class="px-2.5 py-1 rounded-lg cursor-pointer ${isTargetWatched(cur.chat_title) ? 'bg-indigo-100 text-indigo-700 font-semibold' : 'bg-indigo-50 hover:bg-indigo-100 text-indigo-700'}">${isTargetWatched(cur.chat_title) ? '🗣️ 自动朗读中' : '🗣️ 自动读此好友'}</button>
                        <button id="wxChatMarkRead" class="px-2.5 py-1 rounded-lg border border-gray-200 hover:bg-gray-50 text-gray-600 cursor-pointer">✅ 标此会话已读</button>
                        <button id="wxChatMakeImp" class="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 cursor-pointer">⭐ 设为重点</button>
                        <button id="wxChatMakeMute" class="px-2.5 py-1 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-600 cursor-pointer">🔇 静默此会话</button>
                    </div>
                </div>
                <div id="wxChatMsgList" class="space-y-2.5 max-h-[64vh] overflow-y-auto pr-1">
                    ${chatMsgs.length ? chatMsgs.map(renderMessageCard).join('') : '<div class="bg-white rounded-xl p-8 text-center text-xs text-gray-400">当前筛选下该会话无消息</div>'}
                </div>
            </div>
        </div>`;

        area.querySelectorAll('[data-select-chat-acc]').forEach(btn => {
            btn.onclick = () => {
                wxState.selectedChat = {
                    account_id: btn.dataset.selectChatAcc,
                    chat_title: btn.dataset.selectChatTitle,
                };
                renderChatsSplitView(area);
            };
        });
        document.getElementById('wxChatWatchTts').onclick = () => toggleWatchTarget(cur.chat_title);
        document.getElementById('wxChatMarkRead').onclick = async () => {
            await api('POST', '/api/wechat/messages/read', { account_id: cur.account_id, chat_title: cur.chat_title });
            await refreshWeChatContentOnly();
        };
        document.getElementById('wxChatMakeImp').onclick = () => quickCreateRule(cur.account_id, cur.chat_title, 'important');
        document.getElementById('wxChatMakeMute').onclick = () => quickCreateRule(cur.account_id, cur.chat_title, 'mute');

        bindMessageCardActions(document.getElementById('wxChatMsgList'));
    }

    function bindMessageCardActions(root) {
        if (!root) return;
        root.querySelectorAll('[data-act]').forEach(btn => {
            btn.onclick = async () => {
                const act = btn.dataset.act;
                const id = Number(btn.dataset.id);
                if (act === 'read') {
                    await api('POST', '/api/wechat/messages/read', { id });
                    await refreshWeChatContentOnly();
                } else if (act === 'star') {
                    await api('POST', `/api/wechat/messages/${id}/star`, {});
                    await refreshWeChatContentOnly();
                } else if (act === 'del') {
                    await api('DELETE', `/api/wechat/messages/${id}`);
                    await refreshWeChatContentOnly();
                } else if (act === 'speak') {
                    const msg = (wxState.messages || []).find(x => x.id === id);
                    if (msg) speakTextNow(formatSpeakText(msg, ttsCfg), true);
                } else if (act === 'watch-tts') {
                    toggleWatchTarget(btn.dataset.chat);
                } else if (act === 'quick-imp') {
                    await quickCreateRule(btn.dataset.acc, btn.dataset.chat, 'important');
                } else if (act === 'quick-mute') {
                    await quickCreateRule(btn.dataset.acc, btn.dataset.chat, 'mute');
                }
            };
        });
    }

    async function quickCreateRule(accountId, chatTitle, action) {
        const isImp = action === 'important';
        const name = `${isImp ? '重点' : '静默'}：${chatTitle}`;
        await api('POST', '/api/wechat/rules', {
            name,
            enabled: true,
            action,
            priority: isImp ? 20 : 150,
            account_id: accountId,
            chat_pattern: chatTitle,
            sender_pattern: '',
            content_pattern: '',
            sound: isImp,
            desktop_notify: isImp,
        });
        await api('POST', '/api/wechat/rules/reapply', {});
        await refreshWeChatContentOnly();
    }

    async function sendMockTestMessage() {
        await api('POST', '/api/wechat/test-message', {
            account_id: wxState.account === 'dual' ? 'dual' : 'main',
            chat_title: wxState.account === 'dual' ? '工作项目群' : '家人群',
            sender: wxState.account === 'dual' ? '王经理' : '妈妈',
            is_group: true,
            content: '[有人@我] 模拟测试消息：验证重点高亮、提示音与实时推送',
        });
        await refreshWeChatContentOnly();
    }

    // ========== ⚙️ 规则与手机连接配置弹窗 ==========
    async function openWeChatSettingsModal(initialTab = 'rules') {
        const [rulesRes, settings] = await Promise.all([
            api('GET', '/api/wechat/rules'),
            api('GET', '/api/wechat/settings'),
        ]);
        wxState.settings = settings;
        let rules = rulesRes.rules || [];
        let activeTab = initialTab;
        let showToken = false;

        const overlay = document.createElement('div');
        overlay.className = 'fixed inset-0 z-[70] flex items-center justify-center modal-backdrop p-4';

        const close = () => overlay.remove();
        overlay.onclick = (e) => { if (e.target === overlay) close(); };

        async function renderModal() {
            const labels = settings.account_labels || { main: '微信 1（主号）', dual: '微信 2（分身）' };
            const urls = settings.lan_urls || ['http://localhost:8080'];
            const actionBadge = (act) => {
                if (act === 'important') return '<span class="px-2 py-0.5 rounded-full text-[11px] bg-rose-100 text-rose-700 font-semibold">⭐ 重点提醒</span>';
                if (act === 'drop') return '<span class="px-2 py-0.5 rounded-full text-[11px] bg-red-100 text-red-700 font-semibold">🗑️ 直接丢弃</span>';
                return '<span class="px-2 py-0.5 rounded-full text-[11px] bg-gray-200 text-gray-700 font-semibold">🔇 静默归档</span>';
            };

            const rulesTabHtml = `
            <div class="space-y-4">
                <div class="flex flex-wrap items-center justify-between gap-2 bg-emerald-50/70 border border-emerald-200 rounded-xl p-3 text-xs text-emerald-900">
                    <div>按优先级（数字越小越先匹配）命中第一条启用规则；多个关键词用逗号分隔，以 <code class="bg-white px-1 rounded">re:</code> 开头支持正则。</div>
                    <button id="wxReapplyBtn" class="px-3 py-1 rounded-lg bg-white border border-emerald-300 text-emerald-700 hover:bg-emerald-100 font-medium cursor-pointer shrink-0">♻️ 重新应用到历史消息</button>
                </div>

                <!-- 已有规则列表 -->
                <div class="space-y-2 max-h-60 overflow-y-auto pr-1">
                    ${rules.length === 0 ? '<div class="text-xs text-gray-400 py-4 text-center">暂无规则</div>' : rules.map(r => `
                    <div class="p-3 rounded-xl border border-gray-200 bg-white flex flex-wrap items-center justify-between gap-2">
                        <div class="space-y-1 min-w-0">
                            <div class="flex items-center gap-2 flex-wrap">
                                <span class="text-[11px] font-mono text-gray-400">#${r.priority}</span>
                                ${actionBadge(r.action)}
                                <span class="font-semibold text-sm text-gray-800">${wxEsc(r.name)}</span>
                                ${r.account_id ? `<span class="text-[11px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">${wxEsc(labels[r.account_id] || r.account_id)}</span>` : ''}
                            </div>
                            <div class="text-xs text-gray-500 flex flex-wrap gap-x-3 gap-y-0.5">
                                ${r.chat_pattern ? `<span>会话: <b>${wxEsc(r.chat_pattern)}</b></span>` : ''}
                                ${r.sender_pattern ? `<span>发言人: <b>${wxEsc(r.sender_pattern)}</b></span>` : ''}
                                ${r.content_pattern ? `<span>关键词: <b>${wxEsc(r.content_pattern)}</b></span>` : ''}
                            </div>
                        </div>
                        <div class="flex items-center gap-2 shrink-0 text-xs">
                            <button data-rule-toggle="${r.id}" class="px-2.5 py-1 rounded-lg border cursor-pointer ${r.enabled ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-gray-100 border-gray-200 text-gray-400'}">${r.enabled ? '已启用' : '已停用'}</button>
                            <button data-rule-del="${r.id}" class="px-2 py-1 rounded-lg text-red-500 hover:bg-red-50 cursor-pointer">删除</button>
                        </div>
                    </div>`).join('')}
                </div>

                <!-- 群消息关键词推送快捷配置 -->
                <div class="bg-sky-50/70 border border-sky-200 rounded-xl p-3.5 space-y-2.5">
                    <div class="flex items-center justify-between gap-2">
                        <div class="text-sm font-bold text-sky-900">📢 群消息关键词推送（一键配置）</div>
                        <span class="text-[11px] text-sky-700">指定群里出现自定义关键词才重点提醒/推送</span>
                    </div>
                    <datalist id="wxGroupChatList">
                        ${(wxState.chats || []).filter(c => c.is_group).map(c => `<option value="${wxEsc(c.chat_title)}"></option>`).join('')}
                    </datalist>
                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                        <input id="wxGrpKwChat" list="wxGroupChatList" type="text" placeholder="群名称（可选或手填，如：网球群）" class="px-3 py-2 border border-sky-200 bg-white rounded-lg">
                        <input id="wxGrpKwWords" type="text" placeholder="关键词，逗号分隔（如：缺人, 通知, @我）" class="px-3 py-2 border border-sky-200 bg-white rounded-lg">
                        <select id="wxGrpKwRest" class="px-3 py-2 border border-sky-200 bg-white rounded-lg">
                            <option value="drop">其余消息：直接丢弃（只推送含关键词）</option>
                            <option value="mute">其余消息：折叠进已过滤（不提醒）</option>
                            <option value="keep">其余消息：正常接收（关键词重点提醒）</option>
                        </select>
                    </div>
                    <div class="flex justify-end">
                        <button id="wxGrpKwAddBtn" class="px-4 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-medium cursor-pointer">一键生成群关键词规则</button>
                    </div>
                </div>

                <!-- 新增规则 -->
                <div class="border-t border-gray-100 pt-4 space-y-3">
                    <div class="text-sm font-bold text-gray-800">➕ 新增过滤 / 重点提醒规则</div>
                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                        <input id="wxRuleName" type="text" placeholder="规则名称（如：老板消息）" class="px-3 py-2 border border-gray-200 rounded-lg">
                        <select id="wxRuleAction" class="px-3 py-2 border border-gray-200 rounded-lg bg-white">
                            <option value="important">⭐ 重点提醒（高亮+弹窗+提示音）</option>
                            <option value="mute">🔇 自动过滤（折叠进已过滤，不计未读）</option>
                            <option value="drop">🗑️ 直接丢弃（不入库）</option>
                        </select>
                        <select id="wxRuleAccount" class="px-3 py-2 border border-gray-200 rounded-lg bg-white">
                            <option value="">全部微信账号</option>
                            <option value="main">仅 ${wxEsc(labels.main || '微信 1')}</option>
                            <option value="dual">仅 ${wxEsc(labels.dual || '微信 2')}</option>
                        </select>
                    </div>
                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                        <input id="wxRuleChat" type="text" placeholder="群名/联系人包含（逗号分隔）" class="px-3 py-2 border border-gray-200 rounded-lg">
                        <input id="wxRuleSender" type="text" placeholder="群内发言人包含（逗号分隔）" class="px-3 py-2 border border-gray-200 rounded-lg">
                        <input id="wxRuleContent" type="text" placeholder="消息关键词（逗号分隔或 re:正则）" class="px-3 py-2 border border-gray-200 rounded-lg">
                    </div>
                    <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div class="flex items-center gap-4">
                            <label class="inline-flex items-center gap-1.5 text-gray-600"><input id="wxRulePriority" type="number" value="50" class="w-16 px-2 py-1 border border-gray-200 rounded"> 优先级</label>
                            <label class="inline-flex items-center gap-1.5 text-gray-600"><input id="wxRuleSound" type="checkbox" checked> 提示音</label>
                            <label class="inline-flex items-center gap-1.5 text-gray-600"><input id="wxRuleDesktop" type="checkbox" checked> 桌面弹窗</label>
                        </div>
                        <button id="wxAddRuleBtn" class="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-medium cursor-pointer">保存规则</button>
                    </div>
                </div>
            </div>`;

            const maskedToken = settings.bridge_token
                ? (showToken ? settings.bridge_token : settings.bridge_token.slice(0, 4) + '••••••••••••' + settings.bridge_token.slice(-4))
                : '';

            const connectTabHtml = `
            <div class="space-y-4 text-xs">
                <div class="bg-blue-50/70 border border-blue-200 rounded-xl p-3.5 text-blue-900 space-y-1.5">
                    <div class="font-bold text-sm">📱 三星 S24 局域网直连参数</div>
                    <div>1. 在手机安装「微信消息桥」App，授予 <b>通知使用权</b>（只读，不碰微信进程）。</div>
                    <div>2. 填入下面的 <b>局域网服务器地址</b> 和 <b>安全口令</b>，点「测试连接」即可。</div>
                </div>

                <div class="space-y-2">
                    <div class="font-semibold text-gray-700">本机局域网地址（手机与电脑需在同一局域网）</div>
                    <div class="space-y-1.5">
                        ${urls.map(u => `
                        <div class="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-gray-50 border border-gray-200 font-mono">
                            <span class="text-gray-800">${wxEsc(u)}</span>
                            <button data-copy="${wxEsc(u)}" class="px-2.5 py-1 rounded bg-white border border-gray-200 hover:bg-gray-100 text-gray-700 cursor-pointer font-sans">复制</button>
                        </div>`).join('')}
                    </div>
                </div>

                <div class="space-y-2">
                    <div class="flex items-center justify-between">
                        <span class="font-semibold text-gray-700">安全口令（Bridge Token，防止局域网误推）</span>
                        <label class="inline-flex items-center gap-1.5 text-gray-600 cursor-pointer">
                            <input id="wxRequireTokenChk" type="checkbox" ${settings.require_token ? 'checked' : ''}> 强制校验口令（推荐）
                        </label>
                    </div>
                    <div class="flex items-center gap-2">
                        <div class="flex-1 px-3 py-2 rounded-lg bg-gray-50 border border-gray-200 font-mono text-gray-800 break-all">${wxEsc(maskedToken)}</div>
                        <button id="wxToggleTokBtn" class="px-2.5 py-2 rounded-lg border border-gray-200 hover:bg-gray-50 cursor-pointer">${showToken ? '隐藏' : '显示'}</button>
                        <button data-copy="${wxEsc(settings.bridge_token || '')}" class="px-2.5 py-2 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 hover:bg-emerald-100 cursor-pointer">复制</button>
                        <button id="wxRotateTokBtn" class="px-2.5 py-2 rounded-lg border border-amber-200 text-amber-700 hover:bg-amber-50 cursor-pointer">重置</button>
                    </div>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-gray-100">
                    <div>
                        <label class="block text-gray-600 mb-1 font-medium">🟢 主微信显示名称（main）</label>
                        <input id="wxLabelMain" type="text" value="${wxEsc(labels.main || '微信 1（主号）')}" class="w-full px-3 py-2 border border-gray-200 rounded-lg">
                    </div>
                    <div>
                        <label class="block text-gray-600 mb-1 font-medium">🔵 分身微信显示名称（dual）</label>
                        <input id="wxLabelDual" type="text" value="${wxEsc(labels.dual || '微信 2（分身）')}" class="w-full px-3 py-2 border border-gray-200 rounded-lg">
                    </div>
                </div>

                <div class="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-gray-100">
                    <label class="inline-flex items-center gap-2 text-gray-600">
                        自动清理非收藏消息：保留
                        <input id="wxRetentionDays" type="number" min="0" max="3650" value="${settings.retention_days ?? 30}" class="w-16 px-2 py-1 border border-gray-200 rounded-lg text-center">
                        天（0 = 不自动清理）
                    </label>
                    <button id="wxSaveSettingsBtn" class="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-medium cursor-pointer">保存配置</button>
                </div>

                <div class="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-gray-100">
                    <div class="flex items-center gap-2">
                        <button id="wxSendTestBtn" class="px-3 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 cursor-pointer">🧪 发送模拟测试消息</button>
                    </div>
                    <div class="flex items-center gap-2">
                        <button id="wxClearMutedBtn" class="px-3 py-1.5 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 cursor-pointer">清空已过滤</button>
                        <button id="wxClearAllBtn" class="px-3 py-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer">清空非收藏消息</button>
                    </div>
                </div>
            </div>`;

            const voices = getZhVoices();
            const recentContacts = Array.from(new Set([
                ...(wxState.chats || []).map(c => c.chat_title),
                ...(wxState.messages || []).map(m => m.chat_title),
            ].filter(Boolean))).slice(0, 24);

            const ttsTabHtml = `
            <div class="space-y-4 text-xs">
                <div class="bg-indigo-50/70 border border-indigo-200 rounded-xl p-3.5 text-indigo-900 space-y-1">
                    <div class="font-bold text-sm">🗣️ 浏览器本地语音朗读（零外网调用）</div>
                    <div>收到微信新消息时由本机浏览器直接语音念出文本内容，支持「朗读全部」或「仅朗读指定微信好友/群」。</div>
                </div>

                <!-- 朗读范围模式 -->
                <div class="space-y-2">
                    <div class="font-semibold text-gray-700">自动朗读范围</div>
                    <div class="grid grid-cols-2 sm:grid-cols-4 gap-2" id="wxTtsModeGrid">
                        ${[
                            { k: 'off', label: '🔇 关闭自动朗读', desc: '仅手动点击朗读' },
                            { k: 'all', label: '📢 朗读所有消息', desc: '全部非静默消息' },
                            { k: 'targets', label: '👤 指定好友 / 群', desc: '只读下方白名单' },
                            { k: 'important', label: '⭐ 仅重点提醒', desc: '只读命中重点规则' },
                        ].map(item => `
                        <button type="button" data-tts-mode="${item.k}" class="text-left p-2.5 rounded-xl border transition cursor-pointer ${ttsCfg.mode === item.k ? 'bg-indigo-50 border-indigo-400 text-indigo-900 ring-1 ring-indigo-300' : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'}">
                            <div class="font-semibold">${item.label}</div>
                            <div class="text-[11px] text-gray-500 mt-0.5">${item.desc}</div>
                        </button>`).join('')}
                    </div>
                </div>

                <!-- 指定微信好友 / 群白名单 -->
                <div class="space-y-2 p-3.5 rounded-xl bg-gray-50 border border-gray-200">
                    <div class="flex items-center justify-between">
                        <span class="font-semibold text-gray-800">指定朗读的微信好友 / 群（共 ${ttsCfg.targets.length} 个）</span>
                        ${ttsCfg.targets.length ? '<button id="wxTtsClearTargets" class="text-red-500 hover:underline cursor-pointer">清空名单</button>' : ''}
                    </div>
                    <div class="flex gap-2">
                        <input id="wxTtsTargetInput" type="text" placeholder="输入好友备注名或群名（支持包含匹配），回车添加" class="flex-1 px-3 py-2 border border-gray-200 rounded-lg bg-white">
                        <button id="wxTtsAddTargetBtn" class="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-medium cursor-pointer shrink-0">添加</button>
                    </div>
                    <div class="flex flex-wrap gap-1.5 pt-1">
                        ${ttsCfg.targets.length === 0
                            ? '<span class="text-gray-400">尚未添加指定好友。可直接点下面最近联系人，或在消息卡片上点「🗣️ 自动读TA」。</span>'
                            : ttsCfg.targets.map(t => `
                            <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-100 text-indigo-800 font-medium">
                                <span>${wxEsc(t)}</span>
                                <button data-tts-rm="${wxEsc(t)}" class="hover:text-red-600 cursor-pointer font-bold">×</button>
                            </span>`).join('')}
                    </div>
                    ${recentContacts.length ? `
                    <div class="pt-2 border-t border-gray-200/70 space-y-1.5">
                        <div class="text-[11px] text-gray-500">快捷勾选最近联系人 / 群：</div>
                        <div class="flex flex-wrap gap-1.5">
                            ${recentContacts.map(name => {
                                const on = isTargetWatched(name);
                                return `<button type="button" data-tts-quick="${wxEsc(name)}" class="px-2.5 py-1 rounded-full border text-[11px] cursor-pointer transition ${on ? 'bg-indigo-600 border-indigo-600 text-white' : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-100'}">${on ? '✓ ' : '+ '}${wxEsc(name)}</button>`;
                            }).join('')}
                        </div>
                    </div>` : ''}
                </div>

                <!-- 账号与语音参数 -->
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <label class="block text-gray-600 mb-1 font-medium">朗读哪个微信账号</label>
                        <select id="wxTtsAccount" class="w-full px-3 py-2 border border-gray-200 rounded-lg bg-white">
                            <option value="all" ${ttsCfg.account === 'all' ? 'selected' : ''}>全部两个微信</option>
                            <option value="main" ${ttsCfg.account === 'main' ? 'selected' : ''}>仅 ${wxEsc(labels.main || '微信 1')}</option>
                            <option value="dual" ${ttsCfg.account === 'dual' ? 'selected' : ''}>仅 ${wxEsc(labels.dual || '微信 2')}</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-gray-600 mb-1 font-medium">系统语音音色</label>
                        <select id="wxTtsVoice" class="w-full px-3 py-2 border border-gray-200 rounded-lg bg-white">
                            <option value="">自动选择最佳中文语音</option>
                            ${voices.map(v => `<option value="${wxEsc(v.voiceURI)}" ${ttsCfg.voiceURI === v.voiceURI ? 'selected' : ''}>${wxEsc(v.name)} (${wxEsc(v.lang)})</option>`).join('')}
                        </select>
                    </div>
                </div>

                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label class="block text-gray-600">
                        <div class="flex justify-between mb-1"><span>语速</span><span id="wxTtsRateVal" class="font-mono">${ttsCfg.rate.toFixed(1)}x</span></div>
                        <input id="wxTtsRate" type="range" min="0.7" max="1.8" step="0.1" value="${ttsCfg.rate}" class="w-full accent-indigo-600">
                    </label>
                    <label class="block text-gray-600">
                        <div class="flex justify-between mb-1"><span>音量</span><span id="wxTtsVolVal" class="font-mono">${Math.round(ttsCfg.volume * 100)}%</span></div>
                        <input id="wxTtsVol" type="range" min="0.2" max="1" step="0.1" value="${ttsCfg.volume}" class="w-full accent-indigo-600">
                    </label>
                </div>

                <div class="p-3 rounded-xl bg-amber-50/70 border border-amber-200 space-y-2">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <label class="inline-flex items-center gap-1.5 font-semibold text-amber-900 cursor-pointer">
                            <input id="wxTtsRepeatUnread" type="checkbox" ${ttsCfg.repeatUnread ? 'checked' : ''}>
                            🔁 白名单好友未读时循环朗读提醒
                        </label>
                        <label class="inline-flex items-center gap-1.5 text-amber-900">
                            每
                            <input id="wxTtsRepeatMinutes" type="number" min="1" max="120" value="${ttsCfg.repeatMinutes || 5}" class="w-14 px-2 py-0.5 border border-amber-300 rounded-lg bg-white text-center font-mono">
                            分钟循环一次
                        </label>
                    </div>
                    <div class="text-[11px] text-amber-800">只要白名单内好友的消息在网页端未点「标为已读」，就会按此间隔持续循环语音提醒，直到标记已读后自动停止。</div>
                </div>

                <div class="flex flex-wrap items-center gap-4 pt-1">
                    <label class="inline-flex items-center gap-1.5 text-gray-700 cursor-pointer">
                        <input id="wxTtsPausePrivacy" type="checkbox" ${ttsCfg.pauseInPrivacy ? 'checked' : ''}>
                        开启「隐私模糊模式」时暂停自动朗读（防工位公放）
                    </label>
                    <label class="inline-flex items-center gap-1.5 text-gray-700 cursor-pointer">
                        <input id="wxTtsSpeakAcc" type="checkbox" ${ttsCfg.speakAccount ? 'checked' : ''}>
                        朗读前播报微信账号名
                    </label>
                </div>

                <div class="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-gray-100">
                    <div class="flex items-center gap-2">
                        <button id="wxTtsTestBtn" class="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-medium cursor-pointer">🔊 试听朗读</button>
                        <button id="wxTtsStopBtn" class="px-3 py-2 rounded-lg border border-gray-200 hover:bg-gray-50 text-gray-700 cursor-pointer">⏹ 停止</button>
                    </div>
                    <span class="text-[11px] text-gray-400">修改即自动保存到本机浏览器</span>
                </div>
            </div>`;

            overlay.innerHTML = `
            <div class="bg-white rounded-2xl shadow-2xl w-[740px] max-w-[96vw] max-h-[90vh] flex flex-col overflow-hidden" onclick="event.stopPropagation()">
                <div class="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
                    <div class="flex items-center gap-1.5 flex-wrap">
                        <button data-tab="rules" class="px-3 py-1.5 rounded-lg text-sm font-semibold cursor-pointer ${activeTab === 'rules' ? 'bg-emerald-50 text-emerald-700' : 'text-gray-500 hover:bg-gray-50'}">🛡️ 过滤与重点规则</button>
                        <button data-tab="tts" class="px-3 py-1.5 rounded-lg text-sm font-semibold cursor-pointer ${activeTab === 'tts' ? 'bg-indigo-50 text-indigo-700' : 'text-gray-500 hover:bg-gray-50'}">🗣️ 语音朗读</button>
                        <button data-tab="connect" class="px-3 py-1.5 rounded-lg text-sm font-semibold cursor-pointer ${activeTab === 'connect' ? 'bg-emerald-50 text-emerald-700' : 'text-gray-500 hover:bg-gray-50'}">📱 手机连接与安全</button>
                    </div>
                    <button id="wxModalClose" class="text-gray-400 hover:text-gray-700 text-lg cursor-pointer px-2">✕</button>
                </div>
                <div class="p-5 overflow-y-auto">${activeTab === 'rules' ? rulesTabHtml : (activeTab === 'tts' ? ttsTabHtml : connectTabHtml)}</div>
            </div>`;

            overlay.querySelector('#wxModalClose').onclick = close;
            overlay.querySelectorAll('[data-tab]').forEach(b => {
                b.onclick = () => { activeTab = b.dataset.tab; renderModal(); };
            });

            overlay.querySelectorAll('[data-copy]').forEach(b => {
                b.onclick = async () => {
                    try {
                        await navigator.clipboard.writeText(b.dataset.copy);
                        const orig = b.textContent;
                        b.textContent = '已复制 ✓';
                        setTimeout(() => { b.textContent = orig; }, 1200);
                    } catch (_) {
                        prompt('请手动复制：', b.dataset.copy);
                    }
                };
            });

            if (activeTab === 'rules') {
                overlay.querySelector('#wxReapplyBtn').onclick = async () => {
                    const res = await api('POST', '/api/wechat/rules/reapply', {});
                    alert(`已按最新规则重新归类 ${res.updated || 0} 条消息`);
                    await refreshWeChatContentOnly();
                };
                overlay.querySelector('#wxGrpKwAddBtn').onclick = async () => {
                    const chat = overlay.querySelector('#wxGrpKwChat').value.trim();
                    const words = overlay.querySelector('#wxGrpKwWords').value.trim();
                    const rest = overlay.querySelector('#wxGrpKwRest').value;
                    if (!chat) return alert('请填写或选择一个群名称');
                    if (!words) return alert('请填写至少一个关键词（多个用逗号分隔）');
                    await api('POST', '/api/wechat/rules', {
                        name: `群关键词推送: ${chat}`,
                        enabled: true,
                        action: 'important',
                        priority: 10,
                        account_id: '',
                        chat_pattern: chat,
                        sender_pattern: '',
                        content_pattern: words,
                        sound: true,
                        desktop_notify: true,
                    });
                    if (rest === 'drop' || rest === 'mute') {
                        await api('POST', '/api/wechat/rules', {
                            name: `群其余消息${rest === 'drop' ? '丢弃' : '静音'}: ${chat}`,
                            enabled: true,
                            action: rest,
                            priority: 60,
                            account_id: '',
                            chat_pattern: chat,
                            sender_pattern: '',
                            content_pattern: '',
                            sound: false,
                            desktop_notify: false,
                        });
                    }
                    rules = (await api('GET', '/api/wechat/rules')).rules || [];
                    await renderModal();
                };
                overlay.querySelector('#wxAddRuleBtn').onclick = async () => {
                    const name = overlay.querySelector('#wxRuleName').value.trim();
                    const chat = overlay.querySelector('#wxRuleChat').value.trim();
                    const sender = overlay.querySelector('#wxRuleSender').value.trim();
                    const content = overlay.querySelector('#wxRuleContent').value.trim();
                    const acc = overlay.querySelector('#wxRuleAccount').value;
                    if (!name) return alert('请填写规则名称');
                    if (!acc && !chat && !sender && !content) return alert('请至少填写一个匹配条件（账号、会话、发言人或关键词）');
                    await api('POST', '/api/wechat/rules', {
                        name,
                        enabled: true,
                        action: overlay.querySelector('#wxRuleAction').value,
                        priority: Number(overlay.querySelector('#wxRulePriority').value) || 50,
                        account_id: acc,
                        chat_pattern: chat,
                        sender_pattern: sender,
                        content_pattern: content,
                        sound: overlay.querySelector('#wxRuleSound').checked,
                        desktop_notify: overlay.querySelector('#wxRuleDesktop').checked,
                    });
                    rules = (await api('GET', '/api/wechat/rules')).rules || [];
                    await renderModal();
                };
                overlay.querySelectorAll('[data-rule-toggle]').forEach(b => {
                    b.onclick = async () => {
                        const r = rules.find(x => x.id === Number(b.dataset.ruleToggle));
                        if (!r) return;
                        await api('PUT', `/api/wechat/rules/${r.id}`, { ...r, enabled: !r.enabled });
                        rules = (await api('GET', '/api/wechat/rules')).rules || [];
                        await renderModal();
                    };
                });
                overlay.querySelectorAll('[data-rule-del]').forEach(b => {
                    b.onclick = async () => {
                        if (!confirm('确定删除这条规则？')) return;
                        await api('DELETE', `/api/wechat/rules/${Number(b.dataset.ruleDel)}`);
                        rules = (await api('GET', '/api/wechat/rules')).rules || [];
                        await renderModal();
                    };
                });
            } else if (activeTab === 'tts') {
                const saveAndRefreshTts = (rerender = false) => {
                    saveTtsConfig(ttsCfg);
                    syncToolbarButtons();
                    renderWeChatBody();
                    if (rerender) renderModal();
                };
                overlay.querySelectorAll('[data-tts-mode]').forEach(b => {
                    b.onclick = () => {
                        ttsCfg.mode = b.dataset.ttsMode;
                        if (ttsCfg.mode === 'off') stopAllSpeech();
                        saveAndRefreshTts(true);
                    };
                });
                const addTargetFromInput = () => {
                    const inp = overlay.querySelector('#wxTtsTargetInput');
                    const raw = (inp?.value || '').trim();
                    if (!raw) return;
                    const parts = raw.split(/[,，\n;；]+/).map(s => s.trim()).filter(Boolean);
                    for (const p of parts) {
                        if (!ttsCfg.targets.some(t => t.toLowerCase() === p.toLowerCase())) {
                            ttsCfg.targets.push(p);
                        }
                    }
                    if (ttsCfg.mode === 'off') ttsCfg.mode = 'targets';
                    saveAndRefreshTts(true);
                };
                overlay.querySelector('#wxTtsAddTargetBtn').onclick = addTargetFromInput;
                overlay.querySelector('#wxTtsTargetInput').onkeydown = (e) => {
                    if (e.key === 'Enter') { e.preventDefault(); addTargetFromInput(); }
                };
                const clrBtn = overlay.querySelector('#wxTtsClearTargets');
                if (clrBtn) {
                    clrBtn.onclick = () => { ttsCfg.targets = []; saveAndRefreshTts(true); };
                }
                overlay.querySelectorAll('[data-tts-rm]').forEach(b => {
                    b.onclick = () => {
                        const target = b.dataset.ttsRm.toLowerCase();
                        ttsCfg.targets = ttsCfg.targets.filter(t => t.toLowerCase() !== target);
                        saveAndRefreshTts(true);
                    };
                });
                overlay.querySelectorAll('[data-tts-quick]').forEach(b => {
                    b.onclick = () => {
                        toggleWatchTarget(b.dataset.ttsQuick);
                        renderModal();
                    };
                });
                overlay.querySelector('#wxTtsAccount').onchange = (e) => {
                    ttsCfg.account = e.target.value;
                    saveAndRefreshTts(false);
                };
                overlay.querySelector('#wxTtsVoice').onchange = (e) => {
                    ttsCfg.voiceURI = e.target.value;
                    saveAndRefreshTts(false);
                };
                overlay.querySelector('#wxTtsRate').oninput = (e) => {
                    ttsCfg.rate = Number(e.target.value) || 1.1;
                    overlay.querySelector('#wxTtsRateVal').textContent = ttsCfg.rate.toFixed(1) + 'x';
                    saveAndRefreshTts(false);
                };
                overlay.querySelector('#wxTtsVol').oninput = (e) => {
                    ttsCfg.volume = Number(e.target.value) || 1.0;
                    overlay.querySelector('#wxTtsVolVal').textContent = Math.round(ttsCfg.volume * 100) + '%';
                    saveAndRefreshTts(false);
                };
                overlay.querySelector('#wxTtsRepeatUnread').onchange = (e) => {
                    ttsCfg.repeatUnread = e.target.checked;
                    if (!ttsCfg.repeatUnread) repeatLastAt.clear();
                    saveAndRefreshTts(false);
                };
                overlay.querySelector('#wxTtsRepeatMinutes').onchange = (e) => {
                    const v = Math.max(1, Math.min(120, Number(e.target.value) || 5));
                    ttsCfg.repeatMinutes = v;
                    e.target.value = String(v);
                    saveAndRefreshTts(false);
                };
                overlay.querySelector('#wxTtsPausePrivacy').onchange = (e) => {
                    ttsCfg.pauseInPrivacy = e.target.checked;
                    saveAndRefreshTts(false);
                };
                overlay.querySelector('#wxTtsSpeakAcc').onchange = (e) => {
                    ttsCfg.speakAccount = e.target.checked;
                    saveAndRefreshTts(false);
                };
                overlay.querySelector('#wxTtsTestBtn').onclick = () => {
                    speakTextNow('微信消息语音朗读测试：星哥说，下午三点开会，记得准时参加。', true);
                };
                overlay.querySelector('#wxTtsStopBtn').onclick = () => stopAllSpeech();
            } else {
                overlay.querySelector('#wxToggleTokBtn').onclick = () => {
                    showToken = !showToken;
                    renderModal();
                };
                overlay.querySelector('#wxRotateTokBtn').onclick = async () => {
                    if (!confirm('重置口令后，手机 App 需要同步更新新口令。确定重置吗？')) return;
                    const res = await api('POST', '/api/wechat/settings/rotate-token', {});
                    settings.bridge_token = res.bridge_token;
                    showToken = true;
                    renderModal();
                };
                overlay.querySelector('#wxSaveSettingsBtn').onclick = async () => {
                    const updated = await api('PUT', '/api/wechat/settings', {
                        require_token: overlay.querySelector('#wxRequireTokenChk').checked,
                        retention_days: Number(overlay.querySelector('#wxRetentionDays').value) || 0,
                        account_labels: {
                            main: overlay.querySelector('#wxLabelMain').value.trim() || '微信 1（主号）',
                            dual: overlay.querySelector('#wxLabelDual').value.trim() || '微信 2（分身）',
                        },
                    });
                    Object.assign(settings, updated);
                    wxState.settings = updated;
                    alert('配置已保存');
                    renderWeChatShell();
                    await refreshWeChatContentOnly();
                };
                overlay.querySelector('#wxSendTestBtn').onclick = async () => {
                    await sendMockTestMessage();
                };
                overlay.querySelector('#wxClearMutedBtn').onclick = async () => {
                    if (!confirm('确定清空所有已过滤的静默消息？')) return;
                    await api('POST', '/api/wechat/messages/clear', { scope: 'muted' });
                    await refreshWeChatContentOnly();
                };
                overlay.querySelector('#wxClearAllBtn').onclick = async () => {
                    if (!confirm('确定清空所有未收藏的历史消息？')) return;
                    await api('POST', '/api/wechat/messages/clear', { scope: 'all_unstarred' });
                    await refreshWeChatContentOnly();
                };
            }
        }

        document.body.appendChild(overlay);
        await renderModal();
    }
})();
