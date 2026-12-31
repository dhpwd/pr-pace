// The report's browser code, inlined into the page with ../time.js – see
// "Implementation constraints" in docs/specs/v1.md.
import {
  addDays,
  addMonths,
  dayOf,
  daysBetween,
  isDay,
  parseDay,
  periodOf,
  periodsBetween,
  startOfDay,
  zoneFormatter,
} from "../time.js";

/**
 * @typedef {import('../scan.js').ScanResult} ScanResult
 * @typedef {import('../scan.js').PrResult} PrResult
 * @typedef {import('../scan.js').RepoResult} RepoResult
 * @typedef {import('../time.js').Period} Period
 * @typedef {'prs' | 'weighted' | 'median' | 'lines' | 'reverts'} Metric
 * @typedef {'none' | 'repo' | 'author'} Split
 * @typedef {'30d' | '90d' | '12m' | 'all' | 'custom'} Preset
 * @typedef {PrResult & { day: string, authorKey: string }} Row
 * @typedef {{ from: string, to: string }} Range
 * @typedef {{ preset: Preset, from: string, to: string, period: Period, metric: Metric, split: Split, hiddenRepos: string[] }} View
 * @typedef {{ key: string, label: string, colour: string, rank: number }} Series rank orders series, "Other" last
 * @typedef {{ count: number, weighted: number, median: number | null, lines: number, reverted: number }} Totals
 * @typedef {{ series: Series, totals: Totals, value: number | null }} Part
 * @typedef {{ key: string, rows: Row[], totals: Totals, value: number | null, parts: Part[], average: number | null }} Column
 * @typedef {{ range: Range, prs: PrResult[], weighted: number, pace: number }} PaceWindow prs are those PR pace counts, and weighted their unrounded sum
 * @typedef {{ end: string, pace: number | null }} PaceBar a window by its last day, with null for one that starts before the PR history
 * @typedef {{ bars: PaceBar[], change: string | null, notes: string[] }} PaceBlock
 *
 * @typedef {object} MetricDef
 * @property {string} label the control option, chart title, tile label and single-series legend entry, and weighted PRs' PR list column header
 * @property {string} note the chart note
 * @property {string | null} tileNote
 * @property {(totals: Totals) => number | null} value
 * @property {boolean} stacks false draws a split side by side and pools the moving average's four periods
 * @property {string} averageLabel
 * @property {number} minStep the smallest axis tick step, so compact tick labels never repeat
 * @property {number | null} decimals for display outside axis ticks. null shows whole numbers whole and anything else to one decimal
 * @property {boolean} rate a share of PRs reverted: shown as a percent, its change in points and its fraction of PRs beside it
 * @property {'up' | 'down' | 'none'} tone which way is good, or "none" for a figure that's context, not a target
 * @property {(column: Column) => string} summary the PR list's summary line
 */

/**
 * A PR's size-weighted count, from its lines rather than the scan's rounded
 * `weighted_prs` – see "Lines changed" in docs/specs/v1.md.
 * @param {number} lines
 */
export function weightOf(lines) {
  return Math.sqrt(lines / 100);
}

/**
 * The median of the counted PRs' lines, or null when there are none.
 * @param {{ is_revert: boolean, lines: number }[]} rows
 * @returns {number | null}
 */
export function medianLines(rows) {
  const sizes = rows
    .filter((row) => !row.is_revert)
    .map((row) => row.lines)
    .sort((a, b) => a - b);
  if (sizes.length === 0) return null;
  const mid = Math.floor(sizes.length / 2);
  return sizes.length % 2 === 1
    ? sizes[mid]
    : (sizes[mid - 1] + sizes[mid]) / 2;
}

/**
 * Totals over the counted PRs: revert PRs are left out of every figure.
 * @param {Pick<Row, "is_revert" | "reverted_by" | "lines">[]} rows
 * @returns {Totals}
 */
export function totalsOf(rows) {
  const totals = {
    count: 0,
    weighted: 0,
    median: medianLines(rows),
    lines: 0,
    reverted: 0,
  };
  for (const row of rows) {
    if (row.is_revert) continue;
    totals.count++;
    totals.weighted += weightOf(row.lines);
    totals.lines += row.lines;
    if (row.reverted_by) totals.reverted++;
  }
  return totals;
}

/**
 * The report's metrics, in display order – see "HTML report" in
 * docs/specs/v1.md.
 * @returns {Record<Metric, MetricDef>}
 */
export function metrics() {
  const prCount = (/** @type {Totals} */ t) =>
    `${t.count} PR${t.count === 1 ? "" : "s"}`;
  const revertRate = (/** @type {Totals} */ t) =>
    t.count === 0 ? null : t.reverted / t.count;
  const present = (/** @type {Column} */ column) =>
    column.parts.filter((part) => part.totals.count > 0);
  return {
    prs: {
      label: "PRs",
      note: "Revert PRs aren't counted.",
      tileNote: null,
      value: (totals) => totals.count,
      stacks: true,
      averageLabel: "4-period average",
      minStep: 1,
      decimals: null,
      rate: false,
      tone: "up",
      summary: (column) => prCount(column.totals),
    },
    weighted: {
      label: "Weighted PRs",
      note: "Each PR counts √(lines ÷ 100): a 100-line PR counts 1, a 400-line PR counts 2. Revert PRs aren't counted.",
      tileNote: null,
      value: (totals) => totals.weighted,
      stacks: true,
      averageLabel: "4-period average",
      minStep: 0.1,
      decimals: 2,
      rate: false,
      tone: "up",
      summary: (column) =>
        `${prCount(column.totals)} · ${formatMetric(column.totals.weighted, "weighted")} weighted PRs`,
    },
    median: {
      label: "Median PR size",
      note: "Lines changed by the middle PR. Context for reading PRs and size-weighted PRs – did PRs get bigger or smaller? Not a target.",
      tileNote: null,
      value: (totals) => totals.median,
      stacks: false,
      averageLabel: "4-period median",
      minStep: 1,
      // Whole lines, half up – see "HTML report" in docs/specs/v1.md.
      decimals: 0,
      rate: false,
      tone: "none",
      summary: (column) => {
        const bySeries = present(column).map(
          (part) =>
            `${part.series.label} ${formatMetric(part.totals.median, "median")}`,
        );
        return column.totals.median === null
          ? prCount(column.totals)
          : `${prCount(column.totals)} · median ${formatMetric(column.totals.median, "median")} lines` +
              (bySeries.length > 0 ? ` (${bySeries.join(", ")})` : "");
      },
    },
    lines: {
      label: "Lines changed",
      note: "Added + removed, leaving out the excluded files.",
      tileNote: null,
      value: (totals) => totals.lines,
      stacks: true,
      averageLabel: "4-period average",
      minStep: 0,
      decimals: null,
      rate: false,
      tone: "up",
      summary: (column) =>
        `${prCount(column.totals)} · ${formatNumber(column.totals.lines)} lines changed`,
    },
    reverts: {
      label: "Revert rate",
      note: "Recent periods understate the revert rate: their PRs have had less time to be reverted.",
      tileNote: "recent PRs have had less time to be reverted",
      value: revertRate,
      stacks: false,
      averageLabel: "4-period average",
      minStep: 0.01,
      decimals: null,
      rate: true,
      tone: "down",
      summary: (column) => {
        const bySeries = present(column).map(
          (part) =>
            `${part.series.label} ${part.totals.reverted} of ${part.totals.count}`,
        );
        return (
          `${column.totals.reverted} of ${prCount(column.totals)} reverted = ${formatMetric(revertRate(column.totals), "reverts")}` +
          (bySeries.length > 0 ? ` (${bySeries.join(", ")})` : "")
        );
      },
    },
  };
}

/**
 * Presets count back from when the scan ran, so a saved report always shows
 * the same numbers.
 * @param {Preset} preset
 * @param {{ generatedDay: string, firstDay: string, endDay: string }} bounds
 * @returns {Range}
 */
export function presetRange(preset, bounds) {
  const to = bounds.generatedDay;
  if (preset === "30d") return paceRange(to);
  if (preset === "90d") return { from: addDays(to, -89), to };
  if (preset === "12m") return { from: addDays(addMonths(to, -12), 1), to };
  return { from: bounds.firstDay, to: bounds.endDay };
}

/**
 * The range of equal length just before `range`.
 * @param {Range} range
 * @returns {Range}
 */
export function previousRange(range) {
  const length = daysBetween(range.from, range.to) + 1;
  return { from: addDays(range.from, -length), to: addDays(range.from, -1) };
}

/**
 * The 30 days to `today`, which PR pace, the direct-commits figures and the
 * report's "30 days" preset all cover.
 * @param {string} today the scan's run day
 * @returns {Range}
 */
export function paceRange(today) {
  return { from: addDays(today, -29), to: today };
}

/**
 * The rows merged in `range`, first and last day included.
 * @param {Row[]} rows
 * @param {Range} range
 */
export function rowsIn(rows, range) {
  return rows.filter((row) => row.day >= range.from && row.day <= range.to);
}

/**
 * Whether an instant falls in `range`, first and last day included.
 * @param {Range} range
 * @param {Intl.DateTimeFormat} formatter
 * @returns {(ms: number) => boolean}
 */
export function rangeHolds(range, formatter) {
  const from = startOfDay(range.from, formatter);
  const to = startOfDay(addDays(range.to, 1), formatter);
  return (ms) => ms >= from && ms < to;
}

/**
 * PR pace over the last `count` 30-day windows, oldest first, the newest
 * ending on `today` – see "PR pace" in docs/specs/v1.md. The share line and
 * the report's block both come from this. It sums in the order `prs` come in,
 * as a float sum's last bits depend on it and could move a printed figure.
 * @param {PrResult[]} prs in the scan's order
 * @param {string} today the scan's run day
 * @param {Intl.DateTimeFormat} formatter
 * @param {number} count
 * @returns {PaceWindow[]}
 */
export function paceWindows(prs, today, formatter, count) {
  /** @type {PaceWindow[]} */
  const windows = [];
  let range = paceRange(today);
  while (windows.length < count) {
    const holds = rangeHolds(range, formatter);
    const counted = prs.filter(
      (pr) =>
        pr.is_revert === false &&
        pr.reverted_by === null &&
        holds(Date.parse(pr.merged_at)),
    );
    const weighted = counted.reduce((sum, pr) => sum + weightOf(pr.lines), 0);
    windows.unshift({
      range,
      prs: counted,
      weighted,
      pace: (weighted * 7) / 30,
    });
    range = previousRange(range);
  }
  return windows;
}

/**
 * A PR pace figure as the share line prints it.
 * @param {number} pace
 */
export function formatPace(pace) {
  return pace.toFixed(1);
}

/**
 * The central 90% range for the ratio of two windows' PR pace at a steady
 * pace, or null below the 20 PRs it needs – see "PR pace block" in
 * docs/specs/v1.md.
 * @param {PrResult[]} prs the PRs PR pace counts in both windows
 * @returns {{ low: number, high: number } | null}
 */
export function steadyRange(prs) {
  const sized = prs.filter((pr) => pr.lines > 0);
  if (sized.length < 20) return null;
  const { lines, weighted } = totalsOf(sized);
  const spread = (1.645 * 2 * Math.sqrt(lines / 100)) / weighted;
  return { low: Math.exp(-spread), high: Math.exp(spread) };
}

/**
 * The day of the scan's earliest PR, revert PRs included, or `today` when it
 * has none before that.
 * @param {Row[]} rows
 * @param {string} today
 */
export function earliestDay(rows, today) {
  return rows.reduce((min, row) => (row.day < min ? row.day : min), today);
}

/**
 * The PR pace block's figures and lines – see "PR pace block" in
 * docs/specs/v1.md, which gives the order the cases are checked in.
 * @param {Row[]} rows every PR in the scan, in its order
 * @param {string} today the scan's run day
 * @param {Intl.DateTimeFormat} formatter
 * @returns {PaceBlock}
 */
export function paceBlock(rows, today, formatter) {
  const windows = paceWindows(rows, today, formatter, 6);
  const earliest = earliestDay(rows, today);
  // The newest always shows its figure, so it equals the share line's even
  // when the first PR is under 30 days old.
  const bars = windows.map(({ range, pace }) => ({
    end: range.to,
    pace: range.to !== today && range.from < earliest ? null : pace,
  }));
  const [previous, latest] = windows.slice(-2);
  if (bars[bars.length - 2].pace === null) {
    return {
      bars,
      change: null,
      notes: ["Not enough PR history to compare with the previous 30 days."],
    };
  }

  const notes = [
    "Time off, a few large PRs or splitting work into smaller PRs all move this figure, so read it beside PR count, median PR size and lines changed. It can't tell you whether you built more, or why.",
    "Recent PRs have had less time to be reverted, and the last day is incomplete.",
  ];
  if (previous.weighted === 0) return { bars, change: null, notes };
  const diff = differenceOf(latest.weighted, previous.weighted);
  const change = `${changeText(diff, percentText(diff, previous.weighted))} vs previous 30 days`;
  if (latest.weighted === 0) return { bars, change, notes };

  const steady = steadyRange([...previous.prs, ...latest.prs]);
  const percent = (/** @type {number} */ ratio) =>
    formatNumber(Math.abs(Math.round((ratio - 1) * 100)));
  notes.unshift(
    steady === null
      ? "Too few PRs in these 60 days to say what a steady pace would give."
      : `At a steady pace, about nine changes in ten would fall between −${percent(steady.low)}% and +${percent(steady.high)}%. A change inside that range fits a steady pace.`,
  );
  return { bars, change, notes };
}

/**
 * "12 direct commits (3,400 lines)" for the direct commits left out of the
 * scan's 30 days, or null when there are none or the scan doesn't record
 * them.
 * @param {Pick<RepoResult, "direct_commits_30d" | "direct_lines_30d">[]} repos
 * @param {(n: number) => string} format
 * @returns {string | null}
 */
export function directCommitsText(repos, format) {
  let commits = 0;
  let lines = 0;
  for (const repo of repos) {
    commits += repo.direct_commits_30d ?? 0;
    lines += repo.direct_lines_30d ?? 0;
  }
  if (commits === 0) return null;
  return `${format(commits)} direct commit${commits === 1 ? "" : "s"} (${format(lines)} line${lines === 1 ? "" : "s"})`;
}

/**
 * The report's direct-commits notice, or null when there's nothing to say.
 * `pace` says the same on stderr (`directCommitsLine` in src/pace.js). Its PR
 * lines are the Lines changed tile's on the "30 days" preset.
 * @param {RepoResult[]} repos
 * @param {Row[]} rows
 * @param {string} today the scan's run day
 * @param {boolean} inBlock whether the PR pace block, which gives the dates, shows above it
 * @returns {string | null}
 */
export function directNotice(repos, rows, today, inBlock) {
  const direct = directCommitsText(repos, formatNumber);
  if (direct === null) return null;
  const { lines } = totalsOf(rowsIn(rows, paceRange(today)));
  const days = inBlock
    ? "these 30 days"
    : `the 30 days to ${dayLabel(today, true)}`;
  return `Not counted: ${direct} in ${days}, beside ${formatNumber(lines)} line${lines === 1 ? "" : "s"} changed in PRs. Only PRs count, and some may be rebase-merged PRs.`;
}

/**
 * What the PR pace card shows.
 * @param {ScanResult} scan
 * @param {Row[]} rows
 * @param {string} today the scan's run day
 * @param {Intl.DateTimeFormat} formatter
 * @param {{ block: boolean, notice: boolean }} shows which of the two this scan may have
 * @returns {{ block: PaceBlock | null, notice: string | null }}
 */
export function paceCard(scan, rows, today, formatter, shows) {
  return {
    block: shows.block ? paceBlock(rows, today, formatter) : null,
    notice: shows.notice
      ? directNotice(scan.repos, rows, today, shows.block)
      : null,
  };
}

/**
 * Colours follow the entity, not the current filter. Up to eight entities get
 * a hue each by PR count over the whole scan. Past eight, the top seven do and
 * the rest share "Other".
 * @param {Row[]} rows
 * @param {(row: Row) => string} keyOf
 * @param {(row: Row) => string} labelOf
 * @returns {Map<string, Series>}
 */
export function assignSeries(rows, keyOf, labelOf) {
  /** @type {Map<string, { key: string, label: string, count: number }>} */
  const counts = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    const entry = counts.get(key) ?? { key, label: labelOf(row), count: 0 };
    if (!row.is_revert) entry.count++;
    counts.set(key, entry);
  }
  const ranked = [...counts.values()].sort(
    (a, b) => b.count - a.count || a.label.localeCompare(b.label),
  );
  const named = ranked.length <= 8 ? ranked : ranked.slice(0, 7);
  /** @type {Map<string, Series>} */
  const series = new Map();
  named.forEach((entry, i) => {
    series.set(entry.key, {
      key: entry.key,
      label: entry.label,
      colour: `var(--series-${i + 1})`,
      rank: i,
    });
  });
  return series;
}

/**
 * Each author's name on their latest PR, so someone who changed their git
 * name shows under the one they use now. A name equal, ignoring case, to the
 * login of the author's GitHub no-reply address is skipped when they have
 * another, as an agent's trailer or a merge PR's branch tip can name them by
 * login. The login pattern repeats `noReplyParts` in src/scan.js, which inlined
 * code can't import. The CLI's warnings and `pace --all-authors` lines name
 * authors with this too (`authorCounts` in src/scan.js, `authorPaceLines` in
 * src/pace.js). A later row for a key replaces an earlier
 * one's name, so this relies on the rows running oldest first, as the scan's
 * PRs do – see "JSON output" in docs/specs/v1.md.
 * @param {Pick<Row, "authorKey" | "author_name">[]} rows
 * @returns {Map<string, string>}
 */
export function latestNames(rows) {
  /** @type {Map<string, string>} */
  const names = new Map();
  for (const row of rows) {
    const key = row.authorKey;
    const login = /^(?:(\d+)\+)?([^@]+)@users\.noreply\.github\.com$/.exec(
      key,
    )?.[2];
    const kept = names.get(key)?.toLowerCase();
    const isLogin = row.author_name.toLowerCase() === login;
    if (isLogin && kept !== undefined && kept !== login) continue;
    names.set(key, row.author_name);
  }
  return names;
}

/**
 * One column per period with its rows, per-series parts and the 4-period
 * moving average of the total. For a metric that doesn't stack the average
 * pools the four periods: reverted ÷ PRs, or the median PR, across them.
 * @param {Row[]} rows
 * @param {string[]} periodKeys
 * @param {Period} period
 * @param {Metric} metric
 * @param {((row: Row) => Series) | null} seriesOf
 * @returns {{ columns: Column[], series: Series[] }}
 */
export function chartModel(rows, periodKeys, period, metric, seriesOf) {
  const def = metrics()[metric];
  /** @type {Map<string, Row[]>} */
  const byPeriod = new Map(periodKeys.map((key) => [key, []]));
  for (const row of rows) byPeriod.get(periodOf(row.day, period))?.push(row);

  /** @type {Map<string, Series>} */
  const present = new Map();
  if (seriesOf) {
    for (const row of rows) {
      if (!row.is_revert) present.set(seriesOf(row).key, seriesOf(row));
    }
  }
  const series = [...present.values()].sort((a, b) => a.rank - b.rank);

  /** @type {Column[]} */
  const columns = periodKeys.map((key) => {
    const periodRows = byPeriod.get(key) ?? [];
    const totals = totalsOf(periodRows);
    const parts = series.map((s) => {
      const partTotals = totalsOf(
        periodRows.filter((row) => seriesOf && seriesOf(row).key === s.key),
      );
      return {
        series: s,
        totals: partTotals,
        value: def.value(partTotals),
      };
    });
    return {
      key,
      rows: periodRows,
      totals,
      value: def.value(totals),
      parts,
      average: null,
    };
  });

  columns.forEach((column, i) => {
    if (i < 3) return;
    const window = columns.slice(i - 3, i + 1);
    column.average = def.stacks
      ? window.reduce((sum, c) => sum + (c.value ?? 0), 0) / 4
      : def.value(totalsOf(window.flatMap((c) => c.rows)));
  });
  return { columns, series };
}

/**
 * @param {number} max
 * @param {Metric} metric
 * @returns {{ step: number, max: number }}
 */
export function niceTicks(max, metric) {
  const def = metrics()[metric];
  if (!(max > 0))
    return def.rate ? { step: 0.25, max: 1 } : { step: 1, max: 4 };
  const rough = max / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const scaled = rough / power;
  const step = Math.max(
    def.minStep,
    (scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10) * power,
  );
  return { step, max: Math.ceil(max / step - 1e-9) * step };
}

/**
 * @param {number} n
 * @param {number} [decimals]
 */
export function formatNumber(n, decimals = 0) {
  return n.toLocaleString("en-GB", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/**
 * @param {number | null} value
 * @param {Metric} metric
 * @param {boolean} [compact] shorter form for axis ticks
 */
export function formatMetric(value, metric, compact = false) {
  if (value === null) return "–";
  const def = metrics()[metric];
  if (def.rate) {
    const pct = Math.round(value * 1000) / 10;
    return `${formatNumber(pct, compact || Number.isInteger(pct) ? 0 : 1)}%`;
  }
  if (compact && Math.abs(value) >= 1000) {
    const [divisor, suffix] = Math.abs(value) >= 1e6 ? [1e6, "M"] : [1e3, "K"];
    const short = value / divisor;
    return `${formatNumber(short, Number.isInteger(short) ? 0 : 1)}${suffix}`;
  }
  if (def.decimals !== null && !compact)
    return formatNumber(value, def.decimals);
  return formatNumber(value, Number.isInteger(value) ? 0 : 1);
}

/**
 * How far `value` is from `before`, or 0 when they differ only by a rounding
 * error. Weighted PRs are float sums whose last bits depend on the order the
 * PRs were added, so equal totals can differ by one.
 * @param {number} value
 * @param {number} before
 */
export function differenceOf(value, before) {
  return Math.abs(value - before) < 1e-9 ? 0 : value - before;
}

/**
 * A difference as a whole percentage of `before`, without its direction.
 * @param {number} diff
 * @param {number} before
 */
export function percentText(diff, before) {
  return `${formatNumber(Math.abs(diff / before) * 100)}%`;
}

/**
 * "▲ 18%", "▼ 18%" or "No change".
 * @param {number} diff
 * @param {string} amount the size of the change, as shown
 */
export function changeText(diff, amount) {
  if (diff === 0) return "No change";
  return `${diff > 0 ? "▲" : "▼"} ${amount}`;
}

/** @param {number} month 1–12 */
export function monthName(month) {
  return "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")[
    month - 1
  ];
}

/**
 * @param {string} day
 * @param {boolean} withYear
 */
export function dayLabel(day, withYear) {
  const [year, month, date] = parseDay(day);
  return `${date} ${monthName(month)}${withYear ? ` ${year}` : ""}`;
}

/**
 * @param {string} key
 * @param {Period} period
 * @param {boolean} short
 */
export function periodLabel(key, period, short) {
  if (period === "month") {
    const [year, month] = parseDay(`${key}-01`);
    return `${monthName(month)} ${year}`;
  }
  if (period === "week") {
    return short ? dayLabel(key, false) : `Week of ${dayLabel(key, true)}`;
  }
  return dayLabel(key, !short);
}

/**
 * @param {string} tag
 * @param {Record<string, string>} [attrs]
 * @param {(Node | string)[]} [children]
 */
export function h(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs))
    node.setAttribute(name, value);
  node.append(...children);
  return node;
}

/**
 * The SVG namespace, read from an element the HTML parser creates rather than
 * written out – see docs/patterns/report-inlining.md.
 */
export function svgNamespace() {
  const holder = document.createElement("div");
  holder.innerHTML = "<svg></svg>";
  return /** @type {string} */ (holder.children[0].namespaceURI);
}

/**
 * @param {string} ns the SVG namespace, from `svgNamespace`
 * @param {string} tag
 * @param {Record<string, string | number>} [attrs]
 * @param {(Node | string)[]} [children]
 */
export function svg(ns, tag, attrs = {}, children = []) {
  const node = document.createElementNS(ns, tag);
  for (const [name, value] of Object.entries(attrs)) {
    node.setAttribute(name, String(value));
  }
  node.append(...children);
  return node;
}

/**
 * Adds the tab icon, a three-bar mark, as a `data:` URI serialised from SVG
 * elements, so no file holds the namespace URL.
 * @param {string} ns the SVG namespace, from `svgNamespace`
 */
export function addTabIcon(ns) {
  const mark = svg(ns, "svg", { viewBox: "0 0 16 16" });
  mark.append(
    svg(ns, "path", {
      fill: "#2a78d6",
      d: "M2 9h3v6H2zM6.5 5h3v10h-3zM11 2h3v13h-3z",
    }),
  );
  const markup = new XMLSerializer().serializeToString(mark);
  document.head.append(
    h("link", {
      rel: "icon",
      href: `data:image/svg+xml,${encodeURIComponent(markup)}`,
    }),
  );
}

/**
 * A bar with a rounded data end and a square baseline.
 * @param {number} x
 * @param {number} y
 * @param {number} width
 * @param {number} height
 * @param {boolean} rounded
 */
export function barPath(x, y, width, height, rounded) {
  const r = rounded ? Math.min(4, width / 2, height) : 0;
  return (
    `M${x},${y + height}V${y + r}` +
    (r > 0 ? `A${r},${r} 0 0 1 ${x + r},${y}` : "") +
    `H${x + width - r}` +
    (r > 0 ? `A${r},${r} 0 0 1 ${x + width},${y + r}` : "") +
    `V${y + height}Z`
  );
}

/** @param {string} id */
export function byId(id) {
  const node = document.getElementById(id);
  if (!node) throw new Error(`report element #${id} is missing`);
  return node;
}

/**
 * The storage key for remembered controls, one per set of scanned repo names
 * – see "HTML report" in docs/specs/v1.md.
 * @param {ScanResult} scan
 */
export function viewKey(scan) {
  const names = scan.repos.map((repo) => repo.name).sort();
  return `pr-pace:view:${JSON.stringify(names)}`;
}

/**
 * Remembered controls. Storage can be missing or throw (private windows,
 * file:// in some browsers), so every access is guarded.
 * A saved custom range that misses this report's data (one saved from an
 * earlier scan of the same repos, say) falls back to the default.
 * @param {string} key
 * @param {View} defaults
 * @param {boolean} allowAuthorSplit
 * @param {{ firstDay: string, endDay: string }} bounds
 * @returns {View}
 */
export function loadView(key, defaults, allowAuthorSplit, bounds) {
  /** @type {Partial<View>} */
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(key) ?? "{}") ?? {};
  } catch {
    return defaults;
  }
  const pick = (
    /** @type {unknown} */ value,
    /** @type {string[]} */ allowed,
  ) => (typeof value === "string" && allowed.includes(value) ? value : null);
  const view = {
    preset: /** @type {Preset} */ (
      pick(saved.preset, ["30d", "90d", "12m", "all", "custom"]) ??
        defaults.preset
    ),
    from: isDay(saved.from) ? saved.from : defaults.from,
    to: isDay(saved.to) ? saved.to : defaults.to,
    period: /** @type {Period} */ (
      pick(saved.period, ["day", "week", "month"]) ?? defaults.period
    ),
    metric: /** @type {Metric} */ (
      pick(saved.metric, Object.keys(metrics())) ?? defaults.metric
    ),
    split: /** @type {Split} */ (
      pick(
        saved.split,
        allowAuthorSplit ? ["none", "repo", "author"] : ["none", "repo"],
      ) ?? defaults.split
    ),
    hiddenRepos: Array.isArray(saved.hiddenRepos)
      ? saved.hiddenRepos.filter((name) => typeof name === "string")
      : [],
  };
  if (
    view.preset === "custom" &&
    (view.from > view.to ||
      view.to < bounds.firstDay ||
      view.from > bounds.endDay)
  ) {
    view.preset = defaults.preset;
  }
  return view;
}

/**
 * @param {string} key
 * @param {View} view
 */
export function saveView(key, view) {
  try {
    localStorage.setItem(key, JSON.stringify(view));
  } catch {
    // Storage unavailable: the report works, it just won't remember.
  }
}

/**
 * Draws the bar chart into `container` and wires hover, focus and click.
 * @param {string} ns the SVG namespace, from `svgNamespace`
 * @param {HTMLElement} container
 * @param {HTMLElement} tooltip
 * @param {{ columns: Column[], series: Series[] }} model
 * @param {Period} period
 * @param {Metric} metric
 * @param {string | null} selected
 * @param {(key: string) => void} onSelect
 */
export function drawChart(
  ns,
  container,
  tooltip,
  model,
  period,
  metric,
  selected,
  onSelect,
) {
  for (const node of [...container.children]) {
    if (node !== tooltip) node.remove();
  }
  tooltip.hidden = true;
  const { columns, series } = model;
  if (columns.every((column) => column.totals.count === 0)) {
    container.prepend(h("p", { class: "empty" }, ["No PRs in this range."]));
    return;
  }

  const width = Math.max(container.clientWidth, 280);
  const height = width < 600 ? 240 : 300;
  const margin = { top: 10, right: 8, bottom: 28, left: 44 };
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;
  const slot = plotWidth / columns.length;
  const def = metrics()[metric];
  const sideBySide = !def.stacks && series.length > 0;

  let max = 0;
  for (const column of columns) {
    max = Math.max(max, column.value ?? 0, column.average ?? 0);
    if (sideBySide) {
      for (const part of column.parts) max = Math.max(max, part.value ?? 0);
    }
  }
  const ticks = niceTicks(max, metric);
  const y = (/** @type {number} */ value) =>
    margin.top + plotHeight - (value / ticks.max) * plotHeight;

  const root = svg(ns, "svg", {
    viewBox: `0 0 ${width} ${height}`,
    height,
    "aria-label": "Bar chart. The PR list below gives the same figures",
  });

  for (let value = 0; value <= ticks.max + 1e-9; value += ticks.step) {
    const ty = y(value);
    root.append(
      svg(ns, "line", {
        x1: margin.left,
        x2: width - margin.right,
        y1: ty,
        y2: ty,
        stroke: value === 0 ? "var(--axis)" : "var(--grid)",
        "stroke-width": 1,
        "shape-rendering": "crispEdges",
      }),
    );
    const label = svg(ns, "text", {
      x: margin.left - 6,
      y: ty + 4,
      "text-anchor": "end",
    });
    label.textContent = formatMetric(value, metric, true);
    root.append(label);
  }

  const labelWidth = (period === "month" ? 8 : 6) * 6.5 + 8;
  const labelEvery = Math.max(1, Math.ceil(labelWidth / slot));

  columns.forEach((column, i) => {
    const left = margin.left + i * slot;
    const centre = left + slot / 2;
    if (sideBySide) {
      const k = series.length;
      const groupWidth = Math.min(slot - 2, k * 24 + (k - 1) * 2);
      const barWidth = Math.max(1, (groupWidth - (k - 1) * 2) / k);
      column.parts.forEach((part, j) => {
        if (part.value === null || part.value === 0) return;
        const x = centre - groupWidth / 2 + j * (barWidth + 2);
        const top = y(part.value);
        root.append(
          svg(ns, "path", {
            d: barPath(x, top, barWidth, y(0) - top, barWidth >= 6),
            fill: part.series.colour,
          }),
        );
      });
    } else {
      const barWidth = Math.max(1, Math.min(24, slot - 2));
      const x = centre - barWidth / 2;
      const parts =
        series.length > 0
          ? column.parts
          : [
              {
                series: {
                  key: "total",
                  label: "",
                  colour: "var(--series-1)",
                  rank: 0,
                },
                value: column.value,
              },
            ];
      const drawn = parts.filter((part) => (part.value ?? 0) > 0);
      let base = 0;
      drawn.forEach((part, j) => {
        const value = part.value ?? 0;
        const bottom = y(base);
        const top = y(base + value);
        const gap = j > 0 ? Math.min(2, (bottom - top) / 2) : 0;
        const segmentHeight = bottom - top - gap;
        base += value;
        if (segmentHeight <= 0) return;
        root.append(
          svg(ns, "path", {
            d: barPath(
              x,
              top,
              barWidth,
              segmentHeight,
              j === drawn.length - 1 && barWidth >= 6,
            ),
            fill: part.series.colour,
          }),
        );
      });
    }
    if (i % labelEvery === 0) {
      const label = svg(ns, "text", {
        x: centre,
        y: height - 8,
        "text-anchor": "middle",
      });
      label.textContent = periodLabel(column.key, period, true);
      root.append(label);
    }
  });

  /** @type {string[]} */
  let segment = [];
  /** @type {string[][]} */
  const lines = [];
  columns.forEach((column, i) => {
    if (column.average === null) {
      if (segment.length > 0) lines.push(segment);
      segment = [];
      return;
    }
    segment.push(`${margin.left + i * slot + slot / 2},${y(column.average)}`);
  });
  if (segment.length > 0) lines.push(segment);
  for (const points of lines) {
    if (points.length === 1) {
      const [cx, cy] = points[0].split(",");
      root.append(svg(ns, "circle", { cx, cy, r: 3, fill: "var(--average)" }));
    } else {
      root.append(
        svg(ns, "polyline", {
          points: points.join(" "),
          fill: "none",
          stroke: "var(--average)",
          "stroke-width": 2,
          "stroke-linejoin": "round",
          "stroke-linecap": "round",
        }),
      );
    }
  }

  const show = (/** @type {Column} */ column, /** @type {number} */ centre) => {
    tooltip.replaceChildren();
    tooltip.append(
      h("div", { class: "tt-head" }, [periodLabel(column.key, period, false)]),
    );
    const total = def.rate
      ? `${formatMetric(column.value, metric)} (${column.totals.reverted} of ${column.totals.count} PRs reverted)`
      : formatMetric(column.value, metric);
    tooltip.append(h("div", { class: "tt-total" }, [total]));
    for (const part of column.parts) {
      if (part.totals.count === 0) continue;
      const value = def.rate
        ? `${formatMetric(part.value, metric)} (${part.totals.reverted}/${part.totals.count})`
        : formatMetric(part.value, metric);
      tooltip.append(
        h("div", { class: "tt-row" }, [
          h("span", {
            class: "line-key",
            style: `background:${part.series.colour}`,
          }),
          part.series.label,
          h("strong", {}, [value]),
        ]),
      );
    }
    if (column.average !== null) {
      tooltip.append(
        h("div", { class: "tt-row" }, [
          h("span", { class: "line-key", style: "background:var(--average)" }),
          def.averageLabel,
          h("strong", {}, [formatMetric(column.average, metric)]),
        ]),
      );
    }
    tooltip.hidden = false;
    const tipWidth = tooltip.offsetWidth;
    const left =
      centre + 14 + tipWidth > width ? centre - 14 - tipWidth : centre + 14;
    tooltip.style.left = `${Math.max(0, left)}px`;
    tooltip.style.top = `${margin.top}px`;
  };

  columns.forEach((column, i) => {
    const left = margin.left + i * slot;
    const hit = svg(ns, "rect", {
      class: column.key === selected ? "hit selected" : "hit",
      x: left,
      y: margin.top,
      width: slot,
      height: plotHeight,
      tabindex: 0,
      role: "button",
      "data-period": column.key,
      "aria-label": `${periodLabel(column.key, period, false)}: ${formatMetric(column.value, metric)}. Select to list its PRs`,
    });
    hit.addEventListener("pointerenter", () => show(column, left + slot / 2));
    hit.addEventListener("pointerleave", () => {
      tooltip.hidden = true;
    });
    hit.addEventListener("focus", () => show(column, left + slot / 2));
    hit.addEventListener("blur", () => {
      tooltip.hidden = true;
    });
    hit.addEventListener("click", () => onSelect(column.key));
    hit.addEventListener("keydown", (event) => {
      const key = /** @type {KeyboardEvent} */ (event).key;
      if (key === "Enter" || key === " ") {
        event.preventDefault();
        onSelect(column.key);
      }
    });
    root.append(hit);
  });

  container.prepend(root);
}

/**
 * Each bar's height as a fraction of the tallest. A dash has none, and nor
 * does a figure that prints as 0.0.
 * @param {PaceBar[]} bars
 */
export function paceBarHeights(bars) {
  const paces = bars.map((bar) =>
    bar.pace === null || Number(formatPace(bar.pace)) === 0 ? 0 : bar.pace,
  );
  const max = Math.max(...paces);
  return paces.map((pace) => (pace === 0 ? 0 : pace / max));
}

/**
 * Draws the PR pace block's bars into `container`: each window's figure above
 * its bar and its end date below, on one scale from 0.
 * @param {string} ns the SVG namespace, from `svgNamespace`
 * @param {HTMLElement} container
 * @param {PaceBar[]} bars oldest first
 */
export function drawPaceBars(ns, container, bars) {
  const width = container.clientWidth;
  const slot = width / bars.length;
  const barWidth = Math.min(46, slot * 0.65);
  const plotTop = 22;
  const plotHeight = 60;
  const baseline = plotTop + plotHeight;
  const height = baseline + 20;
  const heights = paceBarHeights(bars);
  const figure = (/** @type {PaceBar} */ bar) =>
    bar.pace === null ? "–" : formatPace(bar.pace);
  const root = svg(ns, "svg", {
    viewBox: `0 0 ${width} ${height}`,
    height,
    role: "img",
    "aria-label": bars
      .map((bar) => `30 days to ${dayLabel(bar.end, false)}: ${figure(bar)}`)
      .join(", "),
  });
  bars.forEach((bar, i) => {
    const left = i * slot;
    const centre = left + slot / 2;
    const latest = i === bars.length - 1;
    root.append(
      svg(
        ns,
        "text",
        {
          class: latest ? "pace-figure latest" : "pace-figure",
          x: centre,
          y: 12,
          "text-anchor": "middle",
        },
        [figure(bar)],
      ),
      svg(ns, "line", {
        x1: left + 3,
        x2: left + slot - 3,
        y1: baseline,
        y2: baseline,
        stroke: "var(--axis)",
        "stroke-width": 1,
        "shape-rendering": "crispEdges",
      }),
      svg(ns, "text", { x: centre, y: height - 4, "text-anchor": "middle" }, [
        dayLabel(bar.end, false),
      ]),
    );
    if (heights[i] === 0) return;
    const barHeight = heights[i] * plotHeight;
    root.append(
      svg(ns, "path", {
        d: barPath(
          centre - barWidth / 2,
          baseline - barHeight,
          barWidth,
          barHeight,
          true,
        ),
        fill: latest ? "var(--series-1)" : "var(--pace-earlier)",
      }),
    );
  });
  container.replaceChildren(root);
}

/**
 * Fills the PR pace card, or leaves it hidden when it has nothing to show.
 * @param {string} ns the SVG namespace, from `svgNamespace`
 * @param {{ block: PaceBlock | null, notice: string | null }} card
 * @param {string} today the scan's run day
 * @returns {() => void} redraws the block's bars to the card's width
 */
export function drawPaceCard(ns, { block, notice }, today) {
  const section = byId("pace");
  if (block === null && notice === null) return () => {};
  section.hidden = false;
  const noticeLine =
    notice === null ? [] : [h("p", { class: "note pace-notice" }, [notice])];
  if (block === null) {
    section.setAttribute("aria-label", "Direct commits not counted");
    section.append(...noticeLine);
    return () => {};
  }
  section.setAttribute(
    "aria-label",
    "PR pace over the last six 30-day windows",
  );
  const chart = h("div", { class: "chart" });
  const latest = block.bars[block.bars.length - 1].pace ?? 0;
  section.append(
    h("div", { class: "chart-head" }, [
      h("h2", {}, ["PR pace"]),
      h("p", { class: "note" }, [
        `All scanned repos · 30 days to ${dayLabel(today, true)}`,
      ]),
    ]),
    h("div", { class: "pace-body" }, [
      h("div", {}, [
        h("div", { class: "pace-value" }, [
          formatPace(latest),
          h("span", { class: "pace-unit" }, ["/wk"]),
        ]),
        ...(block.change === null
          ? []
          : [h("div", { class: "pace-change" }, [block.change])]),
      ]),
      h("div", { class: "pace-windows" }, [
        chart,
        h("p", { class: "pace-caption" }, [
          "PR pace per week in each 30-day window, by end date",
        ]),
      ]),
    ]),
    h("div", { class: "pace-notes" }, [
      ...block.notes.map((note) => h("p", { class: "note" }, [note])),
      ...noticeLine,
    ]),
  );
  const drawBars = () => drawPaceBars(ns, chart, block.bars);
  drawBars();
  return drawBars;
}

/**
 * Lists a period's counted PRs, with totals that match its bar.
 * @param {Column | null} column
 * @param {Period} period
 * @param {Metric} metric
 * @param {((row: Row) => string) | null} authorOf the name to show for a
 * row's author, or null to leave out the Author column
 */
export function drawDetails(column, period, metric, authorOf) {
  const title = byId("details-title");
  const summary = byId("details-summary");
  const table = byId("details-table");
  table.replaceChildren();
  if (!column) {
    title.textContent = "PRs";
    summary.textContent = "Click a bar to list the PRs behind it.";
    return;
  }
  const counted = column.rows.filter((row) => !row.is_revert);
  const reverts = column.rows.length - counted.length;
  title.textContent = `PRs merged ${period === "day" ? "on" : "in"} ${periodLabel(column.key, period, false).replace(/^Week/, "the week")}`;
  const defs = metrics();
  summary.textContent =
    defs[metric].summary(column) +
    (reverts > 0
      ? ` · ${reverts} revert PR${reverts === 1 ? "" : "s"} merged here, not counted`
      : "");
  if (counted.length === 0) return;

  const weightedLabel = defs.weighted.label;
  const head = [
    "Merged",
    "Repo",
    "PR",
    "Title",
    ...(authorOf ? ["Author"] : []),
    "Lines",
    weightedLabel,
  ];
  const numeric = new Set(["PR", "Lines", weightedLabel]);
  const thead = h("thead", {}, [
    h(
      "tr",
      {},
      head.map((label) =>
        h(
          "th",
          numeric.has(label)
            ? { class: "num", scope: "col" }
            : { scope: "col" },
          [label],
        ),
      ),
    ),
  ]);
  const tbody = h(
    "tbody",
    {},
    counted.map((row) =>
      h("tr", row.reverted_by ? { class: "is-reverted" } : {}, [
        h("td", { class: "nowrap" }, [dayLabel(row.day, true)]),
        h("td", {}, [row.repo]),
        h("td", { class: "num" }, [`#${row.number}`]),
        h("td", {}, [
          row.title,
          ...(row.reverted_by
            ? [h("span", { class: "tag" }, ["reverted"])]
            : []),
        ]),
        ...(authorOf ? [h("td", {}, [authorOf(row)])] : []),
        h("td", { class: "num" }, [formatNumber(row.lines)]),
        h("td", { class: "num" }, [
          formatMetric(weightOf(row.lines), "weighted"),
        ]),
      ]),
    ),
  );
  table.append(h("table", {}, [thead, tbody]));
}

/**
 * Summary tiles for the range, with the change against the previous range
 * where there is one.
 * @param {Totals} current
 * @param {Totals | null} previous
 * @param {string} previousLabel
 */
export function drawTiles(current, previous, previousLabel) {
  const tiles = byId("tiles");
  tiles.replaceChildren();
  const defs = metrics();
  for (const metric of /** @type {Metric[]} */ (Object.keys(defs))) {
    const def = defs[metric];
    const value = def.value(current);
    const delta = h("div", { class: "tile-delta" });
    const before = previous ? def.value(previous) : null;
    if (previous && value !== null && before !== null) {
      const diff = differenceOf(value, before);
      const tone =
        diff === 0 || def.tone === "none"
          ? ""
          : diff > 0 === (def.tone === "up")
            ? "good"
            : "bad";
      let text;
      if (def.rate) {
        text = `${formatNumber(Math.abs(diff) * 100, 1)} pts`;
      } else if (before === 0) {
        text = `${formatMetric(Math.abs(diff), metric)}`;
      } else {
        text = percentText(diff, before);
      }
      delta.append(
        h("span", tone ? { class: tone } : {}, [changeText(diff, text)]),
        ` vs ${previousLabel}`,
      );
    }
    tiles.append(
      h("div", { class: "tile" }, [
        h("div", { class: "tile-label" }, [def.label]),
        h("div", { class: "tile-value" }, [
          def.rate && value !== null
            ? `${formatMetric(value, metric)} (${current.reverted}/${current.count})`
            : formatMetric(value, metric),
        ]),
        ...(delta.childNodes.length > 0 || !def.tileNote ? [delta] : []),
        ...(def.tileNote
          ? [h("div", { class: "tile-delta" }, [def.tileNote])]
          : []),
      ]),
    );
  }
}

/**
 * The report's header line: when and what was scanned, and what lines leave
 * out.
 * @param {ScanResult} scan
 * @param {string} generatedDay
 */
export function metaLine(scan, generatedDay) {
  const { options } = scan;
  const authors = options.all_authors
    ? "all authors"
    : options.authors.length > 0
      ? options.authors.join(", ")
      : scan.repos.every((repo) => repo.branch === null)
        ? "no PRs counted, as no repo could be scanned – the scan's warnings say why"
        : "no PRs counted, as no repo that could be scanned has git user.email set";
  const left = [
    ...(options.include_docs ? [] : ["docs"]),
    "lockfiles",
    "generated files",
    // Scans saved before `exclude` was recorded have none.
    ...(options.exclude ?? []).map((glob) => `"${glob}"`),
  ];
  const leftOut = `${left.slice(0, -1).join(", ")} and ${left[left.length - 1]}`;
  const repos = scan.repos.length;
  return (
    `Generated ${dayLabel(generatedDay, true)} · ${repos} repo${repos === 1 ? "" : "s"} scanned · ${authors} · dates in ${options.timezone}` +
    ` · lines leave out ${leftOut}`
  );
}

/**
 * @param {ScanResult} scan
 * @param {{ block: boolean, notice: boolean }} shows what the PR pace card may
 * show, which `renderReport` in src/report.js decides
 */
export function main(scan, shows) {
  const ns = svgNamespace();
  addTabIcon(ns);
  const formatter = zoneFormatter(scan.options.timezone || "UTC");
  /** @type {Row[]} */
  const rows = scan.prs.map((pr) => ({
    ...pr,
    day: dayOf(Date.parse(pr.merged_at), formatter),
    authorKey: pr.author_email.toLowerCase(),
  }));
  const boundDay = (/** @type {string | null} */ value) =>
    value === null
      ? null
      : isDay(value)
        ? value
        : dayOf(Date.parse(value), formatter);
  const generatedDay = dayOf(Date.parse(scan.generated_at), formatter);
  const sinceDay = boundDay(scan.options.since);
  const bounds = {
    generatedDay,
    firstDay: sinceDay ?? earliestDay(rows, generatedDay),
    endDay: boundDay(scan.options.until) ?? generatedDay,
  };
  const allowAuthorSplit = Boolean(scan.options.all_authors);
  const repoNames = [...new Set(rows.map((row) => row.repo))].sort();
  const repoSeries = assignSeries(
    rows,
    (row) => row.repo,
    (row) => row.repo,
  );
  // From every row, not the selected range, so a label never changes with the
  // range.
  const names = latestNames(rows);
  const authorName = (/** @type {Row} */ row) =>
    names.get(row.authorKey) ?? row.author_name;
  const authorSeries = assignSeries(rows, (row) => row.authorKey, authorName);
  const other = {
    key: "__other",
    label: "Other",
    colour: "var(--series-other)",
    rank: Infinity,
  };

  const initialRange = presetRange("12m", bounds);
  const storageKey = viewKey(scan);
  /** @type {View} */
  let view = loadView(
    storageKey,
    {
      preset: "12m",
      from: initialRange.from,
      to: initialRange.to,
      period: "week",
      metric: "prs",
      split: "none",
      hiddenRepos: [],
    },
    allowAuthorSplit,
    bounds,
  );
  /** @type {string | null} */
  let selected = null;
  /** @type {{ columns: Column[], series: Series[] }} */
  let model = { columns: [], series: [] };

  byId("meta").textContent = metaLine(scan, generatedDay);
  // The controls don't change this card, so only a resize redraws its bars.
  const redrawPace = drawPaceCard(
    ns,
    paceCard(scan, rows, generatedDay, formatter, shows),
    generatedDay,
  );

  /**
   * @param {string} id
   * @param {[string, string][]} options
   * @param {() => string} current
   * @param {(value: string) => void} choose
   * @param {(value: string) => boolean} [disabled]
   */
  const segmented = (id, options, current, choose, disabled) => {
    const group = byId(id);
    const buttons = options.map(([value, label]) => {
      const button = /** @type {HTMLButtonElement} */ (
        h("button", { type: "button", "data-value": value }, [label])
      );
      if (disabled?.(value)) {
        button.disabled = true;
        button.title = "Needs a scan run with --all-authors";
      }
      button.addEventListener("click", () => {
        choose(value);
        render();
      });
      return button;
    });
    group.replaceChildren(...buttons);
    return () => {
      for (const button of buttons) {
        button.setAttribute(
          "aria-pressed",
          String(button.dataset.value === current()),
        );
      }
    };
  };

  const fromInput = /** @type {HTMLInputElement} */ (byId("from"));
  const toInput = /** @type {HTMLInputElement} */ (byId("to"));
  const syncers = [
    segmented(
      "presets",
      [
        ["30d", "30 days"],
        ["90d", "90 days"],
        ["12m", "12 months"],
        ["all", "All"],
      ],
      () => view.preset,
      (value) => {
        view.preset = /** @type {Preset} */ (value);
      },
    ),
    segmented(
      "periods",
      [
        ["day", "Day"],
        ["week", "Week"],
        ["month", "Month"],
      ],
      () => view.period,
      (value) => {
        view.period = /** @type {Period} */ (value);
        selected = null;
      },
    ),
    segmented(
      "metrics",
      Object.entries(metrics()).map(
        ([key, def]) => /** @type {[string, string]} */ ([key, def.label]),
      ),
      () => view.metric,
      (value) => {
        view.metric = /** @type {Metric} */ (value);
      },
    ),
    segmented(
      "splits",
      [
        ["none", "None"],
        ["repo", "By repo"],
        ["author", "By author"],
      ],
      () => view.split,
      (value) => {
        view.split = /** @type {Split} */ (value);
      },
      (value) => value === "author" && !allowAuthorSplit,
    ),
  ];

  const onDates = () => {
    const from = fromInput.value;
    const to = toInput.value;
    if (!from || !to || from > to) return;
    view.preset = "custom";
    view.from = from;
    view.to = to;
    selected = null;
    render();
  };
  fromInput.addEventListener("change", onDates);
  toInput.addEventListener("change", onDates);

  const repoList = byId("repo-list");
  const checkboxes = repoNames.map((name) => {
    const box = /** @type {HTMLInputElement} */ (
      h("input", { type: "checkbox", value: name })
    );
    box.addEventListener("change", () => {
      view.hiddenRepos = repoNames.filter((repo) =>
        checkboxes.some((b) => b.value === repo && !b.checked),
      );
      render();
    });
    repoList.append(h("label", {}, [box, name]));
    return box;
  });
  byId("repos-all").addEventListener("click", () => {
    view.hiddenRepos = [];
    render();
  });
  byId("repos-none").addEventListener("click", () => {
    view.hiddenRepos = [...repoNames];
    render();
  });

  const drawChartAndDetails = () => {
    const chart = byId("chart");
    drawChart(
      ns,
      chart,
      byId("tooltip"),
      model,
      view.period,
      view.metric,
      selected,
      (key) => {
        selected = key;
        drawChartAndDetails();
        // Redrawing replaced the focused bar, so keyboard users get it back.
        /** @type {SVGElement | null} */ (
          chart.querySelector(`rect.hit[data-period="${key}"]`)
        )?.focus({ preventScroll: true });
        byId("details").scrollIntoView({
          behavior: "smooth",
          block: "nearest",
        });
      },
    );
    const column = model.columns.find((c) => c.key === selected) ?? null;
    drawDetails(
      column,
      view.period,
      view.metric,
      allowAuthorSplit ? authorName : null,
    );
  };

  const render = () => {
    const range =
      view.preset === "custom"
        ? { from: view.from, to: view.to }
        : presetRange(view.preset, bounds);
    view.from = range.from;
    view.to = range.to;
    fromInput.value = range.from;
    toInput.value = range.to;
    for (const sync of syncers) sync();

    const hidden = new Set(view.hiddenRepos);
    for (const box of checkboxes) box.checked = !hidden.has(box.value);
    byId("repo-summary").textContent =
      `Repos (${repoNames.length - repoNames.filter((name) => hidden.has(name)).length} of ${repoNames.length})`;

    const visible = rows.filter((row) => !hidden.has(row.repo));
    const current = rowsIn(visible, range);

    const prev = view.preset === "all" ? null : previousRange(range);
    const comparable =
      prev !== null && (sinceDay === null || prev.from >= sinceDay);
    const lengthLabel =
      view.preset === "30d"
        ? "previous 30 days"
        : view.preset === "90d"
          ? "previous 90 days"
          : view.preset === "12m"
            ? "previous 12 months"
            : `previous ${daysBetween(range.from, range.to) + 1} days`;
    drawTiles(
      totalsOf(current),
      comparable && prev ? totalsOf(rowsIn(visible, prev)) : null,
      lengthLabel,
    );

    /** @type {((row: Row) => Series) | null} */
    const seriesOf =
      view.split === "repo"
        ? (row) => repoSeries.get(row.repo) ?? other
        : view.split === "author"
          ? (row) => authorSeries.get(row.authorKey) ?? other
          : null;
    model = chartModel(
      current,
      periodsBetween(range.from, range.to, view.period),
      view.period,
      view.metric,
      seriesOf,
    );
    if (selected && !model.columns.some((c) => c.key === selected))
      selected = null;

    const def = metrics()[view.metric];
    byId("chart-title").textContent = `${def.label} per ${view.period}`;
    byId("chart-note").textContent = def.note;
    const legend = byId("legend");
    legend.replaceChildren();
    const barSeries =
      model.series.length > 0
        ? model.series
        : [
            {
              key: "total",
              label: def.label,
              colour: "var(--series-1)",
            },
          ];
    for (const s of barSeries) {
      legend.append(
        h("span", {}, [
          h("span", { class: "swatch", style: `background:${s.colour}` }),
          s.label,
        ]),
      );
    }
    if (model.columns.length >= 4) {
      legend.append(
        h("span", {}, [
          h("span", { class: "line-key", style: "background:var(--average)" }),
          def.averageLabel,
        ]),
      );
    }

    drawChartAndDetails();
    saveView(storageKey, view);
  };

  let pending = false;
  window.addEventListener("resize", () => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      redrawPace();
      drawChartAndDetails();
    });
  });

  render();
}
