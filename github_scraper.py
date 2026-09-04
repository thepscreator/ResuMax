"""
Pulls repos from the GitHub REST API (ToS-compliant API) and turns each into a Project record.
Supports authenticated requests (with GITHUB_TOKEN), unauthenticated public requests,
and automatic fallback to public profile repository scraping when the GitHub REST API is rate-limited.
"""

import os
import re
import json
import base64
import urllib.request
from typing import List, Dict, Any, Optional
import requests

GITHUB_API = "https://api.github.com"


def _headers(token: Optional[str] = None) -> dict:
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "ResuMax-Project-Ingest/1.0"}
    if token:
        headers["Authorization"] = f"token {token}"
    return headers


def scrape_public_profile_repos(username: str) -> list:
    """
    Fallback scraper when GitHub API is rate-limited (HTTP 403) without a personal access token.
    Parses the public repository tabs of the user's GitHub profile directly.
    """
    repos = []
    try:
        url = f"https://github.com/{username}?tab=repositories"
        req = urllib.request.Request(
            url,
            headers={"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"}
        )
        with urllib.request.urlopen(req, timeout=12) as resp:
            html = resp.read().decode("utf-8")
            pattern = rf'href="/{re.escape(username)}/([a-zA-Z0-9_\-\.]+)"'
            found_names = set(re.findall(pattern, html))
            ignore_slugs = {"repositories", "projects", "packages", "stars", "followers", "following", username}
            for rname in sorted(found_names):
                if rname.lower() in ignore_slugs or rname.startswith("?"):
                    continue
                repos.append({
                    "name": rname,
                    "owner": {"login": username},
                    "html_url": f"https://github.com/{username}/{rname}",
                    "description": f"GitHub repository: {rname}",
                    "private": False,
                    "fork": False
                })
    except Exception as e:
        print(f"Fallback GitHub profile scraping error for {username}: {e}")
    return repos


def get_repos(username: str, token: Optional[str] = None, include_private: bool = False) -> list:
    """Paginate through repos owned by the specified username or authenticated user."""
    repos = []
    page = 1
    endpoint = f"{GITHUB_API}/user/repos" if token and include_private else f"{GITHUB_API}/users/{username}/repos"

    while True:
        params = {"per_page": 100, "page": page, "sort": "updated"}
        if token and include_private:
            params["affiliation"] = "owner"

        try:
            resp = requests.get(endpoint, headers=_headers(token), params=params, timeout=12)
            if resp.status_code == 403 or resp.status_code != 200:
                # Rate limited or failed -> trigger fallback if no repos fetched yet
                if not repos:
                    return scrape_public_profile_repos(username)
                break
            batch = resp.json()
            if not batch or not isinstance(batch, list):
                break
            repos.extend(batch)
            if len(batch) < 100:
                break
            page += 1
        except Exception:
            if not repos:
                return scrape_public_profile_repos(username)
            break

    if not repos:
        repos = scrape_public_profile_repos(username)

    return repos


def get_readme(owner: str, repo: str, token: Optional[str] = None) -> str:
    """Fetches the decoded README content for a repository."""
    if token:
        try:
            resp = requests.get(f"{GITHUB_API}/repos/{owner}/{repo}/readme", headers=_headers(token), timeout=10)
            if resp.status_code == 200:
                content = resp.json().get("content", "")
                return base64.b64decode(content).decode("utf-8", errors="ignore")
        except Exception:
            pass

    # Direct raw GitHub usercontent fetch (fast, non-rate-limited)
    for branch in ["main", "master"]:
        try:
            raw_url = f"https://raw.githubusercontent.com/{owner}/{repo}/{branch}/README.md"
            req = urllib.request.Request(raw_url, headers={"User-Agent": "ResuMax-Ingest/1.0"})
            with urllib.request.urlopen(req, timeout=8) as resp:
                return resp.read().decode("utf-8", errors="ignore")
        except Exception:
            pass

    return ""


def detect_tech_from_readme(readme_text: str) -> List[str]:
    """Extracts verified technology stack mentions from README text, respecting negative context."""
    if not readme_text:
        return []

    norm_text = readme_text.lower()
    
    # Check if there is an explicit Tech Stack / Built With section in the README
    m = re.search(r"##\s*(?:tech\s*stack|technologies\s*used|built\s*with|tools\s*used|dependencies)(.*?)(?:\n##|\Z)", readme_text, re.I | re.S)
    tech_section = m.group(1) if m else ""
    norm_tech_sec = tech_section.lower()

    tech_rules = [
        ("Chrome Extensions API", [r"\bchrome\s*extensions?\s*api\b", r"\bmanifest\s*v3\b"]),
        ("TypeScript", [r"\btypescript\b"]),
        ("JavaScript", [r"\bvanilla\s*javascript\b", r"\bjavascript\b", r"\bes6\+?\b"]),
        ("HTML", [r"\bhtml5?\b"]),
        ("CSS", [r"\bcss3?\b"]),
        ("React", [r"\breact(?:\.js|js)?\b"]),
        ("Next.js", [r"\bnext(?:\.js)?\b"]),
        ("Vue.js", [r"\bvue(?:\.js)?\b"]),
        ("Angular", [r"\bangular\b"]),
        ("Node.js", [r"\bnode(?:\.js)?\b", r"\bexpress(?:\.js)?\b"]),
        ("FastAPI", [r"\bfastapi\b"]),
        ("Flask", [r"\bflask\b"]),
        ("Django", [r"\bdjango\b"]),
        ("Python", [r"\bpython3?\b"]),
        ("AWS", [r"\baws\b", r"\bcloudfront\b", r"\bs3\b", r"\bcognito\b", r"\blambda\b", r"\baws\s*cdk\b"]),
        ("Docker", [r"\bdocker(?:file)?\b"]),
        ("Kubernetes", [r"\bkubernetes\b", r"\bk8s\b"]),
        ("MongoDB", [r"\bmongodb\b", r"\bmongoose\b"]),
        ("PostgreSQL", [r"\bpostgresql\b", r"\bpostgres\b"]),
        ("Redis", [r"\bredis\b"]),
        ("Kafka", [r"\bkafka\b"]),
        ("Vite", [r"\bvite\b"]),
        ("TailwindCSS", [r"\btailwind(?:css)?\b"]),
        ("GSAP", [r"\bgsap\b"]),
        ("HLS", [r"\bhls(?:\.js)?\b"]),
        ("FFmpeg", [r"\bffmpeg\b"]),
        ("TensorFlow", [r"\btensorflow\b", r"\bkeras\b"]),
        ("PyTorch", [r"\bpytorch\b"]),
        ("OpenCV", [r"\bopencv\b"]),
        ("Arduino", [r"\barduino\b"]),
        ("Swift", [r"\bswift\b"]),
        ("Kotlin", [r"\bkotlin\b"]),
    ]

    detected = []
    for tech_name, patterns in tech_rules:
        matched = False
        for pattern in patterns:
            # If explicit tech section exists, prioritize it
            if norm_tech_sec and re.search(pattern, norm_tech_sec):
                neg_sec = r"(?:no|without|not)\s+" + pattern
                if not re.search(neg_sec, norm_tech_sec):
                    matched = True
                    break
            elif re.search(pattern, norm_text):
                # For React, ensure it's not the plain English verb "scripts react immediately"
                if tech_name == "React" and not re.search(r"\breact(?:\.js|js)?\b", norm_text) and not (norm_tech_sec and "react" in norm_tech_sec):
                    continue
                # For Python, ignore local dev static server commands like "python -m http.server"
                if tech_name == "Python" and re.search(r"python\s+-m\s+(?:http\.server|simplehttpserver)", norm_text) and not re.search(r"\b(?:fastapi|flask|django|pytorch|tensorflow|pandas|numpy|scipy|pip\s+install)\b", norm_text):
                    continue
                # Ensure it's not negated
                neg = r"(?:no|without|not|rather than)\s+" + pattern
                if not re.search(neg, norm_text):
                    # For frameworks, check if "no frameworks" is stated
                    if tech_name in ["React", "Vue.js", "Angular", "TailwindCSS"] and re.search(r"no\s*frameworks?", norm_text):
                        continue
                    matched = True
                    break
        if matched:
            detected.append(tech_name)

    return detected


def get_languages(owner: str, repo: str, token: Optional[str] = None) -> list:
    """Fetches detected programming languages for a repository from GitHub API."""
    try:
        resp = requests.get(f"{GITHUB_API}/repos/{owner}/{repo}/languages", headers=_headers(token), timeout=8)
        if resp.status_code == 200:
            return list(resp.json().keys())
    except Exception:
        pass
    return []


def build_project(repo: dict, token: Optional[str] = None) -> dict:
    owner = repo.get("owner", {}).get("login", "")
    name = repo.get("name", "untitled")
    readme = get_readme(owner, name, token)
    languages = get_languages(owner, name, token)
    if not languages and repo.get("language"):
        languages = [repo.get("language")]

    detected_from_readme = detect_tech_from_readme(readme) if readme else []
    combined_tech = list(dict.fromkeys(languages + detected_from_readme))

    desc = repo.get("description") or ""
    description_raw = (desc + "\n\n" + readme).strip() if readme else desc.strip()

    return {
        "id": f"proj_github_{name.lower().replace('-', '_').replace('.', '_')}",
        "name": name,
        "source": "github",
        "source_ref": repo.get("html_url", f"https://github.com/{owner}/{name}"),
        "description_raw": description_raw or f"Repository: {name}",
        "tech_stack": combined_tech,
        "start_date": (repo.get("created_at") or "")[:10] or None,
        "end_date": None,
        "last_active_date": (repo.get("pushed_at") or "")[:10] or None,
        "visibility": "private" if repo.get("private") else "public",
        "links": {"repo": repo.get("html_url", f"https://github.com/{owner}/{name}")},
        "reviewed_by_user": False,
    }


from concurrent.futures import ThreadPoolExecutor, as_completed

def scrape_github(
    username: str = "pshah-lab",
    token: Optional[str] = None,
    include_forks: bool = False,
    min_content_len: int = 15
) -> list:
    """Scrapes all eligible repositories for a GitHub user concurrently."""
    auth_token = token or os.environ.get("GITHUB_TOKEN")
    repos = get_repos(username, auth_token, include_private=bool(auth_token))
    
    candidate_repos = []
    for repo in repos:
        if not isinstance(repo, dict):
            continue
        if repo.get("fork") and not include_forks:
            continue
        candidate_repos.append(repo)

    projects = []
    with ThreadPoolExecutor(max_workers=10) as executor:
        futures = {executor.submit(build_project, r, auth_token): r for r in candidate_repos}
        for future in as_completed(futures):
            try:
                proj = future.result()
                if len(proj["description_raw"]) >= min_content_len or proj["tech_stack"]:
                    projects.append(proj)
            except Exception:
                pass

    return projects
