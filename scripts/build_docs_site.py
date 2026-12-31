#!/usr/bin/env python3
"""
Zero-dependency static HTML documentation site generator and public-repo leak scanner
for darius. Uses Python 3 stdlib only.

Usage:
  python3 scripts/build_docs_site.py --check-leaks --out site
"""

from __future__ import annotations

import argparse
import html
import json
import re
import shutil
import sys
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class DocPage:
    rel_md: str
    out_html: str
    title: str
    section: str
    body_html: str


# Curated public docs published from default `docs/` (excludes internal/historical records
# such as concept.md, backlog.md, and legacy drafts).
PUBLIC_DOC_PATHS: tuple[str, ...] = (
    "v2/quickstart.md",
    "v2/install.md",
    "v2/collie-hub-setup.md",
    "v2/architecture.md",
    "v2/mcp.md",
    "v2/console-and-ui.md",
    "v2/self-hosting.md",
    "v2/security.md",
    "v2/bay-deploy.md",
    "v2/cutover.md",
    "v2/m118-cutover-parity.md",
    "glossary.md",
    "marker.md",
    "keys.md",
    "collie.md",
)


def build_leak_patterns() -> list[tuple[str, re.Pattern[str]]]:
    """Build secret and private-host detection regexes without embedding literal key prefixes."""
    ant_prefix = "-".join(["sk", "ant", "api"])
    or_prefix = "-".join(["sk", "or", "v1"])
    gh_prefix = "_".join(["ghp", ""])
    aws_prefix = "".join(["AK", "IA"])
    priv_key = " ".join(["BEGIN", "(?:RSA |EC |OPENSSH )?PRIVATE", "KEY"])
    return [
        ("anthropic_api_key", re.compile(re.escape(ant_prefix) + r"[A-Za-z0-9_-]{16,}")),
        ("openrouter_api_key", re.compile(re.escape(or_prefix) + r"-[0-9a-fA-F]{16,}")),
        ("github_pat", re.compile(re.escape(gh_prefix) + r"[A-Za-z0-9]{20,}")),
        ("aws_access_key", re.compile(re.escape(aws_prefix) + r"[0-9A-Z]{16}")),
        ("private_key_block", re.compile(priv_key)),
        (
            "private_tailnet_domain",
            re.compile(r"\.ts\.[a-z0-9-]+\.com\b|\b[a-z0-9-]+\.ts\.net\b", re.IGNORECASE),
        ),
    ]


def scan_files_for_leaks(paths: list[Path], base_dir: Path) -> list[str]:
    patterns = build_leak_patterns()
    findings: list[str] = []
    for file_path in sorted(paths):
        if not file_path.is_file():
            continue
        try:
            rel = file_path.relative_to(base_dir).as_posix()
        except ValueError:
            rel = file_path.as_posix()
        text = file_path.read_text(encoding="utf-8", errors="ignore")
        for line_no, line in enumerate(text.splitlines(), start=1):
            for label, regex in patterns:
                if regex.search(line):
                    findings.append(f"{rel}:{line_no}: matched {label}")
    return findings


def scan_for_leaks(docs_dir: Path, repo_root: Path | None = None) -> list[str]:
    paths: list[Path] = list(docs_dir.rglob("*.md"))
    base_dir = docs_dir
    if repo_root is not None:
        base_dir = repo_root
        readme = repo_root / "README.md"
        if readme.is_file():
            paths.append(readme)
        skills_dir = repo_root / "skills"
        if skills_dir.is_dir():
            paths.extend(skills_dir.rglob("*.md"))
        deploy_dir = repo_root / "deploy"
        if deploy_dir.is_dir():
            paths.extend(p for p in deploy_dir.rglob("*") if p.is_file())
    return scan_files_for_leaks(paths, base_dir)


def rewrite_doc_href(href: str) -> str:
    if href.startswith(("http://", "https://", "/", "#")):
        return href
    if "#" in href:
        path_part, anchor = href.split("#", 1)
        if path_part.endswith(".md"):
            return f"{path_part[:-3]}.html#{anchor}"
        return href
    if href.endswith(".md"):
        return f"{href[:-3]}.html"
    return href


def render_inline(text: str) -> str:
    escaped = html.escape(text, quote=True)
    # Inline code first so markers inside code stay untouched.
    code_tokens: list[str] = []

    def stash_code(match: re.Match[str]) -> str:
        idx = len(code_tokens)
        code_tokens.append(f"<code>{match.group(1)}</code>")
        return f"\x00CODE{idx}\x00"

    escaped = re.sub(r"`([^`]+)`", stash_code, escaped)

    def replace_link(match: re.Match[str]) -> str:
        label = match.group(1)
        href = match.group(2).strip()
        if href.startswith(("http://", "https://", "/", "#", "./", "../")) or re.match(
            r"^[A-Za-z0-9_./-]+\.(?:md|html)(?:#[A-Za-z0-9_-]+)?$", href
        ):
            rewritten = rewrite_doc_href(href)
            return f'<a href="{rewritten}">{label}</a>'
        return label

    escaped = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", replace_link, escaped)
    escaped = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", escaped)
    escaped = re.sub(r"\*([^*]+)\*", r"<em>\1</em>", escaped)

    for idx, token in enumerate(code_tokens):
        escaped = escaped.replace(f"\x00CODE{idx}\x00", token)
    return escaped


def split_table_row(line: str) -> list[str]:
    trimmed = line.strip()
    if trimmed.startswith("|"):
        trimmed = trimmed[1:]
    if trimmed.endswith("|"):
        trimmed = trimmed[:-1]
    return [cell.strip() for cell in trimmed.split("|")]


def is_table_separator(line: str) -> bool:
    cells = split_table_row(line)
    return len(cells) > 0 and all(re.match(r"^:?-{3,}:?$", c) is not None for c in cells)


def markdown_to_html(md_text: str) -> tuple[str, str]:
    lines = md_text.splitlines()
    title = ""
    out: list[str] = []
    in_code = False
    code_lang = ""
    code_lines: list[str] = []
    list_tag: str | None = None
    para_lines: list[str] = []

    def flush_para() -> None:
        nonlocal para_lines
        if para_lines:
            joined = " ".join(part.strip() for part in para_lines)
            out.append(f"<p>{render_inline(joined)}</p>")
            para_lines = []

    def close_list() -> None:
        nonlocal list_tag
        if list_tag is not None:
            out.append(f"</{list_tag}>")
            list_tag = None

    idx = 0
    total = len(lines)
    while idx < total:
        raw_line = lines[idx]
        stripped = raw_line.strip()

        if stripped.startswith("```"):
            flush_para()
            close_list()
            if not in_code:
                in_code = True
                code_lang = html.escape(stripped[3:].strip(), quote=True)
                code_lines = []
            else:
                cls = f' class="lang-{code_lang}"' if code_lang else ""
                body = html.escape("\n".join(code_lines))
                out.append(f"<pre><code{cls}>{body}</code></pre>")
                in_code = False
                code_lang = ""
                code_lines = []
            idx += 1
            continue

        if in_code:
            code_lines.append(raw_line)
            idx += 1
            continue

        if not stripped:
            flush_para()
            close_list()
            idx += 1
            continue

        if re.match(r"^-{3,}$", stripped):
            flush_para()
            close_list()
            out.append("<hr />")
            idx += 1
            continue

        heading = re.match(r"^(#{1,4})\s+(.+)$", stripped)
        if heading:
            flush_para()
            close_list()
            level = len(heading.group(1))
            raw_heading = heading.group(2).strip()
            if level == 1 and not title:
                title = raw_heading
            slug = re.sub(r"[^a-z0-9]+", "-", raw_heading.lower()).strip("-") or "section"
            out.append(f'<h{level} id="{slug}">{render_inline(raw_heading)}</h{level}>')
            idx += 1
            continue

        # GFM pipe table: header row followed by separator row.
        if "|" in stripped and idx + 1 < total and is_table_separator(lines[idx + 1]):
            flush_para()
            close_list()
            headers = split_table_row(stripped)
            idx += 2
            rows: list[list[str]] = []
            while idx < total and "|" in lines[idx].strip() and lines[idx].strip():
                rows.append(split_table_row(lines[idx]))
                idx += 1
            th_html = "".join(f"<th>{render_inline(h)}</th>" for h in headers)
            body_rows = []
            for row in rows:
                td_html = "".join(f"<td>{render_inline(c)}</td>" for c in row)
                body_rows.append(f"<tr>{td_html}</tr>")
            out.append(
                f"<table><thead><tr>{th_html}</tr></thead><tbody>{''.join(body_rows)}</tbody></table>"
            )
            continue

        if stripped.startswith("> "):
            flush_para()
            close_list()
            out.append(f"<blockquote><p>{render_inline(stripped[2:].strip())}</p></blockquote>")
            idx += 1
            continue

        ul_match = re.match(r"^[-*]\s+(.+)$", stripped)
        if ul_match:
            flush_para()
            if list_tag != "ul":
                close_list()
                list_tag = "ul"
                out.append("<ul>")
            out.append(f"<li>{render_inline(ul_match.group(1))}</li>")
            idx += 1
            continue

        ol_match = re.match(r"^\d+\.\s+(.+)$", stripped)
        if ol_match:
            flush_para()
            if list_tag != "ol":
                close_list()
                list_tag = "ol"
                out.append("<ol>")
            out.append(f"<li>{render_inline(ol_match.group(1))}</li>")
            idx += 1
            continue

        close_list()
        para_lines.append(stripped)
        idx += 1

    flush_para()
    close_list()
    if in_code:
        out.append(f"<pre><code>{html.escape(chr(10).join(code_lines))}</code></pre>")

    return title, "\n".join(out)


SITE_CSS = """
:root {
  --bg: #f7f8fa;
  --surface: #ffffff;
  --surface-alt: #eef1f6;
  --border: #d5dce6;
  --text: #161b22;
  --muted: #57606a;
  --accent: #2563eb;
}
:root[data-theme="dark"] {
  --bg: #0d1117;
  --surface: #161b22;
  --surface-alt: #1f2630;
  --border: #30363d;
  --text: #e6edf3;
  --muted: #8b949e;
  --accent: #60a5fa;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  background: var(--bg);
  color: var(--text);
  line-height: 1.6;
}
.layout { display: grid; grid-template-columns: 270px 1fr; min-height: 100vh; }
@media (max-width: 820px) { .layout { grid-template-columns: 1fr; } }
.sidebar {
  background: var(--surface);
  border-right: 1px solid var(--border);
  padding: 16px;
}
.brand-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 12px; }
.brand { font-weight: 700; color: var(--text); text-decoration: none; font-size: 16px; }
.version-pill {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface-alt);
  font-size: 12px;
  color: var(--muted);
}
.filter-box {
  width: 100%;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  font-size: 13px;
  margin-bottom: 12px;
}
.theme-btn {
  width: 100%;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface-alt);
  color: var(--text);
  cursor: pointer;
  font-size: 12px;
  margin-bottom: 14px;
}
.nav-section { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); margin: 12px 0 6px; }
.nav-list { list-style: none; padding: 0; margin: 0; }
.nav-link {
  display: block;
  padding: 6px 8px;
  border-radius: 6px;
  color: var(--text);
  text-decoration: none;
  font-size: 14px;
}
.nav-link:hover, .nav-link[aria-current="page"] { background: var(--surface-alt); color: var(--accent); }
.main { max-width: 860px; padding: 28px 32px; }
.doc-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 24px;
}
a { color: var(--accent); }
pre {
  background: var(--surface-alt);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 12px;
  overflow-x: auto;
}
code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; }
blockquote {
  margin: 12px 0;
  padding: 10px 14px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface-alt);
}
table {
  width: 100%;
  border-collapse: collapse;
  margin: 14px 0;
  font-size: 14px;
}
th, td {
  border: 1px solid var(--border);
  padding: 8px 10px;
  text-align: left;
}
th { background: var(--surface-alt); }
hr { border: 0; border-top: 1px solid var(--border); margin: 20px 0; }
"""

SITE_JS = """
(() => {
  const root = document.documentElement;
  const saved = localStorage.getItem("darius-docs-theme");
  if (saved === "dark" || saved === "light") root.setAttribute("data-theme", saved);
  const toggle = document.getElementById("theme-toggle");
  if (toggle) {
    toggle.addEventListener("click", () => {
      const next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
      root.setAttribute("data-theme", next);
      localStorage.setItem("darius-docs-theme", next);
    });
  }
  const filter = document.getElementById("doc-filter");
  const links = Array.from(document.querySelectorAll("[data-doc-item]"));
  if (filter) {
    filter.addEventListener("input", () => {
      const q = filter.value.trim().toLowerCase();
      for (const el of links) {
        const text = (el.textContent || "").toLowerCase();
        el.hidden = q.length > 0 && !text.includes(q);
      }
    });
  }
})();
"""


def render_page_html(
    page_title: str,
    version: str,
    current_rel_html: str,
    pages: list[DocPage],
    body_html: str,
) -> str:
    depth = current_rel_html.count("/")
    prefix = "../" * depth

    sections: dict[str, list[DocPage]] = {}
    for page in pages:
        sections.setdefault(page.section, []).append(page)

    nav_chunks: list[str] = []
    for section_name in sorted(sections.keys(), key=lambda s: (0 if s == "v2" else 1, s)):
        nav_chunks.append(f'<div class="nav-section">{html.escape(section_name)}</div><ul class="nav-list">')
        for page in sections[section_name]:
            href = f"{prefix}{page.out_html}"
            active = ' aria-current="page"' if page.out_html == current_rel_html else ""
            nav_chunks.append(
                f'<li data-doc-item><a class="nav-link" href="{html.escape(href, quote=True)}"{active}>{html.escape(page.title)}</a></li>'
            )
        nav_chunks.append("</ul>")

    nav_html = "\n".join(nav_chunks)
    return f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>{html.escape(page_title)} - darius docs</title>
  <style>{SITE_CSS}</style>
</head>
<body>
<div class="layout">
  <aside class="sidebar" aria-label="Documentation navigation">
    <div class="brand-row">
      <a class="brand" href="{prefix}index.html">darius docs</a>
      <span class="version-pill" data-testid="version-pill">v{html.escape(version)}</span>
    </div>
    <input id="doc-filter" class="filter-box" type="search" placeholder="Filter docs..." aria-label="Filter docs" />
    <button id="theme-toggle" class="theme-btn" type="button">Toggle light / dark</button>
    {nav_html}
  </aside>
  <main class="main">
    <article class="doc-card">
      {body_html}
    </article>
  </main>
</div>
<script>{SITE_JS}</script>
</body>
</html>
"""


def read_package_version(repo_root: Path) -> str:
    pkg = repo_root / "package.json"
    if pkg.is_file():
        data = json.loads(pkg.read_text(encoding="utf-8"))
        ver = data.get("version")
        if isinstance(ver, str) and ver.strip():
            return ver.strip()
    return "0.0.0"


def collect_markdown_files(docs_dir: Path, use_curated: bool) -> list[Path]:
    if use_curated:
        curated = [docs_dir / rel for rel in PUBLIC_DOC_PATHS if (docs_dir / rel).is_file()]
        if curated:
            return curated
    return sorted(docs_dir.rglob("*.md"))


def build_site(docs_dir: Path, out_dir: Path, version: str, use_curated: bool = False) -> list[DocPage]:
    pages: list[DocPage] = []
    for md_path in collect_markdown_files(docs_dir, use_curated):
        rel = md_path.relative_to(docs_dir)
        rel_posix = rel.as_posix()
        out_html = rel.with_suffix(".html").as_posix()
        section = rel.parts[0] if len(rel.parts) > 1 else "reference"
        raw = md_path.read_text(encoding="utf-8")
        title, body_html = markdown_to_html(raw)
        if not title:
            title = rel.stem.replace("-", " ").title()
        pages.append(DocPage(rel_md=rel_posix, out_html=out_html, title=title, section=section, body_html=body_html))

    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    for page in pages:
        dest = out_dir / page.out_html
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(
            render_page_html(page.title, version, page.out_html, pages, page.body_html),
            encoding="utf-8",
        )

    v2_cards = [
        f'<li><a href="{html.escape(p.out_html, quote=True)}"><strong>{html.escape(p.title)}</strong></a></li>'
        for p in pages
        if p.section == "v2"
    ]
    ref_cards = [
        f'<li><a href="{html.escape(p.out_html, quote=True)}">{html.escape(p.title)}</a></li>'
        for p in pages
        if p.section != "v2"
    ]
    index_body = (
        f"<h1>darius Documentation (v{html.escape(version)})</h1>"
        "<p>Self-hosted control plane and sandboxed runner for autonomous engineering tasks, scheduled checks, and milestone tracking.</p>"
        "<h2>v2 Platform Guides</h2><ul>"
        + "".join(v2_cards)
        + "</ul>"
        + ("<h2>Reference</h2><ul>" + "".join(ref_cards) + "</ul>" if ref_cards else "")
    )
    (out_dir / "index.html").write_text(
        render_page_html("Overview", version, "index.html", pages, index_body),
        encoding="utf-8",
    )
    return pages


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build static HTML docs site for darius.")
    parser.add_argument("--docs-dir", default="docs", help="Source markdown directory")
    parser.add_argument("--out", default="site", help="Output HTML directory")
    parser.add_argument("--version", default="", help="Override version pill")
    parser.add_argument("--check-leaks", action="store_true", help="Fail non-zero if private leaks are found")
    args = parser.parse_args(argv)

    repo_root = Path(__file__).resolve().parent.parent
    docs_dir = Path(args.docs_dir)
    if not docs_dir.is_absolute():
        docs_dir = (Path.cwd() / docs_dir).resolve()
    out_dir = Path(args.out)
    if not out_dir.is_absolute():
        out_dir = (Path.cwd() / out_dir).resolve()

    if not docs_dir.is_dir():
        print(f"error: docs directory not found: {docs_dir}", file=sys.stderr)
        return 1

    is_default_docs = docs_dir == (repo_root / "docs").resolve()

    if args.check_leaks:
        leaks = scan_for_leaks(docs_dir, repo_root if is_default_docs else None)
        if leaks:
            print("ERROR: public-repo leak check failed:", file=sys.stderr)
            for item in leaks:
                print(f"  - {item}", file=sys.stderr)
            return 1

    version = args.version.strip() or read_package_version(repo_root)
    pages = build_site(docs_dir, out_dir, version, use_curated=is_default_docs)
    print(f"Built {len(pages)} doc pages into {out_dir} (v{version})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
