  import * as THREE from 'three';
  import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
  import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
  import { feature } from 'topojson-client';

  const container = document.getElementById('globeContainer');
  if (!container) throw new Error('no globe container');

  function getCSS(varName, fallback) {
    return getComputedStyle(document.documentElement).getPropertyValue(varName).trim() || fallback;
  }

  const scene = new THREE.Scene();
  let renderer, labelRenderer, camera, controls, globe, bloomComposer, bloomPass;
  let resizeObserver = null;
  let appliedFit = 13;
  let isVisible = true;

  let currentColor = getCSS('--accent', '#fce300');
  let currentBg = getCSS('--bg', '#0a0a0a');

  const R = 5;

  const ciudades = [
    { code: 'LQE', name: 'LUQUE', city: 'Luque', tz: 'America/Asuncion', lat: -25.2697, lon: -57.4869, local: true, color: 'var(--accent)' },
    { code: 'TIJ', name: 'BAJA_CAL', city: 'Tijuana', tz: 'America/Tijuana', lat: 32.5149, lon: -117.0382, local: false, color: 'var(--success)' },
    { code: 'SGN', name: 'SINGEN', city: 'Singen', tz: 'Europe/Berlin', lat: 47.7596, lon: 8.84, local: false, color: 'var(--info)' },
    { code: 'KOL', name: 'KOLKATA', city: 'Kolkata', tz: 'Asia/Kolkata', lat: 22.5726, lon: 88.3639, local: false, color: 'var(--warn)' },
    { code: 'BIO', name: 'BILBAO', city: 'Bilbao', tz: 'Europe/Madrid', lat: 43.263, lon: -2.935, local: false, color: 'var(--error)' },
  ];

  const labelEls = [];

  // Distance at which the whole sphere (plus label margin) fits the current aspect ratio.
  function fitDistance() {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    const halfV = THREE.MathUtils.degToRad(camera.fov) / 2;
    const halfH = Math.atan(Math.tan(halfV) * (w / h));
    const r = R * 1.18;
    return Math.max(r / Math.sin(halfV), r / Math.sin(halfH));
  }

  function initScene() {
    const w = container.clientWidth || 600;
    const h = container.clientHeight || 480;

    scene.background = new THREE.Color(currentBg);

    camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 100);
    camera.position.set(0, 0.8, 13);

    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(w, h);
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    container.appendChild(renderer.domElement);

    labelRenderer = new CSS2DRenderer();
    labelRenderer.setSize(w, h);
    labelRenderer.domElement.style.position = 'absolute';
    labelRenderer.domElement.style.top = '0';
    labelRenderer.domElement.style.left = '0';
    labelRenderer.domElement.style.pointerEvents = 'none';
    container.appendChild(labelRenderer.domElement);

    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.05;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 0.25;
    controls.enableZoom = true;
    controls.rotateSpeed = 0.6;
    controls.target.set(0, 0, 0);

    globe = new THREE.Group();
    scene.add(globe);

    crearGrilla();
    cargarContinentes();
    crearMarcadores();
    agregarEstrellas();

    // Frame the globe so it always fits the container, then lock zoom limits to it
    appliedFit = fitDistance();
    camera.position.setLength(appliedFit);
    controls.minDistance = R * 1.2;
    controls.maxDistance = appliedFit * 3;
    controls.update();

    // Track container size (viewport, sidebar, density changes), not just window resize
    resizeObserver = new ResizeObserver(onResize);
    resizeObserver.observe(container);

    animar();
  }

  function ll2xyz(lat, lon) {
    const phi = (90 - lat) * Math.PI / 180;
    const theta = (lon + 180) * Math.PI / 180;
    return new THREE.Vector3(
      -R * Math.sin(phi) * Math.cos(theta),
      R * Math.cos(phi),
      R * Math.sin(phi) * Math.sin(theta)
    );
  }

  function makeLineMat(color, opacity = 1) {
    return new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity });
  }

  function crearGrilla() {
    const grupo = new THREE.Group();
    const mat = makeLineMat(currentColor, 0.2);
    const paso = 30, seg = 64;

    for (let lat = -60; lat <= 60; lat += paso) {
      const phi = (90 - lat) * Math.PI / 180;
      const rLat = R * Math.sin(phi);
      const y = R * Math.cos(phi);
      const pts = [];
      for (let i = 0; i <= seg; i++) {
        const theta = (i / seg) * Math.PI * 2;
        pts.push(new THREE.Vector3(rLat * Math.cos(theta), y, rLat * Math.sin(theta)));
      }
      grupo.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat));
    }

    for (let lon = 0; lon < 360; lon += paso) {
      const theta = lon * Math.PI / 180;
      const pts = [];
      for (let i = 0; i <= seg; i++) {
        const phi = (i / seg) * Math.PI;
        pts.push(new THREE.Vector3(R * Math.sin(phi) * Math.cos(theta), R * Math.cos(phi), R * Math.sin(phi) * Math.sin(theta)));
      }
      grupo.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat));
    }

    globe.add(grupo);
    grupo.name = 'grilla';
  }

  async function cargarContinentes() {
    const url = 'https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json';
    try {
      const resp = await fetch(url);
      const data = await resp.json();
      const geojson = feature(data, data.objects.countries);
      const mat = makeLineMat(currentColor, 0.85);

      function procAnillo(anillo) {
        const pts = anillo.map(([lon, lat]) => {
          if (isNaN(lon) || isNaN(lat)) return null;
          return ll2xyz(lat, lon);
        }).filter(v => v);
        if (pts.length > 2) {
          globe.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat));
        }
      }

      geojson.features.forEach(f => {
        const g = f.geometry;
        if (!g) return;
        if (g.type === 'Polygon') g.coordinates.forEach(r => procAnillo(r));
        else if (g.type === 'MultiPolygon') g.coordinates.forEach(p => p.forEach(r => procAnillo(r)));
      });
    } catch (e) {
      console.warn('Globe: failed to load continents', e);
    }
  }

  function crearMarcadores() {
    const dotPos = [];

    ciudades.forEach(c => {
      const pos = ll2xyz(c.lat, c.lon);
      dotPos.push(pos.x, pos.y, pos.z);

      const ringGeo = new THREE.RingGeometry(0.06, 0.1, 24);
      const ringMat = new THREE.MeshBasicMaterial({
        color: currentColor,
        transparent: true,
        opacity: 0.8,
        side: THREE.DoubleSide,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.position.copy(pos);
      ring.lookAt(new THREE.Vector3(0, 0, 0));
      ring.name = 'marker-ring';
      globe.add(ring);

      const div = document.createElement('div');
      div.className = 'globe-label' + (c.local ? ' local' : '');
      div.innerHTML = `
        <span class="ring" style="border-color:${c.color};box-shadow:0 0 6px ${c.color}, inset 0 0 6px ${c.color}"></span>
        <div class="name" style="color:${c.local ? c.color : ''}">${c.name}</div>
        <div class="tz" style="color:${c.color}">${c.tz}</div>
        <div class="time" data-tz="${c.tz}" style="color:${c.color}">--:--:--</div>
      `;
      const label = new CSS2DObject(div);
      label.position.copy(pos.clone().multiplyScalar(1.06));
      label.name = 'city-label';
      globe.add(label);
      labelEls.push(div);
    });

    const dotGeo = new THREE.BufferGeometry();
    dotGeo.setAttribute('position', new THREE.Float32BufferAttribute(dotPos, 3));
    const dotMat = new THREE.PointsMaterial({ color: currentColor, size: 0.15, transparent: true });
    const dots = new THREE.Points(dotGeo, dotMat);
    dots.name = 'marker-dots';
    globe.add(dots);
  }

  function actualizarHorarios() {
    const ahora = new Date();
    labelEls.forEach(el => {
      const tz = el.querySelector('.time')?.dataset.tz;
      if (!tz) return;
      const timeStr = ahora.toLocaleTimeString('en-GB', { timeZone: tz, hour12: false });
      const timeEl = el.querySelector('.time');
      if (timeEl) timeEl.textContent = timeStr;
    });
  }
  actualizarHorarios();
  setInterval(actualizarHorarios, 1000);

  function agregarEstrellas() {
    const verts = [];
    for (let i = 0; i < 2000; i++) {
      verts.push((Math.random() - 0.5) * 300);
      verts.push((Math.random() - 0.5) * 300);
      verts.push((Math.random() - 0.5) * 300);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    const mat = new THREE.PointsMaterial({ color: currentColor, size: 0.15, transparent: true, opacity: 0.3 });
    const stars = new THREE.Points(geo, mat);
    stars.name = 'stars';
    scene.add(stars);
  }

  function updateColors(color, bg) {
    currentColor = color;
    currentBg = bg;
    scene.background = new THREE.Color(bg);

    // Theme can change before CHRONOS is ever opened, so the globe may not exist yet
    if (!globe) return;

    globe.traverse(child => {
      if (child.isLine && child.material) {
        child.material.color.set(color);
      }
      if (child.isPoints && child.material) {
        child.material.color.set(color);
      }
      if (child.isMesh && child.material && child.name === 'marker-ring') {
        child.material.color.set(color);
      }
    });

    // Also update star color
    scene.children.forEach(child => {
      if (child.isPoints && child.name === 'stars') {
        child.material.color.set(color);
      }
    });
  }

  function animar() {
    requestAnimationFrame(animar);
    if (!isVisible) return;
    controls.update();
    renderer.render(scene, camera);
    labelRenderer.render(scene, camera);
  }

  function onResize() {
    if (!camera || !renderer) return;
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (!w || !h) return;

    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    if (labelRenderer) labelRenderer.setSize(w, h);

    // Re-fit to the new aspect, but keep whatever zoom level the user chose
    const nextFit = fitDistance();
    const zoomRatio = camera.position.length() / appliedFit;
    appliedFit = nextFit;
    camera.position.setLength(nextFit * zoomRatio);
    if (controls) {
      controls.maxDistance = nextFit * 3;
      controls.update();
    }
  }

  // Theme change observer
  const themeObserver = new MutationObserver(() => {
    const newColor = getCSS('--accent', '#fce300');
    const newBg = getCSS('--bg', '#0a0a0a');
    updateColors(newColor, newBg);
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

  // Init when view becomes visible
  let initialized = false;
  function ensureInit() {
    if (initialized) return;
    const chronos = document.querySelector('[data-view="chronos"]');
    if (chronos && chronos.classList.contains('active')) {
      initialized = true;
      initScene();
    }
  }

  // Check on view change
  document.addEventListener('view:changed', function() {
    const chronos = document.querySelector('[data-view="chronos"]');
    isVisible = !!(chronos && chronos.classList.contains('active'));
    if (isVisible) {
      ensureInit();
      // Container may have been 0-sized while hidden
      if (initialized) onResize();
    }
  });
  // Also check immediately
  ensureInit();
  // Final fallback
  if (!initialized) {
    const checkInterval = setInterval(() => {
      ensureInit();
      if (initialized) clearInterval(checkInterval);
    }, 200);
  }
