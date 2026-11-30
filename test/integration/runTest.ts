import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runTests } from "@vscode/test-electron";

async function main(): Promise<void> {
  // Compilé dans dist/test/.
  const root = resolve(__dirname, "..", "..");
  // Dossier court : VS Code y crée des sockets dont le chemin est limité en longueur.
  const userData = await mkdtemp(join(tmpdir(), "pwe-"));
  const temporary = await realpath(tmpdir());
  try {
    await runTests({
      // Les dépôts de test ne dépendent ni d'un dépôt qui les contiendrait ni de la
      // configuration git de la machine.
      extensionTestsEnv: {
        GIT_CEILING_DIRECTORIES: temporary,
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
      // Le minimum de `engines.vscode` se teste avec VSCODE_TEST_VERSION=1.100.0.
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
