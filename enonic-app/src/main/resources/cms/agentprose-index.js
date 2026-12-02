/*
 * Serves <site>/agentprose.json: the site's published pages as an agentprose index, so agents can
 * list and search the whole site. Mapped in cms/site.yaml. Off in Guillotine mode or when disabled.
 *
 * The index is always built as an anonymous visitor on the master branch, whoever asks and on
 * whichever branch the request runs: every caller gets the same answer, so a shared cache may keep it,
 * and drafts or content a visitor cannot read never reach it.
 */
var portal = require('/lib/xp/portal');
var content = require('/lib/xp/content');
var context = require('/lib/xp/context');
var index = require('/lib/agentprose/site-index');

var MAX = 2000;
var BATCH = 500;
var SCAN_LIMIT = 10000;

var ANONYMOUS = {
  branch: 'master',
  user: { login: 'anonymous', idProvider: 'system' },
  principals: ['role:system.everyone'],
};

function allHits(q, limit) {
  var hits = [];
  for (var start = 0; start < limit; start += BATCH) {
    var r = content.query({ start: start, count: BATCH, query: q, sort: 'publish.first DESC' });
    hits = hits.concat(r.hits);
    if (start + BATCH >= r.total) break;
  }
  return hits;
}

function publicIndex(siteId, siteUrl, pageUrl) {
  var site = content.get({ key: siteId });
  var cfg = site && content.getSiteConfig({ key: siteId, applicationKey: app.name });
  if (!site || !cfg) return null;
  if (cfg.source === 'guillotine' || cfg.noIndex === true || cfg.noIndex === 'true') return null;

  var hits;
  if (index.hasExplicitTypes(cfg.indexTypes)) {
    hits = allHits(index.query(site._path, cfg.indexTypes), MAX).slice(0, MAX);
  } else {
    var supported = index.supportedTypes(allHits(index.templateQuery(site._path), BATCH));
    hits = allHits(index.query(site._path, null), SCAN_LIMIT)
      .filter(function (c) {
        return index.renderable(c, supported);
      })
      .slice(0, MAX);
  }
  return index.build(hits, { site: site, siteUrl: siteUrl, pageUrl: pageUrl, generated: new Date().toISOString() });
}

exports.get = function (req) {
  var cfg = portal.getSiteConfig() || {};
  if (cfg.source === 'guillotine' || cfg.noIndex === true || cfg.noIndex === 'true') return { status: 404 };
  var site = portal.getSite();
  var siteUrl = portal.pageUrl({ id: site._id, type: 'absolute' });
  var body = context.run(ANONYMOUS, function () {
    return publicIndex(site._id, siteUrl, function (c) {
      return portal.pageUrl({ id: c._id, type: 'absolute' });
    });
  });
  if (!body) return { status: 404, headers: { 'Cache-Control': 'private, no-store' } };
  var master = req && req.branch === 'master';
  return {
    status: 200,
    contentType: 'application/json',
    headers: { 'Cache-Control': master ? 'public, max-age=300' : 'private, no-store', 'X-Robots-Tag': 'noindex' },
    body: JSON.stringify(body),
  };
};
