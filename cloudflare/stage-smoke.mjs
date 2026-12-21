// Share the same guest-only checks between workerd and the private deployment.
// Keep errors independent of request URLs, credentials and response contents.
export async function smoke(fetcher, token) {
  const results = [];
  async function check(name, path, authenticated = true, expected = 200, method = 'GET') {
    const start = performance.now();
    let response, bytes;
    try {
      response = await fetcher(path, {
        method, redirect: 'manual',
        headers: authenticated ? {Authorization: 'Bearer ' + token} : {}
      });
      bytes = await response.arrayBuffer();
    } catch {
      throw new Error(name + ' request failed');
    }
    if (response.status !== expected) {
      throw new Error(name + ' returned HTTP ' + response.status + ', expected ' + expected);
    }
    if (expected === 404) return;
    if (path.endsWith('.gif')) {
      const signature = new TextDecoder().decode(bytes.slice(0, 6));
      if (!/^GIF8[79]a$/.test(signature)) throw new Error(name + ' did not return a GIF');
      return;
    }
    if (path.includes('.asp')) {
      const memory = Number(response.headers.get('X-Wasm-Bytes'));
      if (!Number.isSafeInteger(memory) || memory <= 0) {
        throw new Error(name + ' has no valid Wasm memory measurement');
      }
      results.push({ name, memory, elapsed: Math.round(performance.now() - start) });
    }
    return new TextDecoder().decode(bytes);
  }

  await check('Anonymous board list', '/Boards.asp', false, 404);
  await check('Anonymous asset', '/images/blank.gif', false, 404);
  await check('Test helper', '/test/browser/helpers/q.asp', true, 404);
  await check('Admin area', '/manage/default.asp', true, 404);
  await check('Posting', '/a/a.asp?B=100&ID=1', true, 404, 'POST');
  await check('Authenticated asset', '/images/blank.gif');

  const boards = await check('Board list', '/Boards.asp');
  if (!/href=["'][^"']*b\/b\.asp\?b=100(?:&|["'])/i.test(boards)) {
    throw new Error('Board list is missing the sample board');
  }
  const board = await check('Board', '/b/b.asp?B=100');
  const topic = await check('Topic', '/a/a.asp?B=100&ID=1');
  const title = /Welcome(?:\s|&nbsp;)+to(?:\s|&nbsp;)+LeadBBS/;
  if (!title.test(board)) throw new Error('Board is missing the sample title');
  if (!title.test(topic)) throw new Error('Topic is missing the sample title');
  if (!topic.includes('This is a sample discussion.')) {
    throw new Error('Topic is missing the sample body');
  }

  console.log('Private staging checks passed.');
  return results;
}
