package db

import (
	"context"
	"errors"
	"fmt"

	"modernc.org/sqlite"
)

// PageReads runs fn and returns how many database pages the reader connection
// asked its page cache for while it ran, hits and misses together. That count
// follows the rows a query visits, not the machine's speed, so tests can compare
// the work two queries do. The reader pool is held to one connection meanwhile,
// so fn's reads and the counter are on the same connection.
func (d *DB) PageReads(ctx context.Context, fn func() error) (int, error) {
	prev := d.reader.Stats().MaxOpenConnections
	d.reader.SetMaxOpenConns(1)
	defer d.reader.SetMaxOpenConns(prev)
	if err := d.pageCounters(ctx, true, nil); err != nil {
		return 0, err
	}
	if err := fn(); err != nil {
		return 0, err
	}
	var total int
	if err := d.pageCounters(ctx, false, &total); err != nil {
		return 0, err
	}
	return total, nil
}

func (d *DB) pageCounters(ctx context.Context, reset bool, total *int) error {
	conn, err := d.reader.Conn(ctx)
	if err != nil {
		return fmt.Errorf("pageCounters: %w", err)
	}
	defer conn.Close()
	err = conn.Raw(func(dc any) error {
		st, ok := dc.(sqlite.DBStatus)
		if !ok {
			return errors.New("pageCounters: driver has no DBStatus")
		}
		for _, op := range []sqlite.DBStatusOp{sqlite.DBStatusCacheHit, sqlite.DBStatusCacheMiss} {
			cur, _, err := st.Status(op, reset)
			if err != nil {
				return fmt.Errorf("pageCounters status: %w", err)
			}
			if total != nil {
				*total += cur
			}
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("pageCounters: %w", err)
	}
	return nil
}
