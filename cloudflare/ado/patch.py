"""Generate a js/wasm variant of AxonASP Server v2.3.5's ADODB implementation.

Usage: python3 patch.py <unpacked-axonasp-directory>
Keep the native driver untouched. Use the original ADO row, field, parameter,
schema and writeback logic, removing Windows COM and native database imports.
"""
from hashlib import sha256
from pathlib import Path
import re
import shutil
import sys


def worker_ado(source):
    # This transformation relies on the exact block structure of v2.3.5.
    if sha256(source.encode()).hexdigest() != "188c2dd9c40e06c6349d9b9054b390ba1a2c0bc9916c8e84cb710daf1bef0c74":
        raise ValueError("Unexpected lib_adodb.go. Review ADODB changes before updating AxonASP.")
    source = source.replace("//go:build !wasm", "//go:build js && wasm", 1)
    source = source[:source.index("// Access/OLE specific implementation")]
    for start, end in [
        ('\t_ "github.com/denisenkom/go-mssqldb"', '\n)'),
        ("var (\n\tadodbPlatformArchitectureOnce", "// adodbConnection stores"),
        ('\tif runtime.GOOS == "windows"', "\tvm.adodbApplyConnectionMetadata"),
        ("\t// Windows OLE/Access check", "\tdriver, dsn :="),
        ("// adodbConnectionOpenSchemaOLE", "func (vm *VM) adodbConnectionClose"),
        ("func (vm *VM) ensureCOMRequestThread", "func (vm *VM) adodbConnectionExecute"),
        ("// adodbResolveOLERecordsetOpenOptions", "// adodbRecordsetRebuildColumnIndex"),
        ("// adodbOLEVariantArg", "// adodbRecordsetLoadCurrentSQLResultSet"),
        ("// adodbRecordsetIsLiveOLE", "func (vm *VM) dispatchADODBFieldPropertySet"),
        ("// adodbOLEReadIdentity", "// --- Helpers ---"),
        ("\tcase ole.VARIANT:", "\tcase int32:"),
        ("// adodbApplyPlatformAccessProvider", "// adodbParseConnectionInteger"),
    ]:
        left = source.index(start)
        source = source[:left] + source[source.index(end, left):]

    # OLE-only branches in the otherwise platform-independent methods. Each
    # closing brace is indented at the same level as its opening if statement.
    source = re.sub(
        r"^(\t+)if (?:vm\.adodbRecordsetIsLiveOLE\(|conn\.oleConnection|rs\.oleRecordset)"
        r"[^\n]+\{\n.*?^\1\}\n", "", source, flags=re.M | re.S,
    )
    # The Durable Object controls the journal mode and locking policy.
    source = re.sub(r'^\t+(?:"runtime"|"sync"|oleConnection\s|oleRecordset\s|_, _ = db.Exec\("PRAGMA ).*\n',
                    '', source, flags=re.M)
    return source


def patch(vm):
    source = worker_ado((vm / "lib_adodb.go").read_text())
    stub = vm / "lib_adodb_disabled.go"
    disabled = stub.read_text()
    # Keep AxonASP's existing no-op COM lifecycle methods for non-Windows.
    source += disabled[disabled.index("func (vm *VM) ensureCOMRequestThread"):]
    (vm / "lib_adodb_worker_wasm.go").write_text(source)
    stub.write_text(disabled.replace("//go:build wasm ||", "//go:build (wasm && !js) ||", 1))
    shutil.copyfile(Path(__file__).with_name("driver_wasm.go"), vm / "worker_sqlite_wasm.go")


if __name__ == "__main__":
    patch(Path(sys.argv[1]) / "axonvm")
