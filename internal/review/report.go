package review

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// AIConfig 复用主程序配置中的 OpenAI 兼容参数（未配置时不影响内置完整复盘报告生成）。
type AIConfig struct {
	BaseURL        string
	APIKey         string
	Model          string
	TimeoutSeconds int
}

func (c AIConfig) Enabled() bool {
	return strings.TrimSpace(c.Model) != "" && strings.TrimSpace(c.BaseURL) != ""
}

// BuildAutoReport 根据全模块聚合数据（及可选的上一年快照）生成结构化中文年度复盘报告（Markdown）。
func BuildAutoReport(snap YearSnapshot, prev *YearSnapshot) string {
	var sb strings.Builder
	nowStr := time.Now().In(time.Local).Format("2006-01-02 15:04")
	curYear := time.Now().In(time.Local).Format("2006")

	sb.WriteString(fmt.Sprintf("# %s 年度个人复盘报告\n\n", snap.Year))
	if snap.Year == curYear {
		sb.WriteString(fmt.Sprintf("> 统计时间：%s（本年度仍在进行中，后续新增数据后可随时点击「更新复盘」）\n", nowStr))
	} else {
		sb.WriteString(fmt.Sprintf("> 统计时间：%s\n", nowStr))
	}
	sb.WriteString(fmt.Sprintf("> 数据覆盖：%d / 8 个模块 · 共沉淀 %d 条生活与财务记录", snap.ActiveModules, snap.TotalDataPoints))
	if len(snap.Keywords) > 0 {
		sb.WriteString(" · 年度关键词：**" + strings.Join(snap.Keywords, " / ") + "**")
	}
	sb.WriteString("\n\n")

	// 1. 总览与节奏
	sb.WriteString("## 一、年度总览与生活节奏\n\n")
	if snap.TotalDataPoints == 0 {
		sb.WriteString(fmt.Sprintf("%s 年目前在各模块尚未检索到记录，录入数据后再更新复盘即可自动汇总。\n\n", snap.Year))
		return sb.String()
	}
	peakM, peakAct := "", 0
	for _, p := range snap.MonthlyActivity {
		if p.TotalActions > peakAct {
			peakAct = p.TotalActions
			peakM = p.Month
		}
	}
	if peakM != "" {
		sb.WriteString(fmt.Sprintf("- **最充实月份**：%s（跨模块共记录 **%d** 次生活动态）。\n", peakM, peakAct))
	}
	for _, h := range snap.Highlights {
		sb.WriteString("- " + h + "\n")
	}
	sb.WriteString("\n")

	// 2. 收支与财务
	sb.WriteString("## 二、财务与收支盘点\n\n")
	f := snap.Finance
	if f.RecordedMonths == 0 {
		sb.WriteString("- 本年度暂未录入月度收支记录。\n\n")
	} else {
		sb.WriteString(fmt.Sprintf("- **收支大盘**：已记录 **%d** 个月，年度总收入 **¥%.2f**，总支出 **¥%.2f**，净结余 **%s¥%.2f**（储蓄率 **%.1f%%**）。\n",
			f.RecordedMonths, f.TotalIncome, f.TotalExpense, signOf(f.NetSavings), absF(f.NetSavings), f.SavingsRate))
		sb.WriteString(fmt.Sprintf("- **收入构成**：工资收入 ¥%.2f · 网球陪练 ¥%.2f · 投资净盈亏 **%s¥%.2f**（天天基金 %s¥%.2f，东方财富 %s¥%.2f）。\n",
			f.Salary, f.TennisCoach,
			signOf(f.InvestTotal), absF(f.InvestTotal),
			signOf(f.InvestTiantian), absF(f.InvestTiantian),
			signOf(f.InvestEastmoney), absF(f.InvestEastmoney)))
		sb.WriteString(fmt.Sprintf("- **支出构成**：日常消费 ¥%.2f · 银行贷款利息 ¥%.2f（浦发银行 ¥%.2f，招商银行 ¥%.2f）。\n",
			f.LivingExpense, f.LoanInterest, f.LoanSPDB, f.LoanCMB))
		if f.BestNetMonth != "" {
			sb.WriteString(fmt.Sprintf("- **单月极值**：结余最高月为 **%s**（%s¥%.2f），支出最高月为 **%s**（¥%.2f）。\n",
				f.BestNetMonth, signOf(f.BestNetValue), absF(f.BestNetValue), f.MaxSpendMonth, f.MaxSpendValue))
		}
		if prev != nil && prev.Finance.RecordedMonths > 0 {
			diffNet := round2(f.NetSavings - prev.Finance.NetSavings)
			diffInv := round2(f.InvestTotal - prev.Finance.InvestTotal)
			sb.WriteString(fmt.Sprintf("- **同比 %s 年**：净结余变动 **%s¥%.2f**，投资收益变动 **%s¥%.2f**。\n",
				prev.Year, signOf(diffNet), absF(diffNet), signOf(diffInv), absF(diffInv)))
		}
		sb.WriteString("\n")
	}

	// 3. 网球与运动
	sb.WriteString("## 三、网球与运动状态\n\n")
	t := snap.Tennis
	if t.TotalSessions == 0 && t.WatchCount == 0 && t.VideoCount == 0 {
		sb.WriteString("- 本年度暂无网球运动记录。\n\n")
	} else {
		sb.WriteString(fmt.Sprintf("- **上场频次**：共打球 **%d** 场（普通约球 %d 场 + 陪练 %d 场，另取消 %d 场），累计时长约 **%.1f** 小时。\n",
			t.TotalSessions, t.NormalSessions, t.CoachSessions, t.CancelledCount, t.TotalHours))
		if t.CoachIncome > 0 {
			sb.WriteString(fmt.Sprintf("- **陪练副业**：陪练收费累计 **¥%.2f**，把热爱转化成了稳定的正向现金流。\n", t.CoachIncome))
		}
		if len(t.TopPartners) > 0 {
			sb.WriteString(fmt.Sprintf("- **核心球友**：全年共与 **%d** 位球友切磋，最常约：%s。\n", t.UniquePartners, joinTopList(t.TopPartners, "场")))
		}
		if len(t.TopCourts) > 0 {
			sb.WriteString(fmt.Sprintf("- **常驻球场**：打卡 **%d** 座球场，最常去：%s。\n", t.UniqueCourts, joinTopList(t.TopCourts, "次")))
		}
		if t.PeakMonth != "" {
			sb.WriteString(fmt.Sprintf("- **最燃月份**：%s（单月上场 **%d** 场）。\n", t.PeakMonth, t.PeakMonthCount))
		}
		if t.WatchCount > 0 || t.VideoCount > 0 {
			sb.WriteString(fmt.Sprintf("- **观赛与影像**：现场观赛 **%d** 场（花费 ¥%.2f），收录网球专题视频 **%d** 部。\n", t.WatchCount, t.WatchSpend, t.VideoCount))
		}
		if prev != nil && prev.Tennis.TotalSessions > 0 {
			diff := t.TotalSessions - prev.Tennis.TotalSessions
			sb.WriteString(fmt.Sprintf("- **同比 %s 年**：打球场次 **%s%d** 场。\n", prev.Year, intSign(diff), diff))
		}
		sb.WriteString("\n")
	}

	// 4. 饮食与健康
	sb.WriteString("## 四、饮食习惯与身体健康\n\n")
	d := snap.Diet
	h := snap.Health
	if d.TotalRecords == 0 && h.VisitCount == 0 {
		sb.WriteString("- 本年度暂无饮食与健康档案记录。\n\n")
	} else {
		if d.TotalRecords > 0 {
			sb.WriteString(fmt.Sprintf("- **饮食记录**：全年记录 **%d** 餐（覆盖 **%d** 天，留存美食照片 %d 张），其中堂食 %d 次、在家做 %d 次、外卖 %d 次。\n",
				d.TotalRecords, d.ActiveDays, d.PhotoCount, d.DineInCount, d.HomeCookCount, d.TakeoutCount))
			if len(d.TopShops) > 0 {
				sb.WriteString(fmt.Sprintf("- **年度宝藏店铺**：%s。\n", joinTopList(d.TopShops, "次")))
			}
			if len(d.TopTags) > 0 {
				sb.WriteString(fmt.Sprintf("- **高频饮食标签**：%s。\n", joinTopList(d.TopTags, "次")))
			}
		}
		if h.VisitCount > 0 {
			sb.WriteString(fmt.Sprintf("- **健康与体检**：共记录 **%d** 次就诊/体检（总费用 ¥%.2f，其中自费 ¥%.2f，医保 ¥%.2f）。\n",
				h.VisitCount, h.TotalCost, h.SelfPaid, h.InsurancePaid))
			if len(h.RecentTitles) > 0 {
				sb.WriteString("- **健康事件**：" + strings.Join(h.RecentTitles, "；") + "。\n")
			}
		}
		sb.WriteString("\n")
	}

	// 5. 旅行与世界
	sb.WriteString("## 五、旅行与足迹\n\n")
	tr := snap.Trip
	if tr.TotalTickets == 0 {
		sb.WriteString("- 本年度暂无旅行票务记录。\n\n")
	} else {
		sb.WriteString(fmt.Sprintf("- **出行概况**：共收集 **%d** 张票根（有效出行 %d 程、酒店 %d 晚、门票演出 %d 次），总里程 **%.0f km**，旅行花费 **¥%.2f**。\n",
			tr.TotalTickets, tr.CompletedTrips, tr.HotelNights, tr.EventTickets, tr.TotalDistanceKm, tr.TotalSpending))
		if tr.LongestTrip != "" {
			sb.WriteString(fmt.Sprintf("- **年度最远单程**：%s（%.0f km）。\n", tr.LongestTrip, tr.LongestKm))
		}
		if len(tr.TopDestinations) > 0 {
			sb.WriteString(fmt.Sprintf("- **高频目的地**：%s。\n", joinTopList(tr.TopDestinations, "次")))
		}
		sb.WriteString("\n")
	}

	// 6. 日记、人际与影像沉淀
	sb.WriteString("## 六、心境沉淀、人际来往与影像\n\n")
	dy := snap.Diary
	rl := snap.Relation
	tp := snap.Topic
	if dy.TotalCount == 0 && rl.InteractionCount == 0 && tp.TotalItems == 0 {
		sb.WriteString("- 本年度暂无日记、人际或专题影像记录。\n\n")
	} else {
		if dy.TotalCount > 0 {
			sb.WriteString(fmt.Sprintf("- **内心记录**：写下 **%d** 篇日记（共 **%d** 字，篇均 %d 字），标记收藏 **%d** 篇。",
				dy.TotalCount, dy.TotalWords, dy.AvgWords, dy.FavoriteCount))
			if len(dy.TopMoods) > 0 {
				sb.WriteString("高频心情：" + joinTopList(dy.TopMoods, "次") + "。")
			}
			sb.WriteString("\n")
			if len(dy.StarredTitles) > 0 {
				sb.WriteString("- **年度收藏日记**：" + strings.Join(dy.StarredTitles, "；") + "。\n")
			}
		}
		if rl.InteractionCount > 0 || rl.NewPeopleMet > 0 {
			sb.WriteString(fmt.Sprintf("- **人际温度**：全年与 **%d** 位联系人发生 **%d** 次来往互动，新结识 **%d** 位朋友，亲密度净变化 **%s%d**。\n",
				rl.ContactedPeople, rl.InteractionCount, rl.NewPeopleMet, intSign(rl.NetIntimacyDelta), rl.NetIntimacyDelta))
			if len(rl.TopPeople) > 0 {
				sb.WriteString(fmt.Sprintf("- **核心交集圈**：%s。\n", joinTopList(rl.TopPeople, "次")))
			}
		}
		if tp.TotalItems > 0 {
			sb.WriteString(fmt.Sprintf("- **影像专题**：沉淀 **%d** 件作品（图片 %d 张、视频 %d 个），分布在 %d 个专题", tp.TotalItems, tp.ImageCount, tp.VideoCount, tp.ActiveTopics))
			if len(tp.TopTopics) > 0 {
				sb.WriteString("（最活跃：" + joinTopList(tp.TopTopics, "件") + "）")
			}
			sb.WriteString("。\n")
		}
		sb.WriteString("\n")
	}

	// 7. 复盘思考引导
	sb.WriteString("## 七、复盘思考清单（可在下方「我的个人复盘笔记」填写）\n\n")
	sb.WriteString("1. **财务**：今年收入结构是否更健康？投资亏损/盈利背后的决策习惯有哪些值得复盘？\n")
	sb.WriteString("2. **习惯与健康**：饮食与运动节奏是否达到预期？体检/身体信号提醒了自己哪些需要注意的地方？\n")
	sb.WriteString("3. **关系与内心**：哪些人给你带来了正向能量？哪些时刻最值得被记住？\n")
	sb.WriteString("4. **下一年**：如果明年只聚焦 3 个最重要的目标，分别是什么？\n")

	return sb.String()
}

func signOf(v float64) string {
	if v > 0.004 {
		return "+"
	}
	if v < -0.004 {
		return "-"
	}
	return ""
}

func absF(v float64) float64 {
	if v < 0 {
		return -v
	}
	return v
}

func intSign(v int) string {
	if v > 0 {
		return "+"
	}
	return ""
}

func joinTopList(items []NameCount, unit string) string {
	parts := make([]string, 0, len(items))
	for _, it := range items {
		parts = append(parts, fmt.Sprintf("%s（%d%s）", it.Name, it.Count, unit))
	}
	return strings.Join(parts, "、")
}

// GenerateAIReport 调用 OpenAI 兼容接口基于全模块快照生成个性化的年度复盘深度评述。
func GenerateAIReport(ctx context.Context, cfg AIConfig, snap YearSnapshot, prev *YearSnapshot, userNotes string) (string, error) {
	if !cfg.Enabled() {
		return "", fmt.Errorf("尚未在 config.json 配置 openai_model 与 openai_base_url")
	}
	timeout := cfg.TimeoutSeconds
	if timeout <= 0 {
		timeout = 120
	}
	ctx, cancel := context.WithTimeout(ctx, time.Duration(timeout)*time.Second)
	defer cancel()

	dataObj := map[string]any{
		"year_snapshot": snap,
	}
	if prev != nil {
		dataObj["previous_year_snapshot"] = prev
	}
	if strings.TrimSpace(userNotes) != "" {
		dataObj["user_reflections"] = userNotes
	}
	rawJSON, _ := json.MarshalIndent(dataObj, "", "  ")

	prompt := fmt.Sprintf(`你是一位真诚、细致、具备财务与生活洞察力的个人年度复盘顾问。
以下是用户 %s 年在「人生系统」全部 8 个模块（收支财务、网球运动、健康饮食、健康档案、旅行足迹、个人日记、人际关系、专题影像）的真实聚合数据：

%s

请基于上述真实数据，用中文撰写一份结构清晰、有温度、有具体数字支撑、不过度说教的《%s 年度深度复盘》Markdown 报告，包含：
1. 年度画像与一句话定调
2. 财务与投资复盘（客观看待工资、投资盈亏、副业陪练收入与支出/利息结构）
3. 运动、饮食与健康状态评估
4. 生活广度与内心成长（旅行、日记心情、人际关系）
5. 给下一年的 3~5 条务实且可落地的行动建议

要求：所有引用的数字必须严格来自提供的数据，不要编造不存在的数据；如果某模块今年数据为空，简短略过即可。`, snap.Year, string(rawJSON), snap.Year)

	reqBody := map[string]any{
		"model": cfg.Model,
		"messages": []map[string]string{
			{"role": "system", "content": "你是严谨且温暖的个人年度复盘顾问，擅长用数据讲清一年的成长与改进方向。"},
			{"role": "user", "content": prompt},
		},
		"temperature": 0.6,
	}
	bs, _ := json.Marshal(reqBody)
	endpoint := strings.TrimRight(cfg.BaseURL, "/") + "/chat/completions"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bs))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	if strings.TrimSpace(cfg.APIKey) != "" {
		req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(cfg.APIKey))
	}

	client := &http.Client{Timeout: time.Duration(timeout) * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	respBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("AI 接口返回 HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(respBytes)))
	}
	var parsed struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(respBytes, &parsed); err != nil {
		return "", err
	}
	if len(parsed.Choices) == 0 || strings.TrimSpace(parsed.Choices[0].Message.Content) == "" {
		return "", fmt.Errorf("AI 返回内容为空")
	}
	return strings.TrimSpace(parsed.Choices[0].Message.Content), nil
}
