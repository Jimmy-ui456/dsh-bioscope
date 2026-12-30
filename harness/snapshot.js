import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { isValidPaper } from '../dist/core.js';
import { discoveryView } from '../dist/discovery.js';
import { parseEarlierPapers } from '../dist/earlier-papers.js';
import { translationCatalogItems } from '../dist/enrichment.js';
import { preparePublicArchive } from '../dist/public-archive.js';
import { snapshotTime } from '../dist/snapshot-coverage.js';
import { readerAsset, readerDataFiles } from '../scripts/reader-integrity.mjs';

// Only public, flat website assets. Never expose a filesystem path from a request.
const media = {
  js: 'text/javascript', css: 'text/css', html: 'text/html', svg: 'image/svg+xml',
  json: 'application/json', xml: 'application/rss+xml',
};
const publicName = /^[a-z0-9][a-z0-9._-]*\.(?:js|css|html|svg|json|xml)$/i;
const project = new URL('../', import.meta.url);

function parseJSON(bytes, name) {
  try { return JSON.parse(bytes.toString()); }
  catch { throw new Error(`无法读取 ${name}，请检查文件是否完整。`); }
}

function validateAssets(files, version) {
  const core = files.get('core.js')?.body.toString();
  if (!core?.includes(`export const APP_VERSION = '${version}'`)) throw new Error('项目版本与网页不一致，请先运行 npm run assets。');
  for (const name of ['index.html', 'app.js', 'styles.css', 'enrichment.css', 'icon.svg', 'feed.xml']) {
    if (!files.get(name)?.body.length) throw new Error(`项目缺少 ${name}。`);
  }
  for (const [name, file] of files) {
    if (!/\.(js|html)$/.test(name)) continue;
    const references = name.endsWith('.js')
      ? /(?:\bfrom\s+|\bimport\s*\(?\s*)['"]\.\/([\w.-]+\.js)(?:\?v=([^'"]+))?['"]/g
      : /(?:src|href)=["']\.\/([\w.-]+\.(?:js|css|svg))(?:\?v=([^'"]+))?['"]/g;
    for (const [, target, tag] of file.body.toString().matchAll(references)) {
      if (!files.has(target)) throw new Error(`${name} 引用的 ${target} 缺失。`);
      if (tag && tag !== version) throw new Error(`${target} 版本不一致，请先运行 npm run assets。`);
    }
  }
}

export const dataFiles = readerDataFiles;

export async function readSnapshot(root = project, data = null, bundle = null) {
  const dist = new URL('dist/', root);
  if (!(await lstat(dist)).isDirectory()) throw new Error('请使用 BioScope 项目内的插件目录。');
  const { version: installedVersion, name: packageName, bioscope } = parseJSON(await readFile(new URL('package.json', root)), 'package.json');
  const native = packageName === 'dsh-bioscope';
  const version = bundle?.version ?? (native ? bioscope?.readerVersion : installedVersion);
  const packaged = native || packageName === 'bioscope-harness-reader';
  if (data && (!dataFiles.every(name => typeof data[name] === 'string'))) throw new Error('公开数据不完整。');
  const { siteUrl } = parseJSON(await readFile(new URL('config/publication.json', root)), 'publication.json');
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version) || !/^https:\/\/[a-z0-9.-]+\/[\w./-]*$/i.test(siteUrl)) {
    throw new Error('请检查项目版本与公开站地址。');
  }
  let entries = (await readdir(dist, { withFileTypes: true }))
    .filter(entry => entry.isFile() && publicName.test(entry.name)).map(entry => entry.name).sort();
  if (bundle) {
    const names = Object.keys(bundle.files);
    if (!names.every(readerAsset)) throw new Error('阅读页面资源名称无效。');
    entries = entries.filter(name => !readerAsset(name)).concat(names).sort();
  }
  const json = new Map();
  const files = new Map(await Promise.all(entries.map(async name => {
    let body = bundle && readerAsset(name) ? Buffer.from(bundle.files[name])
      : data && dataFiles.includes(name) ? Buffer.from(data[name]) : await readFile(new URL(name, dist));
    if (bundle && /^translation-report(?:-[0-9-]+)?\.html$/.test(name)) {
      body = Buffer.from(body.toString().replace(/(href="\.\/[\w-]+\.css\?v=)[^"]+/g, (_, prefix) => prefix + version));
    }
    const ext = name.split('.').at(-1).toLowerCase();
    if (ext === 'json') {
      // Windows checkouts and GitHub Pages can serve the same JSON with
      // different line endings. Do not reset an open search for that alone.
      if (body.includes(13)) body = Buffer.from(body.toString().replaceAll('\r\n', '\n'));
      json.set(name, parseJSON(body, name));
    }
    if (name === 'index.html') {
      body = Buffer.from(body.toString().replace('<head>', `<head><meta name="bioscope-share-base" content="${siteUrl}">`));
    }
    const hash = createHash('sha256').update(body).digest('hex');
    return [name, { body, hash, type: media[ext] + '; charset=utf-8' }];
  })));
  validateAssets(files, version);
  const library = json.get('library.json');
  if (!snapshotTime(library?.fetchedAt) || !Array.isArray(library.papers) || !library.papers.length ||
      library.papers.length > 500 || !library.papers.every(isValidPaper) ||
      new Set(library.papers.map(p => p.id)).size !== library.papers.length) throw new Error('当前文献库未通过校验。');
  const archive = preparePublicArchive(json.get('public-reports.json'));
  const catalog = translationCatalogItems(json.get('translations.json'));
  const earlier = parseEarlierPapers(json.get('earlier-papers.json'));
  if (archive.status !== 'ok' || !catalog || !earlier || !discoveryView(json.get('discovery.json')) ||
      !Array.isArray(json.get('sample.json')?.papers)) throw new Error('日报、译文或补充数据未通过校验。');
  const digest = createHash('sha256');
  for (const [name, file] of files) digest.update(name).update('\0').update(file.hash);
  const meta = {
    ...(native ? { pluginVersion: installedVersion } : {}),
    version, revision: digest.digest('hex').slice(0, 24), siteUrl, packaged, fetchedAt: library.fetchedAt,
    requireReady: Boolean(bundle) || native || files.get('app.js').body.includes('bioscopeReady'),
    papers: library.papers.length, earlier: earlier.length, reports: archive.reports.length,
    latestIssue: archive.reports[0]?.date ?? null, assets: files.size,
  };
  return { files, meta, library, catalog, reports: archive.reports };
}

// A reader opening several modules must never receive a mixture of two builds.
// Retain the previous revision for open readers while a new one is loading.
export function snapshotStore(load = () => readSnapshot()) {
  let current, previous, pending, downloading;
  function refresh(online = false) {
    if (pending) {
      if (online && !downloading) return pending.then(() => refresh(true));
      return pending;
    }
    downloading = online;
    pending = load(online).then(next => {
      if (next.meta.revision !== current?.meta.revision) {
        previous = current;
        current = next;
      }
      return current;
    }).finally(() => { pending = null; });
    return pending;
  }
  return {
    refresh,
    find(revision) {
      return [current, previous].find(item => item && item.meta.revision === revision);
    },
  };
}
