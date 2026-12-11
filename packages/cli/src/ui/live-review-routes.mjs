// The /api/live-review* routes: the list, the Auto mode settings, the page's data, a question, Stop and Start over. The answer itself streams as the SSE event
// `live-review` ({ key, epoch, entries, busy, costUsd? }), sent by live-review.mjs. Server-wide: registered next to
// /api/usage in projects.mjs. Node 20+, no dependencies.
import { sendJson } from './http.mjs';
import { parseTarget } from './live-review.mjs';

const query = (url) =>
  parseTarget({
    repoId: url.searchParams.get('repoId'),
    slug: url.searchParams.get('slug'),
    chatId: url.searchParams.get('chatId'),
  });

const asBody = (body) => (body && typeof body === 'object' && !Array.isArray(body) ? body : {});

// review: createLiveReview(app). auto: createAutoReview(...), which owns the Auto mode settings.
export function liveReviewRoutes(review, auto) {
  return [
    {
      method: 'GET',
      path: '/api/live-review/list',
      handler: () => review.list(),
    },
    {
      method: 'GET',
      path: '/api/live-review/settings',
      handler: () => auto.settings.get(),
    },
    {
      method: 'PUT',
      path: '/api/live-review/settings',
      handler: ({ body }) => auto.settings.put(body),
    },
    {
      method: 'GET',
      path: '/api/live-review',
      handler: ({ url }) => review.overview(query(url)),
    },
    {
      method: 'POST',
      path: '/api/live-review/message',
      handler: async ({ res, body }) => {
        const b = asBody(body);
        const target = parseTarget(b);
        sendJson(res, 202, await review.ask(target, b.text, b.model));
      },
    },
    {
      method: 'POST',
      path: '/api/live-review/stop',
      handler: ({ body }) => {
        review.stop(parseTarget(asBody(body)));
        return {};
      },
    },
    {
      method: 'DELETE',
      path: '/api/live-review',
      handler: ({ url }) => {
        review.reset(query(url));
        return {};
      },
    },
  ];
}
