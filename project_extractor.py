"""
Project Extractor for Stage 1a -> Stage 1.
Takes raw scraped project records (from projects.json or individual scrapers) and runs
the LLM Project Extraction prompt (ATS_Guidelines_and_Prompt_Design.md §8) to draft
candidate resume bullets, detect tech stack, and flag confidentiality concerns.

All extracted projects are saved with `reviewed_by_user: False` (PRD.md §8).
"""

import json
from pathlib import Path
from typing import List, Dict, Any, Optional

from models import ProjectItem
from llm_client import LLMClient


PROJECT_EXTRACTION_SYSTEM_PROMPT = """
You are drafting resume bullet candidates from raw project material (a README, commit
messages, and/or a portfolio page description). You are NOT tailoring to any specific job
yet — just turning what's actually documented into 2-4 clear, specific, achievement-oriented
draft bullets the person can review and correct.

Rules:
1. Only state what the source material actually supports. If scope, scale, or impact isn't
   stated (e.g. no user count, no performance number), do not estimate or invent one — write
   the bullet without a fabricated metric rather than guessing at a plausible-sounding number.
2. Prefer concrete, specific phrasing over generic "impact language" — describe what was
   actually built/done, not "drove significant improvements."
3. Note the tech stack only from what's evidenced (dependency files, explicit README mentions,
   language stats) — don't infer tools that aren't referenced anywhere in the source.
4. If anything in the source material looks like it could be confidential (client names,
   internal-only system names, proprietary business logic, anything that reads like it belongs
   to an employer rather than a personal project), flag it separately in a "review_flags" field
   instead of silently including or silently omitting it — that's a judgment call for the human
   reviewer, not you.
5. Do not guess at dates beyond what's provided in the input metadata.

Output valid JSON matching:
{
  "draft_bullets": ["...", "..."],
  "tech_stack": ["..."],
  "review_flags": ["..."]
}
"""


def extract_project_details(raw_project: Dict[str, Any], llm_client: Optional[LLMClient] = None) -> ProjectItem:
    """Runs LLM extraction on a single raw project record."""
    client = llm_client or LLMClient()
    
    desc_raw = raw_project.get("description_raw", "")
    metadata = {
        "name": raw_project.get("name", ""),
        "source": raw_project.get("source", ""),
        "source_ref": raw_project.get("source_ref", ""),
        "tech_stack_detected": raw_project.get("tech_stack", []),
        "start_date": raw_project.get("start_date"),
        "last_active_date": raw_project.get("last_active_date"),
        "visibility": raw_project.get("visibility", "unknown"),
    }

    user_prompt = (
        f"PROJECT METADATA:\n{json.dumps(metadata, indent=2)}\n\n"
        f"PROJECT SOURCE MATERIAL (README / PROSE):\n{desc_raw}"
    )

    extracted = client.generate_json(
        system_prompt=PROJECT_EXTRACTION_SYSTEM_PROMPT,
        user_prompt=user_prompt,
        temperature=0.2
    )

    # Combine tech stacks without duplicates
    combined_tech = sorted(list(set(metadata["tech_stack_detected"] + extracted.get("tech_stack", []))))

    return ProjectItem(
        id=raw_project.get("id") or f"proj_{raw_project.get('name', 'item')}",
        name=raw_project.get("name", ""),
        source=raw_project.get("source", "manual"),
        source_ref=raw_project.get("source_ref", ""),
        description_raw=desc_raw,
        draft_bullets=extracted.get("draft_bullets", []),
        tech_stack=combined_tech,
        start_date=raw_project.get("start_date"),
        end_date=raw_project.get("end_date"),
        last_active_date=raw_project.get("last_active_date"),
        visibility=raw_project.get("visibility", "public"),
        links=raw_project.get("links", {}),
        review_flags=extracted.get("review_flags", []),
        reviewed_by_user=False  # Crucial safety gate!
    )


def extract_projects_from_file(projects_json_path: Path, llm_client: Optional[LLMClient] = None) -> List[ProjectItem]:
    """Reads projects.json and extracts structured ProjectItems with draft bullets."""
    if not projects_json_path.exists():
        raise FileNotFoundError(f"Projects file not found: {projects_json_path}")

    raw_projects = json.loads(projects_json_path.read_text(encoding="utf-8"))
    extracted_projects = []
    
    for raw_p in raw_projects:
        item = extract_project_details(raw_p, llm_client=llm_client)
        extracted_projects.append(item)

    return extracted_projects


def ingest_and_extract_projects(
    raw_projects: List[Dict[str, Any]],
    llm_client: Optional[LLMClient] = None
) -> List[ProjectItem]:
    """Processes a list of raw scraped project dicts into structured ProjectItems."""
    client = llm_client or LLMClient()
    items = []
    for raw_p in raw_projects:
        if not raw_p.get("name"):
            continue
        item = extract_project_details(raw_p, llm_client=client)
        items.append(item)
    return items

