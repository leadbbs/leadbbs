//go:build js && wasm && !lib_adodb_disabled

package axonvm

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"io"
	"math"
	"regexp"
	"strings"
	"syscall/js"
	"time"
)

// adSchemaTables is normally supplied by the Windows ADOX implementation.
const adSchemaTables = 20

func init() { sql.Register("sqlite", workerDriver{}) }

type workerDriver struct{}
type workerConn struct {
	lastID int64
}

func (workerDriver) Open(dsn string) (driver.Conn, error) {
	if dsn != "worker" {
		return nil, errors.New("expected sqlite:worker connection")
	}
	if js.Global().Get("leadSQL").Type() != js.TypeFunction {
		return nil, errors.New("no Durable Object SQL host")
	}
	return &workerConn{}, nil
}

func (*workerConn) Close() error { return nil }

// ADODB uses ExecContext and QueryContext directly. Cloudflare manages
// transaction boundaries in the host, a SQL BEGIN cannot span host calls.
func (*workerConn) Begin() (driver.Tx, error) {
	return nil, errors.New("Durable Object transactions must use storage.transactionSync")
}

func (*workerConn) Prepare(string) (driver.Stmt, error) {
	return nil, errors.New("use Exec or Query with positional arguments")
}

type workerResult struct{ id, changes int64 }

func (r workerResult) LastInsertId() (int64, error) { return r.id, nil }
func (r workerResult) RowsAffected() (int64, error) { return r.changes, nil }

func (c *workerConn) ExecContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	result, err := c.run(ctx, query, args)
	if err != nil {
		return nil, err
	}
	changes := int64(result.Get("changes").Float())
	// sqlite3_last_insert_rowid belongs to the underlying Durable Object.
	// Expose it only to the ADO connection which performed the insert.
	sql := strings.ToUpper(strings.TrimSpace(query))
	if changes > 0 && (strings.HasPrefix(sql, "INSERT") || strings.HasPrefix(sql, "REPLACE")) {
		c.lastID = int64(result.Get("lastId").Float())
	}
	return workerResult{c.lastID, changes}, nil
}

var workerIdentity = regexp.MustCompile(`(?i)^\s*select\s+(@@identity|last_insert_rowid\(\))(?:\s+(?:as\s+)?(\w+))?\s*;?\s*$`)

func (c *workerConn) QueryContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	if id := workerIdentity.FindStringSubmatch(query); id != nil && len(args) == 0 {
		name := id[2]
		if name == "" {
			name = id[1]
		}
		return &workerRows{[]string{name}, js.ValueOf([]any{[]any{c.lastID}}), 0}, nil
	}
	result, err := c.run(ctx, query, args)
	if err != nil {
		return nil, err
	}
	// cursor.columnNames is available even for SELECT * WHERE 1=0. ADO
	// needs those columns for Recordset.AddNew and ordinal field access.
	names := result.Get("columns")
	columns := make([]string, names.Length())
	for i := range columns {
		columns[i] = names.Index(i).String()
	}
	return &workerRows{columns, result.Get("rows"), 0}, nil
}

// leadSQL consumes a Durable Object SQL cursor synchronously and returns
// {columns, rows, changes, lastId} or {error}. Preserve SQL NULL and BLOBs.
func (*workerConn) run(ctx context.Context, query string, args []driver.NamedValue) (js.Value, error) {
	if err := ctx.Err(); err != nil {
		return js.Undefined(), err
	}
	params := make([]any, len(args))
	for i, arg := range args {
		if arg.Name != "" {
			return js.Undefined(), errors.New("expected positional SQLite bindings")
		}
		switch v := arg.Value.(type) {
		case bool:
			params[i] = 0
			if v {
				params[i] = 1
			}
		case time.Time:
			params[i] = v.UTC().Format("2006-01-02 15:04:05")
		case []byte:
			a := js.Global().Get("Uint8Array").New(len(v))
			js.CopyBytesToJS(a, v)
			params[i] = a.Get("buffer")
		case int64:
			if v <= -(1<<53) || v >= 1<<53 {
				return js.Undefined(), errors.New("SQLite integer exceeds JS safe range")
			}
			params[i] = v
		default:
			params[i] = arg.Value
		}
	}
	result := js.Global().Call("leadSQL", query, params)
	if msg := result.Get("error"); msg.Type() == js.TypeString {
		return js.Undefined(), errors.New(msg.String())
	}
	return result, nil
}

type workerRows struct {
	columns []string
	rows    js.Value
	index   int
}

func (r *workerRows) Columns() []string { return r.columns }
func (r *workerRows) Close() error      { r.rows = js.Undefined(); return nil }

func (r *workerRows) Next(dest []driver.Value) error {
	if r.index >= r.rows.Length() {
		return io.EOF
	}
	row := r.rows.Index(r.index)
	r.index++
	for i := range dest {
		v := row.Index(i)
		switch v.Type() {
		case js.TypeNull:
			dest[i] = nil
		case js.TypeString:
			dest[i] = v.String()
		case js.TypeNumber:
			n := v.Float()
			if math.Trunc(n) == n && math.Abs(n) < 1<<53 {
				dest[i] = int64(n)
			} else {
				dest[i] = n
			}
		case js.TypeObject:
			a := js.Global().Get("Uint8Array").New(v)
			b := make([]byte, a.Length())
			js.CopyBytesToGo(b, a)
			dest[i] = b
		default:
			return fmt.Errorf("unexpected SQL value type %s at column %d", v.Type(), i)
		}
	}
	return nil
}
