//go:build ignore

package main

import (
	"database/sql"
	"fmt"
	"log"

	_ "github.com/mattn/go-sqlite3"
)

func main() {
	db, err := sql.Open("sqlite3", "storage/healthydietlog.db?_pragma=busy_timeout(5000)")
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()

	fmt.Println("=== tag_categories ===")
	rows, err := db.Query("SELECT id, name, sort_order FROM tag_categories ORDER BY sort_order, id")
	if err != nil {
		fmt.Printf("ERROR: %v\n", err)
		// 试试有没有这张表
		rows2, _ := db.Query("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
		fmt.Println("All tables:")
		for rows2.Next() {
			var n string
			rows2.Scan(&n)
			fmt.Printf("  %s\n", n)
		}
		rows2.Close()
		return
	}

	count := 0
	for rows.Next() {
		var id int64
		var name string
		var sort int
		rows.Scan(&id, &name, &sort)
		fmt.Printf("  id=%d name=%q sort=%d\n", id, name, sort)
		count++
	}
	rows.Close()
	if count == 0 {
		fmt.Println("  (空表！)")
	}
}
