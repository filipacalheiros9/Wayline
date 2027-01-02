// Paredes invisíveis: não se veem, mas tapam o que está atrás delas. Vêm do servidor (server/app/walls.py), em caixas
// [x, z, largura, fundo, altura] no referencial do mapa, com (x, z) no canto.
const REACH = 8; // só as que estão perto do percurso (m)

// Caixas que podem tapar o percurso pts. O que está longe não conta, para pesar pouco no telemóvel.
export const wallsNear = (boxes, pts, reach = REACH) => (boxes ?? []).filter(([x, z, w, d]) => pts.some((p) => Math.hypot(Math.max(x - p.x, 0, p.x - x - w), Math.max(z - p.z, 0, p.z - z - d)) < reach));

// Posição de cada caixa no AR: centro, rotação (graus, sentido dos ponteiros) e tamanho
export function placeWall([x, z, w, d, h], align) {
  const c = align.toXR({ x: x + w / 2, z: z + d / 2 }), o = align.toXR({ x: 0, z: 0 }), e = align.toXR({ x: 1, z: 0 });
  return { x: c.x, z: c.z, turn: (Math.atan2(e.z - o.z, e.x - o.x) * 180) / Math.PI, w, d, h };
}

export function drawWalls(parent, boxes, pts, align, y) {
  const near = wallsNear(boxes, pts);
  if (!near.length) return null;
  const T = window.AFRAME.THREE, e = document.createElement('a-entity'), m = new T.Matrix4(), q = new T.Quaternion(), up = new T.Vector3(0, 1, 0);
  // só profundidade, sem cor: por trás fica a imagem da câmara. Por dentro não tapa (só as faces da frente contam).
  const mesh = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1), new T.MeshBasicMaterial({ colorWrite: false }), near.length);
  near.forEach((b, i) => {
    const p = placeWall(b, align);
    q.setFromAxisAngle(up, (-p.turn * Math.PI) / 180);
    mesh.setMatrixAt(i, m.compose(new T.Vector3(p.x, y + p.h / 2, p.z), q, new T.Vector3(p.w, p.h, p.d)));
  });
  mesh.renderOrder = -1; mesh.frustumCulled = false; // tem de ser desenhada antes da linha
  e.setAttribute('class', 'walls'); e.setObject3D('mesh', mesh); parent.appendChild(e);
  return e;
}
