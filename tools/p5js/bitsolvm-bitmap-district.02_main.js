// BitSOLvm · Bitmap District — OCM Dimensions Three.js scene (02_main.js)
// Reads its district on-chain via Ordinals recursion. No off-chain requests.
// Resolution order: parent inscription "N.bitmap" -> DISTRICT constant -> latest block.
const DISTRICT = null; // e.g. 840000 to pin a block when not inscribed as a bitmap child
const TERMINAL_URL = 'chat.lean.trading/cypher-terminal';

async function bsvGet(path, json) {
  const r = await fetch(path);
  if (!r.ok) throw Error(path + ' ' + r.status);
  return json ? r.json() : r.text();
}

async function bsvDistrict() {
  const self = location.pathname.split('/').pop();
  if (/^[0-9a-f]{64}i\d+$/.test(self)) {
    try {
      const p = await bsvGet('/r/parents/' + self, true);
      const ids = Array.isArray(p) ? p : (p.ids || []);
      for (const id of ids.slice(0, 8)) {
        const m = /^(0|[1-9]\d{0,8})\.bitmap$/.exec((await bsvGet('/content/' + id)).trim());
        if (m) return { height: +m[1], source: 'parent ' + id.slice(0, 8) + '…' };
      }
    } catch (e) {}
  }
  if (Number.isSafeInteger(DISTRICT)) return { height: DISTRICT, source: 'pinned' };
  try { return { height: +(await bsvGet('/r/blockheight')), source: 'latest block' }; }
  catch (e) { return null; }
}

async function bsvBlock(height) {
  try {
    const b = await bsvGet('/r/blockinfo/' + height, true);
    return { hash: b.hash, txs: b.transaction_count || 1, time: b.timestamp || b.time };
  } catch (e) {}
  try {
    const h = await bsvGet('/r/blockhash/' + height, true);
    return { hash: typeof h === 'string' ? h : String(h), txs: 0, time: null };
  } catch (e) { return null; }
}

function bsvRng(hex) {
  let a = parseInt(hex.slice(-8), 16) >>> 0, b = parseInt(hex.slice(-16, -8), 16) >>> 0 || 1;
  return () => { a ^= a << 13; a ^= a >>> 17; a ^= a << 5; b = (b + 0x6d2b79f5) >>> 0; return ((a ^ b) >>> 0) / 4294967296; };
}

function bsvHud() {
  const css = document.createElement('style');
  css.textContent = 'body{margin:0;background:#050507;overflow:hidden;color:#f4f5fa;font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}' +
    '.mono{font-family:ui-monospace,"SF Mono",Menlo,Consolas,monospace}' +
    '#hud{position:fixed;left:20px;top:18px;max-width:min(420px,calc(100vw - 40px));pointer-events:none}' +
    '#hud .k{font:600 11px/1 ui-monospace,Menlo,monospace;letter-spacing:.14em;text-transform:uppercase;color:#b07cff}' +
    '#hud h1{margin:10px 0 6px;font:800 clamp(30px,6vw,52px)/1 system-ui,sans-serif;letter-spacing:-.03em}' +
    '#hud h1 i{font-style:normal;background:linear-gradient(90deg,#9945ff,#3fb6c8,#14f195);-webkit-background-clip:text;background-clip:text;color:transparent}' +
    '#hud p{margin:0 0 10px;color:#a2a9be}' +
    '.chips{display:flex;flex-wrap:wrap;gap:6px}' +
    '.chip{font:500 11px/1 ui-monospace,Menlo,monospace;padding:5px 7px;border-radius:5px;border:1px solid;white-space:nowrap}' +
    '.live{color:#14f195;border-color:#14f19566;background:#14f19514}.pre{color:#b07cff;border-color:#9945ff66;background:#9945ff14}' +
    '.no{color:#8d94ab;border-color:#32364a;background:#11131e}' +
    '#card{position:fixed;left:20px;bottom:18px;background:#0e1016e6;border:1px solid #22252f;border-radius:12px;padding:12px 14px;max-width:min(380px,calc(100vw - 40px))}' +
    '#card .k{font:600 10px/1 ui-monospace,Menlo,monospace;letter-spacing:.14em;color:#8d94ab;margin-bottom:8px}' +
    '#card .row{display:flex;gap:8px}' +
    '#card input{flex:1;min-width:0;height:38px;background:#07080c;color:#f4f5fa;border:1px solid #22252f;border-radius:8px;padding:0 10px;font:13px ui-monospace,Menlo,monospace}' +
    '#card button{height:38px;padding:0 16px;border:0;border-radius:999px;font:700 13px system-ui,sans-serif;color:#06160f;background:linear-gradient(90deg,#9945ff,#14f195);cursor:pointer}' +
    '#card small{display:block;margin-top:8px;color:#8d94ab;font-size:12px}' +
    '#tip{position:fixed;right:20px;bottom:18px;font:500 11px ui-monospace,Menlo,monospace;letter-spacing:.08em;color:#8d94ab;text-align:right}' +
    '@media(max-width:640px){#tip{display:none}}';
  document.head.appendChild(css);
  const hud = document.createElement('div'); hud.id = 'hud';
  hud.innerHTML = '<div class="k">BitSOLvm · Bitmap district</div><h1>Resolving<i>.</i></h1><p>Reading the block from Bitcoin…</p><div class="chips"><span class="chip pre">◐ Resolving</span></div>';
  const card = document.createElement('div'); card.id = 'card';
  card.innerHTML = '<div class="k">LIVE HAUHAU TERMINAL</div><div class="row"><input readonly aria-label="Live HauHau terminal address" value="' + TERMINAL_URL + '"><button>Copy link</button></div><small>Opens off-chain in a normal tab. Nothing here signs or sends.</small>';
  const inp = card.querySelector('input'), btn = card.querySelector('button');
  inp.onfocus = () => inp.select();
  btn.onclick = async () => { inp.focus(); inp.select(); try { await navigator.clipboard.writeText('https://' + TERMINAL_URL); btn.textContent = 'Copied'; } catch (e) { btn.textContent = 'Press ⌘C'; } };
  const tip = document.createElement('div'); tip.id = 'tip';
  document.body.append(hud, card, tip);
  return { hud, tip };
}

function ocmCallback() {
  const ui = bsvHud();
  const W = () => window.innerWidth, H = () => window.innerHeight;
  const renderer = new THREE.WebGLRenderer({ antialias: !0 });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(W(), H());
  document.querySelector('#scene').appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x050507);
  scene.fog = new THREE.FogExp2(0x050507, 0.012);
  const camera = new THREE.PerspectiveCamera(45, W() / H(), 0.5, 400);
  scene.add(new THREE.AmbientLight(0x3a2a66, 1.5));
  const key = new THREE.DirectionalLight(0xffffff, 1.05); key.position.set(30, 60, 20); scene.add(key);
  const btcLight = new THREE.PointLight(0x14f195, 1.4, 90); btcLight.position.set(0, 16, 0); scene.add(btcLight);
  const solLight = new THREE.PointLight(0x9945ff, 1.2, 120); scene.add(solLight);

  // VM core: lean.trading hex emblem (purple over green) around the template's torus knot.
  const core = new THREE.Group(); core.position.y = 14; scene.add(core);
  const hexMat = c => new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.45, metalness: 0.2, roughness: 0.35 });
  const hexTop = new THREE.Mesh(new THREE.TorusGeometry(7, 0.75, 8, 3, Math.PI), hexMat(0x9945ff));
  const hexBot = new THREE.Mesh(new THREE.TorusGeometry(7, 0.75, 8, 3, Math.PI), hexMat(0x14f195));
  hexTop.rotation.z = Math.PI / 6; hexBot.rotation.z = Math.PI / 6 + Math.PI;
  const emblem = new THREE.Group(); emblem.add(hexTop, hexBot);
  const knot = new THREE.Mesh(new THREE.TorusKnotGeometry(3, 0.7, 220, 20, 2, 3),
    new THREE.MeshStandardMaterial({ color: 0xf4f5fa, emissive: 0x9945ff, emissiveIntensity: 0.18, metalness: 0.5, roughness: 0.3 }));
  const cage = new THREE.Mesh(new THREE.IcosahedronGeometry(9.5, 1),
    new THREE.MeshBasicMaterial({ color: 0x14f195, wireframe: !0, transparent: !0, opacity: 0.12 }));
  core.add(emblem, knot, cage);

  // Ground: district plate and grid.
  const grid = new THREE.GridHelper(120, 60, 0x9945ff, 0x161925); grid.position.y = -0.01; scene.add(grid);

  let city = null, beams = null, state = { n: 0, height: null, hash: null, rnd: Math.random, hi: 0 };

  function build(n, rnd) {
    n = Math.max(1, Math.min(n, 4096));
    const side = Math.ceil(Math.sqrt(n)), gap = 1.35, half = (side - 1) * gap / 2;
    const geo = new THREE.BoxGeometry(1, 1, 1); geo.translate(0, 0.5, 0);
    const mat = new THREE.MeshStandardMaterial({ metalness: 0.35, roughness: 0.5 });
    const mesh = new THREE.InstancedMesh(geo, mat, n);
    const m = new THREE.Matrix4(), c = new THREE.Color(), pal = [0x9945ff, 0x3fb6c8, 0x14f195, 0x1a1d27];
    const data = [];
    for (let i = 0; i < n; i++) {
      // parcel i sits on a centre-out square spiral so index 0 (coinbase) is the heart of the district
      const r = Math.floor((Math.sqrt(i) + 1) / 2), k = i - (2 * r - 1) * (2 * r - 1);
      let x = 0, z = 0;
      if (r) { const s = 2 * r, e = Math.floor(k / s), t = k % s;
        [x, z] = [[r, -r + 1 + t], [r - 1 - t, r], [-r, r - 1 - t], [-r + 1 + t, -r]][e] || [r, -r]; }
      const h = i === 0 ? 9 : 0.4 + Math.pow(rnd(), 3) * 7, base = h;
      data.push({ x: x * gap, z: z * gap, h: base, ph: rnd() * 6.28 });
      m.makeScale(0.9, base, 0.9); m.setPosition(x * gap, 0, z * gap); mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, c.setHex(i === 0 ? 0xf4f5fa : pal[(rnd() * 4) | 0]));
    }
    mesh.userData = data; scene.add(mesh);
    // Shard beams: parcels -> VM core
    const cnt = 160, pos = new Float32Array(cnt * 3), seeds = [];
    for (let i = 0; i < cnt; i++) seeds.push({ p: data[(rnd() * n) | 0], t: rnd() });
    const bg = new THREE.BufferGeometry(); bg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const pts = new THREE.Points(bg, new THREE.PointsMaterial({ color: 0x14f195, size: 0.35, transparent: !0, opacity: 0.9 }));
    pts.userData = seeds; scene.add(pts);
    return [mesh, pts, half];
  }

  function show(info) {
    if (city) { scene.remove(city); scene.remove(beams); }
    let half;
    [city, beams, half] = build(state.n, state.rnd);
    grid.scale.setScalar(Math.max(0.6, (half * 2 + 8) / 120));
    ui.hud.innerHTML = '<div class="k">BitSOLvm · Bitmap district</div><h1>' +
      (state.height != null ? state.height + '<i>.bitmap</i>' : 'District<i>.</i>') + '</h1>' + info;
  }

  (async () => {
    const d = await bsvDistrict();
    const blk = d && await bsvBlock(d.height);
    if (d && blk && /^[0-9a-f]{64}$/.test(blk.hash)) {
      Object.assign(state, { height: d.height, hash: blk.hash, n: blk.txs || 256, rnd: bsvRng(blk.hash) });
      show('<p>Every tower is a parcel: one transaction in block ' + d.height.toLocaleString() + '. Shards flow to the VM core.</p>' +
        '<div class="chips"><span class="chip live">● Live · on-chain</span>' +
        '<span class="chip ' + (d.source.startsWith('parent') ? 'live">✓ District from ' : 'no">○ District: ') + d.source + '</span>' +
        '<span class="chip no">' + (blk.txs ? blk.txs.toLocaleString() + ' parcels' : '– Parcel count unknown') + '</span></div>' +
        '<p class="mono" style="margin-top:10px;font-size:12px">' + blk.hash.slice(0, 12) + '…' + blk.hash.slice(-8) +
        (blk.time ? ' · ' + new Date(blk.time * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '') +
        (blk.txs > 4096 ? ' · first 4,096 drawn' : '') + '</p>');
    } else {
      Object.assign(state, { n: 400, rnd: bsvRng('5eedb175011c0ffee0ddba11bad5eed5eedb175011c0ffee0ddba11bad5eed') });
      show('<p>Open this inscription in an Ordinals viewer to read its block from Bitcoin.</p>' +
        '<div class="chips"><span class="chip pre">◐ Preview</span><span class="chip no">– No block data</span></div>');
    }
  })();

  addEventListener('resize', () => { camera.aspect = W() / H(); camera.updateProjectionMatrix(); renderer.setSize(W(), H()); });
  let drag = null, yaw = 0.6, pitch = 0.5, zoom = 1;
  renderer.domElement.addEventListener('pointerdown', e => drag = [e.clientX, e.clientY, yaw, pitch]);
  addEventListener('pointerup', () => drag = null);
  addEventListener('pointermove', e => { if (drag) { yaw = drag[2] - (e.clientX - drag[0]) * 0.006; pitch = Math.max(0.12, Math.min(1.35, drag[3] + (e.clientY - drag[1]) * 0.004)); } });
  renderer.domElement.addEventListener('wheel', e => { e.preventDefault(); zoom = Math.max(0.45, Math.min(2.2, zoom * (1 + e.deltaY * 0.001))); }, { passive: !1 });

  const m4 = new THREE.Matrix4(), clock = new THREE.Clock();
  function animate() {
    requestAnimationFrame(animate);
    const t = clock.getElapsedTime();
    if (!drag) yaw += 0.0018;
    const span = city ? Math.sqrt(state.n) * 1.35 : 30, dist = (22 + span * 1.15) * zoom;
    camera.position.set(Math.sin(yaw) * Math.cos(pitch) * dist, 4 + Math.sin(pitch) * dist, Math.cos(yaw) * Math.cos(pitch) * dist);
    camera.lookAt(0, 6, 0);

    knot.rotation.x += 0.01; knot.rotation.y += 0.013; emblem.rotation.y += 0.006;
    cage.rotation.y -= 0.004; cage.rotation.z += 0.002;
    core.position.y = 14 + Math.sin(t * 0.8) * 0.8;
    solLight.position.set(Math.sin(t * 0.4) * 40, 20, Math.cos(t * 0.4) * 40);

    if (city) {
      const data = city.userData, wave = (t * 9) % (span * 0.75 + 12);
      for (let i = 0; i < data.length; i++) {
        const p = data[i], r = Math.hypot(p.x, p.z), w = Math.exp(-Math.pow(r - wave, 2) * 0.08);
        const h = p.h * (1 + 0.06 * Math.sin(t * 1.3 + p.ph)) + w * 2.2;
        m4.makeScale(0.9, h, 0.9); m4.setPosition(p.x, 0, p.z); city.setMatrixAt(i, m4);
      }
      city.instanceMatrix.needsUpdate = !0;
      const a = beams.geometry.attributes.position.array, s = beams.userData;
      for (let i = 0; i < s.length; i++) {
        const q = s[i]; q.t += 0.004 + (i % 7) * 0.0006; if (q.t > 1) { q.t = 0; q.p = data[(state.rnd() * data.length) | 0]; }
        const u = q.t, e = u * u * (3 - 2 * u), top = q.p.h;
        a[i * 3] = q.p.x * (1 - e) + Math.sin(u * 9 + i) * (1 - u) * 0.6;
        a[i * 3 + 1] = top + (core.position.y - top) * e + Math.sin(u * Math.PI) * 4;
        a[i * 3 + 2] = q.p.z * (1 - e);
      }
      beams.geometry.attributes.position.needsUpdate = !0;
      const hi = Math.floor(t / 2.5) % data.length;
      if (state.height != null && hi !== state.hi) { state.hi = hi; ui.tip.textContent = 'PARCEL · ' + hi + '.' + state.height + '.bitmap'; }
      else if (state.height == null) ui.tip.textContent = 'DRAG TO ORBIT · SCROLL TO ZOOM';
    }
    renderer.render(scene, camera);
  }
  animate();
}
