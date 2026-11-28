#!/usr/bin/env node
// Runs tests/*.test.mjs with the built-in test runner. Listing the files here keeps the
// run limited to this folder (not, say, a smoke-test scratch repo) and works the same
// on every Node version and shell, without relying on glob support.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const files = readdirSync(here).filter((f) => f.endsWith(".test.mjs")).sort().map((f) => join(here, f));
const r = spawnSync(process.execPath, ["--test", ...files, ...process.argv.slice(2)], { stdio: "inherit" });
process.exitCode = r.status ?? 1;
