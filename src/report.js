import { readFileSync } from "node:fs";
import { isScanVersion, majorOf, scanMajorOf } from "./pace.js";
import * as client from "./report/client.js";
import { VERSION } from "./scan.js";
import * as time from "./time.js";

const TEMPLATE = new URL("./report/template.html", import.meta.url);

/**
 * The report's script: the browser code's functions inlined from source, then
 * a call to main with the embedded scan.
 * @param {boolean} sameMajor
 */
function reportScript(sameMajor) {
  const functions = [...Object.values(time), ...Object.values(client)];
  for (const fn of functions) {
    if (typeof fn !== "function") {
      throw new Error("report modules may only export functions");
    }
  }
  return [
    '"use strict";',
    ...functions.map(String),
    `main(JSON.parse(document.getElementById("scan-data").textContent), ${sameMajor});`,
  ].join("\n\n");
}

/**
 * Renders the self-contained HTML report for a scan.
 * @param {import('./scan.js').ScanResult} scan
 */
export function renderReport(scan) {
  // Repos' paths and warnings stay out – see "HTML report" in docs/specs/v1.md.
  const embedded = {
    ...scan,
    repos: scan.repos.map((repo) => ({
      name: repo.name,
      branch: repo.branch,
      prs: repo.prs,
      direct_commits_ignored: repo.direct_commits_ignored,
      direct_commits_30d: repo.direct_commits_30d,
      direct_lines_30d: repo.direct_lines_30d,
    })),
  };
  const sameMajor =
    isScanVersion(scan.version) &&
    scanMajorOf(scan.version) === majorOf(VERSION);
  // Escaping "<" keeps titles like "</script>" from closing the data block.
  const data = JSON.stringify(embedded).replace(/</g, "\\u003c");
  return readFileSync(TEMPLATE, "utf8")
    .replace("/*SCRIPT*/", () => reportScript(sameMajor))
    .replace("/*DATA*/", () => data);
}
