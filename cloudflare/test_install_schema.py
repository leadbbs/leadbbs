"""Run with python3 -m unittest discover -s cloudflare from the repository root."""
import sqlite3
import unittest

from install_schema import schema


class InstallSchemaTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.addCleanup(self.db.close)
        self.db.execute('BEGIN')
        for sql in schema():
            self.db.execute(sql)

    def test_initial_contents(self):
        tables = [name for name, in self.db.execute(
            "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'")]
        self.assertEqual(len(tables), 40)
        counts = {name: self.db.execute(f'SELECT count(*) FROM "{name}"').fetchone()[0]
                  for name in tables}
        self.assertEqual({name: count for name, count in counts.items() if count}, {
            'article_newsclass': 1, 'leadbbs_assort': 1, 'leadbbs_boards': 2,
            'leadbbs_setup': 1, 'leadbbs_skin': 4})
        self.assertEqual(self.db.execute(
            'SELECT BoardID, BoardName FROM leadbbs_boards ORDER BY BoardID').fetchall(),
            [(100, 'Default Forum'), (444, 'Recycle')])
        self.assertEqual(self.db.execute('SELECT RID, ValueStr FROM leadbbs_setup').fetchall(),
                         [(1002, '20140422004')])
        self.assertEqual(self.db.execute('SELECT classname, classname_side FROM article_newsclass').fetchall(),
                         [('公告', '')])
        self.assertEqual(self.db.execute('SELECT name, seq FROM sqlite_sequence ORDER BY name').fetchall(),
                         [('article_newsclass', 1), ('leadbbs_setup', 72)])

    def test_installer_alterations(self):
        self.assertEqual(self.db.execute(
            "SELECT count(*) FROM sqlite_schema WHERE type='index'").fetchone(), (133,))
        self.assertEqual(self.db.execute(
            "SELECT name FROM pragma_index_info('leadbbs_applogin_IX_LeadBBS_AppLogin_UserID') "
            "ORDER BY seqno").fetchall(), [('UserID',), ('appType',)])
        self.db.execute('INSERT INTO leadbbs_applogin DEFAULT VALUES')
        self.assertEqual(self.db.execute(
            'SELECT Token, ExpiresTime, Retention1 FROM leadbbs_applogin').fetchone(), ('', 0, ''))
        self.db.execute('INSERT INTO leadbbs_plug_card DEFAULT VALUES')
        self.assertEqual(self.db.execute('SELECT * FROM leadbbs_plug_card').fetchone(), (1, 0, 0, 0, 0))
        self.assertEqual(self.db.execute('SELECT BoardIntro2 FROM leadbbs_boards').fetchone(), (None,))
        self.db.execute("INSERT INTO leadbbs_user (username) VALUES ('Installer')")
        self.assertEqual(self.db.execute(
            "SELECT ID, remark FROM leadbbs_user WHERE UserName='installer'").fetchone(), (1, None))

    def test_caller_controls_transaction(self):
        self.db.rollback()
        self.assertEqual(self.db.execute('SELECT count(*) FROM sqlite_schema').fetchone(), (0,))


if __name__ == '__main__':
    unittest.main()
