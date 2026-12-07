package topic

// 音频内嵌专辑封面提取：MP3(ID3v2 APIC) / FLAC(PICTURE) / M4A(covr)。
// 提取后统一缩放并转为 JPEG 缓存，供专题封面和音频瓦片使用。

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/jpeg"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

type artKey struct {
	path  string
	size  int64
	mtime int64
}

type artEntry struct {
	data []byte
	mime string
}

var artCache = struct {
	sync.Mutex
	m map[artKey]artEntry
}{m: map[artKey]artEntry{}}

// audioArtBytes 返回缩放后的封面图；没有内嵌封面时 ok=false（结果含负缓存）。
func audioArtBytes(path string) ([]byte, string, bool) {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return nil, "", false
	}
	key := artKey{path: path, size: info.Size(), mtime: info.ModTime().UnixNano()}
	artCache.Lock()
	if e, ok := artCache.m[key]; ok {
		artCache.Unlock()
		return e.data, e.mime, len(e.data) > 0
	}
	artCache.Unlock()

	var raw []byte
	var mime string
	switch strings.ToLower(filepath.Ext(path)) {
	case ".mp3":
		raw, mime = id3Art(path)
	case ".flac":
		raw, mime = flacArt(path)
	case ".m4a":
		raw, mime = m4aArt(path)
	}

	var out []byte
	outMime := ""
	if len(raw) > 0 {
		if img, _, err := image.Decode(bytes.NewReader(raw)); err == nil {
			if img.Bounds().Dx() > thumbWidth {
				img = downscale(img, thumbWidth)
			}
			var buf bytes.Buffer
			if jpeg.Encode(&buf, img, &jpeg.Options{Quality: 85}) == nil {
				out = buf.Bytes()
				outMime = "image/jpeg"
			}
		}
		if out == nil && len(raw) <= 8<<20 {
			out = raw
			outMime = mime
			if outMime == "" {
				outMime = http.DetectContentType(raw)
			}
		}
	}

	artCache.Lock()
	if len(artCache.m) > 300 {
		artCache.m = map[artKey]artEntry{}
	}
	artCache.m[key] = artEntry{data: out, mime: outMime}
	artCache.Unlock()
	return out, outMime, len(out) > 0
}

func serveAudioArt(w http.ResponseWriter, path string) bool {
	b, mime, ok := audioArtBytes(path)
	if !ok {
		return false
	}
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Content-Length", strconv.Itoa(len(b)))
	w.Header().Set("Cache-Control", "private, max-age=3600")
	w.Write(b)
	return true
}

func syncsafe(b []byte) int {
	return int(b[0]&0x7f)<<21 | int(b[1]&0x7f)<<14 | int(b[2]&0x7f)<<7 | int(b[3]&0x7f)
}

// id3Art 解析 ID3v2.3/v2.4 的 APIC 帧。
func id3Art(path string) ([]byte, string) {
	f, err := os.Open(path)
	if err != nil {
		return nil, ""
	}
	defer f.Close()
	var hdr [10]byte
	if _, err := io.ReadFull(f, hdr[:]); err != nil || string(hdr[:3]) != "ID3" {
		return nil, ""
	}
	ver := hdr[3]
	size := syncsafe(hdr[6:10])
	if size <= 0 || size > 64<<20 {
		return nil, ""
	}
	tag := make([]byte, size)
	if _, err := io.ReadFull(f, tag); err != nil {
		return nil, ""
	}
	pos := 0
	if hdr[5]&0x40 != 0 && len(tag) >= 4 { // 扩展头
		if ver == 4 {
			pos = syncsafe(tag[0:4])
		} else {
			pos = int(binary.BigEndian.Uint32(tag[0:4])) + 4
		}
	}
	for pos+10 <= len(tag) {
		id := string(tag[pos : pos+4])
		if tag[pos] == 0 {
			break
		}
		var fsize int
		if ver == 4 {
			fsize = syncsafe(tag[pos+4 : pos+8])
		} else {
			fsize = int(binary.BigEndian.Uint32(tag[pos+4 : pos+8]))
		}
		if fsize <= 0 || pos+10+fsize > len(tag) {
			break
		}
		if id == "APIC" {
			if mime, data, ok := parseAPIC(tag[pos+10 : pos+10+fsize]); ok {
				return data, mime
			}
		}
		pos += 10 + fsize
	}
	return nil, ""
}

func parseAPIC(b []byte) (string, []byte, bool) {
	if len(b) < 4 {
		return "", nil, false
	}
	enc := b[0]
	rest := b[1:]
	i := bytes.IndexByte(rest, 0) // MIME，latin1 零结尾
	if i < 0 {
		return "", nil, false
	}
	mime := string(rest[:i])
	rest = rest[i+1:]
	if len(rest) < 2 {
		return "", nil, false
	}
	rest = rest[1:] // 图片类型
	if enc == 1 || enc == 2 { // UTF-16 描述：双零结尾，按偶数对齐查找
		found := false
		for j := 0; j+1 < len(rest); j++ {
			if j%2 == 0 && rest[j] == 0 && rest[j+1] == 0 {
				rest = rest[j+2:]
				found = true
				break
			}
		}
		if !found {
			return "", nil, false
		}
	} else {
		k := bytes.IndexByte(rest, 0)
		if k < 0 {
			return "", nil, false
		}
		rest = rest[k+1:]
	}
	if len(rest) == 0 {
		return "", nil, false
	}
	return mime, rest, true
}

// flacArt 解析 METADATA_BLOCK_PICTURE(type=6)。
func flacArt(path string) ([]byte, string) {
	f, err := os.Open(path)
	if err != nil {
		return nil, ""
	}
	defer f.Close()
	var magic [4]byte
	if _, err := io.ReadFull(f, magic[:]); err != nil || string(magic[:]) != "fLaC" {
		return nil, ""
	}
	for {
		var h [4]byte
		if _, err := io.ReadFull(f, h[:]); err != nil {
			return nil, ""
		}
		last := h[0]&0x80 != 0
		typ := h[0] & 0x7f
		l := int(h[1])<<16 | int(h[2])<<8 | int(h[3])
		if l <= 0 || l > 64<<20 {
			return nil, ""
		}
		if typ == 6 {
			buf := make([]byte, l)
			if _, err := io.ReadFull(f, buf); err != nil {
				return nil, ""
			}
			return parseFlacPicture(buf)
		}
		if _, err := f.Seek(int64(l), io.SeekCurrent); err != nil {
			return nil, ""
		}
		if last {
			return nil, ""
		}
	}
}

func parseFlacPicture(b []byte) ([]byte, string) {
	pos := 0
	u32 := func() (int, bool) {
		if pos+4 > len(b) {
			return 0, false
		}
		v := int(binary.BigEndian.Uint32(b[pos : pos+4]))
		pos += 4
		return v, true
	}
	if _, ok := u32(); !ok { // 图片类型
		return nil, ""
	}
	ml, ok := u32()
	if !ok || ml < 0 || pos+ml > len(b) {
		return nil, ""
	}
	mime := string(b[pos : pos+ml])
	pos += ml
	dl, ok := u32() // 描述
	if !ok || dl < 0 || pos+dl > len(b) {
		return nil, ""
	}
	pos += dl
	for i := 0; i < 4; i++ { // 宽/高/色深/索引色数
		if _, ok := u32(); !ok {
			return nil, ""
		}
	}
	pl, ok := u32()
	if !ok || pl <= 0 || pos+pl > len(b) {
		return nil, ""
	}
	return b[pos : pos+pl], mime
}

// m4aArt 沿 moov→udta→meta→ilst→covr→data 取内嵌封面。
func m4aArt(path string) ([]byte, string) {
	f, err := os.Open(path)
	if err != nil {
		return nil, ""
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return nil, ""
	}
	data, ok := findAtom(f, 0, fi.Size(), []string{"moov", "udta", "meta", "ilst", "covr", "data"})
	if !ok || len(data) == 0 {
		return nil, ""
	}
	return data, ""
}

func findAtom(f *os.File, start, end int64, chain []string) ([]byte, bool) {
	if len(chain) == 0 {
		return nil, false
	}
	pos := start
	var hdr [8]byte
	for pos+8 <= end {
		if _, err := f.ReadAt(hdr[:], pos); err != nil {
			return nil, false
		}
		size := int64(binary.BigEndian.Uint32(hdr[:4]))
		typ := string(hdr[4:8])
		head := int64(8)
		if size == 1 {
			var ext [8]byte
			if _, err := f.ReadAt(ext[:], pos+8); err != nil {
				return nil, false
			}
			size = int64(binary.BigEndian.Uint64(ext[:]))
			head = 16
		} else if size == 0 {
			size = end - pos
		}
		if size < head || pos+size > end {
			return nil, false
		}
		if typ == chain[0] {
			cs, ce := pos+head, pos+size
			if chain[0] == "meta" {
				cs += 4 // version/flags
			}
			if len(chain) == 1 {
				if chain[0] == "data" {
					cs += 8 // 类型标志 + locale
				}
				if ce-cs <= 0 || ce-cs > 64<<20 {
					return nil, false
				}
				buf := make([]byte, ce-cs)
				if _, err := f.ReadAt(buf, cs); err != nil {
					return nil, false
				}
				return buf, true
			}
			return findAtom(f, cs, ce, chain[1:])
		}
		pos += size
	}
	return nil, false
}
