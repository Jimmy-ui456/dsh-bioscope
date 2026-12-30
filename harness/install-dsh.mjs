import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSnapshot } from './snapshot.js';

const plugin = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const name = 'dsh-bioscope';
const files = ['package.json', 'cordis.yml', 'cordis.patch.yml', 'pnpm-workspace.yaml', 'pnpm-lock.yaml'];

// Use the desktop distribution's own CLI. A global npx dsh may not have
// permission to manage the Electron profile. Pass paths as data, including
// paths with spaces and Chinese characters.
function runDesktopCli(target) {
  if (process.platform !== 'win32') throw new Error('此一键安装入口仅适用于 Windows 桌面版。');
  if (/[%!&^|"\r\n]/.test(target)) throw new Error('项目路径包含批处理特殊字符，请移到普通目录后再安装。');
  const command = String.raw`
    $ErrorActionPreference = 'Stop'
    $cli = $env:DSH_CLI
    if (-not $cli) {
      $links = @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('CommonPrograms'),
        [Environment]::GetFolderPath('DesktopDirectory'), [Environment]::GetFolderPath('CommonDesktopDirectory'))
      foreach ($folder in $links) {
        if (-not $folder) { continue }
        $link = Join-Path $folder 'DeepSeek Harness.lnk'
        if (Test-Path -LiteralPath $link) {
          $exe = (New-Object -ComObject WScript.Shell).CreateShortcut($link).TargetPath
          if ($exe -and (Split-Path $exe -Leaf) -eq 'DeepSeek Harness.exe') {
            $candidate = Join-Path (Split-Path $exe) 'resources\runtime\cli\bin\dsh.cmd'
            if (Test-Path -LiteralPath $candidate -PathType Leaf) { $cli = $candidate; break }
          }
        }
      }
    }
    if (-not $cli) {
      $cli = (Get-Command dsh.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    }
    if (-not $cli -or -not (Test-Path -LiteralPath $cli -PathType Leaf)) { exit 22 }
    & $cli plugin --profile desktop add --offline --ignore-scripts $env:BIOSCOPE_LOCAL_LINK
    exit $LASTEXITCODE
  `;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    stdio: 'inherit', windowsHide: true, env: { ...process.env, BIOSCOPE_LOCAL_LINK: target },
  });
  if (result.error) throw result.error;
  if (result.status === 22) throw new Error('未找到桌面版命令行。请设置 DSH_CLI 为桌面版 dsh.cmd 的完整路径。');
  if (result.status !== 0) throw new Error('Harness 离线安装失败。请检查上方提示、现有依赖和插件管理器日志。');
}

export async function install({ home, add = runDesktopCli, directory = plugin, log = console.log }) {
  if (!path.isAbsolute(home)) throw new Error('DSH_HOME 必须是绝对路径。');
  const profile = path.join(home, 'profiles', 'desktop');
  const manifest = async () => JSON.parse(await readFile(path.join(profile, 'package.json'), 'utf8'));
  const before = await manifest().catch(() => null);
  const bundles = before?.dsh?.profile?.bundles;
  if (!Array.isArray(bundles) || !bundles.includes('@deepseek-ai/dsh-desktop-host')) {
    throw new Error('未找到已初始化的 Harness 桌面配置。请先打开桌面版完成初始化，退出后再安装。');
  }
  const dependency = before.dependencies?.[name];
  if (dependency && !dependency.startsWith('link:')) throw new Error('已有同名非链接插件，已停止以避免覆盖。');
  const target = await realpath(directory);
  const linked = async () => (await realpath(path.join(profile, 'node_modules', name)).catch(() => null)) === target;
  if (dependency && bundles.includes(name) && await linked()) return '此目录已接入，无需重新安装。';
  const backup = path.join(home, 'bioscope-backups', new Date().toISOString().replace(/[:.]/g, '-'));
  await mkdir(backup, { recursive: true });
  for (const file of files) {
    try { await copyFile(path.join(profile, file), path.join(backup, file)); }
    catch (error) { if (file === 'package.json' || error.code !== 'ENOENT') throw error; }
  }
  log('原插件配置已备份至', backup);
  await add('link:' + target.replaceAll('\\', '/'));
  const after = await manifest();
  const mounted = after.dsh?.profile?.bundles;
  if (!mounted?.includes(name) || !bundles.every(id => mounted.includes(id)) ||
      !after.dependencies?.[name]?.startsWith('link:') || !await linked()) {
    throw new Error('安装后的插件列表或路径校验未通过，请检查插件管理器与上方备份。');
  }
  return '安装成功。';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { meta } = await readSnapshot();
    console.log(`BioScope v${meta.version} · 近期 ${meta.papers} 条 · ${meta.reports} 期公共日报 · ${meta.assets} 个文件已校验`);
    if (!process.argv.includes('--check')) {
      console.log(await install({ home: process.env.DSH_HOME || path.join(homedir(), '.dsh') }));
      console.log('重新打开 DeepSeek Harness，选择左侧「生研观察」。' +
        '文献会自动同步。发现新版时，点顶部「升级至」更新阅读器。');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
