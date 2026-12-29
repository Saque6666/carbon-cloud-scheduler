// CarbonShift Vercel deploy driver (one-off, run by the agent — not app code).
// Uploads every tracked repo file via the Vercel connector's upload_file,
// then creates a production deployment referencing the files by SHA1/size.
// Usage: node scripts/deploy-vercel.mjs [manifest-out]
// The manifest (file -> {sha, size}) is written to /tmp/carbonshift-deploy-manifest.json
// so a failed create_deployment can be retried without re-uploading.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";

const VERCEL = "/opt/hatch/bin/vercel";
const TEAM = "team_EyD4V1t2ANnpLEqkjkpgFH6C";
const PROJECT = "prj_c06r9eePC1O1YY8TATPBnpGlfWsb";
const PROJECT_NAME = "carbonshift";
const MANIFEST = process.argv[2] || "/tmp/carbonshift-deploy-manifest.json";

function callTool(name, args) {
  const out = execFileSync(VERCEL, ["call-tool", "--name", name, "--arguments-json", JSON.stringify(args)], {
    encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
  });
  const d = JSON.parse(out);
  const text = d?.content?.[0]?.text;
  if (!text) throw new Error(`no content from ${name}: ${out.slice(0, 300)}`);
  const inner = JSON.parse(text);
  if (inner.error) throw new Error(`${name} failed: ${JSON.stringify(inner.error).slice(0, 500)}`);
  return inner.result ?? inner;
}

// Tracked files only (excludes .git, .price-cache, data/, node_modules).
const files = execFileSync("git", ["ls-files"], { encoding: "utf8" })
  .split("\n").map((f) => f.trim()).filter(Boolean);
console.log(`${files.length} tracked files`);

let manifest = {};
try { manifest = JSON.parse(fs.readFileSync(MANIFEST, "utf8")); } catch { manifest = {}; }

for (const file of files) {
  const abs = path.resolve(file);
  const buf = fs.readFileSync(abs);
  const sha = crypto.createHash("sha1").update(buf).digest("hex");
  const size = buf.length;
  if (manifest[file]?.sha === sha) {
    console.log(`skip (unchanged) ${file}`);
    continue;
  }
  console.log(`upload ${file} (${size} bytes, sha1 ${sha.slice(0, 12)}…)`);
  const res = callTool("upload_file", {
    teamId: TEAM,
    contentLength: size,
    xVercelDigest: sha,
    requestBody: buf.toString("base64"),
  });
  const returnedSha = res.sha || res.digest || sha;
  manifest[file] = { sha: returnedSha, size };
  fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2));
}

const deployFiles = files.map((file) => ({ file, sha: manifest[file].sha, size: manifest[file].size }));
console.log(`creating production deployment (${deployFiles.length} files)…`);
const dep = callTool("create_deployment", {
  requestBody: {
    name: PROJECT_NAME,
    project: PROJECT,
    target: "production",
    files: deployFiles,
  },
});
console.log(JSON.stringify({ id: dep.id, url: dep.url, readyState: dep.readyState, createdAt: dep.createdAt }, null, 2));
fs.writeFileSync("/tmp/carbonshift-deployment.json", JSON.stringify(dep, null, 2));
