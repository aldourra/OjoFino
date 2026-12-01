// Pruebas de la lista compartida global (GitHub simulado): node test/compartir.mjs
import {
  fusionar, pendientesVacios, pendienteAgregarPalabra, pendienteIgnorar, pendienteRestaurar,
  hayPendientes, pendienteQuitarPalabra, sincronizar, leerPublica, limpiarLista, cargarCompartida, guardarCompartida,
  CLAVE_LIBROS_V1, CLAVE_COMPARTIDA, RUTA,
} from '../src/compartir.js';
import { filtrar, ajustesVacios, claveHallazgo } from '../src/ajustes.js';

let fallas = 0; let n = 0;
const ok = (c, m) => { n++; if (!c) { fallas++; console.log('FALLA: ' + m); } };
const lanza = async (fn, re) => { try { await fn(); return false; } catch (e) { return re.test(e.message); } };

const HEX = 'a'.repeat(64);
const DOC = `sha256:${HEX}`;
ok(RUTA === 'listas/global.json', 'una sola lista global');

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
ok(fusionar({ diccionario: ['ema', 'itata'], ignoradas: [] }, pendienteQuitarPalabra(pendienteAgregarPalabra(pendientesVacios(), 'ema'), 'ema')).diccionario.join() === 'itata', 'quitar una palabra de la lista compartida');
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
ok(filtrar(ajustesVacios(), H, 'sha256:otro', libro).activos.length === 1, 'la lista vale para cualquier PDF');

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
let res = await sincronizar(gh.fetchFn, 'tok', pendienteAgregarPalabra(pendientesVacios(), 'ñandú'));
ok(res.subida && res.lista.diccionario.join() === 'ñandú', 'primera subida crea la lista');
ok(gh.llamadas.at(-1).op.headers.Authorization === 'Bearer tok' && gh.llamadas.at(-1).op.credentials === 'omit', 'usa el token y no envía cookies');
const put = JSON.parse(gh.llamadas.at(-1).op.body);
ok(put.branch === 'master' && put.message === 'Lista compartida global' && gh.llamadas.at(-1).url.endsWith('/contents/listas/global.json'), 'commit en master en listas/global.json');
res = await sincronizar(gh.fetchFn, 'tok', pendienteAgregarPalabra(pendientesVacios(), 'ñandú'));
ok(!res.subida && res.lista.diccionario.join() === 'ñandú', 'sin cambios no vuelve a subir (y lee UTF-8 bien)');
res = await sincronizar(gh.fetchFn, 'tok', pendientesVacios());
ok(!res.subida && res.lista.diccionario.length === 1, 'sin pendientes solo lee');

// Conflicto: otro dispositivo escribe entre la lectura y la escritura
const gh2 = github();
await sincronizar(gh2.fetchFn, 'tok', pendienteAgregarPalabra(pendientesVacios(), 'uno'));
let primera = true;
const conCarrera = async (url, op = {}) => {
  if (op.method === 'PUT' && primera) {
    primera = false;
    await sincronizar(gh2.fetchFn, 'tok', pendienteAgregarPalabra(pendientesVacios(), 'otro'));
  }
  return gh2.fetchFn(url, op);
};
res = await sincronizar(conCarrera, 'tok', pendienteAgregarPalabra(pendientesVacios(), 'dos'));
ok(res.subida && res.lista.diccionario.join() === 'dos,otro,uno', `conflicto: reintenta y no pierde cambios (obtenido ${res.lista.diccionario})`);

ok(await lanza(() => sincronizar(async () => ({ ok: false, status: 401 }), 't', pendienteAgregarPalabra(pendientesVacios(), 'x')), /token/), 'token inválido con mensaje claro');

// Lectura pública (sitio)
const sitio = async (url, op) => {
  ok(op.cache === 'no-store' && /\?t=\d+/.test(url), 'lectura pública sin caché');
  return url.includes('global.json') ? { ok: true, status: 200, json: async () => ({ diccionario: ['hola'], ignoradas: [] }) } : { ok: false, status: 404 };
};
ok((await leerPublica(sitio, 'https://aldourra.github.io/OjoFino/')).diccionario[0] === 'hola', 'lee la lista publicada');
ok((await leerPublica(async () => ({ ok: false, status: 404 }), 'https://x/')) === null, 'sin lista publicada: null');

// Estado local y migración de las listas por libro (v1.2)
const mem = (datos = {}) => ({ d: { ...datos }, getItem(k) { return this.d[k] ?? null; }, setItem(k, v) { this.d[k] = v; }, removeItem(k) { delete this.d[k]; } });
const st = mem({ [CLAVE_LIBROS_V1]: JSON.stringify({ [DOC]: { lista: { diccionario: ['itata'] }, pendientes: { dicAgregar: ['ema'] } }, otro: { pendientes: { ignAgregar: [ign] } } }) });
const migrada = cargarCompartida(st);
ok(migrada.pendientes.dicAgregar.sort().join() === 'ema,itata' && migrada.pendientes.ignAgregar.length === 1, 'migra palabras e ignoradas de las listas por libro');
ok(st.getItem(CLAVE_LIBROS_V1) === null && st.getItem(CLAVE_COMPARTIDA), 'borra las listas viejas y guarda la global');
guardarCompartida(st, { lista: { diccionario: ['a'] }, pendientes: pendientesVacios() });
ok(cargarCompartida(st).lista.diccionario[0] === 'a', 'guarda y carga la lista global');
ok(cargarCompartida(mem({ [CLAVE_COMPARTIDA]: '{roto' })).lista.diccionario.length === 0, 'datos dañados: lista vacía');

console.log(fallas ? `${fallas} de ${n} pruebas fallaron` : `OK: ${n} pruebas de listas compartidas correctas`);
process.exit(fallas ? 1 : 0);
