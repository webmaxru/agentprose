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

function find(q, accept, max, scanLimit) {
  var out = [];
  for (var start = 0; start < scanLimit && out.length < max; start += BATCH) {
    var r = content.query({ start: start, count: BATCH, query: q, sort: 'publish.first DESC' });
    for (var i = 0; i < r.hits.length && out.length < max; i++) {
      if (!accept || accept(r.hits[i])) out.push(r.hits[i]);
    }
    if (start + BATCH >= r.total) break;
  }
  return out;
}

function templateLookup() {
  var seen = {};
  return function (id) {
    if (!(id in seen)) {
      try {
        seen[id] = content.get({ key: id });
      } catch (e) {
        seen[id] = null;
      }
    }
    return seen[id];
  };
}

/** pageUrl opts: omit branch on master so XP keeps vhost rewriting; force master only off master. */
function pageUrlParams(id, forceMasterBranch) {
  var o = { id: id, type: 'absolute' };
  if (forceMasterBranch) o.branch = 'master';
  return o;
}

function publicIndex(siteId, forceMasterBranch) {
  var site = content.get({ key: siteId });
  var cfg = site && content.getSiteConfig({ key: siteId, applicationKey: app.name });
  if (!site || !cfg) return null;
  if (cfg.source === 'guillotine' || cfg.noIndex === true || cfg.noIndex === 'true') return null;

  var hits;
  if (index.hasExplicitTypes(cfg.indexTypes)) {
    hits = find(index.query(site._path, cfg.indexTypes), null, MAX, MAX);
  } else {
    var supported = index.supportedTypes(find(index.templateQuery(site._path), null, BATCH, BATCH));
    // Up to SCAN_LIMIT nested sites (not one BATCH): omitted children would leak into the parent index.
    var nested = find(index.nestedSiteQuery(site._path), null, SCAN_LIMIT, SCAN_LIMIT).map(function (n) {
      return n._path;
    });
    var getTemplate = templateLookup();
    var accept = function (c) {
      return !index.within(c._path, nested) && index.renderable(c, supported, getTemplate);
    };
    // Nested sites are excluded in NoQL so they cannot exhaust the scan. Template-supported types
    // first, then the rest, so data content cannot crowd pages out.
    var sq = index.supportedQuery(site._path, supported, nested);
    hits = sq ? find(sq, accept, MAX, SCAN_LIMIT) : [];
    if (hits.length < MAX) {
      hits = hits.concat(find(index.query(site._path, null, supported, nested), accept, MAX - hits.length, SCAN_LIMIT));
    }
  }
  return index.build(hits, {
    site: site,
    siteUrl: portal.pageUrl(pageUrlParams(site._id, forceMasterBranch)),
    pageUrl: function (c) {
      return portal.pageUrl(pageUrlParams(c._id, forceMasterBranch));
    },
    generated: new Date().toISOString(),
  });
}

exports.get = function (req) {
  var site = portal.getSite();
  var master = !req || req.branch === 'master';
  var body =
    site &&
    context.run(ANONYMOUS, function () {
      return publicIndex(site._id, !master);
    });
  if (!body) return { status: 404, headers: { 'Cache-Control': 'private, no-store' } };
  return {
    status: 200,
    contentType: 'application/json',
    headers: { 'Cache-Control': master ? 'public, max-age=300' : 'private, no-store', 'X-Robots-Tag': 'noindex' },
    body: JSON.stringify(body),
  };
};
