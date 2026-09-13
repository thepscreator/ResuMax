"""
LLM Client Interface for ResumeForge.
Supports Google Gemini, OpenAI, Anthropic, and Mock/Local providers for deterministic testing.
"""

import os
import re
import json
import logging
from datetime import datetime
from typing import Dict, Any, Optional

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

logger = logging.getLogger(__name__)


def extract_json_from_text(text: str) -> Dict[str, Any]:
    """Robustly extracts and parses JSON from markdown code fences or raw text."""
    text = text.strip()
    
    # 1. Direct JSON parse
    try:
        return json.loads(text)
    except Exception:
        pass

    # 2. Check for outer markdown code block ```json ... ```
    if text.startswith("```"):
        lines = text.split("\n")
        if lines[-1].strip().startswith("```"):
            inner = "\n".join(lines[1:-1]).strip()
            try:
                return json.loads(inner)
            except Exception:
                pass

    # 3. Look for outermost matching curly braces or square brackets
    first_curly = text.find("{")
    last_curly = text.rfind("}")
    first_square = text.find("[")
    last_square = text.rfind("]")
    
    if first_curly != -1 and last_curly != -1 and (first_square == -1 or first_curly < first_square):
        try:
            return json.loads(text[first_curly : last_curly + 1])
        except Exception:
            pass
    elif first_square != -1 and last_square != -1:
        try:
            return json.loads(text[first_square : last_square + 1])
        except Exception:
            pass

    return json.loads(text)


class LLMClient:
    """Unified LLM client interface."""

    def __init__(self, provider: Optional[str] = None, model: Optional[str] = None):
        self.provider = provider or self._auto_detect_provider()
        self.model = model
        self._init_backend()

    def _auto_detect_provider(self) -> str:
        if os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY"):
            return "gemini"
        elif os.environ.get("OPENAI_API_KEY"):
            return "openai"
        elif os.environ.get("ANTHROPIC_API_KEY"):
            return "anthropic"
        return "mock"

    def _init_backend(self):
        if self.provider == "gemini":
            try:
                import google.generativeai as genai
                api_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
                genai.configure(api_key=api_key)
                self.backend_client = genai
                self.model = self.model or "gemini-3.6-flash"
            except ImportError:
                logger.warning("google-generativeai package not available, falling back to mock")
                self.provider = "mock"

        elif self.provider == "openai":
            try:
                from openai import OpenAI
                self.backend_client = OpenAI(api_key=os.environ.get("OPENAI_API_KEY"))
                self.model = self.model or "gpt-4o-mini"
            except ImportError:
                logger.warning("openai package not available, falling back to mock")
                self.provider = "mock"

        elif self.provider == "anthropic":
            try:
                # pyrefly: ignore [missing-import]
                import anthropic
                self.backend_client = anthropic.Anthropic(api_key=os.environ.get("ANTHROPIC_API_KEY"))
                self.model = self.model or "claude-3-5-sonnet-20241022"
            except ImportError:
                logger.warning("anthropic package not available, falling back to mock")
                self.provider = "mock"

        elif self.provider == "mock":
            self.backend_client = None

    def generate_text(self, system_prompt: str, user_prompt: str, temperature: float = 0.2) -> str:
        if self.provider == "mock":
            return self._mock_response(system_prompt, user_prompt)

        if self.provider == "gemini":
            import time
            full_prompt = (
                f"{system_prompt}\n\n"
                "INSTRUCTION: Apply medium reasoning effort to analyze requirements, cross-reference facts, and output accurate, strictly formatted results.\n\n"
                f"USER INPUT:\n{user_prompt}"
            )
            candidate_models = [self.model, "gemini-3.6", "gemini-3.7-flash", "gemini-3.1-flash-lite"]
            seen = set()
            models_to_try = [m for m in candidate_models if m and not (m in seen or seen.add(m))]

            last_err = None
            for model_name in models_to_try:
                for attempt in range(3):
                    try:
                        model = self.backend_client.GenerativeModel(
                            model_name=model_name,
                            generation_config={"temperature": temperature}
                        )
                        response = model.generate_content(full_prompt)
                        return response.text
                    except Exception as exc:
                        last_err = exc
                        err_str = str(exc)
                        if "429" in err_str or "ResourceExhausted" in err_str or "quota" in err_str.lower():
                            wait_sec = 2 * (attempt + 1)
                            logger.warning(
                                "Gemini rate limit hit on model %s (attempt %d/3). Waiting %ds...",
                                model_name, attempt + 1, wait_sec
                            )
                            time.sleep(wait_sec)
                            continue
                        else:
                            break

            if last_err:
                raise last_err
            raise RuntimeError("Failed to generate response from Gemini.")

        elif self.provider == "openai":
            response = self.backend_client.chat.completions.create(
                model=self.model,
                temperature=temperature,
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
            )
            return response.choices[0].message.content

        elif self.provider == "anthropic":
            response = self.backend_client.messages.create(
                model=self.model,
                max_tokens=4096,
                temperature=temperature,
                system=system_prompt,
                messages=[{"role": "user", "content": user_prompt}],
            )
            return response.content[0].text

        raise ValueError(f"Unsupported provider: {self.provider}")

    def generate_json(self, system_prompt: str, user_prompt: str, temperature: float = 0.1) -> Dict[str, Any]:
        """Calls the LLM and parses the response strictly as JSON."""
        system_instruction = (
            f"{system_prompt}\n\n"
            "CRITICAL: Output ONLY valid JSON. Do not include explanatory remarks outside the JSON object."
        )
        raw_text = self.generate_text(system_instruction, user_prompt, temperature=temperature)
        return extract_json_from_text(raw_text)

    def _mock_response(self, system_prompt: str, user_prompt: str) -> str:
        """Deterministic mock responses for testing and offline development."""
        lower_sys = system_prompt.lower()
        
        # Project extraction mock (Stage 1a -> Stage 1)
        if "drafting resume bullet candidates from raw project material" in lower_sys or "project extraction" in lower_sys:
            proj_name = "Project"
            detected_tech = []
            features = []

            try:
                if "PROJECT METADATA:" in user_prompt:
                    meta_str = user_prompt.split("PROJECT METADATA:")[1].split("PROJECT SOURCE MATERIAL")[0].strip()
                    meta_json = json.loads(meta_str)
                    proj_name = meta_json.get("name", "Project")
                    detected_tech = meta_json.get("tech_stack_detected", [])
            except Exception:
                pass

            # Extract features from the actual README text
            readme_text = user_prompt.split("PROJECT SOURCE MATERIAL (README / PROSE):")[-1] if "PROJECT SOURCE MATERIAL" in user_prompt else user_prompt
            for line in readme_text.split("\n"):
                line_str = line.strip()
                if (line_str.startswith("- **") or line_str.startswith("* **")) and len(line_str) > 15:
                    clean_bullet = re.sub(r"^[-*]\s*", "", line_str).replace("**", "")
                    if len(clean_bullet) > 20 and not clean_bullet.lower().startswith("prerequisites"):
                        features.append(clean_bullet[:180])
                elif (line_str.startswith("- ") or line_str.startswith("* ")) and len(line_str) > 25:
                    clean_bullet = re.sub(r"^[-*]\s*", "", line_str)
                    if not any(w in clean_bullet.lower() for w in ["npm", "install", "cd ", "clone", "license", "prerequisites", "getting started", "todo"]):
                        features.append(clean_bullet[:180])

            if features:
                draft_bullets = features[:3]
            else:
                draft_bullets = [
                    f"Architected and implemented {proj_name} with focus on performance, maintainability, and clean code architecture.",
                    f"Engineered core system components and user workflows with modular design patterns."
                ]

            return json.dumps({
                "draft_bullets": draft_bullets,
                "tech_stack": detected_tech,
                "review_flags": []
            }, indent=2)

        # Resume extraction / bootstrap mock (Stage 1)
        if "expert resume parsing engine" in lower_sys or "master profile" in lower_sys and "raw text of a candidate's resume" in lower_sys:
            return json.dumps({
                "personal_info": {
                    "full_name": "Alex Mercer",
                    "email": "alex.mercer@example.com",
                    "phone": "+1-555-0199",
                    "location": "San Francisco, CA",
                    "linkedin_url": "https://linkedin.com/in/alexmercer",
                    "portfolio_url": "https://alexmercer.dev"
                },
                "summary": "Full-stack software engineer with 5+ years of experience building high-scale distributed systems and web applications.",
                "work_experience": [
                    {
                        "id": "we_1",
                        "company": "Acme Cloud Corp",
                        "title": "Senior Software Engineer",
                        "location": "San Francisco, CA",
                        "start_date": "2022-03",
                        "end_date": None,
                        "is_current": True,
                        "bullets": [
                            {
                                "id": "b_1",
                                "text": "Architected real-time event streaming pipeline processing 20M+ events/day using Kafka and FastAPI.",
                                "skills_tags": ["Kafka", "FastAPI", "Python", "Distributed Systems"],
                                "metrics": ["20M+ events/day"]
                            },
                            {
                                "id": "b_2",
                                "text": "Reduced p99 API latency by 45% by implementing Redis caching and database query optimization.",
                                "skills_tags": ["Redis", "PostgreSQL", "Performance Optimization"],
                                "metrics": ["45% latency reduction"]
                            }
                        ]
                    },
                    {
                        "id": "we_2",
                        "company": "Nexus Systems",
                        "title": "Software Engineer",
                        "location": "Seattle, WA",
                        "start_date": "2019-06",
                        "end_date": "2022-02",
                        "is_current": False,
                        "bullets": [
                            {
                                "id": "b_3",
                                "text": "Developed customer analytics dashboard in React, TypeScript, and GraphQL used by 15,000+ monthly active users.",
                                "skills_tags": ["React", "TypeScript", "GraphQL"],
                                "metrics": ["15,000+ monthly active users"]
                            }
                        ]
                    }
                ],
                "education": [
                    {
                        "id": "ed_1",
                        "institution": "University of Washington",
                        "degree": "B.S.",
                        "field": "Computer Science",
                        "graduation_date": "2019-05"
                    }
                ],
                "skills": {
                    "technical": ["Python", "TypeScript", "React", "FastAPI", "GraphQL", "PostgreSQL", "Kafka", "Redis"],
                    "tools": ["Docker", "Kubernetes", "AWS", "Git", "GitHub Actions"],
                    "soft": ["Cross-functional Leadership", "System Design", "Agile Mentorship"],
                    "languages": ["English", "Spanish"]
                },
                "certifications": ["AWS Certified Solutions Architect - Associate"],
                "projects": []
            }, indent=2)

        # Resume Tailoring mock (Stage 5)
        if "resume tailoring assistant" in lower_sys:
            profile_data = {}
            jd_data = {}
            try:
                if "MASTER PROFILE (GROUND TRUTH):" in user_prompt:
                    prof_str = user_prompt.split("MASTER PROFILE (GROUND TRUTH):")[1].split("JD REQUIREMENTS:")[0].strip()
                    profile_data = json.loads(prof_str)
                if "JD REQUIREMENTS:" in user_prompt:
                    jd_str = user_prompt.split("JD REQUIREMENTS:")[1].split("GAP ANALYSIS REPORT:")[0].strip()
                    jd_data = json.loads(jd_str)
            except Exception:
                pass

            target_title = jd_data.get("job_title") or "Software Engineer"
            target_company = jd_data.get("company") or "Target Company"

            # 100% Grounded Experiences directly from candidate Master Profile (ZERO fake points!)
            selected_exp = []
            for exp in profile_data.get("work_experience", []):
                exp_bullets = []
                for b in exp.get("bullets", []):
                    exp_bullets.append({
                        "source_bullet_id": b.get("id"),
                        "tailored_text": b.get("text")  # Strictly authentic text, zero fake points
                    })
                selected_exp.append({
                    "id": exp.get("id"),
                    "company": exp.get("company"),
                    "title": exp.get("title"),
                    "location": exp.get("location", ""),
                    "start_date": exp.get("start_date"),
                    "end_date": exp.get("end_date"),
                    "is_current": exp.get("is_current", False),
                    "bullets": exp_bullets
                })

            selected_edu = profile_data.get("education", [])
            # ONLY include projects explicitly approved by the user (PRD §8 Safety Gate)
            selected_proj = [
                p for p in profile_data.get("projects", [])
                if p.get("reviewed_by_user") is True
            ]
            selected_skills = profile_data.get("skills", {
                "technical": [],
                "tools": [],
                "soft": [],
                "languages": []
            })
            selected_certs = profile_data.get("certifications", [])

            return json.dumps({
                "job_id_ref": f"{target_company.lower().replace(' ', '_')}_{target_title.lower().replace(' ', '_')}",
                "target_job_title": target_title,
                "target_company": target_company,
                "generated_at": datetime.now().strftime("%Y-%m-%d"),
                "summary": profile_data.get("summary") or f"Engineer with verified expertise targeting {target_title} at {target_company}.",
                "selected_experience": selected_exp,
                "selected_education": selected_edu,
                "selected_skills": selected_skills,
                "selected_certifications": selected_certs,
                "selected_projects": selected_proj,
                "unmatched_must_haves_notes": []
            }, indent=2)

        # JD Extraction mock (Stage 3)
        if "job-description analysis engine" in lower_sys or "job posting" in lower_sys:
            detected_title = "Senior Backend Distributed Systems Engineer"
            detected_company = "CloudScale Inc."
            
            for line in user_prompt.split("\n"):
                line_str = line.strip()
                if line_str.lower().startswith("company:") or line_str.lower().startswith("company :"):
                    detected_company = line_str.split(":", 1)[1].strip()
                elif line_str.lower().startswith("role:") or line_str.lower().startswith("job title:"):
                    detected_title = line_str.split(":", 1)[1].strip()
                elif "ChatFin" in line:
                    detected_company = "ChatFin"
                    detected_title = "Software Engineer - AI Product"

            return json.dumps({
                "job_title": detected_title,
                "company": detected_company,
                "seniority_level": "Entry / Mid",
                "employment_type": "Internship / Full-time",
                "must_have_requirements": [
                    {
                        "requirement": "Strong expertise in JavaScript, TypeScript, and Node.js backend technologies",
                        "category": "hard_skill",
                        "keywords": ["JavaScript", "TypeScript", "Node.js"]
                    },
                    {
                        "requirement": "Familiarity with frontend frameworks such as Vue.js, React.js, or Angular",
                        "category": "hard_skill",
                        "keywords": ["React.js", "Vue.js", "Frontend"]
                    },
                    {
                        "requirement": "Knowledge of SQL technologies such as MySQL or PostgreSQL",
                        "category": "hard_skill",
                        "keywords": ["PostgreSQL", "MySQL", "SQL"]
                    },
                    {
                        "requirement": "Understanding of machine learning, natural language processing, or LangChain is an added advantage",
                        "category": "tool",
                        "keywords": ["Machine Learning", "NLP", "LangChain", "LLM"]
                    }
                ],
                "nice_to_have_requirements": [
                    "Experience with scalable AI workflows and LLM pipelines",
                    "Understanding of semantic search and vector databases"
                ],
                "core_responsibilities": [
                    "Develop and maintain full-stack AI features for finance and accounting workflows.",
                    "Build scalable Node.js and TypeScript backend APIs and integrate LLM pipelines.",
                    "Collaborate on frontend components using modern frameworks."
                ],
                "keywords_for_ats": [
                    "Python", "JavaScript", "TypeScript", "Node.js", "React.js", "PostgreSQL", "REST API", "FastAPI", "LLM", "LangChain", "Git", "Docker", "AWS"
                ],
                "company_context": {
                    "industry": "AI for Finance & Accounting",
                    "size": "Startup",
                    "notes": "AI-powered intelligent finance and accounting platform."
                }
            }, indent=2)

        # Cover Letter mock (FR-10)
        if "cover letter generator" in lower_sys or "cover letter" in lower_sys:
            return json.dumps({
                "job_id_ref": "cloudscale_sr_backend",
                "target_company": "CloudScale Inc.",
                "target_job_title": "Senior Backend Distributed Systems Engineer",
                "generated_at": "2026-08-22",
                "recipient_title": "Hiring Team",
                "salutation": "Dear CloudScale Hiring Team,",
                "opening": "I am writing to express my strong interest in the Senior Backend Distributed Systems Engineer role at CloudScale Inc. With a solid foundation in distributed cloud architecture, high-throughput stream processing, and cloud infrastructure optimization, I am excited by CloudScale's mission to build next-generation enterprise streaming platforms.",
                "body_paragraphs": [
                    "At Searce Inc., I analyzed Google Cloud infrastructure utilization and engineered FinOps optimization strategies that yielded $2,000+ in verified savings while upholding strict reliability and throughput standards. Furthermore, at NeuraMach AI Studios, I architected secure AWS cloud streaming infrastructure with S3 and CloudFront, implementing authentication-based access controls for high-performance protected content delivery.",
                    "My hands-on engineering background spans production Python development, containerized microservices (Docker, Kubernetes), and high-availability database optimization. Additionally, I designed a scalable distributed storage architecture on AWS utilizing EC2, S3, and RESTful Node.js services, addressing low-latency and fault-tolerant data access requirements."
                ],
                "closing": "I welcome the opportunity to discuss how my hands-on cloud infrastructure background and focus on measurable reliability can contribute to CloudScale's engineering objectives. Thank you for your time and consideration.",
                "full_text": "Dear CloudScale Hiring Team,\n\nI am writing to express my strong interest in the Senior Backend Distributed Systems Engineer role at CloudScale Inc. With a solid foundation in distributed cloud architecture, high-throughput stream processing, and cloud infrastructure optimization, I am excited by CloudScale's mission to build next-generation enterprise streaming platforms.\n\nAt Searce Inc., I analyzed Google Cloud infrastructure utilization and engineered FinOps optimization strategies that yielded $2,000+ in verified savings while upholding strict reliability and throughput standards. Furthermore, at NeuraMach AI Studios, I architected secure AWS cloud streaming infrastructure with S3 and CloudFront, implementing authentication-based access controls for high-performance protected content delivery.\n\nMy hands-on engineering background spans production Python development, containerized microservices (Docker, Kubernetes), and high-availability database optimization. Additionally, I designed a scalable distributed storage architecture on AWS utilizing EC2, S3, and RESTful Node.js services, addressing low-latency and fault-tolerant data access requirements.\n\nI welcome the opportunity to discuss how my hands-on cloud infrastructure background and focus on measurable reliability can contribute to CloudScale's engineering objectives. Thank you for your time and consideration.",
                "grounded_bullet_refs": ["b_2", "b_5", "proj_1"]
            }, indent=2)

        # Grounding Check mock (Stage 6)
        if "fact-checking validator" in lower_sys:
            return json.dumps({
                "passed": True,
                "unsupported_claims": []
            }, indent=2)

        # Default fallback
        return json.dumps({"status": "success", "message": "Mock response"}, indent=2)
