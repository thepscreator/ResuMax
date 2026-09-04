"""
Walks a directory of local project folders (e.g. ~/projects) and turns each
into a Project record — no network calls except optional local `git log`.

Catches things GitHub never sees: unpushed side projects, private
experiments, work you never open-sourced.

Run:
  python local_scraper.py ~/projects
  -> writes local_projects.json
"""

import sys
import json
import subprocess
from pathlib import Path

MANIFEST_TECH_MAP = {
    "package.json": "Node.js/JavaScript",
    "requirements.txt": "Python",
    "pyproject.toml": "Python",
    "Cargo.toml": "Rust",
    "go.mod": "Go",
    "pom.xml": "Java",
    "Gemfile": "Ruby",
    "composer.json": "PHP",
}

README_NAMES = ["README.md", "README.rst", "README.txt", "readme.md", "Readme.md"]


def find_readme(project_dir: Path) -> str:
    for name in README_NAMES:
        f = project_dir / name
        if f.exists():
            return f.read_text(encoding="utf-8", errors="ignore")
    return ""


def detect_tech_stack(project_dir: Path) -> list:
    stack = {tech for manifest, tech in MANIFEST_TECH_MAP.items() if (project_dir / manifest).exists()}
    return sorted(stack)


def _git(project_dir: Path, *args) -> str:
    try:
        result = subprocess.run(
            ["git", "-C", str(project_dir), *args],
            capture_output=True, text=True, timeout=10,
        )
        return result.stdout.strip()
    except Exception:
        return ""


def git_metadata(project_dir: Path):
    """Returns (dates_dict, remote_url_or_None). remote_url is used later to
    dedupe against anything the GitHub scraper already picked up."""
    if not (project_dir / ".git").exists():
        return {}, None
    first_commit = _git(project_dir, "log", "--reverse", "--format=%ad", "--date=short")
    first_commit = first_commit.split("\n")[0] if first_commit else None
    last_commit = _git(project_dir, "log", "-1", "--format=%ad", "--date=short") or None
    remote = _git(project_dir, "remote", "get-url", "origin") or None
    return {"start_date": first_commit, "last_active_date": last_commit}, remote


def scrape_local(root_dir: str, min_content_len: int = 50) -> list:
    root = Path(root_dir).expanduser()
    if not root.exists():
        raise SystemExit(f"Directory not found: {root}")

    projects = []
    for entry in sorted(p for p in root.iterdir() if p.is_dir() and not p.name.startswith(".")):
        readme = find_readme(entry)
        tech_stack = detect_tech_stack(entry)
        dates, remote_url = git_metadata(entry)

        if len(readme.strip()) < min_content_len and not tech_stack:
            continue  # not enough signal this is a real project folder

        projects.append({
            "id": f"local_{entry.name}",
            "name": entry.name,
            "source": "local",
            "source_ref": str(entry),
            "description_raw": readme,
            "tech_stack": tech_stack,
            "start_date": dates.get("start_date"),
            "end_date": None,
            "last_active_date": dates.get("last_active_date"),
            "visibility": "unknown",
            "links": {"repo": remote_url} if remote_url else {},
            "_remote_url": remote_url,  # internal-only, used by main.py's dedupe; stripped before final output
            "reviewed_by_user": False,
        })
    return projects


if __name__ == "__main__":
    root_dir = sys.argv[1] if len(sys.argv) > 1 else "~/projects"
    projects = scrape_local(root_dir)
    # strip internal field for standalone runs (main.py handles it differently when merging)
    output = [{k: v for k, v in p.items() if k != "_remote_url"} for p in projects]
    with open("local_projects.json", "w") as f:
        json.dump(output, f, indent=2)
    print(f"Found {len(projects)} local projects in {root_dir} -> local_projects.json")
