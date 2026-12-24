/** Small, silent studies for the Christmas cabinet. No timers or network calls. */
let instance = 0;

function gearPath(teeth, radius) {
  const points = [];
  for (let tooth = 0; tooth < teeth; tooth += 1) {
    for (const [fraction, offset] of [[0, -4], [.18, -4], [.28, 4], [.62, 4], [.72, -4]]) {
      const angle = ((tooth + fraction) / teeth) * Math.PI * 2;
      points.push(`${(Math.cos(angle) * (radius + offset)).toFixed(2)},${(Math.sin(angle) * (radius + offset)).toFixed(2)}`);
    }
  }
  return `M${points.join('L')}Z`;
}

function gear(teeth, radius, id, x, y, crank = false) {
  const spokes = Array.from({ length: 5 }, (_, i) => `<rect x="-5" y="-${radius - 13}" width="10" height="${radius - 12}" rx="4" transform="rotate(${i * 72})"/>`).join('');
  return `<g transform="translate(${x} ${y})"><g data-gear="${id}" class="experiment-gear">
    <path d="${gearPath(teeth, radius)}"/><circle r="${radius - 16}" class="experiment-gear-open"/>
    ${spokes}<circle r="18"/><circle r="7" class="experiment-gear-open"/>
    ${crank ? `<path d="M0 0L0 -${radius - 31}" class="experiment-crank"/><circle cy="-${radius - 31}" r="10" class="experiment-crank-knob"/>` : ''}
    </g><circle r="3" class="experiment-pin"/></g>`;
}

function robotMarkup(id) {
  const ticks = Array.from({ length: 60 }, (_, n) => `<path d="M0 -${n % 5 ? 111 : 106}V-115" transform="rotate(${n * 6})"/>`).join('');
  return `<div class="experiment-heading"><div><p class="experiment-eyebrow">A little experiment</p><h3 id="${id}-heading">One turn. Three motions.</h3></div><span class="experiment-number" aria-hidden="true">I / MOTION</span></div>
    <p class="experiment-intro">Move the handle. Watch a single movement travel through the gears.</p>
    <div class="experiment-stage"><svg viewBox="0 0 720 360" role="img" aria-labelledby="${id}-title ${id}-desc">
      <title id="${id}-title">Three linked gears, controlled by the handle slider below</title>
      <desc id="${id}-desc">The middle gear turns in the opposite direction. The smaller gears turn farther than the large gear.</desc>
      <defs><linearGradient id="${id}-bronze" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#e5c481"/><stop offset=".46" stop-color="#917447"/><stop offset="1" stop-color="#b79a61"/></linearGradient></defs>
      <path d="M80 300H640" class="experiment-hairline"/>
      <path d="M218 68V308M380 99V308M506 117V308" class="experiment-construction"/>
      <g transform="translate(218 184)" class="experiment-ticks">${ticks}</g>
      <g style="--gear-fill:url(#${id}-bronze)">
        ${gear(40, 90, 'a', 218, 184, true)}${gear(32, 72, 'b', 380, 184)}${gear(24, 54, 'c', 506, 184)}
      </g>
      <g class="experiment-labels"><text x="218" y="330">40 TEETH</text><text x="380" y="330">32 TEETH</text><text x="506" y="330">24 TEETH</text></g>
      <text x="218" y="35" class="experiment-svg-caption">TURN THE HANDLE</text>
    </svg></div>
    <div class="experiment-controls"><div class="experiment-range"><div class="experiment-label-row"><label for="${id}-range">Handle rotation</label><output for="${id}-range" data-reading>0°</output></div><input id="${id}-range" type="range" min="0" max="720" step="1" value="0" aria-describedby="${id}-hint"><p id="${id}-hint" class="experiment-hint">Drag, or use the arrow keys.</p></div><button type="button" data-reset>Reset <span aria-hidden="true">↺</span></button></div>
    <p class="experiment-footnote">A conceptual study of linked gears, rather than a simulation of your Antikythera reconstruction.</p>`;
}

function lightMarkup(id) {
  const rainbow = ['#f18a83', '#efad72', '#edd48b', '#a7ce92', '#81c5bc', '#90afe4', '#ba9cd6'];
  return `<div class="experiment-heading"><div><p class="experiment-eyebrow">A little experiment</p><h3 id="${id}-heading">Let the light wander.</h3></div><span class="experiment-number" aria-hidden="true">II / LIGHT</span></div>
    <p class="experiment-intro">Move the sunlight and watch a small spectrum find its way across the room.</p>
    <div class="experiment-stage"><svg viewBox="0 0 720 360" role="img" aria-labelledby="${id}-title ${id}-desc">
      <title id="${id}-title">Sunlight passing through an illustrated glass prism</title>
      <desc id="${id}-desc">Use the slider below to move the sunlight. Seven colored rays sweep across the right side of the illustration.</desc>
      <defs><linearGradient id="${id}-glass" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#f5efe2" stop-opacity=".17"/><stop offset=".5" stop-color="#82b6ab" stop-opacity=".04"/><stop offset="1" stop-color="#f5efe2" stop-opacity=".2"/></linearGradient><radialGradient id="${id}-glow"><stop stop-color="#eed7a7" stop-opacity=".2"/><stop offset="1" stop-color="#eed7a7" stop-opacity="0"/></radialGradient></defs>
      <path d="M80 288H650M570 55V288M620 55V288M570 112H670M570 185H670M570 257H670" class="experiment-construction"/>
      <g data-sun><circle r="44" fill="url(#${id}-glow)"/><circle r="12" class="experiment-sun"/><path d="M-22 0H-18M18 0H22M0 -22V-18M0 18V22M-16 -16L-13 -13M13 13L16 16M-16 16L-13 13M13 -13L16 -16" class="experiment-sun-rays"/></g>
      <path data-incoming class="experiment-incoming"/>
      <g class="experiment-rainbow">${rainbow.map((color, i) => `<path data-ray="${i}" stroke="${color}"/>`).join('')}</g>
      <path d="M342 81L281 265H447Z" fill="url(#${id}-glass)" class="experiment-prism"/>
      <path d="M342 81L356 250L447 265M281 265L356 250" class="experiment-glass-edge"/>
      <path data-inside class="experiment-inside"/>
      <g class="experiment-labels"><text x="100" y="330">SUNLIGHT</text><text x="358" y="330">GLASS</text><text x="614" y="330">A LITTLE WONDER</text></g>
    </svg></div>
    <div class="experiment-controls"><div class="experiment-range"><div class="experiment-label-row"><label for="${id}-range">Move the sunlight</label><output for="${id}-range" data-reading>Midway</output></div><input id="${id}-range" type="range" min="0" max="100" step="1" value="50" aria-describedby="${id}-hint"><p id="${id}-hint" class="experiment-hint">Drag, or use the arrow keys.</p></div><button type="button" data-reset>Reset <span aria-hidden="true">↺</span></button></div>
    <p class="experiment-footnote">An illustration of light and color. Jim will calculate your actual sundial for the window you choose.</p>`;
}

function attachGearStudy(el) {
  const range = el.querySelector('input');
  const reading = el.querySelector('[data-reading]');
  const a = el.querySelector('[data-gear="a"]');
  const b = el.querySelector('[data-gear="b"]');
  const c = el.querySelector('[data-gear="c"]');
  function update() {
    const angle = Number(range.value);
    a.setAttribute('transform', `rotate(${angle})`);
    b.setAttribute('transform', `rotate(${(5.625 - angle * 40 / 32).toFixed(3)})`);
    c.setAttribute('transform', `rotate(${(angle * 40 / 24).toFixed(3)})`);
    reading.value = `${angle}°`;
    range.setAttribute('aria-valuetext', `${angle} degrees of handle rotation`);
  }
  range.addEventListener('input', update);
  el.querySelector('[data-reset]').addEventListener('click', () => { range.value = '0'; update(); });
  update();
}

function attachLightStudy(el) {
  const range = el.querySelector('input');
  const reading = el.querySelector('[data-reading]');
  const sun = el.querySelector('[data-sun]');
  const incoming = el.querySelector('[data-incoming]');
  const inside = el.querySelector('[data-inside]');
  const rays = [...el.querySelectorAll('[data-ray]')];
  function update() {
    const value = Number(range.value);
    const sunY = 65 + value * 1.5;
    const entryY = 151 + value * .35;
    const entryX = 342 - (entryY - 81) * (61 / 184);
    const exitY = 158 + value * .58;
    const exitX = 342 + (exitY - 81) * (105 / 184);
    sun.setAttribute('transform', `translate(100 ${sunY})`);
    incoming.setAttribute('d', `M125 ${sunY}L${entryX.toFixed(2)} ${entryY}`);
    inside.setAttribute('d', `M${entryX.toFixed(2)} ${entryY}L${exitX.toFixed(2)} ${exitY}`);
    rays.forEach((ray, index) => {
      const y = 56 + value * 1.65 + index * 10;
      ray.setAttribute('d', `M${exitX.toFixed(2)} ${exitY + index * .7}L650 ${y.toFixed(2)}`);
    });
    reading.value = value < 34 ? 'Low light' : value > 66 ? 'Late light' : 'Midway';
    range.setAttribute('aria-valuetext', `Light position ${value} percent`);
  }
  range.addEventListener('input', update);
  el.querySelector('[data-reset]').addEventListener('click', () => { range.value = '50'; update(); });
  update();
}

/** Safe to call again; existing studies keep their current state. */
export function initExperiments(root = document) {
  const candidates = [...root.querySelectorAll('[data-experiment]')];
  if (root.matches?.('[data-experiment]')) candidates.unshift(root);
  for (const element of candidates) {
    if (element.dataset.experimentReady) continue;
    const kind = element.dataset.experiment;
    if (!['robert', 'kristi'].includes(kind)) continue;
    const id = `cabinet-study-${++instance}`;
    element.innerHTML = kind === 'robert' ? robotMarkup(id) : lightMarkup(id);
    element.setAttribute('aria-labelledby', `${id}-heading`);
    element.dataset.experimentReady = 'true';
    if (kind === 'robert') attachGearStudy(element);
    else attachLightStudy(element);
  }
}
