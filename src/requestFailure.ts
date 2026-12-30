// Classify the bounded, sanitized reasons persisted by the desktop, including
// older transcripts. A presentation hint never authorizes a request replay.
export function describeFailure(body: string) {
  const model = /模型请求未完成[:：]/.test(body);
  const status =
    Number(
      body.match(
        /(?:^|模型请求未完成[:：]\s*|摘要请求失败[^:：]*[:：]\s*)HTTP\s+([345]\d\d)\b/i,
      )?.[1],
    ) || undefined;
  const failure = (title: string, hint = "", settings = false) => ({
    status,
    title,
    hint,
    settings,
  });

  if (body.includes("服务商报告额度不足"))
    return failure("可用额度不足", "请检查服务商账户余额和用量上限。");
  if (status && status < 400)
    return failure("接口要求重定向", "请填写最终的 API 地址。", true);
  switch (status) {
    case 400:
    case 422:
      return failure("请求参数有误", "请核对模型协议和请求参数。", true);
    case 401:
      return failure(
        "认证失败",
        body.includes("Magpie")
          ? "请检查 Magpie 网关密钥。"
          : "请检查 API 密钥和连接设置。",
        true,
      );
    case 402:
      return failure("需要检查计费状态", "请查看服务商账户的付费状态。");
    case 403:
      if (/未携带 API Key|密钥无效或过期/.test(body))
        return failure("认证失败", "请检查 API 密钥和连接设置。", true);
      if (body.includes("当前地区"))
        return failure(
          "服务在当前地区不可用",
          "请选择其他可用的模型服务。",
          true,
        );
      return failure("请求被拒绝", "请检查模型或网关的访问权限。", true);
    case 404:
    case 405:
      return failure(
        "模型或接口不可用",
        "请核对 API 地址、协议和模型 ID。",
        true,
      );
    case 413:
      return failure("请求过大", "请缩短消息或减少附件。");
    case 429:
      return failure("请求受到限制", "请稍后再试，或检查可用额度。");
  }
  if (
    status === 408 ||
    status === 504 ||
    /超时|没有返回新数据|仅返回心跳|timed out/i.test(body)
  )
    return failure("请求超时", "请检查网络连接，稍后再试。");
  if (status && status >= 500)
    return failure("服务暂时不可用", "请稍后再试，或切换模型服务。", true);
  if (
    /模型上下文已满|超出模型上下文|超过(?:当前)?模型输入预算|早期对话仍超出/.test(
      body,
    )
  )
    return failure("上下文已满", "请压缩对话、缩短消息或切换模型。", true);
  if (body.includes("请求过大"))
    return failure("请求过大", "请缩短消息或减少附件。");
  if (/达到(?:模型)?输出上限|单次模型输出超过/.test(body))
    return failure("已达输出上限", "请分步执行或调高最大输出 Token。", true);
  if (/内容策略|Gemini 拦截/.test(body))
    return failure("服务商停止了输出", "请查看服务商的内容政策。");
  if (/连接 Magpie 失败|无法连接 Magpie/.test(body))
    return failure(
      "无法连接 Magpie",
      "请确认网关已启动，地址和端口正确。",
      true,
    );
  if (/连接模型失败|error sending request/.test(body))
    return failure("无法连接模型", "请检查网络和 API 地址。", true);
  if (/连接提前关闭|流错误|输出被截断|未完成输出/.test(body))
    return failure("响应中断", "请核对已完成的操作，再继续任务。");
  if (/模型未返回数据|未返回可见内容|端点未返回模型消息/.test(body))
    return failure("模型没有返回内容", "请检查模型协议或切换模型。", true);
  if (
    /无效 JSON|未返回完整 JSON|SSE 响应格式无效|返回网页而非 API|未知协议|无法识别的结束状态/.test(
      body,
    )
  )
    return failure("响应格式异常", "请核对 API 地址和模型协议。", true);
  if (/已达单任务 \d+ 步上限/.test(body))
    return failure("已达任务步数上限", "请核对已完成的操作，再继续任务。");
  if (/工作流步骤 \d+ 失败/.test(body)) return failure("工作流未完成");
  if (body.includes("摘要请求失败")) return failure("上下文压缩失败");
  return model ? failure("模型请求未完成", "", true) : failure("任务未完成");
}
