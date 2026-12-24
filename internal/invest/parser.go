package invest

import (
	"archive/zip"
	"bytes"
	"encoding/csv"
	"encoding/xml"
	"fmt"
	"html"
	"io"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"golang.org/x/text/encoding/simplifiedchinese"
)

func decodeText(raw []byte) string {
	// 去掉 UTF-8 BOM
	raw = bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})
	if utf8.Valid(raw) {
		return string(raw)
	}
	dec, err := simplifiedchinese.GB18030.NewDecoder().Bytes(raw)
	if err == nil {
		return string(dec)
	}
	return string(raw)
}

func cleanCell(s string) string {
	s = strings.TrimSpace(s)
	// 处理东方财富/Excel 导出的 ="600519" 或 '600519 格式
	if strings.HasPrefix(s, `="`) && strings.HasSuffix(s, `"`) && len(s) >= 3 {
		s = s[2 : len(s)-1]
	}
	s = strings.TrimPrefix(s, "'")
	return strings.TrimSpace(s)
}

var (
	reTr   = regexp.MustCompile(`(?is)<tr[^>]*>(.*?)</tr>`)
	reTd   = regexp.MustCompile(`(?is)<t[dh][^>]*>(.*?)</t[dh]>`)
	reTags = regexp.MustCompile(`(?is)<[^>]+>`)
)

func parseRows(text string) [][]string {
	lower := strings.ToLower(text)
	if strings.Contains(lower, "<table") && strings.Contains(lower, "<tr") {
		var rows [][]string
		for _, tr := range reTr.FindAllStringSubmatch(text, -1) {
			var cols []string
			for _, td := range reTd.FindAllStringSubmatch(tr[1], -1) {
				c := reTags.ReplaceAllString(td[1], "")
				c = html.UnescapeString(c)
				cols = append(cols, cleanCell(c))
			}
			if len(cols) > 0 {
				rows = append(rows, cols)
			}
		}
		return rows
	}

	// 判断分隔符：Tab 优先（东方财富 .xls 文本导出默认制表符）
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	tabCount := 0
	commaCount := 0
	for i := 0; i < len(lines) && i < 10; i++ {
		tabCount += strings.Count(lines[i], "\t")
		commaCount += strings.Count(lines[i], ",")
	}

	if tabCount >= commaCount && tabCount > 0 {
		var rows [][]string
		for _, line := range lines {
			if strings.TrimSpace(line) == "" {
				continue
			}
			parts := strings.Split(line, "\t")
			for i := range parts {
				parts[i] = cleanCell(parts[i])
			}
			rows = append(rows, parts)
		}
		return rows
	}

	r := csv.NewReader(strings.NewReader(text))
	r.FieldsPerRecord = -1
	r.LazyQuotes = true
	rawRows, err := r.ReadAll()
	if err != nil {
		return nil
	}
	for i := range rawRows {
		for j := range rawRows[i] {
			rawRows[i][j] = cleanCell(rawRows[i][j])
		}
	}
	return rawRows
}

func normalizeDate(s string) string {
	s = cleanCell(s)
	if s == "" {
		return ""
	}
	// 20261224 -> 2026-12-24
	if len(s) == 8 {
		if _, err := time.Parse("20060102", s); err == nil {
			return s[:4] + "-" + s[4:6] + "-" + s[6:8]
		}
	}
	s = strings.ReplaceAll(s, "/", "-")
	s = strings.ReplaceAll(s, ".", "-")
	if len(s) >= 10 {
		cand := s[:10]
		if _, err := time.Parse("2006-01-02", cand); err == nil {
			return cand
		}
	}
	for _, layout := range []string{"2006-1-2", "2006-01-02"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.Format("2006-01-02")
		}
	}
	return ""
}

func normalizeCode(s string) string {
	s = cleanCell(s)
	if s == "" {
		return ""
	}
	// 去掉 sh600519 / 600519.SH 等前后缀
	upper := strings.ToUpper(s)
	for _, p := range []string{"SH", "SZ", "BJ"} {
		upper = strings.TrimPrefix(upper, p)
		upper = strings.TrimSuffix(upper, "."+p)
	}
	digits := true
	for _, ch := range upper {
		if ch < '0' || ch > '9' {
			digits = false
			break
		}
	}
	if digits && len(upper) > 0 && len(upper) < 6 {
		return fmt.Sprintf("%06s", upper)
	}
	return upper
}

func parseFloat(s string) float64 {
	s = cleanCell(s)
	s = strings.ReplaceAll(s, ",", "")
	s = strings.TrimSuffix(s, "元")
	v, _ := strconv.ParseFloat(s, 64)
	return v
}

func colRefToIndex(ref string) int {
	col := 0
	for _, ch := range ref {
		if ch >= 'A' && ch <= 'Z' {
			col = col*26 + int(ch-'A'+1)
		} else if ch >= 'a' && ch <= 'z' {
			col = col*26 + int(ch-'a'+1)
		} else {
			break
		}
	}
	return col - 1
}

func parseXLSXRows(raw []byte) ([][]string, error) {
	zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		return nil, err
	}
	files := map[string]*zip.File{}
	for _, f := range zr.File {
		files[f.Name] = f
	}

	var shared []string
	if sf, ok := files["xl/sharedStrings.xml"]; ok {
		rc, err := sf.Open()
		if err == nil {
			var sst struct {
				SI []struct {
					T string `xml:"t"`
					R []struct {
						T string `xml:"t"`
					} `xml:"r"`
				} `xml:"si"`
			}
			_ = xml.NewDecoder(rc).Decode(&sst)
			_ = rc.Close()
			for _, si := range sst.SI {
				if len(si.R) > 0 {
					var sb strings.Builder
					for _, r := range si.R {
						sb.WriteString(r.T)
					}
					shared = append(shared, sb.String())
				} else {
					shared = append(shared, si.T)
				}
			}
		}
	}

	var sheetFile *zip.File
	for _, name := range []string{"xl/worksheets/sheet1.xml", "xl/worksheets/sheet0.xml"} {
		if f, ok := files[name]; ok {
			sheetFile = f
			break
		}
	}
	if sheetFile == nil {
		for name, f := range files {
			if strings.HasPrefix(name, "xl/worksheets/sheet") && strings.HasSuffix(name, ".xml") {
				sheetFile = f
				break
			}
		}
	}
	if sheetFile == nil {
		return nil, fmt.Errorf("xlsx 中未找到工作表")
	}

	rc, err := sheetFile.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()

	var ws struct {
		Rows []struct {
			Cells []struct {
				R  string `xml:"r,attr"`
				T  string `xml:"t,attr"`
				V  string `xml:"v"`
				IS struct {
					T string `xml:"t"`
				} `xml:"is"`
			} `xml:"c"`
		} `xml:"sheetData>row"`
	}
	if err := xml.NewDecoder(rc).Decode(&ws); err != nil {
		return nil, err
	}

	var rows [][]string
	for _, r := range ws.Rows {
		maxCol := len(r.Cells)
		for _, c := range r.Cells {
			if idx := colRefToIndex(c.R); idx+1 > maxCol {
				maxCol = idx + 1
			}
		}
		if maxCol == 0 {
			continue
		}
		row := make([]string, maxCol)
		for i, c := range r.Cells {
			idx := colRefToIndex(c.R)
			if idx < 0 || idx >= maxCol {
				idx = i
			}
			val := c.V
			switch c.T {
			case "s":
				if si, err := strconv.Atoi(strings.TrimSpace(c.V)); err == nil && si >= 0 && si < len(shared) {
					val = shared[si]
				}
			case "inlineStr":
				val = c.IS.T
			}
			row[idx] = cleanCell(val)
		}
		rows = append(rows, row)
	}
	return rows, nil
}

func mapSide(raw string) string {
	s := strings.TrimSpace(raw)
	switch {
	case strings.Contains(s, "天天宝") || strings.Contains(s, "银证") || strings.Contains(s, "转入") || strings.Contains(s, "转出") || strings.Contains(s, "利息"):
		return "skip"
	case strings.Contains(s, "买") || strings.Contains(s, "申购") || strings.Contains(s, "中签"):
		return "buy"
	case strings.Contains(s, "卖") || strings.Contains(s, "赎回"):
		return "sell"
	case strings.Contains(s, "红") || strings.Contains(s, "派息") || strings.Contains(s, "股息") || strings.Contains(s, "分红"):
		return "dividend"
	default:
		return ""
	}
}

type colIndex struct {
	date, time, code, name, side, price, shares, amount int
	comm, tax, transfer, otherFee, net, tradeNo         int
}

func findHeader(rows [][]string) (int, colIndex, bool) {
	for i, row := range rows {
		if i > 15 {
			break
		}
		idx := colIndex{-1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1}
		for c, cell := range row {
			h := strings.ReplaceAll(cleanCell(cell), " ", "")
			switch {
			case h == "成交日期" || h == "发生日期" || h == "交割日期" || h == "委托日期":
				if idx.date < 0 {
					idx.date = c
				}
			case h == "成交时间" || h == "发生时间":
				idx.time = c
			case h == "证券代码" || h == "股票代码" || h == "基金代码":
				idx.code = c
			case h == "证券名称" || h == "股票名称" || h == "证券简称":
				idx.name = c
			case h == "操作" || h == "买卖标志" || h == "业务名称" || h == "交易类型" || h == "交易类别" || h == "委托方向" || h == "买卖":
				if idx.side < 0 {
					idx.side = c
				}
			case h == "成交均价" || h == "成交价格" || h == "成交价" || h == "价格":
				if idx.price < 0 {
					idx.price = c
				}
			case h == "成交数量" || h == "发生数量" || h == "成交股数" || h == "数量":
				if idx.shares < 0 {
					idx.shares = c
				}
			case h == "成交金额" || h == "成交总额":
				idx.amount = c
			case h == "佣金" || h == "手续费" || h == "净佣金":
				if idx.comm < 0 {
					idx.comm = c
				}
			case h == "印花税":
				idx.tax = c
			case h == "过户费" || h == "交易规费":
				if idx.transfer < 0 {
					idx.transfer = c
				}
			case h == "其他费用" || h == "其他费":
				if idx.otherFee < 0 {
					idx.otherFee = c
				}
			case h == "发生金额" || h == "清算金额" || h == "资金发生数":
				if idx.net < 0 {
					idx.net = c
				}
			case h == "成交编号" || h == "合同编号" || h == "委托编号" || h == "流水号":
				if idx.tradeNo < 0 {
					idx.tradeNo = c
				}
			}
		}
		if idx.date >= 0 && idx.code >= 0 && idx.side >= 0 {
			return i, idx, true
		}
	}
	return -1, colIndex{}, false
}

func getCol(row []string, c int) string {
	if c < 0 || c >= len(row) {
		return ""
	}
	return row[c]
}

func ParseEastmoneyBytes(raw []byte) ([]Trade, int, int, error) {
	var rows [][]string
	// 检测 .xlsx (PKZip magic)
	if len(raw) >= 4 && raw[0] == 'P' && raw[1] == 'K' && raw[2] == 0x03 && raw[3] == 0x04 {
		var err error
		rows, err = parseXLSXRows(raw)
		if err != nil {
			return nil, 0, 0, fmt.Errorf("解析 .xlsx 失败: %v", err)
		}
	} else {
		text := decodeText(raw)
		rows = parseRows(text)
	}
	if len(rows) < 2 {
		return nil, 0, 0, fmt.Errorf("文件内容为空或无法识别表格结构")
	}
	hRow, idx, ok := findHeader(rows)
	if !ok {
		return nil, len(rows), 0, fmt.Errorf("未识别到东方财富交割单/历史成交表头（需包含 成交日期/发生日期、证券代码、操作/交易类别）")
	}

	now := time.Now().UnixMilli()
	var trades []Trade
	skipped := 0
	for i := hRow + 1; i < len(rows); i++ {
		row := rows[i]
		d := normalizeDate(getCol(row, idx.date))
		code := normalizeCode(getCol(row, idx.code))
		side := mapSide(getCol(row, idx.side))
		if d == "" || code == "" || code == "--" || side == "" || side == "skip" {
			skipped++
			continue
		}

		price := math.Abs(parseFloat(getCol(row, idx.price)))
		shares := math.Abs(parseFloat(getCol(row, idx.shares)))
		amount := math.Abs(parseFloat(getCol(row, idx.amount)))
		comm := math.Abs(parseFloat(getCol(row, idx.comm)))
		tax := math.Abs(parseFloat(getCol(row, idx.tax)))
		xfer := math.Abs(parseFloat(getCol(row, idx.transfer))) + math.Abs(parseFloat(getCol(row, idx.otherFee)))
		totalFee := round2(comm + tax + xfer)
		net := parseFloat(getCol(row, idx.net))

		if amount == 0 && price > 0 && shares > 0 {
			amount = round2(price * shares)
		}
		if side != "dividend" && shares == 0 && amount == 0 {
			skipped++
			continue
		}
		if net == 0 {
			if side == "buy" {
				net = -round2(amount + totalFee)
			} else if side == "sell" {
				net = round2(amount - totalFee)
			} else {
				net = round2(amount)
			}
		}

		t := Trade{
			TradeDate:   d,
			TradeTime:   cleanCell(getCol(row, idx.time)),
			Code:        code,
			Name:        cleanCell(getCol(row, idx.name)),
			Market:      inferMarket(code),
			Side:        side,
			Price:       round3(price),
			Shares:      shares,
			Amount:      round2(amount),
			Commission:  round2(comm),
			StampTax:    round2(tax),
			TransferFee: round2(xfer),
			TotalFee:    totalFee,
			NetAmount:   round2(net),
			TradeNo:     cleanCell(getCol(row, idx.tradeNo)),
			Source:      "eastmoney",
			CreatedAt:   now,
		}
		t.DedupKey = buildDedupKey(t)
		trades = append(trades, t)
	}
	return trades, len(rows) - hRow - 1, skipped, nil
}

func (s *service) handleImport(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	if err := r.ParseMultipartForm(32 << 20); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请使用 multipart 上传文件: " + err.Error()})
		return
	}
	file, _, err := r.FormFile("file")
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "未收到上传文件 (field=file)"})
		return
	}
	defer file.Close()

	raw, err := io.ReadAll(io.LimitReader(file, 20<<20))
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
		return
	}

	trades, totalRows, skipped, err := ParseEastmoneyBytes(raw)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error()})
		return
	}

	previewOnly := r.URL.Query().Get("preview") == "1" || r.FormValue("preview") == "1"
	if previewOnly {
		preview := trades
		if len(preview) > 100 {
			preview = preview[:100]
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":          true,
			"preview":     true,
			"total_rows":  totalRows,
			"parsed_rows": len(trades),
			"skipped":     skipped,
			"items":       preview,
		})
		return
	}

	inserted := 0
	duplicated := 0
	for _, t := range trades {
		ok, err := s.insertTrade(t)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"error": err.Error()})
			return
		}
		if ok {
			inserted++
		} else {
			duplicated++
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"total_rows":  totalRows,
		"parsed_rows": len(trades),
		"inserted":    inserted,
		"duplicated":  duplicated,
		"skipped":     skipped,
	})
}
