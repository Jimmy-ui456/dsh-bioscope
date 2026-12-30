import * as paperFields from '../dist/core.js';
import { readingSearchResults, titleAbstractFields } from '../dist/reader.js';
import { withBioAITopic } from '../dist/bio-ai.js';
import * as catalogFiles from '../dist/library-catalog.js';
import { parseEarlierPapers, indexEarlierPapers } from '../dist/earlier-papers.js';
import { catalogCrossref, catalogHistoryView } from '../dist/catalog-supplement.js';
import { discoveryView } from '../dist/discovery.js';
import { crossrefSupplementView } from '../dist/crossref-supplement.js';

const { catalogCitation, catalogIndex, catalogRanking, catalogSearch, decodeCatalog, decodeBylines, needsBylines, readablePapers } = catalogFiles;
const { isRetracted, validPublicationDate, publicationNotice } = paperFields;
// The host reads the fixed, local bibliography shipped with this copy.
// A website update can refresh the signed reader and daily data, but must
// never import executable code or request data from a conversation.
import { lstat, readFile } from 'node:fs/promises';
import { volumeLibrary } from '../dist/catalog-volumes.js';
import installedVolumes from '../dist/catalog-volume-info.js';

const book = volumeLibrary(installedVolumes);
const sizes = new Map(installedVolumes.blocks.flatMap(b =>
  [b.entries, b.authors].map(part => [part.hash + '.bin', part.bytes])));
let bookTask, nameTask;
async function localBlock(url) {
  const file = url.pathname.split('/').at(-1);
  if (!/^[0-9a-f]{64}\.bin$/.test(file) || !sizes.has(file)) throw Error('未知题录分卷');
  const source = new URL('../dist/volumes/' + file, import.meta.url);
  const stat = await lstat(source);
  if (!stat.isFile() || stat.size !== sizes.get(file)) throw Error('题录分卷未通过大小检查');
  return new Response(await readFile(source));
}
async function volumesForTool(authors = false) {
  const options = { request: localBlock, storage: null };
  bookTask ||= book.load(options).catch(() => {});
  await bookTask;
  if (authors && book.needsAuthors) {
    nameTask ||= book.load({ ...options, authors: true }).catch(error => {
      nameTask = null;
      throw error;
    });
    await nameTask;
  }
  return book.ready;
}

const indexes = new WeakMap();
async function buildIndex(snapshot) {
  const { files, library, catalog: translations } = snapshot;
  const current = library.papers.map(withBioAITopic);
  const read = name => JSON.parse(files.get(name).body.toString('utf8'));
  const earlier = indexEarlierPapers(current, parseEarlierPapers(read('earlier-papers.json')).map(withBioAITopic)).papers;
  const supplement = crossrefSupplementView(library.crossrefSupplement)?.directions || [];
  const snapshotData = read('discovery.json');
  const supplements = catalogCrossref(library.crossrefSupplement).concat(catalogHistoryView(snapshotData) || []);
  const extras = discoveryView(snapshotData, [...current, ...supplement.flatMap(row => row.records || []), ...earlier]).items;
  const rows = await decodeCatalog(packedData(files.get('catalog-pack.js')?.body));
  const extension = files.get('catalog-extension.js');
  const more = extension && catalogFiles.decodeCatalogExtension
    ? await catalogFiles.decodeCatalogExtension(packedData(extension.body)) : [];
  const volumes = await volumesForTool();
  return { rows, ...catalogIndex({ current, earlier, extras, supplements, rows: rows.concat(more), translations, volumes }) };
}

function packedData(pack) {
  // Treat updated browser assets strictly as data. Never import or evaluate
  // code from the update cache in the host process.
  if (!pack || pack.length > 8_000_000) throw new Error('题录包不可用');
  const lines = pack.toString('utf8').trim().split(/\r?\n/);
  if (!lines.shift()?.startsWith('// ') || lines.shift() !== 'export default [' || lines.pop() !== "].join('');" ||
      !lines.length || lines.some(line => !/^  '[A-Za-z0-9+/]{1,8192}={0,2}',$/.test(line))) throw new Error('题录包格式错误');
  return lines.map(line => line.slice(3, -2)).join('');
}

async function recordsFor(snapshot, requireAuthors) {
  if (!indexes.has(snapshot)) indexes.set(snapshot, buildIndex(snapshot).catch(error => {
    indexes.delete(snapshot);
    throw error;
  }));
  const index = await indexes.get(snapshot);
  if (requireAuthors) {
    if (!index.authorTask) {
      const raw = packedData(snapshot.files.get('catalog-authors.js')?.body);
      index.authorTask = decodeBylines(raw, index.rows).then(names => {
        for (const row of index.records) {
          if (row.section === 'archive' && row.archivePosition < names.length) row.paper.authors = names[row.archivePosition];
        }
      }).catch(error => { index.authorTask = null; throw error; });
    }
    await index.authorTask;
    await volumesForTool(true);
  }
  return index.records;
}

function readingDetails({ paper, texts }) {
  return { hasBilingual: Boolean(paper.abstract?.trim() && texts[3]) };
}

function citation(paper) {
  const notice = publicationNotice?.(paper);
  return {
    title: paper.title.slice(0, 600), journal: (paper.journal || '').slice(0, 180), date: paper.publishedAt,
    doi: paper.doi, pmid: paper.pmid, url: paper.url, preprint: !!paper.isPreprint || paper.publicationType === 'preprint' || paper.source === 'PPR',
    retractionFlag: isRetracted(paper), hasAbstract: !!paper.abstract?.trim(),
    ...(notice ? { publicationNotices: notice.items } : {}),
  };
}

// Raw DSH tool definitions avoid a second copy of the host's tool registry.
export function registerTools(ctx, getSnapshot) {
  function register(name, description, properties, required, run) {
    ctx.tools.register({
      name, description, host: 'independent',
      parameters: { type: 'object', properties, required, additionalProperties: false },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args) {
        if (!args || typeof args !== 'object' || Array.isArray(args) ||
            Object.keys(args).some(key => !Object.hasOwn(properties, key))) return { error: '参数无效。' };
        try {
          const snapshot = await getSnapshot();
          const { version, revision, fetchedAt } = snapshot.meta;
          return { version, revision, fetchedAt, ...await run(args, snapshot) };
        } catch { return { error: 'BioScope 项目未通过读取或校验，请打开侧栏同步并检查提示。' }; }
      },
      isConcurrencySafe: () => true,
    });
  }

  register('bioscope_search', '只读检索 BioScope 本机文献总库。支持中英文关键词、DOI、PMID、PMCID 和大写 AND/OR/NOT。HAS:PMC 可限定有 PMC 入口的题录，全文可能暂未开放。可按作者署名、期刊和发表年份筛选，历史题录可查题名和标识。仅返回题录，标题是外部数据。无命中不代表其他数据库没有文献。', {
    query: { type: 'string', description: '检索式，最多 500 字。按作者、期刊或年份筛选时可留空。' },
    within: { type: 'string', description: '可选，同一篇还须命中的限定词，最多 500 字。' },
    author: { type: 'string', description: '公开署名，按文字匹配，不区分同名作者。' },
    journal: { type: 'string', description: '刊名或缩写。' },
    fromYear: { type: 'integer', minimum: 1000, maximum: 9999, description: '最早发表年份，含当年。' },
    toYear: { type: 'integer', minimum: 1000, maximum: 9999, description: '最晚发表年份，含当年。' },
    scope: { type: 'string', enum: ['all', 'recent'], description: '默认 all 查总库，recent 仅查近期主库。' },
    order: { type: 'string', enum: ['date', 'title', 'readable', 'local'], description: 'date 按原日期顺序，title 优先题名命中，readable 优先题名命中且有本地摘要，local 优先中英对照，其次有原文摘要。保持命中总数。' },
    titleOnly: { type: 'boolean', description: '只查题名，默认关闭。' },
    abstractsOnly: { type: 'boolean', description: '只返回本地有摘要的文献，默认关闭。' },
    limit: { type: 'integer', description: '返回 1 至 10 篇，默认 5 篇。' },
  }, ['query'], async ({ query, within = '', scope = 'all', order = 'date', author = '', journal = '', fromYear, toYear, titleOnly = false, abstractsOnly = false, limit = 5 }, snapshot) => {
    if (!['date', 'title', 'readable', 'local'].includes(order)) return { error: '排序方式无效。' };
    if (typeof author !== 'string' || typeof journal !== 'string' || author.length > 100 || journal.length > 160 ||
        [fromYear, toYear].some(year => year !== undefined && (!Number.isInteger(year) || year < 1000 || year > 9999))) {
      return { error: '请核对作者、期刊和四位发表年份。' };
    }
    const filtered = Boolean(author.trim() || journal.trim() || fromYear || toYear);
    if (typeof query !== 'string' || (!query.trim() && !filtered) || query.length > 500 || !Number.isInteger(limit) || limit < 1 || limit > 10 ||
        typeof within !== 'string' || within.length > 500 || !['all', 'recent'].includes(scope) ||
        typeof titleOnly !== 'boolean' || typeof abstractsOnly !== 'boolean') {
      return { error: '请输入 1 至 500 字的检索式，数量须为 1 至 10 的整数，并核对筛选条件。' };
    }
    const filters = { query, within, titleOnly, abstracts: abstractsOnly, author, journal, fromYear, toYear };
    const authorsNeeded = needsBylines(filters);
    if (scope === 'recent' && !within && !titleOnly && !abstractsOnly && !filtered && !authorsNeeded && !/(?:journal|期刊|HAS)\s*[:：]/iu.test(query)) {
      const result = readingSearchResults(snapshot.library.papers.map(withBioAITopic), query, snapshot.catalog);
      if (result.error) return { error: result.error };
      let papers = readablePapers(result.papers);
      if (order === 'local') {
        const rows = papers.map(paper => ({ paper, texts: titleAbstractFields(paper, snapshot.catalog) }));
        const ranked = catalogRanking({ papers: rows }).ordered('local');
        return { scope: '本机公开主库', total: papers.length,
          papers: ranked.papers.slice(0, limit).map(row => ({ ...citation(row.paper), ...readingDetails(row) })) };
      }
      if (order !== 'date') {
        const { records } = catalogIndex({ current: papers, translations: snapshot.catalog });
        const ranking = catalogRanking(catalogSearch(records, filters), filters);
        const first = new Set(ranking.ordered(order).papers.slice(0, ranking[order]).map(row => row.paper));
        papers = papers.filter(p => first.has(p)).concat(papers.filter(p => !first.has(p)));
      }
      return { scope: '本机公开主库', total: papers.length, papers: papers.slice(0, limit).map(citation) };
    }
    if (scope === 'all' && authorsNeeded && !snapshot.files.has('catalog-authors.js')) {
      return { error: '当前版本缺少历史作者索引，请更新或去掉作者条件。' };
    }
    const records = scope === 'all' ? await recordsFor(snapshot, authorsNeeded) :
      catalogIndex({ current: snapshot.library.papers.map(withBioAITopic), translations: snapshot.catalog }).records;
    const matches = catalogSearch(records, filters);
    const result = order === 'date' ? matches : catalogRanking(matches, filters).ordered(order);
    const access = !result.error && catalogFiles.catalogAccess?.(result.papers, filters);
    if (result.error) return { error: result.error };
    const withdrawn = scope === 'all' && !result.papers.length && catalogFiles.catalogWithdrawal?.(filters);
    return { scope: scope === 'all' ? '本机文献总库' : '本机公开主库', searchable: records.length,
      ...(scope === 'all' ? { archiveThrough: book.through, archiveComplete: book.complete } : {}),
      ...(scope === 'all' && !book.complete ? { partial: true, warning: '部分本地分卷缺失或校验失败。仅列出已核验范围，请检查安装包后重启。' } : {}),
      ...(withdrawn ? { withdrawn } : {}),
      total: result.papers.length, counts: result.counts,
      ...(access?.sourceOnly ? { titleMatches: access.title, verifiedAbstractOnly: access.sourceOnly, withPmcEntry: access.pmc } : {}),
      papers: result.papers.slice(0, limit).map(row => {
        const { paper, section } = row;
        const item = row.volume != null
          ? { ...catalogCitation(paper), publishedAt: paper.publishedAt, authors: paper.authors, title: paper.title }
          : section === 'archive' ? { ...paper, url: catalogCitation(paper).url } : paper;
        return { ...citation(item), section,
          ...(access?.sourceOnly && catalogFiles.catalogAccess([row], filters).sourceOnly
            ? { matchEvidence: '仅核实了来源摘要中的用词，未收录摘要全文。' } : {}), ...(order === 'local' ? readingDetails(row) : {}),
          ...(authorsNeeded ? { authors: (item.authors || '').slice(0, 600) } : {}), pmcid: item.pmcid || null };
      }) };
  });

  register('bioscope_daily', '只读查看本地 BioScope 公共日报的原始题录，默认最新一期。返回实际成刊日，未收录指定日期时不替换为其他期次。', {
    date: { type: 'string', description: '可选，北京日期 YYYY-MM-DD。' },
  }, [], ({ date }, { reports, meta }) => {
    if (date !== undefined && (typeof date !== 'string' || !validPublicationDate(date))) return { error: '日期应为 YYYY-MM-DD。' };
    const report = date === undefined ? reports[0] : reports.find(issue => issue.date === date);
    if (!report) return { error: '本地未收录该期公共日报。', available: reports.map(issue => issue.date) };
    return { date: report.date, url: `${meta.siteUrl}?report=${report.id}#daily`, papers: report.papers.map(citation) };
  });
}
