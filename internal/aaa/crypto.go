// Package aaa 提供网页端「其他 -> 啊啊啊」私密账单子模块：
// 1. 独立数据库 storage/aaa/aaa.db，所有账单与附件元数据均以 AES-256-GCM 密文落盘；
// 2. 所有上传的图片与视频以分块 AES-256-GCM (.vault) 加密存放在 storage/aaa/vault/，
//    直接从后端磁盘浏览无法识别或播放，仅通过网页接口实时流式解密（支持视频 Range 拖动）。
package aaa

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

const (
	dataMagic      = "AAAD1"
	vaultMagic     = "AAAV1\x00\x00\x00"
	vaultHeaderLen = 32 // 8 magic + 8 plainSize + 12 baseNonce + 4 chunkSize
	vaultChunkSize = 64 * 1024
	gcmNonceSize   = 12
	gcmTagSize     = 16
)

// Vault 管理 256-bit 主密钥与密文读写。
type Vault struct {
	key      []byte
	aead     cipher.AEAD
	vaultDir string
}

// OpenVault 加载或初始化 storage/aaa/.vault.key，并确保密文目录存在。
func OpenVault(baseDir string) (*Vault, error) {
	if err := os.MkdirAll(baseDir, 0o700); err != nil {
		return nil, fmt.Errorf("create aaa dir: %w", err)
	}
	vaultDir := filepath.Join(baseDir, "vault")
	if err := os.MkdirAll(vaultDir, 0o700); err != nil {
		return nil, fmt.Errorf("create aaa vault dir: %w", err)
	}

	keyPath := filepath.Join(baseDir, ".vault.key")
	key, err := os.ReadFile(keyPath)
	if err != nil {
		if !os.IsNotExist(err) {
			return nil, fmt.Errorf("read vault key: %w", err)
		}
		key = make([]byte, 32)
		if _, err := io.ReadFull(rand.Reader, key); err != nil {
			return nil, fmt.Errorf("generate vault key: %w", err)
		}
		if err := os.WriteFile(keyPath, key, 0o600); err != nil {
			return nil, fmt.Errorf("write vault key: %w", err)
		}
	}
	if len(key) != 32 {
		return nil, fmt.Errorf("invalid vault key length: %d", len(key))
	}

	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &Vault{
		key:      key,
		aead:     aead,
		vaultDir: vaultDir,
	}, nil
}

// VaultFilePath 返回加密媒体文件在磁盘上的实际路径（无真实扩展名）。
func (v *Vault) VaultFilePath(mediaID string) string {
	safe := filepath.Base(strings.TrimSpace(mediaID))
	return filepath.Join(v.vaultDir, safe+".vault")
}

// EncryptBytes 使用 AES-256-GCM 加密结构化字节数据。
func (v *Vault) EncryptBytes(plain []byte) ([]byte, error) {
	nonce := make([]byte, gcmNonceSize)
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, err
	}
	out := make([]byte, 0, len(dataMagic)+gcmNonceSize+len(plain)+gcmTagSize)
	out = append(out, dataMagic...)
	out = append(out, nonce...)
	out = v.aead.Seal(out, nonce, plain, nil)
	return out, nil
}

// DecryptBytes 解密 EncryptBytes 生成的密文。
func (v *Vault) DecryptBytes(blob []byte) ([]byte, error) {
	prefixLen := len(dataMagic) + gcmNonceSize
	if len(blob) < prefixLen+gcmTagSize {
		return nil, errors.New("ciphertext too short")
	}
	if string(blob[:len(dataMagic)]) != dataMagic {
		return nil, errors.New("invalid ciphertext magic")
	}
	nonce := blob[len(dataMagic):prefixLen]
	ct := blob[prefixLen:]
	return v.aead.Open(nil, nonce, ct, nil)
}

// Fingerprint 用密钥做 HMAC-SHA256 指纹，用于导入去重而不暴露明文。
func (v *Vault) Fingerprint(parts ...string) string {
	mac := hmac.New(sha256.New, v.key)
	for i, p := range parts {
		if i > 0 {
			mac.Write([]byte{0x1f})
		}
		mac.Write([]byte(p))
	}
	return hex.EncodeToString(mac.Sum(nil))
}

func deriveChunkNonce(baseNonce []byte, chunkIdx uint64) []byte {
	nonce := make([]byte, gcmNonceSize)
	copy(nonce, baseNonce)
	var idxBuf [8]byte
	binary.BigEndian.PutUint64(idxBuf[:], chunkIdx)
	for i := 0; i < 8; i++ {
		nonce[4+i] ^= idxBuf[i]
	}
	return nonce
}

func chunkAAD(chunkIdx uint64) []byte {
	var aad [8]byte
	binary.BigEndian.PutUint64(aad[:], chunkIdx)
	return aad[:]
}

// EncryptStreamToFile 将任意图片/视频流按 64KB 分块 AES-256-GCM 加密写入目标文件。
// 采用临时文件 + 原子重命名，避免半截文件。
func (v *Vault) EncryptStreamToFile(dstPath string, src io.Reader) (int64, error) {
	tmpPath := dstPath + ".tmp"
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return 0, err
	}
	cleanup := func() {
		f.Close()
		os.Remove(tmpPath)
	}

	baseNonce := make([]byte, gcmNonceSize)
	if _, err := io.ReadFull(rand.Reader, baseNonce); err != nil {
		cleanup()
		return 0, err
	}

	// 先写入占位头，加密完成后回写 plainSize
	var header [vaultHeaderLen]byte
	copy(header[0:8], vaultMagic)
	copy(header[16:28], baseNonce)
	binary.BigEndian.PutUint32(header[28:32], uint32(vaultChunkSize))
	if _, err := f.Write(header[:]); err != nil {
		cleanup()
		return 0, err
	}

	buf := make([]byte, vaultChunkSize)
	var totalPlain int64
	var chunkIdx uint64

	for {
		n, readErr := io.ReadFull(src, buf)
		if n > 0 {
			nonce := deriveChunkNonce(baseNonce, chunkIdx)
			ct := v.aead.Seal(nil, nonce, buf[:n], chunkAAD(chunkIdx))
			if _, err := f.Write(ct); err != nil {
				cleanup()
				return 0, err
			}
			totalPlain += int64(n)
			chunkIdx++
		}
		if readErr == io.EOF || readErr == io.ErrUnexpectedEOF {
			break
		}
		if readErr != nil {
			cleanup()
			return 0, readErr
		}
	}

	// 回写精确的明文长度
	binary.BigEndian.PutUint64(header[8:16], uint64(totalPlain))
	if _, err := f.WriteAt(header[8:16], 8); err != nil {
		cleanup()
		return 0, err
	}
	if err := f.Sync(); err != nil {
		cleanup()
		return 0, err
	}
	if err := f.Close(); err != nil {
		os.Remove(tmpPath)
		return 0, err
	}
	if err := os.Rename(tmpPath, dstPath); err != nil {
		os.Remove(tmpPath)
		return 0, err
	}
	return totalPlain, nil
}

// VaultReadSeeker 对分块加密的 .vault 文件提供随机访问解密流，
// 可直接交给 http.ServeContent 实现图片直出与视频 HTTP Range 拖拽播放。
type VaultReadSeeker struct {
	file      *os.File
	aead      cipher.AEAD
	plainSize int64
	chunkSize int64
	baseNonce [gcmNonceSize]byte
	pos       int64

	cachedIdx   int64
	cachedPlain []byte
}

// OpenDecryptedReader 打开一个加密媒体文件并返回可 Seek 的解密流。
func (v *Vault) OpenDecryptedReader(encPath string) (*VaultReadSeeker, error) {
	f, err := os.Open(encPath)
	if err != nil {
		return nil, err
	}
	var header [vaultHeaderLen]byte
	if _, err := io.ReadFull(f, header[:]); err != nil {
		f.Close()
		return nil, fmt.Errorf("read vault header: %w", err)
	}
	if string(header[0:8]) != vaultMagic {
		f.Close()
		return nil, errors.New("invalid vault file magic")
	}
	plainSize := int64(binary.BigEndian.Uint64(header[8:16]))
	chunkSize := int64(binary.BigEndian.Uint32(header[28:32]))
	if plainSize < 0 || chunkSize <= 0 || chunkSize > 4*1024*1024 {
		f.Close()
		return nil, errors.New("corrupt vault header")
	}
	rs := &VaultReadSeeker{
		file:      f,
		aead:      v.aead,
		plainSize: plainSize,
		chunkSize: chunkSize,
		cachedIdx: -1,
	}
	copy(rs.baseNonce[:], header[16:28])
	return rs, nil
}

func (r *VaultReadSeeker) Close() error {
	if r.file == nil {
		return nil
	}
	return r.file.Close()
}

func (r *VaultReadSeeker) loadChunk(chunkIdx int64) ([]byte, error) {
	if r.cachedIdx == chunkIdx && r.cachedPlain != nil {
		return r.cachedPlain, nil
	}
	plainStart := chunkIdx * r.chunkSize
	if plainStart >= r.plainSize {
		return nil, io.EOF
	}
	plainLen := r.chunkSize
	if plainStart+plainLen > r.plainSize {
		plainLen = r.plainSize - plainStart
	}
	encLen := plainLen + gcmTagSize
	encOffset := int64(vaultHeaderLen) + chunkIdx*(r.chunkSize+gcmTagSize)

	ct := make([]byte, encLen)
	if _, err := r.file.ReadAt(ct, encOffset); err != nil {
		return nil, err
	}
	nonce := deriveChunkNonce(r.baseNonce[:], uint64(chunkIdx))
	plain, err := r.aead.Open(nil, nonce, ct, chunkAAD(uint64(chunkIdx)))
	if err != nil {
		return nil, fmt.Errorf("decrypt chunk %d: %w", chunkIdx, err)
	}
	r.cachedIdx = chunkIdx
	r.cachedPlain = plain
	return plain, nil
}

func (r *VaultReadSeeker) Read(p []byte) (int, error) {
	if r.pos >= r.plainSize {
		return 0, io.EOF
	}
	if len(p) == 0 {
		return 0, nil
	}
	total := 0
	for len(p) > 0 && r.pos < r.plainSize {
		chunkIdx := r.pos / r.chunkSize
		offsetInChunk := int(r.pos % r.chunkSize)
		plain, err := r.loadChunk(chunkIdx)
		if err != nil {
			if total > 0 {
				return total, nil
			}
			return 0, err
		}
		n := copy(p, plain[offsetInChunk:])
		r.pos += int64(n)
		total += n
		p = p[n:]
	}
	return total, nil
}

func (r *VaultReadSeeker) Seek(offset int64, whence int) (int64, error) {
	var next int64
	switch whence {
	case io.SeekStart:
		next = offset
	case io.SeekCurrent:
		next = r.pos + offset
	case io.SeekEnd:
		next = r.plainSize + offset
	default:
		return 0, errors.New("invalid whence")
	}
	if next < 0 {
		return 0, errors.New("negative seek position")
	}
	r.pos = next
	return r.pos, nil
}
