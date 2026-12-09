const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../page-bridge.js'), 'utf8');
const timelineSource = source.slice(
  source.indexOf('  function getTimelineGroupId('),
  source.indexOf('  async function requestTimeline(')
);
const fetchSource = source.slice(
  source.indexOf('  async function requestTimeline('),
  source.indexOf('  async function fetchComments(')
);

function harness({ href = 'https://weibo.com/', resources = [], timelineResponses = [] } = {}) {
  const requests = [];
  const window = {
    location: { origin: 'https://weibo.com', href },
    setTimeout,
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ statuses: [] }) })
  };
  const context = vm.createContext({
    URL,
    URLSearchParams,
    Date,
    Math,
    Promise,
    setTimeout,
    window,
    performance: {
      getEntriesByType: () => resources.map((name) => ({ name })),
      now: () => Date.now()
    },
    createWeiboRequestHeaders: () => ({}),
    nativeTimelineFetch: async (url) => {
      requests.push(new URL(url));
      const payload = timelineResponses.length
        ? timelineResponses.shift()
        : { statuses: [{ idstr: 'row-1' }], max_id: 0 };
      return { ok: true, status: 200, json: async () => payload };
    }
  });
  vm.runInContext(`
    const TIMELINE_ENDPOINT_WAIT_MS = 10;
    const OBSERVED_TIMELINE_WAIT_MS = 10;
    const officialTimelineByRoute = new Map();
    const officialTimelineByGroup = new Map();
    const observedTimelineEndpointByRoute = new Map();
    const observedTimelineEndpointByGroup = new Map();
    const urlFeedGroupIds = new Set();
    const discoveredTimelinePathnames = new Set();
    const failedTimelineEndpointSignatures = new Set();
    const recentAjaxPathnames = [];
    let latestObservedOfficialTimeline = null;
    ${timelineSource}
    ${fetchSource}
  `, context);
  return { context, requests };
}

const GROUP_GID = '110005621270805';
const groupTimeline = `https://weibo.com/ajax/feed/friendstimeline?list_id=${GROUP_GID}&fast_refresh=1&max_id=0`;
const rootInternalTimeline = 'https://weibo.com/ajax/feed/friendstimeline?fid=root-internal-1&fast_refresh=1&max_id=0';
const rootPlainTimeline = 'https://weibo.com/ajax/feed/friendstimeline?fast_refresh=1&max_id=0';
const rootGroupTimeline = 'https://weibo.com/ajax/feed/groupstimeline?fid=root-internal-2&fast_refresh=1&max_id=0';

test('root route never picks a template that belongs to a URL-level feed group', () => {
  const h = harness({ resources: [rootInternalTimeline, groupTimeline] });
  // 访问过分组页后，gid 进入 URL 级分组集合。
  h.context.getFeedRouteKey(`gid=${GROUP_GID}`);
  const endpoint = h.context.findObservedTimelineEndpoint({});
  assert.ok(endpoint, '应找到根路径模板');
  assert.notEqual(endpoint.searchParams.get('list_id'), GROUP_GID);
  assert.equal(endpoint.searchParams.get('fid'), 'root-internal-1');
});

test('root route rejects the group template when it is the only observed request', () => {
  const h = harness({ resources: [groupTimeline] });
  h.context.getFeedRouteKey(`gid=${GROUP_GID}`);
  assert.equal(h.context.findObservedTimelineEndpoint({}), null);
});

test('root route still accepts group-less friendstimeline templates', () => {
  const h = harness({ resources: [rootPlainTimeline] });
  h.context.getFeedRouteKey(`gid=${GROUP_GID}`);
  const endpoint = h.context.findObservedTimelineEndpoint({});
  assert.ok(endpoint);
  assert.equal(endpoint.searchParams.get('list_id'), null);
});

test('root route accepts groupstimeline templates that carry only internal fids', () => {
  const h = harness({ resources: [rootGroupTimeline] });
  h.context.getFeedRouteKey(`gid=${GROUP_GID}`);
  const endpoint = h.context.findObservedTimelineEndpoint({});
  assert.ok(endpoint);
  assert.equal(endpoint.searchParams.get('fid'), 'root-internal-2');
});

test('root fallback template strips every feed-group parameter', () => {
  const h = harness({ resources: [rootInternalTimeline, groupTimeline] });
  h.context.getFeedRouteKey(`gid=${GROUP_GID}`);
  const endpoint = h.context.findFallbackRootTimelineEndpoint();
  assert.ok(endpoint);
  assert.equal(endpoint.searchParams.get('list_id'), null);
  assert.equal(endpoint.searchParams.get('fid'), null);
  assert.equal(endpoint.searchParams.get('gid'), null);
  assert.equal(endpoint.searchParams.get('group_id'), null);
  assert.equal(endpoint.pathname, '/ajax/feed/friendstimeline');
  assert.equal(endpoint.searchParams.get('fast_refresh'), '1');
});

test('group routes keep matching their own group templates', () => {
  const h = harness({ resources: [rootPlainTimeline, groupTimeline] });
  h.context.getFeedRouteKey(`gid=${GROUP_GID}`);
  const endpoint = h.context.findObservedTimelineEndpoint({ list_id: GROUP_GID });
  assert.ok(endpoint);
  assert.equal(endpoint.searchParams.get('list_id'), GROUP_GID);
});

test('timeline endpoints are learned dynamically from statuses-shaped payloads', () => {
  const mixedTimeline = 'https://weibo.com/ajax/feed/mixtimeline?fast_refresh=1&max_id=0';
  const h = harness({ resources: [mixedTimeline] });
  h.context.getFeedRouteKey(`gid=${GROUP_GID}`);
  assert.equal(h.context.findObservedTimelineEndpoint({}), null);
  h.context.discoverTimelineEndpoint(new URL(mixedTimeline));
  const endpoint = h.context.findObservedTimelineEndpoint({});
  assert.ok(endpoint);
  assert.equal(endpoint.pathname, '/ajax/feed/mixtimeline');
});

test('non-timeline endpoints are never picked as templates', () => {
  const h = harness({ resources: ['https://weibo.com/ajax/statuses/buildComments?id=1&max_id=0'] });
  assert.equal(h.context.findObservedTimelineEndpoint({}), null);
});

test('failed endpoint signatures are skipped, including the stripped root fallback', () => {
  const h = harness({ resources: [groupTimeline] });
  h.context.getFeedRouteKey(`gid=${GROUP_GID}`);
  const first = h.context.findFallbackRootTimelineEndpoint();
  assert.ok(first);
  assert.equal(first.searchParams.get('list_id'), null);
  h.context.markTimelineEndpointFailed(first);
  assert.equal(h.context.findFallbackRootTimelineEndpoint(), null);
  assert.equal(h.context.findObservedTimelineEndpoint({}), null);
});

test('successful request endpoints are memorized as the route template', async () => {
  const h = harness();
  h.context.rememberSuccessfulTimelineEndpoint(new URL(rootInternalTimeline), '/?gid=');
  const endpoint = await h.context.getTimelineEndpoint({}, '/?gid=');
  assert.ok(endpoint);
  assert.equal(endpoint.searchParams.get('fid'), 'root-internal-1');
});

test('root first-page fetch runs end to end and strips group params from the fallback', async () => {
  const h = harness({ resources: [groupTimeline] });
  h.context.getFeedRouteKey(`gid=${GROUP_GID}`);
  const result = await h.context.fetchTimeline(
    { refresh: '4', count: '25', since_id: '0' },
    '/?gid=',
    Date.now()
  );
  assert.equal(result.ok, true);
  assert.equal(result.payload.statuses[0].idstr, 'row-1');
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].pathname, '/ajax/feed/friendstimeline');
  assert.equal(h.requests[0].searchParams.get('list_id'), null);
  assert.equal(h.requests[0].searchParams.get('gid'), null);
  assert.equal(h.requests[0].searchParams.get('fid'), null);
  assert.equal(h.requests[0].searchParams.get('group_id'), null);
});

test('pagination fetch does not reference first-page-only variables', async () => {
  const h = harness({ resources: [groupTimeline] });
  h.context.getFeedRouteKey(`gid=${GROUP_GID}`);
  const result = await h.context.fetchTimeline(
    { refresh: '4', count: '25', max_id: '123' },
    '/?gid=',
    Date.now()
  );
  assert.equal(result.ok, true);
  assert.equal(h.requests[0].searchParams.get('max_id'), '123');
});

test('fetchTimeline success is memorized for the route', async () => {
  const h = harness({ resources: [groupTimeline] });
  await h.context.fetchTimeline(
    { refresh: '4', count: '25', since_id: '0' },
    '/?gid=',
    Date.now()
  );
  const endpoint = await h.context.getTimelineEndpoint({}, '/?gid=');
  assert.ok(endpoint);
  assert.equal(endpoint.pathname, '/ajax/feed/friendstimeline');
});

test('latest observed timeline: root rejects URL-level group payloads but accepts internal-fid ones', () => {
  const h = harness();
  h.context.getFeedRouteKey(`gid=${GROUP_GID}`);
  const groupEndpoint = new URL(groupTimeline);
  const rootEndpoint = new URL(rootInternalTimeline);
  const now = Date.now();
  const payload = { statuses: [{ idstr: 's1' }], max_id: 0 };

  h.context.storeOfficialTimeline(groupEndpoint, { statuses: [{ idstr: 'group-post' }] }, `gid=${GROUP_GID}`);
  assert.equal(h.context.getFreshLatestObservedOfficialTimeline(now - 10, '/?gid=', ''), null);

  h.context.storeOfficialTimeline(rootEndpoint, payload, '/?gid=');
  assert.equal(h.context.getFreshLatestObservedOfficialTimeline(now - 10, '/?gid=', ''), payload);
});

test('latest observed timeline: group requests keep exact group matching', () => {
  const h = harness();
  h.context.getFeedRouteKey(`gid=${GROUP_GID}`);
  const payload = { statuses: [{ idstr: 's1' }], max_id: 0 };
  h.context.storeOfficialTimeline(new URL(groupTimeline), payload, `gid=${GROUP_GID}`);
  assert.equal(h.context.getFreshLatestObservedOfficialTimeline(Date.now() - 10, `gid=${GROUP_GID}`, GROUP_GID), payload);
  assert.equal(h.context.getFreshLatestObservedOfficialTimeline(Date.now() - 10, `gid=${GROUP_GID}`, 'other-group'), null);
});
