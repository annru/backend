package todo

import (
	"encoding/binary"
	"fmt"
	"math"
	"strconv"
	"strings"
	"unicode/utf16"
)

// parseXLSRows 纯 Go 解析 Excel BIFF8 (.xls / OLE2) 文件，返回首个工作表的二维字符串表格。
func parseXLSRows(data []byte) ([][]string, error) {
	wb, err := extractOLE2Workbook(data)
	if err != nil {
		return nil, err
	}
	return parseBIFF8FirstSheet(wb)
}

func extractOLE2Workbook(data []byte) ([]byte, error) {
	if len(data) < 512 || string(data[:8]) != "\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" {
		return nil, fmt.Errorf("不是有效的 .xls (OLE2) 文件")
	}
	secShift := binary.LittleEndian.Uint16(data[30:32])
	miniShift := binary.LittleEndian.Uint16(data[32:34])
	secSize := 1 << secShift
	miniSize := 1 << miniShift
	if secSize < 512 || miniSize < 16 {
		return nil, fmt.Errorf("无效的 OLE2 扇区尺寸")
	}
	dirStart := int32(binary.LittleEndian.Uint32(data[48:52]))
	miniCutoff := binary.LittleEndian.Uint32(data[56:60])
	miniFatStart := int32(binary.LittleEndian.Uint32(data[60:64]))
	difatStart := int32(binary.LittleEndian.Uint32(data[68:72]))
	difatCount := binary.LittleEndian.Uint32(data[72:76])

	secOff := func(s int32) int { return (int(s) + 1) * secSize }

	// 1. 收集所有 FAT 扇区编号（DIFAT）
	fatSecs := make([]int32, 0, 128)
	for i := 0; i < 109; i++ {
		s := int32(binary.LittleEndian.Uint32(data[76+i*4 : 80+i*4]))
		if s >= 0 {
			fatSecs = append(fatSecs, s)
		}
	}
	cur := difatStart
	for i := uint32(0); i < difatCount && cur >= 0; i++ {
		off := secOff(cur)
		if off+secSize > len(data) {
			break
		}
		n := secSize / 4
		for j := 0; j < n-1; j++ {
			s := int32(binary.LittleEndian.Uint32(data[off+j*4 : off+j*4+4]))
			if s >= 0 {
				fatSecs = append(fatSecs, s)
			}
		}
		cur = int32(binary.LittleEndian.Uint32(data[off+(n-1)*4 : off+n*4]))
	}

	// 2. 构建 FAT 表
	fat := make([]int32, 0, len(fatSecs)*(secSize/4))
	for _, s := range fatSecs {
		off := secOff(s)
		if off+secSize > len(data) {
			continue
		}
		for j := 0; j < secSize/4; j++ {
			fat = append(fat, int32(binary.LittleEndian.Uint32(data[off+j*4:off+j*4+4])))
		}
	}

	readChain := func(start int32) []byte {
		out := make([]byte, 0, secSize*4)
		seen := map[int32]bool{}
		for s := start; s >= 0 && !seen[s]; {
			seen[s] = true
			off := secOff(s)
			if off+secSize > len(data) {
				break
			}
			out = append(out, data[off:off+secSize]...)
			if int(s) >= len(fat) {
				break
			}
			s = fat[s]
		}
		return out
	}

	// 3. 解析目录项与 MiniFAT
	dirData := readChain(dirStart)
	var miniFat []int32
	if miniFatStart >= 0 {
		mf := readChain(miniFatStart)
		miniFat = make([]int32, len(mf)/4)
		for i := range miniFat {
			miniFat[i] = int32(binary.LittleEndian.Uint32(mf[i*4 : i*4+4]))
		}
	}

	type dirEntry struct {
		name  string
		etype byte
		start int32
		size  uint32
	}
	entries := make([]dirEntry, 0)
	for off := 0; off+128 <= len(dirData); off += 128 {
		e := dirData[off : off+128]
		nameLen := int(binary.LittleEndian.Uint16(e[64:66]))
		if nameLen > 64 {
			nameLen = 64
		}
		var name string
		if nameLen >= 2 {
			name = decodeUTF16LE(e[:nameLen-2])
		}
		entries = append(entries, dirEntry{
			name:  name,
			etype: e[66],
			start: int32(binary.LittleEndian.Uint32(e[116:120])),
			size:  binary.LittleEndian.Uint32(e[120:124]),
		})
	}

	var rootStream []byte
	for _, e := range entries {
		if e.etype == 5 {
			raw := readChain(e.start)
			if int(e.size) < len(raw) {
				raw = raw[:e.size]
			}
			rootStream = raw
			break
		}
	}

	readMiniChain := func(start int32, size uint32) []byte {
		out := make([]byte, 0, size)
		seen := map[int32]bool{}
		for s := start; s >= 0 && !seen[s] && uint32(len(out)) < size; {
			seen[s] = true
			off := int(s) * miniSize
			if off+miniSize > len(rootStream) {
				break
			}
			out = append(out, rootStream[off:off+miniSize]...)
			if int(s) >= len(miniFat) {
				break
			}
			s = miniFat[s]
		}
		if uint32(len(out)) > size {
			out = out[:size]
		}
		return out
	}

	for _, e := range entries {
		low := strings.ToLower(e.name)
		if low == "workbook" || low == "book" {
			if e.size < miniCutoff && len(rootStream) > 0 {
				return readMiniChain(e.start, e.size), nil
			}
			raw := readChain(e.start)
			if int(e.size) < len(raw) {
				raw = raw[:e.size]
			}
			return raw, nil
		}
	}
	return nil, fmt.Errorf("未在 .xls 文件中找到 Workbook 流")
}

func decodeUTF16LE(b []byte) string {
	n := len(b) / 2
	u := make([]uint16, n)
	for i := 0; i < n; i++ {
		u[i] = binary.LittleEndian.Uint16(b[i*2 : i*2+2])
	}
	return string(utf16.Decode(u))
}

func decodeLatin1(b []byte) string {
	rs := make([]rune, len(b))
	for i, c := range b {
		rs[i] = rune(c)
	}
	return string(rs)
}

func decodeRK(rk uint32) float64 {
	var val float64
	if rk&2 != 0 {
		val = float64(int32(rk) >> 2)
	} else {
		bits := uint64(rk&0xFFFFFFFC) << 32
		val = math.Float64frombits(bits)
	}
	if rk&1 != 0 {
		val /= 100.0
	}
	return val
}

func fmtExcelFloat(v float64) string {
	if v == math.Trunc(v) {
		return strconv.FormatInt(int64(v), 10)
	}
	return strconv.FormatFloat(v, 'f', -1, 64)
}

type biffRec struct {
	id   uint16
	data []byte
}

func parseSST(recs []biffRec, startIdx int) []string {
	chunks := [][]byte{recs[startIdx].data}
	for idx := startIdx + 1; idx < len(recs) && recs[idx].id == 0x003C; idx++ {
		chunks = append(chunks, recs[idx].data)
	}
	if len(chunks[0]) < 8 {
		return nil
	}
	uniqueCount := int(binary.LittleEndian.Uint32(chunks[0][4:8]))
	cIdx, cPos := 0, 8

	need := func(n int) ([]byte, bool) {
		if cIdx < len(chunks) && cPos+n <= len(chunks[cIdx]) {
			res := chunks[cIdx][cPos : cPos+n]
			cPos += n
			return res, true
		}
		out := make([]byte, 0, n)
		for len(out) < n {
			if cIdx >= len(chunks) {
				return nil, false
			}
			rem := len(chunks[cIdx]) - cPos
			if rem == 0 {
				cIdx++
				cPos = 0
				continue
			}
			take := n - len(out)
			if take > rem {
				take = rem
			}
			out = append(out, chunks[cIdx][cPos:cPos+take]...)
			cPos += take
		}
		return out, true
	}

	readChars := func(nchars int, isUTF16 bool) string {
		var sb strings.Builder
		left := nchars
		for left > 0 {
			if cIdx >= len(chunks) {
				break
			}
			rem := len(chunks[cIdx]) - cPos
			if rem == 0 {
				cIdx++
				cPos = 0
				if cIdx >= len(chunks) || len(chunks[cIdx]) == 0 {
					break
				}
				// CONTINUE 块开头第 1 字节是续接字符串的 grbit 编码标志
				isUTF16 = (chunks[cIdx][0] & 1) != 0
				cPos = 1
				continue
			}
			bpc := 1
			if isUTF16 {
				bpc = 2
			}
			can := rem / bpc
			if can <= 0 {
				cIdx++
				cPos = 0
				continue
			}
			take := left
			if take > can {
				take = can
			}
			raw := chunks[cIdx][cPos : cPos+take*bpc]
			cPos += take * bpc
			if isUTF16 {
				sb.WriteString(decodeUTF16LE(raw))
			} else {
				sb.WriteString(decodeLatin1(raw))
			}
			left -= take
		}
		return sb.String()
	}

	out := make([]string, 0, uniqueCount)
	for i := 0; i < uniqueCount; i++ {
		h, ok := need(3)
		if !ok {
			break
		}
		cch := int(binary.LittleEndian.Uint16(h[0:2]))
		flags := h[2]
		isUTF16 := (flags & 0x01) != 0
		hasExt := (flags & 0x04) != 0
		hasRT := (flags & 0x08) != 0
		rtRuns := 0
		if hasRT {
			b, ok := need(2)
			if !ok {
				break
			}
			rtRuns = int(binary.LittleEndian.Uint16(b))
		}
		extSz := 0
		if hasExt {
			b, ok := need(4)
			if !ok {
				break
			}
			extSz = int(binary.LittleEndian.Uint32(b))
		}
		s := readChars(cch, isUTF16)
		if rtRuns > 0 {
			_, _ = need(rtRuns * 4)
		}
		if extSz > 0 {
			_, _ = need(extSz)
		}
		out = append(out, s)
	}
	return out
}

func parseBIFF8FirstSheet(wb []byte) ([][]string, error) {
	recs := make([]biffRec, 0, 1024)
	for pos := 0; pos+4 <= len(wb); {
		rid := binary.LittleEndian.Uint16(wb[pos : pos+2])
		rlen := int(binary.LittleEndian.Uint16(wb[pos+2 : pos+4]))
		pos += 4
		if pos+rlen > len(wb) {
			break
		}
		recs = append(recs, biffRec{id: rid, data: wb[pos : pos+rlen]})
		pos += rlen
	}

	var sst []string
	for i, r := range recs {
		if r.id == 0x00FC {
			sst = parseSST(recs, i)
			break
		}
	}

	type cellKey struct{ r, c int }
	cells := map[cellKey]string{}
	maxR, maxC := -1, -1
	inSheet := false

	setCell := func(r, c int, v string) {
		cells[cellKey{r, c}] = v
		if r > maxR {
			maxR = r
		}
		if c > maxC {
			maxC = c
		}
	}

	for _, rec := range recs {
		switch rec.id {
		case 0x0809: // BOF
			if len(rec.data) >= 4 && binary.LittleEndian.Uint16(rec.data[2:4]) == 0x0010 {
				inSheet = true
			}
		case 0x000A: // EOF
			if inSheet {
				inSheet = false
				goto DONE
			}
		default:
			if !inSheet {
				continue
			}
			p := rec.data
			switch rec.id {
			case 0x00FD: // LABELSST
				if len(p) >= 10 {
					r := int(binary.LittleEndian.Uint16(p[0:2]))
					c := int(binary.LittleEndian.Uint16(p[2:4]))
					si := int(binary.LittleEndian.Uint32(p[6:10]))
					if si >= 0 && si < len(sst) {
						setCell(r, c, sst[si])
					}
				}
			case 0x0204: // LABEL
				if len(p) >= 9 {
					r := int(binary.LittleEndian.Uint16(p[0:2]))
					c := int(binary.LittleEndian.Uint16(p[2:4]))
					cch := int(binary.LittleEndian.Uint16(p[6:8]))
					flags := p[8]
					if flags&1 != 0 && 9+cch*2 <= len(p) {
						setCell(r, c, decodeUTF16LE(p[9:9+cch*2]))
					} else if 9+cch <= len(p) {
						setCell(r, c, decodeLatin1(p[9:9+cch]))
					}
				}
			case 0x0203: // NUMBER
				if len(p) >= 14 {
					r := int(binary.LittleEndian.Uint16(p[0:2]))
					c := int(binary.LittleEndian.Uint16(p[2:4]))
					v := math.Float64frombits(binary.LittleEndian.Uint64(p[6:14]))
					setCell(r, c, fmtExcelFloat(v))
				}
			case 0x027E: // RK
				if len(p) >= 10 {
					r := int(binary.LittleEndian.Uint16(p[0:2]))
					c := int(binary.LittleEndian.Uint16(p[2:4]))
					rk := binary.LittleEndian.Uint32(p[6:10])
					setCell(r, c, fmtExcelFloat(decodeRK(rk)))
				}
			case 0x00BD: // MULRK
				if len(p) >= 6 {
					r := int(binary.LittleEndian.Uint16(p[0:2]))
					cFirst := int(binary.LittleEndian.Uint16(p[2:4]))
					cLast := int(binary.LittleEndian.Uint16(p[len(p)-2:]))
					off := 4
					for c := cFirst; c <= cLast && off+6 <= len(p)-2; c++ {
						rk := binary.LittleEndian.Uint32(p[off+2 : off+6])
						setCell(r, c, fmtExcelFloat(decodeRK(rk)))
						off += 6
					}
				}
			}
		}
	}

DONE:
	if maxR < 0 || maxC < 0 {
		return nil, fmt.Errorf("未解析到工作表数据")
	}
	rows := make([][]string, maxR+1)
	for r := 0; r <= maxR; r++ {
		row := make([]string, maxC+1)
		for c := 0; c <= maxC; c++ {
			row[c] = cells[cellKey{r, c}]
		}
		rows[r] = row
	}
	return rows, nil
}
