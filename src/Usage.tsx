import { createSignal, createMemo, For, Show, onMount } from "solid-js";
import { RefreshCw } from "lucide-solid";
import { api } from "./state";

interface Day {
  day: string;
  tokens: number;
  requests: number;
  reported: number;
}
interface Stats {
  today: string;
  longest: number;
  cache?: { hits: number; input: number; reports: number };
  days: Day[];
  models: (Day & { provider: string; model: string })[];
}
const colors = [
  "#3385ed",
  "#1b9e76",
  "#9066d9",
  "#e97d41",
  "#e15e7f",
  "#1ea9b8",
  "#927956",
  "#84909d",
];
const modes = ["每日", "每周", "累计"];
const fmt = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 2,
});
const tokens = (n: number) => fmt.format(n);
const dateId = (t: number) => new Date(t).toISOString().slice(0, 10);
const day = 86400000;
const dates = (end: string, count: number) =>
  Array.from({ length: count }, (_, i) =>
    dateId(Date.parse(end) - (count - 1 - i) * day),
  );
const shortDate = (s: string) => s.slice(5).replace("-", "/");
function duration(ms: number) {
  if (ms < 60000) return `${Math.max(1, Math.round(ms / 1000))} 秒`;
  const m = Math.floor(ms / 60000);
  return `${m >= 60 ? Math.floor(m / 60) + " 小时 " : ""}${m % 60} 分钟`;
}
function summary(data: Stats) {
  let run = 0,
    max = 0,
    last = 0,
    total = 0,
    peak = 0,
    reported = 0,
    requests = 0;
  for (const d of data.days) {
    const t = Date.parse(d.day);
    run = t - last === day ? run + 1 : 1;
    last = t;
    max = Math.max(max, run);
    total += d.tokens;
    peak = Math.max(peak, d.tokens);
    reported += d.reported;
    requests += d.requests;
  }
  if (Date.parse(data.today) - last > day) run = 0;
  return {
    reported,
    metrics: [
      {
        name: "累计 Token",
        value: reported || !requests ? tokens(total) : "—",
        detail: total,
      },
      {
        name: "单日峰值",
        value: reported || !requests ? tokens(peak) : "—",
        detail: peak,
      },
      { name: "最长会话", value: requests ? duration(data.longest) : "—" },
      { name: "连续使用", value: `${run} 天` },
      { name: "最长连续", value: `${max} 天` },
    ],
  };
}
function Heatmap(props: { data: Stats }) {
  const [mode, setMode] = createSignal(0),
    [tip, setTip] = createSignal("");
  const weeks = createMemo(() => {
    const { days, today } = props.data;
    const lookup = new Map(days.map((d) => [d.day, d]));
    const count = 52 * 7 + ((new Date(today).getUTCDay() + 6) % 7) + 1;
    const list = dates(today, count);
    let sum = 0;
    return Array.from({ length: 53 }, (_, i) => {
      const week = list.slice(i * 7, i * 7 + 7);
      const rows = week.map((date) => lookup.get(date));
      const total = rows.reduce((s, d) => s + (d?.tokens ?? 0), 0);
      sum += total;
      return {
        days: week,
        rows,
        total,
        sum,
        month: week.find((s) => s.endsWith("-01"))?.slice(5, 7),
      };
    });
  });
  const cells = createMemo(() =>
    weeks().flatMap((w) => {
      if (mode() === 0)
        return w.days.map((date, i) => ({
          date,
          n: w.rows[i]?.tokens ?? 0,
          unknown: !!w.rows[i] && !w.rows[i]?.reported,
        }));
      return [
        {
          date: `${w.days[0]} – ${w.days.at(-1)}`,
          n: mode() === 1 ? w.total : w.sum,
          unknown: false,
        },
      ];
    }),
  );
  const peak = createMemo(() => Math.max(1, ...cells().map((c) => c.n)));
  return (
    <section class="usage-card heatmap">
      <div class="row">
        <h3 class="spacer">Token 活动</h3>
        <div class="stat-switch">
          <For each={modes}>
            {(s, i) => (
              <button
                aria-pressed={mode() === i()}
                onClick={() => {
                  setTip("");
                  setMode(i());
                }}
              >
                {s}
              </button>
            )}
          </For>
        </div>
      </div>
      <div class="heat-scroller">
        <div
          class="heat-grid"
          classList={{ weekly: mode() !== 0 }}
          onPointerLeave={() => setTip("")}
        >
          <For each={cells()}>
            {(c) => {
              const desc = `${c.date} · ${c.unknown ? "未上报" : c.n.toLocaleString() + " Token"}`;
              return (
                <span
                  classList={{ unreported: c.unknown }}
                  aria-label={desc}
                  onPointerEnter={() => setTip(desc)}
                  style={{
                    "--level": c.n
                      ? `${20 + 80 * Math.sqrt(c.n / peak())}%`
                      : "0%",
                  }}
                />
              );
            }}
          </For>
        </div>
        <div class="month-axis">
          <For each={weeks()}>
            {(w, i) => (
              <Show when={w.month && i() < 52}>
                <span style={{ "grid-column": i() + 1 }}>{+w.month!}月</span>
              </Show>
            )}
          </For>
        </div>
      </div>
      <div class="row caption">
        <span class="spacer ellipsis">{tip() || "近 53 周"}</span>少{" "}
        <For each={[0, 25, 50, 75, 100]}>
          {(v) => <i style={{ "--level": v + "%" }} />}
        </For>{" "}
        多
      </div>
    </section>
  );
}

function Charts(props: { data: Stats }) {
  const [range, setRange] = createSignal(7),
    [hover, setHover] = createSignal<number>(),
    [focus, setFocus] = createSignal<number>();
  const days = createMemo(() => dates(props.data.today, range()));
  const series = createMemo(() => {
    const map = new Map<
      string,
      { label: string; points: number[]; total: number }
    >();
    for (const row of props.data.models) {
      const i = days().indexOf(row.day);
      if (i < 0 || !row.reported) continue;
      const id = JSON.stringify([row.provider, row.model]);
      let entry = map.get(id);
      if (!entry) {
        entry = {
          label: [row.provider, row.model].filter(Boolean).join(" / "),
          points: Array(range()).fill(0),
          total: 0,
        };
        map.set(id, entry);
      }
      entry.points[i] += row.tokens;
      entry.total += row.tokens;
    }
    const groups = Array.from(map.values()).sort((a, b) => b.total - a.total);
    if (groups.length > 8) {
      const rest = groups.splice(7);
      groups.push({
        label: `其他 ${rest.length} 个模型`,
        total: rest.reduce((s, g) => s + g.total, 0),
        points: days().map((_, i) => rest.reduce((s, g) => s + g.points[i], 0)),
      });
    }
    return groups.map((g, i) => ({ ...g, color: colors[i] }));
  });
  const max = createMemo(() =>
    Math.max(1, ...series().flatMap((s) => s.points)),
  );
  const total = createMemo(() => series().reduce((n, s) => n + s.total, 0));
  const wheel = createMemo(() => {
    let n = 0;
    return `conic-gradient(${series()
      .map((s) => {
        const start = n;
        n += (s.total / total()) * 100;
        return `${s.color} ${start}% ${n}%`;
      })
      .join(",")})`;
  });
  const x = (i: number) => (i / (range() - 1)) * 720,
    y = (n: number) => 174 - (n / max()) * 162;
  return (
    <>
      <section class="usage-card">
        <div class="row">
          <h3 class="spacer">每日 Token 趋势</h3>
          <div class="stat-switch">
            <For each={[7, 30]}>
              {(n) => (
                <button
                  aria-pressed={range() === n}
                  onClick={() => {
                    setHover(undefined);
                    setFocus(undefined);
                    setRange(n);
                  }}
                >
                  近 {n} 天
                </button>
              )}
            </For>
          </div>
        </div>
        <Show
          when={series().length}
          fallback={<p class="usage-empty">所选时段暂无记录</p>}
        >
          <div class="row wrap legend">
            <For each={series()}>
              {(s, i) => (
                <button
                  aria-pressed={focus() === i()}
                  onClick={() => setFocus(focus() === i() ? undefined : i())}
                >
                  <i style={{ background: s.color }} />
                  <span class="ellipsis" title={s.label}>
                    {s.label}
                  </span>
                </button>
              )}
            </For>
          </div>
          <div
            class="plot"
            onPointerLeave={() => setHover(undefined)}
            onPointerMove={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setHover(
                Math.max(
                  0,
                  Math.min(
                    range() - 1,
                    Math.round(
                      ((e.clientX - r.left) / r.width) * (range() - 1),
                    ),
                  ),
                ),
              );
            }}
          >
            <svg
              viewBox="0 0 720 180"
              preserveAspectRatio="none"
              role="img"
              aria-label={`近 ${range()} 天每日 Token 趋势`}
            >
              <For each={[0, 0.25, 0.5, 0.75, 1]}>
                {(v) => (
                  <line
                    x1="0"
                    x2="720"
                    y1={y(max() * v)}
                    y2={y(max() * v)}
                    stroke="var(--line)"
                    stroke-dasharray="4 4"
                  />
                )}
              </For>
              <For each={series()}>
                {(s, i) => (
                  <polyline
                    fill="none"
                    stroke={s.color}
                    stroke-width="2.2"
                    vector-effect="non-scaling-stroke"
                    opacity={
                      focus() === undefined || focus() === i() ? 1 : 0.14
                    }
                    stroke-linejoin="round"
                    points={s.points.map((n, i) => `${x(i)},${y(n)}`).join(" ")}
                  />
                )}
              </For>
              <Show when={hover() !== undefined}>
                <line
                  x1={x(hover()!)}
                  x2={x(hover()!)}
                  y1="0"
                  y2="180"
                  stroke="var(--muted)"
                />
              </Show>
            </svg>
            <Show when={hover() !== undefined}>
              <div
                class="plot-tip"
                style={{ [hover()! < range() / 2 ? "left" : "right"]: "4%" }}
              >
                {days()[hover()!]}
                <For each={series()}>
                  {(s) => (
                    <div class="row">
                      <i style={{ background: s.color }} />
                      <span class="ellipsis spacer">{s.label}</span>
                      {tokens(s.points[hover()!])}
                    </div>
                  )}
                </For>
              </div>
            </Show>
            <div class="axis">
              <For
                each={days().filter(
                  (_, i) => range() === 7 || i % 5 === 0 || i === 29,
                )}
              >
                {(d) => <span>{shortDate(d)}</span>}
              </For>
            </div>
          </div>
        </Show>
      </section>
      <Show when={total() > 0}>
        <section class="usage-card">
          <h3>模型用量</h3>
          <div class="distribution">
            <div class="donut" style={{ background: wheel() }}>
              <span>
                {tokens(total())}
                <small>Token</small>
              </span>
            </div>
            <div class="spacer">
              <For each={series()}>
                {(s, i) => (
                  <button
                    aria-pressed={focus() === i()}
                    onClick={() => setFocus(focus() === i() ? undefined : i())}
                  >
                    <i style={{ background: s.color }} />
                    <span class="spacer ellipsis" title={s.label}>
                      <span class="ellipsis" title={s.label}>
                        {s.label}
                      </span>
                    </span>
                    <strong title={s.total.toLocaleString()}>
                      {tokens(s.total)}
                    </strong>
                    <small>{((100 * s.total) / total()).toFixed(1)}%</small>
                  </button>
                )}
              </For>
            </div>
          </div>
        </section>
      </Show>
    </>
  );
}
export function Usage() {
  const [data, setData] = createSignal<Stats>(),
    [loading, setLoading] = createSignal(false),
    [error, setError] = createSignal("");
  async function load() {
    if (loading()) return;
    setLoading(true);
    setError("");
    try {
      setData(await api<Stats>("usage"));
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }
  onMount(() => void load());
  const stats = createMemo(() => data() && summary(data()!));
  return (
    <div class="usage-page">
      <div class="row caption">
        <span class="spacer">{data()?.today ?? "正在读取"}</span>
        <button
          disabled={loading()}
          aria-label="刷新使用统计"
          title="刷新使用统计"
          onClick={() => void load()}
        >
          <RefreshCw />
        </button>
      </div>
      <Show when={error()}>
        <div class="danger" role="alert">
          {error()}
        </div>
      </Show>
      <Show when={data()} keyed>
        {(d) => (
          <>
            <div class="usage-card metrics">
              <For each={stats()!.metrics}>
                {(m) => (
                  <div title={m.detail?.toLocaleString()}>
                    <strong>{m.value}</strong>
                    <small>{m.name}</small>
                  </div>
                )}
              </For>
            </div>
            <Show when={d.cache && d.cache.input > 0 ? d.cache : undefined}>
              {(cache) => (
                <div class="usage-card row cache-rate">
                  <h3>输入缓存命中率</h3>
                  <strong>
                    {((cache().hits / cache().input) * 100).toFixed(1)}%
                  </strong>
                  <span class="spacer" />
                  <small
                    title={
                      cache().hits.toLocaleString() +
                      " / " +
                      cache().input.toLocaleString()
                    }
                  >
                    {tokens(cache().hits)} / {tokens(cache().input)} Token
                  </small>
                </div>
              )}
            </Show>
            <Show
              when={stats()!.reported}
              fallback={
                <p class="usage-empty">
                  {d.days.length ? "模型尚未上报用量" : "暂无用量记录"}
                </p>
              }
            >
              <Heatmap data={d} />
              <Charts data={d} />
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}
