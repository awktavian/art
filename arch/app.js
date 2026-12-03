/**
 * Kagami Architecture Visualization
 * Static, pre-computed layout with smooth interactions
 */

(function() {
  'use strict';

  // State
  let data = null;
  let currentView = 'packages';
  let selectedNode = null;
  let transform = { x: 0, y: 0, k: 1 };
  let svgRect = null;

  // DOM Elements
  const svg = document.getElementById('graph');
  const tooltip = document.getElementById('tooltip');
  const detailPanel = document.getElementById('detail-panel');
  const detailTitle = document.getElementById('detail-title');
  const detailContent = document.getElementById('detail-content');
  const detailClose = document.getElementById('detail-close');
  const componentList = document.getElementById('component-list');
  const legend = document.getElementById('legend');
  const stats = document.getElementById('stats');

  // SVG groups
  let mainGroup = null;
  let linksGroup = null;
  let nodesGroup = null;

  // Node element cache for fast access
  const nodeElements = new Map();
  const linkElements = new Map();

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeColor(value, fallback = '#818cf8') {
    if (typeof value !== 'string') return fallback;
    const trimmed = value.trim();
    if (/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(trimmed)) return trimmed;
    if (/^(rgb|rgba|hsl|hsla)\(\s*[0-9.,%\s+-]+\)$/.test(trimmed)) return trimmed;
    if (/^var\(--[A-Za-z0-9_-]+\)$/.test(trimmed)) return trimmed;
    if (/^[a-zA-Z]{3,24}$/.test(trimmed)) return trimmed;
    return fallback;
  }

  function ownColor(colors, key, fallback = '#6366f1') {
    if (!colors || typeof colors !== 'object') return fallback;
    if (typeof key === 'string' && Object.prototype.hasOwnProperty.call(colors, key)) {
      return safeColor(colors[key], fallback);
    }
    return fallback;
  }

  function safeRect(el) {
    const r = el && typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
    const width = r && Number.isFinite(r.width) && r.width > 0 ? r.width : 800;
    const height = r && Number.isFinite(r.height) && r.height > 0 ? r.height : 600;
    const left = r && Number.isFinite(r.left) ? r.left : 0;
    const top = r && Number.isFinite(r.top) ? r.top : 0;
    return { width, height, left, top };
  }

  function normalizeArchData(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
      meta: src.meta && typeof src.meta === 'object' ? src.meta : {},
      packages: Array.isArray(src.packages) ? src.packages : [],
      apps: Array.isArray(src.apps) ? src.apps : [],
      packageDeps: Array.isArray(src.packageDeps) ? src.packageDeps : [],
      packagePositions: src.packagePositions && typeof src.packagePositions === 'object' ? src.packagePositions : {},
      coreModules: Array.isArray(src.coreModules) ? src.coreModules : [],
      coreDeps: Array.isArray(src.coreDeps) ? src.coreDeps : [],
      corePositions: src.corePositions && typeof src.corePositions === 'object' ? src.corePositions : {},
      colors: src.colors && typeof src.colors === 'object' ? src.colors : {}
    };
  }

  // Load data
  async function loadData() {
    try {
      const response = await fetch('arch-data.json');
      if (!response || !response.ok) {
        throw new Error(`HTTP ${response ? response.status : 'unknown'}`);
      }
      data = normalizeArchData(await response.json());
      init();
    } catch (err) {
      console.error('Failed to load architecture data:', err);
    }
  }

  function init() {
    if (!svg) return;
    initSVG();
    initEvents();
    renderStats();
    renderView('packages');
  }

  function initSVG() {
    svgRect = safeRect(svg);

    // Clear and setup SVG structure
    svg.innerHTML = '';

    // Defs for filters and markers
    const defs = createSVG('defs');

    // Glow filter for highlighted nodes
    const glow = createSVG('filter', { id: 'glow', x: '-50%', y: '-50%', width: '200%', height: '200%' });
    glow.innerHTML = `
      <feGaussianBlur stdDeviation="4" result="blur"/>
      <feMerge>
        <feMergeNode in="blur"/>
        <feMergeNode in="SourceGraphic"/>
      </feMerge>
    `;
    defs.appendChild(glow);

    // Arrow marker
    const marker = createSVG('marker', {
      id: 'arrow',
      viewBox: '0 -5 10 10',
      refX: 8,
      refY: 0,
      markerWidth: 5,
      markerHeight: 5,
      orient: 'auto'
    });
    marker.innerHTML = '<path d="M0,-4L10,0L0,4" fill="#4a4a5a"/>';
    defs.appendChild(marker);

    svg.appendChild(defs);

    // Main group for zoom/pan
    mainGroup = createSVG('g', { class: 'main-group' });
    linksGroup = createSVG('g', { class: 'links' });
    nodesGroup = createSVG('g', { class: 'nodes' });
    mainGroup.appendChild(linksGroup);
    mainGroup.appendChild(nodesGroup);
    svg.appendChild(mainGroup);
  }

  function createSVG(tag, attrs = {}) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, v);
    }
    return el;
  }

  function initEvents() {
    // Zoom controls
    const zoomInBtn = document.getElementById('zoom-in');
    const zoomOutBtn = document.getElementById('zoom-out');
    const zoomResetBtn = document.getElementById('zoom-reset');
    if (zoomInBtn) zoomInBtn.addEventListener('click', () => zoom(1.2));
    if (zoomOutBtn) zoomOutBtn.addEventListener('click', () => zoom(0.8));
    if (zoomResetBtn) zoomResetBtn.addEventListener('click', resetView);

    // Pan
    let isPanning = false;
    let panStart = { x: 0, y: 0 };

    svg.addEventListener('mousedown', (e) => {
      if (e.target === svg || (e.target && e.target.classList && e.target.classList.contains('main-group'))) {
        isPanning = true;
        panStart = { x: e.clientX - transform.x, y: e.clientY - transform.y };
        svg.style.cursor = 'grabbing';
      }
    });

    svg.addEventListener('mousemove', (e) => {
      if (isPanning) {
        transform.x = e.clientX - panStart.x;
        transform.y = e.clientY - panStart.y;
        applyTransform();
      }
    });

    svg.addEventListener('mouseup', () => {
      isPanning = false;
      svg.style.cursor = 'default';
    });

    svg.addEventListener('mouseleave', () => {
      isPanning = false;
      svg.style.cursor = 'default';
      hideTooltip();
    });

    // Wheel zoom
    svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      const delta = e.deltaY > 0 ? 0.9 : 1.1;
      const mouseX = e.clientX - svgRect.left;
      const mouseY = e.clientY - svgRect.top;
      zoomAt(delta, mouseX, mouseY);
    }, { passive: false });

    // Navigation
    document.querySelectorAll('.nav-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const view = btn.dataset.view;
        document.querySelectorAll('.nav-btn').forEach(b => {
          b.classList.remove('active');
          b.setAttribute('aria-pressed', 'false');
        });
        btn.classList.add('active');
        btn.setAttribute('aria-pressed', 'true');
        renderView(view);
      });
    });

    // Detail panel
    if (detailClose) detailClose.addEventListener('click', closeDetail);

    // Resize
    let resizeTimer;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        svgRect = safeRect(svg);
        renderView(currentView);
      }, 200);
    });
  }

  function zoom(factor) {
    const centerX = svgRect.width / 2;
    const centerY = svgRect.height / 2;
    zoomAt(factor, centerX, centerY);
  }

  function zoomAt(factor, x, y) {
    if (!Number.isFinite(factor) || factor <= 0) return;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const prevK = Number.isFinite(transform.k) && transform.k > 0 ? transform.k : 1;
    const newK = Math.max(0.3, Math.min(3, prevK * factor));
    transform.x = x - (x - transform.x) * (newK / prevK);
    transform.y = y - (y - transform.y) * (newK / prevK);
    transform.k = newK;
    applyTransform();
  }

  function resetView() {
    transform = { x: 0, y: 0, k: 1 };
    applyTransform();
  }

  function applyTransform() {
    if (!mainGroup) return;
    mainGroup.setAttribute('transform', `translate(${transform.x}, ${transform.y}) scale(${transform.k})`);
  }

  function renderStats() {
    if (!stats || !data?.meta) return;
    stats.innerHTML = `
      <div class="stat">
        <span class="stat-value">${escapeHtml(data.meta.packageCount ?? 0)}</span> packages
      </div>
      <div class="stat">
        <span class="stat-value">${escapeHtml(data.meta.coreModuleCount ?? 0)}</span> modules
      </div>
      <div class="stat">
        <span class="stat-value">${escapeHtml(formatLoc(data.meta.totalLoc))}</span> LOC
      </div>
    `;
  }

  function formatLoc(loc) {
    const n = Number(loc);
    if (!Number.isFinite(n) || n < 0) return '0';
    if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
    if (n >= 1000) return Math.round(n / 1000) + 'K';
    return String(Math.round(n));
  }

  function renderView(view) {
    currentView = view;
    closeDetail();
    nodeElements.clear();
    linkElements.clear();
    linksGroup.innerHTML = '';
    nodesGroup.innerHTML = '';
    resetView();

    switch (view) {
      case 'packages':
        renderPackages();
        break;
      case 'core':
        renderCore();
        break;
      case 'flow':
        renderFlow();
        break;
    }
  }

  function renderPackages() {
    const nodes = [...data.packages, ...data.apps];
    const edges = data.packageDeps;
    const positions = data.packagePositions;
    const colors = data.colors;

    // Scale positions to fit viewport
    const padding = 100;
    const { scale, offsetX, offsetY } = computeScale(positions, svgRect.width, svgRect.height, padding);

    // Render edges first (behind nodes)
    edges.forEach(edge => {
      const srcPos = Object.prototype.hasOwnProperty.call(positions, edge.source) ? positions[edge.source] : null;
      const tgtPos = Object.prototype.hasOwnProperty.call(positions, edge.target) ? positions[edge.target] : null;
      if (!srcPos || !tgtPos || !Number.isFinite(srcPos.x) || !Number.isFinite(srcPos.y) || !Number.isFinite(tgtPos.x) || !Number.isFinite(tgtPos.y)) return;

      const x1 = srcPos.x * scale + offsetX;
      const y1 = srcPos.y * scale + offsetY;
      const x2 = tgtPos.x * scale + offsetX;
      const y2 = tgtPos.y * scale + offsetY;
      const edgeCount = Number(edge.count);
      const strokeWidth = Math.max(1, Math.min(3, Math.sqrt(Number.isFinite(edgeCount) && edgeCount > 0 ? edgeCount : 1) / 2));

      const line = createSVG('line', {
        class: 'link',
        x1, y1, x2, y2,
        'stroke-width': strokeWidth,
        'marker-end': 'url(#arrow)',
        'data-source': edge.source,
        'data-target': edge.target
      });

      linksGroup.appendChild(line);
      linkElements.set(`${edge.source}-${edge.target}`, line);
    });

    // Render nodes
    nodes.forEach(node => {
      const pos = Object.prototype.hasOwnProperty.call(positions, node.id) ? positions[node.id] : null;
      if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return;

      const x = pos.x * scale + offsetX;
      const y = pos.y * scale + offsetY;
      const radius = computeRadius(node.loc, 12, 45);
      const color = ownColor(colors, node.lang, ownColor(colors, 'mixed', '#6366f1'));

      const group = createSVG('g', {
        class: 'node',
        transform: `translate(${x}, ${y})`,
        'data-id': node.id
      });

      const circle = createSVG('circle', {
        class: 'node-circle',
        r: radius,
        fill: color
      });

      const label = createSVG('text', {
        class: 'node-label',
        y: radius + 16
      });
      label.textContent = formatName(node.name);

      group.appendChild(circle);
      group.appendChild(label);

      // Events
      group.addEventListener('mouseenter', (e) => showTooltip(e, node));
      group.addEventListener('mouseleave', hideTooltip);
      group.addEventListener('click', () => selectNode(node));

      nodesGroup.appendChild(group);
      nodeElements.set(node.id, group);
    });

    // Sidebar
    renderComponentList(nodes, colors);
    renderLegend(colors);
  }

  function renderCore() {
    const nodes = data.coreModules;
    const edges = data.coreDeps;
    const positions = data.corePositions;
    const colors = data.colors;

    // Use single color for core modules
    const coreColor = '#818cf8';

    // Scale positions
    const padding = 80;
    const { scale, offsetX, offsetY } = computeScale(positions, svgRect.width, svgRect.height, padding);

    // Render edges
    edges.forEach(edge => {
      const srcPos = Object.prototype.hasOwnProperty.call(positions, edge.source) ? positions[edge.source] : null;
      const tgtPos = Object.prototype.hasOwnProperty.call(positions, edge.target) ? positions[edge.target] : null;
      if (!srcPos || !tgtPos || !Number.isFinite(srcPos.x) || !Number.isFinite(srcPos.y) || !Number.isFinite(tgtPos.x) || !Number.isFinite(tgtPos.y)) return;

      const x1 = srcPos.x * scale + offsetX;
      const y1 = srcPos.y * scale + offsetY;
      const x2 = tgtPos.x * scale + offsetX;
      const y2 = tgtPos.y * scale + offsetY;
      const edgeCount = Number(edge.count);
      const strokeWidth = Math.max(1, Math.min(2, (Number.isFinite(edgeCount) && edgeCount > 0 ? edgeCount : 1) / 5));

      const line = createSVG('line', {
        class: 'link',
        x1, y1, x2, y2,
        'stroke-width': strokeWidth,
        'marker-end': 'url(#arrow)',
        'data-source': edge.source,
        'data-target': edge.target
      });

      linksGroup.appendChild(line);
      linkElements.set(`${edge.source}-${edge.target}`, line);
    });

    // Render nodes
    nodes.forEach(node => {
      const pos = Object.prototype.hasOwnProperty.call(positions, node.id) ? positions[node.id] : null;
      if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return;

      const x = pos.x * scale + offsetX;
      const y = pos.y * scale + offsetY;
      const radius = computeRadius(node.loc, 10, 35);

      const group = createSVG('g', {
        class: 'node',
        transform: `translate(${x}, ${y})`,
        'data-id': node.id
      });

      const circle = createSVG('circle', {
        class: 'node-circle',
        r: radius,
        fill: coreColor
      });

      const label = createSVG('text', {
        class: 'node-label',
        y: radius + 14
      });
      label.textContent = node.name;

      group.appendChild(circle);
      group.appendChild(label);

      group.addEventListener('mouseenter', (e) => showTooltip(e, node));
      group.addEventListener('mouseleave', hideTooltip);
      group.addEventListener('click', () => selectNode(node));

      nodesGroup.appendChild(group);
      nodeElements.set(node.id, group);
    });

    // Sidebar
    renderComponentList(nodes, { python: coreColor });
    renderLegend({ 'Core Module': coreColor });
  }

  function renderFlow() {
    // Predefined data flow visualization - clear horizontal flow with feedback loops
    const flowNodes = [
      { id: 'input', name: 'User Input', x: 0.08, y: 0.5, type: 'external' },
      { id: 'agents', name: 'Agents', x: 0.21, y: 0.5, type: 'core' },
      { id: 'world_model', name: 'World Model', x: 0.34, y: 0.30, type: 'core' },
      { id: 'active_inference', name: 'Active Inference', x: 0.50, y: 0.40, type: 'core' },
      { id: 'safety', name: 'Safety', x: 0.66, y: 0.5, type: 'safety' },
      { id: 'effectors', name: 'Effectors', x: 0.79, y: 0.5, type: 'core' },
      { id: 'output', name: 'External World', x: 0.92, y: 0.5, type: 'external' },
      { id: 'symbiote', name: 'Symbiote', x: 0.34, y: 0.64, type: 'core' },
      { id: 'memory', name: 'Memory', x: 0.21, y: 0.64, type: 'core' }
    ];

    const flowEdges = [
      { source: 'input', target: 'agents' },
      { source: 'agents', target: 'world_model' },
      { source: 'world_model', target: 'active_inference' },
      { source: 'active_inference', target: 'safety' },
      { source: 'safety', target: 'effectors' },
      { source: 'effectors', target: 'output' },
      { source: 'memory', target: 'symbiote' },
      { source: 'symbiote', target: 'active_inference' }
    ];

    const typeColors = {
      external: '#64748b',
      core: '#818cf8',
      safety: '#f87171'
    };

    const width = svgRect.width;
    const height = svgRect.height;

    // Position map
    const posMap = {};
    flowNodes.forEach(n => {
      posMap[n.id] = { x: n.x * width, y: n.y * height };
    });

    // Render edges
    flowEdges.forEach(edge => {
      const src = posMap[edge.source];
      const tgt = posMap[edge.target];

      const line = createSVG('line', {
        class: 'link',
        x1: src.x, y1: src.y,
        x2: tgt.x, y2: tgt.y,
        'stroke-width': 2,
        'marker-end': 'url(#arrow)'
      });

      linksGroup.appendChild(line);
    });

    // Render nodes as rounded rectangles
    flowNodes.forEach(node => {
      const x = posMap[node.id].x;
      const y = posMap[node.id].y;
      const color = typeColors[node.type];

      const group = createSVG('g', {
        class: 'node',
        transform: `translate(${x}, ${y})`,
        'data-id': node.id
      });

      const rect = createSVG('rect', {
        x: -55,
        y: -25,
        width: 110,
        height: 50,
        rx: 8,
        fill: color,
        class: 'node-circle'
      });

      const label = createSVG('text', {
        class: 'node-label',
        y: 5,
        fill: 'white'
      });
      label.textContent = node.name;

      group.appendChild(rect);
      group.appendChild(label);

      group.addEventListener('click', () => {
        const coreModule = data.coreModules.find(m => m.id === node.id || m.name === node.id);
        if (coreModule) selectNode(coreModule);
      });

      nodesGroup.appendChild(group);
    });

    // Legend
    renderLegend(typeColors);
    componentList.innerHTML = `
      <p style="color: var(--text-muted); font-size: 12px;">
        Data flows from user input through the cognitive architecture to external actions.
        The safety layer (CBF) ensures all actions satisfy constraints.
      </p>
    `;
  }

  function computeScale(positions, width, height, padding) {
    const safeW = Number.isFinite(width) && width > 0 ? width : 1;
    const safeH = Number.isFinite(height) && height > 0 ? height : 1;
    const rawPad = Number.isFinite(padding) && padding >= 0 ? padding : 0;
    const effPadX = Math.min(rawPad, Math.max(0, (safeW - 1) / 2));
    const effPadY = Math.min(rawPad, Math.max(0, (safeH - 1) / 2));

    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let count = 0;

    if (positions && typeof positions === 'object') {
      for (const pos of Object.values(positions)) {
        if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) continue;
        if (pos.x < minX) minX = pos.x;
        if (pos.x > maxX) maxX = pos.x;
        if (pos.y < minY) minY = pos.y;
        if (pos.y > maxY) maxY = pos.y;
        count++;
      }
    }

    if (count === 0) {
      return { scale: 1, offsetX: safeW / 2, offsetY: safeH / 2 };
    }

    const dataWidth = Math.max(1, maxX - minX);
    const dataHeight = Math.max(1, maxY - minY);
    const availW = Math.max(1, safeW - effPadX * 2);
    const availH = Math.max(1, safeH - effPadY * 2);

    const scaleX = availW / dataWidth;
    const scaleY = availH / dataHeight;
    const scale = Math.max(1e-4, Math.min(scaleX, scaleY));

    const offsetX = effPadX - minX * scale + (availW - dataWidth * scale) / 2;
    const offsetY = effPadY - minY * scale + (availH - dataHeight * scale) / 2;

    return { scale, offsetX, offsetY };
  }

  function computeRadius(loc, min, max) {
    const n = Number(loc);
    if (!Number.isFinite(n) || n <= 0) return min;
    // Log scale for better distribution
    const logLoc = Math.log10(n + 1);
    const normalized = (logLoc - 2) / 4; // Assume loc ranges from 100 to 1M
    return Math.max(min, Math.min(max, min + (max - min) * normalized));
  }

  function formatName(name) {
    const str = String(name ?? '');
    // Don't strip if it would leave nothing
    const formatted = str
      .replace(/^kagami[_-]/, '')  // Only strip "kagami_" or "kagami-", not "kagami" itself
      .replace(/^app[_-]/, '')
      .replace(/-/g, '_');
    return formatted || str;  // Fallback to original if empty
  }

  function renderComponentList(nodes, colors) {
    if (!componentList) return;
    componentList.innerHTML = '';

    // Sort by LOC descending
    const sorted = [...nodes].sort((a, b) => (b.loc || 0) - (a.loc || 0));

    sorted.forEach(node => {
      const color = ownColor(colors, node.lang, ownColor(colors, 'python', '#818cf8'));
      const item = document.createElement('div');
      item.className = 'component-item';
      item.dataset.id = node.id;
      const metaText = node.loc ? formatLoc(node.loc) : (node.files ?? '');
      item.innerHTML = `
        <span class="component-dot" style="background: ${escapeHtml(color)}"></span>
        <span class="component-name">${escapeHtml(formatName(node.name))}</span>
        <span class="component-meta">${escapeHtml(metaText)}</span>
      `;

      item.addEventListener('click', () => {
        document.querySelectorAll('.component-item').forEach(i => i.classList.remove('active'));
        item.classList.add('active');
        selectNode(node);
        centerOnNode(node.id);
      });

      componentList.appendChild(item);
    });
  }

  function renderLegend(colors) {
    if (!legend || !colors || typeof colors !== 'object') return;
    legend.innerHTML = '';
    for (const [name, rawColor] of Object.entries(colors)) {
      const color = safeColor(rawColor, '#818cf8');
      const label = name ? name.charAt(0).toUpperCase() + name.slice(1) : '';
      const item = document.createElement('div');
      item.className = 'legend-item';
      item.innerHTML = `
        <span class="legend-dot" style="background: ${escapeHtml(color)}"></span>
        <span>${escapeHtml(label)}</span>
      `;
      legend.appendChild(item);
    }
  }

  function centerOnNode(nodeId) {
    const el = nodeElements.get(nodeId);
    if (!el) return;

    const transform_attr = el.getAttribute('transform');
    if (typeof transform_attr !== 'string') return;
    const match = transform_attr.match(/translate\(([^,]+),\s*([^)]+)\)/);
    if (!match) return;

    const x = parseFloat(match[1]);
    const y = parseFloat(match[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;

    transform.x = svgRect.width / 2 - x * transform.k;
    transform.y = svgRect.height / 2 - y * transform.k;
    applyTransform();
  }

  // Tooltip
  function showTooltip(e, node) {
    if (!tooltip || !node) return;
    let statsHtml = '';
    if (node.loc) {
      statsHtml = `
        <div class="tooltip-stats">
          <div class="tooltip-stat"><strong>${escapeHtml(formatLoc(node.loc))}</strong> LOC</div>
          ${node.files ? `<div class="tooltip-stat"><strong>${escapeHtml(node.files)}</strong> files</div>` : ''}
        </div>
      `;
    }

    tooltip.innerHTML = `
      <div class="tooltip-title">${escapeHtml(node.name)}</div>
      ${node.description ? `<div class="tooltip-desc">${escapeHtml(node.description)}</div>` : ''}
      ${statsHtml}
    `;

    // Position
    const clientX = e && Number.isFinite(e.clientX) ? e.clientX : 0;
    const clientY = e && Number.isFinite(e.clientY) ? e.clientY : 0;
    const rect = typeof tooltip.getBoundingClientRect === 'function' ? tooltip.getBoundingClientRect() : null;
    const tipW = rect && Number.isFinite(rect.width) && rect.width > 0 ? rect.width : 300;
    const tipH = rect && Number.isFinite(rect.height) && rect.height > 0 ? rect.height : 100;
    const maxLeft = Math.max(8, (window.innerWidth || 800) - tipW - 8);
    const maxTop = Math.max(8, (window.innerHeight || 600) - tipH - 8);

    let left = clientX + 12;
    let top = clientY + 12;

    if (left > maxLeft) {
      left = clientX - tipW - 12;
    }
    if (top > maxTop) {
      top = clientY - tipH - 12;
    }
    left = Math.max(8, Math.min(maxLeft, left));
    top = Math.max(8, Math.min(maxTop, top));

    tooltip.style.left = left + 'px';
    tooltip.style.top = top + 'px';
    tooltip.setAttribute('aria-hidden', 'false');
    tooltip.classList.add('visible');
  }

  function hideTooltip() {
    if (!tooltip) return;
    tooltip.classList.remove('visible');
    tooltip.setAttribute('aria-hidden', 'true');
  }

  // Selection
  function selectNode(node) {
    if (!node) return;
    selectedNode = node;

    // Update visual selection
    document.querySelectorAll('.node').forEach(n => n.classList.remove('selected'));
    const el = nodeElements.get(node.id);
    if (el) el.classList.add('selected');

    // Highlight connected links
    document.querySelectorAll('.link').forEach(link => {
      link.classList.remove('highlighted');
      const src = link.getAttribute('data-source');
      const tgt = link.getAttribute('data-target');
      if (src === node.id || tgt === node.id) {
        link.classList.add('highlighted');
      }
    });

    // Update sidebar
    document.querySelectorAll('.component-item').forEach(item => {
      item.classList.toggle('active', item.dataset.id === node.id);
    });

    // Show detail panel
    showDetail(node);
  }

  function showDetail(node) {
    if (!detailPanel || !detailContent || !node) return;
    if (detailTitle) detailTitle.textContent = String(node.name ?? '');

    // Find dependencies
    const deps = currentView === 'packages' ? data.packageDeps : data.coreDeps;
    const outgoing = deps.filter(d => d.source === node.id);
    const incoming = deps.filter(d => d.target === node.id);

    detailContent.innerHTML = `
      ${node.description ? `
        <div class="detail-section">
          <div class="detail-section-title">Description</div>
          <div class="detail-description">${escapeHtml(node.description)}</div>
        </div>
      ` : ''}

      <div class="detail-section">
        <div class="detail-section-title">Statistics</div>
        <div class="detail-grid">
          ${node.loc ? `
            <div class="detail-stat">
              <div class="detail-stat-label">Lines of Code</div>
              <div class="detail-stat-value">${escapeHtml(formatLoc(node.loc))}</div>
            </div>
          ` : ''}
          ${node.files ? `
            <div class="detail-stat">
              <div class="detail-stat-label">Files</div>
              <div class="detail-stat-value">${escapeHtml(node.files)}</div>
            </div>
          ` : ''}
          ${node.modules ? `
            <div class="detail-stat">
              <div class="detail-stat-label">Modules</div>
              <div class="detail-stat-value">${escapeHtml(node.modules)}</div>
            </div>
          ` : ''}
          ${node.lang ? `
            <div class="detail-stat">
              <div class="detail-stat-label">Language</div>
              <div class="detail-stat-value">${escapeHtml(node.lang)}</div>
            </div>
          ` : ''}
        </div>
      </div>

      ${outgoing.length > 0 ? `
        <div class="detail-section">
          <div class="detail-section-title">Depends On (${outgoing.length})</div>
          <div class="detail-deps">
            ${outgoing.map(d => `
              <div class="detail-dep" data-id="${escapeHtml(d.target)}">
                <span class="detail-dep-arrow">→</span>
                <span class="detail-dep-name">${escapeHtml(formatName(d.target))}</span>
                <span class="detail-dep-count">${escapeHtml(d.count ?? 0)} refs</span>
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}

      ${incoming.length > 0 ? `
        <div class="detail-section">
          <div class="detail-section-title">Used By (${incoming.length})</div>
          <div class="detail-deps">
            ${incoming.map(d => `
              <div class="detail-dep" data-id="${escapeHtml(d.source)}">
                <span class="detail-dep-arrow">←</span>
                <span class="detail-dep-name">${escapeHtml(formatName(d.source))}</span>
                <span class="detail-dep-count">${escapeHtml(d.count ?? 0)} refs</span>
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}
    `;

    // Add click handlers for dependency navigation
    detailContent.querySelectorAll('.detail-dep').forEach(dep => {
      dep.addEventListener('click', () => {
        const targetId = dep.dataset.id;
        const allNodes = currentView === 'packages'
          ? [...data.packages, ...data.apps]
          : data.coreModules;
        const targetNode = allNodes.find(n => n.id === targetId);
        if (targetNode) {
          selectNode(targetNode);
          centerOnNode(targetId);
        }
      });
    });

    detailPanel.classList.add('open');
  }

  function closeDetail() {
    if (detailPanel) detailPanel.classList.remove('open');
    selectedNode = null;
    document.querySelectorAll('.node').forEach(n => n.classList.remove('selected'));
    document.querySelectorAll('.link').forEach(l => l.classList.remove('highlighted'));
    document.querySelectorAll('.component-item').forEach(i => i.classList.remove('active'));
  }

  window.__kagamiArchApp = {
    escapeHtml,
    safeColor,
    computeScale,
    computeRadius,
    formatLoc,
    formatName,
    zoomAt,
    showTooltip,
    showDetail,
    renderComponentList,
    renderLegend,
    renderStats
  };

  // Initialize
  loadData();
})();
