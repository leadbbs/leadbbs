// Mounted only by host/test.mjs. Exercise the complete ASP -> ADODB -> SQLite
// path, including registration-style inserts into a zero-row recordset and
// posting-style identity reads across two logical connections.
import assert from 'node:assert/strict';

export const files = {
  'ado.asp': `<%
Set con = Server.CreateObject("ADODB.Connection")
con.Open "sqlite:worker"
con.Execute "CREATE TABLE ado_test(id INTEGER PRIMARY KEY, name TEXT)"
Set rs = Server.CreateObject("ADODB.Recordset")
rs.Open "SELECT * FROM ado_test WHERE 1=0", con, 2, 2
rs.AddNew
rs("Name") = "O'Brien中文"
rs.Update
rs.Close
Set rs = con.Execute("SELECT @@IDENTITY AS id")
Response.Write rs(0) & "|"

Set other = Server.CreateObject("ADODB.Connection")
other.Open "sqlite:worker"
other.Execute "INSERT INTO ado_test(name) VALUES('Second')"
Set rs = con.Execute("SELECT last_insert_rowid() AS id")
Response.Write rs("id") & "|"
Set rs = other.Execute("SELECT last_insert_rowid() AS id")
Response.Write rs("id") & "|"
Set rs = con.Execute("SELECT name FROM ado_test WHERE id=?", Array(1))
Response.Write rs(0) & "|"
Set rs = con.Execute("SELECT * FROM ado_test WHERE id=1")
rs("Name") = "updated"
rs.Update
rs.Close
Set rs = con.Execute("SELECT name FROM ado_test ORDER BY id")
Response.Write rs(0) & "|"
rs.MoveNext
Response.Write rs("name") & "|"
Set rs = con.Execute("SELECT 11 AS ID, 22 AS id")
Response.Write rs(0) & "|" & rs(1) & "|" & rs("ID")
rs.Close
con.Execute "DROP TABLE ado_test"
con.Close
other.Close
%>`,
};

export async function test(mf) {
  const response = await mf.dispatchFetch('http://localhost/ado.asp');
  const body = await response.text();
  assert.equal(response.status, 200, body);
  assert.equal(body, "1|1|2|O'Brien中文|updated|Second|11|22|11");
}
