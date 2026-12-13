package topic

import (
	"bytes"
	"crypto/sha1"
	"fmt"
	"image"
	"image/color"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
)

const thumbWidth = 360

type thumbKey struct {
	path  string
	size  int64
	mtime int64
}

var thumbCache = struct {
	sync.Mutex
	m map[thumbKey][]byte
}{m: map[thumbKey][]byte{}}

// 限制同时解码的图片数量，避免一次滚动就占满 CPU
var thumbSem = make(chan struct{}, 4)

// thumbDiskDir 缩略图磁盘缓存目录，服务重启后无需重新解码原图。
var thumbDiskDir string

func initThumbDiskCache(storageRoot string) {
	thumbDiskDir = filepath.Join(managedDir(storageRoot), ".thumbs")
	if err := os.MkdirAll(thumbDiskDir, 0o755); err != nil {
		thumbDiskDir = ""
	}
}

// thumbDiskPath 按路径+大小+修改时间生成缓存文件名，源文件变化后自动失效。
func thumbDiskPath(key thumbKey) string {
	if thumbDiskDir == "" {
		return ""
	}
	sum := sha1.Sum([]byte(key.path))
	name := fmt.Sprintf("%x_%d_%d.jpg", sum[:8], key.size, key.mtime)
	return filepath.Join(thumbDiskDir, name)
}

// thumbBytes 生成并缓存缩略图；返回 false 表示需要回退到原图。
func thumbBytes(path string) ([]byte, bool) {
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return nil, false
	}
	key := thumbKey{path: path, size: info.Size(), mtime: info.ModTime().UnixNano()}
	thumbCache.Lock()
	if b, ok := thumbCache.m[key]; ok {
		thumbCache.Unlock()
		return b, true
	}
	thumbCache.Unlock()

	if dp := thumbDiskPath(key); dp != "" {
		if b, err := os.ReadFile(dp); err == nil && len(b) > 0 {
			thumbCache.Lock()
			thumbCache.m[key] = b
			thumbCache.Unlock()
			return b, true
		}
	}

	thumbSem <- struct{}{}
	defer func() { <-thumbSem }()

	f, err := os.Open(path)
	if err != nil {
		return nil, false
	}
	img, _, err := image.Decode(f)
	f.Close()
	if err != nil {
		return nil, false
	}

	_, orient, _ := exifMeta(path)
	if img.Bounds().Dx() <= thumbWidth {
		if orient > 1 && orient <= 8 {
			img = transformByOrientation(img, orient)
		}
		return encodeThumb(img, key)
	}
	// 先缩小再摆正，小图旋转开销可以忽略
	var out image.Image = downscale(img, thumbWidth)
	if orient > 1 && orient <= 8 {
		out = transformByOrientation(out, orient)
	}
	return encodeThumb(out, key)
}

func encodeThumb(img image.Image, key thumbKey) ([]byte, bool) {
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 82}); err != nil {
		return nil, false
	}
	b := buf.Bytes()
	if dp := thumbDiskPath(key); dp != "" {
		os.WriteFile(dp, b, 0o644)
	}
	thumbCache.Lock()
	if len(thumbCache.m) > 600 {
		thumbCache.m = map[thumbKey][]byte{}
	}
	thumbCache.m[key] = b
	thumbCache.Unlock()
	return b, true
}

// serveThumb 输出缩略图，失败返回 false 交由调用方回退原图。
func serveThumb(w http.ResponseWriter, path string) bool {
	b, ok := thumbBytes(path)
	if !ok {
		return false
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Content-Length", strconv.Itoa(len(b)))
	w.Header().Set("Cache-Control", "private, max-age=3600")
	w.Write(b)
	return true
}

func downscale(src image.Image, maxW int) *image.RGBA {
	if ycc, ok := src.(*image.YCbCr); ok {
		return downscaleYCbCr(ycc, maxW)
	}
	return downscaleBilinear(src, maxW)
}

// downscaleYCbCr 针对 JPEG 解码结果的快速路径：直接按字节求块平均，避免逐像素颜色转换。
func downscaleYCbCr(src *image.YCbCr, maxW int) *image.RGBA {
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	nw := maxW
	nh := int(float64(h) * float64(nw) / float64(w))
	if nh < 1 {
		nh = 1
	}
	dst := image.NewRGBA(image.Rect(0, 0, nw, nh))
	for y := 0; y < nh; y++ {
		sy0 := y * h / nh
		sy1 := (y + 1) * h / nh
		if sy1 <= sy0 {
			sy1 = sy0 + 1
		}
		for x := 0; x < nw; x++ {
			sx0 := x * w / nw
			sx1 := (x + 1) * w / nw
			if sx1 <= sx0 {
				sx1 = sx0 + 1
			}
			var sumY, sumCb, sumCr, n uint32
			for sy := sy0; sy < sy1; sy++ {
				for sx := sx0; sx < sx1; sx++ {
					sumY += uint32(src.Y[src.YOffset(b.Min.X+sx, b.Min.Y+sy)])
					sumCb += uint32(src.Cb[src.COffset(b.Min.X+sx, b.Min.Y+sy)])
					sumCr += uint32(src.Cr[src.COffset(b.Min.X+sx, b.Min.Y+sy)])
					n++
				}
			}
			if n == 0 {
				continue
			}
			r, g, bl := color.YCbCrToRGB(uint8(sumY/n), uint8(sumCb/n), uint8(sumCr/n))
			dst.SetRGBA(x, y, color.RGBA{R: r, G: g, B: bl, A: 255})
		}
	}
	return dst
}

// downscaleBilinear 其他图片格式（PNG/GIF 等）的双线性缩放。
func downscaleBilinear(src image.Image, maxW int) *image.RGBA {
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	nw := maxW
	nh := int(float64(h) * float64(nw) / float64(w))
	if nh < 1 {
		nh = 1
	}
	dst := image.NewRGBA(image.Rect(0, 0, nw, nh))
	sxr := float64(w) / float64(nw)
	syr := float64(h) / float64(nh)
	for y := 0; y < nh; y++ {
		fy := (float64(y)+0.5)*syr - 0.5
		y0 := int(fy)
		if y0 < 0 {
			y0 = 0
		}
		if y0 > h-2 && h > 1 {
			y0 = h - 2
		}
		dy := fy - float64(y0)
		if dy < 0 {
			dy = 0
		}
		for x := 0; x < nw; x++ {
			fx := (float64(x)+0.5)*sxr - 0.5
			x0 := int(fx)
			if x0 < 0 {
				x0 = 0
			}
			if x0 > w-2 && w > 1 {
				x0 = w - 2
			}
			dx := fx - float64(x0)
			if dx < 0 {
				dx = 0
			}
			// 四个邻点加权
			r00, g00, b00, _ := src.At(b.Min.X+x0, b.Min.Y+y0).RGBA()
			r10, g10, b10, _ := src.At(b.Min.X+x0+1, b.Min.Y+y0).RGBA()
			r01, g01, b01, _ := src.At(b.Min.X+x0, b.Min.Y+y0+1).RGBA()
			r11, g11, b11, _ := src.At(b.Min.X+x0+1, b.Min.Y+y0+1).RGBA()
			w00 := (1 - dx) * (1 - dy)
			w10 := dx * (1 - dy)
			w01 := (1 - dx) * dy
			w11 := dx * dy
			dst.SetRGBA(x, y, color.RGBA{
				R: uint8((float64(r00)*w00 + float64(r10)*w10 + float64(r01)*w01 + float64(r11)*w11) / 256),
				G: uint8((float64(g00)*w00 + float64(g10)*w10 + float64(g01)*w01 + float64(g11)*w11) / 256),
				B: uint8((float64(b00)*w00 + float64(b10)*w10 + float64(b01)*w01 + float64(b11)*w11) / 256),
				A: 255,
			})
		}
	}
	return dst
}

// transformByOrientation 按 EXIF Orientation(1-8) 摆正图像。
func transformByOrientation(src image.Image, o int) image.Image {
	if o <= 1 || o > 8 {
		return src
	}
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	nw, nh := w, h
	if o >= 5 {
		nw, nh = h, w
	}
	dst := image.NewRGBA(image.Rect(0, 0, nw, nh))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			var dx, dy int
			switch o {
			case 2:
				dx, dy = w-1-x, y
			case 3:
				dx, dy = w-1-x, h-1-y
			case 4:
				dx, dy = x, h-1-y
			case 5:
				dx, dy = y, x
			case 6:
				dx, dy = h-1-y, x
			case 7:
				dx, dy = h-1-y, w-1-x
			case 8:
				dx, dy = y, w-1-x
			}
			dst.Set(dx, dy, src.At(b.Min.X+x, b.Min.Y+y))
		}
	}
	return dst
}
