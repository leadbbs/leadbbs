import { seedDemoTopic, title } from './demo-topic.js';

// The Worker authenticates the owner. Fill the legacy ASP fields with
// independent, per-object opaque values that never enter the bundled seed.
function opaqueValue() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

// Called inside the Durable Object's storage.transactionSync. Each .one()
// requires exactly one matching row, so a mismatched migration rolls back.
export function seedOwner(sql) {
  const version = sql.exec('SELECT id FROM lead_version').one().id;
  if (version === 3) {
    sql.exec(`SELECT ID FROM leadbbs_user WHERE ID=1 AND UserName='wool' COLLATE BINARY
      AND (SELECT COUNT(*) FROM leadbbs_user)=1`).one();
    return;
  }
  if (version !== 1 && version !== 2) throw new Error('Unknown owner database version');
  seedDemoTopic(sql);

  const { posted } = sql.exec(`UPDATE leadbbs_announce SET UserID=1
    WHERE ID=2260955 AND BoardID=100 AND ParentID=0 AND RootIDBak=ID
      AND UserID=0 AND UserName='wool' COLLATE BINARY AND Title=?
      AND (SELECT COUNT(*) FROM leadbbs_announce)=1
    RETURNING ndatetime AS posted`, title).one();

  // Match the counters for a single top-level post in a/a2.asp. Supervisor
  // privileges come from the ASP configuration, not a UserLimit bit.
  sql.exec(`INSERT INTO leadbbs_user
      (ID, UserName, Pass, Answer, UserLimit, ApplyTime, LastDoingTime, LastWriteTime,
       AnnounceNum, AnnounceNum2, AnnounceTopic, LastAnnounceID, Points)
    SELECT 1, 'wool', ?, ?, 0, ?, ?, ?, 1, 1, 1, 2260955, 2
    WHERE NOT EXISTS (SELECT 1 FROM leadbbs_user)
    RETURNING ID`, opaqueValue(), opaqueValue(), posted, posted, posted).one();
  sql.exec('UPDATE leadbbs_siteinfo SET UserCount=1 WHERE UserCount=0 RETURNING UserCount').one();
  sql.exec('UPDATE lead_version SET id=3 WHERE id=2 RETURNING id').one();
}
