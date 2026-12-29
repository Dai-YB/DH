import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import powershell from "highlight.js/lib/languages/powershell";
import javascript from "highlight.js/lib/languages/javascript";
import typescript from "highlight.js/lib/languages/typescript";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import json from "highlight.js/lib/languages/json";
import css from "highlight.js/lib/languages/css";
import xml from "highlight.js/lib/languages/xml";
import sql from "highlight.js/lib/languages/sql";
import java from "highlight.js/lib/languages/java";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import go from "highlight.js/lib/languages/go";
import yaml from "highlight.js/lib/languages/yaml";
import diff from "highlight.js/lib/languages/diff";

for (const [name, syntax] of Object.entries({
  bash,
  powershell,
  javascript,
  typescript,
  python,
  rust,
  json,
  css,
  xml,
  sql,
  java,
  c,
  cpp,
  csharp,
  go,
  yaml,
  diff,
}))
  hljs.registerLanguage(name, syntax);
hljs.registerAliases(["ps1", "pwsh"], { languageName: "powershell" });
export function highlight(text: string, language: string) {
  if (hljs.getLanguage(language))
    return hljs.highlight(text, { language, ignoreIllegals: true }).value;
}
