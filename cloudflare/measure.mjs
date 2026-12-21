// A few sequential, unauthenticated guest requests from the same runner.
// Include the first request separately. Timings include network and transfer.
import { performance } from 'node:perf_hooks';
const [demo, reference] = process.argv.slice(2);
const routes = [['Forum', '/'], ['Board', '/b/b.asp?B=100'], ['Topic', '/a/a.asp?B=100&ID=1']];
if (reference) routes.unshift(['Reference', reference]);
for (const [name, path] of routes) {
  const times = [];
  let footer, server, first;
  try {
    for (let i = 0; i < 4; i++) {
      const start = performance.now();
      const response = await fetch(new URL(path, demo), {signal:AbortSignal.timeout(20000)});
      const body = await response.text();
      if (!response.ok) throw new Error('HTTP ' + response.status);
      times.push(Math.round(performance.now() - start));
      if (!i) first = response.headers.get('X-ASP-Program');
      footer = body.match(/Page created in [\d.,]+ seconds (?:with|width) \d+ quer(?:y|ies)\./i)?.[0];
      server = response.headers.get('Server-Timing')?.match(/forum;dur=[\d.]+/)?.[0];
    }
    console.log('::notice::' + name + ' first ' + times[0] + ' ms, next three ' + times.slice(1).join('/') +
      ' ms, median ' + times.slice(1).sort((a,b) => a-b)[1] + ' ms. ' +
      (first === 'precompiled' ? 'Loaded bytecode. ' : '') + (footer || 'No ASP timer.') + (server ? ' ' + server : ''));
  } catch (err) {
    console.log('::warning::' + name + ' ' + err.message.replace(/[^\w ]/g, ''));
    if (name !== 'Reference') process.exitCode = 1;
  }
}
