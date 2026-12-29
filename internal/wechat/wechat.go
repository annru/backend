// Package wechat 提供局域网双微信通知汇总模块（纯只读接收、规则过滤、重点提醒、SSE 实时推送）。
// 数据独立存放在 storage/wechat.db，与主业务数据库物理隔离。
package wechat

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Message struct {
	ID              int64  `json:"id"`
	DedupKey        string `json:"dedup_key,omitempty"`
	AccountID       string `json:"account_id"`
	AccountLabel    string `json:"account_label"`
	ChatTitle       string `json:"chat_title"`
	Sender          string `json:"sender"`
	IsGroup         bool   `json:"is_group"`
	Content         string `json:"content"`
	MsgTime         int64  `json:"msg_time"`
	ReceivedAt      int64  `json:"received_at"`
	Level           string `json:"level"` // important / normal / muted
	MatchedRuleID   int64  `json:"matched_rule_id"`
	MatchedRuleName string `json:"matched_rule_name"`
	Sound           bool   `json:"sound"`
	DesktopNotify   bool   `json:"desktop_notify"`
	IsRead          bool   `json:"is_read"`
	IsStarred       bool   `json:"is_starred"`
}

type Rule struct {
	ID             int64  `json:"id"`
	Name           string `json:"name"`
	Enabled        bool   `json:"enabled"`
	Action         string `json:"action"` // important / mute / drop
	Priority       int    `json:"priority"`
	AccountID      string `json:"account_id"`
	ChatPattern    string `json:"chat_pattern"`
	SenderPattern  string `json:"sender_pattern"`
	ContentPattern string `json:"content_pattern"`
	Sound          bool   `json:"sound"`
	DesktopNotify  bool   `json:"desktop_notify"`
	CreatedAt      int64  `json:"created_at"`
}

type ChatSummary struct {
	AccountID      string `json:"account_id"`
	AccountLabel   string `json:"account_label"`
	ChatTitle      string `json:"chat_title"`
	IsGroup        bool   `json:"is_group"`
	LastSender     string `json:"last_sender"`
	LastContent    string `json:"last_content"`
	LastMsgTime    int64  `json:"last_msg_time"`
	LastLevel      string `json:"last_level"`
	TotalCount     int    `json:"total_count"`
	UnreadCount    int    `json:"unread_count"`
	ImportantCount int    `json:"important_count"`
}

type AccountStat struct {
	AccountID     string `json:"account_id"`
	AccountLabel  string `json:"account_label"`
	TodayCount    int    `json:"today_count"`
	UnreadCount   int    `json:"unread_count"`
	ImportantCnt  int    `json:"important_count"`
	LastMessageAt int64  `json:"last_message_at"`
}

type Settings struct {
	BridgeToken    string            `json:"bridge_token"`
	RequireToken   bool              `json:"require_token"`
	RetentionDays  int               `json:"retention_days"`
	AccountLabels  map[string]string `json:"account_labels"`
	LastHeartbeat  int64             `json:"last_heartbeat"`
	LastDeviceInfo string            `json:"last_device_info"`
	DroppedCount   int64             `json:"dropped_count"`
	LanURLs        []string          `json:"lan_urls"`
}

type BatteryConfig struct {
	Enabled      bool   `json:"enabled"`
	Threshold    int    `json:"threshold"`
	WatchStart   string `json:"watch_start"`
	WatchEnd     string `json:"watch_end"`
	WorkdaysOnly bool   `json:"workdays_only"`
	HomeOnly     bool   `json:"home_only"`
	StaleMinutes int    `json:"stale_minutes"`
}

type BatteryStatus struct {
	Level         int           `json:"level"`
	Charging      bool          `json:"charging"`
	Plugged       string        `json:"plugged"`
	Profile       string        `json:"profile"`
	UpdatedAt     int64         `json:"updated_at"`
	Device        string        `json:"device"`
	IsStale       bool          `json:"is_stale"`
	InWatchWindow bool          `json:"in_watch_window"`
	AlertActive   bool          `json:"alert_active"`
	StaleAlert    bool          `json:"stale_alert"`
	Config        BatteryConfig `json:"config"`
	ServerTime    int64         `json:"server_time"`
}

type IngestItem struct {
	AccountID    string `json:"account_id"`
	AccountLabel string `json:"account_label"`
	ChatTitle    string `json:"chat_title"`
	Sender       string `json:"sender"`
	IsGroup      bool   `json:"is_group"`
	Content      string `json:"content"`
	MsgTime      int64  `json:"msg_time"`
	DedupKey     string `json:"dedup_key"`
}

type sseEvent struct {
	Type string `json:"type"`
	Data any    `json:"data"`
}

type service struct {
	db      *sql.DB
	port    string
	sseMu   sync.RWMutex
	clients map[chan []byte]struct{}
	ruleMu  sync.RWMutex
	rules   []Rule
	setMu   sync.RWMutex
}

// Register 注册微信消息汇总模块的全部 HTTP API。
func Register(mux *http.ServeMux, db *sql.DB, port string) {
	s := &service{
		db:      db,
		port:    port,
		clients: make(map[chan []byte]struct{}),
	}
	if err := s.initSchema(); err != nil {
		panic(fmt.Errorf("wechat init schema: %w", err))
	}
	_ = s.reloadRules()
	go s.cleanupLoop()

	mux.HandleFunc("/api/wechat/ingest", s.handleIngest)
	mux.HandleFunc("/api/wechat/heartbeat", s.handleHeartbeat)
	mux.HandleFunc("/api/wechat/battery", s.handleBattery)
	mux.HandleFunc("/api/wechat/battery/config", s.handleBatteryConfig)
	mux.HandleFunc("/api/wechat/stream", s.handleStream)
	mux.HandleFunc("/api/wechat/summary", s.handleSummary)
	mux.HandleFunc("/api/wechat/messages", s.handleMessages)
	mux.HandleFunc("/api/wechat/messages/", s.handleMessageByID)
	mux.HandleFunc("/api/wechat/messages/read", s.handleMarkRead)
	mux.HandleFunc("/api/wechat/messages/clear", s.handleClearMessages)
	mux.HandleFunc("/api/wechat/chats", s.handleChats)
	mux.HandleFunc("/api/wechat/rules", s.handleRules)
	mux.HandleFunc("/api/wechat/rules/", s.handleRuleByID)
	mux.HandleFunc("/api/wechat/rules/reapply", s.handleReapplyRules)
	mux.HandleFunc("/api/wechat/settings", s.handleSettings)
	mux.HandleFunc("/api/wechat/settings/rotate-token", s.handleRotateToken)
	mux.HandleFunc("/api/wechat/test-message", s.handleTestMessage)
	mux.HandleFunc("/api/wechat/flash", s.handleFlashTaskbar)
}

func (s *service) initSchema() error {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS wechat_messages (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			dedup_key TEXT UNIQUE,
			account_id TEXT NOT NULL,
			account_label TEXT NOT NULL DEFAULT '',
			chat_title TEXT NOT NULL,
			sender TEXT NOT NULL DEFAULT '',
			is_group INTEGER NOT NULL DEFAULT 0,
			content TEXT NOT NULL,
			msg_time INTEGER NOT NULL,
			received_at INTEGER NOT NULL,
			level TEXT NOT NULL DEFAULT 'normal',
			matched_rule_id INTEGER NOT NULL DEFAULT 0,
			matched_rule_name TEXT NOT NULL DEFAULT '',
			sound INTEGER NOT NULL DEFAULT 0,
			desktop_notify INTEGER NOT NULL DEFAULT 0,
			is_read INTEGER NOT NULL DEFAULT 0,
			is_starred INTEGER NOT NULL DEFAULT 0
		);`,
		`CREATE INDEX IF NOT EXISTS idx_wechat_msg_time ON wechat_messages(msg_time DESC, id DESC);`,
		`CREATE INDEX IF NOT EXISTS idx_wechat_account_level ON wechat_messages(account_id, level, is_read);`,
		`CREATE INDEX IF NOT EXISTS idx_wechat_chat ON wechat_messages(account_id, chat_title, msg_time DESC);`,
		`CREATE TABLE IF NOT EXISTS wechat_rules (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL,
			enabled INTEGER NOT NULL DEFAULT 1,
			action TEXT NOT NULL DEFAULT 'important',
			priority INTEGER NOT NULL DEFAULT 100,
			account_id TEXT NOT NULL DEFAULT '',
			chat_pattern TEXT NOT NULL DEFAULT '',
			sender_pattern TEXT NOT NULL DEFAULT '',
			content_pattern TEXT NOT NULL DEFAULT '',
			sound INTEGER NOT NULL DEFAULT 1,
			desktop_notify INTEGER NOT NULL DEFAULT 1,
			created_at INTEGER NOT NULL
		);`,
		`CREATE TABLE IF NOT EXISTS wechat_settings (
			k TEXT PRIMARY KEY,
			v TEXT NOT NULL
		);`,
	}
	for _, stmt := range stmts {
		if _, err := s.db.Exec(stmt); err != nil {
			return err
		}
	}

	// 初始化默认配置（仅首次）
	if s.getSetting("bridge_token") == "" {
		_ = s.setSetting("bridge_token", randomToken(16))
	}
	if s.getSetting("require_token") == "" {
		_ = s.setSetting("require_token", "1")
	}
	if s.getSetting("retention_days") == "" {
		_ = s.setSetting("retention_days", "30")
	}
	if s.getSetting("account_labels") == "" {
		defLabels, _ := json.Marshal(map[string]string{
			"main": "微信 1（主号）",
			"dual": "微信 2（分身）",
		})
		_ = s.setSetting("account_labels", string(defLabels))
	}

	// 若尚未初始化任何规则，预置两条实用默认规则
	if s.getSetting("default_rules_seeded") == "" {
		var cnt int
		_ = s.db.QueryRow(`SELECT COUNT(1) FROM wechat_rules`).Scan(&cnt)
		if cnt == 0 {
			now := time.Now().UnixMilli()
			_, _ = s.db.Exec(`INSERT INTO wechat_rules(name, enabled, action, priority, account_id, chat_pattern, sender_pattern, content_pattern, sound, desktop_notify, created_at)
				VALUES (?, 1, 'important', 10, '', '', '', ?, 1, 1, ?)`,
				"有人@我 / 紧急提醒", "[有人@我], @所有人, 紧急, 线上故障, P0, 立刻", now)
			_, _ = s.db.Exec(`INSERT INTO wechat_rules(name, enabled, action, priority, account_id, chat_pattern, sender_pattern, content_pattern, sound, desktop_notify, created_at)
				VALUES (?, 1, 'mute', 200, '', '', '', ?, 0, 0, ?)`,
				"常见营销/助力静默", "砍一刀, 帮我点一下, 助力一下, 微信运动", now)
		}
		_ = s.setSetting("default_rules_seeded", "1")
	}
	return nil
}

func (s *service) cleanupLoop() {
	s.runCleanup()
	t := time.NewTicker(6 * time.Hour)
	defer t.Stop()
	for range t.C {
		s.runCleanup()
	}
}

func (s *service) runCleanup() {
	days, err := strconv.Atoi(s.getSetting("retention_days"))
	if err != nil || days <= 0 {
		return
	}
	cutoff := time.Now().AddDate(0, 0, -days).UnixMilli()
	_, _ = s.db.Exec(`DELETE FROM wechat_messages WHERE is_starred = 0 AND msg_time < ?`, cutoff)
}

func (s *service) getSetting(k string) string {
	s.setMu.RLock()
	defer s.setMu.RUnlock()
	var v string
	_ = s.db.QueryRow(`SELECT v FROM wechat_settings WHERE k = ?`, k).Scan(&v)
	return v
}

func (s *service) setSetting(k, v string) error {
	s.setMu.Lock()
	defer s.setMu.Unlock()
	_, err := s.db.Exec(`INSERT INTO wechat_settings(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, k, v)
	return err
}

func (s *service) loadSettings() Settings {
	labels := map[string]string{
		"main": "微信 1（主号）",
		"dual": "微信 2（分身）",
	}
	if raw := s.getSetting("account_labels"); raw != "" {
		var parsed map[string]string
		if json.Unmarshal([]byte(raw), &parsed) == nil {
			for k, v := range parsed {
				if strings.TrimSpace(v) != "" {
					labels[k] = strings.TrimSpace(v)
				}
			}
		}
	}
	retDays, _ := strconv.Atoi(s.getSetting("retention_days"))
	if retDays < 0 {
		retDays = 30
	}
	hb, _ := strconv.ParseInt(s.getSetting("last_heartbeat"), 10, 64)
	dropped, _ := strconv.ParseInt(s.getSetting("dropped_count"), 10, 64)
	return Settings{
		BridgeToken:    s.getSetting("bridge_token"),
		RequireToken:   s.getSetting("require_token") != "0",
		RetentionDays:  retDays,
		AccountLabels:  labels,
		LastHeartbeat:  hb,
		LastDeviceInfo: s.getSetting("last_device_info"),
		DroppedCount:   dropped,
		LanURLs:        discoverLanURLs(s.port),
	}
}

func (s *service) checkBridgeToken(r *http.Request) bool {
	if s.getSetting("require_token") == "0" {
		return true
	}
	expected := strings.TrimSpace(s.getSetting("bridge_token"))
	if expected == "" {
		return true
	}
	got := strings.TrimSpace(r.Header.Get("X-WeChat-Token"))
	if got == "" {
		auth := strings.TrimSpace(r.Header.Get("Authorization"))
		if strings.HasPrefix(strings.ToLower(auth), "bearer ") {
			got = strings.TrimSpace(auth[7:])
		}
	}
	if got == "" {
		got = strings.TrimSpace(r.URL.Query().Get("token"))
	}
	return len(got) == len(expected) && subtle.ConstantTimeCompare([]byte(got), []byte(expected)) == 1
}

func (s *service) reloadRules() error {
	rows, err := s.db.Query(`SELECT id, name, enabled, action, priority, account_id, chat_pattern, sender_pattern, content_pattern, sound, desktop_notify, created_at
		FROM wechat_rules ORDER BY priority ASC, id ASC`)
	if err != nil {
		return err
	}
	defer rows.Close()
	var list []Rule
	for rows.Next() {
		var r Rule
		var en, snd, dn int
		if err := rows.Scan(&r.ID, &r.Name, &en, &r.Action, &r.Priority, &r.AccountID, &r.ChatPattern, &r.SenderPattern, &r.ContentPattern, &snd, &dn, &r.CreatedAt); err != nil {
			continue
		}
		r.Enabled = en != 0
		r.Sound = snd != 0
		r.DesktopNotify = dn != 0
		list = append(list, r)
	}
	s.ruleMu.Lock()
	s.rules = list
	s.ruleMu.Unlock()
	return nil
}

func (s *service) evaluateRules(accountID, chatTitle, sender, content string) (level string, ruleID int64, ruleName string, sound bool, desktop bool, drop bool) {
	s.ruleMu.RLock()
	rules := append([]Rule(nil), s.rules...)
	s.ruleMu.RUnlock()

	for _, r := range rules {
		if !r.Enabled {
			continue
		}
		if r.AccountID != "" && !strings.EqualFold(r.AccountID, accountID) {
			continue
		}
		if r.ChatPattern != "" && !matchPattern(r.ChatPattern, chatTitle) {
			continue
		}
		if r.SenderPattern != "" && !matchPattern(r.SenderPattern, sender) {
			continue
		}
		if r.ContentPattern != "" && !matchPattern(r.ContentPattern, content) {
			continue
		}
		// 至少配置了一个条件才生效，防止空规则误伤全量
		if r.AccountID == "" && r.ChatPattern == "" && r.SenderPattern == "" && r.ContentPattern == "" {
			continue
		}
		switch r.Action {
		case "drop":
			return "muted", r.ID, r.Name, false, false, true
		case "mute":
			return "muted", r.ID, r.Name, false, false, false
		case "important":
			return "important", r.ID, r.Name, r.Sound, r.DesktopNotify, false
		}
	}
	return "normal", 0, "", false, false, false
}

// matchPattern 支持：
// 1. 以 "re:" 开头：正则表达式（默认不区分大小写）
// 2. 普通字符串：用逗号、中文逗号或换行分隔多个关键词，任一包含即命中（不区分大小写）
func matchPattern(pattern, target string) bool {
	p := strings.TrimSpace(pattern)
	if p == "" {
		return true
	}
	if strings.HasPrefix(strings.ToLower(p), "re:") {
		expr := strings.TrimSpace(p[3:])
		if expr == "" {
			return false
		}
		re, err := regexp.Compile("(?i)" + expr)
		if err != nil {
			return false
		}
		return re.MatchString(target)
	}
	lt := strings.ToLower(target)
	replacer := strings.NewReplacer("，", ",", "\n", ",", "\r", ",", "；", ",", ";", ",")
	parts := strings.Split(replacer.Replace(p), ",")
	for _, tok := range parts {
		tok = strings.TrimSpace(tok)
		if tok != "" && strings.Contains(lt, strings.ToLower(tok)) {
			return true
		}
	}
	return false
}

func (s *service) resolveAccountLabel(accountID, fallback string, labels map[string]string) string {
	if v := strings.TrimSpace(labels[accountID]); v != "" {
		return v
	}
	if strings.TrimSpace(fallback) != "" {
		return strings.TrimSpace(fallback)
	}
	if accountID == "dual" {
		return "微信 2（分身）"
	}
	if accountID == "main" {
		return "微信 1（主号）"
	}
	return accountID
}

func (s *service) ingestItems(items []IngestItem) (accepted int, duplicated int, dropped int, saved []Message, err error) {
	settings := s.loadSettings()
	now := time.Now().UnixMilli()

	for _, it := range items {
		accID := strings.TrimSpace(it.AccountID)
		if accID == "" {
			accID = "main"
		}
		chat := strings.TrimSpace(it.ChatTitle)
		content := strings.TrimSpace(it.Content)
		sender := strings.TrimSpace(it.Sender)
		if chat == "" && sender != "" {
			chat = sender
		}
		if chat == "" || content == "" {
			continue
		}
		if sender == "" {
			sender = chat
		}
		msgTime := it.MsgTime
		if msgTime <= 0 {
			msgTime = now
		}
		// 兼容秒级时间戳
		if msgTime < 1e11 {
			msgTime *= 1000
		}

		label := s.resolveAccountLabel(accID, it.AccountLabel, settings.AccountLabels)
		level, ruleID, ruleName, sound, desktop, isDrop := s.evaluateRules(accID, chat, sender, content)
		if isDrop {
			dropped++
			continue
		}

		dedup := strings.TrimSpace(it.DedupKey)
		if dedup == "" {
			// 默认 10 秒时间桶去重，防通知栏更新重复推送
			bucket := msgTime / 10000
			h := sha256.Sum256([]byte(fmt.Sprintf("%s|%s|%s|%s|%d", accID, chat, sender, content, bucket)))
			dedup = hex.EncodeToString(h[:16])
		}

		isRead := 0
		if level == "muted" {
			isRead = 1 // 自动静默消息默认不计未读
		}

		res, execErr := s.db.Exec(`INSERT OR IGNORE INTO wechat_messages
			(dedup_key, account_id, account_label, chat_title, sender, is_group, content, msg_time, received_at, level, matched_rule_id, matched_rule_name, sound, desktop_notify, is_read, is_starred)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
			dedup, accID, label, chat, sender, boolToInt(it.IsGroup), content, msgTime, now, level, ruleID, ruleName, boolToInt(sound), boolToInt(desktop), isRead)
		if execErr != nil {
			return accepted, duplicated, dropped, saved, execErr
		}
		aff, _ := res.RowsAffected()
		if aff == 0 {
			duplicated++
			continue
		}
		id, _ := res.LastInsertId()
		msg := Message{
			ID:              id,
			DedupKey:        dedup,
			AccountID:       accID,
			AccountLabel:    label,
			ChatTitle:       chat,
			Sender:          sender,
			IsGroup:         it.IsGroup,
			Content:         content,
			MsgTime:         msgTime,
			ReceivedAt:      now,
			Level:           level,
			MatchedRuleID:   ruleID,
			MatchedRuleName: ruleName,
			Sound:           sound,
			DesktopNotify:   desktop,
			IsRead:          isRead != 0,
			IsStarred:       false,
		}
		accepted++
		saved = append(saved, msg)
	}

	if dropped > 0 {
		cur, _ := strconv.ParseInt(s.getSetting("dropped_count"), 10, 64)
		_ = s.setSetting("dropped_count", strconv.FormatInt(cur+int64(dropped), 10))
	}
	_ = s.setSetting("last_heartbeat", strconv.FormatInt(now, 10))

	for _, m := range saved {
		s.broadcast(sseEvent{Type: "message", Data: m})
	}
	return accepted, duplicated, dropped, saved, nil
}

// ───────────────────────── HTTP Handlers ─────────────────────────

func (s *service) handleIngest(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	if !s.checkBridgeToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "invalid bridge token"})
		return
	}

	var payload struct {
		Device          string       `json:"device"`
		Profile         string       `json:"profile"`
		BatteryLevel    *int         `json:"battery_level"`
		BatteryCharging *bool        `json:"battery_charging"`
		BatteryPlugged  string       `json:"battery_plugged"`
		Messages        []IngestItem `json:"messages"`
		// 同时支持单条扁平结构
		AccountID    string `json:"account_id"`
		AccountLabel string `json:"account_label"`
		ChatTitle    string `json:"chat_title"`
		Sender       string `json:"sender"`
		IsGroup      bool   `json:"is_group"`
		Content      string `json:"content"`
		MsgTime      int64  `json:"msg_time"`
		DedupKey     string `json:"dedup_key"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&payload); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid json: " + err.Error()})
		return
	}
	if strings.TrimSpace(payload.Device) != "" {
		_ = s.setSetting("last_device_info", strings.TrimSpace(payload.Device))
	}
	if s.recordBattery(payload.BatteryLevel, payload.BatteryCharging, payload.BatteryPlugged, payload.Profile, time.Now().UnixMilli()) {
		s.broadcast(sseEvent{Type: "battery", Data: s.buildBatteryStatus(time.Now())})
	}

	items := payload.Messages
	if len(items) == 0 && (payload.Content != "" || payload.ChatTitle != "") {
		items = []IngestItem{{
			AccountID:    payload.AccountID,
			AccountLabel: payload.AccountLabel,
			ChatTitle:    payload.ChatTitle,
			Sender:       payload.Sender,
			IsGroup:      payload.IsGroup,
			Content:      payload.Content,
			MsgTime:      payload.MsgTime,
			DedupKey:     payload.DedupKey,
		}}
	}

	accepted, duplicated, dropped, saved, err := s.ingestItems(items)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"accepted":   accepted,
		"duplicated": duplicated,
		"dropped":    dropped,
		"messages":   saved,
	})
}

func (s *service) handleHeartbeat(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost && r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	if !s.checkBridgeToken(r) {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "invalid bridge token"})
		return
	}
	var body struct {
		Device          string `json:"device"`
		Profile         string `json:"profile"`
		BatteryLevel    *int   `json:"battery_level"`
		BatteryCharging *bool  `json:"battery_charging"`
		BatteryPlugged  string `json:"battery_plugged"`
	}
	if r.Body != nil {
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&body)
	}
	nowTime := time.Now()
	now := nowTime.UnixMilli()
	_ = s.setSetting("last_heartbeat", strconv.FormatInt(now, 10))
	if strings.TrimSpace(body.Device) != "" {
		_ = s.setSetting("last_device_info", strings.TrimSpace(body.Device))
	}
	s.recordBattery(body.BatteryLevel, body.BatteryCharging, body.BatteryPlugged, body.Profile, now)
	st := s.loadSettings()
	bat := s.buildBatteryStatus(nowTime)
	s.broadcast(sseEvent{Type: "heartbeat", Data: map[string]any{
		"last_heartbeat":   now,
		"last_device_info": st.LastDeviceInfo,
		"battery":          bat,
	}})
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"server_time":    now,
		"account_labels": st.AccountLabels,
		"battery_config": bat.Config,
		"battery":        bat,
	})
}

func (s *service) handleStream(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	ch := make(chan []byte, 32)
	s.sseMu.Lock()
	s.clients[ch] = struct{}{}
	s.sseMu.Unlock()
	defer func() {
		s.sseMu.Lock()
		delete(s.clients, ch)
		s.sseMu.Unlock()
	}()

	_, _ = w.Write([]byte("event: ready\ndata: {\"ok\":true}\n\n"))
	flusher.Flush()

	ticker := time.NewTicker(25 * time.Second)
	defer ticker.Stop()

	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case payload := <-ch:
			_, _ = w.Write([]byte("data: "))
			_, _ = w.Write(payload)
			_, _ = w.Write([]byte("\n\n"))
			flusher.Flush()
		case <-ticker.C:
			_, _ = w.Write([]byte(": ping\n\n"))
			flusher.Flush()
		}
	}
}

func (s *service) broadcast(ev sseEvent) {
	data, err := json.Marshal(ev)
	if err != nil {
		return
	}
	s.sseMu.RLock()
	defer s.sseMu.RUnlock()
	for ch := range s.clients {
		select {
		case ch <- data:
		default:
		}
	}
}

func (s *service) handleSummary(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	st := s.loadSettings()
	now := time.Now()
	todayStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location()).UnixMilli()

	var totalToday, totalUnread, importantUnread, mutedToday int
	_ = s.db.QueryRow(`SELECT COUNT(1) FROM wechat_messages WHERE msg_time >= ? AND level != 'muted'`, todayStart).Scan(&totalToday)
	_ = s.db.QueryRow(`SELECT COUNT(1) FROM wechat_messages WHERE is_read = 0 AND level != 'muted'`).Scan(&totalUnread)
	_ = s.db.QueryRow(`SELECT COUNT(1) FROM wechat_messages WHERE is_read = 0 AND level = 'important'`).Scan(&importantUnread)
	_ = s.db.QueryRow(`SELECT COUNT(1) FROM wechat_messages WHERE msg_time >= ? AND level = 'muted'`, todayStart).Scan(&mutedToday)

	accMap := map[string]*AccountStat{
		"main": {AccountID: "main", AccountLabel: st.AccountLabels["main"]},
		"dual": {AccountID: "dual", AccountLabel: st.AccountLabels["dual"]},
	}
	rows, err := s.db.Query(`SELECT account_id,
		SUM(CASE WHEN msg_time >= ? AND level != 'muted' THEN 1 ELSE 0 END),
		SUM(CASE WHEN is_read = 0 AND level != 'muted' THEN 1 ELSE 0 END),
		SUM(CASE WHEN is_read = 0 AND level = 'important' THEN 1 ELSE 0 END),
		MAX(msg_time)
		FROM wechat_messages GROUP BY account_id`, todayStart)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var aid string
			var tc, uc, ic int
			var lastT sql.NullInt64
			if rows.Scan(&aid, &tc, &uc, &ic, &lastT) == nil {
				item, ok := accMap[aid]
				if !ok {
					item = &AccountStat{AccountID: aid, AccountLabel: s.resolveAccountLabel(aid, aid, st.AccountLabels)}
					accMap[aid] = item
				}
				item.TodayCount = tc
				item.UnreadCount = uc
				item.ImportantCnt = ic
				item.LastMessageAt = lastT.Int64
			}
		}
	}
	accounts := []AccountStat{*accMap["main"], *accMap["dual"]}
	for k, v := range accMap {
		if k != "main" && k != "dual" {
			accounts = append(accounts, *v)
		}
	}

	// 最新重点/未读预览（优先未读重点，其次最新非静默）
	previews := s.queryMessages(`WHERE level != 'muted' ORDER BY CASE WHEN level='important' AND is_read=0 THEN 0 WHEN is_read=0 THEN 1 ELSE 2 END, msg_time DESC, id DESC LIMIT 4`, st.AccountLabels)

	// 在线状态：最近 10 分钟内有心跳视为在线
	online := st.LastHeartbeat > 0 && time.Now().UnixMilli()-st.LastHeartbeat < 10*60*1000
	bat := s.buildBatteryStatus(now)

	writeJSON(w, http.StatusOK, map[string]any{
		"today_count":      totalToday,
		"unread_count":     totalUnread,
		"important_unread": importantUnread,
		"muted_today":      mutedToday,
		"online":           online,
		"last_heartbeat":   st.LastHeartbeat,
		"last_device_info": st.LastDeviceInfo,
		"accounts":         accounts,
		"previews":         previews,
		"lan_urls":         st.LanURLs,
		"battery":          bat,
	})
}

func (s *service) handleMessages(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	st := s.loadSettings()
	q := r.URL.Query()
	account := strings.TrimSpace(q.Get("account"))
	level := strings.TrimSpace(q.Get("level"))
	chat := strings.TrimSpace(q.Get("chat"))
	search := strings.TrimSpace(q.Get("q"))
	limit, _ := strconv.Atoi(q.Get("limit"))
	if limit <= 0 || limit > 300 {
		limit = 100
	}
	beforeID, _ := strconv.ParseInt(q.Get("before_id"), 10, 64)

	var wheres []string
	var args []any

	if account != "" && account != "all" {
		wheres = append(wheres, "account_id = ?")
		args = append(args, account)
	}
	switch level {
	case "important":
		wheres = append(wheres, "level = 'important'")
	case "normal":
		wheres = append(wheres, "level = 'normal'")
	case "muted":
		wheres = append(wheres, "level = 'muted'")
	case "unread":
		wheres = append(wheres, "is_read = 0 AND level != 'muted'")
	case "starred":
		wheres = append(wheres, "is_starred = 1")
	case "all_including_muted":
		// 不过滤
	default:
		// 默认主列表隐藏已过滤静默消息
		wheres = append(wheres, "level != 'muted'")
	}
	if chat != "" {
		wheres = append(wheres, "chat_title = ?")
		args = append(args, chat)
	}
	if search != "" {
		like := "%" + search + "%"
		wheres = append(wheres, "(chat_title LIKE ? OR sender LIKE ? OR content LIKE ? OR matched_rule_name LIKE ?)")
		args = append(args, like, like, like, like)
	}
	if beforeID > 0 {
		wheres = append(wheres, "id < ?")
		args = append(args, beforeID)
	}

	clause := ""
	if len(wheres) > 0 {
		clause = "WHERE " + strings.Join(wheres, " AND ")
	}
	clause += fmt.Sprintf(" ORDER BY msg_time DESC, id DESC LIMIT %d", limit)
	list := s.queryMessages(clause, st.AccountLabels, args...)
	writeJSON(w, http.StatusOK, map[string]any{"messages": list})
}

func (s *service) queryMessages(clause string, labels map[string]string, args ...any) []Message {
	rows, err := s.db.Query(`SELECT id, account_id, account_label, chat_title, sender, is_group, content, msg_time, received_at,
		level, matched_rule_id, matched_rule_name, sound, desktop_notify, is_read, is_starred
		FROM wechat_messages `+clause, args...)
	if err != nil {
		return []Message{}
	}
	defer rows.Close()
	out := []Message{}
	for rows.Next() {
		var m Message
		var grp, snd, dn, rd, st int
		if err := rows.Scan(&m.ID, &m.AccountID, &m.AccountLabel, &m.ChatTitle, &m.Sender, &grp, &m.Content,
			&m.MsgTime, &m.ReceivedAt, &m.Level, &m.MatchedRuleID, &m.MatchedRuleName, &snd, &dn, &rd, &st); err != nil {
			continue
		}
		m.IsGroup = grp != 0
		m.Sound = snd != 0
		m.DesktopNotify = dn != 0
		m.IsRead = rd != 0
		m.IsStarred = st != 0
		m.AccountLabel = s.resolveAccountLabel(m.AccountID, m.AccountLabel, labels)
		out = append(out, m)
	}
	return out
}

func (s *service) handleChats(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	st := s.loadSettings()
	account := strings.TrimSpace(r.URL.Query().Get("account"))
	includeMuted := r.URL.Query().Get("include_muted") == "1"

	var wheres []string
	var args []any
	if account != "" && account != "all" {
		wheres = append(wheres, "account_id = ?")
		args = append(args, account)
	}
	if !includeMuted {
		wheres = append(wheres, "level != 'muted'")
	}
	whereSQL := ""
	if len(wheres) > 0 {
		whereSQL = "WHERE " + strings.Join(wheres, " AND ")
	}

	query := `SELECT
		m.account_id,
		m.chat_title,
		m.is_group,
		m.sender,
		m.content,
		m.msg_time,
		m.level,
		agg.total_cnt,
		agg.unread_cnt,
		agg.imp_cnt
	FROM wechat_messages m
	JOIN (
		SELECT account_id, chat_title,
			MAX(id) AS max_id,
			COUNT(1) AS total_cnt,
			SUM(CASE WHEN is_read = 0 AND level != 'muted' THEN 1 ELSE 0 END) AS unread_cnt,
			SUM(CASE WHEN is_read = 0 AND level = 'important' THEN 1 ELSE 0 END) AS imp_cnt
		FROM wechat_messages ` + whereSQL + `
		GROUP BY account_id, chat_title
	) agg ON m.id = agg.max_id
	ORDER BY agg.imp_cnt DESC, m.msg_time DESC
	LIMIT 200`

	rows, err := s.db.Query(query, args...)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	defer rows.Close()
	list := []ChatSummary{}
	for rows.Next() {
		var c ChatSummary
		var grp int
		if err := rows.Scan(&c.AccountID, &c.ChatTitle, &grp, &c.LastSender, &c.LastContent, &c.LastMsgTime, &c.LastLevel, &c.TotalCount, &c.UnreadCount, &c.ImportantCount); err != nil {
			continue
		}
		c.IsGroup = grp != 0
		c.AccountLabel = s.resolveAccountLabel(c.AccountID, c.AccountID, st.AccountLabels)
		list = append(list, c)
	}
	writeJSON(w, http.StatusOK, map[string]any{"chats": list})
}

func (s *service) handleMarkRead(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	var req struct {
		ID        int64  `json:"id"`
		AccountID string `json:"account_id"`
		ChatTitle string `json:"chat_title"`
		Level     string `json:"level"`
		All       bool   `json:"all"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)

	var err error
	switch {
	case req.ID > 0:
		_, err = s.db.Exec(`UPDATE wechat_messages SET is_read = 1 WHERE id = ?`, req.ID)
	case req.ChatTitle != "":
		if req.AccountID != "" {
			_, err = s.db.Exec(`UPDATE wechat_messages SET is_read = 1 WHERE account_id = ? AND chat_title = ?`, req.AccountID, req.ChatTitle)
		} else {
			_, err = s.db.Exec(`UPDATE wechat_messages SET is_read = 1 WHERE chat_title = ?`, req.ChatTitle)
		}
	case req.Level != "":
		_, err = s.db.Exec(`UPDATE wechat_messages SET is_read = 1 WHERE level = ?`, req.Level)
	case req.AccountID != "" && req.AccountID != "all":
		_, err = s.db.Exec(`UPDATE wechat_messages SET is_read = 1 WHERE account_id = ?`, req.AccountID)
	default:
		_, err = s.db.Exec(`UPDATE wechat_messages SET is_read = 1 WHERE is_read = 0`)
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	s.broadcast(sseEvent{Type: "refresh", Data: map[string]any{"reason": "read"}})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *service) handleMessageByID(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, "/api/wechat/messages/")
	if rest == "read" || rest == "clear" {
		return
	}
	parts := strings.Split(strings.Trim(rest, "/"), "/")
	id, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil || id <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid id"})
		return
	}
	if r.Method == http.MethodDelete {
		_, err = s.db.Exec(`DELETE FROM wechat_messages WHERE id = ?`, id)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return
	}
	if r.Method == http.MethodPost && len(parts) == 2 && parts[1] == "star" {
		var req struct {
			Starred *bool `json:"starred"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req.Starred != nil {
			_, err = s.db.Exec(`UPDATE wechat_messages SET is_starred = ? WHERE id = ?`, boolToInt(*req.Starred), id)
		} else {
			_, err = s.db.Exec(`UPDATE wechat_messages SET is_starred = CASE WHEN is_starred = 1 THEN 0 ELSE 1 END WHERE id = ?`, id)
		}
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return
	}
	writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
}

func (s *service) handleClearMessages(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	var req struct {
		Scope string `json:"scope"` // muted / all_unstarred / all
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	var err error
	switch req.Scope {
	case "muted":
		_, err = s.db.Exec(`DELETE FROM wechat_messages WHERE level = 'muted' AND is_starred = 0`)
	case "all":
		_, err = s.db.Exec(`DELETE FROM wechat_messages`)
	default:
		_, err = s.db.Exec(`DELETE FROM wechat_messages WHERE is_starred = 0`)
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	s.broadcast(sseEvent{Type: "refresh", Data: map[string]any{"reason": "clear"}})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *service) handleRules(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		_ = s.reloadRules()
		s.ruleMu.RLock()
		list := append([]Rule(nil), s.rules...)
		s.ruleMu.RUnlock()
		if list == nil {
			list = []Rule{}
		}
		writeJSON(w, http.StatusOK, map[string]any{"rules": list})
	case http.MethodPost:
		var req Rule
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
			return
		}
		req.Name = strings.TrimSpace(req.Name)
		if req.Name == "" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "规则名称不能为空"})
			return
		}
		if req.Action != "important" && req.Action != "mute" && req.Action != "drop" {
			req.Action = "important"
		}
		if req.Priority <= 0 {
			req.Priority = 100
		}
		now := time.Now().UnixMilli()
		res, err := s.db.Exec(`INSERT INTO wechat_rules(name, enabled, action, priority, account_id, chat_pattern, sender_pattern, content_pattern, sound, desktop_notify, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			req.Name, boolToInt(req.Enabled), req.Action, req.Priority, strings.TrimSpace(req.AccountID),
			strings.TrimSpace(req.ChatPattern), strings.TrimSpace(req.SenderPattern), strings.TrimSpace(req.ContentPattern),
			boolToInt(req.Sound), boolToInt(req.DesktopNotify), now)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		id, _ := res.LastInsertId()
		req.ID = id
		req.CreatedAt = now
		_ = s.reloadRules()
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "rule": req})
	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
	}
}

func (s *service) handleRuleByID(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, "/api/wechat/rules/")
	if rest == "reapply" {
		return
	}
	id, err := strconv.ParseInt(strings.Trim(rest, "/"), 10, 64)
	if err != nil || id <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid id"})
		return
	}
	switch r.Method {
	case http.MethodPut:
		var req Rule
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
			return
		}
		if req.Action != "important" && req.Action != "mute" && req.Action != "drop" {
			req.Action = "important"
		}
		if req.Priority <= 0 {
			req.Priority = 100
		}
		_, err = s.db.Exec(`UPDATE wechat_rules SET name=?, enabled=?, action=?, priority=?, account_id=?, chat_pattern=?, sender_pattern=?, content_pattern=?, sound=?, desktop_notify=? WHERE id=?`,
			strings.TrimSpace(req.Name), boolToInt(req.Enabled), req.Action, req.Priority,
			strings.TrimSpace(req.AccountID), strings.TrimSpace(req.ChatPattern), strings.TrimSpace(req.SenderPattern), strings.TrimSpace(req.ContentPattern),
			boolToInt(req.Sound), boolToInt(req.DesktopNotify), id)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		_ = s.reloadRules()
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	case http.MethodDelete:
		_, err = s.db.Exec(`DELETE FROM wechat_rules WHERE id = ?`, id)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		_ = s.reloadRules()
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
	}
}

func (s *service) handleReapplyRules(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	_ = s.reloadRules()
	rows, err := s.db.Query(`SELECT id, account_id, chat_title, sender, content FROM wechat_messages ORDER BY id DESC LIMIT 1000`)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	type rowItem struct {
		id      int64
		acc     string
		chat    string
		sender  string
		content string
	}
	var list []rowItem
	for rows.Next() {
		var it rowItem
		if rows.Scan(&it.id, &it.acc, &it.chat, &it.sender, &it.content) == nil {
			list = append(list, it)
		}
	}
	rows.Close()

	updated := 0
	for _, it := range list {
		level, ruleID, ruleName, sound, desktop, _ := s.evaluateRules(it.acc, it.chat, it.sender, it.content)
		_, _ = s.db.Exec(`UPDATE wechat_messages SET level=?, matched_rule_id=?, matched_rule_name=?, sound=?, desktop_notify=? WHERE id=?`,
			level, ruleID, ruleName, boolToInt(sound), boolToInt(desktop), it.id)
		updated++
	}
	s.broadcast(sseEvent{Type: "refresh", Data: map[string]any{"reason": "reapply"}})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "updated": updated})
}

func (s *service) handleSettings(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, http.StatusOK, s.loadSettings())
	case http.MethodPut:
		var req struct {
			BridgeToken   *string           `json:"bridge_token"`
			RequireToken  *bool             `json:"require_token"`
			RetentionDays *int              `json:"retention_days"`
			AccountLabels map[string]string `json:"account_labels"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
			return
		}
		if req.BridgeToken != nil && strings.TrimSpace(*req.BridgeToken) != "" {
			_ = s.setSetting("bridge_token", strings.TrimSpace(*req.BridgeToken))
		}
		if req.RequireToken != nil {
			if *req.RequireToken {
				_ = s.setSetting("require_token", "1")
			} else {
				_ = s.setSetting("require_token", "0")
			}
		}
		if req.RetentionDays != nil && *req.RetentionDays >= 0 {
			_ = s.setSetting("retention_days", strconv.Itoa(*req.RetentionDays))
		}
		if req.AccountLabels != nil {
			cur := s.loadSettings().AccountLabels
			for k, v := range req.AccountLabels {
				if strings.TrimSpace(v) != "" {
					cur[k] = strings.TrimSpace(v)
				}
			}
			b, _ := json.Marshal(cur)
			_ = s.setSetting("account_labels", string(b))
		}
		writeJSON(w, http.StatusOK, s.loadSettings())
	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
	}
}

func (s *service) handleRotateToken(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	tok := randomToken(16)
	if err := s.setSetting("bridge_token", tok); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "bridge_token": tok})
}

func (s *service) handleTestMessage(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	var req IngestItem
	_ = json.NewDecoder(r.Body).Decode(&req)
	if req.AccountID == "" {
		req.AccountID = "main"
	}
	if req.ChatTitle == "" {
		req.ChatTitle = "测试群"
	}
	if req.Sender == "" {
		req.Sender = "系统测试"
	}
	if req.Content == "" {
		req.Content = "[有人@我] 这是一条模拟测试消息，验证重点提醒与实时推送"
	}
	req.MsgTime = time.Now().UnixMilli()
	req.DedupKey = fmt.Sprintf("test-%d-%s", req.MsgTime, randomToken(4))
	accepted, _, dropped, saved, err := s.ingestItems([]IngestItem{req})
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "accepted": accepted, "dropped": dropped, "messages": saved})
}

// ───────────────────────── Helpers ─────────────────────────

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func randomToken(numBytes int) string {
	b := make([]byte, numBytes)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("wx-%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)
}

func discoverLanURLs(port string) []string {
	if port == "" {
		port = "8080"
	}
	ifaces, err := net.Interfaces()
	if err != nil {
		return []string{"http://localhost:" + port}
	}
	var urls []string
	seen := map[string]bool{}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			ipNet, ok := a.(*net.IPNet)
			if !ok || ipNet.IP == nil {
				continue
			}
			ip4 := ipNet.IP.To4()
			if ip4 == nil || ip4.IsLinkLocalUnicast() || ip4.IsLoopback() {
				continue
			}
			s := ip4.String()
			// 跳过常见虚拟 TUN 网段（如 198.18.x.x）
			if strings.HasPrefix(s, "198.18.") {
				continue
			}
			u := fmt.Sprintf("http://%s:%s", s, port)
			if !seen[u] {
				seen[u] = true
				urls = append(urls, u)
			}
		}
	}
	if len(urls) == 0 {
		urls = append(urls, "http://localhost:"+port)
	}
	return urls
}

func (s *service) handleFlashTaskbar(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	flashed := flashBrowserTaskbarWindow()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"flashed": flashed,
	})
}

// ───────────────────────── Battery Telemetry & Reminder ─────────────────────────

func defaultBatteryConfig() BatteryConfig {
	return BatteryConfig{
		Enabled:      true,
		Threshold:    30,
		WatchStart:   "07:00",
		WatchEnd:     "09:00",
		WorkdaysOnly: true,
		HomeOnly:     true,
		StaleMinutes: 15,
	}
}

func normalizeBatteryConfig(cfg BatteryConfig) BatteryConfig {
	def := defaultBatteryConfig()
	if cfg.Threshold < 5 || cfg.Threshold > 95 {
		cfg.Threshold = def.Threshold
	}
	if !isValidHHMM(cfg.WatchStart) {
		cfg.WatchStart = def.WatchStart
	}
	if !isValidHHMM(cfg.WatchEnd) {
		cfg.WatchEnd = def.WatchEnd
	}
	if cfg.StaleMinutes < 3 || cfg.StaleMinutes > 240 {
		cfg.StaleMinutes = def.StaleMinutes
	}
	return cfg
}

func isValidHHMM(s string) bool {
	s = strings.TrimSpace(s)
	if len(s) != 5 || s[2] != ':' {
		return false
	}
	h, err1 := strconv.Atoi(s[:2])
	m, err2 := strconv.Atoi(s[3:])
	return err1 == nil && err2 == nil && h >= 0 && h <= 23 && m >= 0 && m <= 59
}

func (s *service) loadBatteryConfig() BatteryConfig {
	def := defaultBatteryConfig()
	raw := strings.TrimSpace(s.getSetting("battery_config"))
	if raw == "" {
		return def
	}
	// 先赋默认值，确保旧版 JSON 未含 home_only 时默认为 true
	cfg := def
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		return def
	}
	return normalizeBatteryConfig(cfg)
}

func (s *service) saveBatteryConfig(cfg BatteryConfig) (BatteryConfig, error) {
	cfg = normalizeBatteryConfig(cfg)
	b, err := json.Marshal(cfg)
	if err != nil {
		return cfg, err
	}
	return cfg, s.setSetting("battery_config", string(b))
}

func (s *service) recordBattery(level *int, charging *bool, plugged string, profile string, nowMs int64) bool {
	if prof := strings.ToLower(strings.TrimSpace(profile)); prof == "home" || prof == "company" {
		_ = s.setSetting("battery_profile", prof)
	}
	if level == nil || *level < 0 || *level > 100 {
		return false
	}
	_ = s.setSetting("battery_level", strconv.Itoa(*level))
	if charging != nil {
		if *charging {
			_ = s.setSetting("battery_charging", "1")
		} else {
			_ = s.setSetting("battery_charging", "0")
		}
	}
	p := strings.ToLower(strings.TrimSpace(plugged))
	switch p {
	case "ac", "usb", "wireless", "none":
		_ = s.setSetting("battery_plugged", p)
	case "":
		if charging != nil && !*charging {
			_ = s.setSetting("battery_plugged", "none")
		}
	}
	_ = s.setSetting("battery_updated_at", strconv.FormatInt(nowMs, 10))
	return true
}

func isBatteryInWatchWindow(cfg BatteryConfig, now time.Time) bool {
	if cfg.WorkdaysOnly {
		wd := now.Weekday()
		if wd == time.Saturday || wd == time.Sunday {
			return false
		}
	}
	hhmm := now.Format("15:04")
	start := strings.TrimSpace(cfg.WatchStart)
	end := strings.TrimSpace(cfg.WatchEnd)
	if start == "" || end == "" {
		return true
	}
	if start <= end {
		return hhmm >= start && hhmm <= end
	}
	// 支持跨午夜时间段（例如 22:30 ~ 01:00）
	return hhmm >= start || hhmm <= end
}

func (s *service) buildBatteryStatus(now time.Time) BatteryStatus {
	cfg := s.loadBatteryConfig()
	level := -1
	if raw := strings.TrimSpace(s.getSetting("battery_level")); raw != "" {
		if v, err := strconv.Atoi(raw); err == nil && v >= 0 && v <= 100 {
			level = v
		}
	}
	charging := s.getSetting("battery_charging") == "1"
	plugged := strings.TrimSpace(s.getSetting("battery_plugged"))
	profile := strings.TrimSpace(s.getSetting("battery_profile"))
	updatedAt, _ := strconv.ParseInt(s.getSetting("battery_updated_at"), 10, 64)
	device := s.getSetting("last_device_info")

	staleMs := int64(cfg.StaleMinutes) * 60 * 1000
	isStale := updatedAt <= 0 || now.UnixMilli()-updatedAt > staleMs
	inWindow := isBatteryInWatchWindow(cfg, now)
	// 若仅针对家里提醒，且当前上报来源为公司配置，则公司端自动静默不报警
	suppressedByCompany := cfg.HomeOnly && profile == "company"
	alertActive := cfg.Enabled && !suppressedByCompany && inWindow && !isStale && level >= 0 && level < cfg.Threshold && !charging
	staleAlert := cfg.Enabled && !suppressedByCompany && inWindow && isStale

	return BatteryStatus{
		Level:         level,
		Charging:      charging,
		Plugged:       plugged,
		Profile:       profile,
		UpdatedAt:     updatedAt,
		Device:        device,
		IsStale:       isStale,
		InWatchWindow: inWindow,
		AlertActive:   alertActive,
		StaleAlert:    staleAlert,
		Config:        cfg,
		ServerTime:    now.UnixMilli(),
	}
}

func (s *service) handleBattery(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	writeJSON(w, http.StatusOK, s.buildBatteryStatus(time.Now()))
}

func (s *service) handleBatteryConfig(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, http.StatusOK, s.loadBatteryConfig())
	case http.MethodPut, http.MethodPost:
		cur := s.loadBatteryConfig()
		var req struct {
			Enabled      *bool   `json:"enabled"`
			Threshold    *int    `json:"threshold"`
			WatchStart   *string `json:"watch_start"`
			WatchEnd     *string `json:"watch_end"`
			WorkdaysOnly *bool   `json:"workdays_only"`
			HomeOnly     *bool   `json:"home_only"`
			StaleMinutes *int    `json:"stale_minutes"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid json: " + err.Error()})
			return
		}
		if req.Enabled != nil {
			cur.Enabled = *req.Enabled
		}
		if req.Threshold != nil {
			cur.Threshold = *req.Threshold
		}
		if req.WatchStart != nil {
			cur.WatchStart = strings.TrimSpace(*req.WatchStart)
		}
		if req.WatchEnd != nil {
			cur.WatchEnd = strings.TrimSpace(*req.WatchEnd)
		}
		if req.WorkdaysOnly != nil {
			cur.WorkdaysOnly = *req.WorkdaysOnly
		}
		if req.HomeOnly != nil {
			cur.HomeOnly = *req.HomeOnly
		}
		if req.StaleMinutes != nil {
			cur.StaleMinutes = *req.StaleMinutes
		}
		if _, err := s.saveBatteryConfig(cur); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		bat := s.buildBatteryStatus(time.Now())
		s.broadcast(sseEvent{Type: "battery", Data: bat})
		writeJSON(w, http.StatusOK, bat)
	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
	}
}
