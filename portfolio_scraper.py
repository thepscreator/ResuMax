"""
Scrapes portfolio site (pshah.fun) to extract personal projects and write Project records.
Uses Python's standard library (html.parser & re) for zero external dependencies.
"""

import re
import json
from html.parser import HTMLParser
from typing import List, Dict, Any, Optional
from urllib.parse import urljoin
import urllib.request

DEFAULT_PORTFOLIO_URL = "https://pratham.si"
USER_AGENT = "Mozilla/5.0 (compatible; ResuMaxPortfolioScraper/1.0)"


class TextExtractingParser(HTMLParser):
    """Extracts plain text and links from HTML."""
    def __init__(self):
        super().__init__()
        self.text_parts = []
        self.links = []
        self.in_script = False

    def handle_starttag(self, tag, attrs):
        if tag in ["script", "style", "noscript"]:
            self.in_script = True
        if tag == "a":
            for k, v in attrs:
                if k.lower() == "href" and v:
                    self.links.append(v)

    def handle_endtag(self, tag):
        if tag in ["script", "style", "noscript"]:
            self.in_script = False

    def handle_data(self, data):
        if not self.in_script:
            cleaned = data.strip()
            if cleaned:
                self.text_parts.append(cleaned)

    def get_text(self) -> str:
        return "\n".join(self.text_parts)


def fetch_url_text(url: str, timeout: int = 8) -> str:
    """Fetches URL contents with custom user-agent."""
    try:
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status == 200:
                charset = resp.headers.get_content_charset() or "utf-8"
                return resp.read().decode(charset, errors="ignore")
    except Exception:
        pass
    return ""


def discover_project_urls(base_url: str = DEFAULT_PORTFOLIO_URL) -> list:
    """Attempts sitemap discovery, falling back to homepage link scanning."""
    project_urls = set()

    # 1. Sitemap
    sitemap_xml = fetch_url_text(urljoin(base_url, "/sitemap.xml"))
    if sitemap_xml:
        urls = re.findall(r"<loc>(.*?)</loc>", sitemap_xml)
        for u in urls:
            if any(k in u.lower() for k in ["project", "work", "portfolio"]):
                project_urls.add(u)

    # 2. Homepage Link Extraction
    if not project_urls:
        html = fetch_url_text(base_url)
        if html:
            parser = TextExtractingParser()
            parser.feed(html)
            for href in parser.links:
                full_url = urljoin(base_url, href)
                if any(k in href.lower() for k in ["project", "work"]) and base_url in full_url:
                    project_urls.add(full_url)

    return list(project_urls)


def scrape_portfolio_page(url: str) -> dict:
    """Extracts project details from an individual portfolio or project page."""
    html = fetch_url_text(url)
    if not html:
        return {}

    parser = TextExtractingParser()
    parser.feed(html)
    body = parser.get_text()

    # Extract title from title tag or URL slug
    title_match = re.search(r"<title>(.*?)</title>", html, re.IGNORECASE)
    if title_match:
        raw_title = title_match.group(1).strip()
        title = raw_title.split("|")[0].split("—")[0].split("-")[0].strip() or "Portfolio Project"
    else:
        title = url.rstrip("/").split("/")[-1].replace("-", " ").title()

    clean_id = f"proj_portfolio_{re.sub(r'[^a-z0-9]+', '_', title.lower()).strip('_')}"

    return {
        "id": clean_id,
        "name": title,
        "source": "portfolio",
        "source_ref": url,
        "description_raw": body[:3000],
        "tech_stack": [],
        "start_date": None,
        "end_date": None,
        "last_active_date": None,
        "visibility": "public",
        "links": {"portfolio_page": url},
        "reviewed_by_user": False,
    }


def scrape_portfolio(portfolio_url: str = DEFAULT_PORTFOLIO_URL) -> list:
    """Scrapes the candidate portfolio site for projects."""
    urls = discover_project_urls(portfolio_url)
    projects = []

    if not urls:
        main_proj = scrape_portfolio_page(portfolio_url)
        if main_proj and len(main_proj.get("description_raw", "")) > 40:
            main_proj["name"] = "Portfolio Showcase"
            projects.append(main_proj)
    else:
        for u in urls:
            proj = scrape_portfolio_page(u)
            if proj and len(proj.get("description_raw", "")) > 40:
                projects.append(proj)

    return projects


if __name__ == "__main__":
    projects = scrape_portfolio(DEFAULT_PORTFOLIO_URL)
    with open("portfolio_projects.json", "w") as f:
        json.dump(projects, f, indent=2)
    print(f"Found {len(projects)} portfolio projects -> portfolio_projects.json")
