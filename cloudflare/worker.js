import { ForumBase, routeForum } from './forum.js';
import bundle from './.build/private.bin';
import fixture from './.build/seed.json';

export class Forum extends ForumBase {
  constructor(ctx, env) {
    super(ctx, env, bundle, fixture);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // The local suite uses fixture accounts and privileged ASP helpers.
    if (!env.LOCAL_FIXTURE || !['127.0.0.1', 'localhost'].includes(url.hostname)) {
      return new Response(null, {status: 403});
    }
    return routeForum(request, env, '127.0.0.1');
  }
};
