import { revisarGramatica } from './grammar.js';

// Núcleo de revisión ortográfica y gramatical. Sin dependencias del navegador:
// se usa igual en el worker y en las pruebas con Node.

// Palabra: letras Unicode, con apóstrofo o guion interno opcional.
const WORD_RE = /\p{L}+(?:['’\-]\p{L}+)*/gu;
// Fragmentos que no se revisan: URLs, correos y rutas.
const SKIP_RE = /(?:https?:\/\/|www\.)\S+|\S+@\S+\.\S+|(?:\/[\w.\-]+){2,}/gi;

const CONTEXT_CHARS = 40;

/**
 * Une el texto de una página corrigiendo palabras cortadas con guion
 * al final de línea ("pala-\nbra" -> "palabra") y quita espacios junto a los saltos.
 * Devuelve también `origen`: para cada carácter del texto normalizado, su posición
 * en el texto original (sirve para calcular la línea y ubicar la palabra en el PDF).
 */
export function normalizarConMapa(raw) {
  const L = /\p{L}/u;
  const Ll = /\p{Ll}/u;
  // Paso 1: unir palabras cortadas con guion al final de línea.
  let t1 = '';
  const m1 = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '-' && raw[i + 1] === '\n' && i > 0 && L.test(raw[i - 1]) && Ll.test(raw[i + 2] || '')) {
      i++;
      continue;
    }
    t1 += raw[i];
    m1.push(i);
  }
  // Paso 2: quitar espacios y tabulaciones antes y después de cada salto de línea.
  let texto = '';
  const origen = [];
  for (let j = 0; j < t1.length; j++) {
    const c = t1[j];
    if (c === ' ' || c === '\t') {
      let k = j;
      while (k < t1.length && (t1[k] === ' ' || t1[k] === '\t')) k++;
      if (t1[k] === '\n' || texto.endsWith('\n')) { j = k - 1; continue; }
      for (; j < k; j++) { texto += t1[j]; origen.push(m1[j]); }
      j = k - 1;
      continue;
    }
    texto += c;
    origen.push(m1[j]);
  }
  origen.push(raw.length);
  return { texto, origen };
}

export function normalizePageText(text) {
  return normalizarConMapa(text).texto;
}

/** Posición en el texto original de un tramo [inicio, fin) del texto normalizado. */
export function tramoOriginal(origen, inicio, fin) {
  return { desde: origen[inicio], hasta: fin > inicio ? origen[fin - 1] + 1 : origen[inicio] };
}

/**
 * Agrega a cada hallazgo de una página su línea aproximada (1 = primera línea del texto
 * extraído). Es aproximada: en PDF a varias columnas el orden de lectura puede variar.
 */
export function asignarLineas(hallazgos, raw) {
  const { origen } = normalizarConMapa(raw);
  // inicioLinea[k] = número de saltos antes de la posición k del texto original
  const saltos = [];
  let n = 0;
  for (let i = 0; i <= raw.length; i++) { saltos.push(n); if (raw[i] === '\n') n++; }
  for (const h of hallazgos) {
    const pos = origen[Math.min(h.inicio, origen.length - 1)];
    h.linea = saltos[pos] + 1;
  }
  return hallazgos;
}

export function contextAround(text, start, end) {
  const from = Math.max(0, start - CONTEXT_CHARS);
  const to = Math.min(text.length, end + CONTEXT_CHARS);
  const pre = (from > 0 ? '…' : '') + text.slice(from, start);
  const post = text.slice(end, to) + (to < text.length ? '…' : '');
  return {
    antes: pre.replace(/\s+/g, ' '),
    palabra: text.slice(start, end),
    despues: post.replace(/\s+/g, ' '),
  };
}

function maskSkipped(text) {
  // Reemplaza URLs/correos por espacios para conservar las posiciones.
  return text.replace(SKIP_RE, (m) => ' '.repeat(m.length));
}

const MAYUSCULAS = 'ABCDEFGHIJKLMNÑOPQRSTUVWXYZÁÉÍÓÚ';

/**
 * ¿La palabra es el resto de una palabra cuya primera letra es una capitular grande que el
 * PDF entrega aparte (o como imagen)? Ej.: "uble" tras una "Ñ" decorativa.
 * - Si justo antes hay una mayúscula suelta ("Ñ uble", "Ñ\nuble"), basta con que la unión exista.
 * - Si no, la palabra debe empezar en minúscula al comienzo de un párrafo (inicio de página, tras
 *   una línea vacía o tras una línea que termina en punto, dos puntos, número o es corta (menos de 30 letras), como un
 *   título) y alguna mayúscula delante debe formar una palabra válida.
 * Una línea que solo continúa la anterior (termina en letra o coma) no cuenta: así no se ocultan
 * errores reales al comienzo de una línea cualquiera.
 */
export function restoDeCapitular(texto, inicio, palabra, esCorrecta) {
  if (!/^\p{Ll}/u.test(palabra)) return false;
  const antes = texto.slice(0, inicio);
  const suelta = /(?:^|[\s])(\p{Lu})[ \t]*\n?[ \t]*$/u.exec(antes);
  if (suelta) return esCorrecta(suelta[1] + palabra);
  // Comienzo de la línea (se aceptan signos de apertura delante).
  const linea = /(^|\n)[«“"'¿¡(—\- \t]*$/u.exec(antes);
  if (!linea) return false;
  const previo = antes.slice(0, linea.index);
  const ultimaLinea = previo.split('\n').pop() ?? '';
  const inicioParrafo = linea[1] === '' || ultimaLinea.trim() === ''
    || /[.:;!?»”)\d]\s*$/u.test(ultimaLinea) || ultimaLinea.trim().length < 30;
  if (!inicioParrafo) return false;
  return [...MAYUSCULAS].some((L) => esCorrecta(L + palabra));
}

/**
 * Crea un revisor a partir de una instancia de nspell.
 * opciones.ignorarMayusculas: omite siglas en mayúsculas (OKE, ONT, TMF).
 */
export function createChecker(speller, opciones = {}) {
  const { ignorarMayusculas = true, maxSugerencias = 3, gramatica = true } = opciones;
  const reglasDesactivadas = new Set(opciones.reglasDesactivadas || []);
  const cacheCorrect = new Map();
  const cacheSuggest = new Map();

  function isCorrect(word) {
    if (cacheCorrect.has(word)) return cacheCorrect.get(word);
    let ok = speller.correct(word);
    if (!ok && /[\-'’]/.test(word)) {
      // Compuestos con guion: correcto si cada parte lo es.
      ok = word.split(/[\-'’]/).every((p) => p.length === 0 || speller.correct(p));
    }
    cacheCorrect.set(word, ok);
    return ok;
  }

  function suggest(word) {
    if (cacheSuggest.has(word)) return cacheSuggest.get(word);
    const s = speller.suggest(word).slice(0, maxSugerencias);
    cacheSuggest.set(word, s);
    return s;
  }

  /** Revisa el texto de una página. Devuelve una lista de hallazgos ordenada por posición. */
  function checkPage(rawText, pagina, { capitulares = true } = {}) {
    const text = normalizePageText(rawText);
    const masked = maskSkipped(text);
    const hallazgos = [];
    if (gramatica) {
      for (const g of revisarGramatica(masked, reglasDesactivadas)) {
        // "Debe ir en mayúscula" sobre el resto de una capitular ("uble" de "Ñuble") no es error.
        if (capitulares && g.regla === 'mayuscula'
          && restoDeCapitular(masked, g.start, masked.slice(g.start, g.end), isCorrect)) continue;
        hallazgos.push({
          pagina,
          tipo: g.confianza === 'posible' ? 'gramática (posible)' : 'gramática',
          motor: 'local',
          regla: g.regla,
          palabra: text.slice(g.start, g.end).replace(/\s+/g, ' '),
          motivo: g.motivo,
          sugerencias: g.sugerencia ? [g.sugerencia] : [],
          contexto: contextAround(text, g.start, g.end),
          inicio: g.start,
          fin: g.end,
        });
      }
    }
    for (const m of masked.matchAll(WORD_RE)) {
      const word = m[0];
      if (word.length < 2) continue;
      if (ignorarMayusculas && word.length > 1 && word === word.toUpperCase()) continue;
      if (isCorrect(word)) continue;
      if (capitulares && restoDeCapitular(masked, m.index, word, isCorrect)) continue;
      const ctx = contextAround(text, m.index, m.index + word.length);
      hallazgos.push({
        pagina,
        tipo: 'ortografía',
        motor: 'local',
        palabra: word,
        motivo: 'Palabra no encontrada en el diccionario es_CL',
        sugerencias: suggest(word),
        contexto: ctx,
        inicio: m.index,
        fin: m.index + word.length,
      });
    }
    // inicio/fin: posición en el texto normalizado de la página (sirve para cruzar con LanguageTool).
    hallazgos.sort((a, b) => a.inicio - b.inicio);
    return hallazgos;
  }

  return { checkPage, isCorrect, suggest };
}
