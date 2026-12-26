import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { preflightLiveStudy } from "../lib/study/live-study";

const args = process.argv.slice(2);
try {
  if (args.length > 1 || args.some((argument) => argument.startsWith("--"))) {
    throw new Error("Usage: npm run study:preflight -- optional-manifest.json. No execute option exists.");
  }
  const root = fileURLToPath(new URL("../", import.meta.url));
  const path = args[0] ? resolve(args[0]) : resolve(root, "data/live-study-pilot.json");
  const report = preflightLiveStudy(JSON.parse(readFileSync(path, "utf8")));
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const dirty = Boolean(execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim());
  console.log(JSON.stringify({ ...report, inspectedRevision: revision, uncommittedChanges: dirty }, null, 2));
} catch (error) {
  // Schema/input errors must not dump private brief strings or credential-like fields.
  console.error(error instanceof Error && error.message.startsWith("Usage:") ? error.message : "Study preflight failed: invalid or unreadable manifest. No provider request was made.");
  process.exitCode = 1;
}
