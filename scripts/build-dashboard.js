import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { gzip } from "node:zlib";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceDir = path.join(root, "public");
const outputDir = path.resolve(process.env.DASHBOARD_BUILD_DIR || path.join(root, "dist"));
const gzipAsync = promisify(gzip);
await rm(outputDir, { recursive: true, force: true });
await cp(sourceDir, outputDir, { recursive: true, force: true });
let html = await readFile(path.join(sourceDir, "index.html"), "utf8");

async function emitAsset(name, extension, code) {
  const content = Buffer.from(code);
  const hash = createHash("sha256").update(content).digest("hex").slice(0, 16);
  const file = `${name}.${hash}.${extension}`;
  const destination = path.join(outputDir, "assets", "dist", file);
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, content);
  await writeFile(`${destination}.gz`, await gzipAsync(content, { level: 9 }));
  return `/assets/dist/${file}`;
}

for (const file of ["styles.css", "notification-detail.css"]) {
  const { code } = await transform(await readFile(path.join(sourceDir, file), "utf8"), { loader: "css", minify: true });
  const url = await emitAsset(path.basename(file, ".css"), "css", code);
  html = html.replaceAll(`/${file}`, url);
}

const deferredSource = await readFile(path.join(sourceDir, "notification-detail.js"), "utf8");
const deferred = await transform(deferredSource, { loader: "js", minify: true, target: "es2022" });
const deferredUrl = await emitAsset("notification-detail", "js", deferred.code);
const shellFiles = ["dashboard-auth-core.js", "dashboard-auth.js", "app.js", "refined-feedback.js", "duplicate-ui.js", "likes-ui.js"];
let shell = (await Promise.all(shellFiles.map((file) => readFile(path.join(sourceDir, file), "utf8")))).join("\n;\n");
shell = shell.replaceAll("/notification-detail.js", deferredUrl);
const shellBuild = await transform(shell, { loader: "js", minify: true, target: "es2022" });
const shellUrl = await emitAsset("dashboard", "js", shellBuild.code);
for (const file of shellFiles) {
  if (file === "app.js") html = html.replace(`<script src="/${file}"></script>`, `<script src="${shellUrl}" defer></script>`);
  else html = html.replace(new RegExp(`<script src="/${file}"></script>\\s*`, "g"), "");
}
html = html.replace(/<script src="\/notification-detail\.js"><\/script>\s*/g, "");
await writeFile(path.join(outputDir, "index.html"), html);
console.log(`Built consolidated dashboard shell and fingerprinted assets in ${outputDir}`);
