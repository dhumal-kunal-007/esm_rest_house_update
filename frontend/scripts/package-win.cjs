const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");
const { build, Platform } = require("electron-builder");
const { prepareBackend } = require("./prepare-backend.cjs");

const execFileAsync = promisify(execFile);

async function packageWindowsInstaller() {
  const frontendDirectory = path.resolve(__dirname, "..");
  const backendStagingDirectory = await prepareBackend();

  try {
    const npmCliPath = process.env.npm_execpath;
    if (!npmCliPath) {
      throw new Error("npm_execpath is unavailable; run this through an npm script.");
    }
    await execFileAsync(
      process.execPath,
      [npmCliPath, "ci", "--omit=dev", "--prefix", backendStagingDirectory],
      { cwd: frontendDirectory, maxBuffer: 10 * 1024 * 1024 }
    );

    const frontendPackage = JSON.parse(
      await fs.readFile(path.join(frontendDirectory, "package.json"), "utf8")
    );
    const buildConfig = { ...frontendPackage.build };
    delete buildConfig.publish;
    const backendResources = [
      ["dist", "backend/dist"],
      ["node_modules", "backend/node_modules"],
      ["package.json", "backend/package.json"],
    ].map(([source, destination]) => ({
      from: path.join(backendStagingDirectory, source),
      to: destination,
    }));

    await build({
      projectDir: frontendDirectory,
      config: {
        ...buildConfig,
        extraResources: backendResources,
      },
      targets: Platform.WINDOWS.createTarget("nsis"),
      publish: process.argv.includes("--publish") ? "always" : "never",
    });
  } finally {
    await fs.rm(backendStagingDirectory, { recursive: true, force: true });
  }
}

packageWindowsInstaller().catch((error) => {
  console.error("Unable to package the Windows installer:", error);
  process.exitCode = 1;
});
