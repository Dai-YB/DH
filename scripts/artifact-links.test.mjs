import assert from "node:assert/strict";
import test from "node:test";
import { deliveredTarget, localPreviewLabel } from "../src/artifactLinks.ts";

test("local and model-side references resolve only to saved versions", () => {
  const files = new Map([
    ["我的 页面.html", 2],
    ["说明.txt", 3],
  ]);
  for (const path of [
    "我的 页面.html",
    "./我的%20页面.html",
    "sandbox:/mnt/data/我的%20页面.html?download=1",
    "/mnt/data/我的 页面.html#preview",
    "sandbox:///mnt/data/%E6%88%91%E7%9A%84%20%E9%A1%B5%E9%9D%A2.html",
    "sandbox:/mnt/data/output/我的 页面.html",
  ])
    assert.equal(deliveredTarget(path, files), 2, path);
  assert.equal(deliveredTarget("./说明.txt", files), 3);
  assert.equal(deliveredTarget("说明.txt", new Map()), undefined);
});

test("external paths, unknown files, malformed aliases and traversal stay inert", () => {
  const files = new Map([["demo.html", 5]]);
  for (const path of [
    "https://example.org/demo.html",
    "javascript:demo.html",
    "file:///demo.html",
    "C:/demo.html",
    "/tmp/demo.html",
    "../demo.html",
    "sandbox://host/mnt/data/demo.html",
    "sandbox:/mnt/data/%2e%2e/demo.html",
    "sandbox:/mnt/data/%252e%252e/demo.html",
    "sandbox:/mnt/data/a\\demo.html",
    "sandbox:/mnt/data/unknown.html",
  ])
    assert.equal(deliveredTarget(path, files), undefined, path);
});

test("preview links avoid misleading download instructions", () => {
  assert.equal(localPreviewLabel("点击查看或下载 HTML 动画"), "预览 HTML 动画");
  assert.equal(localPreviewLabel("View or download SVG"), "Preview SVG");
  assert.equal(localPreviewLabel("查看动画"), "查看动画");
});
