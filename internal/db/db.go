// Package db 提供轻量 SQLite 封装，每个项目一个独立 .db 文件。
package db

import (
	"database/sql"
	"fmt"

	_ "modernc.org/sqlite" // 纯 Go 实现，无需 CGO
)

// Open 打开（或创建）一个 SQLite 文件，自动启用 WAL 模式提升并发读。
func Open(path string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", path+"?_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)")
	if err != nil {
		return nil, fmt.Errorf("open sqlite %s: %w", path, err)
	}
	// 连接池：单机应用用小一点足够
	db.SetMaxOpenConns(4)
	db.SetMaxIdleConns(2)
	return db, nil
}
