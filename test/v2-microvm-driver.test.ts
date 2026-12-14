import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { SandboxSpec } from "../src/v2/contracts/sandbox.ts";
import {
  buildMicroVmSpec,
  createMicroVmSandboxDriver,
  detectAvailableDrivers,
  type MicroVmRuntimeSpec,
} from "../src/v2/worker/microvm-driver.ts";

function makeBaseSpec(worktreePath: string, overrides?: Partial<SandboxSpec>): SandboxSpec {
  return {
    runId: "run_vm_1",
    workspaceId: "ws_alpha",
    driver: "microvm",
    networkMode: "proxy_ro",
    readsUntrustedExternal: true,
    allowMutatingCapabilities: false,
    mounts: [{ repoSlug: "app", worktreePath, readOnly: false }],
    proxyRules: [{ domain: "api.github.com", methods: ["GET"] }],
    wallTimeoutMs: 30_000,
    ...overrides,
  };
}

test("buildMicroVmSpec enforces zero network interfaces, ro /nix/store virtiofs, vsock proxy, and untrusted isolation", () => {
  const spec = makeBaseSpec("/tmp/wt-app");
  const vm = buildMicroVmSpec(spec, { hypervisor: "cloud-hypervisor", vcpu: 4, memMiB: 2048, vsockCid: 9, vsockProxyPort: 6000 });

  assert.equal(vm.hypervisor, "cloud-hypervisor");
  assert.equal(vm.vcpu, 4);
  assert.equal(vm.memMiB, 2048);
  assert.deepEqual(vm.networkInterfaces, []);
  assert.equal(vm.vsockCid, 9);
  assert.equal(vm.vsockProxyPort, 6000);
  assert.equal(vm.shares.length, 2);
  assert.equal(vm.shares[0]?.source, "/nix/store");
  assert.equal(vm.shares[0]?.readOnly, true);
  assert.equal(vm.shares[1]?.mountPoint, "/workspace/app");
  assert.ok(vm.env.some(([k, v]) => k === "HOME" && v === "/work/home"));
  assert.ok(vm.env.some(([k, v]) => k === "DARIUS_PROXY_VSOCK" && v === "vsock://2:6000"));
  assert.ok(vm.nixExpression.includes('hypervisor = "cloud-hypervisor";'));
  assert.ok(vm.nixExpression.includes("interfaces = [ ];"));
  assert.ok(vm.nixExpression.includes('fileSystems."/nix/store".options = [ "ro" ];'));
  assert.ok(vm.nixExpression.includes("vsock.cid = 9;"));

  // networkMode='none' omits vsock completely.
  const airgapped = buildMicroVmSpec(makeBaseSpec("/tmp/wt-app", { networkMode: "none", proxyRules: [] }));
  assert.equal(airgapped.vsockCid, null);
  assert.equal(airgapped.vsockProxyPort, null);
  assert.ok(!airgapped.nixExpression.includes("vsock.cid"));

  // Untrusted-input job requesting proxy_rw is rejected.
  assert.throws(
    () => buildMicroVmSpec(makeBaseSpec("/tmp/wt-app", { networkMode: "proxy_rw" })),
    /untrusted external input jobs cannot use proxy_rw/u,
  );

  // Non-microvm driver spec is rejected.
  assert.throws(
    () => buildMicroVmSpec(makeBaseSpec("/tmp/wt-app", { driver: "container" })),
    /requires driver='microvm'/u,
  );
});

test("createMicroVmSandboxDriver executes via runner, guards .git writes, and cleans up on destroy", async () => {
  const dir = mkdtempSync(join(tmpdir(), "darius-v2-microvm-"));
  try {
    writeFileSync(join(dir, "hello.txt"), "initial", "utf8");
    let capturedVm: MicroVmRuntimeSpec | null = null;
    const driver = createMicroVmSandboxDriver({
      hypervisor: "firecracker",
      execRunner: async (vmSpec, cmd) => {
        capturedVm = vmSpec;
        return {
          exitCode: 0,
          stdout: `ran ${cmd.join(" ")}`,
          stderr: "",
          durationMs: 12,
          timedOut: false,
        };
      },
    });
    assert.equal(driver.kind, "microvm");

    const handle = await driver.create(makeBaseSpec(dir));
    const res = await handle.exec(["echo", "ok"]);
    assert.equal(res.exitCode, 0);
    assert.equal(res.stdout, "ran echo ok");
    assert.ok(capturedVm !== null);

    const bytes = await handle.readFile("/workspace/app/hello.txt");
    assert.equal(Buffer.from(bytes).toString("utf8"), "initial");

    await handle.writeFile("/workspace/app/out.txt", Buffer.from("updated", "utf8"));
    assert.equal(readFileSync(join(dir, "out.txt"), "utf8"), "updated");

    // Refuses .git writes and path escapes.
    await assert.rejects(() => handle.writeFile("/workspace/app/.git/config", Buffer.from("x")), /\.git/u);
    await assert.rejects(() => handle.readFile("/workspace/app/../../etc/passwd"), /escapes mount root/u);

    await handle.destroy();
    await assert.rejects(() => handle.exec(["true"]), /already destroyed/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("detectAvailableDrivers reports container and microvm capabilities from probes", () => {
  const both = detectAvailableDrivers({ hasPodman: () => true, hasKvm: () => true });
  assert.deepEqual(both.drivers, ["container", "microvm"]);
  assert.equal(both.hasPodman, true);
  assert.equal(both.hasKvm, true);

  const containerOnly = detectAvailableDrivers({ hasPodman: () => true, hasKvm: () => false });
  assert.deepEqual(containerOnly.drivers, ["container"]);

  const neither = detectAvailableDrivers({ hasPodman: () => false, hasKvm: () => false });
  assert.deepEqual(neither.drivers, []);
});
