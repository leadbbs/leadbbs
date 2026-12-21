// Public post from https://leadbbs.net/mini/Default.asp?Action=a&b=100&id=2260955
// Keep the displayed local time and byline without importing a login or IP.
const id = 2260955;
const author = 'wool';
const posted = 20260730235153;
export const title = '非官方网站';
export const topic = '/a/a.asp?B=100&ID=' + id;
export const miniTopic = '/mini/Default.asp?Action=a&b=100&id=' + id;
const official = 'https://www.leadbbs.com/';
const linux = 'https://github.com/leadbbs/leadbbs';
export const topicLinks = [official, linux];

// Static, reviewed HTML for the original two paragraphs. The guest gateway
// strips scripts, including the client-side LeadBBS [P] and URL formatter.
const link = url => '<a href="' + url + '">' + url + '</a>';
const body = '官方网站：' + link(official) + ' （仅存论坛代码压缩包）、<br><br>' +
             '部署到Linux：' + link(linux) + ' （非官方，无维护，仅留作纪念）';

// Called in the same SQLite transaction as the initial guest fixture.
// Existing public objects have the v1 placeholder and skip initial seeding.
export function seedDemoTopic(sql) {
  const version = sql.exec('SELECT id FROM lead_version').one().id;
  if (version === 2) return;
  if (version !== 1) throw new Error('Unknown public database version');

  const post = sql.exec(`UPDATE leadbbs_announce
    SET ID=?, RootIDBak=?, RootMinID=?, RootMaxID=?, UserName=?, ndatetime=?, LastTime=?,
        Title=?, LastInfo=?, Content=?, HTMLFlag=1, Length=?, Hits=0
    WHERE ID=1 AND BoardID=100 AND ParentID=0 AND UserID=0 AND ChildNum=0
      AND Title='Welcome to LeadBBS' AND Content='This is a sample discussion.'
      AND (SELECT COUNT(*) FROM leadbbs_announce)=1 RETURNING ID`,
    id, id, id, id, author, posted, posted, title, title, body, body.length).toArray();
  if (post.length !== 1) throw new Error('Expected only the public guest placeholder');

  const board = sql.exec(`UPDATE leadbbs_boards
    SET LastWriter=?, LastWriteTime=?, LastAnnounceID=?, LastTopicName=?
    WHERE BoardID=100 AND LastAnnounceID=1 RETURNING BoardID`,
    author, posted, id, title).toArray();
  if (board.length !== 1) throw new Error('Unexpected public board');
  sql.exec('UPDATE lead_version SET id=2 WHERE id=1');
}
