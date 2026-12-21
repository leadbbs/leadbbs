"""Build a guest-only sample forum in the temporary SQLite database used for staging."""


def stage_seed(db):
    """Call after sqlite.seed(), before serializing the staging database with iterdump()."""
    # Only the anonymous build database may be reset. Never touch a local forum,
    # an attached database, or a deployed Durable Object.
    databases = [(row[1], row[2]) for row in db.execute("PRAGMA database_list")]
    if databases != [("main", "")]:
        raise ValueError("Staging seed requires a fresh in-memory SQLite database")

    tables = [name for name, in db.execute(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'"
    )]
    sequences = dict(db.execute("SELECT name,seq FROM sqlite_sequence"))

    # Drop all fixture rows, including cached ASP configuration, message bodies,
    # theme markup, CMS articles, and any tables added to the fixture in future.
    # Keep the schema, indexes and existing high-water marks for generated IDs.
    for table in tables:
        db.execute('DELETE FROM "' + table.replace('"', '""') + '"')

    db.execute("INSERT INTO leadbbs_siteinfo (Version) VALUES ('LeadBBS 9.2')")
    db.execute("INSERT INTO leadbbs_assort (AssortID,AssortName) VALUES (100,'公开论坛')")
    db.execute("""
        INSERT INTO leadbbs_boards
            (BoardID,BoardAssort,BoardName,BoardIntro,BoardHead,BoardBottom,
             ParentBoardStr,BoardLevel,LastWriter,LastWriteTime,LastAnnounceID,LastTopicName,
             TopicNum,AnnounceNum,TopicNum_All,AnnounceNum_All,AllMinRootID,AllMaxRootID)
        VALUES (100,100,'综合讨论','','','','100',1,'Guest',20250101000000,1,
                'Welcome to LeadBBS',1,1,1,1,1,1)
    """)
    db.execute("""
        INSERT INTO leadbbs_announce
            (ID,BoardID,RootID,RootIDBak,RootMinID,RootMaxID,Layer,TopicSortID,
             UserID,UserName,ndatetime,LastTime,Title,Content,Length)
        VALUES (1,100,1,1,1,1,0,0,0,'Guest',20250101000000,20250101000000,
                'Welcome to LeadBBS','This is a sample discussion.',28)
    """)
    # Default style 1002 is referenced by BBSSetup.ci.asp. No stored HTML.
    db.execute("""
        INSERT INTO leadbbs_skin
            (StyleID,ScreenWidth,DisplayTopicLength,ShowBottomSure,SiteHeadString,
             SiteBottomString,TableHeadString,TableBottomString,SmallTableHead,SmallTableBottom)
        VALUES (1002,'2014',80,1,'','','','','','')
    """)
    # Keep only the release number and the six public configuration switches.
    # In particular, RID 1051 includes a snapshot of the installed BBSSetup.asp.
    db.execute("""
        INSERT INTO leadbbs_setup (ID,RID,ValueStr,ClassNum,saveData)
        VALUES (72,1002,'20140422004',0,'内部版本号')
    """)
    db.executemany("""
        INSERT INTO leadbbs_setup (ID,RID,ValueStr,ClassNum,saveData)
        VALUES (?,1004,?,?,'')
    """, [(75 + i, "1" if i == 0 else "0", i) for i in range(6)])

    expected = {"leadbbs_siteinfo": 1, "leadbbs_assort": 1, "leadbbs_boards": 1, "leadbbs_announce": 1,
                "leadbbs_skin": 1, "leadbbs_setup": 7}
    for table in tables:
        count, = db.execute('SELECT count(*) FROM "' + table.replace('"', '""') + '"').fetchone()
        if count != expected.get(table, 0):
            raise ValueError(f"Unexpected staging row count in {table}: {count}")
    if dict(db.execute("SELECT name,seq FROM sqlite_sequence")) != sequences:
        raise ValueError("Staging seed changed the fixture's ID sequences")
