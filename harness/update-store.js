import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { compareVersion, maxBundleBytes, maxDataBytes, sha256, validDigest, verifyBundle, verifyRelease } from '../scripts/reader-integrity.mjs';
import { loadReader, fetchPublicBytes, older } from './public-data.js';
import { dataFiles, readSnapshot } from './snapshot.js';

const maxSavedBytes = 64 * 1024 * 1024;
const stateDir = '.cache/bioscope-reader/';
const empty = () => ({ code: null, data: null });

async function readRecord(url) {
  if ((await stat(url)).size > maxSavedBytes) throw new Error('本地更新文件过大。');
  const record = JSON.parse(await readFile(url, 'utf8'));
  if (record?.format !== 1 || !record.content || sha256(JSON.stringify(record.content)) !== record.digest) {
    throw new Error('本地更新文件损坏。');
  }
  return record.content;
}

async function writeRecord(url, content) {
  const serialized = JSON.stringify({ format: 1, digest: sha256(JSON.stringify(content)), content });
  if (Buffer.byteLength(serialized) > maxSavedBytes) throw new Error('本地更新文件过大。');
  const temp = new URL(randomUUID() + '.tmp', url);
  await mkdir(new URL('./', url), { recursive: true });
  try {
    await writeFile(temp, serialized, { flag: 'wx', mode: 0o600 });
    await rename(temp, url);
  } finally { await rm(temp, { force: true }).catch(() => {}); }
}

async function readChanges(files, current, request, signal) {
  const next = {};
  let changed = false, total = 0;
  for (const name of dataFiles) {
    if (!validDigest(files?.[name], maxDataBytes)) throw new Error('数据清单不完整。');
    total += files[name].bytes;
  }
  if (total > 32 * 1024 * 1024) throw new Error('文献快照过大。');
  await Promise.all(dataFiles.map(async name => {
    const { bytes, sha256: hash } = files[name];
    const file = current.files.get(name);
    if (file?.hash === hash && file.body.length === bytes) {
      next[name] = file.body.toString('utf8');
      return;
    }
    changed = true;
    const raw = await fetchPublicBytes(name, request, signal, maxDataBytes);
    const body = raw.toString('utf8').replaceAll('\r\n', '\n');
    if (Buffer.byteLength(body) !== bytes || sha256(body) !== hash) throw new Error('文献校验失败。');
    next[name] = body;
  }));
  return changed ? Object.fromEntries(dataFiles.map(name => [name, next[name]])) : null;
}

// New code is only served to the embedded browser. It is never imported by Node.
// Keep the current reader and its disk record intact until a candidate renders successfully.
export function createUpdateStore({ root = new URL('../', import.meta.url), request = fetch,
  now = Date.now, timeout = 20000 } = {}) {
  const slot = new URL(stateDir + 'current.json', root);
  const backup = new URL(stateDir + 'previous.json', root);
  const key = () => readFile(new URL('config/reader-public-key.pem', root));
  let installed, active, previous, staged, initialization, recovered = false;
  let queue = Promise.resolve();

  async function materialize(content) {
    const { code, data } = content;
    const bundle = code ? verifyBundle(code.proof, Buffer.from(code.body, 'utf8'), await key()) : null;
    const view = await readSnapshot(root, data, bundle);
    return { view, content: { code, data } };
  }

  async function restore(url) {
    const saved = await readRecord(url);
    const record = await materialize(saved);
    const fresherCode = compareVersion(record.view.meta.version, installed.view.meta.version) > 0;
    const code = fresherCode ? saved.code : null;
    const data = older(record.view, installed.view) ? installed.content.data : saved.data;
    if (!code && !data) return installed;
    if (code === saved.code && data === saved.data) return record;
    return materialize({ code, data });
  }

  async function initialize() {
    const view = await loadReader(false, root);
    // Keep the data cache from readers installed before versioned updates.
    const data = view.meta.packaged ? Object.fromEntries(dataFiles.map(n => [n, view.files.get(n).body.toString()])) : null;
    installed = { view, content: { ...empty(), data } };
    try { active = await restore(slot); }
    catch (error) {
      recovered = error?.code !== 'ENOENT';
      try { active = await restore(backup); recovered = true; }
      catch { active = installed; }
    }
  }

  async function refresh() {
    if (!active) {
      initialization ??= initialize().finally(() => { initialization = null; });
      await initialization;
    }
    return active.view;
  }

  function offer(next, kind, extra = {}) {
    if (next.view.meta.revision === active.view.meta.revision) return { kind: 'current', meta: active.view.meta, ...extra };
    const ticket = randomUUID();
    staged = { ticket, base: active.view.meta.revision, next, kind, expires: now() + 90000 };
    return { kind, ticket, meta: next.view.meta, ...extra };
  }

  async function confirm(input) {
    if (!staged || input.ticket !== staged.ticket || staged.expires < now() ||
        staged.base !== active.view.meta.revision || staged.next.view.meta.revision !== input.revision) {
      throw new Error('更新已过期，请重新检查。');
    }
    const { next, kind } = staged;
    if (kind !== 'recover') await writeRecord(backup, active.content);
    await writeRecord(slot, next.content);
    previous = active;
    active = next;
    staged = null;
    recovered = kind === 'recover';
    return { kind: 'confirmed', meta: active.view.meta };
  }

  async function check(input, install) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const signal = controller.signal;
    try {
      const raw = await fetchPublicBytes('reader-update.json', request, signal, 32768);
      const manifest = JSON.parse(raw.toString());
      if (manifest?.format !== 1) throw new Error('暂不支持该更新格式。');
      let proof, available = null, warning = '';
      try {
        if (manifest.release) {
          proof = verifyRelease(manifest.release, await key());
          if (compareVersion(proof.version, active.view.meta.version) > 0) {
            available = { version: proof.version, sha256: proof.sha256 };
          }
        } else warning = '暂无可核验的功能版本。';
      } catch { warning = '功能更新未通过签名校验。'; }
      if (install) {
        if (!available || input.version !== available.version || input.sha256 !== available.sha256) {
          throw new Error('版本已变化或无法校验，请重新检查。');
        }
        const bytes = await fetchPublicBytes('reader-code-' + proof.sha256 + '.json', request, signal, maxBundleBytes);
        const code = { proof, body: bytes.toString('utf8') };
        const next = await materialize({ ...active.content, code });
        if (older(next.view, active.view)) throw new Error('新版本无法读取现有文献。');
        return offer(next, 'upgrade');
      }
      try {
        const data = await readChanges(manifest.data, active.view, request, signal);
        if (data) {
          const next = await materialize({ ...active.content, data });
          if (older(next.view, active.view)) warning = '公开库较早，已保留较新的本机文献。';
          else return offer(next, 'data', { available, warning });
        }
      } catch { warning = '文献同步未完成，已保留上次数据。'; }
      return { kind: 'current', meta: active.view.meta, available, warning };
    } finally { clearTimeout(timer); controller.abort(); }
  }

  async function handle(action, input) {
    await refresh();
    if (action === 'confirm') return confirm(input);
    if (action === 'cancel') {
      if (staged && staged.ticket === input.ticket) staged = null;
      return { kind: 'cancelled' };
    }
    if (input.revision !== active.view.meta.revision) return { kind: 'current', meta: active.view.meta };
    if (staged && staged.expires > now()) throw new Error('正在验证另一个更新，请稍后重试。');
    staged = null;
    if (action === 'recover') {
      let next;
      try { next = await restore(backup); } catch { next = installed; }
      if (next.view.meta.revision === active.view.meta.revision) next = installed;
      if (next.view.meta.revision === active.view.meta.revision) throw new Error('未找到可恢复的阅读器。');
      return offer(next, 'recover');
    }
    if (action === 'project' && !active.view.meta.packaged) {
      const next = await materialize(empty());
      if (older(next.view, active.view)) {
        next.content.data = Object.fromEntries(dataFiles.map(n => [n, active.view.files.get(n).body.toString()]));
        return offer(await materialize(next.content), 'project');
      }
      return offer(next, 'project');
    }
    if (action === 'check' || action === 'install') return check(input, action === 'install');
    throw new Error('不支持的更新操作。');
  }

  return {
    refresh,
    get recovered() { return recovered; },
    find(revision) {
      if (staged && staged.expires < now()) staged = null;
      return [active, staged?.next, previous, installed].find(row => row?.view.meta.revision === revision)?.view;
    },
    update(action, input = {}) {
      const task = queue.then(() => handle(action, input));
      queue = task.catch(() => {});
      return task;
    },
  };
}
