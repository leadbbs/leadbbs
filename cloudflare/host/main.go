//go:build js && wasm

// SPDX-License-Identifier: MPL-2.0
// Workers entry point. patch.py combines this file with AxonASP Server's WebHost.
package main

import (
	"bytes"
	"crypto/rand"
	"crypto/tls"
	"fmt"
	"net/http"
	"os"
	"path"
	"runtime/debug"
	"strings"
	"syscall/js"

	"g3pix.com.br/axonasp/axonvm"
	"g3pix.com.br/axonasp/axonvm/asp"
)

const (
	RootDir                  = "/www"
	ScriptTimeout            = 60
	ResponseBufferLimitBytes = asp.DefaultResponseBufferLimitBytes
	ServerEngineMode         = axonvm.EngineModeDefault
)

var (
	ExecuteAsVBScriptExtensions   = []string{".vbs"}
	ExecuteAsJavaScriptExtensions = []string{".js", ".mjs"}
	scripts                       = axonvm.NewScriptCache(axonvm.BytecodeCacheMemoryOnly, "/tmp/cache", 10)
)

func loadSession(id string) (*asp.Session, bool, error) {
	if len(id) == 24 && strings.Trim(id, "ABCDEFGHIJKLMNOPQRSTUVWXYZ") == "" {
		s, found, err := asp.LoadSession(id)
		if err != nil || found {
			return s, false, err
		}
	}
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		return nil, false, err
	}
	for i, v := range buf {
		buf[i] = 'A' + v%26
	}
	return asp.NewSessionWithID(string(buf)), true, nil
}

func (h *WebHost) PersistSession() error {
	if !h.sessionEnabled || h.session == nil {
		return nil
	}
	if h.session.IsAbandoned() {
		if err := h.session.Delete(); err != nil {
			return err
		}
		session, _, err := loadSession("")
		if err != nil {
			return err
		}
		h.session = session
		h.setSessionCookie()
	}
	// Save even an unchanged session to renew the idle timeout.
	return h.session.Save()
}

type output struct {
	bytes.Buffer
	header http.Header
	status int
}

func (w *output) Header() http.Header { return w.header }
func (w *output) WriteHeader(code int) {
	if w.status == 0 {
		w.status = code
	}
}

func (w *output) response() map[string]any {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	headers := make(map[string]any)
	for name, values := range w.header {
		list := make([]any, len(values))
		for i, v := range values {
			list[i] = v
		}
		headers[name] = list
	}
	body := js.Global().Get("Uint8Array").New(w.Len())
	js.CopyBytesToJS(body, w.Bytes())
	return map[string]any{"status": w.status, "headers": headers, "body": body}
}

func parseRequest(input js.Value) (*http.Request, []byte, error) {
	data := input.Get("body")
	var payload []byte
	if data.Truthy() {
		payload = make([]byte, data.Get("byteLength").Int())
		js.CopyBytesToGo(payload, data)
	}
	r, err := http.NewRequest(input.Get("method").String(), input.Get("url").String(), bytes.NewReader(payload))
	if err != nil {
		return nil, nil, err
	}
	h := input.Get("headers")
	keys := js.Global().Get("Object").Call("keys", h)
	for i := 0; i < keys.Length(); i++ {
		key := keys.Index(i).String()
		r.Header.Set(key, h.Get(key).String())
	}
	if r.URL.Scheme == "https" {
		r.TLS = &tls.ConnectionState{}
	}
	if ip := input.Get("remoteAddr"); ip.Truthy() {
		r.RemoteAddr = ip.String()
	}
	r.RequestURI = r.URL.RequestURI()
	return r, payload, nil
}

func scriptPath(urlPath string) (string, bool) {
	if strings.ContainsAny(urlPath, "\\\x00") {
		return "", false
	}
	clean := path.Clean("/" + urlPath)
	file := path.Join(RootDir, clean)
	if strings.HasSuffix(urlPath, "/") {
		for _, index := range []string{"index.asp", "default.asp"} {
			target := path.Join(file, index)
			if _, err := os.Stat(target); err == nil {
				return target, true
			}
		}
	}
	if !strings.EqualFold(path.Ext(file), ".asp") {
		return "", false
	}
	info, err := os.Stat(file)
	return file, err == nil && !info.IsDir()
}

func serve(w *output, r *http.Request, payload []byte) error {
	file, ok := scriptPath(r.URL.Path)
	if !ok {
		http.NotFound(w, r)
		return nil
	}
	if !axonvm.GetGlobalASA().IsLoaded() {
		if err := axonvm.GetGlobalASA().LoadAndCompile(RootDir, sharedApplication); err != nil {
			return err
		}
		// Application_OnStart must not fire Session_OnStart for a phantom visitor.
		bootstrap := axonvm.NewMockHost()
		bootstrap.SetApplication(sharedApplication)
		bootstrap.Server().SetRootDir(RootDir)
		defer bootstrap.Response().ReleaseBuffer()
		if err := axonvm.GetGlobalASA().ExecuteApplicationOnStart(bootstrap); err != nil {
			return err
		}
	}
	host := NewWebHost(w, r, payload)
	defer host.Response().ReleaseBuffer()
	// ASP ends a request's critical sections even on Response.End or errors.
	// There is only one active request in this Durable Object.
	defer func() {
		for sharedApplication.IsLocked() {
			sharedApplication.Unlock()
		}
	}()
	program, err := scripts.LoadOrCompileWithOptions(file, axonvm.ScriptCompileOptions{IncludeSiteRoot: RootDir})
	if err != nil {
		return fmt.Errorf("compile %s: %w", file, err)
	}
	vm := axonvm.NewVMFromCachedProgram(program)
	vm.SetHost(host)
	defer vm.Release()
	if err := vm.Run(); err != nil {
		return fmt.Errorf("execute %s: %w", file, err)
	}
	if err := host.PersistSession(); err != nil {
		return fmt.Errorf("persist session: %w", err)
	}
	host.Response().Flush()
	return nil
}

// The binding completes as a promise so Go may yield on virtual filesystem
// calls. The Durable Object serializes requests against its shared application.
func request(_ js.Value, args []js.Value) any {
	fn := js.FuncOf(func(_ js.Value, callbacks []js.Value) any {
		resolve, reject := callbacks[0], callbacks[1]
		go func() {
			defer func() {
				if v := recover(); v != nil {
					reject.Invoke(fmt.Sprint(v))
				}
			}()
			w := &output{header: make(http.Header)}
			r, payload, err := parseRequest(args[0])
			if err == nil {
				err = serve(w, r, payload)
			}
			if err != nil {
				reject.Invoke(err.Error())
				return
			}
			resolve.Invoke(w.response())
		}()
		return nil
	})
	defer fn.Release()
	return js.Global().Get("Promise").New(fn)
}

// The Node build passes a path to compile. The Worker passes a path plus
// trusted bytes from the private module to populate the in-memory cache.
func guestProgram(_ js.Value, args []js.Value) any {
	file := args[0].String()
	if len(args) == 2 {
		data := make([]byte, args[1].Get("byteLength").Int())
		js.CopyBytesToGo(data, args[1])
		if err := scripts.ImportGuestProgram(file, RootDir, data); err != nil {
			return err.Error()
		}
		return nil
	}
	program, err := scripts.LoadOrCompileWithOptions(file, axonvm.ScriptCompileOptions{IncludeSiteRoot: RootDir})
	if err != nil {
		return err.Error()
	}
	data, err := axonvm.ExportGuestProgram(program)
	if err != nil {
		return err.Error()
	}
	out := js.Global().Get("Uint8Array").New(len(data))
	js.CopyBytesToJS(out, data)
	return out
}

func main() {
	debug.SetMemoryLimit(62 << 20)
	asp.SetSessionStorageDir("/sessions")
	axonvm.SetInternalErrorLogEnabled(false)
	scripts.SetEngineConfig(ServerEngineMode, []string{".asp"}, ExecuteAsVBScriptExtensions, ExecuteAsJavaScriptExtensions)
	js.Global().Set("leadRequest", js.FuncOf(request))
	js.Global().Set("leadGuestProgram", js.FuncOf(guestProgram))
	js.Global().Set("leadInvalidate", js.FuncOf(func(_ js.Value, args []js.Value) any {
		scripts.Invalidate(args[0].String())
		return nil
	}))
	select {}
}
