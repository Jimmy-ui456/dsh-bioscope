window.__ModuleLoader__.load({
  id: 'dsh-bioscope',
  factory(require) {
    const { createElement: h, useState, useRef, useEffect } = require('react');
    const panel = 'bioscope';

    function Icon({ size = 18 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeLinecap: 'round', strokeWidth: 1.7, 'aria-hidden': true },
        h('path', { d: 'M7 2c0 9 10 11 10 20M17 2C17 11 7 13 7 22M8 5h8M10 9h4M10 15h4M8 19h8' }));
    }

    const css = `
      .bioscope-panel{display:flex;flex-direction:column;width:100%;height:100%;min-height:0;min-width:0;background:#f9faf6;color:#234437;container-type:inline-size}
      .bioscope-panel .bs-bar{flex:none;display:flex;align-items:center;flex-wrap:wrap;gap:8px 14px;min-height:48px;padding:6px 18px;box-sizing:border-box;border-bottom:1px solid #dbe5dd;background:#fff;font:13px/1.5 system-ui,sans-serif;-webkit-app-region:no-drag}
      .bioscope-panel .bs-label,.bioscope-panel .bs-sync{display:inline-flex;align-items:center;gap:6px}
      .bioscope-panel .bs-label{letter-spacing:.2px;font-weight:650}
      .bioscope-panel .bs-meta{font-size:12px;color:#536b60;font-variant-numeric:tabular-nums}
      .bioscope-panel .bs-sync{cursor:pointer;color:#fff;background:#1b493c;border:0;border-radius:7px;font:inherit;font-weight:550;padding:6px 13px}
      .bioscope-panel .bs-sync:disabled{opacity:.65;cursor:wait}
      .bioscope-panel .bs-sync:hover:enabled{background:#286450}
      .bioscope-panel .bs-sync:focus-visible,.bioscope-panel a:focus-visible{outline:2px solid #477b65;outline-offset:3px}
      .bioscope-panel .bs-status{margin-left:auto;color:#35654d;font-size:12px}
      .bioscope-panel .bs-error{color:#9b3a26}
      .bioscope-panel .bs-external{color:#35654d;text-decoration:none;font-size:12px}
      .bioscope-panel .bs-external:hover{text-decoration:underline}
      .bioscope-panel .bs-secondary{background:#eef4ed;color:#245442}
      .bioscope-panel .bs-secondary:hover:enabled{color:white}
      .bioscope-panel .bs-install{background:#94511e}
      .bioscope-panel .bs-install:hover:enabled{background:#773a12}
      .bioscope-panel .bs-desk{display:flex;position:relative;min-height:0;flex:1}
      .bioscope-panel .bs-reader{flex:1;min-width:0;min-height:0;position:relative}
      .bioscope-panel iframe{border:0;display:block;background:white}
      .bioscope-panel .bs-reader iframe{position:absolute;inset:0;width:100%;height:100%}
      .bioscope-panel .bs-side{width:clamp(350px,32%,480px);height:100%;flex:none}
      .bioscope-panel .bs-side[data-closed]{width:48px}
      @container (max-width:800px){.bioscope-panel .bs-side:not([data-closed]){position:absolute;inset:0 0 0 auto;width:min(100%,410px)}}
      .bioscope-panel .bs-side[data-reading]{width:100%}
      .bioscope-panel .bs-placeholder{padding:20vh 24px;text-align:center;font-size:14px}
      @container (max-width:760px){.bioscope-panel .bs-bar{padding:7px 12px;gap:6px 10px}.bioscope-panel .bs-meta{order:2;flex-basis:100%}.bioscope-panel .bs-status{order:3;margin:0}.bioscope-panel .bs-external{margin-left:auto}}
    `;

    const validMeta = meta => meta && /^[a-f0-9]{24}$/.test(meta.revision) &&
      typeof meta.version === 'string' && Number.isSafeInteger(meta.papers) && meta.papers > 0;
    function stamp(value) {
      const date = new Date(value);
      return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
        hourCycle: 'h23',
      }).format(date) : '';
    }
    async function api(action, input, signal) {
      const response = await fetch(action ? '/bioscope/updates/' + action : '/bioscope/project.json', {
        ...(action ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-BioScope-Update': '1' },
          body: JSON.stringify(input) } : {}),
        signal, cache: 'no-store',
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '未能完成更新。');
      return result;
    }

    function Reader() {
      const [active, setActive] = useState(null), [loading, setLoading] = useState(null);
      const [busy, setBusy] = useState(''), [message, setMessage] = useState(''), [error, setError] = useState('');
      const [available, setAvailable] = useState(null);
      const [pluginUpdate, setPluginUpdate] = useState(null);
      useEffect(() => {
        if (!active?.pluginVersion) return;
        const controller = new AbortController();
        void fetch('/bioscope/plugin.json', { cache: 'no-store', signal: controller.signal })
          .then(r => r.ok ? r.json() : null)
          .then(r => { if (!controller.signal.aborted) setPluginUpdate(r?.latest || null); })
          .catch(() => {});
        return () => controller.abort();
      }, [active?.pluginVersion]);
      const visible = useRef(null), candidate = useRef(null), pending = useRef(null), current = useRef(null);
      const alive = useRef(false), container = useRef(null), lastCheck = useRef(0);
      const busyRef = useRef(false);

      function status(text, bad = false) {
        if (!alive.current) return;
        setMessage(bad ? '' : text);
        setError(bad ? text : '');
      }
      function finish(text, bad = false) {
        busyRef.current = false;
        if (!alive.current) return;
        setLoading(null);
        setBusy('');
        status(text, bad);
      }
      async function send(action, body) {
        const controller = new AbortController();
        pending.current = controller;
        const timeout = setTimeout(() => controller.abort(), 27000);
        try {
          const result = await api(action, body, controller.signal);
          if (pending.current !== controller) throw new Error('请求已取消。');
          return result;
        } finally {
          clearTimeout(timeout);
          if (pending.current === controller) pending.current = null;
        }
      }
      function cancel(item) {
        if (item?.ticket) void api('cancel', { ticket: item.ticket }).catch(() => {});
      }
      async function start(action = 'check', extra = {}) {
        if (!alive.current || busyRef.current) return;
        busyRef.current = true;
        const old = current.current;
        if (action === 'check') lastCheck.current = Date.now();
        setBusy(action === 'open' ? '正在打开…' : action === 'install' ? '正在下载并验证…' :
          action === 'recover' ? '正在恢复…' : action === 'project' ? '正在读取项目…' : '正在同步文献并检查版本…');
        status('');
        const input = { revision: old?.revision, ...extra };
        try {
          const result = action === 'open' ? { kind: 'open', meta: await send(null) } : await send(action, input);
          if (!alive.current) return;
          if (!validMeta(result.meta)) throw new Error('阅读器信息不完整。');
          if (action === 'check') setAvailable(result.available || null);
          if (old?.revision === result.meta.revision) {
            finish(result.warning || (action === 'project' ? '项目已同步' : result.available ? '文献已同步，发现新版' : '文献和功能已是最新'), !!result.warning);
            return;
          }
          const frame = visible.current?.contentWindow;
          if (action === 'check' && frame && (frame.document.querySelector('dialog[open], #compare-strip:not([hidden])') ||
            frame.document.activeElement?.matches('input,textarea,[contenteditable="true"]'))) {
            cancel(result);
            finish('有新文献，请完成当前操作后点「同步更新」。');
            return;
          }
          const hash = frame?.location.hash || '';
          setBusy(action === 'open' ? '正在打开…' : '正在验证新页面…');
          setLoading({ ...result.meta, kind: result.kind, ticket: result.ticket, warning: result.warning,
            src: '/bioscope/' + result.meta.revision + '/' + hash });
        } catch (e) {
          if (e.message === '请求已取消。' || !alive.current) return;
          if (action === 'install') setAvailable(null);
          if (action === 'check') finish('未能同步，可继续阅读本机文献。', true);
          else finish(e.name === 'AbortError' ? '操作超时，请重试。' : e.message || '未能读取本地插件。', true);
        }
      }

      useEffect(() => {
        alive.current = true;
        void start('open');
        let wasVisible = true;
        const recheck = () => {
          if (current.current && !document.hidden && Date.now() - lastCheck.current > 1200) void start('check');
        };
        const observer = new IntersectionObserver(entries => {
          for (const entry of entries) {
            if (!wasVisible && entry.isIntersecting) recheck();
            wasVisible = entry.isIntersecting;
          }
        });
        if (container.current) observer.observe(container.current);
        document.addEventListener('visibilitychange', recheck);
        window.addEventListener('online', recheck);
        return () => {
          alive.current = false;
          observer.disconnect();
          document.removeEventListener('visibilitychange', recheck);
          window.removeEventListener('online', recheck);
          pending.current?.abort();
          pending.current = null;
          busyRef.current = false;
        };
      }, []);

      // Publication and disk activation are separate. A new reader first has
      // to open its own complete library in a second frame on the same origin.
      useEffect(() => {
        if (!loading) return;
        let done = false, disposed = false;
        function failed(reason) {
          if (disposed) return;
          cancel(loading);
          if (!current.current && loading.kind === 'open') {
            finish('');
            void start('recover', { revision: loading.revision });
          } else finish(reason, true);
        }
        async function ready() {
          if (done || disposed) return;
          done = true;
          try {
            if (loading.ticket) {
              const reply = await send('confirm', { revision: loading.revision, ticket: loading.ticket });
              if (reply.kind !== 'confirmed' || reply.meta?.revision !== loading.revision) throw new Error();
            }
            if (disposed) return;
            current.current = loading;
            setActive(loading);
            if (['upgrade', 'project', 'recover'].includes(loading.kind)) setAvailable(null);
            const restored = loading.kind === 'recover' || loading.recovered;
            const text = restored ? '已自动恢复上次可用的版本。' :
              loading.kind === 'open' ? '' : loading.kind === 'upgrade' ? '已升级到 v' + loading.version :
              loading.kind === 'project' ? '项目已同步' : '文献已同步';
            finish(loading.warning || text, !!loading.warning || restored);
            if (loading.kind === 'open') setTimeout(() => { if (alive.current) void start('check'); }, 0);
          } catch { failed('未能确认更新，已取消切换。'); }
        }
        const poll = setInterval(() => {
          const doc = candidate.current?.contentDocument;
          if (!doc?.querySelector('.workspace #main')) return;
          if (loading.requireReady && (doc.documentElement.dataset.bioscopeReady !== loading.version ||
            doc.documentElement.dataset.bioscopeLibrary !== loading.fetchedAt)) return;
          void ready();
        }, 100);
        const deadline = setTimeout(() => {
          if (!done) { done = true; failed('新页面未能启动，已取消切换。'); }
        }, 20000);
        return () => {
          clearInterval(poll);
          clearTimeout(deadline);
          disposed = true;
          if (!done) cancel(loading);
        };
      }, [loading]);

      const meta = active && 'v' + active.version + ' · 近期 ' + active.papers + ' 条 · ' + stamp(active.fetchedAt) + '（北京）';
      return h('section', { ref: container, className: 'bioscope-panel', 'aria-label': '生研观察 BioScope' },
        h('style', null, css),
        h('div', { className: 'bs-bar' },
          h('strong', { className: 'bs-label' }, h(Icon, { size: 19 }), 'BioScope'),
          active && h('span', { className: 'bs-meta', title: (active.pluginVersion ? '插件 v' + active.pluginVersion + ' · ' : active.packaged ? '分享版 · ' : '本机项目 · ') + active.revision }, meta),
          pluginUpdate && h('a', { className: 'bs-external', href: 'https://github.com/Jimmy-ui456/dsh-bioscope/releases/latest',
            target: '_blank', rel: 'noopener noreferrer', title: '打开插件发布页，查看更新说明和安装包' }, '插件 v' + pluginUpdate + ' ↗'),
          h('span', { role: 'status', className: 'bs-status' + (error ? ' bs-error' : '') },
            busy || (error ? error + (active ? ' 当前版本可用。' : '') : message)),
          active && h('a', { className: 'bs-external', target: '_blank', rel: 'noreferrer noopener', href: active.siteUrl }, '公开站 ↗'),
          active && !active.packaged && h('button', { type: 'button', className: 'bs-sync bs-secondary',
            onClick: () => void start('project'), disabled: !!busy }, '同步项目'),
          h('button', { type: 'button', className: 'bs-sync bs-check', disabled: !!busy,
            title: '同步公开文献并检查功能版本，不会启动采集或翻译。',
            onClick: () => void start(active ? 'check' : 'open') }, active ? '同步更新' : '重新打开'),
          active && available && h('button', { type: 'button', className: 'bs-sync bs-install', disabled: !!busy,
            onClick: () => void start('install', available), title: '验证新版阅读器，成功启动后切换。请先保存正在编辑的内容。' },
          '升级至 v' + available.version)),
        h('div', { className: 'bs-desk' },
          h('div', { className: 'bs-reader' },
          !active && h('div', { className: 'bs-placeholder' }, error ? '请检查阅读器目录后重新打开。' : '正在打开本机文献库…'),
          [active, loading].filter(Boolean).map(item => h('iframe', {
            key: item.revision, title: '生研观察工作台', src: item.src, 'data-bs-library': item === active ? '' : undefined,
            ref: item === active ? visible : candidate, style: { visibility: item === active ? 'visible' : 'hidden' },
            allow: 'clipboard-write', referrerPolicy: 'no-referrer',
          }))),
          active && h('iframe', { className: 'bs-side', title: 'AI 伴读', src: '/bioscope/assist/pane.html',
            allow: 'clipboard-write', referrerPolicy: 'no-referrer' })));
    }
    function apply(ctx) {
      ctx.effect(function* () {
        yield ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panel }, Reader));
        yield ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: panel, order: 20, label: () => '生研观察',
        }, Icon));
      }, 'bioscope: reader panel');
    }
    return { inject: ['slots'], apply };
  },
});
