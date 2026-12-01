// Pruebas de las listas compartidas por libro (GitHub simulado): node test/compartir.mjs
import {
  rutaLista, fusionar, pendientesVacios, pendienteAgregarPalabra, pendienteIgnorar, pendienteRestaurar,
  hayPendientes, sincronizar, leerPublica, limpiarLista, estadoLibro,
} from '../src/compartir.js';
import { filtrar, ajustesVacios, claveHallazgo } from '../src/ajustes.js';

let fallas = 0; let n = 0;
const ok = (c, m) => { n++; if (!c) { fallas++; console.log('FALLA: ' + m); } };
const lanza = async (fn, re) => { try { await fn(); return false; } catch (e) { return re.test(e.message); } };

const HEX = 'a'.repeat(64);
const DOC = `sha256:${HEX}`;
ok(rutaLista(DOC) === `listas/${HEX}.json`, 'ruta por huella');
ok(rutaLista('archivo:x.pdf:10') === null && rutaLista('sha256:../../x') === null, 'sin huella válida no hay ruta');

// Pendientes y fusión
let p = pendientesVacios();
ok(!hayPendientes(p), 'vacío sin pendientes');
p = pendienteAgregarPalabra(p, 'kubernetes');
const ign = { clave: 'orto:oke', palabra: 'OKE', tipo: 'ortografía', motivo: 'x' };
p = pendienteIgnorar(p, ign);
ok(hayPendientes(p), 'hay pendientes');
let l = fusionar({ diccionario: ['zeta'], ignoradas: [] }, p);
ok(l.diccionario.join() === 'kubernetes,zeta' && l.ignoradas.length === 1, 'fusión agrega palabras e ignoradas');
p = pendienteRestaurar(p, 'ORTO:OKE');
ok(fusionar({ diccionario: [], ignoradas: [ign] }, p).ignoradas.length === 0, 'restaurar quita la ignorada compartida (sin distinguir mayúsculas)');
ok(limpiarLista({ diccionario: ['ok', '<script>', 5], ignoradas: [{ clave: 1 }, ign, ign] }).diccionario.join() === 'ok', 'limpia datos inválidos');
ok(limpiarLista({ ignoradas: [ign, { ...ign }] }).ignoradas.length === 1, 'sin ignoradas duplicadas');

// Filtrar con la lista del libro
const H = [
  { pagina: 1, tipo: 'ortografía', palabra: 'Kubernetes', motivo: 'x' },
  { pagina: 2, tipo: 'ortografía', palabra: 'OKE', motivo: 'x' },
  { pagina: 3, tipo: 'ortografía', palabra: 'prueva', motivo: 'x' },
];
const libro = fusionar(null, pendienteIgnorar(pendienteAgregarPalabra(pendientesVacios(), 'kubernetes'), { ...ign, clave: claveHallazgo(H[1]) }));
const r = filtrar(ajustesVacios(), H, DOC, libro);
ok(r.activos.map((h) => h.palabra).join() === 'prueva', 'la lista del libro oculta sus palabras');
ok(r.ignorados.length === 1 && r.ignorados[0].alcance === 'libro', 'ignorada compartida aparece como "libro"');
ok(filtrar(ajustesVacios(), H, 'sha256:otro', null).activos.length === 3, 'otro libro no se ve afectado');

// GitHub simulado
function github() {
  const archivos = new Map();
  let shaN = 0;
  const llamadas = [];
  const fetchFn = async (url, op = {}) => {
    llamadas.push({ url, op });
    const ruta = decodeURIComponent(new URL(url).pathname.replace(/^\/repos\/aldourra\/OjoFino\/contents\//, ''));
    if (!op.method || op.method === 'GET') {
      const a = archivos.get(ruta);
      if (!a) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ sha: a.sha, content: a.content }) };
    }
    const cuerpo = JSON.parse(op.body);
    const a = archivos.get(ruta);
    if (a && cuerpo.sha !== a.sha) return { ok: false, status: 409, json: async () => ({}) };
    archivos.set(ruta, { sha: `s${++shaN}`, content: cuerpo.content });
    return { ok: true, status: 201, json: async () => ({}) };
  };
  return { archivos, llamadas, fetchFn };
}
const gh = github();
let res = await sincronizar(gh.fetchFn, 'tok', DOC, pendienteAgregarPalabra(pendientesVacios(), 'ñandú'));
ok(res.subida && res.lista.diccionario.join() === 'ñandú', 'primera subida crea la lista');
ok(gh.llamadas.at(-1).op.headers.Authorization === 'Bearer tok' && gh.llamadas.at(-1).op.credentials === 'omit', 'usa el token y no envía cookies');
const put = JSON.parse(gh.llamadas.at(-1).op.body);
ok(put.branch === 'master' && !/\.pdf/i.test(put.message), 'commit en master sin nombre de archivo');
res = await sincronizar(gh.fetchFn, 'tok', DOC, pendienteAgregarPalabra(pendientesVacios(), 'ñandú'));
ok(!res.subida && res.lista.diccionario.join() === 'ñandú', 'sin cambios no vuelve a subir (y lee UTF-8 bien)');
res = await sincronizar(gh.fetchFn, 'tok', DOC, pendientesVacios());
ok(!res.subida && res.lista.diccionario.length === 1, 'sin pendientes solo lee');

// Conflicto: otro dispositivo escribe entre la lectura y la escritura
const gh2 = github();
await sincronizar(gh2.fetchFn, 'tok', DOC, pendienteAgregarPalabra(pendientesVacios(), 'uno'));
let primera = true;
const conCarrera = async (url, op = {}) => {
  if (op.method === 'PUT' && primera) {
    primera = false;
    await sincronizar(gh2.fetchFn, 'tok', DOC, pendienteAgregarPalabra(pendientesVacios(), 'otro'));
  }
  return gh2.fetchFn(url, op);
};
res = await sincronizar(conCarrera, 'tok', DOC, pendienteAgregarPalabra(pendientesVacios(), 'dos'));
ok(res.subida && res.lista.diccionario.join() === 'dos,otro,uno', `conflicto: reintenta y no pierde cambios (obtenido ${res.lista.diccionario})`);

ok(await lanza(() => sincronizar(async () => ({ ok: false, status: 401 }), 't', DOC, pendienteAgregarPalabra(pendientesVacios(), 'x')), /token/), 'token inválido con mensaje claro');
ok(await lanza(() => sincronizar(gh.fetchFn, 't', 'archivo:x', pendientesVacios()), /huella/), 'sin huella no se comparte');

// Lectura pública (sitio)
const sitio = async (url, op) => {
  ok(op.cache === 'no-store' && /\?t=\d+/.test(url), 'lectura pública sin caché');
  return url.includes(HEX) ? { ok: true, status: 200, json: async () => ({ diccionario: ['hola'], ignoradas: [] }) } : { ok: false, status: 404 };
};
ok((await leerPublica(sitio, 'https://aldourra.github.io/OjoFino/', DOC)).diccionario[0] === 'hola', 'lee la lista publicada');
ok((await leerPublica(sitio, 'https://aldourra.github.io/OjoFino/', `sha256:${'b'.repeat(64)}`)) === null, 'libro sin lista: null');

// Estado local
const e = estadoLibro({ [DOC]: { lista: { diccionario: ['a'] }, pendientes: { dicAgregar: ['b'] } } }, DOC);
ok(e.lista.diccionario[0] === 'a' && e.pendientes.dicAgregar[0] === 'b' && Array.isArray(e.pendientes.ignQuitar), 'estado local con valores por omisión');

console.log(fallas ? `${fallas} de ${n} pruebas fallaron` : `OK: ${n} pruebas de listas compartidas correctas`);
process.exit(fallas ? 1 : 0);
