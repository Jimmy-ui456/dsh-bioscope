import { compareVersion, stableVersion } from '../scripts/reader-integrity.mjs';

const endpoint = 'https://api.github.com/repos/Jimmy-ui456/dsh-bioscope/releases/latest';

// Only the tag is read. Never execute release assets or follow URLs supplied by the response.
export function releaseCheck(request = fetch, now = Date.now) {
  let cachedUntil = 0, task;
  return async version => {
    if (!stableVersion(version)) return null;
    if (!task || now() >= cachedUntil) {
      cachedUntil = now() + 6 * 3600000;
      task = (async () => {
        try {
          const res = await request(endpoint, { signal: AbortSignal.timeout(5500), credentials: 'omit',
            redirect: 'error', headers: { Accept: 'application/vnd.github+json' } });
          if (!res.ok || !res.body) throw Error();
          let raw = '';
          for await (const part of res.body) {
            raw += Buffer.from(part).toString();
            if (raw.length > 256 * 1024) throw Error();
          }
          const data = JSON.parse(raw);
          if (data.draft || data.prerelease || typeof data.tag_name !== 'string' || !data.tag_name.startsWith('v')) return null;
          const tag = data.tag_name.slice(1);
          return stableVersion(tag) ? tag : null;
        } catch {
          cachedUntil = now() + 15 * 60000;
          return null;
        }
      })();
    }
    const latest = await task;
    return latest && compareVersion(latest, version) > 0 ? latest : null;
  };
}
