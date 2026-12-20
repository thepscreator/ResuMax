"""
FastAPI Web Application Backend for ResuMax.
Serves REST APIs for all 10 stages of the tailoring pipeline and hosts static UI assets.
"""

import os
import shutil
import tempfile
import logging
from pathlib import Path
from typing import Optional, List, Dict, Any

logger = logging.getLogger(__name__)

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass


from fastapi import FastAPI, UploadFile, File, Form, HTTPException
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from models import (
    MasterProfile,
    JDExtraction,
    GapAnalysisResult,
    TailoredResume,
    GroundingCheckResult,
    ATSValidationResult,
    ProjectItem,
    CoverLetter
)
from profile_manager import ProfileManager
from resume_bootstrapper import bootstrap_master_profile_from_file
from project_extractor import extract_project_details, ingest_and_extract_projects
from github_scraper import scrape_github
from portfolio_scraper import scrape_portfolio
from local_scraper import scrape_local
from jd_parser import parse_job_description
from gap_analyzer import analyze_gap
from project_ranker import rank_projects_for_jd
from tailoring_engine import tailor_resume
from grounding_checker import verify_grounding
from ats_validator import validate_tailored_resume_structure, validate_docx_file, validate_pdf_file
from review_diff import generate_review_diff
from document_exporter import (
    export_to_docx,
    export_to_pdf_text_layer,
    export_cover_letter_to_docx,
    export_cover_letter_to_pdf,
    export_to_latex,
    generate_latex_code
)
from cover_letter_generator import generate_cover_letter
from version_store import VersionStore, sanitize_filename


app = FastAPI(title="ResuMax API", version="1.0.0")

# Enable CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
EXPORTS_DIR = BASE_DIR / "exports"
EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
STATIC_DIR.mkdir(parents=True, exist_ok=True)

manager = ProfileManager(BASE_DIR / "master_profile.json")
version_store = VersionStore(EXPORTS_DIR)

# In-memory JD extraction cache to prevent duplicate LLM calls
_JD_CACHE: Dict[int, JDExtraction] = {}

def get_or_parse_jd(jd_text: str) -> JDExtraction:
    key = hash(jd_text.strip())
    if key in _JD_CACHE:
        return _JD_CACHE[key]
    parsed = parse_job_description(jd_text)
    _JD_CACHE[key] = parsed
    return parsed


# ==========================================
# REQUEST / RESPONSE MODELS
# ==========================================

class AnalyzeJDRequest(BaseModel):
    jd_text: str


class ProjectRankRequest(BaseModel):
    jd_text: str


class TailorRequest(BaseModel):
    jd_text: str
    custom_profile: Optional[MasterProfile] = None
    selected_project_ids: Optional[List[str]] = None


class ExportRequest(BaseModel):
    tailored_resume: TailoredResume
    export_format: str = "all"  # "docx" | "pdf" | "all"


class CoverLetterRequest(BaseModel):
    jd_text: str


class CoverLetterExportRequest(BaseModel):
    cover_letter: CoverLetter



class ProjectReviewRequest(BaseModel):
    project_id: str
    approve: bool
    edited_bullets: Optional[List[str]] = None
    tech_stack: Optional[List[str]] = None


class ProjectIngestRequest(BaseModel):
    source: str = "all"  # "github" | "portfolio" | "local" | "all"
    github_username: Optional[str] = None
    github_token: Optional[str] = None
    portfolio_url: Optional[str] = None
    local_path: Optional[str] = None
    force_refresh: bool = False


# ==========================================
# PROFILE ENDPOINTS
# ==========================================

@app.get("/api/profile")
async def get_profile():
    """Get the current Master Profile and statistics."""
    manager.profile = manager.load_or_create()
    return {
        "profile": manager.profile.model_dump(),
        "stats": manager.get_stats()
    }


@app.post("/api/profile")
async def update_profile(profile: MasterProfile):
    """Save updates to the Master Profile."""
    manager.set_profile(profile)
    return {
        "status": "success",
        "message": "Master Profile updated successfully.",
        "stats": manager.get_stats()
    }


@app.post("/api/profile/bootstrap")
async def bootstrap_profile(file: UploadFile = File(...)):
    """Bootstrap Master Profile by uploading a resume file."""
    temp_dir = Path(tempfile.mkdtemp())
    filename = file.filename or "resume.pdf"
    temp_file = temp_dir / filename
    try:
        with open(temp_file, "wb") as buffer:
            shutil.copyfileobj(file.file, buffer)

        extracted_profile = bootstrap_master_profile_from_file(temp_file)
        manager.set_profile(extracted_profile)

        return {
            "status": "success",
            "message": f"Successfully bootstrapped profile from {filename}",
            "stats": manager.get_stats()
        }
    except Exception as e:
        logger.error(f"Failed to bootstrap profile: {e}", exc_info=True)
        detail = str(e)
        if "429" in detail or "ResourceExhausted" in detail:
            detail = "Gemini rate limit exceeded. Please wait a few seconds and retry."
        raise HTTPException(status_code=400, detail=detail)
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)


# ==========================================
# PROJECT REVIEW GATE ENDPOINTS
# ==========================================

@app.get("/api/projects")
async def get_projects():
    """List all projects in the Master Profile and their review status."""
    manager.profile = manager.load_or_create()
    return {
        "projects": [p.model_dump() for p in manager.profile.projects],
        "approved_count": len(manager.profile.get_approved_projects()),
        "pending_count": len(manager.profile.projects) - len(manager.profile.get_approved_projects())
    }


@app.post("/api/projects/review")
async def review_project(req: ProjectReviewRequest):
    """Approve, reject, or edit a project in the Master Profile."""
    success = manager.review_project(
        project_id=req.project_id,
        approve=req.approve,
        edited_bullets=req.edited_bullets,
        tech_stack=req.tech_stack
    )
    if not success:
        raise HTTPException(status_code=404, detail="Project ID not found in Master Profile.")

    return {
        "status": "success",
        "message": f"Project '{req.project_id}' updated.",
        "stats": manager.get_stats()
    }


@app.post("/api/projects/ingest")
async def ingest_projects_endpoint(req: ProjectIngestRequest):
    """
    Scrapes projects from GitHub, portfolio, and/or local folders, runs LLM bullet extraction,
    and merges them into Master Profile with reviewed_by_user = False.
    """
    try:
        manager.profile = manager.load_or_create()
        current_profile = manager.profile
        raw_projects = []

        # 1. GitHub
        if req.source in ["github", "all"]:
            gh_user = req.github_username or "pshah-lab"
            gh_projects = scrape_github(username=gh_user, token=req.github_token)
            raw_projects.extend(gh_projects)

        # 2. Portfolio
        if req.source in ["portfolio", "all"]:
            port_url = req.portfolio_url or current_profile.personal_info.portfolio_url or "https://pratham.si"
            port_projects = scrape_portfolio(portfolio_url=port_url)
            raw_projects.extend(port_projects)

        # 3. Local
        if req.source in ["local", "all"]:
            local_dir = Path(req.local_path or "~/projects").expanduser()
            if local_dir.exists():
                loc_projects = scrape_local(str(local_dir))
                raw_projects.extend(loc_projects)

        # Filter out already ingested projects unless force_refresh is requested
        force_refresh = bool(req.force_refresh)
        new_raw_projects = []
        skipped_count = 0
        for raw_p in raw_projects:
            p_name = raw_p.get("name", "")
            p_ref = raw_p.get("source_ref", "") or raw_p.get("links", {}).get("repo", "")
            p_id = raw_p.get("id", "")
            if not force_refresh and manager.is_project_already_ingested(name=p_name, source_ref=p_ref, project_id=p_id):
                skipped_count += 1
            else:
                new_raw_projects.append(raw_p)

        if not new_raw_projects:
            return {
                "status": "info",
                "message": f"All {len(raw_projects)} repository project(s) are already up-to-date in your Master Profile.",
                "count": 0,
                "skipped": skipped_count,
                "stats": manager.get_stats()
            }

        # Extract draft bullets and verified tech stack
        extracted_items = ingest_and_extract_projects(new_raw_projects)

        # Merge into profile (skip_existing=False when force_refresh is True)
        merged_count = manager.merge_projects(extracted_items, skip_existing=not force_refresh)

        return {
            "status": "success",
            "message": f"Successfully {'refreshed' if force_refresh else 'ingested'} {merged_count} project(s) ({skipped_count} skipped).",
            "count": merged_count,
            "skipped": skipped_count,
            "stats": manager.get_stats()
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to ingest projects: {e}")



# ==========================================
# KNOWLEDGE GRAPH ENDPOINT
# ==========================================

@app.get("/api/knowledge-graph")
async def get_knowledge_graph_data():
    """Returns projects, skills, and work experience as a graph-ready structure
    for the interactive D3.js knowledge graph visualization."""
    manager.profile = manager.load_or_create()
    profile = manager.profile

    nodes = []
    links = []
    tech_map: Dict[str, int] = {}

    # 1. Project nodes
    for proj in profile.projects:
        nodes.append({
            "id": proj.id,
            "type": "project",
            "name": proj.name,
            "source": proj.source,
            "source_ref": proj.source_ref,
            "description": (proj.description_raw or "")[:300],
            "tech_stack": proj.tech_stack,
            "draft_bullets": proj.draft_bullets,
            "start_date": proj.start_date,
            "end_date": proj.end_date,
            "last_active_date": proj.last_active_date,
            "visibility": proj.visibility,
            "links_data": proj.links,
            "reviewed": proj.reviewed_by_user,
            "review_flags": proj.review_flags,
        })

    # 2. Technology nodes + project-tech links
    for proj in profile.projects:
        for tech in proj.tech_stack:
            tech_id = "tech_" + tech.lower().replace(" ", "_").replace(".", "_").replace("/", "_").replace("(", "").replace(")", "")
            if tech not in tech_map:
                tech_map[tech] = 0
                nodes.append({
                    "id": tech_id,
                    "type": "technology",
                    "name": tech,
                    "count": 0,
                })
            tech_map[tech] += 1
            # Update count on the node
            for n in nodes:
                if n["id"] == tech_id:
                    n["count"] = tech_map[tech]
                    break

            links.append({
                "source": proj.id,
                "target": tech_id,
                "type": "uses",
            })

    # 3. Work experience nodes + cross-links
    for exp in profile.work_experience:
        exp_id = f"exp_{exp.id}"
        exp_skills = set()
        for b in exp.bullets:
            for s in b.skills_tags:
                exp_skills.add(s.lower())

        nodes.append({
            "id": exp_id,
            "type": "experience",
            "name": exp.company,
            "title": exp.title,
            "start_date": exp.start_date,
            "end_date": exp.end_date,
            "is_current": exp.is_current,
            "skills": list(exp_skills),
        })

        # Link work experiences to the technologies they used (Experience -> Technology)
        for skill in exp_skills:
            for tech_name in tech_map:
                if (
                    skill == tech_name.lower()
                    or (len(skill) > 3 and skill in tech_name.lower())
                    or (len(tech_name) > 3 and tech_name.lower() in skill)
                ):
                    tech_id = "tech_" + tech_name.lower().replace(" ", "_").replace(".", "_").replace("/", "_").replace("(", "").replace(")", "")
                    links.append({
                        "source": exp_id,
                        "target": tech_id,
                        "type": "uses",
                    })
                    break

        # Only link project directly to experience if explicitly affiliated (e.g. NeuraArm for MIT ADT, or mentioned in project)
        exp_comp_token = exp.company.lower().split()[0]
        for proj in profile.projects:
            proj_text = (proj.name + " " + (proj.description_raw or "")).lower()
            if len(exp_comp_token) >= 4 and exp_comp_token in proj_text:
                links.append({
                    "source": proj.id,
                    "target": exp_id,
                    "type": "affiliated_with",
                })

    # 4. Stats
    tech_counts = sorted(tech_map.items(), key=lambda x: x[1], reverse=True)
    project_dates = sorted(
        [p.start_date or p.last_active_date for p in profile.projects if p.start_date or p.last_active_date]
    )

    stats = {
        "total_projects": len(profile.projects),
        "total_technologies": len(tech_map),
        "top_tech": tech_counts[:10],
        "date_range": [project_dates[0], project_dates[-1]] if project_dates else ["2024-01", "2026-08"],
        "reviewed_count": len([p for p in profile.projects if p.reviewed_by_user]),
        "pending_count": len([p for p in profile.projects if not p.reviewed_by_user]),
        "source_counts": {
            "github": len([p for p in profile.projects if p.source == "github"]),
            "local": len([p for p in profile.projects if p.source == "local"]),
            "manual": len([p for p in profile.projects if p.source == "manual"]),
        },
    }

    return {"nodes": nodes, "links": links, "stats": stats}


# ==========================================
# TAILORING PIPELINE ENDPOINTS
# ==========================================

@app.post("/api/tailor/analyze")
async def analyze_job_description(req: AnalyzeJDRequest):
    """Stage 3 & 4: Ingest JD, parse structured requirements, compute gap analysis, and rank projects."""
    if not req.jd_text.strip():
        raise HTTPException(status_code=400, detail="Job description text cannot be empty.")

    try:
        jd = get_or_parse_jd(req.jd_text)
        manager.profile = manager.load_or_create()
        gap = analyze_gap(manager.profile, jd)
        ranked = rank_projects_for_jd(manager.profile, jd)

        return {
            "jd": jd.model_dump(),
            "gap_analysis": gap.model_dump(),
            "ranked_projects": [p.model_dump() for p in ranked],
            "target_role": f"{jd.job_title} at {jd.company}"
        }
    except Exception as e:
        logger.error(f"Failed to analyze JD: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Failed to analyze JD: {e}")


@app.post("/api/projects/rank")
async def rank_projects_endpoint(req: ProjectRankRequest):
    """Stage 4.5: Rank candidate projects by relevance against the target JD."""
    if not req.jd_text.strip():
        raise HTTPException(status_code=400, detail="Job description text cannot be empty.")
    try:
        jd = get_or_parse_jd(req.jd_text)
        manager.profile = manager.load_or_create()
        ranked = rank_projects_for_jd(manager.profile, jd)
        return {
            "status": "success",
            "target_role": f"{jd.job_title} at {jd.company}",
            "ranked_projects": [p.model_dump() for p in ranked]
        }
    except Exception as e:
        logger.error(f"Failed to rank projects: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Failed to rank projects: {e}")


@app.post("/api/tailor/generate")
async def generate_tailored_resume(req: TailorRequest):
    """Stage 5, 6, 7 & 8: Tailor resume with user-approved projects, run grounding check, validate ATS rules, and produce diffs."""
    if not req.jd_text.strip():
        raise HTTPException(status_code=400, detail="Job description text cannot be empty.")

    try:
        # Stage 3: Parse JD (uses cache)
        jd = get_or_parse_jd(req.jd_text)
        
        # Profile
        current_profile = req.custom_profile or manager.load_or_create()
        
        # Stage 4: Gap Analysis
        gap = analyze_gap(current_profile, jd)
        
        # Stage 5: Tailor Resume with user-approved project selection
        tailored = tailor_resume(
            current_profile,
            jd,
            gap_result=gap,
            approved_project_ids=req.selected_project_ids
        )
        
        # Stage 6: Grounding Check
        grounding = verify_grounding(current_profile, tailored)
        
        # Stage 7: ATS Validation
        ats_check = validate_tailored_resume_structure(tailored)
        
        # Stage 8: Review Diff
        diff_records = generate_review_diff(current_profile, tailored)

        # Stage 9 (Preview): Generate LaTeX source code
        latex_code = generate_latex_code(current_profile, tailored)

        return {
            "jd": jd.model_dump(),
            "gap_analysis": gap.model_dump(),
            "tailored_resume": tailored.model_dump(),
            "grounding_check": grounding.model_dump(),
            "ats_validation": ats_check.model_dump(),
            "bullet_diffs": diff_records,
            "latex_code": latex_code
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to generate tailored resume: {e}")


@app.post("/api/tailor/export")
async def export_resume_documents(req: ExportRequest):
    """Stage 9 & 10: Export user-reviewed tailored resume to .docx, .pdf, and .tex, store in VersionStore."""
    try:
        tailored = req.tailored_resume
        current_profile = manager.load_or_create()

        company_slug = sanitize_filename(tailored.target_company or "Company")
        role_slug = sanitize_filename(tailored.target_job_title or "Role")

        docx_filename = f"{company_slug}_{role_slug}.docx"
        pdf_filename = f"{company_slug}_{role_slug}.pdf"
        tex_filename = f"{company_slug}_{role_slug}.tex"

        docx_path = EXPORTS_DIR / docx_filename
        pdf_path = EXPORTS_DIR / pdf_filename
        tex_path = EXPORTS_DIR / tex_filename

        export_to_docx(current_profile, tailored, docx_path)
        export_to_pdf_text_layer(current_profile, tailored, pdf_path)
        export_to_latex(current_profile, tailored, tex_path)
        latex_code = generate_latex_code(current_profile, tailored)

        docx_check = validate_docx_file(docx_path)
        pdf_check = validate_pdf_file(pdf_path)

        # Stage 10: Save version
        record = version_store.save_application_version(
            tailored=tailored,
            ats_result=docx_check,
            docx_path=docx_path,
            pdf_path=pdf_path
        )

        return {
            "status": "success",
            "version_record": record.model_dump(),
            "docx_url": f"/api/download/{docx_filename}",
            "pdf_url": f"/api/download/{pdf_filename}",
            "tex_url": f"/api/download/{tex_filename}",
            "latex_code": latex_code,
            "ats_score": docx_check.score
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to export documents: {e}")


# ==========================================
# COVER LETTER ENDPOINTS (FR-10)
# ==========================================

@app.post("/api/cover-letter/generate")
async def generate_cover_letter_endpoint(req: CoverLetterRequest):
    """Generate role-tailored grounded cover letter from Master Profile."""
    if not req.jd_text.strip():
        raise HTTPException(status_code=400, detail="Job description text cannot be empty.")

    try:
        jd = parse_job_description(req.jd_text)
        current_profile = manager.load_or_create()
        gap = analyze_gap(current_profile, jd)
        cover_letter = generate_cover_letter(current_profile, jd, gap_result=gap)

        return {
            "cover_letter": cover_letter.model_dump(),
            "jd": jd.model_dump()
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to generate cover letter: {e}")


@app.post("/api/cover-letter/export")
async def export_cover_letter_endpoint(req: CoverLetterExportRequest):
    """Export cover letter to .docx and .pdf."""
    try:
        cl = req.cover_letter
        current_profile = manager.load_or_create()

        company_slug = sanitize_filename(cl.target_company or "Company")
        role_slug = sanitize_filename(cl.target_job_title or "Role")

        docx_filename = f"{company_slug}_{role_slug}_Cover_Letter.docx"
        pdf_filename = f"{company_slug}_{role_slug}_Cover_Letter.pdf"

        docx_path = EXPORTS_DIR / docx_filename
        pdf_path = EXPORTS_DIR / pdf_filename

        export_cover_letter_to_docx(current_profile, cl, docx_path)
        export_cover_letter_to_pdf(current_profile, cl, pdf_path)

        return {
            "status": "success",
            "docx_url": f"/api/download/{docx_filename}",
            "pdf_url": f"/api/download/{pdf_filename}"
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to export cover letter: {e}")


# ==========================================
# VERSION STORE & DOWNLOAD ENDPOINTS
# ==========================================

@app.get("/api/versions")
async def get_version_history():
    """Retrieve all past tailored application versions."""
    versions = version_store.list_versions()
    return {"versions": [v.model_dump() for v in versions]}


@app.get("/api/download/{filename}")
async def download_file(filename: str):
    """Serve exported docx and pdf files."""
    file_path = EXPORTS_DIR / sanitize_filename(filename)
    # Check if exact file or with extension
    if not file_path.exists():
        matching = list(EXPORTS_DIR.glob(filename))
        if matching:
            file_path = matching[0]
        else:
            raise HTTPException(status_code=404, detail=f"File {filename} not found.")

    return FileResponse(
        path=file_path,
        filename=file_path.name,
        media_type="application/octet-stream"
    )


@app.get("/knowledge-graph")
async def serve_knowledge_graph_page():
    kg_path = STATIC_DIR / "knowledge_graph.html"
    if kg_path.exists():
        return FileResponse(str(kg_path))
    raise HTTPException(status_code=404, detail="Knowledge graph UI not found.")


# Serve Static UI files
app.mount("/", StaticFiles(directory=str(STATIC_DIR), html=True), name="static")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("app:app", host="0.0.0.0", port=8000, reload=True)
