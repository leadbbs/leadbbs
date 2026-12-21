"""Enable the v2.3.5 AxonASP file libraries for the Workers virtual filesystem."""

from pathlib import Path
import sys


def enable_vm_files(vm):
    # Only patch the local Workers build tree. The stock Wasm target replaces
    # these libraries with stubs because browsers do not supply an fs module.
    for name in ("scripting_filesystemobject", "adodb_stream", "g3fileuploader",
                 "g3image", "g3files"):
        paths = [f"lib_{name}.go", f"lib_{name}_disabled.go"]
        if name == "scripting_filesystemobject":
            paths.append(f"lib_{name}_platform_unix.go")
        for path in paths:
            source = vm / path
            tag, body = source.read_text().split("\n", 1)
            tag = tag.replace("!wasm && ", "").replace("wasm || ", "")
            if path == "lib_scripting_filesystemobject.go":
                # No mounted volume or OS disk statistics exist in workerd.
                body = body.replace('\n\t"github.com/shirou/gopsutil/v3/disk"', "")
                start = body.index("\tusage, err := disk.Usage(rootPath)")
                end = body.index("\n}", start)
                body = body[:start] + "\treturn nil" + body[end:]
            source.write_text(tag + "\n" + body)


def optimize_uploads(vm):
    # Every byte in a VB byte string is represented by U+0000..U+00FF.
    # The stock ADODB.Stream.Read uses a temporary []rune (4x payload).
    # Write the same characters straight into a correctly sized UTF-8 buffer.
    source = vm / "vm.go"
    body = source.read_text()
    start = body.index("\trunes := make([]rune, len(data))", body.index("func bytesToVBByteString"))
    end = body.index("\n}", start)
    body = body[:start] + """\tvar b strings.Builder
    size := len(data)
    for _, c := range data {
        size += int(c >> 7)
    }
    b.Grow(size)
    for _, c := range data {
        b.WriteRune(rune(c))
    }
    return b.String()""" + body[end:]
    # The uploader calls InStrB on the entire multipart body for each form
    # field. Keep one decoded search buffer per VM for this request only.
    body = body.replace("type VM struct {", """type VM struct {
    uploadText string
    uploadBytes []byte""")
    source.write_text(body)

    source = vm / "builtins_vbscript_compat.go"
    body = source.read_text().replace("func vbsCompatInStrB(_ *VM,", "func vbsCompatInStrB(vm *VM,")
    body = body.replace("bs1 := ansiBytes(args[s1Idx].String())", """input := args[s1Idx].String()
    var bs1 []byte
    if vm == nil || len(input) < 64*1024 {
        bs1 = ansiBytes(input)
    } else {
        if vm.uploadText != input {
            vm.uploadText = input
            vm.uploadBytes = ansiBytes(input)
        }
        bs1 = vm.uploadBytes
    }""")
    source.write_text(body)
    source = vm / "vm_pool.go"
    anchor = "func (vm *VM) resetForReuse() {"
    source.write_text(source.read_text().replace(anchor, anchor + '\n\tvm.uploadText = ""\n\tvm.uploadBytes = nil'))


if __name__ == "__main__":
    vm = Path(sys.argv[1]) / "axonvm"
    enable_vm_files(vm)
    optimize_uploads(vm)
