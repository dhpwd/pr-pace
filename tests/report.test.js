import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { paceLine } from "../src/pace.js";
import { renderReport } from "../src/report.js";
import {
  assignSeries,
  chartModel,
  formatMetric,
  latestNames,
  loadView,
  metaLine,
  metrics,
  niceTicks,
  paceBarHeights,
  paceBlock,
  paceCard,
  presetRange,
  previousRange,
  saveView,
  steadyRange,
  totalsOf,
  viewKey,
} from "../src/report/client.js";
import { zoneFormatter } from "../src/time.js";
import { PKG } from "./fixtures.js";

let shaCounter = 0;

/**
 * @param {Partial<import('../src/report/client.js').Row>} fields
 * @returns {import('../src/report/client.js').Row}
 */
function row(fields) {
  return {
    repo: "app",
    sha: String(++shaCounter).padStart(40, "0"),
    number: 1,
    title: "A PR",
    method: "squash",
    author_name: "Dev One",
    author_email: "dev@example.com",
    agent_email: null,
    merged_at: "2026-10-05T10:00:00+00:00",
    added: 0,
    removed: 0,
    lines: 10,
    excluded_lines: 0,
    weighted_prs: 0.316,
    is_revert: false,
    reverted_by: null,
    day: "2026-10-05",
    authorKey: "dev@example.com",
    ...fields,
  };
}

describe("report figures", () => {
  test("totals leave out revert PRs and count reverted originals", () => {
    const totals = totalsOf([
      row({ lines: 100 }),
      row({ lines: 400, reverted_by: "abc" }),
      row({ lines: 900, is_revert: true }),
    ]);
    assert.deepEqual(totals, {
      count: 2,
      weighted: 3,
      median: 250,
      lines: 500,
      reverted: 1,
    });
  });

  test("weighted PRs sum √(lines ÷ 100) from lines, not the scan's rounded field", () => {
    const rows = Array.from({ length: 300 }, () =>
      row({ lines: 154, weighted_prs: 1.241 }),
    );
    const weighted = totalsOf(rows).weighted;
    assert.ok(Math.abs(weighted - 300 * Math.sqrt(1.54)) < 1e-9);
    assert.equal(formatMetric(weighted, "weighted"), "372.29");
    assert.equal(formatMetric(1, "weighted"), "1.00");
  });

  test("median PR size: even counts, gaps, pooled averages, docs-only PRs and per-series medians", () => {
    const rows = [
      row({ day: "2026-10-01", repo: "a", lines: 10 }),
      row({ day: "2026-10-01", repo: "b", lines: 30 }),
      row({ day: "2026-10-02", repo: "a", lines: 0 }),
      row({ day: "2026-10-02", repo: "a", lines: 5 }),
      row({ day: "2026-10-02", repo: "b", lines: 100, reverted_by: "x" }),
      row({ day: "2026-10-02", repo: "b", lines: 1000, is_revert: true }),
      row({ day: "2026-10-04", repo: "a", lines: 7 }),
      row({ day: "2026-10-05", repo: "a", lines: 1 }),
    ];
    const keys = [
      "2026-10-01",
      "2026-10-02",
      "2026-10-03",
      "2026-10-04",
      "2026-10-05",
    ];
    const series = assignSeries(
      rows,
      (r) => r.repo,
      (r) => r.repo,
    );
    const seriesOf = (/** @type {import('../src/report/client.js').Row} */ r) =>
      series.get(r.repo) ?? {
        key: "__other",
        label: "Other",
        colour: "",
        rank: Infinity,
      };
    const median = chartModel(rows, keys, "day", "median", seriesOf);
    // The docs-only PR counts at 0 lines, and the revert PR is left out.
    assert.deepEqual(
      median.columns.map((c) => c.value),
      [20, 5, null, 7, 1],
    );
    assert.deepEqual(
      median.columns[0].parts.map((p) => p.value),
      [10, 30],
    );
    // The median of every PR across the four periods, not of their medians.
    assert.deepEqual(
      median.columns.map((c) => c.average),
      [null, null, null, 8.5, 5],
    );
    // The range's median is over all its PRs, not an average of periods.
    assert.equal(totalsOf(rows).median, 7);
    assert.equal(totalsOf([]).median, null);
    assert.equal(formatMetric(8.5, "median"), "9");
    assert.equal(formatMetric(208.5, "median"), "209");
    assert.equal(formatMetric(null, "median"), "–");
  });

  test("each column's parts add up to its total, and revert rate is reverted ÷ PRs", () => {
    const rows = [
      row({ day: "2026-10-05", repo: "a", lines: 10 }),
      row({ day: "2026-10-06", repo: "b", lines: 5, reverted_by: "x" }),
      row({ day: "2026-10-06", repo: "b", lines: 1, is_revert: true }),
      row({ day: "2026-10-13", repo: "a", lines: 7 }),
    ];
    const series = assignSeries(
      rows,
      (r) => r.repo,
      (r) => r.repo,
    );
    const seriesOf = (/** @type {import('../src/report/client.js').Row} */ r) =>
      series.get(r.repo) ?? {
        key: "__other",
        label: "Other",
        colour: "",
        rank: Infinity,
      };
    const keys = ["2026-10-05", "2026-10-12"];
    const lines = chartModel(rows, keys, "week", "lines", seriesOf);
    assert.deepEqual(
      lines.columns.map((c) => c.value),
      [15, 7],
    );
    for (const column of lines.columns) {
      assert.equal(
        column.parts.reduce((sum, part) => sum + (part.value ?? 0), 0),
        column.value,
      );
    }
    const reverts = chartModel(rows, keys, "week", "reverts", null);
    assert.deepEqual(
      reverts.columns.map((c) => c.value),
      [0.5, 0],
    );
    assert.equal(reverts.columns[0].rows.filter((r) => !r.is_revert).length, 2);
  });

  test("the moving average covers four periods, pooling them for revert rate", () => {
    const rows = [
      row({ day: "2026-10-01" }),
      row({ day: "2026-10-02", reverted_by: "x" }),
      row({ day: "2026-10-02" }),
      row({ day: "2026-10-04" }),
      row({ day: "2026-10-05" }),
    ];
    const keys = [
      "2026-10-01",
      "2026-10-02",
      "2026-10-03",
      "2026-10-04",
      "2026-10-05",
    ];
    const prs = chartModel(rows, keys, "day", "prs", null);
    assert.deepEqual(
      prs.columns.map((c) => c.average),
      [null, null, null, 1, 1],
    );
    const reverts = chartModel(rows, keys, "day", "reverts", null);
    assert.deepEqual(
      reverts.columns.map((c) => c.average),
      [null, null, null, 0.25, 0.25],
    );
  });

  test("a remembered custom range that misses this report's data falls back to the default", () => {
    /** @type {import('../src/report/client.js').View} */
    const defaults = {
      preset: "12m",
      from: "2025-10-18",
      to: "2026-10-17",
      period: "week",
      metric: "prs",
      split: "none",
      hiddenRepos: [],
    };
    const bounds = { firstDay: "2026-01-01", endDay: "2026-10-17" };
    /** @param {object} saved */
    const load = (saved) => {
      Object.assign(globalThis, {
        localStorage: { getItem: () => JSON.stringify(saved) },
      });
      try {
        return loadView("key", defaults, false, bounds);
      } finally {
        Reflect.deleteProperty(globalThis, "localStorage");
      }
    };
    const custom = { preset: "custom", from: "2026-02-01", to: "2026-02-28" };
    assert.equal(load(custom).preset, "custom");
    assert.equal(
      load({ ...custom, from: "2024-01-01", to: "2024-02-01" }).preset,
      "12m",
    );
    assert.equal(
      load({ ...custom, from: "2027-01-01", to: "2027-02-01" }).preset,
      "12m",
    );
    assert.equal(load({ split: "author" }).split, "none");
    for (const metric of Object.keys(metrics())) {
      assert.equal(load({ metric }).metric, metric);
    }
    // A metric an older report offered and this one doesn't.
    assert.equal(load({ metric: "retired" }).metric, "prs");
  });

  test("controls are remembered per set of scanned repos", () => {
    /** @type {Map<string, string>} */
    const stored = new Map();
    Object.assign(globalThis, {
      localStorage: {
        getItem: (/** @type {string} */ key) => stored.get(key) ?? null,
        setItem: (/** @type {string} */ key, /** @type {string} */ value) =>
          stored.set(key, value),
      },
    });
    /** @param {string[]} names */
    const keyFor = (names) =>
      viewKey(
        /** @type {import('../src/scan.js').ScanResult} */ ({
          repos: names.map((name) => ({ name })),
        }),
      );
    /** @type {import('../src/report/client.js').View} */
    const defaults = {
      preset: "12m",
      from: "2025-10-18",
      to: "2026-10-17",
      period: "week",
      metric: "prs",
      split: "none",
      hiddenRepos: [],
    };
    const bounds = { firstDay: "2026-01-01", endDay: "2026-10-17" };
    try {
      saveView(keyFor(["app", "api"]), { ...defaults, hiddenRepos: ["app"] });
      const load = (/** @type {string[]} */ names) =>
        loadView(keyFor(names), defaults, false, bounds).hiddenRepos;
      assert.deepEqual(load(["api", "app"]), ["app"]);
      assert.deepEqual(load(["app", "web"]), []);
    } finally {
      Reflect.deleteProperty(globalThis, "localStorage");
    }
  });

  test("metrics run in display order", () => {
    assert.deepEqual(
      Object.entries(metrics()).map(([key, def]) => [key, def.label]),
      [
        ["prs", "PRs"],
        ["weighted", "Weighted PRs"],
        ["median", "Median PR size"],
        ["lines", "Lines changed"],
        ["reverts", "Revert rate"],
      ],
    );
  });

  test("median PR size and revert rate don't stack, revert rate is the only rate, and tone follows which way is good", () => {
    const entries = Object.entries(metrics());
    assert.deepEqual(
      entries.filter(([, def]) => !def.stacks).map(([key]) => key),
      ["median", "reverts"],
    );
    assert.deepEqual(
      entries.filter(([, def]) => def.rate).map(([key]) => key),
      ["reverts"],
    );
    assert.deepEqual(
      Object.fromEntries(entries.map(([key, def]) => [key, def.tone])),
      {
        prs: "up",
        weighted: "up",
        median: "none",
        lines: "up",
        reverts: "down",
      },
    );
  });

  test("axis ticks never repeat a label", () => {
    const defs = metrics();
    for (const metric of /** @type {import('../src/report/client.js').Metric[]} */ (
      Object.keys(defs)
    )) {
      for (const max of [
        0.004, 0.012, 0.02, 0.03, 0.07, 0.15, 0.3, 0.5, 1, 1.5, 3, 7, 208.5,
      ]) {
        if (defs[metric].rate && max > 1) continue;
        // Every bar is a whole number of lines, so a chart's largest is 0 or 1+.
        if (metric === "lines" && max < 1) continue;
        const { step, max: top } = niceTicks(max, metric);
        // A whole minimum step never ticks on a fraction.
        if (defs[metric].minStep >= 1) {
          assert.ok(Number.isInteger(step), `${metric} ${max}`);
        }
        const labels = [];
        for (let value = 0; value <= top + 1e-9; value += step) {
          labels.push(formatMetric(value, metric, true));
        }
        assert.equal(new Set(labels).size, labels.length, `${metric} ${max}`);
      }
    }
  });

  test("presets count back from the scan's run time, and the previous range has equal length", () => {
    const bounds = {
      generatedDay: "2026-10-17",
      firstDay: "2025-01-01",
      endDay: "2026-10-17",
    };
    assert.deepEqual(presetRange("30d", bounds), {
      from: "2026-09-18",
      to: "2026-10-17",
    });
    assert.deepEqual(presetRange("90d", bounds), {
      from: "2026-07-20",
      to: "2026-10-17",
    });
    assert.deepEqual(presetRange("12m", bounds), {
      from: "2025-10-18",
      to: "2026-10-17",
    });
    assert.deepEqual(presetRange("all", bounds), {
      from: "2025-01-01",
      to: "2026-10-17",
    });
    assert.deepEqual(previousRange({ from: "2026-09-18", to: "2026-10-17" }), {
      from: "2026-08-19",
      to: "2026-09-17",
    });
  });

  test("series colours follow the entity, folding past eight into Other", () => {
    const rows = Array.from({ length: 9 }, (_, i) =>
      Array.from({ length: 9 - i }, () => row({ repo: `repo-${i}` })),
    ).flat();
    const series = assignSeries(
      rows,
      (r) => r.repo,
      (r) => r.repo,
    );
    assert.equal(series.size, 7);
    assert.equal(series.get("repo-0")?.colour, "var(--series-1)");
    assert.equal(series.get("repo-7"), undefined);
  });

  test("an author's series is labelled with the name on their latest PR", () => {
    const rows = [
      row({ author_name: "Old Name", merged_at: "2026-09-01T10:00:00+00:00" }),
      row({
        author_name: "Other Dev",
        author_email: "other@example.com",
        authorKey: "other@example.com",
        merged_at: "2026-09-15T10:00:00+00:00",
      }),
      row({ author_name: "New Name", merged_at: "2026-10-01T10:00:00+00:00" }),
    ];
    const names = latestNames(rows);
    assert.equal(names.get("dev@example.com"), "New Name");
    assert.equal(names.get("other@example.com"), "Other Dev");
    const series = assignSeries(
      rows,
      (r) => r.authorKey,
      (r) => names.get(r.authorKey) ?? r.author_name,
    );
    assert.equal(series.get("dev@example.com")?.label, "New Name");
  });

  test("an author's label skips their GitHub login, in any case, when they have another name", () => {
    /**
     * @param {string} email
     * @param {string[]} names oldest first
     */
    const latest = (email, names) =>
      latestNames(
        names.map((author_name) =>
          row({ author_name, author_email: email, authorKey: email }),
        ),
      ).get(email);
    const noReply = "1001+dev-one@users.noreply.github.com";
    assert.equal(latest(noReply, ["Dev One", "dev-one"]), "Dev One");
    assert.equal(latest(noReply, ["dev-one", "Dev One"]), "Dev One");
    assert.equal(latest(noReply, ["Dev One", "DEV-ONE"]), "Dev One");
    assert.equal(latest(noReply, ["dev-one", "DEV-ONE"]), "DEV-ONE");
    assert.equal(latest(noReply, ["DEV-ONE", "dev-one"]), "dev-one");
    assert.equal(
      latest("dev-one@users.noreply.github.com", ["Dev One", "dev-one"]),
      "Dev One",
    );
  });
});

describe("PR pace block", () => {
  const TODAY = "2026-10-19";
  const UTC = zoneFormatter("UTC");
  const ADVICE =
    "Time off, a few large PRs or splitting work into smaller PRs all move this figure, so read it beside PR count, median PR size and lines changed. It can't tell you whether you built more, or why.";
  const LAST_DAY =
    "Recent PRs have had less time to be reverted, and the last day is incomplete.";
  const TOO_FEW =
    "Too few PRs in these 60 days to say what a steady pace would give.";
  const TOO_LITTLE_HISTORY =
    "Not enough PR history to compare with the previous 30 days.";

  /**
   * @param {string} day
   * @param {Partial<import('../src/report/client.js').Row>} [fields]
   */
  const on = (day, fields) =>
    row({ day, merged_at: `${day}T10:00:00+00:00`, lines: 100, ...fields });
  /**
   * @param {number} count
   * @param {string} day
   */
  const many = (count, day) => Array.from({ length: count }, () => on(day));
  /** @param {import('../src/report/client.js').Row[]} rows */
  const block = (rows) => paceBlock(rows, TODAY, UTC);
  /** @param {import('../src/report/client.js').Row[]} rows */
  const paces = (rows) => block(rows).bars.map((bar) => bar.pace);
  /** A PR on the first day of the oldest window, so none shows a dash. */
  const oldest = on("2026-04-23");

  /**
   * @param {import('../src/report/client.js').Row[]} rows
   * @param {Partial<import('../src/scan.js').RepoResult>[]} [repos]
   * @returns {import('../src/scan.js').ScanResult}
   */
  const scanOf = (rows, repos = [{}]) => ({
    version: PKG.version,
    generated_at: `${TODAY}T12:00:00+00:00`,
    options: {
      authors: ["dev@example.com"],
      all_authors: false,
      include_docs: false,
      exclude: [],
      since: null,
      until: null,
      timezone: "UTC",
    },
    repos: repos.map((fields) => ({
      name: "app",
      path: "/code/app",
      branch: "origin/main",
      prs: rows.length,
      direct_commits_ignored: 0,
      warnings: [],
      ...fields,
    })),
    prs: rows,
  });

  test("covers six 30-day windows to the run day, oldest first, each beside the next", () => {
    const rows = [
      on("2026-04-23"),
      on("2026-05-22"),
      on("2026-05-23"),
      on("2026-09-19", { lines: 400 }),
      on("2026-09-20", { lines: 900 }),
      on(TODAY),
    ];
    assert.deepEqual(block(rows).bars, [
      { end: "2026-05-22", pace: (2 * 7) / 30 },
      { end: "2026-06-21", pace: (1 * 7) / 30 },
      { end: "2026-07-21", pace: 0 },
      { end: "2026-08-20", pace: 0 },
      { end: "2026-09-19", pace: (2 * 7) / 30 },
      { end: TODAY, pace: (4 * 7) / 30 },
    ]);
  });

  test("the newest window is the share line's figure, with reverted and revert PRs left out and a first PR under 30 days old", () => {
    const recent = [
      on("2026-10-01", { lines: 154 }),
      on("2026-10-02", { lines: 333 }),
      on("2026-10-05", { lines: 5000, reverted_by: "abc" }),
      on("2026-10-06", { lines: 5000, is_revert: true }),
      on("2026-10-07", { lines: 77 }),
    ];
    for (const rows of [recent, [oldest, ...recent]]) {
      const { bars } = block(rows);
      const figure = bars[5].pace?.toFixed(1);
      assert.equal(figure, "0.9");
      assert.ok(
        paceLine(scanOf(rows), PKG.version).startsWith(`PR pace ${figure}/wk`),
      );
    }
  });

  test("an empty window within the history is 0, and an earlier one that starts before the first PR is a dash, revert PRs included in the history", () => {
    // The first PR is a day into the window ending 21st July.
    const late = [on("2026-06-23"), on(TODAY)];
    assert.deepEqual(paces(late), [null, null, null, 0, 0, 7 / 30]);
    const exact = [on("2026-06-22", { is_revert: true }), on(TODAY)];
    assert.deepEqual(paces(exact), [null, null, 0, 0, 0, 7 / 30]);
    assert.deepEqual(paces([]), [null, null, null, null, null, 0]);
  });

  test("bars share one scale from 0 to the highest, with none for a dash or a figure that prints as 0.0", () => {
    /** @param {(number | null)[]} values */
    const heights = (values) =>
      paceBarHeights(values.map((pace) => ({ end: TODAY, pace })));
    assert.deepEqual(
      heights([null, 0, 0.04, 2, 5, 10]),
      [0, 0, 0, 0.2, 0.5, 1],
    );
    assert.deepEqual(
      heights([null, null, null, 0, 0.02, 0.04]),
      [0, 0, 0, 0, 0, 0],
    );
  });

  test("the steady-pace range follows its formula, needing 20 PRs with lines", () => {
    const rounded = (
      /** @type {import('../src/report/client.js').Row[]} */ prs,
    ) => {
      const range = steadyRange(prs);
      return range && [range.low.toFixed(3), range.high.toFixed(3)];
    };
    const forty = many(40, TODAY);
    assert.deepEqual(rounded(forty), ["0.594", "1.682"]);
    assert.deepEqual(
      rounded([...forty.slice(1), on(TODAY, { lines: 10000 })]),
      ["0.453", "2.207"],
    );
    const docsOnly = on(TODAY, { lines: 0 });
    assert.equal(rounded([...many(19, TODAY), docsOnly]), null);
    assert.deepEqual(
      rounded([...many(20, TODAY), docsOnly]),
      rounded(many(20, TODAY)),
    );
  });

  test("a change shows with its steady-pace range, whether inside it or outside", () => {
    const range =
      "At a steady pace, about nine changes in ten would fall between −41% and +68%. A change inside that range fits a steady pace.";
    /**
     * @param {number} before
     * @param {number} latest
     */
    const change = (before, latest) => {
      const { change, notes } = block([
        oldest,
        ...many(before, "2026-09-01"),
        ...many(latest, "2026-10-01"),
      ]);
      assert.deepEqual(notes, [range, ADVICE, LAST_DAY]);
      return change;
    };
    assert.equal(change(20, 20), "No change vs previous 30 days");
    assert.equal(change(18, 22), "▲ 22% vs previous 30 days");
    assert.equal(change(22, 18), "▼ 18% vs previous 30 days");
    assert.equal(change(10, 30), "▲ 200% vs previous 30 days");
  });

  test("equal sums that differ by a float rounding error are no change", () => {
    const sizes = [154, 333, 77, 12, 981];
    const { change } = block([
      oldest,
      ...sizes.map((lines) => on("2026-09-01", { lines })),
      ...sizes.toReversed().map((lines) => on("2026-10-01", { lines })),
    ]);
    assert.equal(change, "No change vs previous 30 days");
  });

  test("the cases are checked in order: missing history, a previous window at 0, the latest at 0, then too few PRs", () => {
    /** @param {import('../src/report/client.js').Row[]} rows */
    const lines = (rows) => {
      const { change, notes } = block(rows);
      return { change, notes };
    };
    // The previous window starts on 21st August, a day before the first PR,
    // and holds enough PRs for a range.
    assert.deepEqual(
      lines([...many(20, "2026-08-22"), ...many(20, "2026-10-01")]),
      { change: null, notes: [TOO_LITTLE_HISTORY] },
    );
    // Missing history comes before a previous window at 0.
    assert.deepEqual(lines([]), { change: null, notes: [TOO_LITTLE_HISTORY] });
    // The previous window is empty, then holds only a docs-only PR, and the
    // latest has enough PRs for a range or is empty too.
    const none = { change: null, notes: [ADVICE, LAST_DAY] };
    assert.deepEqual(lines([oldest, ...many(20, "2026-10-01")]), none);
    assert.deepEqual(
      lines([
        oldest,
        on("2026-09-01", { lines: 0 }),
        ...many(20, "2026-10-01"),
      ]),
      none,
    );
    assert.deepEqual(lines([oldest]), none);
    assert.deepEqual(lines([oldest, ...many(20, "2026-09-01")]), {
      change: "▼ 100% vs previous 30 days",
      notes: [ADVICE, LAST_DAY],
    });
    assert.deepEqual(
      lines([oldest, ...many(9, "2026-09-01"), ...many(10, "2026-10-01")]),
      {
        change: "▲ 11% vs previous 30 days",
        notes: [TOO_FEW, ADVICE, LAST_DAY],
      },
    );
  });

  /**
   * What `renderReport` tells the page the card may show.
   * @param {import('../src/scan.js').ScanResult} scan
   */
  const shows = (scan) => {
    const call = /^main\(.*\), (\{.*\})\);$/m.exec(renderReport(scan));
    assert.ok(call);
    return JSON.parse(call[1]);
  };
  /**
   * The card as the page works it out.
   * @param {import('../src/scan.js').ScanResult} scan
   */
  const card = (scan) =>
    paceCard(
      scan,
      /** @type {import('../src/report/client.js').Row[]} */ (scan.prs),
      TODAY,
      UTC,
      shows(scan),
    );
  const TWELVE = { direct_commits_30d: 12, direct_lines_30d: 3400 };

  test("the notice totals direct commits over every repo beside the Lines changed tile's 30 days", () => {
    const rows = [
      on("2026-09-19", { lines: 7000 }),
      on("2026-09-20", { lines: 9000 }),
      on("2026-10-01", { lines: 1500, reverted_by: "abc", repo: "api" }),
      on("2026-10-02", { lines: 1500, is_revert: true, repo: "api" }),
      on(TODAY, { lines: 145 }),
    ];
    const { from, to } = presetRange("30d", {
      generatedDay: TODAY,
      firstDay: TODAY,
      endDay: TODAY,
    });
    const tile = formatMetric(
      metrics().lines.value(
        totalsOf(rows.filter((r) => r.day >= from && r.day <= to)),
      ),
      "lines",
    );
    assert.equal(tile, "10,645");
    const repos = [
      { direct_commits_30d: 5, direct_lines_30d: 3000 },
      { direct_commits_30d: 7, direct_lines_30d: 400 },
      { direct_commits_30d: 0, direct_lines_30d: 0 },
    ];
    assert.equal(
      card(scanOf(rows, repos)).notice,
      `Not counted: 12 direct commits (3,400 lines) in these 30 days, beside ${tile} lines changed in PRs. Only PRs count, and some may be rebase-merged PRs.`,
    );
    assert.equal(
      card(
        scanOf(
          [on(TODAY, { lines: 1 })],
          [{ direct_commits_30d: 1, direct_lines_30d: 1 }],
        ),
      ).notice,
      "Not counted: 1 direct commit (1 line) in these 30 days, beside 1 line changed in PRs. Only PRs count, and some may be rebase-merged PRs.",
    );
  });

  test("no notice for a count of 0 or a scan without the fields", () => {
    for (const repo of [{ direct_commits_30d: 0, direct_lines_30d: 0 }, {}]) {
      const shown = card(scanOf([on(TODAY)], [repo]));
      assert.equal(shown.notice, null);
      assert.ok(shown.block);
    }
  });

  test("the block is left out for a scan pace --from refuses for one person, and the notice then names its dates", () => {
    const scan = scanOf([on(TODAY)], [TWELVE]);
    /** @param {Partial<typeof scan.options>} options */
    const under = (options) =>
      card({ ...scan, options: { ...scan.options, ...options } });
    for (const options of [{ all_authors: true }, { include_docs: true }]) {
      assert.deepEqual(under(options), {
        block: null,
        notice:
          "Not counted: 12 direct commits (3,400 lines) in the 30 days to 19 Oct 2026, beside 100 lines changed in PRs. Only PRs count, and some may be rebase-merged PRs.",
      });
    }
    // Such a scan leaves the notice's fields out.
    const bounded = scanOf([on(TODAY)]);
    for (const options of [{ since: "2026-01-01" }, { until: TODAY }]) {
      assert.deepEqual(
        card({ ...bounded, options: { ...bounded.options, ...options } }),
        { block: null, notice: null },
      );
    }
  });

  test("another major's scan, or one with a malformed version, gets neither the block nor the notice", () => {
    const scan = scanOf([on(TODAY)], [TWELVE]);
    const major = Number(PKG.version.split(".")[0]);
    /** @param {unknown} version */
    const under = (version) =>
      card({ ...scan, version: /** @type {string} */ (version) });
    for (const version of [
      PKG.version,
      `${major}.99.0`,
      // A scan without a version is major 1's.
      ...(major === 1 ? [undefined] : []),
    ]) {
      const { block, notice } = under(version);
      assert.ok(block, String(version));
      assert.ok(notice, String(version));
    }
    for (const version of [
      `${major + 1}.0.0`,
      `${major - 1}.2.3`,
      `v${PKG.version}`,
      String(major),
      major,
      "",
      null,
    ]) {
      assert.deepEqual(
        under(version),
        { block: null, notice: null },
        String(version),
      );
    }
  });
});

describe("HTML report", () => {
  /** @type {import('../src/scan.js').ScanResult} */
  const scan = {
    generated_at: "2026-10-17T21:00:00+01:00",
    options: {
      authors: ["dev@example.com"],
      all_authors: false,
      include_docs: false,
      exclude: [],
      since: null,
      until: null,
      timezone: "Europe/London",
    },
    repos: [
      {
        name: "app",
        path: "/home/someone/code/app",
        branch: "origin/main",
        prs: 1,
        direct_commits_ignored: 3,
        direct_commits_30d: 2,
        direct_lines_30d: 40,
        warnings: ["git fetch failed (/home/someone/code/app) – scanned"],
      },
    ],
    prs: [
      {
        ...row({
          title: 'Fix </script><script>alert(1)</script> "$&" /*SCRIPT*/',
        }),
      },
    ],
  };
  const html = renderReport(scan);

  test("embeds the scan so that titles can't break out of the data block", () => {
    const match =
      /<script type="application\/json" id="scan-data">([\s\S]*?)<\/script>/.exec(
        html,
      );
    assert.ok(match);
    const { path, warnings, ...repo } = scan.repos[0];
    assert.deepEqual(
      JSON.parse(match[1]),
      JSON.parse(JSON.stringify({ ...scan, repos: [repo] })),
    );
    assert.equal(html.match(/<\/script>/g)?.length, 2);
  });

  test("the page's script carries the PR pace block's fixed labels", () => {
    for (const label of [
      "All scanned repos · 30 days to ",
      "PR pace per week in each 30-day window, by end date",
    ]) {
      assert.ok(html.includes(label), label);
    }
  });

  test("leaves repos' paths and warnings out of the embedded scan", () => {
    assert.doesNotMatch(html, /someone/);
  });

  test("the header names the authors and every exclusion", () => {
    const line = (/** @type {Partial<typeof scan.options>} */ options) =>
      metaLine(
        { ...scan, options: { ...scan.options, ...options } },
        "2026-10-17",
      );
    assert.match(
      line({}),
      /dev@example\.com · .* lines leave out docs, lockfiles and generated files$/,
    );
    assert.match(
      line({ include_docs: true, exclude: ["*.snap", "src/gen"] }),
      /lines leave out lockfiles, generated files, "\*\.snap" and "src\/gen"$/,
    );
    assert.match(
      line({ authors: [] }),
      /no PRs counted, as no repo that could be scanned has git user\.email set/,
    );
    const skipped = scan.repos.map((repo) => ({ ...repo, branch: null }));
    assert.match(
      metaLine(
        { ...scan, repos: skipped, options: { ...scan.options, authors: [] } },
        "2026-10-17",
      ),
      /no PRs counted, as no repo could be scanned – the scan's warnings say why/,
    );
  });

  test("makes no external requests and carries a script that parses", () => {
    assert.doesNotMatch(
      html,
      /<script[^>]+src=|<link\b(?![^>]*href="data:)|@import|url\(|fetch\(|XMLHttpRequest|import\(/,
    );
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";
    assert.match(script, /function main\(scan, shows\)/);
    assert.doesNotThrow(() => new Function(script));
  });
});
