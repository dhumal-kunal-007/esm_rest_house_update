const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
  safeStorage,
  utilityProcess,
} = require("electron");
const { autoUpdater } = require("electron-updater");
const { execFile } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const net = require("node:net");
const os = require("node:os");
const path = require("path");
const { promisify } = require("node:util");
const { pathToFileURL } = require("node:url");

let mainWindow;
let backendProcess;

const execFileAsync = promisify(execFile);
const backendUrl = "http://127.0.0.1:5000/api/health";
const requiredEnvironmentKeys = [
  "DB_HOST",
  "DB_PORT",
  "DB_NAME",
  "DB_USER",
  "DB_PASSWORD",
  "AUTH_TOKEN_SECRET",
];

function readEnvironmentValue(contents, key) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = contents.match(
    new RegExp(`^\\s*${escapedKey}\\s*=\\s*(.*)$`, "m")
  );
  if (!match) {
    return "";
  }

  return match[1].trim().replace(/^(["'])(.*)\1$/, "$2");
}

async function ensureBackendConfiguration() {
  const configDirectory = path.join(app.getPath("userData"), "backend");
  const configPath = path.join(configDirectory, ".env");

  try {
    await fs.access(configPath);
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }

    const selection = await dialog.showOpenDialog({
      title: "Select the backend .env configuration file",
      buttonLabel: "Use configuration",
      properties: ["openFile"],
      filters: [
        { name: "Environment file", extensions: ["env"] },
        { name: "All files", extensions: ["*"] },
      ],
    });

    if (selection.canceled || selection.filePaths.length === 0) {
      throw new Error(
        "Backend configuration is required. Select the backend .env file to continue."
      );
    }

    await fs.mkdir(configDirectory, { recursive: true });
    await fs.copyFile(selection.filePaths[0], configPath);
  }

  const contents = await fs.readFile(configPath, "utf8");
  validateBackendConfiguration(contents, configPath);

  return { configDirectory, configPath };
}

function validateBackendConfiguration(contents, configPath) {
  const missingKeys = requiredEnvironmentKeys.filter(
    (key) => !readEnvironmentValue(contents, key)
  );
  const tokenSecret = readEnvironmentValue(contents, "AUTH_TOKEN_SECRET");
  const dbPort = Number(readEnvironmentValue(contents, "DB_PORT"));

  if (!Number.isInteger(dbPort) || dbPort < 1 || dbPort > 65535) {
    missingKeys.push("DB_PORT (a valid port number)");
  }

  if (
    tokenSecret.startsWith("REPLACE_") ||
    Buffer.byteLength(tokenSecret, "utf8") < 32
  ) {
    missingKeys.push("AUTH_TOKEN_SECRET (at least 32 non-placeholder bytes)");
  }

  if (missingKeys.length > 0) {
    throw new Error(
      `The backend .env file at ${configPath} is missing valid settings: ${missingKeys.join(", ")}.`
    );
  }
}

function isPortAvailable() {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({
      host: "127.0.0.1",
      port: 5000,
    });

    socket.once("connect", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", (error) => {
      socket.destroy();
      if (error.code === "ECONNREFUSED" || error.code === "ETIMEDOUT") {
        resolve(true);
      } else {
        reject(error);
      }
    });
  });
}

async function waitForBackend() {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    let response;
    try {
      response = await fetch(backendUrl, {
        signal: AbortSignal.timeout(2000),
      });
    } catch (error) {
      if (
        error.name === "TypeError" &&
        ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH"].includes(
          error.cause?.code
        )
      ) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        continue;
      }
      if (error.name === "TimeoutError" || error.name === "AbortError") {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        continue;
      }
      throw error;
    }

    if (!response.ok) {
      const result = await response.json().catch(() => null);
      throw new Error(
        result?.message ||
          "The backend is running, but it cannot connect to PostgreSQL."
      );
    }

    const result = await response.json();
    if (result.success && result.database === "PostgreSQL connected") {
      return;
    }

    throw new Error(
      result.message || "The backend is not ready to serve requests."
    );
  }

  throw new Error(
    "The backend did not start within 30 seconds. Check that PostgreSQL is running."
  );
}

async function startPackagedBackend() {
  if (!(await isPortAvailable())) {
    await waitForBackend();
    return;
  }

  const { configDirectory } = await ensureBackendConfiguration();
  const backendEntry = path.join(
    process.resourcesPath,
    "backend",
    "dist",
    "server.js"
  );

  backendProcess = utilityProcess.fork(backendEntry, [], {
    cwd: configDirectory,
    env: {
      ...process.env,
      PORT: "5000",
    },
    stdio: "pipe",
  });

  backendProcess.stdout?.on("data", (data) => {
    console.log(`[backend] ${data.toString().trimEnd()}`);
  });
  backendProcess.stderr?.on("data", (data) => {
    console.error(`[backend] ${data.toString().trimEnd()}`);
  });
  backendProcess.on("spawn", () => {
    console.log("Packaged backend process started.");
  });
  backendProcess.on("exit", (code) => {
    if (code !== 0) {
      console.error(`Packaged backend exited with code ${code}.`);
    }
  });

  await waitForBackend();
}

function configureAutoUpdates() {
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on("error", (error) => {
    console.error("Desktop app update check failed:", error);
  });
  autoUpdater.on("update-downloaded", (info) => {
    void dialog
      .showMessageBox(mainWindow, {
        type: "info",
        title: "Update ready",
        message: `ESM Rest House ${info.version} is ready to install.`,
        detail: "Restart the app now to finish installing the update.",
        buttons: ["Restart now", "Later"],
        defaultId: 0,
        cancelId: 1,
      })
      .then((result) => {
        if (result.response === 0) {
          autoUpdater.quitAndInstall();
        }
      })
      .catch((error) => {
        console.error("Unable to show the update-ready message:", error);
      });
  });

  setTimeout(() => {
    autoUpdater.checkForUpdates().catch((error) => {
      console.error("Unable to check for desktop app updates:", error);
    });
  }, 5000);
}

const pdfCategories = {
  bills: "Final Bills",
  invoices: "Invoices",
  "refund-memos": "Refund Memos",
  reports: "Reports",
  "payment-transactions": "Reports",
  feedback: "Feedback",
  "booking-documents": "Booking Documents",
  "booking-applications": "Booking Applications",
};

function getRememberedCredentialsPath() {
  return path.join(app.getPath("userData"), "remembered-login.json");
}

function assertCredentialText(value, label, maximumLength) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maximumLength
  ) {
    throw new Error(`A valid ${label} is required.`);
  }
}

ipcMain.handle("auth:get-remembered-credentials", async () => {
  const credentialsPath = getRememberedCredentialsPath();
  let savedCredentials;

  try {
    savedCredentials = JSON.parse(await fs.readFile(credentialsPath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") {
      return null;
    }
    throw new Error(`Unable to read saved login details: ${error.message}`);
  }

  if (
    !savedCredentials ||
    typeof savedCredentials.username !== "string" ||
    typeof savedCredentials.encryptedPassword !== "string"
  ) {
    throw new Error("Saved login details are invalid. Clear them and try again.");
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("Secure credential storage is unavailable on this computer.");
  }

  try {
    const encryptedPassword = Buffer.from(
      savedCredentials.encryptedPassword,
      "base64"
    );
    return {
      username: savedCredentials.username,
      password: safeStorage.decryptString(encryptedPassword),
    };
  } catch (error) {
    throw new Error(`Unable to decrypt saved login details: ${error.message}`);
  }
});

ipcMain.handle(
  "auth:save-remembered-credentials",
  async (_event, username, password) => {
    assertCredentialText(username, "username", 256);
    assertCredentialText(password, "password", 1024);
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error("Secure credential storage is unavailable on this computer.");
    }

    const credentialsPath = getRememberedCredentialsPath();
    const temporaryPath = `${credentialsPath}.tmp`;
    const encryptedPassword = safeStorage
      .encryptString(password)
      .toString("base64");

    await fs.writeFile(
      temporaryPath,
      JSON.stringify({ username, encryptedPassword }),
      "utf8"
    );
    await fs.rename(temporaryPath, credentialsPath);
  }
);

ipcMain.handle("auth:clear-remembered-credentials", async () => {
  await fs.rm(getRememberedCredentialsPath(), { force: true });
});

async function readPdfSaveSettings() {
  const settingsPath = path.join(
    app.getPath("userData"),
    "pdf-save-settings.json"
  );
  try {
    const settings = JSON.parse(await fs.readFile(settingsPath, "utf8"));
    return settings && typeof settings === "object" ? settings : {};
  } catch (error) {
    if (error.code === "ENOENT") {
      return {};
    }
    throw new Error(`Unable to read PDF save settings: ${error.message}`);
  }
}

async function getPdfSaveDirectory(category, defaultDirectory) {
  const settings = await readPdfSaveSettings();
  const directory = settings.directories?.[category];

  if (
    directory !== undefined &&
    (typeof directory !== "string" || !path.isAbsolute(directory))
  ) {
    throw new Error(
      `The saved ${category} PDF folder is invalid. Choose the folder again.`
    );
  }

  return directory || defaultDirectory;
}

async function createPdfFromHtml(outputPath, html, description) {
  const reportWindow = new BrowserWindow({
    show: false,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
    },
  });
  const htmlPath = path.join(os.tmpdir(), `esm-${createHash("sha256").update(html).digest("hex").slice(0, 16)}-${process.pid}.html`);
  try {
    await fs.writeFile(htmlPath, html, "utf8");
    await reportWindow.loadURL(pathToFileURL(htmlPath).href);
    await new Promise((resolve) => setTimeout(resolve, 250));
    const pdf = await reportWindow.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
    });
    if (pdf.length < 1024 || pdf.subarray(0, 5).toString() !== "%PDF-") {
      throw new Error(`The ${description} PDF could not be generated.`);
    }
    if (description === "invoice" && pdf.length < 20_000) {
      throw new Error(`The invoice PDF appears blank or incomplete (${pdf.length} bytes).`);
    }
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(outputPath, pdf);
    return { filePath: outputPath };
  } finally {
    await fs.rm(htmlPath, { force: true }).catch(() => {});
    reportWindow.destroy();
  }
}

async function createPdf(
  event,
  outputPath,
  description,
  includeContent = false,
  pageSize
) {
  const pdf = await event.sender.printToPDF({
    printBackground: true,
    preferCSSPageSize: true,
    ...(pageSize ? { pageSize } : {}),
  });

  if (pdf.length < 1024 || pdf.subarray(0, 5).toString() !== "%PDF-") {
    throw new Error(`The ${description} PDF could not be generated.`);
  }

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, pdf);
  // Reuse these exact bytes. Never look up a bill by client-supplied file path.
  return includeContent ? { filePath: outputPath, content: new Uint8Array(pdf) } : { filePath: outputPath };
}

async function createInvoicePdf(event, outputPath) {
  const captured = await event.sender.executeJavaScript(`(async () => {
    const invoice = document.querySelector(".invoice-printable");
    if (!invoice) return null;
    if (!invoice.textContent?.trim()) return { empty: true };
    const clone = invoice.cloneNode(true);
    const sourceElements = [invoice, ...Array.from(invoice.querySelectorAll("*"))];
    const cloneElements = [clone, ...Array.from(clone.querySelectorAll("*"))];
    const styleProperties = [
      "display","position","width","height","min-height","max-width","margin","padding",
      "border","border-top","border-bottom","border-left","border-right","border-radius",
      "background","background-color","color","font","font-family","font-size","font-weight",
      "line-height","text-align","letter-spacing","visibility","opacity","grid-template-columns",
      "flex","flex-direction","justify-content","align-items","gap","object-fit","box-sizing",
      "break-inside","page-break-inside"
    ];
    sourceElements.forEach((element, index) => {
      const target = cloneElements[index];
      if (!target) return;
      const computed = getComputedStyle(element);
      const inline = styleProperties.map((property) => {
        const value = computed.getPropertyValue(property);
        return value ? property + ":" + value : "";
      }).filter(Boolean).join(";");
      const display = computed.display === "none" ? (target.tagName === "DIV" ? "block" : "table-cell") : computed.display;
      target.setAttribute("style", (target.getAttribute("style") || "") + ";" + inline + ";visibility:visible!important;display:" + display + "!important");
    });
    clone.querySelectorAll("[src]").forEach((element) => {
      const source = element.getAttribute("src");
      if (source) element.setAttribute("src", new URL(source, location.href).href);
    });
    const rules = [];
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        rules.push(Array.from(sheet.cssRules).map((rule) => rule.cssText).join("\\n"));
      } catch {}
    }
    return { html: clone.outerHTML, styles: rules.join("\\n"), textLength: invoice.textContent.trim().length };
  })()`);
  if (captured?.empty) throw new Error("The invoice template has no printable content.");
  if (!captured?.html) throw new Error("The invoice template is not available in the active window.");
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${captured.styles}</style><style>@page{size:A4 portrait;margin:10mm}html,body{margin:0!important;padding:0!important;background:#fff!important}body *{visibility:hidden!important}.invoice-printable{display:block!important;visibility:visible!important;width:100%!important;margin:0!important;padding:0!important;border:0!important;box-shadow:none!important}.invoice-printable *{visibility:visible!important}</style></head><body>${captured.html}</body></html>`;
  return createPdfFromHtml(outputPath, html, "invoice");
}

function invoiceManifestPath(invoiceNumber, bookingReference, copyId) {
  const key = JSON.stringify([invoiceNumber, bookingReference ?? "", copyId ?? null]);
  const hash = createHash("sha256").update(key).digest("hex");
  return path.join(app.getPath("userData"), "invoice-pdf-manifest", `${hash}.json`);
}

async function hasCurrentInvoicePdf(
  outputPath,
  invoiceNumber,
  bookingReference,
  copyId,
) {
  const manifestPath = invoiceManifestPath(invoiceNumber, bookingReference, copyId);
  let manifest;
  try {
    manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return false;
    throw error;
  }

  let details;
  try {
    details = await fs.stat(outputPath);
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
  return details.isFile() &&
    manifest.version === 7 &&
    manifest.invoiceNumber === invoiceNumber &&
    manifest.bookingReference === (bookingReference ?? "") &&
    manifest.copyId === (copyId ?? null) &&
    manifest.fileSize === details.size &&
    manifest.fileModifiedAt === details.mtimeMs;
}

async function recordCurrentInvoicePdf(
  outputPath,
  invoiceNumber,
  bookingReference,
  copyId,
) {
  const details = await fs.stat(outputPath);
  const manifestPath = invoiceManifestPath(invoiceNumber, bookingReference, copyId);
  await fs.mkdir(path.dirname(manifestPath), { recursive: true });
  await fs.writeFile(manifestPath, JSON.stringify({
    version: 7,
    invoiceNumber,
    bookingReference: bookingReference ?? "",
    copyId: copyId ?? null,
    fileSize: details.size,
    fileModifiedAt: details.mtimeMs,
  }));
}

function sanitizePdfFileName(fileName) {
  const sanitized = fileName
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .trim()
    .replace(/[. ]+$/g, "");
  if (!sanitized || sanitized === "." || sanitized === "..") {
    throw new Error("A valid PDF file name is required.");
  }
  return sanitized;
}

ipcMain.handle("pdf:get-save-directories", async () => {
  const settings = await readPdfSaveSettings();
  const directories = {};
  for (const category of Object.keys(pdfCategories)) {
    const directory = settings.directories?.[category];
    if (
      directory !== undefined &&
      (typeof directory !== "string" || !path.isAbsolute(directory))
    ) {
      throw new Error(`The saved ${category} PDF folder is invalid.`);
    }
    directories[category] = directory || null;
  }
  return { directories };
});

ipcMain.handle("pdf:select-save-directory", async (_event, category) => {
  if (!Object.hasOwn(pdfCategories, category)) {
    throw new Error("A supported PDF save folder category is required.");
  }
  const settingsPath = path.join(
    app.getPath("userData"),
    "pdf-save-settings.json"
  );
  const settings = await readPdfSaveSettings();
  const currentDirectory = settings.directories?.[category];

  const selection = await dialog.showOpenDialog({
    title: `Choose the ${pdfCategories[category]} PDF folder`,
    buttonLabel: "Use this folder",
    properties: ["openDirectory", "createDirectory"],
    ...(currentDirectory ? { defaultPath: currentDirectory } : {}),
  });
  if (selection.canceled || selection.filePaths.length === 0) {
    return { canceled: true, directory: currentDirectory || null };
  }

  const directory = selection.filePaths[0];
  await fs.mkdir(directory, { recursive: true });
  await fs.mkdir(path.dirname(settingsPath), { recursive: true });
  settings.directories = {
    ...settings.directories,
    [category]: directory,
  };
  await fs.writeFile(
    settingsPath,
    JSON.stringify(settings, null, 2),
    "utf8"
  );
  return { canceled: false, directory };
});

ipcMain.handle("pdf:save-printable", async (event, category, fileName) => {
  if (!Object.hasOwn(pdfCategories, category)) {
    throw new Error("A supported printable document category is required.");
  }
  if (
    typeof fileName !== "string" ||
    fileName.length > 180 ||
    !/^[\w .()-]+$/.test(fileName)
  ) {
    throw new Error("A valid PDF file name is required.");
  }

  const defaultDirectories = {
    bills: "C:\\ESM_FINAL_BILL",
    invoices: "C:\\ESM_INVOICE",
    "refund-memos": "C:\\ESM_REFUND_MEMO",
    "booking-applications": "C:\\ESM_BOOKING_APPLICATION",
    reports: path.join(app.getPath("documents"), "ESM Rest House", "Reports"),
    "booking-documents": path.join(
      app.getPath("documents"),
      "ESM Rest House",
      "Booking Documents"
    ),
    "payment-transactions": path.join(
      app.getPath("documents"),
      "ESM Rest House",
      "Reports"
    ),
    feedback: path.join(app.getPath("documents"), "ESM Rest House", "Feedback"),
  };
  const settingsCategory =
    category === "payment-transactions" ? "reports" : category;
  const outputDirectory = await getPdfSaveDirectory(
    settingsCategory,
    defaultDirectories[category]
  );
  const safeFileName = sanitizePdfFileName(fileName);
  let outputPath = path.join(outputDirectory, `${safeFileName}.pdf`);
  if (category === "booking-applications") {
    try {
      const saved = await fs.stat(outputPath);
      if (saved.isFile() && saved.size > 0) return { filePath: outputPath };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  let suffix = 2;
  while (true) {
    try {
      await fs.access(outputPath);
      outputPath = path.join(
        outputDirectory,
        `${safeFileName} (${suffix}).pdf`
      );
      suffix += 1;
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw error;
      }
      break;
    }
  }

  return createPdf(
    event,
    outputPath,
    "printable document",
    false,
    category === "reports" ? "A4" : undefined
  );
});

ipcMain.handle("pdf:save-report-html", async (_event, fileName, html) => {
  if (
    typeof fileName !== "string" ||
    fileName.length > 180 ||
    !/^[\w .()-]+$/.test(fileName)
  ) {
    throw new Error("A valid report file name is required.");
  }
  if (typeof html !== "string" || html.length > 5_000_000) {
    throw new Error("A valid report HTML document is required.");
  }

  const outputDirectory = await getPdfSaveDirectory(
    "reports",
    path.join(app.getPath("documents"), "ESM Rest House", "Reports")
  );
  const safeFileName = sanitizePdfFileName(fileName);
  let outputPath = path.join(outputDirectory, `${safeFileName}.pdf`);
  let suffix = 2;
  while (true) {
    try {
      await fs.access(outputPath);
      outputPath = path.join(outputDirectory, `${safeFileName} (${suffix}).pdf`);
      suffix += 1;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      break;
    }
  }
  return createPdfFromHtml(outputPath, html, "daily report");
});

ipcMain.handle(
  "booking-documents:save-local",
  async (_event, bookingReference, documents) => {
    if (
      typeof bookingReference !== "string" ||
      !/^[A-Z0-9_-]{1,80}$/i.test(bookingReference)
    ) {
      throw new Error("A valid booking reference is required to save documents.");
    }
    if (
      !Array.isArray(documents) ||
      documents.length < 1 ||
      documents.length > 11
    ) {
      throw new Error("Between 1 and 11 booking documents are required.");
    }

    const outputRoot = await getPdfSaveDirectory(
      "booking-documents",
      path.join(
        app.getPath("documents"),
        "ESM Rest House",
        "Booking Documents"
      )
    );
    const bookingDirectory = path.join(
      outputRoot,
      sanitizePdfFileName(bookingReference)
    );
    await fs.mkdir(bookingDirectory, { recursive: true });

    const savedFiles = [];
    for (const document of documents) {
      if (
        !document ||
        !["BOOKING_PERSON", "OCCUPANT"].includes(document.personType) ||
        typeof document.personName !== "string" ||
        typeof document.mimeType !== "string" ||
        !(document.content instanceof Uint8Array) ||
        document.content.byteLength < 1 ||
        document.content.byteLength > 5 * 1024 * 1024
      ) {
        throw new Error("A booking document is invalid or exceeds the 5 MB limit.");
      }

      const extensions = {
        "application/pdf": "pdf",
        "image/jpeg": "jpg",
        "image/png": "png",
      };
      const extension = extensions[document.mimeType];
      if (!extension) {
        throw new Error("Only PDF, JPEG, and PNG documents can be saved.");
      }
      if (
        document.personType === "BOOKING_PERSON" &&
        document.documentIndex !== 0
      ) {
        throw new Error("The booking person's document index is invalid.");
      }
      if (
        document.personType === "OCCUPANT" &&
        (!Number.isInteger(document.documentIndex) ||
          document.documentIndex < 1 ||
          document.documentIndex > 10)
      ) {
        throw new Error("An occupant document index is invalid.");
      }

      const prefix =
        document.personType === "BOOKING_PERSON"
          ? "Booking Person"
          : `Occupant ${String(document.documentIndex).padStart(2, "0")}`;
      const personName = sanitizePdfFileName(document.personName).slice(0, 80);
      const outputPath = path.join(
        bookingDirectory,
        `${prefix} - ${personName}.${extension}`
      );
      await fs.writeFile(outputPath, Buffer.from(document.content));
      savedFiles.push(outputPath);
    }

    return { directory: bookingDirectory, files: savedFiles };
  }
);

let bookingScanInProgress = false;
ipcMain.handle("booking-documents:scan", async () => {
  if (process.platform !== "win32") {
    throw new Error("Document scanning is available in the Windows desktop app.");
  }

  if (bookingScanInProgress) throw new Error("Finish the current scan before starting another.");
  bookingScanInProgress = true;
  let scanDirectory;
  const scanScript = `
$ErrorActionPreference = 'Stop'
Add-Type -Namespace ESM -Name ConsoleWindow -MemberDefinition '
  [System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
  [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr handle, int command);
'
[ESM.ConsoleWindow]::ShowWindow([ESM.ConsoleWindow]::GetConsoleWindow(), 0) | Out-Null
try {
  $dialog = New-Object -ComObject WIA.CommonDialog
  $jpegFormat = '{B96B3CAE-0728-11D3-9D7B-0000F81EF32E}'
  $image = $dialog.ShowAcquireImage(
    1,
    1,
    0,
    $jpegFormat,
    $true,
    $true,
    $false
  )
  if ($null -eq $image) {
    [Console]::Out.WriteLine('ESM_SCAN_CANCELLED')
    exit 0
  }
  if ($image.FormatID -ne $jpegFormat) {
    $converter = New-Object -ComObject WIA.ImageProcess
    $converter.Filters.Add($converter.FilterInfos.Item('Convert').FilterID)
    $converter.Filters.Item(1).Properties.Item('FormatID').Value = $jpegFormat
    $image = $converter.Apply($image)
  }
  $image.SaveFile($env:ESM_SCAN_OUTPUT_PATH)
} catch {
  $hresult = '{0:X8}' -f ($_.Exception.HResult -band 0xFFFFFFFF)
  if ($hresult -eq '80210064') {
    [Console]::Out.WriteLine('ESM_SCAN_CANCELLED')
    exit 0
  }
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}`;

  try {
    scanDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "esm-booking-scan-"));
    const outputPath = path.join(scanDirectory, "scanned-document.jpg");
    const result = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-Command", scanScript],
      {
        windowsHide: false,
        timeout: 300_000,
        maxBuffer: 1024 * 1024,
        env: {
          ...process.env,
          ESM_SCAN_OUTPUT_PATH: outputPath,
        },
      }
    );
    if (result.stdout.trim() === "ESM_SCAN_CANCELLED") {
      return null;
    }

    const file = await fs.readFile(outputPath);
    if (file.length < 1 || file.length > 5 * 1024 * 1024) {
      throw new Error("The scanned document must be 5 MB or smaller.");
    }

    return {
      fileName: `Scanned ID - ${new Date().toISOString().replace(/[:.]/g, "-")}.jpg`,
      mimeType: "image/jpeg",
      content: new Uint8Array(file),
    };
  } catch (error) {
    const detail = error.stderr?.trim() || error.message;
    throw new Error(
      `Unable to scan the document. Check that the scanner is connected and available, then try again. ${detail}`
    );
  } finally {
    bookingScanInProgress = false;
    if (scanDirectory) await fs.rm(scanDirectory, { recursive: true, force: true });
  }
});

ipcMain.handle("invoice:save-pdf", async (event, invoiceNumber, bookingReference, copyId) => {
  if (typeof invoiceNumber !== "string" || !/^(?:\d{8}|ESM-\d{12,}|DRAFT-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(invoiceNumber)) {
    throw new Error("A valid invoice number is required to save the invoice PDF.");
  }

  const outputDirectory = await getPdfSaveDirectory(
    "invoices",
    "C:\\ESM_INVOICE"
  );
  let normalizedReference = "";
  if (bookingReference !== undefined) {
    if (typeof bookingReference !== "string" || !/^[A-Z0-9_-]{1,80}$/i.test(bookingReference)) {
      throw new Error("A valid booking reference is required to save the invoice PDF.");
    }
    normalizedReference = bookingReference;
  }
  if (copyId !== undefined && (typeof copyId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(copyId))) {
    throw new Error("A valid invoice ID is required to save this copy.");
  }
  const manifestCopyId = copyId ?? null;
  if (await hasCurrentInvoicePdf(
    path.join(outputDirectory, copyId ? `${invoiceNumber}-${copyId}.pdf` : `${invoiceNumber}.pdf`),
    invoiceNumber,
    normalizedReference,
    manifestCopyId,
  )) {
    return {
      filePath: path.join(outputDirectory, copyId ? `${invoiceNumber}-${copyId}.pdf` : `${invoiceNumber}.pdf`),
    };
  }

  if (bookingReference !== undefined) {
    const filename = copyId ? `${invoiceNumber}-${copyId}.pdf` : `${invoiceNumber}.pdf`;
    const outputPath = path.join(outputDirectory, filename);
    const saved = await createInvoicePdf(event, outputPath);
    await recordCurrentInvoicePdf(outputPath, invoiceNumber, normalizedReference, manifestCopyId);
    return saved;
  }
  const outputPath = path.join(outputDirectory, `${invoiceNumber}.pdf`);
  const saved = await createInvoicePdf(event, outputPath);
  await recordCurrentInvoicePdf(outputPath, invoiceNumber, normalizedReference, manifestCopyId);
  return saved;
});

async function resolveSavedInvoicePdf(filePath) {
  if (typeof filePath !== "string" || !path.isAbsolute(filePath)) {
    throw new Error("A saved invoice PDF path is required.");
  }
  const outputDirectory = await getPdfSaveDirectory("invoices", "C:\\ESM_INVOICE");
  const [directory, file] = await Promise.all([
    fs.realpath(outputDirectory),
    fs.realpath(filePath),
  ]);
  const relativePath = path.relative(directory, file);
  if (
    !relativePath ||
    relativePath.startsWith(`..${path.sep}`) ||
    relativePath === ".." ||
    path.isAbsolute(relativePath) ||
    path.extname(file).toLowerCase() !== ".pdf"
  ) {
    throw new Error("The invoice PDF is outside the configured invoice folder.");
  }
  const details = await fs.stat(file);
  if (!details.isFile()) {
    throw new Error("The saved invoice PDF could not be found.");
  }
  return file;
}

ipcMain.handle("invoice:print-saved-pdf", async (_event, filePath) => {
  const file = await resolveSavedInvoicePdf(filePath);

  const printWindow = new BrowserWindow({
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  try {
    await printWindow.loadURL(pathToFileURL(file).href);
    await new Promise((resolve, reject) => {
      printWindow.webContents.print({ silent: false, printBackground: true }, (success, reason) => {
        if (success) resolve();
        else reject(new Error(reason || "Unable to print the saved invoice."));
      });
    });
  } finally {
    printWindow.destroy();
  }
});

ipcMain.handle("invoice:open-saved-pdf", async (_event, filePath) => {
  const file = await resolveSavedInvoicePdf(filePath);
  const error = await shell.openPath(file);
  if (error) throw new Error(`Unable to open the saved invoice PDF. ${error}`);
});

ipcMain.handle("bill:save-pdf", async (event, billNumber, includeContent) => {
  if (typeof billNumber !== "string" || !/^(?:\d{8}|ESM-\d{12,46})$/.test(billNumber)) {
    throw new Error("A valid bill number is required to save the bill PDF.");
  }

  const outputDirectory = await getPdfSaveDirectory(
    "bills",
    "C:\\ESM_FINAL_BILL"
  );
  const filename = billNumber.startsWith("ESM-") ? `Final Bill-${billNumber}.pdf` : `${billNumber}.pdf`;
  let outputPath = path.join(outputDirectory, filename);
  try {
    await fs.access(outputPath);
    outputPath = path.join(outputDirectory, "Fresh Start", filename);
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }

  return createPdf(event, outputPath, "bill", includeContent === true);
});

ipcMain.handle("refund-memo:save-pdf", async (event, memoNumber) => {
  if (
    typeof memoNumber !== "string" ||
    !/^[A-Z0-9_-]{1,80}$/i.test(memoNumber)
  ) {
    throw new Error("A valid refund memo number is required to save the PDF.");
  }

  const outputDirectory = await getPdfSaveDirectory(
    "refund-memos",
    "C:\\ESM_REFUND_MEMO"
  );
  const filename = memoNumber.startsWith("ESM-") ? `Refund Memo-${memoNumber}.pdf` : `${memoNumber}.pdf`;
  const extension = path.extname(filename);
  const basename = path.basename(filename, extension);
  let outputPath = path.join(outputDirectory, filename);
  for (let copyNumber = 2; ; copyNumber += 1) {
    try {
      await fs.access(outputPath);
      outputPath = path.join(outputDirectory, `${basename} (${copyNumber})${extension}`);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      break;
    }
  }
  return createPdf(event, outputPath, "refund memo");
});

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1000,
    minHeight: 650,

    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  try {
    if (app.isPackaged) {
      await mainWindow.loadFile(
        path.join(__dirname, "..", "dist", "index.html")
      );
    } else {
      await mainWindow.loadURL(
        process.env.VITE_DEV_SERVER_URL || "http://localhost:5173"
      );
    }
  } catch (error) {
    console.error("Unable to load the ESM Rest House desktop UI:", error);
  }
}

app.whenReady().then(async () => {
  if (app.isPackaged) {
    try {
      await startPackagedBackend();
    } catch (error) {
      console.error("Unable to start the packaged backend:", error);
      await dialog.showMessageBox({
        type: "error",
        title: "ESM Rest House could not start",
        message: error.message,
        detail:
          "Check that PostgreSQL is running and that the selected backend .env configuration is correct.",
      });
      app.quit();
      return;
    }
  }

  await createWindow();

  if (app.isPackaged && process.platform === "win32") {
    configureAutoUpdates();
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("before-quit", () => {
  if (backendProcess && !backendProcess.killed) {
    backendProcess.kill();
    backendProcess = undefined;
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
