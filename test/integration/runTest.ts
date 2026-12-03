import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runTests } from "@vscode/test-electron";

async function main(): Promise<void> {
  // Compiled into dist/test/.
  const root = resolve(__dirname, "..", "..");
  // Short folder: VS Code creates sockets in it whose path is limited in length.
  const userData = await mkdtemp(join(tmpdir(), "pwe-"));
  const temporary = await realpath(tmpdir());
  try {
    await runTests({
      // Test repositories depend neither on a containing repository nor on the git
      // configuration of the machine.
      extensionTestsEnv: {
        GIT_CEILING_DIRECTORIES: temporary,
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
      // The minimum of `engines.vscode` is tested with VSCODE_TEST_VERSION=1.100.0.
      version: process.env.VSCODE_TEST_VERSION ?? "1.147.0",
      extensionDevelopmentPath: root,
      extensionTestsPath: join(__dirname, "smoke.js"),
      launchArgs: ["--disable-extensions", "--disable-workspace-trust", `--user-data-dir=${userData}`],
    });
  } finally {
    await rm(userData, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
