#!/usr/bin/env node
/**
 * Fails if any tracked file looks like it contains a real Paystack key or
 * webhook signing secret. Placeholders with long runs of `x` are allowed.
 * Run: npm run check:secrets
 */
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

const PATTERNS = [
  /sk_(test|live)_[A-Za-z0-9]{10,}/g,
  /pk_live_[A-Za-z0-9]{10,}/g,
  /whsec_[A-Za-z0-9]{10,}/g,
  /pk_test_(?!x{6,})[A-Za-z0-9]{10,}/g,
];

const ALLOW_SELF = new Set(["scripts/check-secrets.mjs"]);

function placeholdersAllowed(match) {
  const value = match.slice(match.indexOf("_", 2) + 1);
  return /^x{6,}$/i.test(value) || /REPLACE|YOUR_|EXAMPLE|PLACEHOLDER/i.test(match);
}

let files;
try {
  files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
} catch {
  // Not a git repo: scan the working tree list from find.
  files = execFileSync("git", ["ls-files", "--others", "--cached", "--exclude-standard", "-z"], {
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);
}

const findings = [];
for (const file of files) {
  if (ALLOW_SELF.has(file)) continue;
  let stat;
  try {
    stat = statSync(file);
  } catch {
    continue;
  }
  if (!stat.isFile() || stat.size > 2_000_000) continue;
  if (/\.(png|jpe?g|gif|webp|ico|woff2?|sql|lock)$/i.test(file)) continue;

  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const pattern of PATTERNS) {
      pattern.lastIndex = 0;
      let match;
      while ((match = pattern.exec(line))) {
        if (placeholdersAllowed(match[0])) continue;
        findings.push({ file, line: index + 1, preview: `${match[0].slice(0, 8)}…` });
      }
    }
  });
}

if (findings.length) {
  console.error("Secret check failed. Possible Paystack secret(s) found:");
  for (const f of findings) console.error(`  ${f.file}:${f.line}  ${f.preview}`);
  console.error("Remove the value, rotate the key in Paystack, and use env/.dev.vars only.");
  process.exit(1);
}
console.log(`Secret check passed (${files.length} tracked files scanned).`);
