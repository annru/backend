// Package db 提供轻量 SQLite 封装，每个项目一个独立 .db 文件。
package db

import (
	"database/sql"
	"fmt"

	_ "modernc.org/sqlite" // 纯 Go 实现，无需 CGO
)

// Open 打开（或创建）一个 SQLite 文件。
// 用 DELETE 模式（传统 rollback journal）而非 WAL：单机低并发场景下 DELETE 更稳，
// 不会因为异常退出留下孤儿 WAL/SHM 文件导致下次打开报 disk I/O error。
// busy_timeout=5000：遇到锁（如后台写库时前端并发读）时最多等待 5 秒，避免直接报 database is locked。
func Open(path string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", path+"?_pragma=journal_mode(DELETE)&_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)")
	if err != nil {
		return nil, fmt.Errorf("open sqlite %s: %w", path, err)
	}
	// 连接池：单机应用用小一点足够
	db.SetMaxOpenConns(4)
	db.SetMaxIdleConns(2)
	return db, nil
}
