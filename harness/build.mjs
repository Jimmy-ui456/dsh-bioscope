import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readerAsset, readerDataFiles, sha256, stableVersion, verifyBundle } from '../scripts/reader-integrity.mjs';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const upstream = 'https://github.com/Jimmy-ui456/bioscope-daily.git';
export const project = 'Jimmy-ui456/dsh-bioscope';
const runtime = ['index.js', 'client.js', 'tools.js', 'public-data.js', 'snapshot.js',
  'update-store.js', 'plugin-release.js', 'cordis.patch.yml', 'install-dsh.mjs', 'model.js'];
export const sharedReaderFiles = ['context.mjs', 'service.mjs', 'pane.html', 'pane.css', 'pane.js']
  .map(name => 'agent-reader/' + name);
const launcher = '一键安装到DeepSeek Harness.cmd';
const support = ['scripts/reader-integrity.mjs', 'config/reader-public-key.pem', 'LICENSE'];
export const sourceFiles = [...runtime, launcher, 'package.json', 'build.mjs', 'verify.mjs', 'README.md']
  .map(n => 'harness/' + n).concat(support, sharedReaderFiles);
export const json = obj => JSON.stringify(obj, null, 2) + '\n';
export const read = file => JSON.parse(readFileSync(file));
export const plugin = read(join(root, 'harness/package.json'));
export const run = (cwd, file, args, opt = {}) => execFileSync(file, args, {
  cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024, ...opt,
})?.trim() ?? '';
export const git = (dir, ...args) => run(dir, 'git', args);
export function write(dir, file, bytes) {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), bytes, { flag: 'wx' });
}
export function cleanText(name, dir = root) {
  const text = readFileSync(join(dir, name), 'utf8').replaceAll('\r\n', '\n');
  return name.endsWith('.cmd') ? text.replaceAll('\n', '\r\n') : text;
}
export function paths(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).map(e => {
    assert(e.isFile() || e.isDirectory(), '不接受链接或特殊文件');
    return e.isFile() ? join(e.parentPath, e.name).slice(dir.length + 1).replaceAll('\\', '/') : null;
  }).filter(Boolean).sort();
}

function volumeParts(files) {
  const info = name => {
    const data = files['catalog-' + name + '-info.js'].trim();
    assert(data.startsWith('export default ') && data.endsWith(';'));
    return JSON.parse(data.slice(15, -1));
  };
  const parts = [info('nlm'), info('directory'), ...info('volume').blocks.flatMap(b => [b.entries, b.authors])];
  assert.equal(new Set(parts.map(p => p.hash)).size, parts.length);
  return parts;
}

export function checkSharedReader(core, sha, dir = root) {
  const entries = git(core, 'ls-tree', '-r', sha, '--', ...sharedReaderFiles).split('\n');
  assert.deepEqual(entries.map(entry => entry.match(/^100644 blob [0-9a-f]{40}\t(.+)$/)?.[1]).sort(),
    [...sharedReaderFiles].sort(), '固定的公开提交缺少伴读文件或含非常规文件');
  return Object.fromEntries(sharedReaderFiles.map(file => {
    const source = execFileSync('git', ['show', sha + ':' + file], { cwd: core, windowsHide: true });
    assert(source.equals(Buffer.from(cleanText(file, dir))), '伴读源码与固定的公开提交不一致：' + file);
    return [file, source];
  }));
}

// Stage the public reader, daily files, pinned local catalog blocks and the Harness adapter.
export function stage(core, sha, work) {
  assert(/^[0-9a-f]{40}$/.test(sha) && stableVersion(plugin.version));
  const shared = checkSharedReader(core, sha);
  const input = join(work, 'public'), folder = join(work, 'BioScope-Harness');
  mkdirSync(input);
  const members = ['package.json', 'config/reader-release.json', 'dist', ':(exclude)dist/hist'];
  const tree = git(core, 'ls-tree', '-r', sha, '--', 'dist', 'config/reader-release.json', 'package.json');
  assert(tree.split('\n').every(line => /^100(644|755) blob /.test(line)), '公开资源存在非常规文件');
  const archive = join(work, 'public.tar');
  git(core, 'archive', '--format=tar', '--output=' + archive, sha, '--', ...members);
  run(input, 'tar', ['-xf', archive]);
  const version = read(join(input, 'package.json')).version;
  const proof = read(join(input, 'config/reader-release.json'));
  const files = Object.fromEntries(readdirSync(join(input, 'dist')).filter(readerAsset).sort()
    .map(name => [name, cleanText('dist/' + name, input)]));
  const bytes = Buffer.from(JSON.stringify({ version, files }));
  verifyBundle(proof, bytes, readFileSync(join(root, 'config/reader-public-key.pem')));
  for (const [name, content] of Object.entries(files)) write(folder, 'dist/' + name, content);
  const data = {};
  for (const name of [...readerDataFiles, 'sample.json', 'feed.xml']) {
    const content = cleanText('dist/' + name, input);
    if (name.endsWith('.json')) JSON.parse(content);
    if (readerDataFiles.includes(name)) data[name] = sha256(content);
    write(folder, 'dist/' + name, content);
  }
  const parts = volumeParts(files);
  for (const part of parts) {
    assert(/^[0-9a-f]{64}$/.test(part.hash));
    const name = 'dist/volumes/' + part.hash + '.bin';
    const content = readFileSync(join(input, name));
    assert(content.length === part.bytes && sha256(content) === part.hash, '本机检索分卷校验失败');
    write(folder, name, content);
  }
  for (const file of support) write(folder, file, cleanText(file));
  for (const file of runtime) write(folder, 'harness/' + file, cleanText('harness/' + file));
  for (const [file, bytes] of Object.entries(shared)) {
    write(input, file, bytes);
    write(folder, file, bytes);
  }
  write(folder, launcher, cleanText('harness/' + launcher));
  write(folder, 'README.md', cleanText('harness/README.md'));
  write(folder, 'config/publication.json', json({ siteUrl: 'https://jimmy-ui456.github.io/bioscope-daily/' }));
  const scope = { readerVersion: version, readerSHA256: proof.sha256, source: sha };
  const manifest = { ...plugin, main: './harness/index.js', exports: {
    '.': './harness/index.js', './client': './harness/client.js', './package.json': './package.json',
    './cordis.patch.yml': './harness/cordis.patch.yml',
  }, dsh: { ...plugin.dsh, bundle: { patch: './harness/cordis.patch.yml' } }, bioscope: scope };
  write(folder, 'package.json', json(manifest));
  return { folder, info: { plugin: plugin.version, ...scope, data, volumes: parts.length } };
}

function pack(dir, out) {
  const args = ['pack', '--offline', '--ignore-scripts', '--silent', '--pack-destination', out];
  if (process.platform !== 'win32') return run(dir, 'npm', args);
  const cli = join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  assert(existsSync(cli), '请安装含 npm 的 Node.js 24。');
  return run(dir, process.execPath, [cli, ...args]);
}

export function build(core, sha, work, out) {
  const { folder, info } = stage(core, sha, work);
  mkdirSync(out, { recursive: true });
  const base = 'dsh-bioscope-' + plugin.version;
  const tgz = base + '.tgz', zip = base + '-windows.zip';
  for (const name of [tgz, zip]) assert(!existsSync(join(out, name)), '已有同名包，请使用空输出目录');
  assert.equal(pack(folder, out), tgz);
  if (process.platform === 'win32') {
    run(work, 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference='Stop'\nAdd-Type -AssemblyName System.IO.Compression.FileSystem\n" +
      '[IO.Compression.ZipFile]::CreateFromDirectory($env:BS_DIR,$env:BS_ZIP,[IO.Compression.CompressionLevel]::Optimal,$true,[Text.Encoding]::UTF8)'],
    { env: { ...process.env, BS_DIR: folder, BS_ZIP: join(out, zip) } });
  } else run(work, 'zip', ['-q', '-r', join(out, zip), 'BioScope-Harness']);
  const expected = paths(folder);
  for (const [file, prefix] of [[tgz, 'package'], [zip, 'BioScope-Harness']]) {
    const dest = join(work, prefix + '-test');
    mkdirSync(dest);
    const src = join(out, file);
    if (file === zip && process.platform === 'win32') {
      run(dest, 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        "$ErrorActionPreference='Stop'\nAdd-Type -AssemblyName System.IO.Compression.FileSystem\n" +
        '[IO.Compression.ZipFile]::ExtractToDirectory($env:BS_ZIP,$env:BS_DIR,[Text.Encoding]::UTF8)'],
      { env: { ...process.env, BS_DIR: dest, BS_ZIP: src } });
    } else run(dest, file === tgz ? 'tar' : 'unzip', file === tgz ? ['-xzf', src] : ['-q', src]);
    const copy = join(dest, prefix);
    assert.deepEqual(paths(copy), expected, '安装包文件列表不同');
    for (const key of expected) assert.equal(sha256(readFileSync(join(copy, key))), sha256(readFileSync(join(folder, key))), key);
    console.log(run(copy, process.execPath, ['harness/install-dsh.mjs', '--check']));
    if (file === tgz) console.log(run(copy, process.execPath, [join(root, 'harness/verify.mjs'), copy]));
  }
  const sums = [tgz, zip].map(name => sha256(readFileSync(join(out, name))) + '  ' + name).join('\n') + '\n';
  write(out, 'SHA256SUMS', sums);
  return info;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const spec = read(join(root, 'source.json'));
  assert(process.argv[2], '请指定含固定提交的 BioScope 主仓库目录');
  const cache = join(root, '.cache');
  mkdirSync(cache, { recursive: true });
  const work = mkdtempSync(join(cache, 'rebuild-'));
  try {
    const info = build(resolve(process.argv[2]), spec.source, work, join(root, 'artifacts', 'rebuild-' + Date.now()));
    assert.deepEqual(info, spec);
    console.log('已依据固定的阅读器版本、数据与插件源码重新构建。');
  } finally { rmSync(work, { recursive: true, force: true }); }
}
