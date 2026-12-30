#!/usr/bin/env node
/**
 * Local grading benchmark harness (no Chess.com private data).
 * Usage: node scripts/benchmark-grading.mjs fixtures.json
 * fixtures: [{name, expectedGrade, actualGrade, expectedAccuracy, actualAccuracy}]
 */
import fs from "node:fs";

const file = process.argv[2];
if (!file) {
  console.error("Usage: node scripts/benchmark-grading.mjs <fixtures.json>");
  process.exit(2);
}
const rows = JSON.parse(fs.readFileSync(file, "utf8"));
if (!Array.isArray(rows)) throw new Error("fixtures must be array");

let gradeMatches = 0;
let accCount = 0;
let accErr = 0;
const confusion = new Map();
for (const r of rows) {
  if (r.expectedGrade && r.actualGrade) {
    if (r.expectedGrade === r.actualGrade) gradeMatches++;
    else {
      const k = `${r.expectedGrade} -> ${r.actualGrade}`;
      confusion.set(k, (confusion.get(k) || 0) + 1);
    }
  }
  if (Number.isFinite(r.expectedAccuracy) && Number.isFinite(r.actualAccuracy)) {
    accCount++;
    accErr += Math.abs(r.expectedAccuracy - r.actualAccuracy);
  }
}
console.log(JSON.stringify({
  total: rows.length,
  gradeAgreement: rows.length ? gradeMatches / rows.length : null,
  accuracyMAE: accCount ? accErr / accCount : null,
  confusion: Object.fromEntries(confusion),
}, null, 2));
