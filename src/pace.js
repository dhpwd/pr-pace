import {
  directCommitsText,
  formatPace,
  latestNames,
  medianLines,
  paceRange,
  paceWindows,
  rangeHolds,
} from "./report/client.js";
import { dayOf, zoneFormatter } from "./time.js";

/**
 * @typedef {{ today: string, pace: number, count: number, median: number | null }} Pace
 */

/**
 * The scan's run day, with the formatter for its timezone. Taking the run day
 * from `generated_at` gives a saved scan the same window whenever it's read.
 * @param {import('./scan.js').ScanResult} scan
 */
function runDayOf(scan) {
  const formatter = zoneFormatter(scan.options.timezone);
  return { today: dayOf(Date.parse(scan.generated_at), formatter), formatter };
}

/**
 * PR pace over the 30 days to the scan's run day – see "PR pace" in
 * docs/specs/v1.md.
 * @param {import('./scan.js').ScanResult} scan
 * @returns {Pace}
 */
export function paceOf(scan) {
  const { today, formatter } = runDayOf(scan);
  const [{ prs, pace }] = paceWindows(scan.prs, today, formatter, 1);
  return { today, pace, count: prs.length, median: medianLines(prs) };
}

/**
 * A `paceOf` result with the pace and median rounded as the share line and
 * the `pace --all-authors` table both print them – see "PR pace" in
 * docs/specs/v1.md. The table sorts on `Number` of the pace, so it stays a
 * plain decimal.
 * @param {Pace} result
 * @returns {{ today: string, pace: string, count: number, median: number | null }}
 */
function figuresOf(result) {
  return {
    ...result,
    pace: formatPace(result.pace),
    median: result.median === null ? null : Math.round(result.median),
  };
}

/**
 * "1" for "1.4.2" – the major version a PR pace line carries, and the one
 * `pace --from` requires a saved scan to share.
 * @param {string} version
 */
export function majorOf(version) {
  return version.split(".")[0];
}

// A semver package version, so the npx command that pace --from suggests for
// another major's scan can hold nothing from the file but a version.
const PACKAGE_VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/;

/**
 * Whether a saved scan's `version` is one pr-pace writes: a semver string, or
 * none, as scans had before the field.
 * @param {unknown} scanVersion
 * @returns {scanVersion is string | undefined}
 */
export function isScanVersion(scanVersion) {
  return (
    scanVersion === undefined ||
    (typeof scanVersion === "string" && PACKAGE_VERSION.test(scanVersion))
  );
}

/**
 * The major version that wrote a saved scan. A scan without a version came
 * from 1.0.x, the only releases that wrote none, so it reads as major 1
 * whichever version runs it.
 * @param {string | undefined} scanVersion
 */
function scanMajorOf(scanVersion) {
  return scanVersion === undefined ? "1" : majorOf(scanVersion);
}

/**
 * Whether the running version's major wrote a saved scan, so its PRs and lines
 * were counted by the same rules.
 * @param {unknown} scanVersion
 * @param {string} version the running package version
 */
export function isSameMajor(scanVersion, version) {
  return (
    isScanVersion(scanVersion) && scanMajorOf(scanVersion) === majorOf(version)
  );
}

/**
 * Why `pace --from` refuses a saved scan written by another major, or null
 * when the scan's major is the running one.
 * @param {string} file
 * @param {string | undefined} scanVersion
 * @param {string} version the running package version
 * @returns {string | null}
 */
export function versionRefusal(file, scanVersion, version) {
  if (isSameMajor(scanVersion, version)) return null;
  const major = scanMajorOf(scanVersion);
  const scanned = scanVersion ?? "1.0.x, before scans recorded their version";
  return `${file} was scanned with pr-pace ${scanned}, and this is pr-pace ${version} – a PR pace line must come from one major version's rules, so run pr-pace pace afresh, or print it with that version: npx pr-pace@${major} pace --from ${file}`;
}

/**
 * Why `pace --from` refuses a saved scan for the options it was run with,
 * worded to follow the file's name, or null when it takes the scan. The
 * report's PR pace block shows for the scans this takes for one person
 * (`renderReport` in src/report.js).
 * @param {import('./scan.js').ScanResult['options']} options
 * @param {boolean} allAuthors whether `--all-authors` was passed
 * @returns {string | null}
 */
export function optionsRefusal(options, allAuthors) {
  if (options.since !== null || options.until !== null) {
    return "was scanned with --since or --until, and PR pace always covers the 30 days to the day the scan ran – pass a scan run without them, or drop --from to scan afresh";
  }
  if (options.all_authors && !allAuthors) {
    return "was scanned with --all-authors – pass --all-authors to print a row per author, or pass a scan of one person's PRs";
  }
  if (!options.all_authors && allAuthors) {
    return "was scanned for one person, so it can't give a row per author – drop --all-authors, or drop --from to scan afresh";
  }
  if (options.include_docs) {
    return "was scanned with --include-docs, and every PR pace line counts lines the same way – pass a scan run without it, or drop --from to scan afresh";
  }
  return null;
}

/**
 * The one line to post: PR pace 69.1/wk · 30 days to 2026-10-19 · 100 PRs ·
 * median 500 lines · pr-pace v1.
 * @param {import('./scan.js').ScanResult} scan
 * @param {string} version the package version, of which the line carries the
 * major
 */
export function paceLine(scan, version) {
  const { today, pace, count, median } = figuresOf(paceOf(scan));
  return [
    `PR pace ${pace}/wk`,
    `30 days to ${today}`,
    `${count} PR${count === 1 ? "" : "s"}`,
    median === null
      ? "median –"
      : `median ${median} line${median === 1 ? "" : "s"}`,
    `pr-pace v${majorOf(version)}`,
  ].join(" · ");
}

/**
 * The line `pace` prints on stderr when direct commits were left out of the
 * scan's 30 days, or null when none were or the scan doesn't record them. The
 * report's notice says the same (`directNotice` in src/report/client.js).
 * @param {import('./scan.js').ScanResult} scan
 * @returns {string | null}
 */
export function directCommitsLine(scan) {
  const direct = directCommitsText(scan.repos, String);
  if (direct === null) return null;
  return `not counted: ${direct} in the 30 days to ${runDayOf(scan).today} – only PRs count, and some may be rebase-merged PRs`;
}

/**
 * `pace --all-authors`'s table: a header line, a column-header row, then a row
 * per author with a PR in the window, highest printed pace first – see "PR
 * pace" in docs/specs/v1.md. Each row's figures are `paceOf` over that
 * author's PRs alone. An author shows under the name the repo warnings use
 * (`authorCounts` in src/scan.js), over the whole scan rather than one repo,
 * with the email on their first PR only where rows share a name ignoring case
 * or the name is empty.
 * @param {import('./scan.js').ScanResult} scan
 * @param {string} version
 * @returns {string[]}
 */
export function authorPaceLines(scan, version) {
  const rows = scan.prs.map((pr) => ({
    pr,
    authorKey: pr.author_email.toLowerCase(),
    author_name: pr.author_name,
  }));
  const names = latestNames(rows);
  /** @type {Map<string, { key: string, name: string, email: string, prs: import('./scan.js').PrResult[] }>} */
  const authors = new Map();
  for (const { pr, authorKey: key } of rows) {
    const author = authors.get(key) ?? {
      key,
      name: names.get(key) ?? pr.author_name,
      email: pr.author_email,
      prs: [],
    };
    author.prs.push(pr);
    authors.set(key, author);
  }
  const { today, formatter } = runDayOf(scan);
  const holds = rangeHolds(paceRange(today), formatter);
  const table = [...authors.values()]
    .filter((author) =>
      author.prs.some((pr) => holds(Date.parse(pr.merged_at))),
    )
    .map((author) => {
      const { pace, count, median } = figuresOf(
        paceOf({ ...scan, prs: author.prs }),
      );
      return {
        ...author,
        cells: [pace, String(count), median === null ? "–" : String(median)],
      };
    });
  if (table.length === 0) return [];
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {Set<string>} */
  const shared = new Set();
  for (const { name } of table) {
    const lower = name.toLowerCase();
    if (seen.has(lower)) shared.add(lower);
    seen.add(lower);
  }
  // By code unit, as localeCompare varies with the machine's locale.
  const compare = (/** @type {string} */ a, /** @type {string} */ b) =>
    a < b ? -1 : a > b ? 1 : 0;
  // On the printed pace, so rows showing the same figure fall to the name and
  // the order can be checked from the output.
  table.sort(
    (a, b) =>
      Number(b.cells[0]) - Number(a.cells[0]) ||
      compare(a.name.toLowerCase(), b.name.toLowerCase()) ||
      compare(a.key, b.key),
  );
  const headers = ["pace/wk", "PRs", "median lines"];
  const widths = headers.map((header, i) =>
    Math.max(header.length, ...table.map((row) => row.cells[i].length)),
  );
  const line = (/** @type {string[]} */ cells, /** @type {string} */ author) =>
    [...cells.map((cell, i) => cell.padStart(widths[i])), author].join("  ");
  return [
    `PR pace · 30 days to ${today} · pr-pace v${majorOf(version)}`,
    line(headers, "author"),
    ...table.map((row) =>
      line(
        row.cells,
        row.name === ""
          ? `<${row.email}>`
          : shared.has(row.name.toLowerCase())
            ? `${row.name} <${row.email}>`
            : row.name,
      ),
    ),
  ];
}
