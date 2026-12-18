'use strict';
/**
 * Build-time WordPress sync. Pulls published posts from the headless WordPress
 * backend (WP REST API, /wp-json/wp/v2/posts) and writes them into
 * content/blog-wp/*.md in the same frontmatter shape as content/blog/*.md, with
 * `format: "html"` so scripts/build-blog.js uses the WordPress HTML body as-is.
 *
 * Safety rules (the Netlify build must never break because WordPress is down):
 *   - If the API is unreachable or returns an error, this script logs a warning
 *     and exits 0. The existing Markdown posts still build; WordPress posts are
 *     simply absent from that build.
 *   - Only after a fully successful fetch does it replace content/blog-wp/, so a
 *     post unpublished in WordPress disappears on the next build.
 *
 * Zero dependencies: uses Node's built-in fetch (Node 18+).
 *
 * Env:
 *   WP_API_BASE  optional, defaults to the Hostinger backend below
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'content', 'blog-wp');
// Slugs that must never appear on the site (test/placeholder posts still in WordPress).
const EXCLUDE = new Set(['hello-world', 'abcdefgg']);
const WP_BASE = (process.env.WP_API_BASE || 'https://zippy-azure-sandpiper-89.hostingersite.com').replace(/\/$/, '');
const PER_PAGE = 100;
const MAX_PAGES = 20;

function decodeEntities(s) {
  return String(s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#8217;|&rsquo;/g, '\u2019')
    .replace(/&#8216;|&lsquo;/g, '\u2018')
    .replace(/&#8220;|&ldquo;/g, '\u201C')
    .replace(/&#8221;|&rdquo;/g, '\u201D')
    .replace(/&#8211;|&ndash;/g, '\u2013')
    .replace(/&#8212;|&mdash;/g, '\u2014')
    .replace(/&nbsp;/g, ' ');
}

function stripTags(html) {
  return decodeEntities(String(html || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

// YAML double-quoted scalars are a superset of JSON string escapes, so
// JSON.stringify gives a safe value for any title, excerpt or tag.
const yaml = v => JSON.stringify(v == null ? '' : String(v));

async function fetchPage(page) {
  const url = `${WP_BASE}/wp-json/wp/v2/posts?status=publish&per_page=${PER_PAGE}&page=${page}&_embed=1&orderby=date&order=desc`;
  const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  const totalPages = Number(res.headers.get('x-wp-totalpages') || '1');
  return { posts: await res.json(), totalPages };
}

function toMarkdownFile(post) {
  const embedded = post._embedded || {};
  const terms = (embedded['wp:term'] || []).flat();
  const categories = terms.filter(t => t.taxonomy === 'category').map(t => decodeEntities(t.name));
  const tags = terms.filter(t => t.taxonomy === 'post_tag').map(t => decodeEntities(t.name));
  const media = (embedded['wp:featuredmedia'] || [])[0] || {};
  const author = (embedded.author || [])[0] || {};
  const title = decodeEntities(stripTags(post.title && post.title.rendered));
  const description = stripTags(post.excerpt && post.excerpt.rendered).slice(0, 300);
  const slug = post.slug;
  const date = (post.date || '').slice(0, 10);
  const updated = (post.modified || '').slice(0, 10);

  const fm = [
    '---',
    `title: ${yaml(title)}`,
    `slug: ${yaml(slug)}`,
    `description: ${yaml(description)}`,
    `image: ${yaml(media.source_url || '')}`,
    `imageAlt: ${yaml(decodeEntities(media.alt_text || title))}`,
    `category: ${yaml(categories[0] || 'Digital Marketing')}`,
    `tags: ${JSON.stringify(tags)}`,
    `author: ${yaml(decodeEntities(author.name || 'Suhail Rashid Bhat'))}`,
    `authorTitle: ${yaml('Performance Marketing & AI Manager')}`,
    `date: ${yaml(date)}`,
    `updated: ${yaml(updated !== date ? updated : '')}`,
    `seoTitle: ${yaml(title)}`,
    `metaDescription: ${yaml(description)}`,
    `ogImage: ${yaml(media.source_url || '')}`,
    `format: "html"`,
    `status: "published"`,
    '---',
    '',
  ].join('\n');

  const body = (post.content && post.content.rendered) || '';
  return { file: `${slug}.md`, text: fm + body + '\n' };
}

async function main() {
  let all = [];
  let page = 1;
  let totalPages = 1;
  try {
    do {
      const r = await fetchPage(page);
      all = all.concat(r.posts);
      totalPages = r.totalPages;
      page++;
    } while (page <= totalPages && page <= MAX_PAGES);
  } catch (err) {
    console.warn(`[wordpress-sync] skipped: ${err.message}. Building with Markdown posts only.`);
    return;
  }

  const files = all.filter(p => p && p.slug && !EXCLUDE.has(p.slug)).map(toMarkdownFile);

  // Only replace the folder after a successful fetch, so a bad response can't wipe posts.
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const f of files) fs.writeFileSync(path.join(OUT_DIR, f.file), f.text, 'utf8');
  console.log(`[wordpress-sync] wrote ${files.length} published post(s) from ${WP_BASE}`);
}

main().catch(err => {
  // Last-resort guard: never fail the Netlify build because of this sync.
  console.warn(`[wordpress-sync] unexpected error, continuing: ${err.message}`);
});
