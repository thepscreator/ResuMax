/* =========================================================
   Knowledge Graph — D3.js Force-Directed Visualization
   Features: Decluttered Physics, Specific Project Subgraphs,
   View Modes, Live Filters & Interactive Detail Drawer
   ========================================================= */

// ---- State ----
let graphData = { nodes: [], links: [] };
let simulation = null;
let svgGroup = null;
let zoomBehavior = null;
let activeFilters = {
  source: 'all',
  review: 'all',
  search: '',
  timelineCutoff: null,
  declutterMinor: false,
  focusedProjectId: null,
  viewMode: 'all' // 'all' | 'clustered' | 'focus'
};
let selectedNode = null;
let allDates = [];
let width, height;

// ---- Node sizing ----
const NODE_RADIUS = { project: 24, technology: 14, experience: 18 };
const SOURCE_COLORS = {
  github: '#06b6d4',
  local: '#f59e0b',
  manual: '#10b981',
  portfolio: '#818cf8'
};
const SOURCE_ICONS = {
  github: '⟐',
  local: '◉',
  manual: '✦',
  portfolio: '◎'
};

// =========================================================
// DATA LOADING & TRANSFORMATION
// =========================================================

async function loadData() {
  try {
    const res = await fetch('/api/knowledge-graph');
    if (res.ok) {
      const data = await res.json();
      return data;
    }
  } catch (_) { /* fallback below */ }

  try {
    const res = await fetch('/api/profile');
    if (res.ok) {
      const data = await res.json();
      return transformProfileToGraph(data.profile);
    }
  } catch (_) { /* final fallback */ }

  return { nodes: [], links: [], stats: {} };
}

function transformProfileToGraph(profile) {
  const nodes = [];
  const links = [];
  const techMap = new Map();
  const projects = profile.projects || [];

  // 1. Create project nodes
  projects.forEach(proj => {
    nodes.push({
      id: proj.id,
      type: 'project',
      name: proj.name || proj.id,
      source: proj.source || 'manual',
      source_ref: proj.source_ref || '',
      description: (proj.description_raw || '').slice(0, 300),
      tech_stack: proj.tech_stack || [],
      draft_bullets: proj.draft_bullets || [],
      start_date: proj.start_date || null,
      end_date: proj.end_date || null,
      last_active_date: proj.last_active_date || null,
      visibility: proj.visibility || 'public',
      links_data: proj.links || {},
      reviewed: proj.reviewed_by_user || false,
      review_flags: proj.review_flags || []
    });
  });

  // 2. Create technology nodes + links
  projects.forEach(proj => {
    (proj.tech_stack || []).forEach(tech => {
      const techId = 'tech_' + tech.toLowerCase().replace(/[^a-z0-9]/g, '_');
      if (!techMap.has(tech)) {
        techMap.set(tech, { id: techId, count: 0 });
        nodes.push({
          id: techId,
          type: 'technology',
          name: tech,
          count: 0
        });
      }
      techMap.get(tech).count++;
      const techNode = nodes.find(n => n.id === techId);
      if (techNode) techNode.count = techMap.get(tech).count;

      links.push({
        source: proj.id,
        target: techId,
        type: 'uses'
      });
    });
  });

  // 3. Create work experience nodes + links
  const experiences = profile.work_experience || [];
  experiences.forEach(exp => {
    const expId = 'exp_' + (exp.id || exp.company.toLowerCase().replace(/[^a-z0-9]/g, '_'));
    nodes.push({
      id: expId,
      type: 'experience',
      name: exp.company || 'Unknown',
      title: exp.title || '',
      start_date: exp.start_date || null,
      end_date: exp.end_date || null,
      is_current: exp.is_current || false,
      skills: (exp.bullets || []).flatMap(b => b.skills_tags || [])
    });

    const expSkills = new Set((exp.bullets || []).flatMap(b => b.skills_tags || []).map(s => s.toLowerCase()));
    
    // Link experience to the technologies it utilized (Experience -> Technology)
    expSkills.forEach(skill => {
      for (const [techName] of techMap.entries()) {
        const tn = techName.toLowerCase();
        if (skill === tn || (skill.length > 3 && tn.includes(skill)) || (tn.length > 3 && skill.includes(tn))) {
          const techId = 'tech_' + techName.toLowerCase().replace(/[^a-z0-9]/g, '_');
          links.push({
            source: expId,
            target: techId,
            type: 'uses'
          });
          break;
        }
      }
    });

    // Only link project directly to experience if genuinely affiliated (e.g. mentions company)
    const expCompanyToken = (exp.company || '').toLowerCase().split(' ')[0];
    if (expCompanyToken && expCompanyToken.length >= 4) {
      projects.forEach(proj => {
        const projText = (proj.name + ' ' + (proj.description || '')).toLowerCase();
        if (projText.includes(expCompanyToken)) {
          links.push({
            source: proj.id,
            target: expId,
            type: 'affiliated_with'
          });
        }
      });
    }
  });

  const techCounts = Array.from(techMap.entries())
    .map(([name, data]) => [name, data.count])
    .sort((a, b) => b[1] - a[1]);

  const projectDates = projects
    .map(p => p.start_date || p.last_active_date)
    .filter(Boolean)
    .sort();

  return {
    nodes,
    links,
    stats: {
      total_projects: projects.length,
      total_technologies: techMap.size,
      top_tech: techCounts.slice(0, 10),
      date_range: projectDates.length ? [projectDates[0], projectDates[projectDates.length - 1]] : ['2024-01', '2026-08'],
      reviewed_count: projects.filter(p => p.reviewed_by_user).length,
      pending_count: projects.filter(p => !p.reviewed_by_user).length,
      source_counts: {
        github: projects.filter(p => p.source === 'github').length,
        local: projects.filter(p => p.source === 'local').length,
        manual: projects.filter(p => p.source === 'manual').length
      }
    }
  };
}

// =========================================================
// PARTICLE BACKGROUND
// =========================================================

function initParticles() {
  const canvas = document.getElementById('particle-canvas');
  const ctx = canvas.getContext('2d');
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;

  const particles = [];
  const PARTICLE_COUNT = 45;

  for (let i = 0; i < PARTICLE_COUNT; i++) {
    particles.push({
      x: Math.random() * canvas.width,
      y: Math.random() * canvas.height,
      vx: (Math.random() - 0.5) * 0.25,
      vy: (Math.random() - 0.5) * 0.25,
      r: Math.random() * 1.5 + 0.5,
      alpha: Math.random() * 0.25 + 0.1
    });
  }

  function animate() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    particles.forEach(p => {
      p.x += p.vx;
      p.y += p.vy;
      if (p.x < 0) p.x = canvas.width;
      if (p.x > canvas.width) p.x = 0;
      if (p.y < 0) p.y = canvas.height;
      if (p.y > canvas.height) p.y = 0;

      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(99, 102, 241, ${p.alpha})`;
      ctx.fill();
    });

    for (let i = 0; i < particles.length; i++) {
      for (let j = i + 1; j < particles.length; j++) {
        const dx = particles[i].x - particles[j].x;
        const dy = particles[i].y - particles[j].y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < 140) {
          ctx.beginPath();
          ctx.moveTo(particles[i].x, particles[i].y);
          ctx.lineTo(particles[j].x, particles[j].y);
          ctx.strokeStyle = `rgba(99, 102, 241, ${0.03 * (1 - dist / 140)})`;
          ctx.lineWidth = 0.5;
          ctx.stroke();
        }
      }
    }
    requestAnimationFrame(animate);
  }
  animate();

  window.addEventListener('resize', () => {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  });
}

// =========================================================
// GRAPH INITIALIZATION & DECLUTTERED FORCES
// =========================================================

function initGraph(data) {
  graphData = data;
  width = window.innerWidth;
  height = window.innerHeight;

  const svg = d3.select('#graph-canvas')
    .attr('width', width)
    .attr('height', height);

  zoomBehavior = d3.zoom()
    .scaleExtent([0.15, 4])
    .on('zoom', (event) => {
      svgGroup.attr('transform', event.transform);
    });

  svg.call(zoomBehavior);

  svgGroup = svg.append('g').attr('class', 'graph-group');

  allDates = data.nodes
    .filter(n => n.type === 'project')
    .map(n => n.start_date || n.last_active_date)
    .filter(Boolean)
    .sort();

  if (allDates.length > 1) {
    document.getElementById('timeline-start').textContent = allDates[0].slice(0, 7);
  }

  // Populate project selector dropdown
  populateProjectSelector(data.nodes);

  // Setup spacious, decluttered physics
  createSimulation();

  renderGraph();

  // Check URL query parameters for deep linking e.g. ?project=proj_stream_vault
  const urlParams = new URLSearchParams(window.location.search);
  const targetProjId = urlParams.get('project');
  if (targetProjId) {
    setTimeout(() => {
      focusProject(targetProjId);
    }, 400);
  } else {
    setTimeout(() => {
      zoomToFit();
    }, 1000);
  }
}

function createSimulation() {
  if (simulation) simulation.stop();

  const isFocusMode = Boolean(activeFilters.focusedProjectId);
  const isClustered = activeFilters.viewMode === 'clustered';

  // Decluttered, breathable force settings
  const linkDist = isFocusMode ? 140 : (isClustered ? 120 : 160);
  const chargeStr = isFocusMode ? -350 : (isClustered ? -450 : -320);

  simulation = d3.forceSimulation(graphData.nodes)
    .force('link', d3.forceLink(graphData.links).id(d => d.id).distance(d => {
      if (d.type === 'related_to') return linkDist * 1.3;
      if (d.type === 'sister') return linkDist * 1.5;
      return linkDist;
    }).strength(d => {
      if (d.type === 'related_to') return 0.12;
      if (d.type === 'sister') return 0.08;
      return isClustered ? 0.6 : 0.35;
    }))
    .force('charge', d3.forceManyBody().strength(d => {
      if (d.id === activeFilters.focusedProjectId) return -700;
      if (d.type === 'technology') return isClustered ? -600 : -200;
      if (d.type === 'experience') return -300;
      return chargeStr;
    }))
    .force('center', d3.forceCenter(width / 2, height / 2))
    .force('collision', d3.forceCollide().radius(d => {
      return (NODE_RADIUS[d.type] || 16) + (isFocusMode ? 24 : 16);
    }))
    .force('x', d3.forceX(width / 2).strength(isFocusMode ? 0.08 : 0.03))
    .force('y', d3.forceY(height / 2).strength(isFocusMode ? 0.08 : 0.03))
    .alphaDecay(0.025);

  simulation.on('tick', () => {
    svgGroup.selectAll('.graph-link')
      .attr('x1', d => d.source.x)
      .attr('y1', d => d.source.y)
      .attr('x2', d => d.target.x)
      .attr('y2', d => d.target.y);

    svgGroup.selectAll('.graph-node')
      .attr('transform', d => `translate(${d.x}, ${d.y})`);
  });
}

function populateProjectSelector(nodes) {
  const selector = document.getElementById('project-selector');
  if (!selector) return;

  const projectNodes = nodes
    .filter(n => n.type === 'project')
    .sort((a, b) => cleanProjectName(a.name).localeCompare(cleanProjectName(b.name)));

  let html = `<option value="all">🌐 All Projects Overview (${projectNodes.length})</option>`;
  projectNodes.forEach(p => {
    const srcIcon = p.source === 'github' ? '⟐' : (p.source === 'local' ? '◉' : '✦');
    html += `<option value="${p.id}">${srcIcon} ${cleanProjectName(p.name)}</option>`;
  });
  selector.innerHTML = html;
}

// =========================================================
// RENDER GRAPH ELEMENTS
// =========================================================

function renderGraph() {
  svgGroup.selectAll('*').remove();

  const visibleNodes = getVisibleNodes();
  const visibleNodeIds = new Set(visibleNodes.map(n => n.id));

  // Compute links for visible nodes
  let visibleLinks = graphData.links.filter(l => {
    const srcId = typeof l.source === 'object' ? l.source.id : l.source;
    const tgtId = typeof l.target === 'object' ? l.target.id : l.target;
    return visibleNodeIds.has(srcId) && visibleNodeIds.has(tgtId);
  });

  // If in Specific Project Focus mode, also add sister links between related projects
  if (activeFilters.focusedProjectId) {
    const sisterLinks = computeSisterLinks(activeFilters.focusedProjectId, visibleNodeIds);
    visibleLinks = [...visibleLinks, ...sisterLinks];
  }

  // Render links
  const linkGroup = svgGroup.append('g').attr('class', 'links-group');
  linkGroup.selectAll('line')
    .data(visibleLinks)
    .join('line')
    .attr('class', d => `graph-link link-${d.type}`)
    .attr('stroke', d => {
      if (d.type === 'sister') return 'rgba(99,102,241,0.25)';
      if (d.type === 'related_to') return 'rgba(244,63,94,0.15)';
      return 'rgba(148,163,184,0.1)';
    })
    .attr('stroke-width', d => d.type === 'sister' ? 1.2 : (d.type === 'related_to' ? 1 : 1.2))
    .attr('stroke-dasharray', d => (d.type === 'sister' || d.type === 'related_to') ? '4,4' : 'none');

  // Render nodes
  const nodeGroup = svgGroup.append('g').attr('class', 'nodes-group');
  const nodeGs = nodeGroup.selectAll('g')
    .data(visibleNodes, d => d.id)
    .join('g')
    .attr('class', d => `graph-node node-${d.type} ${d.id === activeFilters.focusedProjectId ? 'node-focused' : ''}`)
    .call(drag(simulation))
    .on('mouseover', handleNodeHover)
    .on('mouseout', handleNodeOut)
    .on('click', handleNodeClick);

  // -- Project nodes --
  nodeGs.filter(d => d.type === 'project')
    .each(function(d) {
      const g = d3.select(this);
      const color = SOURCE_COLORS[d.source] || '#6366f1';
      const isFocused = d.id === activeFilters.focusedProjectId;
      const r = isFocused ? NODE_RADIUS.project + 6 : NODE_RADIUS.project;

      if (isFocused) {
        // Pulsing outer focus ring
        g.append('circle')
          .attr('r', r + 10)
          .attr('class', 'node-focused-ring');
      }

      // Outer glow ring
      g.append('circle')
        .attr('r', r + 4)
        .attr('fill', 'none')
        .attr('stroke', color)
        .attr('stroke-width', isFocused ? 1.5 : 0.6)
        .attr('stroke-opacity', isFocused ? 0.5 : 0.2)
        .attr('class', 'node-glow-ring');

      // Main circle
      g.append('circle')
        .attr('r', r)
        .attr('class', 'node-project-circle')
        .attr('stroke', color)
        .attr('stroke-width', isFocused ? 3 : 2)
        .attr('fill', `${color}18`);

      // Icon
      g.append('text')
        .attr('class', 'node-icon')
        .attr('dy', '0.35em')
        .attr('fill', color)
        .attr('font-size', isFocused ? '18px' : '14px')
        .text(SOURCE_ICONS[d.source] || '◉');

      // Label
      g.append('text')
        .attr('class', 'node-label')
        .attr('dy', r + 15)
        .attr('font-size', isFocused ? '12px' : '10.5px')
        .attr('font-weight', isFocused ? '700' : '500')
        .attr('fill', isFocused ? '#ffffff' : 'var(--text-muted)')
        .text(truncate(cleanProjectName(d.name), isFocused ? 26 : 18));

      // Review indicator
      if (d.reviewed) {
        g.append('circle')
          .attr('cx', r - 4).attr('cy', -(r - 4))
          .attr('r', 5)
          .attr('class', 'node-count-bg')
          .attr('fill', '#10b981')
          .attr('stroke', '#06090e')
          .attr('stroke-width', 1.5);
        g.append('text')
          .attr('x', r - 4).attr('y', -(r - 4))
          .attr('class', 'node-count-badge')
          .attr('dy', '0.35em')
          .text('✓');
      }
    });

  // -- Technology nodes --
  nodeGs.filter(d => d.type === 'technology')
    .each(function(d) {
      const g = d3.select(this);
      const r = NODE_RADIUS.technology;
      const scaledR = r + Math.min(d.count || 0, 10) * 0.7;

      const hex = hexagonPath(scaledR);
      g.append('path')
        .attr('d', hex)
        .attr('class', 'node-tech-shape');

      g.append('text')
        .attr('class', 'node-label node-label-tech')
        .attr('dy', '0.35em')
        .text(truncate(d.name, 12));

      if (d.count > 1) {
        g.append('circle')
          .attr('cx', scaledR - 2).attr('cy', -(scaledR - 2))
          .attr('r', 7)
          .attr('class', 'node-count-bg');
        g.append('text')
          .attr('x', scaledR - 2).attr('y', -(scaledR - 2))
          .attr('class', 'node-count-badge')
          .attr('dy', '0.35em')
          .text(d.count);
      }
    });

  // -- Experience nodes --
  nodeGs.filter(d => d.type === 'experience')
    .each(function(d) {
      const g = d3.select(this);
      const w = Math.max(65, d.name.length * 6.5 + 20);
      const h = 30;

      g.append('rect')
        .attr('class', 'node-exp-rect')
        .attr('x', -w/2).attr('y', -h/2)
        .attr('width', w).attr('height', h);

      g.append('text')
        .attr('class', 'node-label node-label-exp')
        .attr('dy', '0.35em')
        .text(truncate(d.name, 16));
    });

  simulation.nodes(visibleNodes);
  simulation.force('link').links(visibleLinks);
  simulation.alpha(0.7).restart();
}

function computeSisterLinks(focusProjId, visibleNodeIds) {
  const focusProj = graphData.nodes.find(n => n.id === focusProjId);
  if (!focusProj || !focusProj.tech_stack) return [];

  const focusTechSet = new Set(focusProj.tech_stack.map(t => t.toLowerCase()));
  const sisterLinks = [];

  graphData.nodes.forEach(otherProj => {
    if (otherProj.type !== 'project' || otherProj.id === focusProjId) return;
    if (!visibleNodeIds.has(otherProj.id)) return;

    const otherTech = otherProj.tech_stack || [];
    let overlap = 0;
    otherTech.forEach(t => { if (focusTechSet.has(t.toLowerCase())) overlap++; });

    if (overlap >= 2) {
      sisterLinks.push({
        source: focusProjId,
        target: otherProj.id,
        type: 'sister'
      });
    }
  });

  return sisterLinks;
}

// =========================================================
// FILTERING & FOCUS LOGIC
// =========================================================

function getVisibleNodes() {
  const focusedId = activeFilters.focusedProjectId;

  // 1. If SPECIFIC PROJECT FOCUS MODE is active:
  if (focusedId) {
    const focusProj = graphData.nodes.find(n => n.id === focusedId);
    if (!focusProj) return graphData.nodes;

    const visibleNodeIds = new Set([focusedId]);
    const focusTechs = new Set((focusProj.tech_stack || []).map(t => t.toLowerCase()));

    // 1st degree: Connected tech nodes and experience nodes
    graphData.links.forEach(l => {
      const srcId = typeof l.source === 'object' ? l.source.id : l.source;
      const tgtId = typeof l.target === 'object' ? l.target.id : l.target;
      if (srcId === focusedId) visibleNodeIds.add(tgtId);
      if (tgtId === focusedId) visibleNodeIds.add(srcId);
    });

    // 2nd degree: Sister projects sharing 2+ technologies
    graphData.nodes.forEach(p => {
      if (p.type === 'project' && p.id !== focusedId) {
        let overlap = 0;
        (p.tech_stack || []).forEach(t => {
          if (focusTechs.has(t.toLowerCase())) overlap++;
        });
        if (overlap >= 2) {
          visibleNodeIds.add(p.id);
        }
      }
    });

    return graphData.nodes.filter(n => visibleNodeIds.has(n.id));
  }

  // 2. GENERAL OVERVIEW MODE:
  return graphData.nodes.filter(n => {
    // Legend toggle
    const legendPill = document.querySelector(`.legend-pill[data-legend="${n.type}"]`);
    if (legendPill && !legendPill.classList.contains('active')) return false;

    if (n.type === 'project') {
      // Source filter
      if (activeFilters.source !== 'all' && n.source !== activeFilters.source) return false;

      // Review filter
      if (activeFilters.review === 'reviewed' && !n.reviewed) return false;
      if (activeFilters.review === 'pending' && n.reviewed) return false;

      // Timeline filter
      if (activeFilters.timelineCutoff) {
        const projDate = n.start_date || n.last_active_date;
        if (projDate && projDate > activeFilters.timelineCutoff) return false;
      }

      // Search
      if (activeFilters.search) {
        const q = activeFilters.search.toLowerCase();
        const nameMatch = (n.name || '').toLowerCase().includes(q);
        const techMatch = (n.tech_stack || []).some(t => t.toLowerCase().includes(q));
        const descMatch = (n.description || '').toLowerCase().includes(q);
        if (!nameMatch && !techMatch && !descMatch) return false;
      }
    } else if (n.type === 'technology') {
      // Declutter filter: Hide single-use 1-off technologies when declutter is ON
      if (activeFilters.declutterMinor && (n.count || 0) <= 1) {
        return false;
      }

      // Check if connected to any visible project
      const visibleProjects = graphData.nodes.filter(p => {
        if (p.type !== 'project') return false;
        if (activeFilters.source !== 'all' && p.source !== activeFilters.source) return false;
        if (activeFilters.review === 'reviewed' && !p.reviewed) return false;
        if (activeFilters.review === 'pending' && p.reviewed) return false;
        if (activeFilters.timelineCutoff) {
          const pd = p.start_date || p.last_active_date;
          if (pd && pd > activeFilters.timelineCutoff) return false;
        }
        if (activeFilters.search) {
          const q = activeFilters.search.toLowerCase();
          const nm = (p.name || '').toLowerCase().includes(q);
          const tm = (p.tech_stack || []).some(t => t.toLowerCase().includes(q));
          if (!nm && !tm) return false;
        }
        return true;
      });
      const vpIds = new Set(visibleProjects.map(p => p.id));
      const hasConnection = graphData.links.some(l => {
        const srcId = typeof l.source === 'object' ? l.source.id : l.source;
        const tgtId = typeof l.target === 'object' ? l.target.id : l.target;
        return (tgtId === n.id && vpIds.has(srcId)) || (srcId === n.id && vpIds.has(tgtId));
      });
      if (!hasConnection) return false;

      if (activeFilters.search) {
        const q = activeFilters.search.toLowerCase();
        if (!(n.name || '').toLowerCase().includes(q)) {
          if (!hasConnection) return false;
        }
      }
    }

    return true;
  });
}

// =========================================================
// SPECIFIC PROJECT SELECTION & VIEW MODES
// =========================================================

function handleProjectSelect(projectId) {
  if (!projectId || projectId === 'all') {
    clearProjectFocus();
  } else {
    focusProject(projectId);
  }
}

function focusProject(projectId) {
  const proj = graphData.nodes.find(n => n.id === projectId);
  if (!proj) return;

  activeFilters.focusedProjectId = projectId;
  activeFilters.viewMode = 'focus';

  // Update dropdown value
  const selector = document.getElementById('project-selector');
  if (selector) selector.value = projectId;

  // Show focus banner
  const banner = document.getElementById('focus-banner');
  const bannerName = document.getElementById('focus-banner-name');
  if (banner && bannerName) {
    bannerName.textContent = cleanProjectName(proj.name);
    banner.classList.add('active');
  }

  // Update view mode buttons
  document.querySelectorAll('.view-mode-btn').forEach(b => b.classList.remove('active'));
  const focusBtn = document.getElementById('btn-mode-focus');
  if (focusBtn) {
    focusBtn.style.display = 'inline-flex';
    focusBtn.classList.add('active');
  }

  // Re-run simulation with focused forces
  createSimulation();
  renderGraph();

  // Open detail panel for this project
  selectedNode = proj;
  showDetailPanel(proj);
  highlightConnected(proj);

  // Center and zoom smoothly
  setTimeout(() => {
    zoomToFit();
  }, 400);
}

function clearProjectFocus() {
  activeFilters.focusedProjectId = null;
  activeFilters.viewMode = 'all';

  const selector = document.getElementById('project-selector');
  if (selector) selector.value = 'all';

  const banner = document.getElementById('focus-banner');
  if (banner) banner.classList.remove('active');

  document.querySelectorAll('.view-mode-btn').forEach(b => b.classList.remove('active'));
  const allBtn = document.getElementById('btn-mode-all');
  if (allBtn) allBtn.classList.add('active');

  const focusBtn = document.getElementById('btn-mode-focus');
  if (focusBtn) focusBtn.style.display = 'none';

  createSimulation();
  renderGraph();
  clearHighlights();
  closeDetailPanel();

  setTimeout(() => {
    zoomToFit();
  }, 500);
}

function setViewMode(mode) {
  activeFilters.viewMode = mode;
  document.querySelectorAll('.view-mode-btn').forEach(b => b.classList.remove('active'));

  if (mode === 'all') {
    activeFilters.focusedProjectId = null;
    document.getElementById('btn-mode-all').classList.add('active');
    const banner = document.getElementById('focus-banner');
    if (banner) banner.classList.remove('active');
    const selector = document.getElementById('project-selector');
    if (selector) selector.value = 'all';
  } else if (mode === 'clustered') {
    activeFilters.focusedProjectId = null;
    document.getElementById('btn-mode-clustered').classList.add('active');
  }

  createSimulation();
  renderGraph();
  setTimeout(() => {
    zoomToFit();
  }, 500);
}

function toggleDeclutter(enable) {
  activeFilters.declutterMinor = enable;
  document.getElementById('chip-declutter-off').classList.toggle('active', !enable);
  document.getElementById('chip-declutter-on').classList.toggle('active', enable);

  renderGraph();
  setTimeout(() => {
    zoomToFit();
  }, 400);
}

function toggleSidebar() {
  const sidebar = document.getElementById('sidebar');
  if (sidebar) {
    sidebar.classList.toggle('collapsed');
  }
}

// =========================================================
// INTERACTION HANDLERS
// =========================================================

function handleNodeHover(event, d) {
  const tooltip = document.getElementById('tooltip');
  document.getElementById('tooltip-title').textContent = cleanProjectName(d.name);

  if (d.type === 'project') {
    document.getElementById('tooltip-subtitle').textContent =
      `${d.source.toUpperCase()} • ${d.reviewed ? 'Reviewed' : 'Pending'}`;
    const techHtml = (d.tech_stack || []).slice(0, 6)
      .map(t => `<span class="tooltip-tech-chip">${t}</span>`).join('');
    document.getElementById('tooltip-tech').innerHTML = techHtml;
  } else if (d.type === 'technology') {
    document.getElementById('tooltip-subtitle').textContent = `Used in ${d.count} project${d.count !== 1 ? 's' : ''}`;
    document.getElementById('tooltip-tech').innerHTML = '';
  } else if (d.type === 'experience') {
    document.getElementById('tooltip-subtitle').textContent = d.title || d.name;
    document.getElementById('tooltip-tech').innerHTML = '';
  }

  tooltip.style.left = (event.pageX + 14) + 'px';
  tooltip.style.top = (event.pageY - 10) + 'px';
  tooltip.classList.add('visible');

  highlightConnected(d);
}

function handleNodeOut() {
  document.getElementById('tooltip').classList.remove('visible');
  if (!selectedNode && !activeFilters.focusedProjectId) {
    clearHighlights();
  }
}

function handleNodeClick(event, d) {
  event.stopPropagation();
  selectedNode = d;

  if (d.type === 'project') {
    // If clicked a project while in overview, ask to focus or just view
    showDetailPanel(d);
    highlightConnected(d);
  } else {
    showDetailPanel(d);
    highlightConnected(d);
  }
}

function highlightConnected(d) {
  const connectedIds = new Set([d.id]);
  graphData.links.forEach(l => {
    const srcId = typeof l.source === 'object' ? l.source.id : l.source;
    const tgtId = typeof l.target === 'object' ? l.target.id : l.target;
    if (srcId === d.id) connectedIds.add(tgtId);
    if (tgtId === d.id) connectedIds.add(srcId);
  });

  svgGroup.selectAll('.graph-node')
    .classed('dimmed', n => !connectedIds.has(n.id))
    .classed('highlighted', n => connectedIds.has(n.id));

  svgGroup.selectAll('.graph-link')
    .classed('dimmed', l => {
      const srcId = typeof l.source === 'object' ? l.source.id : l.source;
      const tgtId = typeof l.target === 'object' ? l.target.id : l.target;
      return srcId !== d.id && tgtId !== d.id;
    })
    .classed('highlighted', l => {
      const srcId = typeof l.source === 'object' ? l.source.id : l.source;
      const tgtId = typeof l.target === 'object' ? l.target.id : l.target;
      return srcId === d.id || tgtId === d.id;
    });
}

function clearHighlights() {
  if (selectedNode || activeFilters.focusedProjectId) return;
  svgGroup.selectAll('.graph-node').classed('dimmed', false).classed('highlighted', false);
  svgGroup.selectAll('.graph-link').classed('dimmed', false).classed('highlighted', false);
}

// =========================================================
// DETAIL PANEL
// =========================================================

function showDetailPanel(d) {
  const panel = document.getElementById('detail-panel');
  document.getElementById('detail-name').textContent = cleanProjectName(d.name);

  // Badges
  const badgesHtml = [];
  if (d.type === 'project') {
    badgesHtml.push(`<span class="detail-badge source-${d.source}">${d.source}</span>`);
    badgesHtml.push(`<span class="detail-badge ${d.reviewed ? 'reviewed' : 'pending'}">${d.reviewed ? '✓ Reviewed' : '⏳ Pending'}</span>`);
    if (d.visibility) badgesHtml.push(`<span class="detail-badge source-manual">${d.visibility}</span>`);
  } else if (d.type === 'technology') {
    badgesHtml.push(`<span class="detail-badge source-manual">Technology</span>`);
    badgesHtml.push(`<span class="detail-badge source-github">${d.count} project${d.count !== 1 ? 's' : ''}</span>`);
  } else if (d.type === 'experience') {
    badgesHtml.push(`<span class="detail-badge source-manual">Work Experience</span>`);
    if (d.is_current) badgesHtml.push(`<span class="detail-badge reviewed">Current</span>`);
  }
  document.getElementById('detail-badges').innerHTML = badgesHtml.join('');

  // Tech chips
  const techSection = document.getElementById('detail-tech-section');
  if (d.type === 'project' && d.tech_stack && d.tech_stack.length) {
    techSection.style.display = '';
    document.getElementById('detail-tech-chips').innerHTML =
      d.tech_stack.map(t => `<span class="detail-tech-chip">${t}</span>`).join('');
  } else if (d.type === 'experience' && d.skills && d.skills.length) {
    techSection.style.display = '';
    const uniqueSkills = [...new Set(d.skills)];
    document.getElementById('detail-tech-chips').innerHTML =
      uniqueSkills.slice(0, 12).map(t => `<span class="detail-tech-chip">${t}</span>`).join('');
  } else {
    techSection.style.display = 'none';
  }

  // Description
  const descSection = document.getElementById('detail-desc-section');
  if (d.description) {
    descSection.style.display = '';
    let desc = d.description.replace(/^#.*$/gm, '').replace(/[*_`]/g, '').trim();
    if (desc.length > 250) desc = desc.slice(0, 250) + '…';
    document.getElementById('detail-description').textContent = desc;
  } else if (d.type === 'experience' && d.title) {
    descSection.style.display = '';
    document.getElementById('detail-description').textContent = d.title;
  } else {
    descSection.style.display = 'none';
  }

  // Bullets
  const bulletsSection = document.getElementById('detail-bullets-section');
  if (d.draft_bullets && d.draft_bullets.length && d.draft_bullets[0] !== 'Engineered modular scraper pipeline with automated deduplication across GitHub API and local filesystem repositories.') {
    bulletsSection.style.display = '';
    document.getElementById('detail-bullets').innerHTML =
      d.draft_bullets.map(b => `<li>${b}</li>`).join('');
  } else {
    bulletsSection.style.display = 'none';
  }

  // Dates
  const datesSection = document.getElementById('detail-dates-section');
  if (d.start_date || d.last_active_date || d.end_date) {
    datesSection.style.display = '';
    const parts = [];
    if (d.start_date) parts.push(`<strong>Started:</strong> ${d.start_date}`);
    if (d.last_active_date) parts.push(`<strong>Last Active:</strong> ${d.last_active_date}`);
    if (d.end_date) parts.push(`<strong>Ended:</strong> ${d.end_date}`);
    if (d.is_current) parts.push(`<strong>Status:</strong> Current`);
    document.getElementById('detail-dates').innerHTML = parts.join(' &nbsp;·&nbsp; ');
  } else {
    datesSection.style.display = 'none';
  }

  // Link & Focus Actions
  const linkSection = document.getElementById('detail-link-section');
  const repoUrl = d.source_ref || (d.links_data && (d.links_data.repo || d.links_data.github));
  
  let actionHtml = '';
  if (d.type === 'project') {
    if (activeFilters.focusedProjectId !== d.id) {
      actionHtml += `<button class="detail-focus-btn" onclick="focusProject('${d.id}')">
        <span>🎯 Focus on this Project in Graph</span>
      </button>`;
    } else {
      actionHtml += `<button class="detail-focus-btn" style="background: rgba(255,255,255,0.08); border: 1px solid var(--border-card);" onclick="clearProjectFocus()">
        <span>✕ Show Full Graph Overview</span>
      </button>`;
    }
  }

  if (repoUrl && repoUrl.startsWith('http')) {
    actionHtml += `<a class="detail-link" style="margin-top: 8px; width: 100%; justify-content: center;" href="${repoUrl}" target="_blank" rel="noopener">
      <svg fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"/></svg>
      Open Repository ↗
    </a>`;
  }

  if (actionHtml) {
    linkSection.style.display = '';
    linkSection.innerHTML = actionHtml;
  } else {
    linkSection.style.display = 'none';
  }

  // Connected nodes
  const connectedSection = document.getElementById('detail-connected-section');
  const connected = getConnectedNodes(d);
  if (connected.length) {
    connectedSection.style.display = '';
    if (d.type === 'technology') {
      document.getElementById('detail-connected-title').textContent = 'Projects Using This';
    } else if (d.type === 'project') {
      document.getElementById('detail-connected-title').textContent = 'Connected Technologies & Relations';
    } else {
      document.getElementById('detail-connected-title').textContent = 'Related Projects';
    }
    document.getElementById('detail-connected-list').innerHTML = connected.map(cn => {
      const color = cn.type === 'project' ? (SOURCE_COLORS[cn.source] || '#6366f1') :
                    cn.type === 'technology' ? '#a855f7' : '#f43f5e';
      return `<div class="detail-connected-item" onclick="focusNode('${cn.id}')">
        <span class="detail-connected-dot" style="background:${color}"></span>
        ${truncate(cleanProjectName(cn.name), 30)}
      </div>`;
    }).join('');
  } else {
    connectedSection.style.display = 'none';
  }

  panel.classList.add('open');
}

function closeDetailPanel() {
  document.getElementById('detail-panel').classList.remove('open');
  selectedNode = null;
  if (!activeFilters.focusedProjectId) {
    clearHighlights();
  }
}

function focusNode(nodeId) {
  const node = graphData.nodes.find(n => n.id === nodeId);
  if (!node) return;
  selectedNode = node;
  showDetailPanel(node);
  highlightConnected(node);

  if (node.x !== undefined && node.y !== undefined) {
    const svg = d3.select('#graph-canvas');
    const t = d3.zoomIdentity.translate(width / 2 - node.x, height / 2 - node.y);
    svg.transition().duration(600).call(zoomBehavior.transform, t);
  }
}

function getConnectedNodes(d) {
  const connected = [];
  const seenIds = new Set();
  graphData.links.forEach(l => {
    const srcId = typeof l.source === 'object' ? l.source.id : l.source;
    const tgtId = typeof l.target === 'object' ? l.target.id : l.target;
    let otherId = null;
    if (srcId === d.id) otherId = tgtId;
    if (tgtId === d.id) otherId = srcId;
    if (otherId && !seenIds.has(otherId)) {
      seenIds.add(otherId);
      const node = graphData.nodes.find(n => n.id === otherId);
      if (node) connected.push(node);
    }
  });
  return connected;
}

// =========================================================
// FILTER TOGGLES
// =========================================================

function toggleSourceFilter(chip, source) {
  document.querySelectorAll('#source-filters .filter-chip').forEach(c => c.classList.remove('active'));
  chip.classList.add('active');
  activeFilters.source = source;
  closeDetailPanel();
  renderGraph();
}

function toggleReviewFilter(chip, review) {
  document.querySelectorAll('[data-review]').forEach(c => c.classList.remove('active'));
  chip.classList.add('active');
  activeFilters.review = review;
  closeDetailPanel();
  renderGraph();
}

function toggleLegend(pill, type) {
  pill.classList.toggle('active');
  closeDetailPanel();
  renderGraph();
}

function handleSearch(query) {
  activeFilters.search = query.trim();
  renderGraph();
}

function handleTimeline(value) {
  const pct = parseInt(value);
  if (pct >= 100) {
    activeFilters.timelineCutoff = null;
    document.getElementById('timeline-current').textContent = 'All';
  } else if (allDates.length > 1) {
    const idx = Math.floor(pct / 100 * (allDates.length - 1));
    activeFilters.timelineCutoff = allDates[Math.min(idx, allDates.length - 1)];
    document.getElementById('timeline-current').textContent = activeFilters.timelineCutoff.slice(0, 7);
  }
  renderGraph();
}

function resetTimeline() {
  document.getElementById('timeline-slider').value = 100;
  activeFilters.timelineCutoff = null;
  document.getElementById('timeline-current').textContent = 'All';
  renderGraph();
}

// =========================================================
// DRAG BEHAVIOR
// =========================================================

function drag(sim) {
  return d3.drag()
    .on('start', (event, d) => {
      if (!event.active) sim.alphaTarget(0.3).restart();
      d.fx = d.x;
      d.fy = d.y;
    })
    .on('drag', (event, d) => {
      d.fx = event.x;
      d.fy = event.y;
    })
    .on('end', (event, d) => {
      if (!event.active) sim.alphaTarget(0);
      d.fx = null;
      d.fy = null;
    });
}

// =========================================================
// ZOOM CONTROLS
// =========================================================

function zoomIn() {
  const svg = d3.select('#graph-canvas');
  svg.transition().duration(300).call(zoomBehavior.scaleBy, 1.4);
}

function zoomOut() {
  const svg = d3.select('#graph-canvas');
  svg.transition().duration(300).call(zoomBehavior.scaleBy, 0.7);
}

function zoomReset() {
  zoomToFit();
}

function zoomToFit() {
  const svg = d3.select('#graph-canvas');
  const visibleNodes = getVisibleNodes().filter(n => n.x !== undefined);
  if (!visibleNodes.length) return;

  const padding = 100;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  visibleNodes.forEach(n => {
    if (n.x < minX) minX = n.x;
    if (n.x > maxX) maxX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.y > maxY) maxY = n.y;
  });

  const gw = maxX - minX + padding * 2;
  const gh = maxY - minY + padding * 2;
  const scale = Math.min(width / gw, height / gh, 1.35);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  const t = d3.zoomIdentity
    .translate(width / 2, height / 2)
    .scale(scale)
    .translate(-cx, -cy);

  svg.transition().duration(800).call(zoomBehavior.transform, t);
}

// =========================================================
// SIDEBAR STATS
// =========================================================

function updateSidebarStats(stats) {
  document.getElementById('stat-total-projects').textContent = stats.total_projects || 0;
  document.getElementById('stat-total-techs').textContent = stats.total_technologies || 0;
  document.getElementById('stat-total-edges').textContent = graphData.links.length;
  document.getElementById('stat-reviewed').textContent =
    `${stats.reviewed_count || 0}/${stats.total_projects || 0}`;

  const sc = stats.source_counts || {};
  document.getElementById('count-github').textContent = sc.github || 0;
  document.getElementById('count-manual').textContent = sc.manual || 0;
  document.getElementById('count-local').textContent = sc.local || 0;

  document.getElementById('count-reviewed').textContent = stats.reviewed_count || 0;
  document.getElementById('count-pending').textContent = stats.pending_count || 0;

  const topTech = stats.top_tech || [];
  const maxCount = topTech.length ? topTech[0][1] : 1;
  const barsContainer = document.getElementById('tech-bars-container');
  barsContainer.innerHTML = topTech.slice(0, 8).map(([name, count]) => {
    const pct = Math.round((count / maxCount) * 100);
    return `<div class="tech-bar-item" style="cursor:pointer;" onclick="focusNode('tech_${name.toLowerCase().replace(/[^a-z0-9]/g, '_')}')">
      <span class="tech-bar-label" title="${name}">${name}</span>
      <div class="tech-bar-track"><div class="tech-bar-fill" style="width:${pct}%"></div></div>
      <span class="tech-bar-count">${count}</span>
    </div>`;
  }).join('');
}

// =========================================================
// UTILITIES
// =========================================================

function cleanProjectName(name) {
  return (name || '')
    .replace(/^proj_(github|local|manual)_/i, '')
    .replace(/---/g, ' — ')
    .replace(/-/g, ' ')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, l => l.toUpperCase())
    .trim() || name;
}

function truncate(str, maxLen) {
  if (!str) return '';
  return str.length > maxLen ? str.slice(0, maxLen) + '…' : str;
}

function hexagonPath(r) {
  const points = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 3) * i - Math.PI / 6;
    points.push([r * Math.cos(angle), r * Math.sin(angle)]);
  }
  return 'M' + points.map(p => p.join(',')).join('L') + 'Z';
}

// =========================================================
// WINDOW EVENTS
// =========================================================

window.addEventListener('resize', () => {
  width = window.innerWidth;
  height = window.innerHeight;
  d3.select('#graph-canvas').attr('width', width).attr('height', height);
  if (simulation) {
    simulation.force('center', d3.forceCenter(width / 2, height / 2));
    simulation.alpha(0.3).restart();
  }
});

document.getElementById('graph-canvas').addEventListener('click', (e) => {
  if (e.target === document.getElementById('graph-canvas') || e.target.tagName === 'svg') {
    closeDetailPanel();
  }
});

// Escape key to reset focus
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (activeFilters.focusedProjectId) {
      clearProjectFocus();
    } else if (selectedNode) {
      closeDetailPanel();
    }
  }
});

// =========================================================
// INIT
// =========================================================

(async function main() {
  initParticles();

  const data = await loadData();
  graphData = data;

  if (data.stats) {
    updateSidebarStats(data.stats);
  }

  initGraph(data);

  setTimeout(() => {
    document.getElementById('loader').classList.add('hidden');
  }, 500);
})();
