// A few sequential, unauthenticated guest requests from the same runner.
// Include the first request separately. Timings include network and transfer.
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
const topic = '/a/a.asp?B=100&ID=2260955';
const [demo, reference] = process.argv.slice(2);
const tag = process.env.DEMO_TAG;
// The previous Worker can still return HTTP 200 during rollout. Poll only
// a static asset so this check cannot warm the Durable Object or AxonASP.
if (tag) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(new URL('/board.css', demo), {
      method:'HEAD', redirect:'manual', signal:AbortSignal.timeout(5000)
    }).catch(() => null);
    if (response?.ok && response.headers.get('X-Forum-Version') === tag) break;
    if (attempt >= 24) throw new Error('The new demo release did not reach the runner.');
    await sleep(3000);
  }
}
const routes = [['Forum', '/'], ['Board', '/b/b.asp?B=100'], ['Topic', topic]];
if (reference) routes.unshift(['Reference', reference]);
for (const [name, path] of routes) {
  const times = [], durations = [];
  let footer, first;
  try {
    let stale = 0;
    while (times.length < 4) {
      const start = performance.now();
      const response = await fetch(new URL(path, demo), {signal:AbortSignal.timeout(20000)});
      const body = await response.text();
      if (!response.ok) throw new Error('HTTP ' + response.status);
      if (tag && name !== 'Reference' && response.headers.get('X-Forum-Version') !== tag) {
        // A rollout can advance on the asset request before the HTML path.
        // Measure only responses tagged with this deployment.
        if (++stale > 6) throw new Error('Unexpected demo version during measurement');
        await sleep(2500);
        continue;
      }
      times.push(Math.round(performance.now() - start));
      if (times.length === 1) first = response.headers.get('X-ASP-Program');
      footer = body.match(/Page created in [\d.,]+ seconds (?:with|width) \d+ quer(?:y|ies)\./i)?.[0];
      const ms = response.headers.get('Server-Timing')?.match(/forum;dur=([\d.]+)/)?.[1];
      if (ms) durations.push(ms);
    }
    console.log('::notice::' + name + ' first ' + times[0] + ' ms, next three ' + times.slice(1).join('/') +
      ' ms, median ' + times.slice(1).sort((a,b) => a-b)[1] + ' ms. ' +
      (first === 'precompiled' ? 'Loaded bytecode. ' : '') + (footer || 'No ASP timer.') +
      (durations.length ? ' Object ' + durations.join('/') + ' ms.' : ''));
  } catch (err) {
    console.log('::warning::' + name + ' ' + err.message.replace(/[^\w ]/g, ''));
    if (name !== 'Reference') process.exitCode = 1;
  }
}
