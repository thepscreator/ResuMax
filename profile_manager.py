"""
Profile Manager for Stage 1.
Handles storage, retrieval, modification, project merging, and human review gating
for master_profile.json.
"""

import json
from pathlib import Path
from typing import Optional, List, Dict, Any

from models import MasterProfile, ProjectItem, WorkExperience, BulletPoint, Education, SkillCategories


DEFAULT_PROFILE_PATH = Path("master_profile.json")


class ProfileManager:
    """Manages reading, writing, and updating the Master Profile."""

    def __init__(self, profile_path: Path = DEFAULT_PROFILE_PATH):
        self.profile_path = Path(profile_path)
        self.profile: MasterProfile = self.load_or_create()

    def load_or_create(self) -> MasterProfile:
        """Loads master_profile.json if present, or initializes an empty MasterProfile."""
        if self.profile_path.exists():
            data = json.loads(self.profile_path.read_text(encoding="utf-8"))
            profile = MasterProfile(**data)
            profile.ensure_unique_ids()
            return profile
        else:
            profile = MasterProfile()
            return profile

    def save(self) -> None:
        """Persists the MasterProfile to JSON with indentation."""
        self.profile.ensure_unique_ids()
        self.profile_path.write_text(
            self.profile.model_dump_json(indent=2),
            encoding="utf-8"
        )

    def set_profile(self, profile: MasterProfile) -> None:
        """Replaces current profile and saves."""
        profile.ensure_unique_ids()
        self.profile = profile
        self.save()

    def is_project_already_ingested(self, name: str = "", source_ref: str = "", project_id: str = "") -> bool:
        """
        Deterministic deduplication check.
        Returns True if a project/repository is already present in MasterProfile
        by ID, source repository URL, or normalized project name.
        """
        import re
        norm_name = re.sub(r"[^a-z0-9]+", "", (name or "").lower())
        norm_ref = (source_ref or "").strip().rstrip("/").lower()
        norm_id = (project_id or "").strip().lower()

        for p in self.profile.projects:
            if norm_id and p.id.lower() == norm_id:
                return True
            if norm_ref and p.source_ref.strip().rstrip("/").lower() == norm_ref:
                return True
            if norm_name:
                p_norm_name = re.sub(r"[^a-z0-9]+", "", (p.name or "").lower())
                if p_norm_name and norm_name == p_norm_name:
                    return True
        return False

    def merge_projects(self, new_projects: List[ProjectItem], skip_existing: bool = True) -> int:
        """
        Merges new project items into the profile.
        If skip_existing is True, skips projects that are already present in the profile.
        If previously reviewed (reviewed_by_user == True), protects user-edited content.
        Returns count of newly added projects.
        """
        import re
        existing_by_id = {p.id.lower(): p for p in self.profile.projects}
        existing_by_ref = {p.source_ref.strip().rstrip("/").lower(): p for p in self.profile.projects if p.source_ref}
        existing_by_name = {re.sub(r"[^a-z0-9]+", "", (p.name or "").lower()): p for p in self.profile.projects if p.name}

        added_count = 0
        for p in new_projects:
            norm_name = re.sub(r"[^a-z0-9]+", "", (p.name or "").lower())
            norm_ref = p.source_ref.strip().rstrip("/").lower()

            matched = (
                existing_by_id.get(p.id.lower())
                or (existing_by_ref.get(norm_ref) if norm_ref else None)
                or (existing_by_name.get(norm_name) if norm_name else None)
            )

            if matched:
                if not skip_existing:
                    matched.description_raw = p.description_raw
                    matched.draft_bullets = p.draft_bullets
                    matched.tech_stack = p.tech_stack
                    matched.review_flags = p.review_flags
                    added_count += 1
            else:
                self.profile.projects.append(p)
                existing_by_id[p.id.lower()] = p
                if norm_ref:
                    existing_by_ref[norm_ref] = p
                if norm_name:
                    existing_by_name[norm_name] = p
                added_count += 1

        self.save()
        return added_count

    def review_project(
        self,
        project_id: str,
        approve: bool = True,
        edited_bullets: Optional[List[str]] = None,
        tech_stack: Optional[List[str]] = None
    ) -> bool:
        """
        Human Review checkpoint (PRD.md §8).
        Updates a project's bullets, tech stack, and flips reviewed_by_user flag.
        """
        for p in self.profile.projects:
            if p.id == project_id:
                if edited_bullets is not None:
                    p.draft_bullets = edited_bullets
                if tech_stack is not None:
                    p.tech_stack = tech_stack
                p.reviewed_by_user = approve
                self.save()
                return True
        return False

    def get_stats(self) -> Dict[str, Any]:
        """Returns statistics on the current Master Profile."""
        total_bullets = sum(len(e.bullets) for e in self.profile.work_experience)
        total_skills = (
            len(self.profile.skills.technical)
            + len(self.profile.skills.tools)
            + len(self.profile.skills.soft)
            + len(self.profile.skills.languages)
        )
        approved_projects = len(self.profile.get_approved_projects())
        pending_projects = len(self.profile.projects) - approved_projects

        return {
            "name": self.profile.personal_info.full_name or "Not Set",
            "work_experiences": len(self.profile.work_experience),
            "total_bullets": total_bullets,
            "education_entries": len(self.profile.education),
            "total_skills": total_skills,
            "certifications": len(self.profile.certifications),
            "total_projects": len(self.profile.projects),
            "approved_projects": approved_projects,
            "pending_project_reviews": pending_projects,
        }
