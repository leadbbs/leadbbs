"""Build a disposable SQLite database or BBSSetup.asp from the LeadBBS CI fixtures.

Understands the repository's MariaDB dump format, not arbitrary production dumps.
"""
import argparse
import re
import sqlite3
import sys
from contextlib import closing
from pathlib import Path


def create_table(db, name, definitions):
    columns = []
    indexes = []
    auto_key = None
    for line in definitions:
        part = line.strip().removesuffix(",")
        if part.startswith("`"):
            key, kind, attrs = part.split(" ", 2)
            if attrs.endswith("AUTO_INCREMENT"):
                columns.append(f"{key} INTEGER PRIMARY KEY AUTOINCREMENT")
                auto_key = key
                continue
            if re.fullmatch(r"(?:big|tiny)?int\(\d+\)", kind):
                kind = "INTEGER"
            elif re.fullmatch(r"varchar\(\d+\)|(?:medium|long)?text", kind):
                # Approximate *_general_ci for ASCII usernames and other identifiers.
                kind = "TEXT COLLATE NOCASE"
            else:
                raise ValueError(f"Unknown column type in {name}: {part}")
            attrs = re.sub(r"^(?:unsigned|CHARACTER SET \w+ COLLATE \w+) ", "", attrs)
            attrs = re.sub(r" COMMENT '[^']*'$", "", attrs)
            columns.append(f"{key} {kind} {attrs}")
        elif part.startswith("PRIMARY KEY"):
            if auto_key is None:
                columns.append(part)
            elif part != f"PRIMARY KEY ({auto_key})":
                raise ValueError(f"Unexpected auto key in {name}: {part}")
        else:
            index = re.fullmatch(r"(UNIQUE )?KEY `(\w+)` (\([^)]+\))(?: USING BTREE)?", part)
            if not index:
                raise ValueError(f"Unknown table definition in {name}: {part}")
            unique, label, fields = index.groups()
            # SQLite index names are database-wide, MySQL names are table-local.
            indexes.append(f"CREATE {unique or ''}INDEX `{name}_{label}` ON `{name}` {fields}")
    db.execute(f"CREATE TABLE `{name}` ({', '.join(columns)})")
    for statement in indexes:
        db.execute(statement)


ESCAPES = {"n": "\n", "r": "\r", "t": "\t", '"': '"', "'": "''", "\\": "\\"}


def unescape(sql):
    # The seed uses doubled apostrophes and MariaDB backslash escapes.
    return re.sub(r"\\(.)", lambda match: ESCAPES[match[1]], sql)


def seed(db, dump):
    db.create_function("regexp", 2, lambda pattern, s: bool(s and re.search(pattern, s)))
    db.create_function("regexp_replace", 3, lambda s, pattern, sub: re.sub(pattern, sub, s))
    lines = iter(dump.splitlines())
    for line in lines:
        if not line or line.startswith(("--", "/*", "SET ", "DROP ", "LOCK ", "UNLOCK ")):
            continue
        if table := re.fullmatch(r"CREATE TABLE `(\w+)` \(", line):
            body = []
            for line in lines:
                if line.startswith(") ENGINE="):
                    break
                body.append(line)
            else:
                raise ValueError(f"Incomplete table {table[1]}")
            create_table(db, table[1], body)
            if start := re.search(r"AUTO_INCREMENT=(\d+)", line):
                db.execute("INSERT INTO sqlite_sequence(name, seq) VALUES (?, ?)",
                           (table[1], int(start[1]) - 1))
        elif line.startswith("INSERT INTO "):
            # One tuple per line. Use execute, never executescript, for fixture data.
            for row in lines:
                if not row.startswith("(") or not row.endswith(("),", ");")):
                    raise ValueError("Unexpected INSERT row in " + line)
                db.execute(line + " " + unescape(row[:-1]))
                if row.endswith(";"):
                    break
            else:
                raise ValueError("Incomplete " + line)
        elif line.startswith(("DELETE FROM ", "UPDATE ", "ALTER TABLE ")):
            # Preserve the fixture's upload cleanup, user.remark and online ID offset.
            while not line.endswith(";"):
                line += " " + next(lines)
            if seq := re.fullmatch(r"ALTER TABLE (\w+) AUTO_INCREMENT = (\d+);", line):
                db.execute("UPDATE sqlite_sequence SET seq=? WHERE name=?",
                           (int(seq[2]) - 1, seq[1]))
            else:
                line = line.replace("longtext CHARACTER SET utf8 COLLATE utf8_general_ci "
                                    "AFTER `AnnounceNum2`", "TEXT COLLATE NOCASE")
                db.execute(unescape(line))
        else:
            raise ValueError(f"Unexpected fixture SQL: {line[:80]}")


    # The seed predates this installer migration (install/database/mysql.sql).
    # The board editor and extended board headings both read this column.
    if not db.execute("SELECT 1 FROM pragma_table_info('leadbbs_boards') "
                      "WHERE name='BoardIntro2' COLLATE NOCASE").fetchone():
        db.execute("ALTER TABLE leadbbs_boards ADD COLUMN BoardIntro2 TEXT COLLATE NOCASE")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", action="store_true", help="render an ASP fixture on stdout")
    parser.add_argument("source", type=Path, help="seed.sql, or BBSSetup.ci.asp with --config")
    parser.add_argument("target", help="new database path, or sqlite: connection string with --config")
    args = parser.parse_args()
    source = args.source.read_text(encoding="utf-8")
    if args.config:
        if not re.fullmatch(r'sqlite:[^"\r\n<>]+', args.target) or source.count("__CONNECTION_STRING__") != 1:
            parser.error("Expected a BBSSetup.ci.asp template and sqlite: connection string")
        sys.stdout.write(source.replace("__CONNECTION_STRING__", args.target))
        return

    with closing(sqlite3.connect(":memory:")) as db:
        with db:
            seed(db, source)
        target = Path(args.target)
        target.touch(exist_ok=False)
        with closing(sqlite3.connect(target)) as out:
            db.backup(out)


if __name__ == "__main__":
    main()
