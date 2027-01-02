// Navegar em AR: o motor, sem ecrãs. Quem o usa lê "view" e chama os métodos.
//
//   locate (a câmara descobre onde se está) -> found -> walk -> change (escadas) -> walk ... -> arrive
//
// A linha fica presa ao mapa. Enquanto se anda, a câmara volta a confirmar a posição e a linha desliza para o sítio certo.
import { Calibrator } from '../ar/calibrator.js';
import { HitTester } from '../ar/floor.js';
import { JumpWatch, bridge, describeJump, yawChange } from '../ar/jump.js';
import { drawRibbon, drawTarget } from '../ar/ribbon.js';
import { camPose, clearChildren, enterAR, onTick, sceneReady, trackingState } from '../ar/scene.js';
import { drawWalls } from '../ar/walls.js';
import { WorldTransform } from '../ar/world.js';
import { log } from '../core/api.js';
import { Alignment, angleDiff, blendAlign, dist } from '../core/geometry.js';
import { speak, vibrate } from '../core/ui.js';
import { TurnCheck } from '../sensors/gyro.js';
import { Motion } from '../sensors/motion.js';
import { COMPASS, VisualMatch, arRestarted, confirms, grabLoad, knownAlign, settleTick } from '../localization/visual.js';
import { floorOf, splitLegs } from '../map/floors.js';
import { byId, hasPos } from '../map/graph.js';
import { compass } from '../sensors/compass.js';
import { alignFromQr } from '../qr/look.js';
import { QrReader } from '../qr/reader.js';
import { findQr, qrAnchors } from '../qr/anchors.js';
import { COLOR, onColor } from '../ui/icons.js';
import { to as toThe } from '../ui/words.js';
import { Reserve } from './reserve.js';
import { nearestLeg, remainingLength } from './route.js';
import { routeFromHere, stepsAhead, wayAhead } from './steps.js';

const HAND = 1.35;  // altura do telemóvel ao chão (m), até se ver o chão
const CLIMB = 2.4;  // subir ou descer isto (m) = mudou de piso
const AWAY_MS = 3000; // ...e ficar lá este tempo
const FRESH_MS = 15000; // reconhecido até isto depois de o AR (re)começar: posição provisória
const LEARN_MS = 20000, LEARN_M = 10; // depois de reconhecer com certeza, o AR leva a posição até aqui sem se desviar
const RESERVE_MS = 300; // sem AR isto: passa a seguir-se pelos passos e pela rotação do telemóvel (navigation/reserve.js)
const BUILD = 'v27'; // um número que sobe: as horas antigas iam à frente do relógio // mudar quando se muda a navegação: aparece no registo
const SURE = 250;   // detalhes a partir dos quais uma correção se segue por inteiro
const SPLASH = 2200; // ms do ecrã "Estás no piso..."
const paint = (f) => ({ color: COLOR[f] ?? COLOR[0], on: onColor(f) });

// data: { version, map, clouds, trails, walls }; hooks: { change(), left() }
export async function createNavigator(scene, root, data, hooks) {
  await sceneReady(scene);
  const { map } = data, N = byId(map), view = { screen: null, mute: false }, world = new WorldTransform(root.object3D), watch = new JumpWatch();
  let running = false, entering = false, dest = null;
  let search = null, around = null, calib = null, north = null;
  let align = null, goal = null, lastFix = 0, strong = false; // goal: alinhamento para onde a linha está a deslizar
  let trusted = false, anyFloor = true;        // a posição é de confiança? ainda pode ser qualquer piso?
  let legs = [], leg = 0, pts = [], points = [], next = 1, whole = 0; // pts: troço deste piso no mapa; points: o mesmo no AR
  let climb = null, legY = null, off = 0, splash = 0, said = '', walked = 0, lastRaw = null;
  let hit = null, floorY = 0, nextShow = 0;
  const qrReader = new QrReader(scene);
  let qrReturn = null, lastQr = null;

  const show = (screen, more = {}) => { Object.assign(view, { screen }, more); hooks.change(); };
  const say = (text) => { if (!view.mute) speak(text); };
  const here = (raw = camPose(scene)) => align.toMap(world.toScene(raw));
  const floor = () => legs[leg].floor;
  const last = () => leg === legs.length - 1;
  const look = (opts = {}) => new VisualMatch(scene, { ...opts, where: () => ({ ...opts.where?.(), version: data.version }) }); // o servidor procura na mesma versão do mapa

  // ---------- entrar e sair ----------
  async function enter(id) {
    dest = id; await compass.start(); entering = true;
    try { await enterAR(scene); } finally { entering = false; }
  }
  scene.addEventListener('enter-vr', () => {
    if (!entering || !scene.is('ar-mode')) return;
    qrReturn = null; lastQr = null; qrReader.reset(); view.hasQr = qrAnchors(map).length > 0;
    running = true; align = null; goal = null; trusted = false; anyFloor = true; climb = null; legY = null; off = 0; said = ''; lastFix = 0; strong = false; doubt = false; walked = 0; lastRaw = null; north = null; legs = []; pts = []; points = [];
    world.reset(); watch.reset(); clearChildren(root);
    hit = new HitTester(scene); hit.init();
    healthAt = 0; teaching = false; freshAt = performance.now(); arRestarted(freshAt); turns.reset(); turns.start(); motion.start(); good = reserve = null; blur = 0.3; root.object3D.visible = true; log(`visitante: entrou no AR (codigo ${BUILD})`); // a versão diz se o telemóvel tem o código novo
    calib = new Calibrator(scene); // a bússola só serve se a câmara não reconhecer nada
    floorY = camPose(scene).y - HAND;
    search = look();
    show('locate', { progress: 0, message: '', warn: null, unseen: false, seconds: 0, calib: 0, reserve: null, dest: N[dest].name });
  });
  scene.addEventListener('exit-vr', () => {
    if (!running) return;
    const h = watch.health(performance.now()); // o visitante saiu, ou o Chrome acabou com o AR sozinho?
    log(`visitante: saiu do AR (${leaving ? 'carregou em sair' : 'sem carregar em sair: botao de voltar, outra app ou o Chrome'}), ecra ${view.screen} | ${h.fps.toFixed(0)} fps, pior pausa ${h.gap} ms`);
    leaving = false; turns.stop(); motion.stop(); reserve = null;
    running = false; search?.stop(); around?.stop(); search = around = null; hit?.dispose(); clearChildren(root);
    qrReturn = null; qrReader.reset();
    view.screen = null; hooks.left();
  });

  // ---------- onde estou ----------
  function found(r) {
    search?.stop(); around?.stop(); search = around = null; good = null; blur = 0.3;
    align = r.align; world.reset(); trusted = true; anyFloor = false; lastFix = performance.now(); strong = r.inliers >= 150;
    // Pouco depois de o AR (re)começar ele ainda roda uns graus sozinho (16/12: +3° nos 7 s seguintes, e a linha chegou à
    // porta do Quarto 20–30 cm ao lado): a posição fica provisória e a próxima correção entra por inteiro.
    if (performance.now() - freshAt < FRESH_MS) { doubt = true; strong = false; }
    log(`visitante: reconhecido por ${r.place}, ${r.inliers} pontos, piso ${r.floor}${doubt ? ' (provisorio: o AR recomecou ha pouco)' : ''}`);
    start(r.floor ?? 0);
  }
  function openQr() {
    if (!view.hasQr || qrReturn) return;
    qrReturn = view.screen;
    qrReader.reset();
    root.object3D.visible = false;
    show('readQr', { qrNote: '' });
  }
  function closeQr() {
    if (!qrReturn) return;
    const previous = qrReturn;
    qrReturn = null; qrReader.reset(); root.object3D.visible = !reserve;
    show(previous);
  }
  function qrTick(raw, state, jump, now) {
    if (jump) qrReader.reset();
    if (jump?.kind === 'reset') onJump(jump);
    else if (jump?.kind === 'height') onHeight(jump.after.y - jump.before.y);
    const good = state === 'ok', settled = settleTick(good, now);
    if (good) hit?.update(raw.y);
    const seen = qrReader.tick(good && settled >= 1, now);
    if (!qrReader.camera.available) view.qrNote = 'O Chrome não deu acesso à câmara para ler o QR.';
    else if (!good) view.qrNote = 'Espera pelo seguimento da câmara.';
    else if (seen) {
      const local = findQr(map, seen.name);
      if (seen.error === true) view.qrNote = 'Falhou a leitura. Aponta novamente para o QR.';
      else if (!seen.ready) view.qrNote = 'Dá um pequeno passo para o lado mantendo o QR visível.';
      else if (!local) view.qrNote = 'Este QR ainda não está registado no mapa.';
      else {
        useKnownQr(local, seen, raw, now, true);
      }
    }
    if (now > nextShow) { nextShow = now + 200; hooks.change(); }
  }
  function useKnownQr(anchor, seen, raw, now, manual = false) {
    const mapped = alignFromQr(anchor, seen), f = anchor.floor;
    const routing = !!align && legs.length > 0 && !search;
    const sameFloor = routing && f === floor();
    if (!manual && routing && trusted && !doubt && !anyFloor && !sameFloor && !(climb && legs[leg + 1]?.floor === f)) return false;
    const placed = sameFloor && trusted && !doubt && !anyFloor && !reserve;
    if (!manual && placed && lastQr?.name === seen.name && now - lastQr.at < 5000) return false;
    lastQr = { name: seen.name, at: now };
    const d = routing ? dist(here(raw), mapped.toMap(raw)) : Infinity, turn = routing ? Math.abs(world.angleTo(align, mapped)) : Infinity, far = d > 2 || turn > 20;
    // Confirmado há poucos metros, o AR não se desvia tanto: ou a folha mudou de sítio, ou há um número repetido.
    if (!manual && placed && far && walked < LEARN_M) { log(`visitante: QR ${seen.name} recusado: ${d.toFixed(1)} m, ${turn.toFixed(0)} graus`); return false; }
    const agrees = strong && d < 0.15 && turn < 2; // só mantém o que a câmara já tinha confirmado
    qrReturn = null; qrReader.reset();
    if (reserve) leaveReserve();
    root.object3D.visible = true;
    log(`visitante: posição confirmada pelo QR ${seen.name}, piso ${f}`);
    if (manual || !routing || !sameFloor || !trusted || doubt || anyFloor || far) {
      lastRaw = null; legY = null; awayAt = null; floorY = hit?.floorY ?? raw.y - HAND;
      found({ align: mapped, floor: f, place: anchor.name, inliers: 0 });
    } else {
      // Durante a navegação normal, corrige a linha sem voltar ao ecrã inicial.
      around?.restart(); goal = { align: mapped, t: now }; walked = 0; blur = 0.3; lastFix = now;
    }
    strong = agrees; doubt = false; // um QR sozinho não chega para ensinar vistas novas ao servidor: isso fica para a câmara
    return true;
  }
  function autoQrTick(raw, good, now) {
    if (!view.hasQr || !['locate', 'pick', 'found', 'walk', 'change', 'noroute'].includes(view.screen)) return;
    const busy = search?.scanner.cam.busy || around?.scanner.cam.busy;
    const seen = qrReader.tick(good && raw.pitch > -55, now, { interval: !align || !trusted ? 350 : 800, capture: !busy });
    if (!seen?.ready) return;
    const anchor = findQr(map, seen.name);
    if (anchor) useKnownQr(anchor, seen, raw, now);
  }
  function pick(id) { // não reconheceu: o visitante diz em que local está, e a direção vem da bússola
    const n = N[id], pose = camPose(scene);
    search?.stop(); search = null;
    align = new Alignment({ x: n.x, z: n.z }, { x: pose.x, z: pose.z }, north ?? 0); world.reset(); trusted = false; anyFloor = false;
    start(floorOf(n));
  }
  function start(f) {
    if (!plan(f)) return;
    const m = here(), near = map.nodes.filter((n) => hasPos(n) && !n.waypoint && floorOf(n) === f).map((n) => ({ n, d: dist(n, m) })).sort((a, b) => a.d - b.d)[0];
    around = data.clouds ? look({ interval: 1500, where }) : null;
    whole = left(); splash = performance.now() + SPLASH; vibrate(60);
    draw(); show('found', { floor: f, near: near && near.d < 3 ? near.n.name : null });
    say(`A caminho ${toThe(N[dest].name).replace(/^ao /, 'do ').replace(/^à /, 'da ').replace(/^aos /, 'dos ').replace(/^às /, 'das ')}`);
  }
  // Rota a partir de onde se está
  function plan(f) {
    const r = routeFromHere(map, here(), f, dest);
    if (!r) { around?.stop(); around = null; show('noroute', { floor: f }); return false; }
    legs = splitLegs(N, r.ids); leg = 0; enterLeg(r.start);
    return true;
  }
  function enterLeg(from = null) {
    pts = legs[leg].ids.map((id) => ({ x: N[id].x, z: N[id].z }));
    if (from && dist(from, pts[0]) > 0.3) pts.unshift(from);
    next = Math.min(1, pts.length - 1); climb = null; legY = null; off = 0;
  }
  const where = () => {
    if (anyFloor) return {};
    const floors = climb ? [floor(), legs[leg + 1].floor] : [floor()];
    if (!trusted || climb) return { floors };
    const known = sure();
    if (known !== teaching) { teaching = known; log(`visitante: ${known ? 'a ensinar o servidor (sabe onde esta)' : 'deixou de ensinar'}`); }
    return { near: here(), floors, ...(known ? { known: knownAlign(world.combined(align)) } : {}) };
  };
  let teaching = false;
  let healthAt = 0, leaving = false, freshAt = 0, doubt = false, awayAt = null; // doubt: o AR rodou sozinho, falta a próxima correção // freshAt: quando o AR (re)começou
  const turns = new TurnCheck(), motion = new Motion();
  let okAt = 0, good = null, reserve = null, source = null, blur = 0.3; // good: o último fotograma com o AR bom; blur: incerteza (m) que fica das perdas até a câmara confirmar
  // Sabe mesmo onde está? Reconheceu com muitos detalhes há pouco, sem a linha a meio de uma correção: o servidor pode aprender
  const sure = () => strong && !goal && performance.now() - lastFix < LEARN_MS && walked < LEARN_M;

  // ---------- a linha ----------
  function draw() {
    clearChildren(root); world.apply();
    points = pts.map((p) => align.toXR(p));
    if (points.length > 1 && dist(points[0], points.at(-1)) + points.length > 1.2) drawRibbon(root, points, floorY, paint(floor()));
    drawWalls(root, data.walls?.[floor()], pts, align, floorY); // invisíveis: só tapam a linha
    drawTarget(root, points.at(-1), floorY, paint(last() ? floor() : legs[leg + 1].floor));
  }
  const left = (m = here(), n = next) => remainingLength(pts, n, m) + legs.slice(leg + 1).reduce((t, l) => t + l.ids.slice(1).reduce((s, id, i) => s + dist(N[l.ids[i]], N[id]), 0), 0);

  // ---------- correções pela câmara ----------
  function onFix(r) {
    const f = r.floor ?? floor();
    if (f !== floor()) { // reconheceu outro piso
      if (!anyFloor) { if (climb && f === legs[leg + 1].floor) nextLeg(); else { log(`outro piso recusado: ${r.place} ${r.inliers} pontos`); return; } }
    }
    const raw = camPose(scene), d = dist(here(), r.align.toMap(raw)), turn = Math.abs(world.angleTo(align, r.align));
    // uma correção enorme a meio do caminho é mais provavelmente um engano: exige muitos pontos
    if (trusted && !doubt && (d > 3 || turn > 30) && r.inliers < 80) { log(`correcao recusada: ${r.place} ${d.toFixed(2)} m ${turn.toFixed(1)} graus ${r.inliers} pontos`); return; }
    log(`correcao: ${r.place} ${(d * 100).toFixed(0)} cm ${turn.toFixed(1)} graus apos ${walked.toFixed(1)} m, ${r.inliers} pontos`);
    walked = 0; blur = 0.3; lastFix = performance.now(); strong = trusted ? confirms(r, d, turn) : r.inliers >= 150;
    const changed = anyFloor && f !== floor(); anyFloor = false;
    const unsure = doubt; doubt = false;
    if (!trusted || changed || d > 2 || unsure) { // estava perdido (ou o AR rodou sozinho): põe já a linha no sítio e refaz a rota
      align = r.align; world.reset(); goal = null; trusted = true;
      if (changed) forgetFloor();
      if (plan(f)) draw();
      return;
    }
    // com poucos detalhes a posição é menos certa: a linha só vai uma parte do caminho, e a correção seguinte confirma
    goal = { align: r.inliers >= SURE && !r.method ? r.align : blendAlign(world.combined(align), r.align, r.method ? 0.6 : Math.max(0.35, r.inliers / SURE), raw), t: performance.now() };
  }
  function glide(raw) { // a linha desliza em vez de saltar
    const now = performance.now(), rest = world.glide(align, goal.align, raw, Math.min(0.1, (now - goal.t) / 1000));
    goal.t = now;
    if (rest.dist < 0.01 && rest.deg < 0.2) { goal = null; next = Math.max(next, nearestOn().next); }
  }
  const nearestOn = () => { const M = Object.fromEntries(pts.map((p, i) => [i, p])); return nearestLeg(M, pts.map((_, i) => i), here()); };

  // ---------- pisos ----------
  function forgetFloor() { hit?.reset(); legY = null; floorY = camPose(scene).y - HAND; }
  function nextLeg() {
    const target = legs[leg + 1].floor;
    leg++; enterLeg(); forgetFloor(); draw(); vibrate(80);
    log(`visitante: piso ${target}`); say(`Piso ${target}`); show('walk');
  }
  function stairs(raw, c) {
    const target = legs[leg + 1].floor, d = dist(c, points.at(-1));
    if (!climb) {
      if (d > 1.2) return false;
      climb = { y: raw.y }; vibrate([80, 60, 80]); say(`${target > floor() ? 'Sobe' : 'Desce'} ao piso ${target}`);
    }
    const rise = (raw.y - climb.y) * Math.sign(target - floor());
    if (rise >= CLIMB * Math.abs(target - floor())) { nextLeg(); return true; }
    if (d > 4 && Math.abs(rise) < 1) { climb = null; show('walk'); return false; } // afastou-se sem subir
    if (view.screen !== 'change') show('change', { from: floor(), to: target });
    return true;
  }
  // Mudou de piso por umas escadas que não eram as da rota? Só se a altura ficar diferente uns segundos: depois de vários
  // saltos do AR seguidos a altura baralhava-se e dava "mudou de piso" sem sair do sítio (M21, 15/12 17:04).
  function otherFloor(raw) {
    legY ??= raw.y;
    if (climb || anyFloor || Math.abs(raw.y - legY) < CLIMB) { awayAt = null; return; }
    awayAt ??= performance.now();
    if (performance.now() - awayAt < AWAY_MS) return;
    anyFloor = true; trusted = false; legY = null; awayAt = null; log('visitante: mudou de piso fora da rota');
  }

  // ---------- o AR rodou sozinho (o giroscópio não rodou o mesmo) ----------
  // A linha pode ter ficado uns graus torta. Como num salto, mas sem mexer na linha: deita fora as fotos e a resposta que
  // esperava confirmação, deixa de ensinar o servidor, espera que o AR assente, e a próxima correção vale por inteiro.
  function onTurned(t, now) {
    lastQr = null; qrReader.reset();
    search?.restart(); around?.restart(); arRestarted(now);
    strong = false; lastFix = 0; legY = null; awayAt = null; if (trusted) doubt = true; // a altura também volta a contar daqui
  }

  // ---------- o AR perdeu-se e mudou de referência ----------
  function onHeight(rise) { floorY += rise; hit?.reset(); if (legY !== null) legY += rise; if (climb) climb.y += rise; if (points.length) draw(); }
  function onJump(j, moved) { // moved: quanto o telemóvel se mexeu durante a perda, pelos sensores
    lastQr = null; qrReader.reset();
    const { before, after } = j, jump = bridge(before, after, moved), g = grabLoad(); freshAt = performance.now(); arRestarted(freshAt); turns.reset(); motion.restart();
    log(`AR mudou de referencia: ${Math.hypot(after.x - before.x, after.z - before.z).toFixed(1)} m, ${jump.rise.toFixed(1)} m em altura, ${jump.turn.toFixed(0)} graus | ${describeJump(j, `, ${g.n} fotos em 5 s (pior ${g.worst} ms), ecra ${view.screen}`)}`);
    search?.restart(); around?.restart();
    if (!align) { calib = new Calibrator(scene); return; }
    world.follow(jump); onHeight(jump.rise); legY = null; awayAt = null; // a altura de referência recomeça no AR novo
    goal = null; lastRaw = null; trusted = false; lastFix = 0; strong = false; vibrate([80, 60, 80]);
  }

  // ---------- sem AR: os passos e a rotação do telemóvel ----------
  // Só entra com a rotação dos sensores já confirmada pelo AR. Sem giroscópio fica tudo como antes.
  function keepGood(raw, now) {
    const h = raw.pitch > -60 && raw.pitch < 60 ? align.headingToMap(raw.angle - world.psi) : null, yaw = [...motion.yaw];
    const facing = h !== null ? { h, yaw } : good?.facing; // a apontar para o chão a direção não presta: vale a última
    good = { raw, t: now, m: here(raw), steps: motion.walk.count, yaw, facing };
  }
  function enterReserve(now) {
    if (!good?.facing || now - good.t < RESERVE_MS || climb || !points.length || !['walk', 'found'].includes(view.screen) || !motion.ready(now)) return;
    source = motion.best;
    const yaw = source.sign * good.yaw[source.i], h = good.facing.h + yaw - source.sign * good.facing.yaw[source.i];
    reserve = new Reserve(pts, good.m, h, good.steps, yaw, blur);
    root.object3D.visible = false; // sem AR a linha ficava a flutuar no sítio errado
    if (view.screen === 'found') show('walk');
    log(`sem AR: sigo pelos sensores, ${reserve.rail ? 'no caminho' : 'fora do caminho'} | ${motion.summary()}`);
  }
  function leaveReserve() { blur = Math.max(blur, reserve.error); reserve = null; view.reserve = null; root.object3D.visible = true; lastRaw = null; }
  const holed = () => source.i < 2 && motion.holeAt > good.t; // faltaram leituras do giroscópio: a rotação já não presta
  function onReserve(now) {
    if (holed()) { log('sem AR: faltaram leituras dos sensores, deixo de os seguir'); leaveReserve(); good = null; return; }
    reserve.update(motion.walk.count, motion.heading(source), motion.stride);
    const m = reserve.rail ? reserve.point(reserve.s) : reserve.here;
    view.reserve = reserve.sure ? 'steps' : 'lost';
    if (reserve.sure) instructions(m, reserve.heading, 0, reserve.next); else view.now = { kind: 'wait' };
  }
  // O AR voltou. Devolve o salto a tratar (ou null) e quanto o telemóvel se mexeu entretanto
  function backFromReserve(raw, jump, now) {
    reserve.update(motion.walk.count, motion.heading(source), motion.stride);
    const r = reserve, before = { ...good.raw, t: good.t }, at = here(raw), ar = { moved: { x: at.x - good.m.x, z: at.z - good.m.z }, turn: yawChange(before.q, raw.q) };
    const still = Math.hypot(ar.moved.x, ar.moved.z) < 0.3 && Math.abs(angleDiff(ar.turn, 0)) < 5; // o AR voltou à mesma pose: é a mesma referência (ver ar/loss.js)
    const same = jump?.kind !== 'reset' && (still || r.agrees(ar)), moved = r.motion(world.combined(align).delta);
    log(`AR voltou apos ${((now - good.t) / 1000).toFixed(1)} s: sensores ${Math.hypot(r.moved.x, r.moved.z).toFixed(1)} m (${r.steps - r.steps0} passos) e ${r.turn.toFixed(0)} graus, AR ${Math.hypot(ar.moved.x, ar.moved.z).toFixed(1)} m e ${ar.turn.toFixed(0)} graus: ${same ? 'mesma referencia' : 'referencia nova, vale a dos sensores'}`);
    leaveReserve();
    if (same) { if (trusted) doubt = true; strong = false; lastFix = 0; motion.restart(); return { jump }; } // a próxima correção entra por inteiro
    return { jump: { kind: 'reset', before, after: { ...raw, t: now }, dt: (now - before.t) / 1000, ...watch.health(now), lost: (now - before.t) / 1000 }, moved };
  }

  // ---------- seguir o percurso ----------
  function guide(raw, photoFrame = true) {
    if (around && photoFrame) { around.tick(floorY, raw.angle, raw); const r = around.take(); if (r) onFix(r); if (!running || !points.length) return; }
    if (goal) glide(raw);
    if (lastRaw) walked += dist(raw, lastRaw);
    lastRaw = raw;
    const now = performance.now(), c = world.toScene(raw), m = align.toMap(c), fy = hit?.floorY;
    if (!climb && fy != null && Math.abs(fy - floorY) > 0.05) { floorY = fy; draw(); }
    otherFloor(raw);
    if (view.screen === 'found') { if (now < splash) return; show('walk'); }
    if (view.screen === 'arrive') return;
    if (!last() && stairs(raw, c)) return;

    while (next < pts.length - 1 && (dist(c, points[next]) < 0.9 || nearestOn().next > next)) next++;
    if (last() && dist(c, points.at(-1)) < 1) { vibrate([100, 80, 100]); say(`Chegaste ${toThe(N[dest].name)}`); show('arrive', { floor: floor(), id: dest }); return; }
    // fora da rota: calcula outra a partir de onde se está
    if (nearestOn().d > 1.8) { off ||= now; if (now - off > 2500) { off = 0; if (trusted && plan(floor())) { draw(); whole = Math.max(whole, left()); } } } else off = 0;
    instructions(m, align.headingToMap(raw.angle - world.psi), raw.pitch);
  }
  function instructions(m, heading, pitch, next_ = next) { // m e heading: no mapa
    const steps = stepsAhead(pts, next_, m), rest = left(m, next_);
    const ending = last() ? { kind: 'arrive' } : { kind: legs[leg + 1].floor > floor() ? 'up' : 'down', to: legs[leg + 1].floor };
    const named = steps.map((s) => (s.kind === 'end' ? { ...ending, metres: s.metres } : s));
    const away = pitch > -60 && Math.abs(angleDiff(wayAhead(pts, next_, m), heading)) > 110;
    let [now, then] = named;
    if (away) { then = now; now = { kind: 'behind' }; } else if (now.metres > 8 || now.kind === 'arrive') { if (now.kind !== 'arrive') then = now; else then = now; now = { kind: 'ahead', metres: now.metres }; }
    Object.assign(view, { floor: floor(), now, then: then ?? { kind: 'arrive', metres: rest }, left: rest, done: Math.max(0, Math.min(100, 100 * (1 - rest / (whole || 1)))), lost: !trusted && !!around, low: pitch < -45 && performance.now() - lastFix > 12000 });
    const turn = named[0], key = `${leg}/${named.length}/${turn.kind}`;
    if (!away && turn.kind !== 'arrive' && turn.metres < 3.5 && key !== said) { said = key; if (turn.kind === 'left' || turn.kind === 'right') { vibrate(120); say(turn.kind === 'left' ? 'Vira à esquerda' : 'Vira à direita'); } }
  }

  // ---------- ciclo por frame ----------
  onTick(scene, 'nav-tick', () => {
    if (!running) return;
    const raw = camPose(scene), now = performance.now(), state = trackingState(scene); let jump = watch.update(raw, state === 'ok', now), moved;
    if (qrReturn) { qrTick(raw, state, jump, now); return; }
    if (now - healthAt > 20000) { // para comparar com os saltos: como corre normalmente
      healthAt = now; const h = watch.health(now), g = grabLoad(now);
      log(`estado do AR: ${h.fps.toFixed(0)} fps, pior pausa ${h.gap} ms, ${g.n} fotos em 5 s (pior ${g.worst} ms), giroscopio ${turns.rate ? 'sim' : 'NAO'}, ecra ${view.screen}`); log(`sensores: ${motion.summary()}`);
    }
    if (align && !reserve) enterReserve(now);
    if (reserve && state !== 'ok') { qrReader.tick(false, now); onReserve(now); if (now > nextShow) { nextShow = now + 200; hooks.change(); } return; }
    if (reserve) { if (holed()) leaveReserve(); else ({ jump, moved } = backFromReserve(raw, jump, now)); }
    if (jump?.kind === 'reset') onJump(jump, moved); else if (jump?.kind === 'height') onHeight(jump.after.y - jump.before.y);
    const turned = turns.update(raw.q, state === 'ok', now);
    if (turned) onTurned(turned, now);
    if (turned) log(`AR rodou sozinho: ${turned.ar.toFixed(1)} graus no AR, ${turned.gyro.toFixed(1)} no giroscopio, em ${Math.round(turned.ms)} ms, ${((now - freshAt) / 1000).toFixed(0)} s depois de o AR (re)comecar, ecra ${view.screen}`);
    if (state === 'ok') { motion.learn(raw, now); if (align) keepGood(raw, now); } else motion.restart();
    hit?.update(raw.y);
    const settled = settleTick(state === 'ok', now); view.calib = settled < 1 ? settled : null; if (state === 'ok') okAt = now; view.unseen = now - Math.max(okAt, freshAt) > 1500; // no arranque é normal demorar um pouco
    if (calib && state === 'ok' && settled >= COMPASS) { const r = calib.tick(); if (r) { calib = null; north = r.offset; } }
    const qrWasBusy = qrReader.camera.busy;
    autoQrTick(raw, state === 'ok' && settled >= 1, now);
    const qrFrame = !qrWasBusy && qrReader.camera.busy;
    if (search && !qrFrame) {
      const r = search.tick(floorY, raw.angle, raw), s = search.scanner;
      Object.assign(view, { progress: s.coverage, sectors: s.sectors, heading: raw.angle, message: search.message, warn: search.warn, seconds: search.seconds });
      if (r) found(r);
    } else if (points.length && align && !search) guide(raw, !qrFrame);
    if (now > nextShow) { nextShow = now + 200; hooks.change(); }
  });

  return {
    view, enter, pick, openQr, closeQr,
    choose() { show('pick'); }, searchAgain() { search ||= look(); show('locate'); },
    upstairs() { if (!last()) nextLeg(); },
    toggleSound() { view.mute = !view.mute; if (view.mute) window.speechSynthesis?.cancel(); hooks.change(); },
    leave() { leaving = true; scene.exitVR(); },
  };
}
