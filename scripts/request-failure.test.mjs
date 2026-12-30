import assert from "node:assert/strict";
import test from "node:test";
import { describeFailure } from "../src/requestFailure.ts";

test("HTTP errors use the corresponding action, including provider-specific codes", () => {
  for (const [codes, title, settings] of [
    [[301, 307], "接口要求重定向", true],
    [[400, 422], "请求参数有误", true],
    [[401], "认证失败", true],
    [[402], "需要检查计费状态", false],
    [[403], "请求被拒绝", true],
    [[404, 405], "模型或接口不可用", true],
    [[408, 504], "请求超时", false],
    [[413], "请求过大", false],
    [[429], "请求受到限制", false],
    [[500, 502, 503, 529], "服务暂时不可用", true],
  ]) {
    for (const code of codes) {
      const error = describeFailure(
        "模型请求未完成: HTTP " + code + " · POST /v1/responses",
      );
      assert.equal(error.status, code);
      assert.equal(error.title, title);
      assert.equal(error.settings, settings);
      assert.ok(error.hint);
    }
  }
  assert.equal(
    describeFailure("HTTP 429：服务商报告额度不足").title,
    "可用额度不足",
  );
  assert.equal(
    describeFailure("HTTP 403：服务商报告密钥无效或过期").title,
    "认证失败",
  );
  assert.match(describeFailure("HTTP 401：Magpie 认证失败").hint, /Magpie/);
});

test("persisted errors before or after a model call retain a useful explanation", () => {
  for (const [reason, title] of [
    ["模型请求未完成: 连接模型失败: 等待模型响应头超时", "请求超时"],
    ["模型请求未完成: 连接 Magpie 失败", "无法连接 Magpie"],
    ["模型请求未完成: 连接模型失败", "无法连接模型"],
    ["模型请求未完成: 模型连接提前关闭，未收到结束事件", "响应中断"],
    ["模型请求未完成: 模型未返回可见内容或工具调用", "模型没有返回内容"],
    ["模型请求未完成: 供应商因内容策略停止输出", "服务商停止了输出"],
    ["模型请求未完成: SSE 响应格式无效", "响应格式异常"],
    ["模型请求未完成: 模型 90 秒没有返回新数据", "请求超时"],
    ["已达到模型输出上限。", "已达输出上限"],
    ["模型上下文已满", "上下文已满"],
    ["已达单任务 24 步上限", "已达任务步数上限"],
    ["工作流步骤 2 失败: 模型请求未完成: HTTP 503", "服务暂时不可用"],
  ]) {
    const failure = describeFailure(reason);
    assert.equal(failure.title, title);
    assert.ok(failure.hint);
  }
  assert.equal(describeFailure("模型请求未完成: HTTP 499").hint, "");
  const local = describeFailure("写入文件 HTTP 403.txt 失败");
  assert.equal(local.status, undefined);
  assert.equal(local.settings, false);
  assert.equal(local.hint, "");
});
