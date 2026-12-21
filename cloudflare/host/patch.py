"""Install the Workers entry point into a disposable AxonASP source tree."""
import sys
from pathlib import Path

root = Path(sys.argv[1])
source = (root / "server/web_host.go").read_text()
main = Path(__file__).with_name("main.go").read_text()

# Reuse AxonASP Server's complete HTTP environment. Keep the upstream license
# and put both pieces in the one file selected by its js/wasm build command.
def replace_once(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f"unexpected AxonASP source for {old}")
    return text.replace(old, new)


# Avoid pooling several complete VMs per URL in the memory-limited isolate.
source = replace_once(source, "axonvm.AcquireVMFromCachedProgram(program)",
                      "axonvm.NewVMFromCachedProgram(program)")
source = replace_once(source, 'axonvm.NewScriptCache(axonvm.BytecodeCacheMemoryOnly, "", 64)',
                      "scripts")

# The Workers host already owns an immutable payload copied out of JS.
# Give the ASP request its slice directly instead of growing a second copy
# via io.ReadAll and cloning that copy again in ensureBodyLoaded.
source = replace_once(source, '\n\t"io"', '')
source = replace_once(source, 'r *http.Request) *WebHost {',
                      'r *http.Request, body []byte) *WebHost {')
start = source.index("// 2. Lazy body")
end = source.index("// 3. Cookies", start)
source = source[:start] + 'host.request.SetBody(body)\n\n\t' + source[end:]
request = root / "axonvm/asp/request.go"
request.write_text(replace_once(request.read_text(),
                                'r.bodyBytes = make([]byte, len(body))\n\tcopy(r.bodyBytes, body)',
                                'r.bodyBytes = body'))

# Persist before returning to the host. Sessions are read from private storage
# on each request so a cold start can recover them, and abandoned sessions
# disappear immediately. No per-visitor entries stay in the native registry.
start = source.index("// PersistSession commits")
end = source.index("// buildAggregateHeader", start)
source = source[:start] + source[end:]
source = replace_once(source, "asp.GetOrCreateSession(sessionID)", "loadSession(sessionID)")
source = replace_once(source, "fallback := asp.NewSession()\n\t\treturn fallback, true",
                      'panic(fmt.Errorf("load session: %w", err))')

# Import each package once, retaining the package declaration in web_host.go.
prefix, code = main.split("\n)\n", 1)
for line in prefix.split("import (\n", 1)[1].splitlines():
    if line.strip() and line not in source:
        source = replace_once(source, "import (\n", "import (\n" + line + "\n")
(root / "wasm/main.go").write_text("//go:build js && wasm\n\n" + source + code)

# Use the server-side VBScript builtins (including bounds-aware ReDim).
# The browser build calls alert, confirm and prompt, absent from Workers.
vm = root / "axonvm"
native = (vm / "builtins.go").read_text()
(vm / "builtins_wasm.go").write_text(replace_once(native, "//go:build !wasm", "//go:build js && wasm"))


# Match the virtual filesystem: INCLUDE references and admin writes often
# use different capitalization for the same filename.
cache = vm / "script_cache.go"
cache.write_text(replace_once(cache.read_text(), 'if runtime.GOOS == "windows" {',
                              'if runtime.GOOS == "windows" || runtime.GOOS == "js" {'))

# OpCallMember writes each VM's dispatch IDs into its bytecode. A shared
# backing slice can turn Server.MapPath into Server.CreateObject (or Lock
# into Unlock) on another request that takes a different branch.
cache.write_text(replace_once(cache.read_text(),
    "vm := NewVM(program.Bytecode, program.Constants, program.GlobalCount)",
    "vm := NewVM(append([]byte(nil), program.Bytecode...), program.Constants, program.GlobalCount)"))

# Expose the engine's internal binary cache to the read-only guest build.
(vm / 'lead_guest_wasm.go').write_bytes(Path(__file__).with_name('programs.go').read_bytes())
