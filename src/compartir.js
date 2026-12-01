// Lista compartida global: palabras del diccionario e ignoradas que valen para cualquier PDF
// y que ven todos los que usan la app, en todos sus dispositivos.
// Se guarda como listas/global.json en el repositorio público de GitHub y se publica con
// el sitio. Leer no requiere nada; subir requiere un token de GitHub guardado solo en los
// dispositivos de quien comparte. Sin DOM: recibe `fetch` como parámetro para probarlo con Node.

export const REPO = 'aldourra/OjoFino';
export const RAMA = 'master';
export const RUTA = 'listas/global.json';
export const CLAVE_COMPARTIDA = 'ojofino.compartida.v1';
export const CLAVE_LIBROS_V1 = 'ojofino.libros.v1'; // listas por libro (v1.2), se migran a la global
export const CLAVE_TOKEN = 'ojofino.token-github';
const API = 'https://api.github.com';

const bajo = (t) => String(t).toLowerCase();

export function listaVacia() {
  return { version: 1, actualizado: '', diccionario: [], ignoradas: [] };
}

export function pendientesVacios() {
  return { dicAgregar: [], dicQuitar: [], ignAgregar: [], ignQuitar: [] };
}

export function hayPendientes(p) {
  return Boolean(p && (p.dicAgregar.length || p.dicQuitar.length || p.ignAgregar.length || p.ignQuitar.length));
}

/** Valida una lista leída (de GitHub o del almacenamiento) y descarta lo que no corresponda. */
export function limpiarLista(datos) {
  const l = listaVacia();
  if (!datos || typeof datos !== 'object') return l;
  l.actualizado = typeof datos.actualizado === 'string' ? datos.actualizado : '';
  if (Array.isArray(datos.diccionario)) {
    l.diccionario = [...new Set(datos.diccionario.filter((w) => typeof w === 'string' && /^\p{L}+(?:['’\-]\p{L}+)*$/u.test(w)))];
  }
  if (Array.isArray(datos.ignoradas)) {
    for (const i of datos.ignoradas) {
      if (!i || typeof i.clave !== 'string') continue;
      if (l.ignoradas.some((x) => bajo(x.clave) === bajo(i.clave))) continue;
      l.ignoradas.push({ clave: i.clave, palabra: String(i.palabra ?? ''), tipo: String(i.tipo ?? ''), motivo: String(i.motivo ?? '') });
    }
  }
  return l;
}

/** Aplica los cambios pendientes sobre una lista. No modifica las entradas. */
export function fusionar(lista, pend) {
  const base = limpiarLista(lista);
  if (!pend) return base;
  const quitarDic = new Set(pend.dicQuitar);
  const quitarIgn = new Set(pend.ignQuitar.map(bajo));
  const diccionario = [...new Set([...base.diccionario, ...pend.dicAgregar])].filter((w) => !quitarDic.has(w));
  const ignoradas = [...base.ignoradas];
  for (const i of pend.ignAgregar) if (!ignoradas.some((x) => bajo(x.clave) === bajo(i.clave))) ignoradas.push(i);
  return {
    ...base,
    diccionario: diccionario.sort((a, b) => a.localeCompare(b, 'es')),
    ignoradas: ignoradas.filter((i) => !quitarIgn.has(bajo(i.clave))),
  };
}

/** Registra una palabra agregada al diccionario mientras se revisaba este libro. */
export function pendienteAgregarPalabra(pend, palabra) {
  return { ...pend, dicAgregar: [...new Set([...pend.dicAgregar, palabra])], dicQuitar: pend.dicQuitar.filter((w) => w !== palabra) };
}

/** Registra que una palabra se quitó de la lista compartida. */
export function pendienteQuitarPalabra(pend, palabra) {
  return { ...pend, dicAgregar: pend.dicAgregar.filter((w) => w !== palabra), dicQuitar: [...new Set([...pend.dicQuitar, palabra])] };
}

/** Registra una alarma ignorada mientras se revisaba este libro. */
export function pendienteIgnorar(pend, entrada) {
  const c = bajo(entrada.clave);
  return {
    ...pend,
    ignAgregar: [...pend.ignAgregar.filter((i) => bajo(i.clave) !== c), entrada],
    ignQuitar: pend.ignQuitar.filter((k) => bajo(k) !== c),
  };
}

/** Registra que una alarma compartida se restauró (vuelve a mostrarse para todos). */
export function pendienteRestaurar(pend, clave) {
  const c = bajo(clave);
  return {
    ...pend,
    ignAgregar: pend.ignAgregar.filter((i) => bajo(i.clave) !== c),
    ignQuitar: [...new Set([...pend.ignQuitar, clave])],
  };
}

// --- Almacenamiento local -------------------------------------------------------------------

function unirPendientes(a, b) {
  return {
    dicAgregar: [...new Set([...a.dicAgregar, ...b.dicAgregar])],
    dicQuitar: [...new Set([...a.dicQuitar, ...b.dicQuitar])],
    ignAgregar: [...a.ignAgregar, ...b.ignAgregar.filter((i) => !a.ignAgregar.some((x) => bajo(x.clave) === bajo(i.clave)))],
    ignQuitar: [...new Set([...a.ignQuitar, ...b.ignQuitar])],
  };
}

const normalizarPend = (p) => ({ ...pendientesVacios(), ...(p && typeof p === 'object' ? p : {}) });

/**
 * Estado local de la lista compartida: { lista (lo último leído de GitHub), pendientes }.
 * Los cambios pendientes de las listas por libro de la v1.2 se pasan a la global.
 */
export function cargarCompartida(storage) {
  let estado = { lista: listaVacia(), pendientes: pendientesVacios() };
  try {
    const d = JSON.parse(storage.getItem(CLAVE_COMPARTIDA) || 'null');
    if (d) estado = { lista: limpiarLista(d.lista), pendientes: normalizarPend(d.pendientes) };
  } catch { /* datos dañados: se empieza de cero */ }
  try {
    const viejos = JSON.parse(storage.getItem(CLAVE_LIBROS_V1) || 'null');
    if (viejos && typeof viejos === 'object') {
      for (const e of Object.values(viejos)) {
        if (!e) continue;
        // Lo que ya estaba subido en la lista del libro también pasa a la global.
        const l = limpiarLista(e.lista);
        let p = unirPendientes(estado.pendientes, normalizarPend(e.pendientes));
        p = unirPendientes(p, { ...pendientesVacios(), dicAgregar: l.diccionario, ignAgregar: l.ignoradas });
        estado = { ...estado, pendientes: p };
      }
      storage.removeItem(CLAVE_LIBROS_V1);
      guardarCompartida(storage, estado);
    }
  } catch { /* sin datos viejos */ }
  return estado;
}

export function guardarCompartida(storage, estado) {
  try { storage.setItem(CLAVE_COMPARTIDA, JSON.stringify(estado)); return true; } catch { return false; }
}

// --- GitHub ---------------------------------------------------------------------------------

function aBase64Utf8(texto) {
  const bytes = new TextEncoder().encode(texto);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function deBase64Utf8(b64) {
  const bin = atob(String(b64).replace(/\s+/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

const cabeceras = (token) => ({
  Accept: 'application/vnd.github+json',
  Authorization: `Bearer ${token}`,
  'X-GitHub-Api-Version': '2022-11-28',
});

/**
 * Lee la lista publicada en el sitio (sin token). `base` es la dirección del sitio.
 * Devuelve la lista o null si aún no existe.
 */
export async function leerPublica(fetchFn, base) {
  const r = await fetchFn(new URL(`${RUTA}?t=${Date.now()}`, base).href, { cache: 'no-store', credentials: 'omit' });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`El sitio respondió ${r.status}.`);
  return limpiarLista(await r.json());
}

/** Lee la lista directo de GitHub con el token (siempre al día). Devuelve { lista, sha }. */
export async function leerConToken(fetchFn, token) {
  const r = await fetchFn(`${API}/repos/${REPO}/contents/${RUTA}?ref=${RAMA}`, { headers: cabeceras(token), cache: 'no-store', credentials: 'omit' });
  if (r.status === 404) return { lista: null, sha: null };
  if (r.status === 401) throw new Error('El token de GitHub no es válido o venció.');
  if (!r.ok) throw new Error(`GitHub respondió ${r.status}.`);
  const d = await r.json();
  return { lista: limpiarLista(JSON.parse(deBase64Utf8(d.content))), sha: d.sha };
}

async function escribir(fetchFn, token, lista, sha) {
  const cuerpo = {
    message: 'Lista compartida global',
    content: aBase64Utf8(JSON.stringify(lista, null, 2) + '\n'),
    branch: RAMA,
  };
  if (sha) cuerpo.sha = sha;
  return fetchFn(`${API}/repos/${REPO}/contents/${RUTA}`, {
    method: 'PUT',
    headers: { ...cabeceras(token), 'Content-Type': 'application/json' },
    body: JSON.stringify(cuerpo),
    credentials: 'omit',
  });
}

/**
 * Sincroniza la lista global con GitHub usando el token: lee la lista actual, le aplica los
 * pendientes y, si cambió, la sube. Reintenta una vez si otro dispositivo la cambió entremedio.
 * Devuelve { lista, subida } (subida = true si se escribió en GitHub).
 */
export async function sincronizar(fetchFn, token, pendientes, ahora = new Date()) {
  for (let intento = 0; intento < 2; intento++) {
    const { lista, sha } = await leerConToken(fetchFn, token);
    const actual = lista || listaVacia();
    if (!hayPendientes(pendientes)) return { lista: actual, subida: false };
    const nueva = fusionar(actual, pendientes);
    const igual = JSON.stringify(nueva.diccionario) === JSON.stringify(actual.diccionario)
      && JSON.stringify(nueva.ignoradas) === JSON.stringify(actual.ignoradas);
    if (igual && lista) return { lista: actual, subida: false };
    nueva.actualizado = ahora.toISOString();
    const r = await escribir(fetchFn, token, nueva, sha);
    if (r.ok) return { lista: nueva, subida: true };
    if (r.status === 401 || r.status === 403) throw new Error('El token de GitHub no tiene permiso para escribir en el repositorio.');
    if (r.status !== 409 && r.status !== 422) throw new Error(`GitHub respondió ${r.status} al subir la lista.`);
  }
  throw new Error('La lista cambió en otro dispositivo al mismo tiempo; se reintentará en un minuto.');
}

/** Comprueba el token: debe poder escribir en el repositorio. */
export async function probarToken(fetchFn, token) {
  const r = await fetchFn(`${API}/repos/${REPO}`, { headers: cabeceras(token), credentials: 'omit' });
  if (r.status === 401) throw new Error('El token no es válido o venció.');
  if (!r.ok) throw new Error(`GitHub respondió ${r.status}. ¿El token tiene acceso a ${REPO}?`);
  const d = await r.json();
  if (!d.permissions || !d.permissions.push) throw new Error('El token puede leer, pero no escribir. Dale permiso "Contents: Read and write".');
  return true;
}
