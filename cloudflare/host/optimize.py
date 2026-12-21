"""Speed up two hot paths in the disposable AxonASP Server 2.3.5 build."""
import sys
from pathlib import Path


def replace_once(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f"unexpected AxonASP source for {old}")
    return text.replace(old, new)


vm = Path(sys.argv[1]) / "axonvm"

# The dead-branch pass used to rescan the bytecode prefix for each jump.
# Remember its last non-NOP instruction during the existing forward walk.
# When the pass skips a dead body it has just filled that span with NOPs,
# so the jump itself remains the previous non-NOP instruction.
optimizer = vm / "compiler_optimizer.go"
source = optimizer.read_text()
start = source.index("func (c *Compiler) optimizeDeadConditionalJumpPass() bool {")
end = source.index("func isCompileTimeFalseValue", start)
body = replace_once(source[start:end], "changed := false", "changed := false\n\tprevious := -1")
body = replace_once(body, "\t\tif op != OpJumpIfFalse {", """\t\tcondStart := previous
\t\tif op != OpNop {
\t\t\tprevious = ip
\t\t}
\t\tif op != OpJumpIfFalse {""")
body = replace_once(body, """\t\tcondStart := findPreviousInstructionStart(c.bytecode, ip)
\t\tfor condStart >= 0 && OpCode(c.bytecode[condStart]) == OpNop {
\t\t\tcondStart = findPreviousInstructionStart(c.bytecode, condStart)
\t\t}
""", "")
optimizer.write_text(source[:start] + body + source[end:])

# LeadBBS formats many numeric timestamps on every topic list. These three
# layouts already precede all locale-dependent numeric layouts in AxonASP.
# Unambiguous matches can bypass the 18 weekday/month-name parsers.
locale = vm / "locale_format.go"
source = replace_once(locale.read_text(), "\ttext = rewriteJScriptTimezones(text)", """
\tconst numeric = "2006-01-02 15:04:05"
\tswitch len(text) {
\tcase len("2006-01-02"), len("2006-01-02 15:04"), len(numeric):
\t\tif text[4] == '-' && text[7] == '-' {
\t\t\tif parsed, err := time.ParseInLocation(numeric[:len(text)], text, location); err == nil {
\t\t\t\treturn parsed
\t\t\t}
\t\t}
\t}
\ttext = rewriteJScriptTimezones(text)""")
locale.write_text(source)
