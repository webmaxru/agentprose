/*
 * Builds the agentprose.json site index (the format the agentprose CLI writes) from XP content.
 * Pure: XP calls it from the mapping controller, Node tests call it directly (ES5, CommonJS).
 * With it, list_posts / search_posts / get_post cover the whole site in "rendered pages" mode,
 * even on sites with no sitemap.xml or feed.
 */
var SKIP_TYPES = ['portal:site', 'portal:fragment', 'portal:page-template', 'portal:template-folder', 'base:folder', 'base:shortcut', 'base:unstructured'];
var SUMMARY_FIELDS = ['preface', 'description', 'summary', 'intro', 'ingress', 'lead', 'excerpt', 'text', 'body'];
var TAG_FIELDS = ['tags', 'keywords', 'categories'];
var AUTHOR_FIELDS = ['author', 'authors', 'byline'];

function text(v) {
  return String(v || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function first(data, fields) {
  for (var i = 0; i < fields.length; i++) {
    var v = data && data[fields[i]];
    if (typeof v === 'string' && text(v)) return v;
  }
  return '';
}

function strings(data, fields) {
  for (var i = 0; i < fields.length; i++) {
    var v = data && data[fields[i]];
    if (v === undefined || v === null) continue;
    var list = [].concat(v).filter(function (x) {
      // Plain strings only: references (content ids) are not names.
      return typeof x === 'string' && x && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
    });
    if (list.length) return list;
  }
  return [];
}

function cut(s, n) {
  s = text(s);
  if (s.length <= n) return s;
  var c = s.slice(0, n);
  var sp = c.lastIndexOf(' ');
  return (sp > n * 0.6 ? c.slice(0, sp) : c) + '…';
}

function sanitisedTypes(types) {
  return [].concat(types || []).filter(function (t) {
    return typeof t === 'string' && /^[\w.-]+:[\w.-]+$/.test(t);
  });
}

/** True when the editor chose the content types to list; false means "everything that has a page". */
function hasExplicitTypes(types) {
  return sanitisedTypes(types).length > 0;
}

function contentPath(sitePath) {
  return String(sitePath || '').replace(/'/g, '');
}

/** The NoQL query for the page templates of one site (XP resolves templates in the site's own _templates folder). */
function templateQuery(sitePath) {
  return "_parentPath = '/content" + contentPath(sitePath) + "/_templates' AND type = 'portal:page-template'";
}

/** The NoQL query for the sites nested under one site. */
function nestedSiteQuery(sitePath) {
  return "_path LIKE '/content" + contentPath(sitePath) + "/*' AND type = 'portal:site'";
}

/** True when path is one of the roots or below one of them. */
function within(path, roots) {
  for (var i = 0; i < (roots || []).length; i++) {
    if (path === roots[i] || String(path).indexOf(roots[i] + '/') === 0) return true;
  }
  return false;
}

/** The content types the site's page templates render: [type] from every template that has a page. */
function supportedTypes(templates) {
  var out = [];
  for (var i = 0; i < (templates || []).length; i++) {
    var t = templates[i];
    if (!t || !t.page || !t.page.descriptor) continue;
    var supports = (t.data && t.data.supports) || [];
    [].concat(supports).forEach(function (s) {
      if (typeof s === 'string' && s && out.indexOf(s) < 0) out.push(s);
    });
  }
  return out;
}

/**
 * True when the content resolves to a page, the way XP's page resolver does: a fragment page, its own
 * page descriptor, an explicitly selected page template (getTemplate(id) -> content or null; a missing
 * one falls back to the default), or else a page template of the site that supports its type.
 */
function renderable(c, supported, getTemplate) {
  if (!c) return false;
  var page = c.page;
  if (page) {
    if (page.fragment) return true;
    if (page.descriptor) return true;
    if (page.template) {
      if (getTemplate) {
        var t = getTemplate(page.template);
        // Explicit template found: XP renders it only when it has a page. Missing template: fall back to the default.
        if (t && t.type === 'portal:page-template') return !!(t.page && t.page.descriptor);
      }
      return (supported || []).indexOf(c.type) >= 0;
    }
    // Page present but neither fragment, descriptor nor template: XP cannot render it.
    return false;
  }
  return (supported || []).indexOf(c.type) >= 0;
}

function quoted(list) {
  return list.map(function (t) { return "'" + t + "'"; }).join(', ');
}

function baseQuery(sitePath) {
  return "_path LIKE '/content" + contentPath(sitePath) + "/*'";
}

/** Exclude content under nested sites so their nodes cannot consume the scan budget. */
function outsideNested(nestedPaths) {
  var out = '';
  for (var i = 0; i < (nestedPaths || []).length; i++) {
    var p = contentPath(nestedPaths[i]);
    if (p) out += " AND _path NOT LIKE '/content" + p + "/*'";
  }
  return out;
}

var NOT_SKIPPED = ' AND type NOT IN (' + quoted(SKIP_TYPES) + ") AND type NOT LIKE 'media:*'";

/**
 * The NoQL query for one site's indexable content. With editor-chosen types: those types. Without: a
 * broad candidate set (no folders, media or templates; minus the types in `exclude`) from which the
 * caller keeps what renders (renderable()). nestedPaths are excluded in NoQL.
 */
function query(sitePath, types, exclude, nestedPaths) {
  var q = baseQuery(sitePath) + outsideNested(nestedPaths);
  var only = sanitisedTypes(types);
  if (only.length) return q + ' AND type IN (' + quoted(only) + ')';
  q += NOT_SKIPPED;
  var out = sanitisedTypes(exclude);
  if (out.length) q += ' AND type NOT IN (' + quoted(out) + ')';
  return q;
}

/** The NoQL query for the content of the types the site's page templates support, or null for none. */
function supportedQuery(sitePath, supported, nestedPaths) {
  var only = sanitisedTypes(supported);
  if (!only.length) return null;
  return baseQuery(sitePath) + outsideNested(nestedPaths) + ' AND type IN (' + quoted(only) + ')' + NOT_SKIPPED;
}

/**
 * @param {Array} hits     content items (content.query().hits)
 * @param {object} o       { site: {displayName, data}, pageUrl: function(content) -> absolute URL, siteUrl, generated }
 */
function build(hits, o) {
  var posts = [];
  for (var i = 0; i < (hits || []).length; i++) {
    var c = hits[i];
    var d = c.data || {};
    var p = { url: o.pageUrl(c), slug: c._name, title: c.displayName };
    var summary = cut(first(d, SUMMARY_FIELDS), 280);
    if (summary) p.summary = summary;
    var published = (c.publish && (c.publish.first || c.publish.from)) || c.createdTime;
    if (published) p.published = published;
    if (c.modifiedTime) p.updated = c.modifiedTime;
    var tags = strings(d, TAG_FIELDS);
    if (tags.length) p.tags = tags;
    var authors = strings(d, AUTHOR_FIELDS);
    if (authors.length) p.authors = authors;
    if (c.language) p.lang = c.language;
    posts.push(p);
  }
  var site = { name: o.site && o.site.displayName, url: o.siteUrl ? String(o.siteUrl).replace(/\/*$/, '/') : undefined };
  var description = o.site && o.site.data && text(o.site.data.description);
  if (description) site.description = description;
  return { version: 1, generator: 'agentprose Enonic XP app', generated: o.generated, site: site, posts: posts };
}

exports.query = query;
exports.supportedQuery = supportedQuery;
exports.templateQuery = templateQuery;
exports.nestedSiteQuery = nestedSiteQuery;
exports.within = within;
exports.supportedTypes = supportedTypes;
exports.renderable = renderable;
exports.hasExplicitTypes = hasExplicitTypes;
exports.build = build;
exports.text = text;
