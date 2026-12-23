import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("build_docs_site.py builds clean self-contained HTML with leak check, sidebar, filter, version pill, and theme toggle", () => {
  const outDir = mkdtempSync(join(tmpdir(), "darius-v2-docs-site-"));
  try {
    const res = spawnSync("python3", ["scripts/build_docs_site.py", "--check-leaks", "--out", outDir], {
      encoding: "utf8",
    });
    assert.equal(res.status, 0, `docs build failed: ${res.stderr}`);

    const indexPath = join(outDir, "index.html");
    const archPath = join(outDir, "v2", "architecture.html");
    const cutoverPath = join(outDir, "v2", "cutover.html");
    const bayPath = join(outDir, "v2", "bay-deploy.html");
    const quickstartPath = join(outDir, "v2", "quickstart.html");
    const installPath = join(outDir, "v2", "install.html");
    const securityPath = join(outDir, "v2", "security.html");

    assert.equal(existsSync(indexPath), true);
    assert.equal(existsSync(archPath), true);
    assert.equal(existsSync(cutoverPath), true);
    assert.equal(existsSync(bayPath), true);
    assert.equal(existsSync(quickstartPath), true);
    assert.equal(existsSync(installPath), true);
    assert.equal(existsSync(securityPath), true);
    // Internal historical records and backlogs must never publish onto the public site.
    assert.equal(existsSync(join(outDir, "concept.html")), false);
    assert.equal(existsSync(join(outDir, "backlog.html")), false);

    const indexHtml = readFileSync(indexPath, "utf8");
    assert.ok(indexHtml.includes('id="doc-filter"'));
    assert.ok(indexHtml.includes('id="theme-toggle"'));
    assert.ok(indexHtml.includes('data-testid="version-pill"'));
    assert.ok(!indexHtml.includes("https://cdn."));
    assert.ok(!indexHtml.includes("border-left:"));

    const archHtml = readFileSync(archPath, "utf8");
    assert.ok(archHtml.includes("Speakable Durable Djinns"));
    assert.ok(archHtml.includes("Candles"));

    const installHtml = readFileSync(installPath, "utf8");
    assert.ok(installHtml.includes("<table>"), "GFM tables must render as HTML tables");
    assert.ok(installHtml.includes('href="self-hosting.html"'), "relative .md links must rewrite to .html");

    const cutoverHtml = readFileSync(cutoverPath, "utf8");
    assert.ok(cutoverHtml.includes("Operator Approval Gate"));
    assert.ok(cutoverHtml.includes("src/harness/gate.ts"));
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("build_docs_site.py --check-leaks exits non-zero when a private tailnet host or secret leaks into markdown", () => {
  const docsDir = mkdtempSync(join(tmpdir(), "darius-v2-docs-leak-src-"));
  const outDir = mkdtempSync(join(tmpdir(), "darius-v2-docs-leak-out-"));
  try {
    const fakeTailnet = ["host", "ts", "private-fleet", "com"].join(".");
    writeFileSync(join(docsDir, "leaked.md"), `# Bad Doc\n\nReachable at ${fakeTailnet}.\n`, "utf8");

    const res = spawnSync(
      "python3",
      ["scripts/build_docs_site.py", "--docs-dir", docsDir, "--out", outDir, "--check-leaks"],
      { encoding: "utf8" },
    );
    assert.notEqual(res.status, 0);
    assert.ok(res.stderr.includes("private_tailnet_domain"));

    // Standard Tailscale MagicDNS (*.ts.net) domains must also fail the leak check.
    const fakeTsNet = ["box", "tail1234", "ts", "net"].join(".");
    writeFileSync(join(docsDir, "leaked.md"), `# Bad Doc\n\nReachable at ${fakeTsNet}.\n`, "utf8");
    const resTsNet = spawnSync(
      "python3",
      ["scripts/build_docs_site.py", "--docs-dir", docsDir, "--out", outDir, "--check-leaks"],
      { encoding: "utf8" },
    );
    assert.notEqual(resTsNet.status, 0);
    assert.ok(resTsNet.stderr.includes("private_tailnet_domain"));
  } finally {
    rmSync(docsDir, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("Docs Site workflow always runs leak check and gates Pages setup and deploy on Pages availability", () => {
  const workflow = readFileSync(".github/workflows/docs.yml", "utf8");
  assert.ok(workflow.includes("python3 scripts/build_docs_site.py --check-leaks --out site"));
  assert.ok(workflow.includes("steps.pages-check.outputs.deploy == 'true'"));
  assert.ok(workflow.includes("needs.build.outputs.deploy == 'true'"));
  assert.ok(workflow.includes("actions/configure-pages@v5"));
  assert.ok(workflow.includes("actions/deploy-pages@v4"));
});
