package media

import (
	"bytes"
	"crypto/sha1"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"image"
	"image/draw"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// 限制并发解码数，避免首屏同时生成几十张大图缩略图导致瞬时内存暴涨
var thumbSem = make(chan struct{}, 4)

func parseThumbWidth(raw string) int {
	n, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || n <= 0 {
		return 0
	}
	// 归一化到固定高清档位（按短边基准），防止随机宽度打爆缓存目录
	switch {
	case n <= 480:
		return 480
	case n <= 800:
		return 720
	default:
		return 960
	}
}

func isThumbableExt(ext string) bool {
	switch strings.ToLower(ext) {
	case ".jpg", ".jpeg", ".png", ".gif":
		return true
	default:
		return false
	}
}

// serveThumbnail 按需生成并持久化磁盘缓存的等比缩略图（含 EXIF 方向自动摆正）。
// 任一环节失败时自动回退为原图，绝不影响正常展示。
func serveThumbnail(w http.ResponseWriter, r *http.Request, root, relPath string, maxWidth int) {
	cleanRel := filepath.Clean(filepath.FromSlash(relPath))
	if strings.HasPrefix(cleanRel, "..") || filepath.IsAbs(cleanRel) {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	absSrc := filepath.Join(root, cleanRel)
	if !strings.HasPrefix(absSrc, root) {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	fi, err := os.Stat(absSrc)
	if err != nil || fi.IsDir() {
		http.NotFound(w, r)
		return
	}
	// 小于 60KB 的小图或非支持格式直接返回原图
	if fi.Size() < 60*1024 || !isThumbableExt(filepath.Ext(absSrc)) {
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFile(w, r, absSrc)
		return
	}

	keyRaw := fmt.Sprintf("v2|%s|%d|%d|%d", cleanRel, fi.ModTime().UnixNano(), fi.Size(), maxWidth)
	sum := sha1.Sum([]byte(keyRaw))
	thumbName := hex.EncodeToString(sum[:])[:20] + ".jpg"
	thumbDir := filepath.Join(root, ".thumbs")
	thumbPath := filepath.Join(thumbDir, thumbName)

	if _, err := os.Stat(thumbPath); err == nil {
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFile(w, r, thumbPath)
		return
	}

	// 生成缩略图（限制并发）
	thumbSem <- struct{}{}
	err = generateThumbFile(absSrc, thumbDir, thumbPath, maxWidth)
	<-thumbSem

	if err != nil {
		http.ServeFile(w, r, absSrc)
		return
	}
	w.Header().Set("Cache-Control", "no-cache")
	http.ServeFile(w, r, thumbPath)
}

func generateThumbFile(srcPath, thumbDir, dstPath string, maxWidth int) error {
	// 二次检查（可能刚被另一个并发请求生成）
	if _, err := os.Stat(dstPath); err == nil {
		return nil
	}
	raw, err := os.ReadFile(srcPath)
	if err != nil {
		return err
	}
	orient := readJPEGExifOrientation(raw)
	srcImg, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return err
	}
	if orient > 1 {
		srcImg = applyExifOrientation(srcImg, orient)
	}

	b := srcImg.Bounds()
	sw, sh := b.Dx(), b.Dy()
	if sw <= 0 || sh <= 0 {
		return fmt.Errorf("empty image")
	}

	// 按短边对齐目标分辨率（适配 aspect-square object-cover，横竖图裁切都不会被放大发糊），
	// 同时限制长边上限为 target*2，兼顾高分屏锐度与流畅滚动。
	shortSide := sw
	if sh < shortSide {
		shortSide = sh
	}
	tw, th := sw, sh
	if shortSide > maxWidth {
		scale := float64(maxWidth) / float64(shortSide)
		tw = int(float64(sw)*scale + 0.5)
		th = int(float64(sh)*scale + 0.5)
	}
	maxLong := maxWidth * 2
	if tw > maxLong {
		scale := float64(maxLong) / float64(tw)
		tw = maxLong
		th = int(float64(th)*scale + 0.5)
	}
	if th > maxLong {
		scale := float64(maxLong) / float64(th)
		th = maxLong
		tw = int(float64(tw)*scale + 0.5)
	}
	if tw < 1 {
		tw = 1
	}
	if th < 1 {
		th = 1
	}

	var outImg image.Image = srcImg
	if tw < sw || th < sh {
		outImg = resizeBilinear(srcImg, tw, th)
	}

	if err := os.MkdirAll(thumbDir, 0o755); err != nil {
		return err
	}
	tmpPath := dstPath + ".tmp"
	f, err := os.Create(tmpPath)
	if err != nil {
		return err
	}
	encErr := jpeg.Encode(f, outImg, &jpeg.Options{Quality: 88})
	closeErr := f.Close()
	if encErr != nil || closeErr != nil {
		_ = os.Remove(tmpPath)
		if encErr != nil {
			return encErr
		}
		return closeErr
	}
	return os.Rename(tmpPath, dstPath)
}

// resizeBilinear 纯 Go 双线性插值缩放（速度极快，缩略图清晰无锯齿）。
func resizeBilinear(src image.Image, dstW, dstH int) *image.RGBA {
	sb := src.Bounds()
	srcRGBA, ok := src.(*image.RGBA)
	if !ok {
		srcRGBA = image.NewRGBA(image.Rect(0, 0, sb.Dx(), sb.Dy()))
		draw.Draw(srcRGBA, srcRGBA.Bounds(), src, sb.Min, draw.Src)
	}
	sw, sh := srcRGBA.Bounds().Dx(), srcRGBA.Bounds().Dy()
	dst := image.NewRGBA(image.Rect(0, 0, dstW, dstH))

	xRatio := float64(sw) / float64(dstW)
	yRatio := float64(sh) / float64(dstH)
	srcPix := srcRGBA.Pix
	srcStride := srcRGBA.Stride
	dstPix := dst.Pix
	dstStride := dst.Stride

	for y := 0; y < dstH; y++ {
		fy := (float64(y)+0.5)*yRatio - 0.5
		if fy < 0 {
			fy = 0
		}
		y0 := int(fy)
		y1 := y0 + 1
		if y1 >= sh {
			y1 = sh - 1
		}
		wy := fy - float64(y0)
		wy0 := 1 - wy

		row0 := y0 * srcStride
		row1 := y1 * srcStride
		dRow := y * dstStride

		for x := 0; x < dstW; x++ {
			fx := (float64(x)+0.5)*xRatio - 0.5
			if fx < 0 {
				fx = 0
			}
			x0 := int(fx)
			x1 := x0 + 1
			if x1 >= sw {
				x1 = sw - 1
			}
			wx := fx - float64(x0)
			wx0 := 1 - wx

			w00 := wx0 * wy0
			w10 := wx * wy0
			w01 := wx0 * wy
			w11 := wx * wy

			i00 := row0 + x0*4
			i10 := row0 + x1*4
			i01 := row1 + x0*4
			i11 := row1 + x1*4
			di := dRow + x*4

			dstPix[di] = uint8(float64(srcPix[i00])*w00 + float64(srcPix[i10])*w10 + float64(srcPix[i01])*w01 + float64(srcPix[i11])*w11 + 0.5)
			dstPix[di+1] = uint8(float64(srcPix[i00+1])*w00 + float64(srcPix[i10+1])*w10 + float64(srcPix[i01+1])*w01 + float64(srcPix[i11+1])*w11 + 0.5)
			dstPix[di+2] = uint8(float64(srcPix[i00+2])*w00 + float64(srcPix[i10+2])*w10 + float64(srcPix[i01+2])*w01 + float64(srcPix[i11+2])*w11 + 0.5)
			dstPix[di+3] = 255
		}
	}
	return dst
}

// readJPEGExifOrientation 读取 JPEG APP1 EXIF 中的 Orientation (Tag 0x0112)，未找到返回 1。
func readJPEGExifOrientation(data []byte) int {
	if len(data) < 12 || data[0] != 0xFF || data[1] != 0xD8 {
		return 1
	}
	pos := 2
	for pos+4 < len(data) {
		if data[pos] != 0xFF {
			break
		}
		marker := data[pos+1]
		if marker == 0xDA || marker == 0xD9 {
			break
		}
		segLen := int(binary.BigEndian.Uint16(data[pos+2 : pos+4]))
		if segLen < 2 || pos+2+segLen > len(data) {
			break
		}
		if marker == 0xE1 && segLen > 14 && string(data[pos+4:pos+10]) == "Exif\x00\x00" {
			tiff := data[pos+10 : pos+2+segLen]
			if len(tiff) < 8 {
				return 1
			}
			var bo binary.ByteOrder
			if tiff[0] == 'I' && tiff[1] == 'I' {
				bo = binary.LittleEndian
			} else if tiff[0] == 'M' && tiff[1] == 'M' {
				bo = binary.BigEndian
			} else {
				return 1
			}
			ifdOff := int(bo.Uint32(tiff[4:8]))
			if ifdOff+2 > len(tiff) {
				return 1
			}
			numEntries := int(bo.Uint16(tiff[ifdOff : ifdOff+2]))
			for i := 0; i < numEntries; i++ {
				eOff := ifdOff + 2 + i*12
				if eOff+12 > len(tiff) {
					break
				}
				tag := bo.Uint16(tiff[eOff : eOff+2])
				if tag == 0x0112 {
					return int(bo.Uint16(tiff[eOff+8 : eOff+10]))
				}
			}
			return 1
		}
		pos += 2 + segLen
	}
	return 1
}

// applyExifOrientation 根据 EXIF 方向值摆正图片（支持常见 3/6/8 旋转及镜像）。
func applyExifOrientation(src image.Image, orient int) image.Image {
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	switch orient {
	case 3: // 180°
		dst := image.NewRGBA(image.Rect(0, 0, w, h))
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				dst.Set(w-1-x, h-1-y, src.At(b.Min.X+x, b.Min.Y+y))
			}
		}
		return dst
	case 6: // 90° CW
		dst := image.NewRGBA(image.Rect(0, 0, h, w))
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				dst.Set(h-1-y, x, src.At(b.Min.X+x, b.Min.Y+y))
			}
		}
		return dst
	case 8: // 270° CW (90° CCW)
		dst := image.NewRGBA(image.Rect(0, 0, h, w))
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				dst.Set(y, w-1-x, src.At(b.Min.X+x, b.Min.Y+y))
			}
		}
		return dst
	case 2: // Flip H
		dst := image.NewRGBA(image.Rect(0, 0, w, h))
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				dst.Set(w-1-x, y, src.At(b.Min.X+x, b.Min.Y+y))
			}
		}
		return dst
	default:
		return src
	}
}
