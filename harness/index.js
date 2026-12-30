import { releaseCheck } from './plugin-release.js';
import { registerTools } from './tools.js';
import { createUpdateStore } from './update-store.js';
import { assistantHandler, prefix } from '../agent-reader/service.mjs';
import { harnessModel } from './model.js';

export const name = 'dsh-bioscope';
export const inject = ['webServer'];
const base = '/bioscope';
const maxBody = 1024;
const headers = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'SAMEORIGIN',
};

export function createResource(store, checkPlugin = releaseCheck()) {
  return async request => {
    const path = new URL(request.url).pathname;
    const action = /^\/bioscope\/updates\/(check|install|confirm|cancel|recover|project)$/.exec(path)?.[1];
    if (action && store.update) {
      const site = request.headers.get('sec-fetch-site');
      if (request.method !== 'POST' || request.headers.get('x-bioscope-update') !== '1' ||
          !request.headers.get('content-type')?.startsWith('application/json') ||
          (site && !['same-origin', 'none'].includes(site))) return new Response(null, { status: 403, headers });
      if (Number(request.headers.get('content-length')) > maxBody) return new Response(null, { status: 413, headers });
      let body;
      try {
        const text = await request.text();
        if (!text || Buffer.byteLength(text) > maxBody) throw new Error();
        body = JSON.parse(text);
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
      } catch { return new Response(null, { status: 400, headers }); }
      try { return Response.json(await store.update(action, body), { headers }); }
      catch {
        const error = {
          check: '暂时无法连接更新服务，可继续阅读本机文献。',
          install: '升级文件不可用、版本已变或校验失败，请重新检查。',
          confirm: '未能保存更新，请核对可写空间后重试。',
          recover: '无法恢复旧版，请检查安装目录。',
          project: '无法读取本机项目，请检查文件完整性。',
        }[action] || '更新未完成。';
        return Response.json({ error }, { status: 503, headers });
      }
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers });
    if (path === base + '/plugin.json') {
      const { meta } = await store.refresh();
      return Response.json({ latest: await checkPlugin(meta.pluginVersion) }, { headers });
    }
    if (path === base + '/project.json') {
      try {
        const online = request.method === 'GET' && request.headers.get('x-bioscope-source') === 'published';
        const { meta } = await store.refresh(online);
        return Response.json(store.recovered ? { ...meta, recovered: true } : meta, { headers });
      } catch (error) {
        // A filesystem exception can contain private local paths.
        const message = error.code ? '未能读取本机 BioScope 项目，请检查目录是否移动或尚在写入。' : error.message;
        return Response.json({ error: message }, { status: 503, headers });
      }
    }
    const match = /^\/bioscope\/([a-f0-9]{24})\/(.*)$/.exec(path);
    const build = match && store.find(match[1]);
    if (build && match[2] === 'api/status') return Response.json({ available: false }, { headers });
    const file = build?.files.get(match?.[2] || 'index.html');
    if (!file) return new Response(null, { status: 404, headers });
    const etag = `"${file.hash}"`;
    const common = { ...headers, ETag: etag, 'Cache-Control': 'private, no-cache', 'Content-Type': file.type };
    if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: common });
    return new Response(request.method === 'HEAD' ? null : file.body, { headers: common });
  };
}

// Harness resource routes only accept GET/HEAD. Use its authenticated HTTP
// handler for update commands and keep static reads on the resource route.
function updateHandler(resource) {
  return async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405, { ...headers, Allow: 'POST' }).end();
      return;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > maxBody) {
        req.resume();
        res.writeHead(413, headers).end();
        return;
      }
      chunks.push(chunk);
    }
    const result = await resource(new Request(new URL(req.url, 'http://localhost'), {
      method: 'POST', headers: req.headers, body: Buffer.concat(chunks),
    }));
    res.writeHead(result.status, Object.fromEntries(result.headers));
    res.end(Buffer.from(await result.arrayBuffer()));
  };
}

export function apply(ctx) {
  const store = createUpdateStore();
  const resource = createResource(store);
  // A missing or reloading model service must not prevent offline reading.
  let selected;
  ctx.inject(['llm', 'agentDefaultModel'], scope => {
    scope.effect(() => {
      selected = scope;
      return () => { if (selected === scope) selected = undefined; };
    }, 'bioscope: follow the current default model');
  });
  const handler = assistantHandler({ model() {
    const provider = harnessModel(selected);
    return { ...provider, hint: provider.ask ? '使用 Harness 默认模型。每次只提交本次材料。' :
      '请在 Harness 设置中配置默认模型，再刷新。也可先复制任务。' };
  } });
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix', path: prefix, auth: 'required', handler,
  }), 'bioscope: reading companion');
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix', path: base + '/updates', auth: 'required', handler: updateHandler(resource),
  }), 'bioscope: reader updates');
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix', path: base, auth: 'required', resource,
  }), 'bioscope: public reading assets');
  ctx.inject(['tools'], scope => registerTools(scope, store.refresh));
}
