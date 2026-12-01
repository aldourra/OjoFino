import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';
import { extractPages } from './pdftext.js';
import { normalizePageText, asignarLineas } from './checker.js';
import { revisarConLT, unirHallazgos } from './languagetool.js';
import { jsPDF, autoTable } from '../vendor/jspdf/jspdf.mjs';
import {
  crearInforme, nombreInforme, aBase64, etiquetaTipo, etiquetaMotor, etiquetaUbicacion, textoSugerencias,
} from './report.js';
import { crearVisorOriginal } from './ubicar.js';
import { crearVisor, guardarArchivo } from './viewer.js';
import {
  cargarAjustes, guardarAjustes, filtrar, ignorar, restaurar, agregarPalabra, claveHallazgo, quitarPalabra, quitarIgnorada,
} from './ajustes.js';
import {
  listaVacia, pendientesVacios, hayPendientes, fusionar, cargarCompartida, guardarCompartida,
  pendienteAgregarPalabra, pendienteIgnorar, pendienteRestaurar, pendienteQuitarPalabra, leerPublica, sincronizar, CLAVE_TOKEN,
} from './compartir.js';
import { crearPanelAjustes } from './panel.js';
import { iniciarModoSinConexion } from './actualizacion.js';
import { VERSION_APP } from './version.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;

const $ = (s) => document.querySelector(s);
const estado = $('#estado');
const entrada = $('#archivo');
const tabla = $('#resultados tbody');
const resumen = $('#resumen');
const acciones = $('#acciones');
const seccionIgnoradas = $('#ignoradas');
const tablaIgnoradas = $('#tabla-ignoradas tbody');

function setEstado(texto) { estado.textContent = texto; }
$('#version-app').textContent = `v${VERSION_APP}`;

// ---------------------------------------------------------------------------
// Ajustes (diccionario personal, ignoradas, reglas). Se guardan en este dispositivo.
let ajustes = cargarAjustes(globalThis.localStorage);

function cambiarAjustes(nuevos) {
  const cambioDiccionario = nuevos.diccionario !== ajustes.diccionario;
  // Toda palabra nueva del diccionario personal (botones, panel o importación) va también a la lista compartida.
  const nuevas = cambioDiccionario ? nuevos.diccionario.filter((w) => !ajustes.diccionario.includes(w)) : [];
  ajustes = nuevos;
  if (nuevas.length && typeof cambiarLibro === 'function') cambiarLibro((p) => nuevas.reduce(pendienteAgregarPalabra, p));
  if (!guardarAjustes(globalThis.localStorage, ajustes)) {
    setEstado('Aviso: no se pudieron guardar los ajustes en este navegador. Exporta un respaldo.');
  }
  if (cambioDiccionario) llamar({ tipo: 'diccionario', palabras: ajustes.diccionario }).catch(() => {});
  render();
  panel.actualizar(ajustes);
}

// ---------------------------------------------------------------------------
// Worker de revisión
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let seq = 0;
const pendientes = new Map();

function llamar(msg) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pendientes.set(id, { resolve, reject });
    worker.postMessage({ ...msg, id });
  });
}

worker.onmessage = (e) => {
  const p = pendientes.get(e.data.id);
  if (!p) return;
  pendientes.delete(e.data.id);
  if (e.data.tipo === 'error') p.reject(new Error(e.data.mensaje));
  else p.resolve(e.data);
};

// ---------------------------------------------------------------------------
// Último resultado: vive solo en memoria mientras la app está abierta.
let ultimo = null; // { archivo, docId, fecha, paginas, motores, hallazgos, pdf }

// ---------------------------------------------------------------------------
// Lista compartida global (ver src/compartir.js): vale para todos los PDF y dispositivos.
let compartida = cargarCompartida(globalThis.localStorage);
let token = '';
try { token = globalThis.localStorage.getItem(CLAVE_TOKEN) || ''; } catch { token = ''; }
let sincronizando = false;
let ultimaSync = null;
let errorSync = '';

// Una sola vez por dispositivo: el diccionario personal y las ignoradas "siempre" que ya
// existían pasan a la lista compartida (antes de la v1.3.2 quedaban solo en el dispositivo).
try {
  const MARCA = 'ojofino.compartida.personal-subido';
  if (!globalThis.localStorage.getItem(MARCA)) {
    let p = compartida.pendientes;
    for (const w of ajustes.diccionario) p = pendienteAgregarPalabra(p, w);
    for (const i of ajustes.ignoradas) {
      if (i.alcance === 'siempre') p = pendienteIgnorar(p, { clave: i.clave, palabra: i.palabra, tipo: i.tipo, motivo: i.motivo });
    }
    compartida = { ...compartida, pendientes: p };
    guardarCompartida(globalThis.localStorage, compartida);
    globalThis.localStorage.setItem(MARCA, new Date().toISOString());
  }
} catch { /* sin almacenamiento: se intentará la próxima vez */ }

/** Lista compartida con los cambios aún no compartidos aplicados. */
function libroVista() {
  return fusionar(compartida.lista, compartida.pendientes);
}

function cambiarLibro(fn) {
  compartida = { lista: compartida.lista, pendientes: fn(compartida.pendientes) };
  guardarCompartida(globalThis.localStorage, compartida);
}

function vista() {
  return ultimo ? filtrar(ajustes, ultimo.hallazgos, ultimo.docId, libroVista()) : { activos: [], ignorados: [] };
}

function horaCorta(d) {
  return d.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function renderCompartido() {
  const l = libroVista();
  const partes = [`Lista compartida: ${l.diccionario.length} palabra${l.diccionario.length === 1 ? '' : 's'} y ${l.ignoradas.length} ignorada${l.ignoradas.length === 1 ? '' : 's'}.`];
  if (hayPendientes(compartida.pendientes)) {
    partes.push(token ? 'Hay cambios por compartir (se suben solos cada minuto).' : 'Tus cambios quedan solo en este dispositivo: para compartirlos, configura el token de GitHub en Mis ajustes.');
  }
  if (errorSync) partes.push(`Sin sincronizar: ${errorSync}`);
  else if (ultimaSync) partes.push(`Actualizada a las ${horaCorta(ultimaSync)}.`);
  $('#estado-compartido').textContent = partes.join(' ');
}

/**
 * Sincroniza la lista global. Con token: sube los cambios pendientes y trae la versión más
 * reciente de GitHub. Sin token: lee la lista publicada en el sitio.
 */
async function sincronizarLibro(manual = false) {
  if (sincronizando) return;
  if (manual && !token) {
    setEstado('Para compartir con todos, configura el token de GitHub en Mis ajustes.');
    return;
  }
  sincronizando = true;
  const antes = JSON.stringify(libroVista());
  try {
    if (token) {
      const enviados = JSON.stringify(compartida.pendientes);
      const { lista, subida } = await sincronizar(fetch, token, compartida.pendientes);
      // Si hubo cambios nuevos mientras se subía, se conservan para la próxima vuelta.
      const resto = JSON.stringify(compartida.pendientes) === enviados ? pendientesVacios() : compartida.pendientes;
      compartida = { lista, pendientes: resto };
      if (manual) setEstado(subida ? 'Lista compartida: tus otros dispositivos la verán en un minuto.' : 'La lista compartida ya estaba al día.');
    } else {
      const lista = await leerPublica(fetch, location.href);
      compartida = { lista: lista || listaVacia(), pendientes: compartida.pendientes };
    }
    guardarCompartida(globalThis.localStorage, compartida);
    errorSync = '';
    ultimaSync = new Date();
  } catch (err) {
    errorSync = err instanceof TypeError ? 'sin conexión.' : (err.message || String(err));
    if (manual) setEstado('No se pudo compartir: ' + errorSync);
  } finally {
    sincronizando = false;
    const cambio = JSON.stringify(libroVista()) !== antes;
    if (ultimo && cambio) render();
    else renderCompartido();
    if (cambio) panel.actualizar(ajustes);
  }
}

setInterval(() => { if (!document.hidden) sincronizarLibro(false); }, 60_000);
$('#compartir').addEventListener('click', () => sincronizarLibro(true));

function boton(texto, clase, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = clase;
  b.textContent = texto;
  b.addEventListener('click', onClick);
  return b;
}

/** Aplica un cambio de ajustes y dice cuántas apariciones dejaron de mostrarse. */
function aplicarYContar(cambioLibro, nuevos, palabra, accion) {
  const antes = vista().activos.length;
  cambiarLibro(cambioLibro);
  cambiarAjustes(nuevos(ajustes));
  const n = antes - vista().activos.length;
  setEstado(n
    ? `${accion}: ${n === 1 ? 'se ocultó 1 aparición' : `se ocultaron ${n} apariciones`} de «${palabra}» en el documento.`
    : `${accion}: «${palabra}».`);
}

function verEnPdf(h) {
  if (!ultimo || !ultimo.pdf) return;
  const lista = vista().activos;
  const i = lista.indexOf(h);
  visorOriginal.abrir(ultimo.pdf, lista, i < 0 ? 0 : i, ultimo.opcionesTexto)
    .catch((err) => setEstado('No se pudo mostrar el PDF: ' + err.message));
}

const ETIQUETA_ALCANCE = { siempre: 'Siempre', documento: 'Este documento', libro: 'Compartida' };

function celdaAcciones(h) {
  const td = document.createElement('td');
  const caja = document.createElement('div');
  caja.className = 'acciones-fila';
  td.append(caja);
  const normal = () => {
    caja.replaceChildren(
      boton('Ver en el PDF', 'mini', () => verEnPdf(h)),
    );
    if (h.tipo === 'ortografía') {
      const tieneMayusculas = h.palabra !== h.palabra.toLowerCase();
      caja.append(boton(tieneMayusculas ? '+ Diccionario (exacta)' : '+ Diccionario', 'mini',
        () => aplicarYContar((p) => pendienteAgregarPalabra(p, h.palabra),
          (aj) => agregarPalabra(aj, h.palabra), h.palabra, 'Agregada al diccionario')));
      if (tieneMayusculas) {
        caja.append(boton('+ Diccionario (may./min.)', 'mini',
          () => aplicarYContar((p) => pendienteAgregarPalabra(p, h.palabra.toLowerCase()),
            (aj) => agregarPalabra(aj, h.palabra, { sinMayusculas: true }), h.palabra.toLowerCase(),
            'Agregada al diccionario sin distinguir mayúsculas')));
      }
    } else {
      // Gramática: no se puede agregar al diccionario; se ignora siempre (lista compartida).
      caja.append(boton('Ignorar siempre', 'mini', () => aplicarYContar(
        (p) => pendienteIgnorar(p, { clave: claveHallazgo(h), palabra: h.palabra, tipo: h.tipo, motivo: h.motivo }),
        (aj) => ignorar(aj, h, 'siempre', ultimo.docId, ultimo.archivo), h.palabra, 'Ignorada siempre')));
    }
  };
  normal();
  return td;
}

function fila(h) {
  const tr = document.createElement('tr');
  const celdas = [etiquetaUbicacion(h), h.palabra, etiquetaTipo(h), etiquetaMotor(h), h.motivo, null, textoSugerencias(h)];
  celdas.forEach((c, i) => {
    const td = document.createElement('td');
    if (i === 3) td.className = 'motor ' + claseMotor(h);
    if (i === 5) {
      td.append(h.contexto.antes);
      const mark = document.createElement('mark');
      mark.textContent = h.contexto.palabra;
      td.append(mark, h.contexto.despues);
    } else {
      td.textContent = c;
    }
    tr.append(td);
  });
  tr.append(celdaAcciones(h));
  return tr;
}

function claseMotor(h) {
  const e = etiquetaMotor(h);
  if (e.startsWith('Ambos')) return h.coinciden ? 'ambos' : 'distinto';
  return e === 'LanguageTool' ? 'lt' : 'local';
}

function filaIgnorada(h) {
  const tr = document.createElement('tr');
  for (const c of [etiquetaUbicacion(h), h.palabra, etiquetaTipo(h), h.motivo, ETIQUETA_ALCANCE[h.alcance] || 'Este documento']) {
    const td = document.createElement('td');
    td.textContent = c;
    tr.append(td);
  }
  const td = document.createElement('td');
  td.append(boton('Restaurar', 'mini', () => {
    // Quita la ignorada local y, si estaba en la lista compartida del libro, también de ahí.
    const clave = claveHallazgo(h);
    const l = libroVista();
    if (l && l.ignoradas.some((i) => i.clave.toLowerCase() === clave.toLowerCase())) cambiarLibro((p) => pendienteRestaurar(p, clave));
    cambiarAjustes(restaurar(ajustes, h, ultimo.docId));
  }));
  tr.append(td);
  return tr;
}

function render() {
  renderCompartido();
  if (!ultimo) return;
  const { activos, ignorados } = vista();
  tabla.replaceChildren(...activos.map(fila));
  tablaIgnoradas.replaceChildren(...ignorados.map(filaIgnorada));
  seccionIgnoradas.hidden = ignorados.length === 0;
  $('#n-ignoradas').textContent = String(ignorados.length);
  const nota = ignorados.length ? ` (${ignorados.length} ignorada${ignorados.length === 1 ? '' : 's'})` : '';
  resumen.textContent = activos.length
    ? `${activos.length} posibles errores en “${ultimo.archivo}”${nota}.`
    : `No se encontraron errores en “${ultimo.archivo}”${nota}.`;
}

// ---------------------------------------------------------------------------
// Informe
let fuentes = null;
Promise.all(['LiberationSans-Regular.ttf', 'LiberationSans-Bold.ttf'].map((f) =>
  fetch(new URL(`../vendor/pdfjs/standard_fonts/${f}`, import.meta.url)).then((r) => r.arrayBuffer())))
  .then(([regular, bold]) => { fuentes = { regular: aBase64(regular), bold: aBase64(bold) }; })
  .catch(() => { fuentes = null; }); // sin ellas se usa Helvetica estándar

function bytesInforme() {
  const { activos, ignorados } = vista();
  const doc = crearInforme(jsPDF, autoTable, { ...ultimo, hallazgos: activos, ignorados }, fuentes);
  return new Uint8Array(doc.output('arraybuffer'));
}

async function guardarInforme() {
  if (!ultimo) return;
  const r = await guardarArchivo(bytesInforme(), nombreInforme(ultimo.archivo), 'application/pdf');
  if (r === 'descargado') setEstado('Informe descargado.');
  else if (r === 'compartido') setEstado('Informe compartido.');
}

const visor = crearVisor(pdfjsLib, { onGuardar: guardarInforme });
const visorOriginal = crearVisorOriginal(pdfjsLib);
$('#ver-informe').addEventListener('click', () => {
  if (ultimo) visor.abrir(bytesInforme()).catch((err) => setEstado('No se pudo mostrar el informe: ' + err.message));
});
$('#guardar-informe').addEventListener('click', guardarInforme);

// ---------------------------------------------------------------------------
// Panel de ajustes
const panel = crearPanelAjustes({
  obtener: () => ajustes,
  cambiar: cambiarAjustes,
  obtenerToken: () => token,
  obtenerCompartida: () => libroVista(),
  subirTodo: async () => {
    const antes = libroVista().diccionario.length;
    cambiarLibro((p) => {
      let q = ajustes.diccionario.reduce(pendienteAgregarPalabra, p);
      for (const i of ajustes.ignoradas) {
        if (i.alcance === 'siempre') q = pendienteIgnorar(q, { clave: i.clave, palabra: i.palabra, tipo: i.tipo, motivo: i.motivo });
      }
      return q;
    });
    const nuevas = libroVista().diccionario.length - antes;
    if (!token) return `${nuevas} palabra${nuevas === 1 ? '' : 's'} nueva${nuevas === 1 ? '' : 's'} en la lista, solo en este dispositivo: configura el token de GitHub más abajo para compartirlas.`;
    await sincronizarLibro(true);
    if (errorSync) return 'No se pudo subir: ' + errorSync;
    return `Listo: ${ajustes.diccionario.length} palabras revisadas, ${nuevas} nueva${nuevas === 1 ? '' : 's'} en la lista compartida.`;
  },
  agregarCompartida: (w) => { if (w) cambiarLibro((p) => pendienteAgregarPalabra(p, w)); },
  quitarCompartida: ({ palabra, clave }) => {
    if (palabra) {
      cambiarLibro((p) => pendienteQuitarPalabra(p, palabra));
      // También del diccionario personal de este dispositivo, si estaba.
      if (ajustes.diccionario.includes(palabra)) { cambiarAjustes(quitarPalabra(ajustes, palabra)); return; }
    }
    if (clave) {
      cambiarLibro((p) => pendienteRestaurar(p, clave));
      const ig = ajustes.ignoradas.filter((i) => i.clave.toLowerCase() === clave.toLowerCase());
      if (ig.length) { cambiarAjustes(ig.reduce((aj, i) => quitarIgnorada(aj, i), ajustes)); return; }
    }
    render();
    panel.actualizar(ajustes);
  },
  fijarToken: (t) => {
    token = t;
    try {
      if (t) globalThis.localStorage.setItem(CLAVE_TOKEN, t);
      else globalThis.localStorage.removeItem(CLAVE_TOKEN);
    } catch { /* sin almacenamiento: vale solo mientras la app esté abierta */ }
    renderCompartido();
  },
  guardarArchivo,
  avisar: setEstado,
});
$('#abrir-ajustes').addEventListener('click', () => panel.abrir());

// ---------------------------------------------------------------------------
// Revisión
async function idDocumento(data, file) {
  // Huella del contenido, calculada en el dispositivo: reconoce el PDF aunque cambie de nombre.
  try {
    const hash = await crypto.subtle.digest('SHA-256', data);
    return 'sha256:' + [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return `archivo:${file.name}:${file.size}`;
  }
}

// Uso sin internet + aviso de versión nueva (no se actualiza a mitad de una revisión).
let revisando = false;
iniciarModoSinConexion({ ocupado: () => revisando });

const listo = llamar({ tipo: 'init' })
  .then(async (r) => {
    if (ajustes.diccionario.length) await llamar({ tipo: 'diccionario', palabras: ajustes.diccionario });
    setEstado(`Diccionario cargado (${r.ms} ms). Elige un PDF.`);
    entrada.disabled = false;
  })
  .catch((err) => setEstado('No se pudo cargar el diccionario: ' + err.message));

entrada.addEventListener('change', async () => {
  const file = entrada.files[0];
  if (!file) return;
  await listo;
  tabla.replaceChildren();
  tablaIgnoradas.replaceChildren();
  seccionIgnoradas.hidden = true;
  resumen.textContent = '';
  acciones.hidden = true;
  ultimo = null;
  const todos = [];
  entrada.disabled = true;
  revisando = true;
  const t0 = performance.now();
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    const docId = await idDocumento(data, file);
    // Copia en memoria para "Ver en el PDF" (pdf.js se queda con el búfer original).
    const copiaPdf = data.slice();
    // LanguageTool (opcional): si falla una vez, se sigue solo con el motor local.
    const servidor = ajustes.servidorLT;
    let ltActivo = Boolean(servidor);
    let ltVersion = '';
    let ltPaginas = 0;
    let ltError = '';
    const opcionesTexto = { capitulares: !ajustes.reglasDesactivadas.includes('capitular') };
    const paginas = await extractPages(pdfjsLib, data, async (n, texto, tot) => {
      setEstado(`Revisando página ${n} de ${tot}${ltActivo ? ' (con LanguageTool)' : ''}…`);
      const normal = normalizePageText(texto);
      const [local, lt] = await Promise.all([
        llamar({ tipo: 'pagina', pagina: n, texto: normal, capitulares: opcionesTexto.capitulares }),
        ltActivo
          ? revisarConLT(servidor, normal, n).catch((err) => { ltActivo = false; ltError = err.message || String(err); return null; })
          : null,
      ]);
      if (lt) { ltPaginas++; ltVersion = lt.version || ltVersion; }
      const dePagina = lt
        ? unirHallazgos(local.hallazgos, lt.hallazgos)
        : local.hallazgos.map((h) => ({ ...h, motores: ['local'], sinLT: Boolean(servidor) }));
      todos.push(...asignarLineas(dePagina, texto));
    }, opcionesTexto);
    const seg = ((performance.now() - t0) / 1000).toFixed(1);
    const motores = ['local'];
    if (servidor) {
      if (ltPaginas === paginas) motores.push(`LanguageTool${ltVersion ? ' ' + ltVersion : ''}`);
      else if (ltPaginas > 0) motores.push(`LanguageTool (solo ${ltPaginas} de ${paginas} páginas)`);
      else motores.push('LanguageTool no disponible');
    }
    ultimo = { archivo: file.name, docId, fecha: new Date(), paginas, motores, hallazgos: todos, pdf: copiaPdf, opcionesTexto };
    errorSync = '';
    ultimaSync = null;
    render();
    acciones.hidden = false;
    sincronizarLibro(false);
    setEstado(`Listo: ${paginas} páginas en ${seg} s. Motor: ${motores.join(' + ')}.` + (ltError ? ` ${ltError}` : ''));
  } catch (err) {
    setEstado('Error al leer el PDF: ' + err.message);
  } finally {
    revisando = false;
    entrada.disabled = false;
    entrada.value = '';
  }
});

// Primera lectura de la lista compartida (después de crear el panel, que también la muestra).
sincronizarLibro(false);
