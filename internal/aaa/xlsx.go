package aaa

import (
	"archive/zip"
	"bytes"
	"encoding/csv"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"
)

// ParsedMumuRow 表示从木木导出文件解析出的一条原始账单记录。
type ParsedMumuRow struct {
	Time        string
	Type        string // "支出" | "收入"
	Category    string
	SubCategory string
	Amount      float64 // 非负金额
	Ledger      string
	AccountOut  string
	AccountIn   string
	Note        string
	Reimburse   string
	Discount    float64
	Tags        []string
	Member      string
}

// ParseMumuBytes 解析木木导出的 .xlsx 或 .csv 文件字节流。
func ParseMumuBytes(filename string, data []byte) ([]ParsedMumuRow, error) {
	lower := strings.ToLower(strings.TrimSpace(filename))
	if strings.HasSuffix(lower, ".csv") || (len(data) >= 2 && !(data[0] == 'P' && data[1] == 'K')) {
		return parseMumuCSV(data)
	}
	return parseMumuXLSX(data)
}

func parseMumuCSV(data []byte) ([]ParsedMumuRow, error) {
	// 去除 UTF-8 BOM
	data = bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF})
	r := csv.NewReader(bytes.NewReader(data))
	r.FieldsPerRecord = -1
	rows, err := r.ReadAll()
	if err != nil {
		return nil, fmt.Errorf("parse csv: %w", err)
	}
	return convertMatrixToMumuRows(rows)
}

type xlsxSharedStrings struct {
	Items []xlsxSI `xml:"si"`
}

type xlsxSI struct {
	T    string    `xml:"t"`
	Runs []xlsxRun `xml:"r"`
}

type xlsxRun struct {
	T string `xml:"t"`
}

type xlsxWorksheet struct {
	Rows []xlsxRow `xml:"sheetData>row"`
}

type xlsxRow struct {
	Cells []xlsxCell `xml:"c"`
}

type xlsxCell struct {
	Ref       string      `xml:"r,attr"`
	Type      string      `xml:"t,attr"`
	Value     string      `xml:"v"`
	InlineStr *xlsxInline `xml:"is"`
}

type xlsxInline struct {
	T    string    `xml:"t"`
	Runs []xlsxRun `xml:"r"`
}

func parseMumuXLSX(data []byte) ([]ParsedMumuRow, error) {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, fmt.Errorf("open xlsx zip: %w", err)
	}

	var sharedStrings []string
	var sheetFiles []*zip.File

	for _, f := range zr.File {
		switch {
		case f.Name == "xl/sharedStrings.xml":
			ss, err := readSharedStrings(f)
			if err != nil {
				return nil, fmt.Errorf("read sharedStrings: %w", err)
			}
			sharedStrings = ss
		case strings.HasPrefix(f.Name, "xl/worksheets/sheet") && strings.HasSuffix(f.Name, ".xml"):
			sheetFiles = append(sheetFiles, f)
		}
	}
	if len(sheetFiles) == 0 {
		return nil, errors.New("xlsx 中未找到工作表")
	}
	sort.Slice(sheetFiles, func(i, j int) bool { return sheetFiles[i].Name < sheetFiles[j].Name })

	rc, err := sheetFiles[0].Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()

	rawSheet, err := io.ReadAll(rc)
	if err != nil {
		return nil, err
	}
	var ws xlsxWorksheet
	if err := xml.Unmarshal(rawSheet, &ws); err != nil {
		return nil, fmt.Errorf("parse worksheet xml: %w", err)
	}

	matrix := make([][]string, 0, len(ws.Rows))
	for _, r := range ws.Rows {
		if len(r.Cells) == 0 {
			continue
		}
		row := make([]string, 0, len(r.Cells))
		for seqIdx, c := range r.Cells {
			col := columnIndexFromRef(c.Ref)
			if col < 0 {
				col = seqIdx
			}
			for len(row) <= col {
				row = append(row, "")
			}
			row[col] = extractCellText(c, sharedStrings)
		}
		matrix = append(matrix, row)
	}
	return convertMatrixToMumuRows(matrix)
}

func readSharedStrings(f *zip.File) ([]string, error) {
	rc, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	raw, err := io.ReadAll(rc)
	if err != nil {
		return nil, err
	}
	var ss xlsxSharedStrings
	if err := xml.Unmarshal(raw, &ss); err != nil {
		return nil, err
	}
	out := make([]string, len(ss.Items))
	for i, item := range ss.Items {
		if len(item.Runs) > 0 {
			var b strings.Builder
			for _, run := range item.Runs {
				b.WriteString(run.T)
			}
			out[i] = b.String()
		} else {
			out[i] = item.T
		}
	}
	return out, nil
}

func extractCellText(c xlsxCell, ss []string) string {
	switch c.Type {
	case "s":
		idx, err := strconv.Atoi(strings.TrimSpace(c.Value))
		if err == nil && idx >= 0 && idx < len(ss) {
			return ss[idx]
		}
		return ""
	case "inlineStr":
		if c.InlineStr == nil {
			return ""
		}
		if len(c.InlineStr.Runs) > 0 {
			var b strings.Builder
			for _, run := range c.InlineStr.Runs {
				b.WriteString(run.T)
			}
			return b.String()
		}
		return c.InlineStr.T
	default:
		return c.Value
	}
}

func columnIndexFromRef(ref string) int {
	if ref == "" {
		return -1
	}
	n := 0
	found := false
	for i := 0; i < len(ref); i++ {
		ch := ref[i]
		if ch >= 'A' && ch <= 'Z' {
			n = n*26 + int(ch-'A'+1)
			found = true
		} else if ch >= 'a' && ch <= 'z' {
			n = n*26 + int(ch-'a'+1)
			found = true
		} else {
			break
		}
	}
	if !found {
		return -1
	}
	return n - 1
}

func convertMatrixToMumuRows(matrix [][]string) ([]ParsedMumuRow, error) {
	if len(matrix) < 2 {
		return nil, errors.New("文件内容为空或缺少数据行")
	}

	// 找到表头行（含「时间」和「金额」）
	headerIdx := -1
	colMap := map[string]int{}
	for i := 0; i < len(matrix) && i < 10; i++ {
		tmp := map[string]int{}
		for j, cell := range matrix[i] {
			key := strings.TrimSpace(cell)
			if key != "" {
				tmp[key] = j
			}
		}
		_, hasTime := tmp["时间"]
		_, hasAmt := tmp["金额"]
		if hasTime && hasAmt {
			headerIdx = i
			colMap = tmp
			break
		}
	}
	if headerIdx < 0 {
		return nil, errors.New("未识别到木木账单表头（需包含「时间」「金额」列）")
	}

	get := func(row []string, names ...string) string {
		for _, name := range names {
			if idx, ok := colMap[name]; ok && idx >= 0 && idx < len(row) {
				return strings.TrimSpace(row[idx])
			}
		}
		return ""
	}

	out := make([]ParsedMumuRow, 0, len(matrix)-headerIdx-1)
	for i := headerIdx + 1; i < len(matrix); i++ {
		row := matrix[i]
		rawTime := normalizeMumuTime(get(row, "时间", "日期"))
		rawAmt := get(row, "金额")
		if rawTime == "" && rawAmt == "" {
			continue
		}
		amtVal, err := parseAmountString(rawAmt)
		if err != nil {
			continue
		}
		typ := get(row, "类型", "收支类型")
		if typ == "" {
			if amtVal > 0 {
				typ = "收入"
			} else {
				typ = "支出"
			}
		}
		discount, _ := parseAmountString(get(row, "优惠"))
		ledger := get(row, "账本")
		if ledger == "" {
			ledger = "啊啊啊"
		}
		out = append(out, ParsedMumuRow{
			Time:        rawTime,
			Type:        typ,
			Category:    get(row, "分类", "一级分类"),
			SubCategory: get(row, "二级分类", "子分类"),
			Amount:      math.Abs(amtVal),
			Ledger:      ledger,
			AccountOut:  get(row, "转出账户", "账户"),
			AccountIn:   get(row, "转入账户"),
			Note:        get(row, "备注"),
			Reimburse:   get(row, "报销"),
			Discount:    math.Abs(discount),
			Tags:        parseMumuTags(get(row, "标签")),
			Member:      get(row, "成员"),
		})
	}
	return out, nil
}

func parseAmountString(s string) (float64, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0, nil
	}
	s = strings.ReplaceAll(s, ",", "")
	s = strings.ReplaceAll(s, "¥", "")
	s = strings.ReplaceAll(s, "￥", "")
	s = strings.ReplaceAll(s, " ", "")
	v, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return 0, err
	}
	return math.Round(v*100) / 100, nil
}

func normalizeMumuTime(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return ""
	}
	// 兼容 Excel 序列号日期（如 45678.5）
	if f, err := strconv.ParseFloat(s, 64); err == nil && f > 20000 && f < 90000 {
		base := time.Date(1899, 12, 30, 0, 0, 0, 0, time.Local)
		sec := int64(math.Round(f * 86400))
		return base.Add(time.Duration(sec) * time.Second).Format("2006-01-02 15:04")
	}
	s = strings.ReplaceAll(s, "/", "-")
	layouts := []string{
		"2006-01-02 15:04:05",
		"2006-01-02 15:04",
		"2006-1-2 15:04:05",
		"2006-1-2 15:04",
		"2006-01-02",
		"2006-1-2",
		"2006-01-02T15:04:05",
		"2006-01-02T15:04",
	}
	for _, layout := range layouts {
		if t, err := time.ParseInLocation(layout, s, time.Local); err == nil {
			return t.Format("2006-01-02 15:04")
		}
	}
	return s
}

func parseMumuTags(s string) []string {
	s = strings.TrimSpace(s)
	if s == "" {
		return []string{}
	}
	s = strings.ReplaceAll(s, "，", ",")
	s = strings.ReplaceAll(s, "、", ",")
	s = strings.ReplaceAll(s, ";", ",")
	s = strings.ReplaceAll(s, "；", ",")
	parts := strings.Split(s, ",")
	seen := map[string]bool{}
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		p = strings.TrimLeft(p, "#")
		p = strings.TrimSpace(p)
		if p != "" && !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	return out
}
