package topic

import (
	"bufio"
	"encoding/binary"
	"io"
	"os"
	"strings"
	"time"
)

// mediaTakenAt 提取媒体拍摄/创建时间（unix 秒）。
// 优先级：照片 EXIF → 视频 mvhd → 文件修改时间。
func mediaTakenAt(path, kind string) (int64, string) {
	if kind == "image" {
		if t, _, _ := exifMeta(path); t > 0 {
			return t, "exif"
		}
	} else if kind == "video" {
		if t := mp4Date(path); t > 0 {
			return t, "meta"
		}
	}
	if info, err := os.Stat(path); err == nil {
		return info.ModTime().Unix(), "mtime"
	}
	return 0, ""
}

// exifMeta 解析 JPEG 的 EXIF：拍摄时间（0x9003/0x0132）、方向（0x0112）与拍摄设备（Make/Model）。
func exifMeta(path string) (int64, int, string) {
	f, err := os.Open(path)
	if err != nil {
		return 0, 0, ""
	}
	defer f.Close()
	br := bufio.NewReaderSize(f, 64*1024)

	var hdr [2]byte
	if _, err := io.ReadFull(br, hdr[:]); err != nil || hdr[0] != 0xFF || hdr[1] != 0xD8 {
		return 0, 0, ""
	}
	for {
		b, err := br.ReadByte()
		if err != nil || b != 0xFF {
			return 0, 0, ""
		}
		marker, err := br.ReadByte()
		if err != nil {
			return 0, 0, ""
		}
		if marker == 0xFF {
			continue
		}
		// 无长度字段的标记
		if marker == 0xD8 || marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7) {
			continue
		}
		if marker == 0xD9 || marker == 0xDA {
			return 0, 0, ""
		}
		var lenBuf [2]byte
		if _, err := io.ReadFull(br, lenBuf[:]); err != nil {
			return 0, 0, ""
		}
		segLen := int(binary.BigEndian.Uint16(lenBuf[:])) - 2
		if segLen <= 0 {
			return 0, 0, ""
		}
		if marker == 0xE1 && segLen <= 256*1024 {
			seg := make([]byte, segLen)
			if _, err := io.ReadFull(br, seg); err != nil {
				return 0, 0, ""
			}
			if len(seg) > 6 && string(seg[:6]) == "Exif\x00\x00" {
				return parseTIFFMeta(seg[6:])
			}
			continue
		}
		if _, err := io.CopyN(io.Discard, br, int64(segLen)); err != nil {
			return 0, 0, ""
		}
	}
}

type ifdEntry struct {
	tag   uint16
	typ   uint16
	count uint32
	raw   []byte // 原始 4 字节值或偏移
}

func parseTIFFMeta(data []byte) (int64, int, string) {
	if len(data) < 8 {
		return 0, 0, ""
	}
	var order binary.ByteOrder
	switch string(data[:2]) {
	case "II":
		order = binary.LittleEndian
	case "MM":
		order = binary.BigEndian
	default:
		return 0, 0, ""
	}
	if order.Uint16(data[2:4]) != 42 {
		return 0, 0, ""
	}
	ifd0 := int(order.Uint32(data[4:8]))

	// Exif 子 IFD 中的 DateTimeOriginal 优先
	var exifIFD int
	var orientation int
	var makeStr, modelStr string
	dateStr := ""
	for _, e := range readIFD(data, order, ifd0) {
		switch e.tag {
		case 0x8769:
			exifIFD = int(order.Uint32(e.raw))
		case 0x0132:
			if dateStr == "" {
				dateStr = asciiValue(data, order, e)
			}
		case 0x0112:
			orientation = int(order.Uint16(e.raw[:2]))
		case 0x010F:
			makeStr = cleanExifASCII(asciiValue(data, order, e))
		case 0x0110:
			modelStr = cleanExifASCII(asciiValue(data, order, e))
		}
	}
	device := strings.TrimSpace(makeStr + " " + modelStr)
	// Model 常已包含厂商名（如 "Canon EOS 6D"），避免重复显示
	if modelStr != "" && makeStr != "" && strings.HasPrefix(strings.ToLower(modelStr), strings.ToLower(makeStr)) {
		device = modelStr
	}
	if exifIFD > 0 {
		for _, e := range readIFD(data, order, exifIFD) {
			if e.tag == 0x9003 {
				if s := asciiValue(data, order, e); s != "" {
					if t := parseExifTime(s); t > 0 {
						return t, orientation, device
					}
				}
			}
		}
	}
	return parseExifTime(dateStr), orientation, device
}

// cleanExifASCII 清理 EXIF 字符串末尾的 NUL 与空白。
func cleanExifASCII(s string) string {
	return strings.Trim(s, " \x00")
}

func readIFD(data []byte, order binary.ByteOrder, off int) []ifdEntry {
	if off <= 0 || off+2 > len(data) {
		return nil
	}
	n := int(order.Uint16(data[off : off+2]))
	pos := off + 2
	var out []ifdEntry
	for i := 0; i < n; i++ {
		if pos+12 > len(data) {
			break
		}
		e := ifdEntry{
			tag:   order.Uint16(data[pos : pos+2]),
			typ:   order.Uint16(data[pos+2 : pos+4]),
			count: order.Uint32(data[pos+4 : pos+8]),
			raw:   data[pos+8 : pos+12],
		}
		out = append(out, e)
		pos += 12
	}
	return out
}

func asciiValue(data []byte, order binary.ByteOrder, e ifdEntry) string {
	if e.typ != 2 || e.count == 0 {
		return ""
	}
	size := int(e.count)
	if size > 4 {
		off := int(order.Uint32(e.raw))
		if off < 0 || off+size > len(data) {
			return ""
		}
		return string(data[off : off+size])
	}
	return string(e.raw[:size])
}

func parseExifTime(s string) int64 {
	s = strings.TrimSpace(strings.TrimRight(s, "\x00"))
	if len(s) < 19 {
		return 0
	}
	t, err := time.ParseInLocation("2006:01:02 15:04:05", s[:19], time.Local)
	if err != nil {
		return 0
	}
	return t.Unix()
}

// mp4Date 解析 MP4/MOV 的 mvhd creation_time。
func mp4Date(path string) int64 {
	f, err := os.Open(path)
	if err != nil {
		return 0
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return 0
	}
	fileSize := fi.Size()

	var pos int64
	var hdr [8]byte
	for pos+8 <= fileSize {
		if _, err := f.ReadAt(hdr[:], pos); err != nil {
			return 0
		}
		size := int64(binary.BigEndian.Uint32(hdr[:4]))
		typ := string(hdr[4:8])
		if size == 1 {
			var ext [8]byte
			if _, err := f.ReadAt(ext[:], pos+8); err != nil {
				return 0
			}
			size = int64(binary.BigEndian.Uint64(ext[:]))
			if size < 16 {
				return 0
			}
		} else if size == 0 {
			size = fileSize - pos
		}
		if size < 8 {
			return 0
		}
		if typ == "moov" && size <= 64<<20 {
			buf := make([]byte, size-8)
			if _, err := f.ReadAt(buf, pos+8); err != nil {
				return 0
			}
			return parseMvhd(buf)
		}
		pos += size
	}
	return 0
}

func parseMvhd(buf []byte) int64 {
	idx := strings.Index(string(buf), "mvhd")
	if idx < 0 || idx+12 > len(buf) {
		return 0
	}
	p := idx + 4
	version := buf[p]
	var mac int64
	if version == 1 {
		if p+12 > len(buf) {
			return 0
		}
		mac = int64(binary.BigEndian.Uint64(buf[p+4 : p+12]))
	} else {
		if p+8 > len(buf) {
			return 0
		}
		mac = int64(binary.BigEndian.Uint32(buf[p+4 : p+8]))
	}
	if mac <= 0 {
		return 0
	}
	// Mac 纪元 1904-01-01 → Unix 纪元
	unix := mac - 2082844800
	// 合理性校验：1990 ~ 当前+1 年
	if unix < 631152000 || unix > time.Now().AddDate(1, 0, 0).Unix() {
		return 0
	}
	return unix
}
