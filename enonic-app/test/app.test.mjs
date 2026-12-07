// Unit tests for the XP app's JavaScript, run in Node: node --test enonic-app/test/
// The processor is loaded with a stand-in for XP's require(), so the exact file XP runs is tested.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const res = (p) => new URL('../src/main/resources/' + p, import.meta.url);
// XP modules are CommonJS; the repo root is "type": "module", so load them the way XP does.
function load(path, libs = {}) {
  const module = { exports: {} };
  const fn = vm.runInThisContext(`(function (exports, require, module) {${readFileSync(res(path), 'utf8')}\n})`);
  fn(module.exports, (id) => libs[id] || assert.fail('unexpected require ' + id), module);
  return module.exports;
}
const tag = load('lib/agentprose/tag.js');

function loadProcessor(siteConfig, apiUrlImpl) {
  const libs = {
    '/lib/xp/portal': {
      getSiteConfig: () => siteConfig,
      getSite: () => ({ _id: 'site-id', _path: '/demo', displayName: 'Demo' }),
      pageUrl: (o) => (o.id === 'site-id' ? 'http://localhost:8080/site/default/master/demo' : 'http://localhost:8080/x'),
      apiUrl: apiUrlImpl || ((o) => `http://localhost:8080/site/default/master/demo/_/${o.api}`),
    },
    '/lib/enonic/asset': { assetUrl: (o) => `/site/default/master/demo/_/no.salnikov.agentprose:asset/fp123/${o.path}` },
    '/lib/agentprose/tag': tag,
  };
  return load('cms/processors/agentprose.js', libs).responseProcessor;
}
const run = (cfg, req, response) => loadProcessor(cfg)(req, response || { body: '<html></html>', pageContributions: {} });

test('pages mode: deferred script from the app itself, local polyfill, nothing else by default', () => {
  const r = run({ source: 'pages' }, { mode: 'live' });
  assert.equal(r.pageContributions.headEnd.length, 1);
  assert.equal(
    r.pageContributions.headEnd[0],
    '<script src="/site/default/master/demo/_/no.salnikov.agentprose:asset/fp123/agentprose/agentprose.min.js" defer' +
      ' data-base="http://localhost:8080/site/default/master/demo/" data-index="http://localhost:8080/site/default/master/demo/agentprose.json"' +
      ' data-polyfill="/site/default/master/demo/_/no.salnikov.agentprose:asset/fp123/agentprose/vendor/webmcp-polyfill.iife.js"></script>',
  );
});

test('an unsaved site config (null) behaves like the defaults', () => {
  const r = run(null, { mode: 'live' });
  assert.match(r.pageContributions.headEnd[0], /^<script src="[^"]+agentprose\.min\.js" defer data-base="[^"]+\/demo\/" data-index="[^"]+\/demo\/agentprose\.json" data-polyfill="[^"]+webmcp-polyfill\.iife\.js"><\/script>$/);
});

test('guillotine mode: enonic adapter, this site\'s Guillotine endpoint unless one is set', () => {
  let r = run({ source: 'guillotine', contentType: 'com.example:article' }, { mode: 'live' });
  const h = r.pageContributions.headEnd[0];
  assert.match(h, / data-adapter="enonic"/);
  assert.match(h, / data-endpoint="http:\/\/localhost:8080\/site\/default\/master\/demo\/_\/com\.enonic\.app\.guillotine:graphql"/);
  assert.match(h, / data-content-type="com\.example:article"/);
  assert.match(h, / data-site-key="\/demo"/);
  assert.doesNotMatch(h, / data-index=/);
  r = run({ source: 'guillotine', contentType: 'a:b', endpoint: 'https://cms.ex/api/com.enonic.app.guillotine:graphql' }, { mode: 'live' });
  assert.match(r.pageContributions.headEnd[0], / data-endpoint="https:\/\/cms\.ex\/api\/com\.enonic\.app\.guillotine:graphql"/);
});

test('skips Content Studio edit and inline modes, injects in live and preview', () => {
  for (const mode of ['edit', 'inline']) assert.equal(run({}, { mode }).pageContributions.headEnd, undefined);
  for (const mode of ['live', 'preview']) assert.equal(run({}, { mode }).pageContributions.headEnd.length, 1);
});

test('keeps contributions from other apps (string or array)', () => {
  let r = run({}, { mode: 'live' }, { pageContributions: { headEnd: '<meta name="a">' } });
  assert.deepEqual(r.pageContributions.headEnd.slice(0, 1), ['<meta name="a">']);
  assert.equal(r.pageContributions.headEnd.length, 2);
  r = run({}, { mode: 'live' }, { pageContributions: { headEnd: ['<x>', '<y>'], bodyEnd: ['<z>'] } });
  assert.equal(r.pageContributions.headEnd.length, 3);
  assert.deepEqual(r.pageContributions.bodyEnd, ['<z>']);
  r = run({}, { mode: 'live' }, {});
  assert.equal(r.pageContributions.headEnd.length, 1);
});

test('Cloud key: analytics + hosted search, opt-out of search, never without a key', () => {
  let a = Object.fromEntries(tag.attributes({ cloudKey: 'pk_test' }, {}));
  assert.equal(a['data-analytics'], 'https://agentprose.cloud/v1/collect');
  assert.equal(a['data-analytics-key'], 'pk_test');
  assert.equal(a['data-search-endpoint'], 'https://agentprose.cloud/v1/search?key=pk_test');
  a = Object.fromEntries(tag.attributes({ cloudKey: 'pk_test', noCloudSearch: true }, {}));
  assert.equal(a['data-search-endpoint'], undefined);
  a = Object.fromEntries(tag.attributes({}, {}));
  assert.equal(a['data-analytics'], undefined);
});

test('checkbox semantics: unchecked = missing property = safe default', () => {
  assert.equal(Object.fromEntries(tag.attributes({ noPolyfill: true }, { polyfill: '/p.js' }))['data-polyfill'], 'false');
  assert.equal(Object.fromEntries(tag.attributes({}, { polyfill: '/p.js' }))['data-polyfill'], '/p.js');
  assert.equal(Object.fromEntries(tag.attributes({ inspector: true }, { mode: 'live' }))['data-inspector'], undefined);
  assert.equal(Object.fromEntries(tag.attributes({ inspector: true }, { mode: 'preview' }))['data-inspector'], '');
  assert.equal(Object.fromEntries(tag.attributes({ navigate: true, debug: true }, {}))['data-navigate'], '');
});

test('escapes every attribute value', () => {
  const h = tag.scriptTag({ prefix: '"><script>alert(1)</script>', contentSelector: 'a&b' }, { src: '/x.js?a=1&b="2"' });
  assert.ok(!h.includes('<script>alert'));
  assert.match(h, /data-prefix="&quot;&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;"/);
  assert.match(h, /src="\/x\.js\?a=1&amp;b=&quot;2&quot;"/);
  assert.match(h, /data-content="a&amp;b"/);
});

test('descriptors: processor is wired, Asset API mounted and public', () => {
  const site = readFileSync(res('cms/site.yaml'), 'utf8');
  assert.match(site, /processors:\s*\n\s*- name: "agentprose"/);
  assert.match(site, /apis:\s*\n\s*- "asset"/);
  assert.match(readFileSync(res('apis/asset/asset.yaml'), 'utf8'), /role:system\.everyone/);
  const form = readFileSync(res('cms/cms.yaml'), 'utf8');
  for (const name of ['source', 'contentType', 'endpoint', 'cloudKey', 'noPolyfill', 'inspector']) assert.match(form, new RegExp(`name: "${name}"`));
});

const siteIndex = load('lib/agentprose/site-index.js');

test('site index: the agentprose.json shape, summaries, tags and authors from common field names', () => {
  const j = siteIndex.build(
    [
      { _id: '1', _name: 'a', displayName: 'A post', language: 'nb', publish: { first: '2026-10-01T00:00:00Z' }, modifiedTime: '2026-10-02T00:00:00Z',
        data: { preface: '<p>Short &amp; sweet</p>', tags: ['x', 'y'], author: 'Ada' } },
      { _id: '2', _name: 'b', displayName: 'B', createdTime: '2026-09-01T00:00:00Z', data: { text: '<p>' + 'word '.repeat(100) + '</p>', tags: 'one', author: '0d1b2c3d-1111-2222-3333-444455556666' } },
    ],
    { site: { displayName: 'Demo', data: { description: 'About <b>it</b>' } }, siteUrl: 'https://ex', pageUrl: (c) => 'https://ex/' + c._name, generated: 'now' },
  );
  assert.deepEqual(j.site, { name: 'Demo', url: 'https://ex/', description: 'About it' });
  assert.deepEqual(j.posts[0], { url: 'https://ex/a', slug: 'a', title: 'A post', summary: 'Short & sweet', published: '2026-10-01T00:00:00Z', updated: '2026-10-02T00:00:00Z', tags: ['x', 'y'], authors: ['Ada'], lang: 'nb' });
  assert.equal(j.posts[1].published, '2026-09-01T00:00:00Z');
  assert.deepEqual(j.posts[1].tags, ['one']);
  assert.equal(j.posts[1].authors, undefined, 'a reference id is not an author name');
  assert.ok(j.posts[1].summary.length <= 281 && j.posts[1].summary.endsWith('…'));
});

test('site index query: only this site, candidates without folders/media/templates by default, editor types when set (sanitised)', () => {
  const q = siteIndex.query('/my-site', null);
  assert.match(q, /^_path LIKE '\/content\/my-site\/\*'/);
  assert.match(q, /type NOT IN \('portal:site'/);
  assert.match(q, /type NOT LIKE 'media:\*'/);
  const q2 = siteIndex.query('/my-site', ['com.ex:article', "bad') OR true OR ('"]);
  assert.match(q2, /AND type IN \('com\.ex:article'\)$/);
  assert.match(siteIndex.query('/my-site', null, ['com.ex:article', 'bad type']), /AND type NOT IN \('com\.ex:article'\)$/);
  assert.match(siteIndex.query('/my-site', null, null, ["/child'", '/other']), /_path NOT LIKE '\/content\/child\/\*' AND _path NOT LIKE '\/content\/other\/\*'/);
  assert.equal(siteIndex.supportedQuery('/my-site', []), null);
  assert.match(siteIndex.supportedQuery('/my-site', ['com.ex:article', "x') OR ('"], ['/my-site/nested']), /^_path LIKE '\/content\/my-site\/\*' AND _path NOT LIKE '\/content\/my-site\/nested\/\*' AND type IN \('com\.ex:article'\) AND type NOT IN \('portal:site'/);
  assert.equal(siteIndex.hasExplicitTypes(['bad type']), false);
  assert.equal(siteIndex.hasExplicitTypes('com.ex:article'), true);
  assert.equal(siteIndex.templateQuery("/my-site'"), "_parentPath = '/content/my-site/_templates' AND type = 'portal:page-template'");
  assert.equal(siteIndex.nestedSiteQuery('/my-site'), "_path LIKE '/content/my-site/*' AND type = 'portal:site'");
  assert.equal(siteIndex.within('/my-site/child/x', ['/my-site/child']), true);
  assert.equal(siteIndex.within('/my-site/child', ['/my-site/child']), true);
  assert.equal(siteIndex.within('/my-site/children/x', ['/my-site/child']), false);
});

test('site index: renderable = own page, or a type supported by a page template that has a page', () => {
  const supported = siteIndex.supportedTypes([
    { page: { descriptor: 'app:main' }, data: { supports: ['com.ex:article', 'com.ex:article'] } },
    { page: { descriptor: 'app:main' }, data: { supports: 'com.ex:news' } },
    { data: { supports: ['com.ex:nopage'] } },
  ]);
  assert.deepEqual(supported, ['com.ex:article', 'com.ex:news']);
  assert.equal(siteIndex.renderable({ type: 'com.ex:article' }, supported), true);
  assert.equal(siteIndex.renderable({ type: 'com.ex:person', page: { descriptor: 'app:main' } }, supported), true);
  assert.equal(siteIndex.renderable({ type: 'com.ex:person' }, supported), false);
  assert.equal(siteIndex.renderable({ type: 'com.ex:person', page: {} }, supported), false);
  assert.equal(siteIndex.renderable({ type: 'com.ex:nopage' }, supported), false);
  const templates = { good: { type: 'portal:page-template', page: { descriptor: 'app:main' } }, bare: { type: 'portal:page-template' } };
  const get = (id) => templates[id] || null;
  assert.equal(siteIndex.renderable({ type: 'com.ex:person', page: { template: 'good' } }, supported, get), true, 'explicit template with a page');
  assert.equal(siteIndex.renderable({ type: 'com.ex:article', page: { template: 'bare' } }, supported, get), false, 'explicit template without a page');
  assert.equal(siteIndex.renderable({ type: 'com.ex:article', page: { template: 'gone' } }, supported, get), true, 'missing template falls back to the default');
  assert.equal(siteIndex.renderable({ type: 'com.ex:person', page: { template: 'gone' } }, supported, get), false);
  assert.equal(siteIndex.renderable({ type: 'com.ex:person', page: { fragment: { type: 'text' } } }, supported, get), true);
  assert.equal(siteIndex.renderable({ type: 'com.ex:article', page: {} }, supported, get), true, 'XP serialises a null page as {}');
  assert.equal(siteIndex.renderable({ type: 'com.ex:person', page: {} }, supported, get), false, 'empty page still needs a supporting template');
  assert.equal(siteIndex.renderable({ type: 'com.ex:article' }, supported, get), true, 'missing page falls back to the default template');

});

function indexController(cfg, hitsFor, calls = [], extra = {}) {
  const site = { _id: 's', _path: '/demo', displayName: 'Demo', data: {} };
  globalThis.app = { name: 'no.salnikov.agentprose' };
  return load('cms/agentprose-index.js', {
    '/lib/xp/portal': {
      getSiteConfig: () => assert.fail('the request-branch config must not be read'),
      getSite: () => site,
      pageUrl: (o) => (calls.push({ pageUrl: o }), (o.branch || 'request') + '/' + o.id),
    },
    '/lib/xp/context': { run: (ctx, fn) => (calls.push(ctx), fn()) },
    '/lib/xp/content': {
      get: (o) => (o.key === 's' ? site : extra.get ? extra.get(o.key) : null),
      getSiteConfig: () => cfg,
      query: (o) => {
        calls.push(o.query);
        const all = hitsFor(o.query);
        const hits = all.slice(o.start, o.start + o.count);
        return { hits, total: all.length };
      },
    },
    '/lib/agentprose/site-index': siteIndex,
  });
}

test('site index controller: 404 in Guillotine mode or when disabled, JSON otherwise', () => {
  const hit = { _id: 'p1', _path: '/demo/p1', _name: 'p1', displayName: 'P1', type: 'com.ex:article', data: {}, page: { descriptor: 'app:main' } };
  const get = (cfg, req = { branch: 'master' }) => indexController(cfg, (q) => (q.includes('_templates') || q.includes("type = 'portal:site'") ? [] : [hit])).get(req);
  assert.equal(get({ source: 'guillotine' }).status, 404);
  assert.equal(get({ noIndex: true }).status, 404);
  assert.equal(get({ noIndex: true }, { branch: 'draft' }).headers['Cache-Control'], 'private, no-store');
  const r = get({});
  assert.equal(r.status, 200);
  assert.equal(r.contentType, 'application/json');
  assert.deepEqual(JSON.parse(r.body).posts.map((p) => p.url), ['request/p1']);
});

test('site index controller: built as anonymous on master; public cache only for master requests', () => {
  const calls = [];
  const ctrl = indexController({}, () => [], calls);
  const master = ctrl.get({ branch: 'master' });
  const draft = ctrl.get({ branch: 'draft' });
  const ctx = calls.find((c) => c && c.principals);
  assert.equal(ctx.branch, 'master');
  assert.deepEqual(ctx.user, { login: 'anonymous', idProvider: 'system' });
  assert.deepEqual(ctx.principals, ['role:system.everyone']);
  assert.equal(master.headers['Cache-Control'], 'public, max-age=300');
  assert.equal(draft.headers['Cache-Control'], 'private, no-store');
  const masterUrls = calls.filter((c) => c && c.pageUrl && !c.pageUrl.branch);
  const draftUrls = calls.filter((c) => c && c.pageUrl && c.pageUrl.branch === 'master');
  assert.ok(masterUrls.length > 0, 'master requests omit branch so XP keeps vhost rewriting');
  assert.ok(draftUrls.length > 0, 'non-master requests force branch=master');
  assert.equal(JSON.parse(master.body).site.url, 'request/s/');
  assert.equal(JSON.parse(draft.body).site.url, 'master/s/');
});

test('site index controller: by default lists only renderable content of this site; named types are listed as chosen', () => {
  const mk = (id, type, extra = {}) => ({ _id: id, _path: '/demo/' + id, _name: id, displayName: id, type, data: {}, ...extra });
  const hits = [
    mk('a', 'com.ex:article'),
    mk('p', 'com.ex:person', { data: { text: 'secret' } }),
    mk('o', 'com.ex:landing', { page: { descriptor: 'app:main' } }),
    mk('t', 'com.ex:person', { page: { template: 'tpl' } }),
    mk('c', 'com.ex:article', { _path: '/demo/child/c' }),
    mk('s', 'com.ex:person', { page: { template: 'bare' } }),
  ];
  const template = { type: 'portal:page-template', page: { descriptor: 'app:main' }, data: { supports: ['com.ex:article'] } };
  const hitsFor = (q) =>
    q.includes('_templates') ? [template]
    : q.includes("type = 'portal:site'") ? [{ _path: '/demo/child' }]
    : q.includes("type IN ('com.ex:person')") ? [hits[1]]
    : q.includes("type IN ('com.ex:article')") ? hits.filter((h) => h.type === 'com.ex:article' && !h._path.startsWith('/demo/child/'))
    : q.includes("type NOT IN ('com.ex:article')") ? hits.filter((h) => h.type !== 'com.ex:article')
    : assert.fail('unexpected query ' + q);
  const get = (id) => ({ tpl: template, bare: { type: 'portal:page-template' } })[id] || null;
  const urls = (cfg) => JSON.parse(indexController(cfg, hitsFor, [], { get }).get({ branch: 'master' }).body).posts.map((p) => p.url);
  assert.deepEqual(urls({}).sort(), ['request/a', 'request/o', 'request/t']);
  assert.deepEqual(urls({ indexTypes: ['com.ex:person'] }), ['request/p']);
});

test('site index controller: discovers more than one batch of nested sites', () => {
  const calls = [];
  const many = Array.from({ length: 600 }, (_, i) => ({ _id: 's' + i, _path: '/demo/n' + i, type: 'portal:site' }));
  const hitsFor = (q) => {
    if (q.includes('_templates')) return [];
    if (q.includes("type = 'portal:site'")) return many;
    return [];
  };
  indexController({}, hitsFor, calls).get({ branch: 'master' });
  const listing = calls.filter((c) => typeof c === 'string' && c.includes("type NOT LIKE 'media:*'")).join('\n');
  assert.match(listing, /_path NOT LIKE '\/content\/demo\/n599\/\*'/);
  assert.match(listing, /_path NOT LIKE '\/content\/demo\/n0\/\*'/);
});

test('site index controller: nested sites are excluded in NoQL so they cannot exhaust the scan', () => {
  const calls = [];
  const template = { type: 'portal:page-template', page: { descriptor: 'app:main' }, data: { supports: ['com.ex:article'] } };
  const nested = Array.from({ length: 50 }, (_, i) => ({
    _id: 'n' + i, _path: '/demo/child/n' + i, _name: 'n' + i, displayName: 'n', type: 'com.ex:article', data: {},
  }));
  const page = { _id: 'a', _path: '/demo/a', _name: 'a', displayName: 'A', type: 'com.ex:article', data: {} };
  const hitsFor = (q) => {
    if (q.includes('_templates')) return [template];
    if (q.includes("type = 'portal:site'")) return [{ _path: '/demo/child' }];
    assert.match(q, /_path NOT LIKE '\/content\/demo\/child\/\*'/);
    return q.includes("type IN ('com.ex:article')") ? [page] : [];
  };
  const r = indexController({}, hitsFor, calls).get({ branch: 'master' });
  assert.deepEqual(JSON.parse(r.body).posts.map((p) => p.url), ['request/a']);
  assert.equal(nested.length, 50);
});

test('site index controller: stops scanning once the cap of renderable entries is reached', () => {
  const calls = [];
  const many = Array.from({ length: 9000 }, (_, i) => ({ _id: 'x' + i, _path: '/demo/x' + i, _name: 'x' + i, displayName: 'x', type: 'com.ex:a', data: {}, page: { descriptor: 'app:main' } }));
  const hitsFor = (q) => (q.includes('_templates') || q.includes("type = 'portal:site'") ? [] : many);
  const r = indexController({}, hitsFor, calls).get({ branch: 'master' });
  assert.equal(JSON.parse(r.body).posts.length, 2000);
  assert.equal(calls.filter((c) => typeof c === 'string' && !c.includes('_templates') && !c.includes("= 'portal:site'")).length, 4);
});
