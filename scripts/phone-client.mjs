import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
const out = dirname(process.argv[2]);
buildSync({
  entryPoints: ["../scripts/anywhere/cloud.mjs"],
  bundle: true,
  platform: "node",
  target: "node22",
  minify: true,
  format: "esm",
  banner: {
    js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);",
  },
  outfile: process.argv[2],
  external: ["bufferutil", "utf-8-validate", "@opentelemetry/api"],
});
const runtime = readFileSync("../node_modules/node-win-x64/bin/node.exe");
if (
  createHash("sha256").update(runtime).digest("hex") !==
  "9a4eb5f1c29c6a2e93852ead46b999e284a6a5ca8bab4d4e241d587d025a52de"
)
  throw Error("Node runtime mismatch");
const compressed = join(out, "node-24.18.0.gz");
if (!existsSync(compressed))
  writeFileSync(compressed, gzipSync(runtime, { level: 5 }));
