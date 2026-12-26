import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { LiveStudyManifestSchema, preflightLiveStudy } from "../lib/study/live-study";

function fixture() {
  return JSON.parse(readFileSync(new URL("../data/live-study-pilot.json", import.meta.url), "utf8"));
}

test("the four-brief pilot is a preflight, not eight performed generations", () => {
  const manifest = fixture();
  const report = preflightLiveStudy(manifest);
  assert.equal(report.status, "preflight-only");
  assert.equal(report.performedGenerations, 0);
  assert.equal(report.briefCount, 4);
  assert.equal(report.plannedProjects, 8);
  assert.equal(report.minimumViewportCaptures, 24);
  assert.equal(report.nominalLogicalCalls, 32);
  assert.ok(report.blockers.some((blocker) => blocker.includes("spending")));
  assert.ok(report.blockers.some((blocker) => blocker.includes("architecture")));
  assert.ok(!JSON.stringify(report).includes(manifest.briefs[0].text));
  assert.match(manifest.briefs[1].text, /مطعم/);
  assert.ok(!manifest.briefs[1].text.includes("طµ"));
});

test("a frozen Fast board gives twelve nominal calls, not a billing ceiling", () => {
  const manifest = fixture();
  manifest.mode = "fast";
  const report = preflightLiveStudy(manifest);
  assert.equal(report.nominalLogicalCalls, 12);
  assert.match(report.callEstimateAssumptions, /not an HTTP\/cost ceiling/);
});

test("study model must be registered without a silent fallback", () => {
  const manifest = fixture();
  manifest.model = "unknown-model";
  assert.equal(LiveStudyManifestSchema.safeParse(manifest).success, false);
});

test("study identities, exact widths and contrasting opening intentions are enforced", () => {
  for (const change of [
    (manifest: ReturnType<typeof fixture>) => { manifest.briefs[1].id = manifest.briefs[0].id; },
    (manifest: ReturnType<typeof fixture>) => { manifest.briefs[0].openingContrast[1] = manifest.briefs[0].openingContrast[0]; },
    (manifest: ReturnType<typeof fixture>) => { manifest.viewports[0] = 375; },
    (manifest: ReturnType<typeof fixture>) => { manifest.apiKey = "DO_NOT_ACCEPT_OR_PRINT"; },
  ]) {
    const manifest = fixture();
    change(manifest);
    assert.equal(LiveStudyManifestSchema.safeParse(manifest).success, false);
  }
});

test("licensed asset records have bounded relative paths and do not prove bytes or rights", () => {
  const manifest = fixture();
  const record = { id: "owned-photo", path: "assets/owned-photo.webp", sha256: "a".repeat(64), source: "https://example.org/owned-photo", license: "Owner-authorized study use", rightsConfirmed: true };
  manifest.approvedSpendingUsd = 10;
  manifest.briefs[2].assets = [record, { ...record, id: "owned-photo-two", path: "assets/two.webp" }, { ...record, id: "owned-photo-three", path: "assets/three.webp" }];
  const report = preflightLiveStudy(manifest);
  assert.deepEqual(report.blockers, []);
  assert.equal(report.status, "preflight-only");
  assert.equal(report.performedGenerations, 0);
  assert.ok(report.unverified.some((item) => item.includes("SHA-256")));
  for (const invalidRecord of [
    { ...record, path: "assets/../outside.webp" },
    { ...record, path: "C:/private/photo.webp" },
    { ...record, source: "http://example.org/photo" },
    { ...record, rightsConfirmed: false },
    { ...record, sha256: "invented" },
  ]) {
    const invalid = structuredClone(manifest);
    invalid.briefs[2].assets[0] = invalidRecord;
    assert.equal(LiveStudyManifestSchema.safeParse(invalid).success, false);
  }
  manifest.briefs[2].assets[1] = record;
  assert.equal(LiveStudyManifestSchema.safeParse(manifest).success, false);
});

test("CLI rejects execute switches and unreadable inputs without leaking their text", () => {
  for (const argument of ["--execute=PRIVATE_API_KEY", "PRIVATE_BRIEF_DO_NOT_PRINT.json"]) {
    const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/preflight-live-study.ts", argument], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.ok(!result.stdout.includes("PRIVATE"));
    assert.ok(!result.stderr.includes("PRIVATE"));
  }
});
