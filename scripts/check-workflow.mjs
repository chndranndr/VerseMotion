// Read-only smoke check for the two agent entry points and their receipt.
// Never execute a command read from Markdown or the manifest.
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (file) => readFileSync(file, "utf8");
const checkFile = (from, to) => {
  const target = path.resolve(path.dirname(from), to);
  const relative = path.relative(root, target);
  assert(
    relative &&
      !relative.startsWith(".." + path.sep) &&
      !path.isAbsolute(relative),
    `Outside project: ${to}`,
  );
  assert(statSync(target).isFile(), `Missing file: ${to}`);
};
const guide = "docs/index.md";
for (const file of ["AGENTS.md", guide]) {
  for (const [, href] of read(file).matchAll(/\]\(([^)\s]+)\)/g)) {
    if (href.startsWith("https://") || href.startsWith("http://")) continue;
    const [target] = href.split("#");
    if (target) checkFile(file, target);
  }
}
assert(
  read("AGENTS.md").includes("(docs/index.md#task-workflow)") &&
    /^## Task workflow$/m.test(read(guide)),
  "Missing task workflow entry point",
);
const receipt = JSON.parse(read(".harness/manifest.json"));
const scripts = JSON.parse(read("package.json")).scripts;
assert.equal(receipt.schema_version, 2);
for (const artifact of new Set([
  ...receipt.managed_artifacts,
  ...Object.values(receipt.capabilities).flatMap((c) => c.artifacts),
]))
  checkFile("package.json", artifact);
for (const command of Object.values(receipt.commands).filter(Boolean)) {
  if (command === "npm ci") continue;
  const name =
    command === "npm test" ? "test" : /^npm run ([\w:-]+)$/.exec(command)?.[1];
  assert(
    name && Object.hasOwn(scripts, name),
    `Unknown package command: ${command}`,
  );
}
// See Kuskus manifest schema v2. Verification entries only reference a recorded
// command verbatim or a deterministic inspection from the closed vocabulary.
// Focused non-slot commands belong in docs/index.md, not executable evidence.
const inspections = new Set([
  "inspect: project has no interactive surface",
  "inspect: adapter exposes the critical surface",
  "inspect: generated paths have regeneration evidence",
  "inspect: findings have evidence and remediation",
  "inspect: links resolve",
  "inspect: agent workflow is discoverable",
  "inspect: manifest matches observed artifacts",
]);
const commands = new Set(Object.values(receipt.commands).filter(Boolean));
const token = "[A-Za-z0-9_.\\/:@%+=,-]+";
const grammar = new RegExp(`^${token}(?: ${token})*$`);
for (const [name, capability] of Object.entries(receipt.capabilities)) {
  if (capability.verify === undefined) {
    assert.notEqual(
      capability.status,
      "implemented",
      `Missing evidence: ${name}`,
    );
    continue;
  }
  assert(
    Array.isArray(capability.verify) && capability.verify.length,
    `Empty evidence: ${name}`,
  );
  for (const value of capability.verify) {
    assert.equal(typeof value, "string", `Non-string evidence: ${name}`);
    if (inspections.has(value)) continue;
    assert(
      commands.has(value) &&
        grammar.test(value) &&
        value.split(" ").every(
          (part) =>
            !path.isAbsolute(part) &&
            !/^[A-Za-z]:\//.test(part) &&
            !part.split("/").includes(".."),
        ),
      `Unsupported verification entry in ${name}: ${value}`,
    );
  }
}
// evidence_gaps are migration records, not benchmark results or a status log.
assert(Array.isArray(receipt.evidence_gaps), "evidence_gaps must be an array");
for (const gap of receipt.evidence_gaps) {
  assert(
    gap && typeof gap === "object" && !Array.isArray(gap),
    "Invalid evidence gap record",
  );
  assert.deepEqual(Object.keys(gap).sort(), [
    "artifacts",
    "next_step",
    "reason",
    "source_capability",
  ]);
  assert(Array.isArray(gap.artifacts), "Invalid evidence gap artifacts");
  for (const artifact of gap.artifacts)
    assert(
      typeof artifact === "string" &&
        artifact.length > 0 &&
        !path.isAbsolute(artifact) &&
        !/^[A-Za-z]:\//.test(artifact) &&
        !artifact.includes("\\") &&
        !artifact.split("/").includes(".."),
      "Gap artifact must be repository-relative",
    );
  for (const key of ["source_capability", "reason", "next_step"])
    assert(typeof gap[key] === "string" && gap[key].trim(), `Invalid evidence gap ${key}`);
}
console.log(
  "PASS: local workflow links, receipt artifacts, npm command mappings and verification grammar",
);
