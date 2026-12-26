const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

async function prepareBackend() {
  const frontendDirectory = path.resolve(__dirname, "..");
  const backendDirectory = path.resolve(frontendDirectory, "..", "backend");
  const stagingDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), "esm-rest-house-backend-")
  );

  try {
    await fs.cp(
      path.join(backendDirectory, "dist"),
      path.join(stagingDirectory, "dist"),
      { recursive: true }
    );
    for (const fileName of ["package.json", "package-lock.json"]) {
      await fs.copyFile(
        path.join(backendDirectory, fileName),
        path.join(stagingDirectory, fileName)
      );
    }
    return stagingDirectory;
  } catch (error) {
    await fs.rm(stagingDirectory, { recursive: true, force: true });
    throw error;
  }
}

module.exports = { prepareBackend };
