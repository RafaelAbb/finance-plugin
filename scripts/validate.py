#!/usr/bin/env python3
"""Checks finance-plugin against the Agent Skills spec, Anthropic's skill-authoring
rules and the Claude plugin manifest rules, plus repo hygiene (no secrets, no
personal exports). Standard library only. Exit code 0 = all checks passed.

Usage: python3 scripts/validate.py
"""
import hashlib
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors, passed = [], []


def check(ok, msg):
    (passed if ok else errors).append(msg)


def frontmatter(text):
    """Parse the simple YAML frontmatter these skills use (scalars + one-level maps)."""
    m = re.match(r"^---\n(.*?)\n---\n", text, re.S)
    if not m:
        return None, text
    data, current = {}, None
    for line in m.group(1).splitlines():
        if not line.strip():
            continue
        if line.startswith("  ") and current:
            k, _, v = line.strip().partition(":")
            data[current][k.strip()] = v.strip().strip('"')
        else:
            k, _, v = line.partition(":")
            k, v = k.strip(), v.strip()
            if v == "":
                data[k], current = {}, k
            else:
                data[k], current = v.strip('"'), None
    return data, text[m.end():]


# --- Skills -----------------------------------------------------------------
NAME_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
ALLOWED_KEYS = {"name", "description", "license", "compatibility", "metadata", "allowed-tools"}
skill_dirs = sorted(p for p in (ROOT / "skills").iterdir() if p.is_dir())
check(len(skill_dirs) == 8, f"skills/ holds 8 skills (found {len(skill_dirs)})")

for d in skill_dirs:
    f = d / "SKILL.md"
    check(f.is_file(), f"{d.name}: SKILL.md exists")
    if not f.is_file():
        continue
    text = f.read_text(encoding="utf-8")
    fm, body = frontmatter(text)
    check(fm is not None, f"{d.name}: has YAML frontmatter")
    if fm is None:
        continue
    name, desc = fm.get("name", ""), fm.get("description", "")
    check(set(fm) <= ALLOWED_KEYS, f"{d.name}: only spec frontmatter keys ({sorted(set(fm) - ALLOWED_KEYS) or 'ok'})")
    check(1 <= len(name) <= 64 and bool(NAME_RE.match(name)), f"{d.name}: name valid per spec")
    check(name == d.name, f"{d.name}: name matches folder")
    check(not re.search(r"anthropic|claude", name), f"{d.name}: name avoids reserved words")
    check(1 <= len(desc) <= 1024, f"{d.name}: description 1-1024 chars ({len(desc)})")
    check(not re.search(r"<[^>]+>", name + desc), f"{d.name}: no XML tags in name/description")
    check(bool(re.search(r"\bUse when\b", desc)), f"{d.name}: description says when to use it")
    check(not re.match(r"^(I|You)\b", desc), f"{d.name}: description in third person")
    if isinstance(fm.get("metadata"), dict):
        check(all(isinstance(v, str) for v in fm["metadata"].values()), f"{d.name}: metadata values are strings")
    n_lines = len(body.splitlines())
    check(n_lines < 500, f"{d.name}: body under 500 lines ({n_lines})")
    check("\\" not in re.sub(r"`[^`]*`", "", body), f"{d.name}: no backslash paths")
    for link in re.findall(r"\]\(([^)#]+)\)", body):
        if link.startswith("http"):
            continue
        check((d / link).is_file(), f"{d.name}: link {link} exists")
        check(link.count("/") <= 1, f"{d.name}: link {link} is one level deep")
    for ref in sorted(p for p in (d / "references").glob("*") if p.suffix in {".md", ".html"}) if (d / "references").is_dir() else []:
        rtext = ref.read_text(encoding="utf-8")
        check(f"references/{ref.name}" in body, f"{d.name}: {ref.name} is linked from SKILL.md")
        if ref.suffix == ".md" and len(rtext.splitlines()) > 100:
            check(bool(re.search(r"^## (Contents|תוכן העניינים)$", rtext[:600], re.M)),
                  f"{d.name}: {ref.name} (>100 lines) starts with a contents list")

# --- Plugin manifest and MCP config -----------------------------------------
try:
    manifest = json.loads((ROOT / ".claude-plugin" / "plugin.json").read_text(encoding="utf-8"))
    check(True, "plugin.json is valid JSON")
except Exception as e:  # noqa: BLE001
    manifest = {}
    check(False, f"plugin.json is valid JSON ({e})")
check(bool(NAME_RE.match(manifest.get("name", ""))), "plugin name is kebab-case")
check(bool(manifest.get("version")), "plugin has a version")
for d in skill_dirs:
    fm, _ = frontmatter((d / "SKILL.md").read_text(encoding="utf-8"))
    v = (fm or {}).get("metadata", {}).get("version") if isinstance((fm or {}).get("metadata"), dict) else None
    check(v == manifest.get("version"), f"{d.name}: metadata.version matches plugin version")
check(sorted(p.name for p in (ROOT / ".claude-plugin").iterdir()) == ["marketplace.json", "plugin.json"],
      ".claude-plugin/ holds only marketplace.json and plugin.json")

# --- Marketplace (this repo is its own marketplace) ---------------------------
try:
    market = json.loads((ROOT / ".claude-plugin" / "marketplace.json").read_text(encoding="utf-8"))
    check(True, "marketplace.json is valid JSON")
except Exception as e:  # noqa: BLE001
    market = {}
    check(False, f"marketplace.json is valid JSON ({e})")
mname = market.get("name", "")
check(bool(re.match(r"^[A-Za-z0-9][A-Za-z0-9._-]*$", mname)) and ".." not in mname, "marketplace name valid")
check(not re.search(r"claude|anthropic", mname, re.I) and not mname.startswith("claudeai-"),
      "marketplace name avoids reserved words")
check(bool(market.get("owner", {}).get("name")), "marketplace owner.name set")
entries = market.get("plugins", [])
check(len(entries) == 1, "marketplace lists exactly one plugin")
for ent in entries:
    check(ent.get("name") == manifest.get("name"), f"entry {ent.get('name')}: name matches plugin.json")
    check(ent.get("source") in ("./", "."), f"entry {ent.get('name')}: source is the repo root")
    check("version" not in ent, f"entry {ent.get('name')}: version left to plugin.json")

try:
    mcp = json.loads((ROOT / ".mcp.json").read_text(encoding="utf-8"))
    check(True, ".mcp.json is valid JSON")
except Exception as e:  # noqa: BLE001
    mcp = {}
    check(False, f".mcp.json is valid JSON ({e})")
declared = set(manifest.get("userConfig", {}))
for name, srv in mcp.get("mcpServers", {}).items():
    url = srv.get("url", "")
    check(url == "${user_config.server_url}/mcp", f"MCP {name}: URL comes from the user's server_url setting")
    check("server_url" in declared, f"MCP {name}: server_url is declared in plugin.json")
    for h, val in srv.get("headers", {}).items():
        refs = re.findall(r"\$\{user_config\.([A-Za-z_][A-Za-z0-9_]*)\}", val)
        check(bool(refs) or "${" in val, f"MCP {name}: header {h} uses a placeholder, not a literal value")
        for r in refs:
            check(r in declared, f"MCP {name}: user_config.{r} is declared in plugin.json")
for key, opt in manifest.get("userConfig", {}).items():
    if "key" in key or "token" in key:
        check(opt.get("sensitive") is True, f"userConfig {key} is marked sensitive")

# --- Repo hygiene: no secrets, no personal exports --------------------------
SECRET_RE = re.compile(
    r"(Bearer\s+(?!\$\{)[A-Za-z0-9._\-]{16,}"
    r"|sk-[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}"
    r"|-----BEGIN [A-Z ]*PRIVATE KEY-----"
    r"|(api[_-]?key|secret|password|token)\s*[:=]\s*['\"][^'\"$]{12,}['\"])",
    re.I,
)
SKIP = {".git", "__pycache__", "node_modules", "dist", "generated", "data"}
ALLOWED_JSON = {".claude-plugin/plugin.json", ".claude-plugin/marketplace.json", ".mcp.json",
                "server/package.json", "server/package-lock.json", "server/tsconfig.json"}
files = [p for p in ROOT.rglob("*") if p.is_file() and not (set(p.relative_to(ROOT).parts) & SKIP)]
for p in files:
    rel = p.relative_to(ROOT).as_posix()
    check(p.suffix.lower() not in {".csv", ".json", ".xlsx", ".xls", ".pdf", ".ofx", ".qif"} or rel in ALLOWED_JSON
          or rel.startswith(".github/rulesets/"),
          f"{rel}: not a data export (statements and exports never go in this repo)")
    check(not re.search(r"(^|/)(imports|backups|uploads|real-files)/", rel), f"{rel}: not from a data folder")
    check(p.name != ".env", f"{rel}: no .env file")
    if p.suffix in {".md", ".json", ".py", ".txt", ".ts", ".yml", ".html", ""} and p.name not in {"validate.py", "package-lock.json"}:
        check(not SECRET_RE.search(p.read_text(encoding="utf-8", errors="ignore")), f"{rel}: no secrets")

# --- Server pieces the plugin relies on --------------------------------------
for rel in ["server/src/index.ts", "server/Dockerfile", "server/.env.example", "NOTICE.md", "LICENSE",
            "skills/finance-dashboard/references/dashboard-template.html"]:
    check((ROOT / rel).is_file(), f"{rel} exists")
tpl = (ROOT / "skills/finance-dashboard/references/dashboard-template.html").read_text(encoding="utf-8")
srv_tpl = ROOT / "server/assets/dashboard-template.html"
check(srv_tpl.is_file() and srv_tpl.read_text(encoding="utf-8") == tpl, "server/assets/dashboard-template.html matches the skill's template (copy it after editing)")
check(tpl.count("const DATA = __DASHBOARD_JSON__;") == 1, "dashboard template has exactly one data placeholder")
check(not re.search(r"<script[^>]+src=|<link[^>]+href=\"http", tpl), "dashboard template loads nothing from the network")

# --- Report -----------------------------------------------------------------
print(f"{len(passed)} checks passed, {len(errors)} failed")
for e in errors:
    print("FAIL:", e)
sys.exit(1 if errors else 0)
