import { AmbientLight, BufferAttribute, BufferGeometry, Color, CanvasTexture, DirectionalLight, DoubleSide, ExtrudeGeometry, Group as Node, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, NoToneMapping, Path, PCFShadowMap, PerspectiveCamera, PlaneGeometry, RepeatWrapping, Scene, ShadowMaterial, Shape, SRGBColorSpace, Texture, Vector3, WebGLRenderer, WebGLRenderTarget, type Material } from 'three';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import type { Cut, Panel } from './art';
import { SPREADS } from './scenes';

const UNIT = 1 / 100, LEAF = 26, SHEET = 15, PAVED = 5.6, WIDE = 90, HALF = Math.PI / 2;
/** What the page tells the book: which spread (fractions are a leaf mid-turn) and where the crease sits on screen. */
export type Pose = { progress: number; crease: number; lean: number; look: number; ride: number };
type Built = { node: Node; clock?: { hour: Mesh; minute: Mesh }; riders: { mesh: Mesh; x: number; way: number }[] };

/** Let the browser draw and answer input before the next piece of work. */
const pause = () => new Promise<void>(done => { if ('requestIdleCallback' in window) requestIdleCallback(() => done(), { timeout: 200 }); else setTimeout(done, 16); });
async function picture(svg: string) {
  const image = new Image(); image.decoding = 'async';
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); await image.decode(); return image;
}
function outline(d: string) {
  const paths = new SVGLoader().parse(`<svg xmlns="http://www.w3.org/2000/svg"><path fill-rule="evenodd" d="${d}"/></svg>`).paths;
  return paths.flatMap(path => path.toShapes()).map(shape => { const { shape: rim, holes } = shape.extractPoints(8); const cut = new Shape(rim); cut.holes.push(...holes.map(points => new Path(points))); return cut; });
}
export class PaperBook {
  private renderer: WebGLRenderer; private scene = new Scene(); private camera = new PerspectiveCamera(24, 1, 1, 120);
  private sun = new DirectionalLight('#fff3dc', 2.5);
  private spreads = new Map<number, Built>(); private building = new Map<number, Promise<void>>();
  private leaf: Mesh<PlaneGeometry, MeshBasicMaterial[]>; private floors: Mesh<PlaneGeometry, MeshBasicMaterial>[] = [];
  private rim: Mesh; private shades: Mesh[] = []; private tiles = new Texture(); private bands: Mesh<PlaneGeometry, MeshBasicMaterial>[] = []; private water: Texture | null = null; private paving: { short: PlaneGeometry; long: PlaneGeometry; tall: PlaneGeometry } | null = null;
  private target: Pose = { progress: 0, crease: .62, lean: 0, look: 0, ride: 0 }; private now: Pose = { ...this.target };
  private frame = 0; private last = 0; private visible = true; private disposed = false; private rise = 0; private riseSpeed = 0; private width = 1; private height = 1; private narrow = false;
  private minuteTimer = 0;
  /** The page behind the drawing, reported when it changes so CSS can paint it under the headline. */
  onBack: (color: string) => void = () => {};
  onReady: () => void = () => {};
  onFrame: (pose: Pose) => void = () => {};
  constructor(private canvas: HTMLCanvasElement, private still = false) {
    this.renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
    this.renderer.toneMapping = NoToneMapping; this.renderer.outputColorSpace = SRGBColorSpace; this.renderer.setClearColor(0, 0);
    this.renderer.shadowMap.enabled = true; this.renderer.shadowMap.type = PCFShadowMap;
    this.sun.position.set(-9, 15, 17); this.sun.target.position.set(0, 0, 1.5); this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048); this.sun.shadow.bias = -.0012; this.sun.shadow.normalBias = .015; this.sun.shadow.radius = 3;
    Object.assign(this.sun.shadow.camera, { left: -14, right: 14, top: 11, bottom: -11, near: 2, far: 50 });
    this.scene.add(this.sun, this.sun.target, new AmbientLight('#e8ecf5', 1.75));
    const plane = new PlaneGeometry(WIDE, LEAF); plane.translate(0, LEAF / 2, 0);
    const sheet = new PlaneGeometry(WIDE, 1); sheet.translate(0, .5, 0);
    this.leaf = new Mesh(sheet, [new MeshBasicMaterial(), new MeshBasicMaterial()]);
    // Two faces: the page we leave, and on its reverse the floor of the page we enter.
    sheet.addGroup(0, 6, 0); sheet.addGroup(0, 6, 1);
    this.leaf.material[0].side = 0; this.leaf.material[1].side = 1; this.leaf.renderOrder = -2; this.scene.add(this.leaf);
    const rim = new Mesh(new PlaneGeometry(WIDE, .09), new MeshBasicMaterial({ color: '#f8f3e8', side: DoubleSide })); this.rim = rim; rim.matrixAutoUpdate = false; this.scene.add(rim);
    for (let i = 0; i < 2; i++) {
      const floor = new Mesh(plane, new MeshBasicMaterial({ side: DoubleSide })); floor.renderOrder = -3; floor.material.visible = i > 0; // CSS paints the open page's plain paper; only its pavement is drawn here
      this.floors.push(floor); this.scene.add(floor);
    }
    for (let i = 0; i < 4; i++) {
      const shade = new Mesh(plane, new ShadowMaterial({ color: '#16241d', opacity: .3, side: DoubleSide, depthWrite: false })); shade.receiveShadow = true; shade.renderOrder = -1; this.shades.push(shade); this.scene.add(shade);
    }
    for (const mesh of [this.leaf, ...this.floors, ...this.shades]) mesh.matrixAutoUpdate = false;
    this.minuteTimer = window.setInterval(() => { this.setClock(); this.wake(); }, 20000);
  }
  async start() {
    await this.loadFloor(); this.resize(); await this.ensure(Math.round(this.target.progress));
    if (this.disposed) return; void this.prepare();
    this.now = { ...this.target }; this.rise = this.still ? 1 : 0; this.riseSpeed = 0; this.onReady(); this.wake();
  }
  /** Build and upload the other pages in small steps while nothing is moving, so turning to one never waits for it. */
  private async prepare() {
    const here = Math.round(this.target.progress), narrow = this.narrow;
    const order = SPREADS.map((_, i) => i).filter(i => i !== here).sort((a, b) => Math.abs(a - here) - Math.abs(b - here) || b - a);
    const speck = new WebGLRenderTarget(1, 1);
    for (const index of order) {
      await this.ensure(index, true); const built = this.spreads.get(index); if (this.disposed || narrow !== this.narrow || !built) break;
      const parts: Mesh[] = []; built.node.traverse(item => { if (item instanceof Mesh) parts.push(item); });
      for (const { material } of parts) { const map = ([material].flat()[0] as MeshLambertMaterial).map; if (map) { await pause(); if (this.disposed) break; this.renderer.initTexture(map); } }
      await pause(); if (this.disposed) break;
      // One invisible pixel sends the shapes to the graphics card.
      const shown = built.node.visible; built.node.visible = true; built.node.traverse(item => { item.frustumCulled = false; });
      this.renderer.setRenderTarget(speck); this.renderer.render(this.scene, this.camera); this.renderer.setRenderTarget(null);
      built.node.visible = shown; built.node.traverse(item => { item.frustumCulled = true; });
    }
    speck.dispose();
  }
  /** Open the current page from flat again. */
  unfold() { if (!this.still) { this.rise = .02; this.riseSpeed = 0; this.wake(); } }
  set(pose: Partial<Pose>) { Object.assign(this.target, pose); if (this.still) this.now = { ...this.target }; const p = this.target.progress; void this.ensure(Math.floor(p)); void this.ensure(Math.ceil(p)); this.wake(); }
  show(value: boolean) { this.visible = value; if (value) this.wake(); else { cancelAnimationFrame(this.frame); this.frame = 0; } }
  resize() {
    const box = this.canvas.parentElement!.getBoundingClientRect(); if (!box.width || !box.height) return;
    const narrow = box.width / box.height < .82;
    this.width = box.width; this.height = box.height;
    if (narrow !== this.narrow) { this.narrow = narrow; for (const built of this.spreads.values()) this.discard(built.node); this.spreads.clear(); this.building.clear(); void this.ensure(Math.round(this.target.progress)); }
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, box.width < 760 ? 1.5 : 2)); this.renderer.setSize(box.width, box.height, false); this.wake();
  }
  dispose() {
    this.disposed = true; clearInterval(this.minuteTimer); cancelAnimationFrame(this.frame);
    for (const built of this.spreads.values()) this.discard(built.node);
    this.tiles.dispose(); this.water?.dispose(); this.renderer.dispose();
  }
  private discard(node: Node) { node.removeFromParent(); node.traverse(item => { if (item instanceof Mesh) { item.geometry.dispose(); for (const m of [item.material].flat() as Material[]) { (m as MeshLambertMaterial).map?.dispose(); m.dispose(); } } }); }
  private async loadFloor() {
    // The brand's cement tile, laid as the pavement in front of the crease.
    try {
      const tile = new Image(); tile.src = '/art/indochine-tiles.svg'; await tile.decode();
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256; const ink = canvas.getContext('2d')!; ink.fillStyle = '#ede5d3'; ink.fillRect(0, 0, 256, 256); ink.globalAlpha = .72; ink.drawImage(tile, 0, 0, 256, 256);
      this.tiles = new CanvasTexture(canvas); this.tiles.colorSpace = SRGBColorSpace; this.tiles.wrapS = this.tiles.wrapT = RepeatWrapping; this.tiles.anisotropy = 8; this.tiles.generateMipmaps = true;
      // Pages with controls on the floor leave plain paper for them; the stops are paved up to the reader's feet.
      const paved = (depth: number) => {
        const band = new PlaneGeometry(WIDE, depth); band.translate(0, depth / 2, 0);
        const uv = band.attributes.uv as BufferAttribute; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * WIDE / .8, uv.getY(i) * depth / .8);
        return band;
      };
      this.paving = { short: paved(PAVED), long: paved(SHEET), tall: paved(SHEET * 1.6) }; const band = this.paving.short;
      for (const host of [this.floors[0], this.floors[1]]) { const mesh = new Mesh(band, new MeshBasicMaterial({ map: this.tiles, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -1 })); mesh.renderOrder = -2; this.bands.push(mesh); host.add(mesh); }
      this.water = await this.river();
    } catch { /* A plain page still stands. */ }
  }
  private async river() {
    const waves = Array.from({ length: 6 }, (_, i) => `<path d="M${(i % 2) * 40 - 60} ${14 + i * 21}q20-9 40 0t40 0 40 0 40 0 40 0" fill="none" stroke="${i % 3 ? '#a9bba6' : '#f8f3e8'}" stroke-width="2.4" stroke-linecap="round" stroke-dasharray="${i % 2 ? '64 16' : '30 50'}"/>`).join('');
    const image = await picture(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="256" viewBox="0 0 160 128"><rect width="160" height="128" fill="#5f8076"/>${waves}</svg>`);
    const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 256; canvas.getContext('2d')!.drawImage(image, 0, 0);
    const map = new CanvasTexture(canvas); map.colorSpace = SRGBColorSpace; map.wrapS = map.wrapT = RepeatWrapping; map.anisotropy = 8; map.repeat.set(.32, .4); return map;
  }
  private async dragon(piece: Cut) {
    const source = await (await fetch('/art/dragon.svg')).text(), drawing = new DOMParser().parseFromString(source, 'image/svg+xml').querySelector('#artwork')!;
    drawing.setAttribute('color', '#d9b667'); drawing.setAttribute('stroke-width', '19');
    const image = await picture(`<svg xmlns="http://www.w3.org/2000/svg" width="1660" height="727" viewBox="100 25 1245 545">${new XMLSerializer().serializeToString(drawing)}</svg>`);
    const canvas = document.createElement('canvas'); canvas.width = 1660; canvas.height = 727; canvas.getContext('2d')!.drawImage(image, 0, 0);
    const map = new CanvasTexture(canvas); map.colorSpace = SRGBColorSpace; map.anisotropy = 4;
    const mesh = new Mesh(new PlaneGeometry(12.45, 5.45), new MeshLambertMaterial({ map, alphaTest: .45, alphaToCoverage: true, side: DoubleSide, flatShading: true }));
    mesh.position.set(piece.x || 0, piece.y || 0, piece.z); mesh.scale.setScalar(piece.s || 1); mesh.castShadow = true; return mesh;
  }
  private ensure(index: number, gently = false) {
    if (index < 0 || index >= SPREADS.length) return Promise.resolve();
    let job = this.building.get(index);
    if (!job) { const narrow = this.narrow; job = this.make(index, gently).then(built => { if (this.disposed || narrow !== this.narrow) { this.discard(built.node); return; } this.spreads.set(index, built); this.scene.add(built.node); this.setClock(); this.wake(); }); this.building.set(index, job); }
    return job;
  }
  private async make(index: number, gently: boolean): Promise<Built> {
    const node = new Node(); node.matrixAutoUpdate = false; node.visible = false; let clock: Built['clock']; const riders: Built['riders'] = [];
    for (const group of SPREADS[index].groups(this.narrow)) {
      const holder = new Node(); holder.position.set(group.x || 0, 0, group.z || 0); holder.scale.setScalar(group.s || 1); node.add(holder);
      const add = async (piece: Cut | Panel) => {
        if ('panel' in piece) { holder.add(this.panel(piece)); return; }
        const mesh = piece.dragon ? await this.dragon(piece) : await this.cut(piece, (group.s || 1) * (piece.s || 1)); holder.add(mesh);
        if (piece.ride) riders.push({ mesh, x: piece.x || 0, way: piece.ride });
        if (piece.id === 'clock') {
          const hand = (w: number, h: number) => { const g = new PlaneGeometry(w, h); g.translate(0, h / 2 - .02, 0); const m = new Mesh(g, new MeshBasicMaterial({ color: '#243b32', side: DoubleSide })); m.position.set(0, 3.45, piece.z + .1); holder.add(m); return m; };
          clock = { hour: hand(.05, .15), minute: hand(.035, .22) };
        }
      };
      if (gently) for (const piece of group.pieces) { await pause(); if (this.disposed) break; await add(piece); }
      else await Promise.all(group.pieces.map(add));
    }
    return { node, clock, riders };
  }
  private panel({ panel, color }: Panel) {
    const geometry = new BufferGeometry(); geometry.setAttribute('position', new BufferAttribute(new Float32Array(panel.flatMap(([x, y, z]) => [x * UNIT, y * UNIT, z * UNIT])), 3)); geometry.setIndex([0, 1, 2, 0, 2, 3]); geometry.computeVertexNormals();
    const mesh = new Mesh(geometry, new MeshLambertMaterial({ color, side: DoubleSide, flatShading: true })); mesh.castShadow = mesh.receiveShadow = true; return mesh;
  }
  private async cut(piece: Cut, scale: number) {
    const shapes = outline(piece.d), geometry = new ExtrudeGeometry(shapes, { depth: (piece.thick ?? .06) / UNIT, bevelEnabled: false, curveSegments: 1 });
    geometry.computeBoundingBox(); const { min, max } = geometry.boundingBox!, w = max.x - min.x, h = max.y - min.y;
    const position = geometry.attributes.position, uv = geometry.attributes.uv; for (let i = 0; i < position.count; i++) uv.setXY(i, (position.getX(i) - min.x) / w, (position.getY(i) - min.y) / h);
    const density = Math.min(2.2, 1.9 * Math.max(.45, scale)), pw = Math.max(16, Math.min(2048, Math.round(w * density))), ph = Math.max(16, Math.min(2048, Math.round(h * density)));
    const image = await picture(`<svg xmlns="http://www.w3.org/2000/svg" width="${pw}" height="${ph}" viewBox="${min.x} ${-max.y} ${w} ${h}" preserveAspectRatio="none"><g transform="scale(1 -1)">${piece.art}</g></svg>`);
    const canvas = document.createElement('canvas'); canvas.width = pw; canvas.height = ph; const context = canvas.getContext('2d')!; context.fillStyle = '#f8f3e8'; context.fillRect(0, 0, pw, ph); context.drawImage(image, 0, 0, pw, ph);
    const map = new CanvasTexture(canvas); map.colorSpace = SRGBColorSpace; map.anisotropy = 4;
    const mesh = new Mesh(geometry, [new MeshLambertMaterial({ map, flatShading: true, side: DoubleSide }), new MeshLambertMaterial({ color: piece.edge || '#f3ead6', flatShading: true, side: DoubleSide })]);
    mesh.position.set(piece.x || 0, piece.y || 0, piece.z); mesh.scale.setScalar(UNIT * (piece.s || 1)); mesh.castShadow = mesh.receiveShadow = true; return mesh;
  }
  private setClock() {
    const [hour, minute] = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()).split(':').map(Number);
    for (const { clock } of this.spreads.values()) if (clock) { clock.hour.rotation.z = -(hour % 12 + minute / 60) * Math.PI / 6; clock.minute.rotation.z = -minute * Math.PI / 30; }
  }
  private wake() { if (!this.frame && this.visible && !this.disposed) { this.last = 0; this.frame = requestAnimationFrame(this.tick); } }
  private tick = (time: number) => {
    this.frame = 0; const dt = this.last ? Math.min(.05, (time - this.last) / 1000) : 1 / 60; this.last = time;
    let moving = false; const now = this.now, goal = this.target;
    for (const key of ['progress', 'crease', 'lean', 'look', 'ride'] as const) {
      const gap = goal[key] - now[key];
      if (Math.abs(gap) < .0004) now[key] = goal[key]; else { now[key] += gap * (1 - Math.exp(-dt * (key === 'lean' || key === 'look' ? 5 : 11))); moving = true; }
    }
    if (this.rise !== 1) { // Stiff paper: one small overshoot, then still.
      this.riseSpeed += ((1 - this.rise) * 42 - this.riseSpeed * 8.6) * dt; this.rise += this.riseSpeed * dt; moving = true;
      if (Math.abs(1 - this.rise) < .001 && Math.abs(this.riseSpeed) < .01) this.rise = 1;
    }
    this.draw(); if (moving && this.visible) this.frame = requestAnimationFrame(this.tick);
  };
  draw() {
    const { progress, crease, lean, look } = this.now, last = SPREADS.length - 1;
    const index = Math.min(last, Math.floor(progress + 1e-4)), t = Math.max(0, progress - index), turning = t > .0005 && index < last;
    // Ease the leaf so it leaves the back page slowly and lands softly.
    const fall = t * t * (3 - 2 * t), angle = HALF * (1 - fall);
    const dir = (a: number) => new Vector3(0, Math.sin(a), Math.cos(a));
    const up = dir(HALF), out = dir(0), leaf = dir(angle), basis = (y: Vector3, z: Vector3) => new Matrix4().makeBasis(new Vector3(1, 0, 0), y, z);
    const flat = (d: Vector3, offset: number) => { const normal = new Vector3(0, d.z, -d.y); return basis(d, normal.clone().negate()).setPosition(normal.multiplyScalar(offset)); };
    const now = this.now;
    for (const [i, { node, riders }] of this.spreads) {
      node.visible = i === index ? fall < .985 : turning && i === index + 1 && fall > .6; if (!node.visible) continue;
      // A parallel fold: every point keeps its distance along two directions, so the pop-up shuts perfectly flat.
      // The page being left folds down just ahead of the falling leaf; the next one stands up from the leaf's reverse.
      const settle = Math.max(0, (fall - .6) / .4), stand = settle * settle * (3 - 2 * settle);
      const open = i === index ? turning ? HALF * Math.pow(1 - fall, 1.25) : this.rise * (1 - lean * .055) * HALF : angle + .05 + (HALF - angle - .05) * stand;
      node.matrix.copy(basis(dir(open), i === index ? out : leaf)); if (i !== index) node.matrix.setPosition(new Vector3(0, leaf.z, -leaf.y).multiplyScalar(.07 * (1 - stand))); node.matrixWorldNeedsUpdate = true;
      for (const rider of riders) rider.mesh.position.x = rider.x + rider.way * (i === index ? now.ride : now.ride - 1.2) * 1.5;
    }
    this.leaf.visible = turning; const long = this.narrow ? SHEET * 1.6 : SHEET, stretch = new Matrix4().makeScale(1, long, 1);
    this.leaf.matrix.copy(flat(leaf, 0)).multiply(stretch); this.rim.visible = turning && fall < .97; this.rim.matrix.copy(flat(leaf, 0)); this.rim.matrix.setPosition(leaf.clone().multiplyScalar(long));
    const shade = .74 + .26 * Math.abs(Math.cos(fall * Math.PI));
    this.leaf.material[0].color.set(SPREADS[index].back).multiplyScalar(shade);
    const next = SPREADS[Math.min(last, index + 1)];
    this.floors[0].matrix.copy(flat(out, -.02)); this.floors[0].material.color.set(SPREADS[index].floor);
    // The reverse of the falling leaf is the next pavement.
    this.floors[1].visible = turning; this.floors[1].matrix.copy(flat(leaf, .015)).multiply(new Matrix4().makeScale(1, long / LEAF, 1)); this.floors[1].material.color.set(new Color(next.floor)).multiplyScalar(shade); this.floors[1].material.side = 1;
    this.leaf.material[1].visible = false;
    [SPREADS[index], next].forEach((spread, i) => { const band = this.bands[i], map = spread.water && this.water || this.tiles; if (band && band.material.map !== map) { band.material.map = map; } if (band && this.paving) { band.geometry = this.paving[!spread.paved ? 'short' : this.narrow ? 'tall' : 'long']; band.material.color.setScalar(i ? shade : 1); } });
    if (this.bands[1]) this.bands[1].scale.y = LEAF / long;
    const planes: [Vector3, number, boolean][] = [[out, .012, true], [up, -.012, true], [leaf, .035, turning], [leaf, -.02, turning]];
    planes.forEach(([d, offset, on], i) => { this.shades[i].visible = on; if (on) { this.shades[i].matrix.copy(flat(d, offset)); if (i > 1) this.shades[i].matrix.multiply(new Matrix4().makeScale(1, long / LEAF, 1)); } });
    this.onBack(turning ? next.back : SPREADS[index].back);
    // Fit the widest pop-up to the window; the crease line stays where the page asks for it.
    const aspect = this.width / this.height, wide = this.narrow ? 9.2 : Math.max(SPREADS[index].width, 11.5), tan = Math.tan(this.camera.fov * Math.PI / 360);
    const need = Math.max(wide / (2 * tan * aspect), this.narrow ? 0 : this.height < 420 ? 31 : 24), tilt = .33;
    this.camera.aspect = aspect; this.camera.position.set(look * 1.5, Math.sin(tilt) * need, Math.cos(tilt) * need + 1.5); this.camera.lookAt(look * .25, 0, 0);
    this.camera.setViewOffset(this.width, this.height, 0, (.5 - crease) * this.height, this.width, this.height);
    this.camera.updateProjectionMatrix(); this.renderer.render(this.scene, this.camera); this.onFrame(this.now);
  }
  /** Screen position of a point on the open page, for placing HTML controls over the drawing. */
  project(x: number, y: number, z: number) { const v = new Vector3(x, y, z).project(this.camera); return { x: (v.x + 1) / 2 * this.width, y: (1 - v.y) / 2 * this.height }; }
}
