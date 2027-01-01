import { AmbientLight, BufferAttribute, BufferGeometry, CanvasTexture, DirectionalLight, DoubleSide, ExtrudeGeometry, Group as Node, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, NoToneMapping, Path, PCFShadowMap, PerspectiveCamera, PlaneGeometry, RepeatWrapping, Scene, ShadowMaterial, Shape, SRGBColorSpace, Texture, Vector3, WebGLRenderer, WebGLRenderTarget, type Material } from 'three';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import type { Cut, Panel } from './art';
import { SPREADS } from './scenes';

const UNIT = 1 / 100, LEAF = 26, SHEET = 15, PAVED = 5.6, WIDE = 90, HALF = Math.PI / 2, CREASE = .62;
/** What the scroll tells the book: the page on show (fractions are two pages passing), each page's crease height, and how far each page has been read. */
export type Pose = { progress: number; creases: number[]; rides: number[]; lean: number; look: number };
type Built = { node: Node; folds: Node[]; clock?: { hour: Mesh; minute: Mesh }; riders: { mesh: Mesh; x: number; way: number }[] };

/** Stiff paper standing up: one small overshoot, then still. Time is in seconds. */
const standing = (time: number) => time <= 0 ? 0 : time > 2 ? 1 : 1 - Math.exp(-4.3 * time) * (Math.cos(4.86 * time) + .885 * Math.sin(4.86 * time));
const STEP = .09, SETTLED = 3;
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
  private shades: Mesh[] = []; private tiles = new Texture(); private band: Mesh<PlaneGeometry, MeshBasicMaterial> | null = null; private water: Texture | null = null; private paving: { short: PlaneGeometry; long: PlaneGeometry; tall: PlaneGeometry } | null = null;
  private target: Pose = { progress: 0, creases: SPREADS.map(() => CREASE), rides: SPREADS.map(() => 0), lean: 0, look: 0 }; private now: Pose = structuredClone(this.target);
  /** Seconds since each page popped up. A page opens once and never folds back. */
  private ages = SPREADS.map(() => -1); private driven = SPREADS.map(() => -1); private started = false;
  private frame = 0; private last = 0; private visible = true; private disposed = false; private width = 1; private height = 1; private narrow = false;
  private minuteTimer = 0;
  onReady: () => void = () => {};
  onFailure: () => void = () => {};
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
    for (let i = 0; i < 2; i++) {
      const shade = new Mesh(plane, new ShadowMaterial({ color: '#16241d', opacity: .3, side: DoubleSide, depthWrite: false })); shade.receiveShadow = true; shade.renderOrder = -1; shade.matrixAutoUpdate = false; this.shades.push(shade); this.scene.add(shade);
    }
    this.shades[0].matrix.copy(this.sheet(0, .012)); this.shades[1].matrix.copy(this.sheet(HALF, -.012));
    this.renderer.setScissorTest(true);
    this.minuteTimer = window.setInterval(() => { this.setClock(); this.wake(); }, 20000);
  }
  async start() {
    await this.loadFloor(); this.resize(); await this.ensure(Math.round(this.target.progress));
    if (this.disposed) return; void this.prepare();
    this.now = structuredClone(this.target); this.started = true; this.onReady(); this.wake();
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
  set(pose: Partial<Pose>) { Object.assign(this.target, pose); if (this.still) this.now = structuredClone(this.target); const p = this.target.progress; void this.ensure(Math.floor(p)); void this.ensure(Math.ceil(p)); this.wake(); }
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
      this.paving = { short: paved(PAVED), long: paved(SHEET), tall: paved(SHEET * 1.6) };
      this.band = new Mesh(this.paving.short, new MeshBasicMaterial({ map: this.tiles, side: DoubleSide })); this.band.renderOrder = -2; this.band.matrixAutoUpdate = false; this.band.matrix.copy(this.sheet(0, -.02)); this.scene.add(this.band);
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
    if (!job) {
      job = this.make(index, gently).then(built => {
        if (this.disposed || this.building.get(index) !== job) { this.discard(built.node); return; }
        this.spreads.set(index, built); this.scene.add(built.node); this.setClock(); this.wake();
      }).catch(() => {
        if (this.disposed || this.building.get(index) !== job) return;
        // A failed preload can be retried when the reader reaches this page.
        // If the reader is already here, keep the illustration visible with a still.
        this.building.delete(index);
        if (Math.abs(this.target.progress - index) < 1) this.onFailure();
      });
      this.building.set(index, job);
    }
    return job;
  }
  private async make(index: number, gently: boolean): Promise<Built> {
    const node = new Node(); node.visible = false; const folds: Node[] = []; let clock: Built['clock']; const riders: Built['riders'] = [];
    for (const group of SPREADS[index].groups(this.narrow)) {
      const holder = new Node(); holder.position.set(group.x || 0, 0, group.z || 0); holder.scale.setScalar(group.s || 1);
      const fold = new Node(); fold.matrixAutoUpdate = false; fold.add(holder); node.add(fold); folds.push(fold);
      const add = async (piece: Cut | Panel) => {
        if ('panel' in piece) { holder.add(this.panel(piece)); return; }
        const mesh = piece.dragon ? await this.dragon(piece) : await this.cut(piece, (group.s || 1) * (piece.s || 1)); holder.add(mesh);
        if (piece.ride) riders.push({ mesh, x: piece.x || 0, way: piece.ride });
        if (piece.id === 'clock') {
          const hand = (w: number, h: number) => { const g = new PlaneGeometry(w, h); g.translate(0, h / 2 - .02, 0); const m = new Mesh(g, new MeshBasicMaterial({ color: '#243b32', side: DoubleSide })); m.position.set(0, 3.45, piece.z + .1); holder.add(m); return m; };
          clock = { hour: hand(.05, .15), minute: hand(.035, .22) };
        }
      };
      if (gently) for (const piece of group.pieces) { if (Math.abs(this.target.progress - index) >= 1) await pause(); if (this.disposed) break; await add(piece); }
      else await Promise.all(group.pieces.map(add));
    }
    return { node, folds, clock, riders };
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
    const near = (from: number, to: number, speed: number) => { const gap = to - from; if (Math.abs(gap) < .0004) return to; moving = true; return from + gap * (1 - Math.exp(-dt * speed)); };
    // Pages move exactly with the scroll, as the leaflets on them do; the rest eases.
    now.progress = goal.progress; now.lean = near(now.lean, goal.lean, 5); now.look = near(now.look, goal.look, 5);
    now.creases = now.creases.map((crease, i) => near(crease, goal.creases[i], 11)); now.rides = now.rides.map((ride, i) => near(ride, goal.rides[i], 11));
    this.ages.forEach((age, i) => {
      if (age < 0) { if (this.started && this.spreads.has(i) && Math.abs(now.progress - i) < .42) { this.ages[i] = 0; moving = true; } }
      else if (age < SETTLED) { this.ages[i] = age + dt; moving = true; }
    });
    this.draw(); if (moving && this.visible) this.frame = requestAnimationFrame(this.tick);
  };
  /** A sheet through the crease at an angle from the floor, lifted along its normal. */
  private sheet(angle: number, offset = 0) {
    const along = new Vector3(0, Math.sin(angle), Math.cos(angle)), normal = new Vector3(0, along.z, -along.y);
    return new Matrix4().makeBasis(new Vector3(1, 0, 0), along, normal.clone().negate()).setPosition(normal.multiplyScalar(offset));
  }
  draw() {
    const { progress } = this.now, first = Math.floor(progress + 1e-4), second = progress - first > .001 ? first + 1 : first;
    // Two pages share the window while one follows the other; the page nearer the top is drawn last so its camera answers project().
    for (let index = Math.min(SPREADS.length - 1, second); index >= first; index--) this.page(index);
    this.onFrame(this.now);
  }
  private page(index: number) {
    const { progress, creases, rides, lean, look } = this.now, spread = SPREADS[index], built = this.spreads.get(index), age = this.still ? SETTLED : this.ages[index];
    for (const { node } of this.spreads.values()) node.visible = false;
    if (built && age >= 0) {
      built.node.visible = true; this.driven[index] = Math.max(this.driven[index], Math.min(.3, rides[index]));
      // A parallel fold: every point keeps its distance along both sheets, so a pop-up lies perfectly flat before it stands.
      built.folds.forEach((fold, i) => { const rise = standing(age >= SETTLED ? SETTLED : age - i * STEP); fold.visible = rise > .01; fold.matrix.makeBasis(new Vector3(1, 0, 0), new Vector3(0, Math.sin(rise * (1 - lean * .055) * HALF), Math.cos(rise * (1 - lean * .055) * HALF)), new Vector3(0, 0, 1)); fold.matrixWorldNeedsUpdate = true; });
      for (const rider of built.riders) rider.mesh.position.x = rider.x + rider.way * this.driven[index] * 1.5;
    }
    if (this.band && this.paving) { this.band.geometry = this.paving[!spread.paved ? 'short' : this.narrow ? 'tall' : 'long']; this.band.material.map = spread.water && this.water || this.tiles; }
    // Fit the widest pop-up to the window; the crease line stays where the page asks for it.
    const aspect = this.width / this.height, wide = this.narrow ? 9.2 : Math.max(spread.width, 11.5), tan = Math.tan(this.camera.fov * Math.PI / 360);
    const need = Math.max(wide / (2 * tan * aspect), this.narrow ? 0 : this.height < 420 ? 31 : 24), tilt = .33, top = (index - progress) * this.height;
    this.camera.aspect = aspect; this.camera.position.set(look * 1.5, Math.sin(tilt) * need, Math.cos(tilt) * need + 1.5); this.camera.lookAt(look * .25, 0, 0);
    this.camera.setViewOffset(this.width, this.height, 0, (.5 - creases[index]) * this.height - top, this.width, this.height); this.camera.updateProjectionMatrix();
    const from = Math.max(0, top), to = Math.min(this.height, top + this.height);
    this.renderer.setScissor(0, this.height - to, this.width, to - from); this.renderer.render(this.scene, this.camera);
  }
  /** Screen position of a point on the open page, for placing HTML controls over the drawing. */
  project(x: number, y: number, z: number) { const v = new Vector3(x, y, z).project(this.camera); return { x: (v.x + 1) / 2 * this.width, y: (1 - v.y) / 2 * this.height }; }
}
