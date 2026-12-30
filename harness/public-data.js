import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dataFiles, readSnapshot } from './snapshot.js';

export const site = 'https://jimmy-ui456.github.io/bioscope-daily/';
const maxBytes = 16 * 1024 * 1024;

export async function fetchPublicBytes(name, request, signal, limit = maxBytes) {
  if (!dataFiles.includes(name) && name !== 'reader-update.json' && !/^reader-code-[a-f0-9]{64}\.json$/.test(name)) {
    throw new Error('未知公开资源。');
  }
  const response = await request(site + name, { signal, redirect: 'error', credentials: 'omit', cache: 'no-store' });
  if (!response.ok || response.redirected || Number(response.headers.get('content-length')) > limit || !response.headers.get('content-type')?.includes('application/json')) throw new Error(name);
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > limit) throw new Error(name);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function download(name, request, signal) {
  return [name, (await fetchPublicBytes(name, request, signal)).toString('utf8')];
}

export function older(next, base) {
  return Date.parse(next.meta.fetchedAt) < Date.parse(base.meta.fetchedAt) ||
    (next.meta.latestIssue ?? '') < (base.meta.latestIssue ?? '');
}

// Only the portable reader can opt in. Public JSON is validated using the
// installed reader. No executable assets, private settings or paths go online.
export async function loadReader(online = false, root = new URL('../', import.meta.url), request = fetch) {
  const local = await readSnapshot(root);
  if (!local.meta.packaged) return local;
  const cacheDir = new URL('.cache/', root);
  const cache = new URL('bioscope-public.json', cacheDir);
  let current = local;
  try {
    const saved = JSON.parse(await readFile(cache, 'utf8'));
    if (saved.base === local.meta.revision) {
      const cached = await readSnapshot(root, saved.data);
      if (!older(cached, local)) current = cached;
    }
  } catch { /* First launch or unreadable optional cache. The included data still works. */ }
  if (!online) return current;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  let data, next;
  try {
    data = Object.fromEntries(await Promise.all(dataFiles.map(name => download(name, request, controller.signal))));
    next = await readSnapshot(root, data);
  } catch {
    throw new Error('公开站连接失败或数据不完整，请稍后重试。');
  } finally {
    controller.abort();
    clearTimeout(timeout);
  }
  if (older(next, current)) throw new Error('公开站数据早于当前读到的版本。');
  if (next.meta.revision === current.meta.revision) return current;
  const temp = new URL(randomUUID() + '.tmp', cacheDir);
  try {
    await mkdir(cacheDir, { recursive: true });
    await writeFile(temp, JSON.stringify({ base: local.meta.revision, data }), { flag: 'wx' });
    await rename(temp, cache);
  } catch {
    throw new Error('无法保存更新，请将分享包解压到可写目录。');
  } finally {
    await rm(temp, { force: true }).catch(() => {});
  }
  return next;
}
