function dhPage(request) {
  if (location.href !== request.url) return { error: "页面已变化，请重新确认" };
  const visible = (el) => {
    if (!el || el.closest('[hidden],[inert],[aria-hidden="true"]'))
      return false;
    const r = el.getBoundingClientRect(),
      style = getComputedStyle(el);
    return (
      r.width > 0 &&
      r.height > 0 &&
      r.bottom > 0 &&
      r.top < innerHeight &&
      r.right > 0 &&
      r.left < innerWidth &&
      style.visibility === "visible" &&
      Number(style.opacity) > 0
    );
  };
  const nodes = document.querySelectorAll(
    'a[href],button,input,textarea,[role="button"],select',
  );
  if (nodes.length > 2500 && ["click", "fill"].includes(request.op))
    return { error: "页面控件过多，无法确认唯一目标" };
  const controls = Array.prototype.slice
    .call(nodes, 0, 2500)
    .filter(
      (el) =>
        visible(el) &&
        !el.matches(
          ':disabled,[aria-disabled="true"],input[type="password"],input[type="hidden"],input[type="file"]',
        ),
    );
  const label = (el) => {
    const name = el.getAttribute("aria-label")?.trim();
    if (name) return name;
    const refs = el.getAttribute("aria-labelledby")?.trim();
    const labels = refs
      ? refs.split(/\s+/).map((id) => document.getElementById(id))
      : Array.from(el.labels || []);
    // Never treat the initial contents of a textarea as its name.
    const caption = labels
      .filter((node) => visible(node) && !node.matches("input,textarea,select"))
      .map((node) => node.innerText?.trim())
      .filter(Boolean)
      .join(" ");
    return (
      caption ||
      (el.matches("button,a,[role=button]") && el.innerText?.trim()) ||
      el.getAttribute("placeholder")?.trim() ||
      el.title.trim()
    );
  };
  if (request.op === "inspect")
    return {
      title: document.title.slice(0, 200),
      text: (document.body?.innerText || "").slice(0, 12000),
      controls: controls
        .slice(0, 60)
        .map((el) => ({ type: el.tagName.toLowerCase(), label: label(el) }))
        .filter((x) => x.label && x.label.length <= 100),
    };
  if (request.op === "scroll") {
    window.scrollBy(
      0,
      (request.text === "up" ? -1 : 1) * Math.round(innerHeight * 0.8),
    );
    return { scrolled: true };
  }
  const matches = controls.filter((el) => label(el) === request.selector);
  if (matches.length !== 1)
    return { error: "找不到唯一可见控件，请确认名称和可见区域" };
  const el = matches[0],
    rect = el.getBoundingClientRect();
  if (
    !el.contains(
      document.elementFromPoint(
        rect.x + rect.width / 2,
        rect.y + rect.height / 2,
      ),
    )
  )
    return { error: "控件被遮挡或不在可视区" };
  if (
    request.op === "click" &&
    el.matches(
      'button,a[href],[role="button"],input[type="checkbox"],input[type="radio"]',
    )
  ) {
    if (el.tagName === "A" && !["http:", "https:"].includes(el.protocol))
      return { error: "链接类型不支持" };
    el.click();
    return { clicked: true };
  }
  if (
    request.op === "fill" &&
    !el.readOnly &&
    (el.tagName === "TEXTAREA" ||
      (el.tagName === "INPUT" && ["text", "search"].includes(el.type))) &&
    !/(password|cc-|one-time-code|密码|验证码|口令|支付|银行卡)/i.test(
      [el.autocomplete, el.name, label(el)].join(" "),
    )
  ) {
    const proto =
      el.tagName === "INPUT"
        ? HTMLInputElement.prototype
        : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, request.text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { filled: true };
  }
  return { error: "操作不支持或控件类型受限" };
}
