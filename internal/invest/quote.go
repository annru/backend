package invest

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"golang.org/x/text/encoding/simplifiedchinese"
)

type Quote struct {
	Code      string  `json:"code"`
	Name      string  `json:"name"`
	Price     float64 `json:"price"`
	PrevClose float64 `json:"prev_close"`
	ChangePct float64 `json:"change_pct"`
	QuoteTime string  `json:"quote_time"`
}

func (s *service) fetchQuotes(codes []string) map[string]Quote {
	out := map[string]Quote{}
	var missing []string
	now := time.Now()

	s.qMu.Lock()
	for _, c := range codes {
		if item, ok := s.qCache[c]; ok && now.Sub(item.fetchedAt) < 5*time.Second {
			out[c] = item.q
		} else {
			missing = append(missing, c)
		}
	}
	s.qMu.Unlock()

	if len(missing) == 0 {
		return out
	}

	var syms []string
	symToCode := map[string]string{}
	for _, c := range missing {
		m := strings.ToLower(inferMarket(c))
		sym := m + c
		syms = append(syms, sym)
		symToCode[sym] = c
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	url := "https://qt.gtimg.cn/q=" + strings.Join(syms, ",")
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return out
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return out
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	if err != nil {
		return out
	}
	decoded, err := simplifiedchinese.GB18030.NewDecoder().Bytes(raw)
	if err != nil {
		decoded = raw
	}

	s.qMu.Lock()
	defer s.qMu.Unlock()
	sc := bufio.NewScanner(strings.NewReader(string(decoded)))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		// 格式: v_sh600519="1~贵州茅台~600519~1500.00~1490.00~...";
		eq := strings.Index(line, "=\"")
		if eq < 3 {
			continue
		}
		sym := strings.TrimPrefix(line[:eq], "v_")
		code, ok := symToCode[sym]
		if !ok {
			continue
		}
		val := strings.TrimSuffix(strings.TrimSuffix(line[eq+2:], ";"), "\"")
		parts := strings.Split(val, "~")
		if len(parts) < 33 {
			continue
		}
		price, _ := strconv.ParseFloat(parts[3], 64)
		prevClose, _ := strconv.ParseFloat(parts[4], 64)
		pct, _ := strconv.ParseFloat(parts[32], 64)
		qt := strings.TrimSpace(parts[30])
		if len(qt) == 14 {
			qt = qt[8:10] + ":" + qt[10:12] + ":" + qt[12:14]
		}
		q := Quote{
			Code:      code,
			Name:      strings.TrimSpace(parts[1]),
			Price:     price,
			PrevClose: prevClose,
			ChangePct: pct,
			QuoteTime: qt,
		}
		if q.Price > 0 {
			out[code] = q
			s.qCache[code] = quoteCacheItem{q: q, fetchedAt: now}
		}
	}
	_ = fmt.Sprintf("")
	return out
}
