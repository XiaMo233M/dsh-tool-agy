/**
 * agy quota widget for the DSH sidebar footer — client half.
 *
 * Mirrors the opencode-go usage row: a horizontal chip with a small ring, a
 * short label and the percentage, plus a click-to-open detail panel.
 *
 * Data comes from the host half over ordinary HTTP routes the plugin registers
 * on the web GUI's `ctx.webServer`, so no RPC bridge is involved.
 *
 * @module dsh-tool-agy
 */
window.__ModuleLoader__.load({
  id: 'dsh-tool-agy',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const MODEL_LABELS = {
      neon: 'Gemini 4 Neon — 规划与推理',
      hydrogen: 'Gemini 4 Hydrogen — 工程实现',
      carbon: 'Gemini 4 Carbon — 快速',
      'claude-sonnet': 'Claude Sonnet 5.5',
      'claude-opus': 'Claude Opus 5.5',
    };

    const MODEL_SHORT = {
      neon: 'Neon',
      hydrogen: 'Hydrogen',
      carbon: 'Carbon',
      'claude-sonnet': 'Sonnet',
      'claude-opus': 'Opus',
    };

    const EFFORTS = ['low', 'medium', 'high', 'xhigh'];

    const C = {
      panel: 'var(--dsw-alias-bg-layer-1, #11151c)',
      surface: 'var(--dsw-alias-bg-layer-1, #171c24)',
      border: 'var(--dsw-alias-border-l1, #28303d)',
      text: 'var(--dsw-alias-label-primary, #e6edf3)',
      dim: 'var(--dsw-alias-label-secondary, #9aa4b2)',
      muted: 'var(--dsw-alias-label-tertiary, #6e7887)',
      hover: 'var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.06))',
      accent: 'var(--dsw-alias-state-business-primary, #4c8bf5)',
      ok: '#3fb950',
      warn: '#d29922',
      danger: '#f85149',
    };

    /** Colour by remaining percentage. */
    function quotaColor(percent) {
      if (percent >= 50) return C.ok;
      if (percent >= 20) return C.warn;
      return C.danger;
    }

    /** Format an ISO reset time; the epoch means unknown. */
    function formatReset(value) {
      if (typeof value !== 'string' || value.length === 0) return '—';
      if (value.startsWith('1970-01-01')) return '—';
      const when = new Date(value);
      if (Number.isNaN(when.getTime())) return '—';
      const pad = (n) => String(n).padStart(2, '0');
      return `${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}:${pad(when.getMinutes())}`;
    }

    /** Chinese label for a quota window. */
    function windowLabel(name) {
      if (typeof name !== 'string') return '额度';
      if (name.startsWith('Weekly')) return '周额度';
      if (name.startsWith('Five Hour')) return '5 小时';
      return name.replace(' Limit Remaining', '');
    }

    /** Short group label. */
    function groupLabel(name) {
      if (typeof name !== 'string') return '';
      if (name.startsWith('Gemini')) return 'Gemini';
      if (name.startsWith('Claude')) return 'Claude';
      return name;
    }

    /**
     * Call one JSON route the host half registered on the web server.
     *
     * A static bundle reaches its host half over ordinary HTTP, so no RPC
     * bridge or generated artifact is involved.
     *
     * @param path - absolute route path.
     * @param init - optional fetch options.
     * @returns the parsed JSON body.
     */
    async function callRoute(path, init) {
      const response = await fetch(path, {
        credentials: 'same-origin',
        headers: { accept: 'application/json', ...(init?.body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...init,
      });
      const text = await response.text();
      let body;
      try {
        body = text.length === 0 ? undefined : JSON.parse(text);
      } catch {
        throw new Error(`agy 后端返回了无法解析的内容（HTTP ${response.status}）`);
      }
      if (!response.ok) {
        throw new Error(body?.error ?? `agy 后端返回 HTTP ${response.status}`);
      }
      return body;
    }

    /** Shared quota state. */
    function useQuota() {
      const [rows, setRows] = React.useState([]);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');
      const [loadedAt, setLoadedAt] = React.useState('');

      const refresh = React.useCallback(async () => {
        setBusy(true);
        setError('');
        try {
          const value = await callRoute('/plugins/agy/quota');
          setRows(Array.isArray(value?.rows) ? value.rows : []);
          const now = new Date();
          const pad = (n) => String(n).padStart(2, '0');
          setLoadedAt(`${pad(now.getHours())}:${pad(now.getMinutes())}`);
        } catch (err) {
          setRows([]);
          setError(String(err?.message ?? err));
        } finally {
          setBusy(false);
        }
      }, []);

      React.useEffect(() => { refresh(); }, [refresh]);
      return { rows, busy, error, loadedAt, refresh };
    }

    /** A 30px ring that carries the percentage itself, so a narrow rail still reads. */
    function Ring({ percent }) {
      const known = Number.isFinite(percent);
      const value = known ? Math.max(0, Math.min(100, percent)) : 0;
      return h('span', {
        style: {
          position: 'relative',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 30,
          height: 30,
          flex: 'none',
        },
      }, [
        h('svg', {
          key: 'ring',
          viewBox: '0 0 30 30',
          width: 30,
          height: 30,
          fill: 'none',
          style: { position: 'absolute', inset: 0, transform: 'rotate(-90deg)' },
        }, [
          h('circle', { key: 't', cx: 15, cy: 15, r: 13, stroke: C.border, strokeWidth: 2 }),
          h('circle', {
            key: 'p',
            cx: 15,
            cy: 15,
            r: 13,
            stroke: quotaColor(value),
            strokeWidth: 2,
            strokeLinecap: 'round',
            pathLength: 100,
            strokeDasharray: `${value} 100`,
          }),
        ]),
        h('span', {
          key: 'k',
          style: {
            fontSize: known ? 10 : 11,
            fontWeight: 700,
            color: known ? quotaColor(value) : C.muted,
            lineHeight: 1,
            fontVariantNumeric: 'tabular-nums',
            letterSpacing: '-0.3px',
          },
        }, known ? String(Math.round(value)) : '–'),
      ]);
    }

    function QuotaChip({ wide }) {
      const quota = useQuota();
      const [open, setOpen] = React.useState(false);
      const chipRef = React.useRef(null);

      const lowest = quota.rows.length > 0
        ? Math.min(...quota.rows.map((item) => (Number.isFinite(item.percent) ? item.percent : 100)))
        : undefined;

      const tooltip = quota.rows.length === 0
        ? 'Antigravity 额度'
        : quota.rows
          .map((item) => `${groupLabel(item.group)} ${windowLabel(item.window)} ${item.percent}%`)
          .join(' · ');

      // Anchor the panel to the chip and let it grow to the right, so a narrow
      // sidebar rail cannot clip it. `fixed` escapes any scroll container.
      const anchor = open ? chipRef.current?.getBoundingClientRect() : undefined;
      const viewportWidth = typeof window === 'undefined' ? 1200 : window.innerWidth;
      const panelWidth = Math.min(320, Math.max(240, viewportWidth - (anchor?.left ?? 60) - 16));
      const detail = open ? h('div', {
        style: {
          position: 'fixed',
          left: Math.round(anchor?.left ?? 60),
          bottom: Math.round((typeof window === 'undefined' ? 0 : window.innerHeight) - (anchor?.top ?? 0) + 8),
          width: panelWidth,
          boxSizing: 'border-box',
          padding: 12,
          borderRadius: 10,
          border: `1px solid ${C.border}`,
          background: C.surface,
          boxShadow: '0 12px 32px rgba(0,0,0,0.45)',
          zIndex: 40,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        },
      }, [
        h('div', {
          key: 'head',
          style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' },
        }, [
          h('span', { key: 't', style: { fontSize: 13, fontWeight: 600, color: C.text } }, 'Antigravity 额度'),
          h('button', {
            key: 'r',
            type: 'button',
            onClick: (event) => { event.stopPropagation(); quota.refresh(); },
            disabled: quota.busy,
            style: {
              border: `1px solid ${C.border}`,
              background: 'transparent',
              color: quota.busy ? C.muted : C.text,
              borderRadius: 6,
              fontSize: 11,
              padding: '3px 10px',
              cursor: quota.busy ? 'default' : 'pointer',
            },
          }, quota.busy ? '查询中…' : '刷新'),
        ]),
        quota.loadedAt.length > 0
          ? h('div', { key: 'ts', style: { fontSize: 11, color: C.muted, marginTop: -6 } }, `更新于 ${quota.loadedAt}`)
          : null,
        quota.error.length > 0
          ? h('div', { key: 'e', style: { fontSize: 11, color: C.danger, wordBreak: 'break-word' } }, quota.error)
          : null,
        quota.rows.length === 0 && quota.error.length === 0 && !quota.busy
          ? h('div', { key: 'n', style: { fontSize: 11, color: C.muted } }, '暂无数据')
          : null,
        ...quota.rows.map((item, index) => h('div', {
          key: `q-${index}`,
          style: { display: 'flex', flexDirection: 'column', gap: 5 },
        }, [
          h('div', {
            key: 'l',
            style: { display: 'flex', alignItems: 'baseline', gap: 6, fontSize: 12, flexWrap: 'wrap' },
          }, [
            h('span', { key: 'g', style: { color: C.text, fontWeight: 500 } }, groupLabel(item.group)),
            h('span', { key: 'w', style: { color: C.dim } }, windowLabel(item.window)),
            h('span', { key: 's', style: { flex: 1 } }),
            h('span', { key: 'r', style: { color: C.muted, fontSize: 11 } }, formatReset(item.resetsAt)),
            h('span', {
              key: 'p',
              style: { color: quotaColor(item.percent), fontWeight: 600, minWidth: 40, textAlign: 'right' },
            }, `${item.percent}%`),
          ]),
          h('div', {
            key: 'b',
            style: { height: 4, background: C.border, borderRadius: 999, overflow: 'hidden' },
          }, h('div', {
            style: {
              width: `${Math.max(0, Math.min(100, item.percent))}%`,
              height: '100%',
              background: quotaColor(item.percent),
              borderRadius: 999,
            },
          })),
        ])),
      ]) : null;

      // Wide sidebar: ring + label + percent, like the cost row.
      return h('div', { style: { position: 'relative', display: 'flex', width: '100%' } }, [
        h('button', {
          key: 'chip',
          ref: chipRef,
          type: 'button',
          onClick: () => setOpen((v) => !v),
          title: tooltip,
          'aria-label': tooltip,
          'aria-expanded': open,
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 7,
            width: '100%',
            height: 34,
            padding: wide ? '0 8px' : 0,
            justifyContent: wide ? 'flex-start' : 'center',
            border: 0,
            borderRadius: 8,
            background: open ? C.hover : 'transparent',
            color: C.text,
            cursor: 'pointer',
          },
        }, [
          h(Ring, { key: 'r', percent: lowest }),
          wide
            ? h('span', {
              key: 'lab',
              style: {
                fontSize: 12,
                color: C.dim,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              },
            }, Number.isFinite(lowest) ? `Antigravity ${Math.round(lowest)}%` : 'Antigravity')
            : null,
        ]),
        detail,
      ]);
    }

    function row(label, child) {
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } }, [
        h('div', { key: 'l', style: { fontSize: 12, color: C.dim } }, label),
        child,
      ]);
    }

    function SettingsPage() {
      const [settings, setSettings] = React.useState({ model: 'hydrogen', effort: 'high', cwd: '' });
      const [info, setInfo] = React.useState(null);
      const [status, setStatus] = React.useState({ kind: '', text: '' });
      const [dirty, setDirty] = React.useState(false);
      const [autoRefresh, setAutoRefresh] = React.useState(false);
      const quota = useQuota();

      const load = React.useCallback(async () => {
        try {
          const value = await callRoute('/plugins/agy/settings');
          if (value !== null && typeof value === 'object') {
            setSettings({
              model: typeof value.model === 'string' ? value.model : 'hydrogen',
              effort: typeof value.effort === 'string' ? value.effort : 'high',
              cwd: typeof value.cwd === 'string' ? value.cwd : '',
            });
            setInfo(value);
            setDirty(false);
          }
        } catch (error) {
          setStatus({ kind: 'error', text: `读取设置失败：${String(error?.message ?? error)}` });
        }
      }, []);

      React.useEffect(() => { load(); }, [load]);

      // Optional background refresh, so an open page stays honest.
      React.useEffect(() => {
        if (!autoRefresh) return undefined;
        const timer = window.setInterval(() => { quota.refresh(); }, 60000);
        return () => window.clearInterval(timer);
      }, [autoRefresh, quota]);

      const edit = React.useCallback((patch) => {
        setSettings((current) => ({ ...current, ...patch }));
        setDirty(true);
      }, []);

      const save = React.useCallback(async () => {
        setStatus({ kind: 'busy', text: '保存中…' });
        try {
          await callRoute('/plugins/agy/settings', {
            method: 'POST',
            body: JSON.stringify({ model: settings.model, effort: settings.effort, cwd: settings.cwd }),
          });
          setDirty(false);
          setStatus({ kind: 'ok', text: '已保存' });
          window.setTimeout(() => {
            setStatus((current) => (current.kind === 'ok' ? { kind: '', text: '' } : current));
          }, 2400);
        } catch (error) {
          setStatus({ kind: 'error', text: `保存失败：${String(error?.message ?? error)}` });
        }
      }, [settings]);

      const section = (title, children, extra) => h('div', {
        key: title,
        style: {
          background: C.panel,
          border: `1px solid ${C.border}`,
          borderRadius: 8,
          padding: 14,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        },
      }, [
        h('div', {
          key: 't',
          style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
        }, [
          h('span', { key: 'l', style: { fontSize: 13, fontWeight: 600, color: C.text } }, title),
          extra ?? null,
        ]),
        ...children,
      ]);

      const facts = [];
      if (info !== null) {
        facts.push(['CLI', info.command ?? 'agy']);
        facts.push(['超时', `${Math.round((info.turnTimeoutMs ?? 0) / 1000)} 秒`]);
        facts.push(['代理', info.proxied ? '仅 CLI 子进程' : '未设置']);
        facts.push(['模型', `${Array.isArray(info.models) ? info.models.length : 0} 个可选`]);
      }

      const statusColor = status.kind === 'error' ? C.danger : status.kind === 'ok' ? C.ok : C.dim;

      return h('div', {
        style: { display: 'flex', flexDirection: 'column', gap: 14, color: C.text, padding: 4 },
      }, [
        h('div', {
          key: 'intro',
          style: { display: 'flex', flexDirection: 'column', gap: 6 },
        }, [
          h('div', { key: 'h', style: { fontSize: 14, fontWeight: 600 } }, 'Antigravity'),
          h('div', {
            key: 'p',
            style: { fontSize: 12, color: C.dim, lineHeight: 1.6 },
          }, 'agy 工具通过官方 Antigravity CLI 的 ACP 接口委派一件独立任务。它走你的 Google AI Pro / Ultra 订阅额度，不产生 API 计费。'
            + '除非被明确的指令要求，智能体不会调用它。'),
        ]),

        info === null ? null : section('运行状态', [
          h('div', {
            key: 'grid',
            style: {
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
              gap: 8,
            },
          }, facts.map(([label, value]) => h('div', {
            key: label,
            style: {
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              padding: '7px 10px',
              borderRadius: 6,
              background: C.surface,
              border: `1px solid ${C.border}`,
              minWidth: 0,
            },
          }, [
            h('span', {
              key: 'k',
              style: { fontSize: 10, color: C.muted, textTransform: 'uppercase', letterSpacing: '0.04em' },
            }, label),
            h('span', {
              key: 'v',
              title: value,
              style: {
                fontSize: 12,
                color: C.text,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                fontVariantNumeric: 'tabular-nums',
              },
            }, value),
          ]))),
        ]),

        section('默认参数', [
          row('默认模型', h('select', {
            key: 'm',
            value: settings.model,
            onChange: (e) => edit({ model: e.target.value }),
            style: {
              background: C.panel,
              color: C.text,
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              padding: '7px 10px',
              fontSize: 13,
              width: '100%',
            },
          }, Object.entries(MODEL_LABELS).map(([id, label]) => h('option', { key: id, value: id }, label)))),
          row('默认思考强度', h('div', {
            key: 'e',
            style: { display: 'flex', border: `1px solid ${C.border}`, borderRadius: 6, overflow: 'hidden' },
          }, EFFORTS.map((level, index) => h('button', {
            key: level,
            type: 'button',
            onClick: () => edit({ effort: level }),
            style: {
              flex: 1,
              padding: '7px 0',
              fontSize: 12,
              cursor: 'pointer',
              border: 'none',
              background: settings.effort === level ? 'rgba(76,139,245,0.18)' : C.panel,
              color: settings.effort === level ? C.accent : C.dim,
              borderRight: index === EFFORTS.length - 1 ? 'none' : `1px solid ${C.border}`,
              fontWeight: settings.effort === level ? 600 : 400,
            },
          }, level)))),
          row('默认工作目录', h('input', {
            key: 'c',
            type: 'text',
            value: settings.cwd,
            placeholder: info?.defaultCwd ?? '留空则使用当前工作目录',
            onChange: (e) => edit({ cwd: e.target.value }),
            style: {
              background: C.panel,
              color: C.text,
              border: `1px solid ${C.border}`,
              borderRadius: 6,
              padding: '7px 10px',
              fontSize: 13,
              width: '100%',
              boxSizing: 'border-box',
            },
          })),
          h('div', { key: 'a', style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } }, [
            h('button', {
              key: 's',
              type: 'button',
              onClick: save,
              disabled: status.kind === 'busy' || !dirty,
              style: {
                background: dirty ? C.accent : C.border,
                color: dirty ? '#fff' : C.muted,
                border: 'none',
                borderRadius: 6,
                padding: '7px 18px',
                fontSize: 13,
                cursor: dirty ? 'pointer' : 'default',
                opacity: status.kind === 'busy' ? 0.7 : 1,
              },
            }, dirty ? '保存' : '已保存'),
            dirty ? h('span', { key: 'd', style: { fontSize: 11, color: C.warn } }, '有未保存的改动') : null,
            status.text.length > 0
              ? h('span', { key: 'x', style: { fontSize: 12, color: statusColor } }, status.text)
              : null,
          ]),
        ]),

        section(
          '订阅额度',
          [
            quota.error.length > 0
              ? h('div', { key: 'e', style: { fontSize: 12, color: C.danger } }, quota.error)
              : null,
            quota.rows.length === 0 && quota.error.length === 0 && !quota.busy
              ? h('div', { key: 'n', style: { fontSize: 12, color: C.muted } }, '暂无数据')
              : null,
            ...quota.rows.map((item, index) => h('div', {
              key: `q-${index}`,
              style: { display: 'flex', flexDirection: 'column', gap: 5 },
            }, [
              h('div', {
                key: 'l',
                style: { display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 12, flexWrap: 'wrap' },
              }, [
                h('span', { key: 'g', style: { color: C.text } }, item.group),
                h('span', { key: 's1', style: { color: C.muted } }, '·'),
                h('span', { key: 'w', style: { color: C.dim } }, windowLabel(item.window)),
                h('span', { key: 'sp', style: { flex: 1 } }),
                h('span', { key: 'r', style: { color: C.muted } }, `重置 ${formatReset(item.resetsAt)}`),
                h('span', {
                  key: 'p',
                  style: { color: quotaColor(item.percent), fontWeight: 600, minWidth: 40, textAlign: 'right' },
                }, `${item.percent}%`),
              ]),
              h('div', {
                key: 'b',
                style: { height: 4, background: C.border, borderRadius: 999, overflow: 'hidden' },
              }, h('div', {
                style: {
                  width: `${Math.max(0, Math.min(100, item.percent))}%`,
                  height: '100%',
                  background: quotaColor(item.percent),
                  borderRadius: 999,
                },
              })),
            ])),
            h('div', {
              key: 'foot',
              style: { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginTop: 2 },
            }, [
              h('button', {
                key: 'r',
                type: 'button',
                onClick: quota.refresh,
                disabled: quota.busy,
                style: {
                  background: C.panel,
                  color: quota.busy ? C.muted : C.text,
                  border: `1px solid ${C.border}`,
                  borderRadius: 6,
                  padding: '4px 12px',
                  fontSize: 12,
                  cursor: quota.busy ? 'default' : 'pointer',
                },
              }, quota.busy ? '查询中…' : '刷新'),
              h('label', {
                key: 'auto',
                style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: C.dim, cursor: 'pointer' },
              }, [
                h('input', {
                  key: 'cb',
                  type: 'checkbox',
                  checked: autoRefresh,
                  onChange: (e) => setAutoRefresh(e.target.checked),
                }),
                '每分钟自动刷新',
              ]),
              quota.loadedAt.length > 0
                ? h('span', {
                  key: 'ts',
                  style: { fontSize: 11, color: C.muted, marginLeft: 'auto' },
                }, `更新于 ${quota.loadedAt}`)
                : null,
            ]),
          ],
          h('button', {
            key: 'reload',
            type: 'button',
            onClick: load,
            style: {
              border: `1px solid ${C.border}`,
              background: 'transparent',
              color: C.dim,
              borderRadius: 6,
              fontSize: 11,
              padding: '3px 10px',
              cursor: 'pointer',
            },
          }, '重新读取'),
        ),
      ]);
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'agy',
          order: 90,
          label: 'Antigravity',
        }, () => h(SettingsPage, null)));

        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action',
          id: 'agy-quota',
          order: 20,
          label: 'Antigravity 额度',
        }, (props) => h(QuotaChip, { wide: props?.wide })));
      },
    };
  },
});
