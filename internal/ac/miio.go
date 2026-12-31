package ac

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/md5"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

var globalMiioMsgID int64 = 100

// MiioClient implements local LAN UDP communication with Xiaomi miIO devices (port 54321).
type MiioClient struct {
	ip        string
	tokenHex  string
	token     []byte
	key       []byte
	iv        []byte
	mu        sync.Mutex
	deviceID  uint32
	stamp     uint32
	stampAt   time.Time
	msgID     int64
}

func NewMiioClient(ip, tokenHex string) (*MiioClient, error) {
	ip = strings.TrimSpace(ip)
	tokenHex = strings.ToLower(strings.TrimSpace(tokenHex))
	if ip == "" {
		return nil, errors.New("设备 IP 不能为空")
	}
	tok, err := hex.DecodeString(tokenHex)
	if err != nil || len(tok) != 16 {
		return nil, errors.New("Token 必须是 32 位十六进制字符串")
	}
	kSum := md5.Sum(tok)
	ivInput := append(append([]byte{}, kSum[:]...), tok...)
	ivSum := md5.Sum(ivInput)
	return &MiioClient{
		ip:       ip,
		tokenHex: tokenHex,
		token:    tok,
		key:      kSum[:],
		iv:       ivSum[:],
		msgID:    1,
	}, nil
}

func (c *MiioClient) handshake(conn *net.UDPConn) error {
	hello, _ := hex.DecodeString("21310020ffffffffffffffffffffffffffffffffffffffffffffffffffffffff")
	if _, err := conn.Write(hello); err != nil {
		return err
	}
	buf := make([]byte, 1024)
	n, err := conn.Read(buf)
	if err != nil {
		return fmt.Errorf("握手超时或设备不可达: %w", err)
	}
	if n < 32 || buf[0] != 0x21 || buf[1] != 0x31 {
		return errors.New("无效的 miIO 握手响应")
	}
	c.deviceID = binary.BigEndian.Uint32(buf[8:12])
	c.stamp = binary.BigEndian.Uint32(buf[12:16])
	c.stampAt = time.Now()
	return nil
}

func (c *MiioClient) Call(method string, params any) (json.RawMessage, error) {
	c.mu.Lock()
	defer c.mu.Unlock()

	addr, err := net.ResolveUDPAddr("udp", fmt.Sprintf("%s:54321", c.ip))
	if err != nil {
		return nil, err
	}
	conn, err := net.DialUDP("udp", nil, addr)
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(3 * time.Second))

	if c.deviceID == 0 || time.Since(c.stampAt) > 30*time.Second {
		if err := c.handshake(conn); err != nil {
			return nil, err
		}
	}

	msgID := atomic.AddInt64(&globalMiioMsgID, 1)
	if msgID > 60000 {
		atomic.StoreInt64(&globalMiioMsgID, 1)
	}
	reqObj := map[string]any{
		"id":     msgID,
		"method": method,
		"params": params,
	}
	plain, _ := json.Marshal(reqObj)
	encrypted, err := c.encrypt(plain)
	if err != nil {
		return nil, err
	}

	curStamp := c.stamp + uint32(time.Since(c.stampAt).Seconds())
	pktLen := uint16(32 + len(encrypted))
	header := make([]byte, 16)
	header[0] = 0x21
	header[1] = 0x31
	binary.BigEndian.PutUint16(header[2:4], pktLen)
	binary.BigEndian.PutUint32(header[8:12], c.deviceID)
	binary.BigEndian.PutUint32(header[12:16], curStamp)

	sigInput := make([]byte, 0, 16+16+len(encrypted))
	sigInput = append(sigInput, header...)
	sigInput = append(sigInput, c.token...)
	sigInput = append(sigInput, encrypted...)
	md5Sum := md5.Sum(sigInput)

	pkt := make([]byte, 0, pktLen)
	pkt = append(pkt, header...)
	pkt = append(pkt, md5Sum[:]...)
	pkt = append(pkt, encrypted...)

	if _, err := conn.Write(pkt); err != nil {
		return nil, err
	}

	respBuf := make([]byte, 4096)
	n, err := conn.Read(respBuf)
	if err != nil {
		c.deviceID = 0
		return nil, fmt.Errorf("设备无响应（请确认 IP 与 Token 正确且在同一局域网）: %w", err)
	}
	if n <= 32 {
		return nil, errors.New("设备返回空响应")
	}
	dec, err := c.decrypt(respBuf[32:n])
	if err != nil {
		return nil, fmt.Errorf("解密失败（Token 可能不正确）: %w", err)
	}
	dec = bytes.TrimRight(dec, "\x00")

	var resp struct {
		ID     int64           `json:"id"`
		Result json.RawMessage `json:"result"`
		Error  *struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(dec, &resp); err != nil {
		return nil, err
	}
	if resp.Error != nil {
		return nil, fmt.Errorf("miIO error %d: %s", resp.Error.Code, resp.Error.Message)
	}
	return resp.Result, nil
}

func (c *MiioClient) encrypt(plain []byte) ([]byte, error) {
	block, err := aes.NewCipher(c.key)
	if err != nil {
		return nil, err
	}
	pad := aes.BlockSize - (len(plain) % aes.BlockSize)
	padded := append(append([]byte{}, plain...), bytes.Repeat([]byte{byte(pad)}, pad)...)
	out := make([]byte, len(padded))
	cipher.NewCBCEncrypter(block, c.iv).CryptBlocks(out, padded)
	return out, nil
}

func (c *MiioClient) decrypt(cipherText []byte) ([]byte, error) {
	if len(cipherText) == 0 || len(cipherText)%aes.BlockSize != 0 {
		return nil, errors.New("invalid ciphertext block size")
	}
	block, err := aes.NewCipher(c.key)
	if err != nil {
		return nil, err
	}
	out := make([]byte, len(cipherText))
	cipher.NewCBCDecrypter(block, c.iv).CryptBlocks(out, cipherText)
	pad := int(out[len(out)-1])
	if pad > 0 && pad <= aes.BlockSize && pad <= len(out) {
		valid := true
		for i := len(out) - pad; i < len(out); i++ {
			if int(out[i]) != pad {
				valid = false
				break
			}
		}
		if valid {
			return out[:len(out)-pad], nil
		}
	}
	return out, nil
}
