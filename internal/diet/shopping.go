package diet

import (
	"database/sql"
	"net/http"
	"strconv"
	"strings"
	"time"

	"homeserver/internal/util"
)

type ShoppingDish struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	Note      string `json:"note"`
	CreatedAt int64  `json:"createdAt"`
}

type ShoppingItem struct {
	ID        int64  `json:"id"`
	DishID    int64  `json:"dishId"`
	Name      string `json:"name"`
	Amount    string `json:"amount"`
	IsChecked bool   `json:"isChecked"`
	CreatedAt int64  `json:"createdAt"`
}

func initShoppingSchema(db *sql.DB) {
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS shopping_dishes (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT NOT NULL,
			note TEXT NOT NULL DEFAULT '',
			created_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE TABLE IF NOT EXISTS shopping_items (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			dish_id INTEGER NOT NULL DEFAULT 0,
			name TEXT NOT NULL,
			amount TEXT NOT NULL DEFAULT '',
			is_checked INTEGER NOT NULL DEFAULT 0,
			created_at INTEGER NOT NULL DEFAULT 0
		)`,
	}
	for _, s := range stmts {
		_, _ = db.Exec(s)
	}
}

func registerShoppingRoutes(mux *http.ServeMux, db *sql.DB) {
	mux.HandleFunc("/api/diet/shopping", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		dishes := []ShoppingDish{}
		if rows, err := db.Query(`SELECT id, name, note, created_at FROM shopping_dishes ORDER BY created_at DESC, id DESC`); err == nil {
			defer rows.Close()
			for rows.Next() {
				var d ShoppingDish
				if rows.Scan(&d.ID, &d.Name, &d.Note, &d.CreatedAt) == nil {
					dishes = append(dishes, d)
				}
			}
		}
		items := []ShoppingItem{}
		if rows, err := db.Query(`SELECT id, dish_id, name, amount, is_checked, created_at FROM shopping_items ORDER BY is_checked ASC, created_at ASC, id ASC`); err == nil {
			defer rows.Close()
			for rows.Next() {
				var it ShoppingItem
				var chk int
				if rows.Scan(&it.ID, &it.DishID, &it.Name, &it.Amount, &chk, &it.CreatedAt) == nil {
					it.IsChecked = chk != 0
					items = append(items, it)
				}
			}
		}
		util.WriteJSON(w, 200, map[string]any{
			"dishes": dishes,
			"items":  items,
		})
	})

	mux.HandleFunc("/api/diet/shopping/dishes", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var body struct {
			Name         string `json:"name"`
			Note         string `json:"note"`
			InitialItems string `json:"initialItems"`
		}
		if err := util.DecodeJSON(r, &body); err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": "invalid json"})
			return
		}
		name := strings.TrimSpace(body.Name)
		if name == "" {
			util.WriteJSON(w, 400, map[string]any{"error": "菜品名称不能为空"})
			return
		}
		now := time.Now().UnixMilli()
		res, err := db.Exec(`INSERT INTO shopping_dishes (name, note, created_at) VALUES (?, ?, ?)`, name, strings.TrimSpace(body.Note), now)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		dishID, _ := res.LastInsertId()
		if strings.TrimSpace(body.InitialItems) != "" {
			raw := strings.NewReplacer(",", " ", "，", " ", "、", " ", "\n", " ").Replace(body.InitialItems)
			for _, part := range strings.Fields(raw) {
				if part != "" {
					_, _ = db.Exec(`INSERT INTO shopping_items (dish_id, name, amount, is_checked, created_at) VALUES (?, ?, '', 0, ?)`, dishID, part, now)
				}
			}
		}
		util.WriteJSON(w, 200, ShoppingDish{ID: dishID, Name: name, Note: strings.TrimSpace(body.Note), CreatedAt: now})
	})

	mux.HandleFunc("/api/diet/shopping/dishes/", func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/diet/shopping/dishes/"), "/")
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil || id <= 0 {
			util.WriteJSON(w, 400, map[string]any{"error": "invalid dish id"})
			return
		}
		if r.Method != http.MethodDelete {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		_, _ = db.Exec(`DELETE FROM shopping_items WHERE dish_id = ?`, id)
		_, _ = db.Exec(`DELETE FROM shopping_dishes WHERE id = ?`, id)
		util.WriteJSON(w, 200, map[string]any{"ok": true})
	})

	mux.HandleFunc("/api/diet/shopping/items", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var body struct {
			DishID int64  `json:"dishId"`
			Name   string `json:"name"`
			Amount string `json:"amount"`
		}
		if err := util.DecodeJSON(r, &body); err != nil {
			util.WriteJSON(w, 400, map[string]any{"error": "invalid json"})
			return
		}
		name := strings.TrimSpace(body.Name)
		if name == "" {
			util.WriteJSON(w, 400, map[string]any{"error": "食材或调料名称不能为空"})
			return
		}
		now := time.Now().UnixMilli()
		res, err := db.Exec(`INSERT INTO shopping_items (dish_id, name, amount, is_checked, created_at) VALUES (?, ?, ?, 0, ?)`,
			body.DishID, name, strings.TrimSpace(body.Amount), now)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		id, _ := res.LastInsertId()
		util.WriteJSON(w, 200, ShoppingItem{ID: id, DishID: body.DishID, Name: name, Amount: strings.TrimSpace(body.Amount), CreatedAt: now})
	})

	mux.HandleFunc("/api/diet/shopping/items/", func(w http.ResponseWriter, r *http.Request) {
		idStr := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/diet/shopping/items/"), "/")
		id, err := strconv.ParseInt(idStr, 10, 64)
		if err != nil || id <= 0 {
			util.WriteJSON(w, 400, map[string]any{"error": "invalid item id"})
			return
		}
		switch r.Method {
		case http.MethodPut:
			var body struct {
				IsChecked *bool   `json:"isChecked"`
				Name      *string `json:"name"`
				Amount    *string `json:"amount"`
			}
			if err := util.DecodeJSON(r, &body); err != nil {
				util.WriteJSON(w, 400, map[string]any{"error": "invalid json"})
				return
			}
			if body.IsChecked != nil {
				chk := 0
				if *body.IsChecked {
					chk = 1
				}
				_, _ = db.Exec(`UPDATE shopping_items SET is_checked = ? WHERE id = ?`, chk, id)
			}
			if body.Name != nil && strings.TrimSpace(*body.Name) != "" {
				_, _ = db.Exec(`UPDATE shopping_items SET name = ? WHERE id = ?`, strings.TrimSpace(*body.Name), id)
			}
			if body.Amount != nil {
				_, _ = db.Exec(`UPDATE shopping_items SET amount = ? WHERE id = ?`, strings.TrimSpace(*body.Amount), id)
			}
			util.WriteJSON(w, 200, map[string]any{"ok": true})
		case http.MethodDelete:
			_, _ = db.Exec(`DELETE FROM shopping_items WHERE id = ?`, id)
			util.WriteJSON(w, 200, map[string]any{"ok": true})
		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	})

	mux.HandleFunc("/api/diet/shopping/clear-checked", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		res, err := db.Exec(`DELETE FROM shopping_items WHERE is_checked = 1`)
		if err != nil {
			util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
			return
		}
		n, _ := res.RowsAffected()
		util.WriteJSON(w, 200, map[string]any{"deleted": n})
	})
}
