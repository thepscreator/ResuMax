/**
 * ResuMax Next-Gen Application Logic (v2.0)
 * Handles Master Profile, Project Ingestion & Review Gate, JD Tailoring with Relevance Ranking,
 * Closed-World Grounding Validation, LaTeX Code Rendering, and Version History.
 */

let currentProfile = null;
let currentTailoredResult = null;
let currentRankedProjects = [];

// ==========================================
// INITIALIZATION & TAB ROUTING
// ==========================================

document.addEventListener("DOMContentLoaded", () => {
  setupNavigation();
  loadMasterProfile();
  loadProjects();
  loadVersionHistory();
});

function setupNavigation() {
  const navItems = document.querySelectorAll(".nav-item");
  navItems.forEach((item) => {
    item.addEventListener("click", () => {
      const targetTabId = item.getAttribute("data-tab");
      switchTab(targetTabId);
    });
  });
}

function switchTab(tabId) {
  const performDOMUpdate = () => {
    // Update sidebar active state
    document.querySelectorAll(".nav-item").forEach((item) => {
      if (item.getAttribute("data-tab") === tabId || item.id === `nav-${tabId.replace("tab-", "")}`) {
        item.classList.add("active");
      } else {
        item.classList.remove("active");
      }
    });

    // Update tab pane active state
    document.querySelectorAll(".tab-pane").forEach((pane) => {
      if (pane.id === tabId) {
        pane.classList.add("active");
      } else {
        pane.classList.remove("active");
      }
    });

    if (tabId === "tab-history") {
      loadVersionHistory();
    } else if (tabId === "tab-projects") {
      loadProjects();
    } else if (tabId === "tab-profile") {
      loadMasterProfile();
    }
  };

  if (!document.startViewTransition) {
    performDOMUpdate();
  } else {
    document.startViewTransition(() => performDOMUpdate());
  }
}

// ==========================================
// TOAST NOTIFICATIONS SYSTEM
// ==========================================

function showToast(message, type = "success") {
  const container = document.getElementById("toast-container");
  if (!container) return;

  const toast = document.createElement("div");
  toast.className = `toast toast-${type}`;
  toast.innerHTML = `
    <span>${type === "success" ? "✓" : type === "warning" ? "⚠" : "✗"}</span>
    <span style="flex: 1;">${message}</span>
  `;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transform = "translateY(12px)";
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

// ==========================================
// SAMPLE JD LOADERS
// ==========================================

function loadSampleJD(type) {
  const jdInput = document.getElementById("input-jd-text");
  if (!jdInput) return;

  if (type === "chatfin") {
    jdInput.value = `Company: ChatFin
Role: Software Engineer - AI Product
Duration: 5 months (Internship) -> Full-Time Offer based on performance
Location: Remote

Requirements:
- Strong expertise in JavaScript, TypeScript, and Node.js backend technologies
- Familiarity with frontend frameworks such as Vue.js, React.js, or Angular
- Knowledge of SQL technologies such as MySQL or PostgreSQL
- Understanding of machine learning, natural language processing, or LangChain is an added advantage
- Full-stack engineering, API design, performance optimization, and scalable AI workflows`;
    showToast("Loaded ChatFin AI Product Software Engineer JD");
  } else if (type === "cloudscale") {
    jdInput.value = `Company: CloudScale Inc.
Role: Senior Backend Distributed Systems Engineer
Location: Remote

Requirements:
- 5+ years of experience with Python or Go in production distributed environments
- Demonstrated expertise with Kafka, event-driven streaming, and messaging architectures
- Deep experience with Redis, PostgreSQL, and high-performance database optimization
- Proficiency with Docker, Kubernetes (K8s), and cloud infrastructure (AWS/GCP)`;
    showToast("Loaded CloudScale Distributed Systems Engineer JD");
  }
}

// ==========================================
// STAGE 1: MASTER PROFILE OPERATIONS
// ==========================================

async function loadMasterProfile() {
  try {
    const res = await fetch("/api/profile");
    const data = await res.json();
    currentProfile = data.profile;
    const stats = data.stats;

    // Update Dashboard Metrics
    const expEl = document.getElementById("stat-experiences");
    const bullEl = document.getElementById("stat-bullets");
    const skillEl = document.getElementById("stat-skills");
    const projEl = document.getElementById("stat-projects");

    if (expEl) expEl.textContent = stats.work_experiences;
    if (bullEl) bullEl.textContent = stats.total_bullets;
    if (skillEl) skillEl.textContent = stats.total_skills;
    if (projEl) projEl.textContent = stats.approved_projects;

    const footEl = document.getElementById("stat-projects-foot");
    if (footEl) footEl.textContent = `${stats.approved_projects} approved, ${stats.pending_project_reviews} pending`;

    const pendingBadge = document.getElementById("nav-pending-badge");
    if (pendingBadge) pendingBadge.textContent = stats.pending_project_reviews;

    // Update User Profile Badge
    if (currentProfile.personal_info.full_name) {
      const nameEl = document.getElementById("user-display-name");
      if (nameEl) nameEl.textContent = currentProfile.personal_info.full_name;
      const initials = currentProfile.personal_info.full_name
        .split(" ")
        .map((n) => n[0])
        .join("")
        .toUpperCase();
      const avatarEl = document.getElementById("avatar-initials");
      if (avatarEl) {
        avatarEl.innerHTML = `${initials || "PS"}<div class="status-dot"></div>`;
      }
    }

    // Populate Master Profile Form
    document.getElementById("prof-name").value = currentProfile.personal_info.full_name || "";
    document.getElementById("prof-email").value = currentProfile.personal_info.email || "";
    document.getElementById("prof-phone").value = currentProfile.personal_info.phone || "";
    document.getElementById("prof-location").value = currentProfile.personal_info.location || "";
    document.getElementById("prof-linkedin").value = currentProfile.personal_info.linkedin_url || "";
    document.getElementById("prof-portfolio").value = currentProfile.personal_info.portfolio_url || "";
    document.getElementById("prof-summary").value = currentProfile.summary || "";

    // Skills
    document.getElementById("prof-skills-tech").value = (currentProfile.skills.technical || []).join(", ");
    document.getElementById("prof-skills-tools").value = (currentProfile.skills.tools || []).join(", ");
    document.getElementById("prof-skills-soft").value = (currentProfile.skills.soft || []).join(", ");
    document.getElementById("prof-skills-lang").value = (currentProfile.skills.languages || []).join(", ");

    // Render Work Experiences
    renderExperiencesList(currentProfile.work_experience || []);
  } catch (err) {
    console.error("Failed to load profile:", err);
  }
}

function renderExperiencesList(experiences) {
  const container = document.getElementById("experiences-editor-container") || document.getElementById("experience-list-container");
  if (!container) return;
  container.innerHTML = "";

  experiences.forEach((exp) => {
    const expCard = document.createElement("div");
    expCard.className = "diff-card";
    expCard.style.padding = "16px";

    let bulletsHtml = "";
    (exp.bullets || []).forEach((b) => {
      bulletsHtml += `
        <div style="margin-bottom: 8px; font-size: 13px; display: flex; gap: 10px; align-items: flex-start;">
          <span style="font-family: var(--font-mono); color: var(--accent-cyan); font-weight: 600; font-size: 11px; background: rgba(6, 182, 212, 0.1); padding: 2px 6px; border-radius: 4px;">${b.id}</span>
          <span style="flex: 1; color: var(--text-body); line-height: 1.5;">${b.text}</span>
        </div>
      `;
    });

    expCard.innerHTML = `
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; border-bottom: 1px solid var(--border-subtle); padding-bottom: 8px;">
        <span style="font-weight: 700; color: #fff; font-size: 14.5px;">${exp.title} — <span style="color: var(--accent-indigo);">${exp.company}</span></span>
        <span class="badge badge-primary">${exp.start_date || ""} – ${exp.end_date || (exp.is_current ? "Present" : "")}</span>
      </div>
      <div style="background: rgba(0, 0, 0, 0.3); padding: 12px 14px; border-radius: var(--radius-sm);">
        ${bulletsHtml}
      </div>
    `;
    container.appendChild(expCard);
  });
}

async function saveMasterProfile() {
  if (!currentProfile) return;

  currentProfile.personal_info.full_name = document.getElementById("prof-name").value.trim();
  currentProfile.personal_info.email = document.getElementById("prof-email").value.trim();
  currentProfile.personal_info.phone = document.getElementById("prof-phone").value.trim();
  currentProfile.personal_info.location = document.getElementById("prof-location").value.trim();
  currentProfile.personal_info.linkedin_url = document.getElementById("prof-linkedin").value.trim();
  currentProfile.personal_info.portfolio_url = document.getElementById("prof-portfolio").value.trim();
  currentProfile.summary = document.getElementById("prof-summary").value.trim();

  currentProfile.skills.technical = document.getElementById("prof-skills-tech").value.split(",").map(s => s.trim()).filter(Boolean);
  currentProfile.skills.tools = document.getElementById("prof-skills-tools").value.split(",").map(s => s.trim()).filter(Boolean);
  currentProfile.skills.soft = document.getElementById("prof-skills-soft").value.split(",").map(s => s.trim()).filter(Boolean);
  currentProfile.skills.languages = document.getElementById("prof-skills-lang").value.split(",").map(s => s.trim()).filter(Boolean);

  try {
    const res = await fetch("/api/profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(currentProfile)
    });
    if (res.ok) {
      showToast("Master Profile saved successfully!");
      loadMasterProfile();
    } else {
      showToast("Failed to save profile edits.", "error");
    }
  } catch (err) {
    showToast(`Error saving profile: ${err}`, "error");
  }
}

async function handleResumeUpload(event) {
  const file = event.target.files[0];
  if (!file) return;

  const formData = new FormData();
  formData.append("file", file);

  showToast(`Parsing and extracting master resume: ${file.name}...`);

  try {
    const res = await fetch("/api/profile/bootstrap", {
      method: "POST",
      body: formData
    });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message || "Resume bootstrapped into Master Profile!");
      loadMasterProfile();
      switchTab("tab-profile");
    } else {
      showToast(data.detail || "Failed to bootstrap resume.", "error");
    }
  } catch (err) {
    showToast(`Upload failed: ${err}`, "error");
  }
}

// ==========================================
// STAGE 1a: PROJECT REVIEW GATE
// ==========================================

async function triggerProjectIngest(source = "all") {
  const ghUser = document.getElementById("input-gh-username")?.value.trim() || "pshah-lab";
  showToast(`Ingesting projects from ${source.toUpperCase()} (${ghUser})...`);

  const btn = document.getElementById(
    source === "github" ? "btn-ingest-gh" :
    source === "portfolio" ? "btn-ingest-port" : "btn-ingest-all"
  );
  if (btn) {
    btn.disabled = true;
    btn.dataset.originalText = btn.innerHTML;
    btn.textContent = "Ingesting...";
  }

  try {
    const res = await fetch("/api/projects/ingest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source: source,
        github_username: ghUser
      })
    });
    const data = await res.json();
    if (res.ok) {
      showToast(data.message || "Project ingestion completed!");
      loadProjects();
      loadMasterProfile();
    } else {
      showToast(data.detail || "Failed to ingest projects.", "error");
    }
  } catch (err) {
    showToast(`Ingestion error: ${err}`, "error");
  } finally {
    if (btn && btn.dataset.originalText) {
      btn.innerHTML = btn.dataset.originalText;
      btn.disabled = false;
    }
  }
}

async function loadProjects() {
  try {
    const res = await fetch("/api/projects");
    const data = await res.json();
    const container = document.getElementById("projects-queue-container");
    if (!container) return;
    container.innerHTML = "";

    // Update count badges
    const approvedBadge = document.getElementById("proj-approved-badge");
    const pendingBadge = document.getElementById("proj-pending-badge");
    if (approvedBadge) approvedBadge.textContent = `${data.approved_count || 0} Approved`;
    if (pendingBadge) pendingBadge.textContent = `${data.pending_count || 0} Pending Review`;

    if (!data.projects || data.projects.length === 0) {
      container.innerHTML = `<p style="color: var(--text-muted); font-size: 13px;">No project records found. Click 'Ingest GitHub Repos' above to pull your projects.</p>`;
      return;
    }

    data.projects.forEach((proj) => {
      const card = document.createElement("div");
      card.className = "diff-card";
      card.style.padding = "16px";
      card.style.marginBottom = "14px";

      const isApproved = proj.reviewed_by_user;
      const statusBadge = isApproved
        ? `<span class="badge badge-success">✓ Approved for Resumes</span>`
        : `<span class="badge badge-warning">⏳ Pending Human Review</span>`;

      const techChips = (proj.tech_stack || []).map(t => 
        `<span class="chip chip-matched" style="font-size: 11px;">${t}</span>`
      ).join(" ");

      let bulletsList = (proj.draft_bullets || [])
        .map(b => `<li style="margin-bottom: 4px; color: var(--text-body);">${b}</li>`)
        .join("");

      card.innerHTML = `
        <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 8px;">
          <div>
            <span style="font-weight: 700; color: #fff; font-size: 14.5px;">${proj.name}</span>
            ${proj.source_ref ? `<a href="${proj.source_ref}" target="_blank" style="color: var(--accent-cyan); font-size: 12px; margin-left: 8px; text-decoration: none;">View Source ↗</a>` : ""}
          </div>
          ${statusBadge}
        </div>
        ${techChips ? `<div style="display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 10px;">${techChips}</div>` : ""}
        <div style="background: rgba(0, 0, 0, 0.25); padding: 10px 14px; border-radius: var(--radius-sm); font-size: 12.5px;">
          <ul style="padding-left: 18px;">
            ${bulletsList || "<li>No draft bullets extracted yet.</li>"}
          </ul>
        </div>
        <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; align-items: center;">
          <a href="/knowledge_graph.html?project=${proj.id}" target="_blank" class="btn btn-secondary btn-sm" style="text-decoration: none; display: inline-flex; align-items: center; gap: 5px;">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="6" cy="6" r="2"/><circle cx="18" cy="6" r="2"/><circle cx="12" cy="18" r="2"/><path d="M7.5 7.5L10.5 16.5M16.5 7.5L13.5 16.5M8 6h8"/></svg>
            Graph View ↗
          </a>
          ${!isApproved ? `
            <button class="btn btn-success btn-sm" onclick="reviewProjectAction('${proj.id}', true)">
              <svg width="13" height="13" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"/></svg>
              Approve Project
            </button>
          ` : `
            <button class="btn btn-secondary btn-sm" onclick="reviewProjectAction('${proj.id}', false)">
              Revoke Approval
            </button>
          `}
        </div>
      `;
      container.appendChild(card);
    });
  } catch (err) {
    console.error("Failed to load projects:", err);
  }
}

async function reviewProjectAction(projectId, approve) {
  try {
    const res = await fetch("/api/projects/review", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        project_id: projectId,
        approve: approve
      })
    });
    if (res.ok) {
      showToast(approve ? "Project approved for resume inclusion!" : "Approval status updated.");
      loadProjects();
      loadMasterProfile();
    } else {
      showToast("Failed to update project status.", "error");
    }
  } catch (err) {
    showToast(`Error: ${err}`, "error");
  }
}

// ==========================================
// STAGES 2-8: TAILORING STUDIO & DIFF
// ==========================================

async function runGapAnalysis() {
  const jdText = document.getElementById("input-jd-text").value.trim();
  if (!jdText) {
    showToast("Please paste a job description first.", "error");
    return;
  }

  const btn = document.getElementById("btn-analyze-jd");
  btn.textContent = "Analyzing Gaps...";
  btn.disabled = true;

  try {
    const res = await fetch("/api/tailor/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jd_text: jdText })
    });
    const data = await res.json();
    if (res.ok) {
      renderGapResults(data.gap_analysis);
      showToast("Gap analysis complete!");
    } else {
      showToast(data.detail || "Failed to analyze JD.", "error");
    }
  } catch (err) {
    showToast(`Analysis error: ${err}`, "error");
  } finally {
    btn.innerHTML = `<svg width="15" height="15" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"/></svg> Analyze Gaps`;
    btn.disabled = false;
  }
}

function renderGapResults(gap) {
  const panel = document.getElementById("gap-results-panel");
  panel.style.display = "block";

  // Keyword %
  document.getElementById("gap-kw-pct").textContent = `${gap.keyword_coverage_pct}% Keyword Match`;
  document.getElementById("gap-req-pct").textContent = `${gap.must_have_coverage_pct}% Must-Haves Covered`;

  // Matched chips
  const matchedContainer = document.getElementById("matched-keywords-container");
  matchedContainer.innerHTML = "";
  (gap.matched_keywords || []).forEach((kw) => {
    const chip = document.createElement("span");
    chip.className = "chip chip-matched";
    chip.textContent = `✓ ${kw}`;
    matchedContainer.appendChild(chip);
  });

  // Missing chips
  const missingContainer = document.getElementById("missing-keywords-container");
  missingContainer.innerHTML = "";
  (gap.missing_keywords || []).forEach((kw) => {
    const chip = document.createElement("span");
    chip.className = "chip chip-missing";
    chip.textContent = `✗ ${kw}`;
    missingContainer.appendChild(chip);
  });

  // Must haves list
  const mustHavesList = document.getElementById("must-haves-list");
  mustHavesList.innerHTML = "";

  (gap.unmatched_must_haves || []).forEach((req) => {
    const item = document.createElement("div");
    item.style.fontSize = "12.5px";
    item.style.padding = "8px 12px";
    item.style.background = "rgba(244, 63, 94, 0.08)";
    item.style.borderLeft = "3px solid var(--accent-rose)";
    item.style.borderRadius = "0 6px 6px 0";
    item.innerHTML = `<span style="font-weight: 700; color: #fca5a5;">Target Gap:</span> ${req.requirement}`;
    mustHavesList.appendChild(item);
  });

  (gap.matched_must_haves || []).forEach((req) => {
    const item = document.createElement("div");
    item.style.fontSize = "12.5px";
    item.style.padding = "8px 12px";
    item.style.background = "rgba(16, 185, 129, 0.08)";
    item.style.borderLeft = "3px solid var(--accent-emerald)";
    item.style.borderRadius = "0 6px 6px 0";
    item.innerHTML = `<span style="font-weight: 700; color: #6ee7b7;">Covered:</span> ${req.requirement}`;
    mustHavesList.appendChild(item);
  });
}

async function runTailoringPipeline() {
  const jdText = document.getElementById("input-jd-text").value.trim();
  if (!jdText) {
    showToast("Please paste a job description first.", "error");
    return;
  }

  const btn = document.getElementById("btn-tailor-resume");
  btn.textContent = "Analyzing & Ranking Projects...";
  btn.disabled = true;

  try {
    // 1. Run Gap Analysis
    const gapRes = await fetch("/api/tailor/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jd_text: jdText })
    });
    const gapData = await gapRes.json();
    if (gapRes.ok) {
      renderGapResults(gapData.gap_analysis);
    }

    // 2. Run Project Relevance Ranking
    const rankRes = await fetch("/api/projects/rank", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jd_text: jdText })
    });
    const rankData = await rankRes.json();
    if (rankRes.ok) {
      currentRankedProjects = rankData.ranked_projects || [];
      renderRankedProjects(currentRankedProjects, rankData.target_role);
      showToast("Projects ranked! Review & approve projects to include in your resume.");
      document.getElementById("ranked-projects-panel").scrollIntoView({ behavior: "smooth" });
    } else {
      showToast(rankData.detail || "Failed to rank projects.", "error");
    }
  } catch (err) {
    showToast(`Error: ${err}`, "error");
  } finally {
    btn.innerHTML = `<svg width="15" height="15" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z"/></svg> Analyze & Rank Projects`;
    btn.disabled = false;
  }
}

function renderRankedProjects(rankedList, targetRole) {
  const panel = document.getElementById("ranked-projects-panel");
  panel.style.display = "block";

  if (targetRole) {
    document.getElementById("ranked-target-role").textContent = targetRole;
  }

  const container = document.getElementById("ranked-projects-list");
  container.innerHTML = "";

  if (!rankedList || rankedList.length === 0) {
    container.innerHTML = '<p style="color: var(--text-muted);">No projects found in Master Profile.</p>';
    return;
  }

  rankedList.slice(0, 6).forEach((p, idx) => {
    const isChecked = idx < 2; // Pre-select top 2 most relevant projects
    const card = document.createElement("div");
    card.style.background = "rgba(255, 255, 255, 0.02)";
    card.style.border = "1px solid var(--border-subtle)";
    card.style.borderRadius = "var(--radius-md)";
    card.style.padding = "14px 16px";
    card.style.display = "flex";
    card.style.flexDirection = "column";
    card.style.gap = "8px";

    const techChips = (p.matched_keywords || []).map(t => 
      `<span class="chip chip-matched" style="font-size: 11px;">✓ ${t}</span>`
    ).join(" ");

    card.innerHTML = `
      <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 12px;">
        <label style="display: flex; align-items: center; gap: 10px; cursor: pointer; font-weight: 600; color: #fff; font-size: 14px;">
          <input type="checkbox" class="ranked-proj-checkbox" value="${p.project_id}" ${isChecked ? "checked" : ""} style="width: 16px; height: 16px; accent-color: var(--accent-primary);">
          <span>${p.name}</span>
        </label>
        <div style="display: flex; gap: 6px; align-items: center;">
          <span class="badge ${p.score >= 75 ? 'badge-success' : p.score >= 50 ? 'badge-primary' : 'badge-warning'}">${p.score}% Match</span>
          <span class="badge ${p.is_approved ? 'badge-success' : 'badge-warning'}">${p.is_approved ? 'Approved' : 'Pending'}</span>
        </div>
      </div>
      <div style="font-size: 12.5px; color: var(--text-muted); margin-left: 26px;">
        ${p.draft_bullets && p.draft_bullets.length ? p.draft_bullets[0] : ""}
      </div>
      ${techChips ? `<div style="margin-left: 26px; display: flex; flex-wrap: wrap; gap: 4px;">${techChips}</div>` : ""}
    `;
    container.appendChild(card);
  });
}

async function proceedTailoringWithSelectedProjects() {
  const jdText = document.getElementById("input-jd-text").value.trim();
  if (!jdText) {
    showToast("Please paste a job description first.", "error");
    return;
  }

  // Get all checked project IDs
  const checkboxes = document.querySelectorAll(".ranked-proj-checkbox:checked");
  const selectedProjectIds = Array.from(checkboxes).map(cb => cb.value);

  if (selectedProjectIds.length === 0) {
    showToast("Please select at least 1 project for your resume.", "warning");
    return;
  }

  const btn = document.getElementById("btn-proceed-tailor");
  btn.textContent = "Generating Tailored Resume...";
  btn.disabled = true;

  try {
    const res = await fetch("/api/tailor/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jd_text: jdText,
        selected_project_ids: selectedProjectIds
      })
    });
    const data = await res.json();
    if (res.ok) {
      currentTailoredResult = data;
      renderTailoredOutput(data);
      showToast("Tailored resume generated with your approved projects!");
      document.getElementById("tailored-output-panel").scrollIntoView({ behavior: "smooth" });
    } else {
      showToast(data.detail || "Failed to generate tailored resume.", "error");
    }
  } catch (err) {
    showToast(`Error: ${err}`, "error");
  } finally {
    btn.innerHTML = `<svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"/></svg> Approve Selected Projects & Generate Resume`;
    btn.disabled = false;
  }
}

function renderTailoredOutput(data) {
  const panel = document.getElementById("tailored-output-panel");
  panel.style.display = "block";

  // ATS Score Gauge
  const score = data.ats_validation.score || 100;
  document.getElementById("ats-gauge-circle").textContent = score;

  // Grounding Badge
  const groundingBadge = document.getElementById("grounding-badge");
  if (data.grounding_check.passed) {
    groundingBadge.className = "badge badge-success";
    groundingBadge.textContent = "Grounding Check: PASSED (100% Fact-Checked)";
  } else {
    groundingBadge.className = "badge badge-danger";
    groundingBadge.textContent = `Grounding: ${data.grounding_check.unsupported_claims.length} Warnings`;
  }

  // Populate LaTeX Code Viewer
  const latexTextarea = document.getElementById("latex-code-textarea");
  if (latexTextarea && data.latex_code) {
    latexTextarea.value = data.latex_code;
  }

  // Render Diff Cards
  const container = document.getElementById("diff-cards-container");
  container.innerHTML = "";

  (data.bullet_diffs || []).forEach((d, idx) => {
    const card = document.createElement("div");
    card.className = "diff-card";

    const badge = d.is_modified
      ? `<span class="badge badge-primary">Rephrased for JD Alignment</span>`
      : `<span class="badge badge-success">Original Kept</span>`;

    card.innerHTML = `
      <div class="diff-header">
        <span><strong>${d.company}</strong> — ${d.title} (ID: <code style="color: var(--accent-cyan);">${d.source_id}</code>)</span>
        ${badge}
      </div>
      <div class="diff-content">
        <div class="diff-orig">
          <span style="font-size: 11px; text-transform: uppercase; font-weight: 700; display: block; margin-bottom: 2px; color: var(--text-dim);">Original Ground Truth</span>
          ${d.original_text}
        </div>
        <div class="diff-tailored">
          <span style="font-size: 11px; text-transform: uppercase; font-weight: 700; display: block; margin-bottom: 4px; color: #a5b4fc;">Tailored Phrasing (Editable)</span>
          <textarea id="tailored-bullet-input-${idx}" oninput="updateTailoredBulletInMemory(${idx}, this.value)">${d.tailored_text}</textarea>
        </div>
      </div>
    `;
    container.appendChild(card);
  });
}

function updateTailoredBulletInMemory(bulletIdx, newText) {
  if (!currentTailoredResult) return;
  const diffRecord = currentTailoredResult.bullet_diffs[bulletIdx];
  if (!diffRecord) return;

  diffRecord.tailored_text = newText;

  // Sync to tailored_resume structure
  for (const exp of currentTailoredResult.tailored_resume.selected_experience) {
    for (const b of exp.bullets) {
      if (b.source_bullet_id === diffRecord.source_id) {
        b.tailored_text = newText;
      }
    }
  }
}

function copyLatexCode() {
  const latexTextarea = document.getElementById("latex-code-textarea");
  if (!latexTextarea || !latexTextarea.value) {
    showToast("No LaTeX code available. Generate a tailored resume first.", "warning");
    return;
  }
  navigator.clipboard.writeText(latexTextarea.value).then(() => {
    showToast("LaTeX code copied to clipboard! (Ready for Overleaf)");
  }).catch(() => {
    latexTextarea.select();
    document.execCommand("copy");
    showToast("LaTeX code copied to clipboard!");
  });
}

// ==========================================
// STAGE 9 & 10: EXPORT & DOWNLOADS
// ==========================================

async function exportDocuments(format = "all") {
  if (!currentTailoredResult) {
    showToast("No tailored resume ready to export.", "error");
    return;
  }

  showToast("Generating ATS documents & LaTeX code...");

  try {
    const res = await fetch("/api/tailor/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tailored_resume: currentTailoredResult.tailored_resume,
        export_format: format
      })
    });
    const data = await res.json();
    if (res.ok) {
      showToast("Documents generated successfully!");
      if (format === "tex" || format === "all") {
        if (data.tex_url) window.open(data.tex_url, "_blank");
      }
      if (format === "docx" || format === "all") {
        if (data.docx_url) window.open(data.docx_url, "_blank");
      }
      if (format === "pdf" || format === "all") {
        if (data.pdf_url) window.open(data.pdf_url, "_blank");
      }
      loadVersionHistory();
    } else {
      showToast(data.detail || "Export failed.", "error");
    }
  } catch (err) {
    showToast(`Export error: ${err}`, "error");
  }
}

async function loadVersionHistory() {
  try {
    const res = await fetch("/api/versions");
    const data = await res.json();
    const container = document.getElementById("versions-container");
    if (!container) return;
    container.innerHTML = "";

    if (!data.versions || data.versions.length === 0) {
      container.innerHTML = `<p style="color: var(--text-dim); text-align: center; padding: 24px;">No exported application versions yet.</p>`;
      return;
    }

    data.versions.forEach((v) => {
      const docxName = v.docx_path ? v.docx_path.split("/").pop() : "";
      const pdfName = v.pdf_path ? v.pdf_path.split("/").pop() : "";

      const card = document.createElement("div");
      card.className = "diff-card";
      card.style.padding = "16px";
      card.style.display = "flex";
      card.style.justifyContent = "space-between";
      card.style.alignItems = "center";
      card.style.flexWrap = "wrap";
      card.style.gap = "12px";

      card.innerHTML = `
        <div>
          <span style="font-weight: 700; color: #fff; font-size: 15px;">${v.job_title}</span>
          <span style="color: var(--accent-indigo); font-weight: 600; margin-left: 6px;">@ ${v.company}</span>
          <div style="font-size: 12px; color: var(--text-dim); margin-top: 2px;">Tailored on: ${v.date}</div>
        </div>
        <div style="display: flex; gap: 8px; align-items: center;">
          <span class="badge badge-primary">${v.keyword_coverage_pct}% Match</span>
          <span class="badge badge-success">${v.ats_score}/100 ATS</span>
          ${docxName ? `<a class="btn btn-secondary btn-sm" href="/api/download/${docxName}" download>DOCX</a>` : ""}
          ${pdfName ? `<a class="btn btn-secondary btn-sm" href="/api/download/${pdfName}" download>PDF</a>` : ""}
        </div>
      `;
      container.appendChild(card);
    });
  } catch (err) {
    console.error("Failed to load version history:", err);
  }
}

// ==========================================
// FR-10: COVER LETTER PIPELINE
// ==========================================

async function runCoverLetterPipeline() {
  const jdText = document.getElementById("cl-input-jd-text").value.trim() || document.getElementById("input-jd-text")?.value.trim();
  if (!jdText) {
    showToast("Please paste a target Job Description first.", "error");
    return;
  }

  const btn = document.getElementById("btn-generate-cl");
  btn.textContent = "Generating Cover Letter...";
  btn.disabled = true;

  try {
    const res = await fetch("/api/cover-letter/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jd_text: jdText })
    });
    const data = await res.json();
    if (res.ok) {
      renderCoverLetter(data.cover_letter);
      showToast("Grounded cover letter generated successfully!");
      document.getElementById("cl-output-panel").scrollIntoView({ behavior: "smooth" });
    } else {
      showToast(data.detail || "Failed to generate cover letter.", "error");
    }
  } catch (err) {
    showToast(`Error: ${err}`, "error");
  } finally {
    btn.innerHTML = `<svg width="15" height="15" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" /></svg> Generate Cover Letter`;
    btn.disabled = false;
  }
}

function renderCoverLetter(cl) {
  const panel = document.getElementById("cl-output-panel");
  panel.style.display = "block";

  document.getElementById("cl-target-header").textContent = `${cl.target_job_title} at ${cl.target_company}`;
  document.getElementById("cl-salutation").value = cl.salutation || "Dear Hiring Team,";
  document.getElementById("cl-opening").value = cl.opening_paragraph || "";
  document.getElementById("cl-body-1").value = cl.body_paragraph_1 || "";
  document.getElementById("cl-body-2").value = cl.body_paragraph_2 || "";
  document.getElementById("cl-closing").value = cl.closing_paragraph || "";
}

async function exportCoverLetter(format = "pdf") {
  showToast(`Exporting Cover Letter as ${format.toUpperCase()}...`);
  try {
    const res = await fetch("/api/cover-letter/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cover_letter: {
          job_id_ref: "custom_cl",
          target_company: document.getElementById("cl-target-header").textContent.split(" at ")[1] || "Company",
          target_job_title: document.getElementById("cl-target-header").textContent.split(" at ")[0] || "Role",
          generated_at: new Date().toISOString().split("T")[0],
          recipient_title: "Hiring Team",
          salutation: document.getElementById("cl-salutation").value,
          opening_paragraph: document.getElementById("cl-opening").value,
          body_paragraph_1: document.getElementById("cl-body-1").value,
          body_paragraph_2: document.getElementById("cl-body-2").value,
          closing_paragraph: document.getElementById("cl-closing").value,
          sign_off: "Sincerely,\nPratham Shah"
        },
        format: format
      })
    });
    const data = await res.json();
    if (res.ok) {
      showToast(`Cover Letter exported!`);
      if (data.download_url) window.open(data.download_url, "_blank");
    } else {
      showToast(data.detail || "Export failed.", "error");
    }
  } catch (err) {
    showToast(`Export error: ${err}`, "error");
  }
}
