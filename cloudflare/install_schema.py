"""Compile the stock LeadBBS MySQL installer to fresh Durable Object SQLite DDL.

This handles the checked-in install/database/mysql.sql format only. Fold its
ALTERs into CREATE TABLE before handing definitions to the shared SQLite
converter. In particular, SQLite cannot add an autoincrement primary key later.
"""
from contextlib import closing
from pathlib import Path
import re
import sqlite3

from sqlite import create_table

SOURCE = Path(__file__).resolve().parents[1] / 'install/database/mysql.sql'
# Only these tables contain factory defaults. No accounts, sessions or posts.
DEFAULTS = {'leadbbs_assort', 'leadbbs_boards', 'leadbbs_skin', 'leadbbs_setup', 'article_newsclass'}


def _definitions(table, body):
    # The only embedded commas in these definitions separate index columns.
    for part in re.split(r',\s*(?![^()]*\))', body.strip()):
        part = part.strip()
        if drop := re.fullmatch(r'DROP INDEX (`\w+`)', part):
            del table['KEY ' + drop[1]]
            continue
        part = part.removeprefix('ADD ')
        if part.startswith('PRIMARY KEY '):
            table['PRIMARY'] = part
            continue
        if index := re.fullmatch(r'(UNIQUE )?(?:KEY|INDEX) (`\w+`)(?: USING BTREE)? (\([^)]+\))(?: USING BTREE)?', part):
            key = 'KEY ' + index[2]
            table[key] = (index[1] or '') + key + ' ' + index[3]
            continue

        column = re.fullmatch(r'(MODIFY COLUMN |COLUMN )?(`\w+`)\s+(\w+(?:\(\d+\))?)(.*)', part)
        if not column:
            raise ValueError('Unknown installer definition: ' + part)
        operation, name, kind, attrs = column.groups()
        if (operation == 'MODIFY COLUMN ') != (name in table):
            raise ValueError('Unexpected installer column: ' + part)
        # All ADD COLUMN migrations append to the current end of the table.
        if operation == 'COLUMN ':
            previous = [key for key in table if key.startswith('`')][-1]
            if not attrs.endswith(' AFTER ' + previous):
                raise ValueError('Unexpected installer column order: ' + part)
        attrs = re.sub(r' (?:FIRST|AFTER `\w+`)$', '', attrs)
        attrs = re.sub(r'^ CHARACTER SET (?:utf8|ascii)(?: COLLATE utf8_general_ci)?', '', attrs)
        if kind in ('bigint', 'int', 'tinyint'):
            kind += '(20)'  # create_table accepts dump-style integer display widths
        table[name] = name + ' ' + kind + (attrs or ' NULL')


def _compile(source, db):
    tables = {}
    statements = []
    source = re.sub(r'/\*.*?\*/|--[^\n]*', '', source, flags=re.S)
    for sql in source.split(';'):
        sql = sql.strip()
        if not sql or sql == 'SET FOREIGN_KEY_CHECKS=0':
            continue
        if create := re.fullmatch(r'CREATE TABLE (?:IF NOT EXISTS )?`(\w+)` \((.*)\)(?: ENGINE=InnoDB [^;]+)?', sql, re.S):
            name = create[1].lower()
            if name in tables:
                raise ValueError('Duplicate table ' + name)
            # The original dump's AUTO_INCREMENT offsets describe an old site.
            # Empty tables should allocate from 1, including the first admin.
            tables[name] = {}
            _definitions(tables[name], create[2])
        elif alter := re.fullmatch(r'ALTER TABLE `(\w+)`\s+(.*)', sql, re.S):
            _definitions(tables[alter[1].lower()], alter[2])
        elif row := re.fullmatch(r'INSERT INTO `(\w+)` VALUES (\(.*\)) ON DUPLICATE KEY update .*', sql):
            name = row[1]
            if name not in DEFAULTS:
                raise ValueError('Unexpected installer data in ' + name)
            # The board and article class rows predate later ADD COLUMNs.
            names = ','.join(key for key in tables[name] if key.startswith('`'))
            statements.append(f'INSERT INTO `{name}` ({names}) VALUES {row[2]}')
        elif sql.startswith(('CREATE INDEX ', 'update leadbbs_announce set ')):
            statements.append(sql)
        else:
            raise ValueError('Unsupported installer SQL: ' + sql[:100])

    for name, table in tables.items():
        columns_first = sorted(table, key=lambda key: not key.startswith("`"))
        create_table(db, name, (table[key] for key in columns_first))
    for statement in statements:
        db.execute(statement)


def schema():
    """Return individual statements for a single transaction on a fresh object."""
    with closing(sqlite3.connect(':memory:')) as db:
        _compile(SOURCE.read_text(encoding='utf-8'), db)
        # SQLite records the correct sequences itself when inserting defaults.
        return [sql for sql in db.iterdump() if sql.startswith(('CREATE ', 'INSERT ')) and 'sqlite_sequence' not in sql]
