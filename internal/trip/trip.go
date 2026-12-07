package trip

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Register 注册所有 trip 相关路由
func Register(mux *http.ServeMux, db *sql.DB, storageRoot string) {
	if err := InitSchema(db); err != nil {
		fmt.Printf("⚠️  trip schema init: %v\n", err)
	}
	snapDir := filepath.Join(storageRoot, "mytrip", "snapshots")
	mediaRoot := filepath.Join(storageRoot, "mytrip")
	os.MkdirAll(snapDir, 0o755)
	mux.HandleFunc("/api/trip/tickets", ticketsHandler(db))
	mux.HandleFunc("/api/trip/tickets/", ticketRoutes(db))
	mux.HandleFunc("/api/trip/photos/upload", photoUploadHandler(mediaRoot))
	mux.HandleFunc("/api/trip/stats", statsHandler(db))
	mux.HandleFunc("/api/trip/snapshot", snapshotDownloadHandler(db, snapDir))
	mux.HandleFunc("/api/trip/snapshot/upload", snapshotUploadHandler(db, snapDir, mediaRoot))
	mux.HandleFunc("/api/trip/snapshot/latest", snapshotLatestHandler(db))
}

type Ticket struct {
	ID                int64   `json:"id"`
	Type              string  `json:"type"`
	TravelDate        string  `json:"travel_date"`
	CheckOutDate      *string `json:"check_out_date,omitempty"`
	DepartureTime     string  `json:"departure_time"`
	ArrivalTime       string  `json:"arrival_time"`
	Number            string  `json:"number"`
	FromName          string  `json:"from_name"`
	ToName            string  `json:"to_name"`
	SeatClass         string  `json:"seat_class"`
	SeatNumber        string  `json:"seat_number"`
	PassengerName     string  `json:"passenger_name"`
	Price             float64 `json:"price"`
	DistanceKm        float64 `json:"distance_km"`
	Terminal          *string `json:"terminal"`
	Note              *string `json:"note"`
	Photos            string  `json:"photos"` // JSON array string
	IsArchived        int     `json:"is_archived"`
	RefundFeePercent  *int    `json:"refund_fee_percent"`
	RebookFeePercent  *int    `json:"rebook_fee_percent"`
	IsPointsExchange  int     `json:"is_points_exchange"`
	CreatedAt         int64   `json:"created_at"`
}

func ticketsHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			rows, err := db.Query(`SELECT id,type,travel_date,check_out_date,departure_time,arrival_time,
				number,from_name,to_name,seat_class,seat_number,passenger_name,price,distance_km,
				terminal,note,photos,is_archived,refund_fee_percent,rebook_fee_percent,is_points_exchange,created_at
				FROM tickets ORDER BY travel_date DESC, id DESC`)
			if err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			defer rows.Close()
			var tickets []Ticket
			var scanErrs int
			for rows.Next() {
				var t Ticket
				err := rows.Scan(&t.ID, &t.Type, &t.TravelDate, &t.CheckOutDate, &t.DepartureTime, &t.ArrivalTime,
					&t.Number, &t.FromName, &t.ToName, &t.SeatClass, &t.SeatNumber, &t.PassengerName,
					&t.Price, &t.DistanceKm, &t.Terminal, &t.Note, &t.Photos, &t.IsArchived,
					&t.RefundFeePercent, &t.RebookFeePercent, &t.IsPointsExchange, &t.CreatedAt)
				if err != nil {
					scanErrs++
					fmt.Printf("⚠️  ticket scan error: %v\n", err)
					continue
				}
				tickets = append(tickets, t)
			}
			fmt.Printf("📋 tickets scan: got %d, skipped %d scan errors\n", len(tickets), scanErrs)
			if tickets == nil {
				tickets = []Ticket{}
			}
			writeJSON(w, 200, tickets)
		default:
			http.Error(w, "method not allowed", 405)
		}
	}
}

// ticketRoutes 单条票务编辑：PUT /api/trip/tickets/{id}
// 只更新可编辑字段，photos 与 created_at 保持不变。
func ticketRoutes(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/trip/tickets/"), "/")
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil {
			writeJSON(w, 400, map[string]string{"error": "invalid id"})
			return
		}
		if r.Method != http.MethodPut {
			http.Error(w, "method not allowed", 405)
			return
		}
		var t Ticket
		if err := json.NewDecoder(r.Body).Decode(&t); err != nil {
			writeJSON(w, 400, map[string]string{"error": "invalid json"})
			return
		}
		if t.Photos == "" {
			t.Photos = "[]"
		}
		res, err := db.Exec(`UPDATE tickets SET type=?, travel_date=?, check_out_date=?, departure_time=?, arrival_time=?,
			number=?, from_name=?, to_name=?, seat_class=?, seat_number=?, passenger_name=?, price=?, distance_km=?,
			terminal=?, note=?, photos=?, is_archived=?, refund_fee_percent=?, rebook_fee_percent=?, is_points_exchange=? WHERE id=?`,
			t.Type, t.TravelDate, t.CheckOutDate, t.DepartureTime, t.ArrivalTime,
			t.Number, t.FromName, t.ToName, t.SeatClass, t.SeatNumber, t.PassengerName, t.Price, t.DistanceKm,
			t.Terminal, t.Note, t.Photos, t.IsArchived, t.RefundFeePercent, t.RebookFeePercent, t.IsPointsExchange, id)
		if err != nil {
			writeJSON(w, 500, map[string]string{"error": err.Error()})
			return
		}
		if n, _ := res.RowsAffected(); n == 0 {
			writeJSON(w, 404, map[string]string{"error": "not found"})
			return
		}
		writeJSON(w, 200, map[string]string{"status": "ok"})
	}
}

// photoUploadHandler 网页端票务照片上传：POST multipart（字段 files，可多个），
// 存到 storage/mytrip/trip/photos/，返回文件名列表，前端写入 tickets.photos。
func photoUploadHandler(mediaRoot string) http.HandlerFunc {
	exts := map[string]bool{".jpg": true, ".jpeg": true, ".png": true, ".gif": true, ".webp": true}
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", 405)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 100<<20)
		if err := r.ParseMultipartForm(32 << 20); err != nil {
			writeJSON(w, 400, map[string]string{"error": "invalid multipart: " + err.Error()})
			return
		}
		files := r.MultipartForm.File["files"]
		if len(files) == 0 {
			files = r.MultipartForm.File["file"]
		}
		if len(files) == 0 {
			writeJSON(w, 400, map[string]string{"error": "no files"})
			return
		}
		dir := filepath.Join(mediaRoot, "trip", "photos")
		os.MkdirAll(dir, 0o755)
		now := time.Now().UnixMilli()
		names := []string{}
		for i, fh := range files {
			ext := strings.ToLower(filepath.Ext(fh.Filename))
			if !exts[ext] {
				continue
			}
			name := fmt.Sprintf("web_%d_%d%s", now, i, ext)
			src, err := fh.Open()
			if err != nil {
				continue
			}
			dst, err := os.Create(filepath.Join(dir, name))
			if err != nil {
				src.Close()
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			_, err = io.Copy(dst, src)
			dst.Close()
			src.Close()
			if err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			names = append(names, name)
		}
		writeJSON(w, 200, map[string]any{"photos": names})
	}
}

func statsHandler(db *sql.DB) http.HandlerFunc {	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", 405)
			return
		}
		var count int
		var totalPrice sql.NullFloat64
		var latestAt sql.NullInt64
		db.QueryRow("SELECT COUNT(*) FROM tickets").Scan(&count)
		db.QueryRow("SELECT COALESCE(SUM(price),0) FROM tickets WHERE is_archived=0").Scan(&totalPrice)
		db.QueryRow("SELECT MAX(created_at) FROM tickets").Scan(&latestAt)

		// 按 type 分组
		rows, _ := db.Query("SELECT type, COUNT(*) FROM tickets GROUP BY type")
		defer rows.Close()
		typeCounts := map[string]int{}
		for rows.Next() {
			var t string
			var c int
			rows.Scan(&t, &c)
			typeCounts[t] = c
		}

		writeJSON(w, 200, map[string]any{
			"tickets":      count,
			"total_price":   totalPrice.Float64,
			"latest_at":    latestAt.Int64,
			"type_counts":  typeCounts,
		})
	}
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

// snapshotUploadHandler POST 上传 myTrip 快照 zip
func snapshotUploadHandler(db *sql.DB, snapDir, mediaRoot string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", 405)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 200<<20) // 200MB
		file, _, err := r.FormFile("file")
		if err != nil {
			// 也可能是直接 body
			file = nil
		}

		var zipPath string
		if file != nil {
			defer file.Close()
			zipPath = filepath.Join(snapDir, fmt.Sprintf("trip_%d.zip", time.Now().UnixMilli()))
			out, err := os.Create(zipPath)
			if err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
			defer out.Close()
			io.Copy(out, file)
		} else {
			body, err := io.ReadAll(r.Body)
			if err != nil {
				writeJSON(w, 400, map[string]string{"error": err.Error()})
				return
			}
			zipPath = filepath.Join(snapDir, fmt.Sprintf("trip_%d.zip", time.Now().UnixMilli()))
			if err := os.WriteFile(zipPath, body, 0o644); err != nil {
				writeJSON(w, 500, map[string]string{"error": err.Error()})
				return
			}
		}

		stats, err := ImportSnapshotZip(db, zipPath, mediaRoot)
		if err != nil {
			writeJSON(w, 400, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, 200, map[string]any{
			"ok":      true,
			"stats":   stats,
			"message": fmt.Sprintf("合并完成：新增 %d 条，覆盖 %d 条（共 %d 条）", stats.Inserted, stats.Replaced, stats.Total),
		})
	}
}

// snapshotLatestHandler GET 返回最新快照信息
func snapshotLatestHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", 405)
			return
		}
		var id, createdAt, ticketCount int64
		var fileName string
		err := db.QueryRow("SELECT id,created_at,ticket_count,file_name FROM trip_snapshots ORDER BY id DESC LIMIT 1").
			Scan(&id, &createdAt, &ticketCount, &fileName)
		if err == sql.ErrNoRows {
			writeJSON(w, 200, map[string]any{"latest": nil})
			return
		}
		writeJSON(w, 200, map[string]any{
			"latest": map[string]any{
				"id":          id,
				"created_at":  createdAt,
				"ticket_count": ticketCount,
				"file_name":   fileName,
			},
		})
	}
}

// snapshotDownloadHandler GET 下载最新快照 zip
func snapshotDownloadHandler(db *sql.DB, snapDir string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", 405)
			return
		}
		var fileName string
		err := db.QueryRow("SELECT file_name FROM trip_snapshots ORDER BY id DESC LIMIT 1").Scan(&fileName)
		if err != nil {
			http.Error(w, "no snapshot", 404)
			return
		}
		path := filepath.Join(snapDir, fileName)
		if _, err := os.Stat(path); err != nil {
			http.Error(w, "snapshot file missing", 404)
			return
		}
		http.ServeFile(w, r, path)
	}
}
