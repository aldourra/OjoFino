// Extracción de texto por página con pdf.js. Todo ocurre en el dispositivo.

/**
 * Convierte el contenido de texto de pdf.js en una cadena con saltos de línea.
 */
export function textContentToString(content, opciones = {}) {
  return textoYSegmentos(content, opciones).texto;
}

/**
 * ¿`cap` es una letra capitular (letra mayúscula suelta, mucho más alta que el texto)
 * y `item` es el comienzo del texto que va a su derecha?
 */
export function esCapitular(cap, item) {
  if (!cap || !/^\p{Lu}$/u.test(cap.str.trim()) || !/^\s*\p{L}/u.test(item.str)) return false;
  const altoCap = cap.height || 0;
  const alto = item.height || 0;
  if (!alto || altoCap < alto * 1.8) return false;
  const [x, y] = [item.transform[4], item.transform[5]];
  const xCap = cap.transform[4];
  const yCap = cap.transform[5];
  const finCap = xCap + (cap.width || altoCap * 0.7);
  const ladoDerecho = x >= xCap + (finCap - xCap) * 0.3 && x <= finCap + altoCap;
  const junto = y >= yCap - alto && y <= yCap + altoCap;
  return ladoDerecho && junto;
}

/**
 * Igual que textContentToString, pero además devuelve qué fragmento de pdf.js produjo
 * cada tramo del texto: [{ desde, hasta, item }]. Sirve para marcar una palabra en la página.
 */
export function textoYSegmentos(content, { capitulares = true } = {}) {
  const segmentos = [];
  // Decide si hay espacio entre dos fragmentos según su distancia real en la
  // página: muchos PDF parten palabras o separan la puntuación en fragmentos
  // distintos, y agregar siempre un espacio crearía errores falsos.
  let out = '';
  let prev = null;
  let finDeLinea = true;
  for (const item of content.items) {
    if (!('str' in item)) continue;
    if (item.str === '') {
      if (item.hasEOL && !out.endsWith('\n')) { out += '\n'; finDeLinea = true; }
      continue;
    }
    if (capitulares && prev && esCapitular(prev, item)) {
      // Letra capitular: se une a la palabra siguiente ("Ñ" + "uble" -> "Ñuble"),
      // o con un espacio si en la página hay un hueco claro ("A" + "la casa").
      const fin = segmentos[segmentos.length - 1].hasta;
      out = out.slice(0, fin);
      const hueco = item.transform[4] - (prev.transform[4] + (prev.width || 0));
      if (hueco > (item.height || 10) * 0.6 && !item.str.startsWith(' ')) out += ' ';
    } else if (prev && !finDeLinea) {
      const alto = item.height || prev.height || 10;
      const mismaLinea = Math.abs(item.transform[5] - prev.transform[5]) < alto * 0.5;
      if (!mismaLinea) {
        out += '\n';
      } else {
        const hueco = item.transform[4] - (prev.transform[4] + prev.width);
        if (hueco > alto * 0.15 && !out.endsWith(' ') && !item.str.startsWith(' ')) out += ' ';
      }
    }
    segmentos.push({ desde: out.length, hasta: out.length + item.str.length, item });
    out += item.str;
    finDeLinea = !!item.hasEOL;
    if (finDeLinea) out += '\n';
    prev = item;
  }
  return { texto: out, segmentos };
}

/**
 * Rectángulos (en unidades de la página PDF) que cubren el tramo [desde, hasta) del texto
 * extraído. La posición dentro de un fragmento se estima con `medir` (ancho relativo del
 * texto; por omisión, número de caracteres), así que el resaltado es aproximado.
 */
export function rectangulosDe(segmentos, desde, hasta, medir = (t) => t.length) {
  const rects = [];
  for (const { desde: d, hasta: h, item } of segmentos) {
    if (h <= desde || d >= hasta || !item.str.length) continue;
    const ini = Math.max(d, desde) - d;
    const fin = Math.min(h, hasta) - d;
    const [, , c, dd, e, f] = item.transform;
    const alto = item.height || Math.hypot(c, dd) || 10;
    const ancho = item.width || alto * 0.5 * item.str.length;
    const total = medir(item.str) || item.str.length;
    const x0 = (ancho * medir(item.str.slice(0, ini))) / total;
    const x1 = (ancho * medir(item.str.slice(0, fin))) / total;
    rects.push({
      x: e + x0,
      y: f - alto * 0.25,
      w: Math.max(x1 - x0, alto * 0.3),
      h: alto * 1.25,
    });
  }
  return unirRectangulos(rects);
}

/** Une los rectángulos contiguos de una misma línea (PDF con una letra por fragmento). */
function unirRectangulos(rects) {
  const out = [];
  for (const r of rects) {
    const u = out[out.length - 1];
    const mismaLinea = u && Math.abs(u.y - r.y) < Math.max(u.h, r.h) * 0.4;
    if (mismaLinea && r.x >= u.x - u.h * 0.2 && r.x <= u.x + u.w + Math.max(u.h, r.h) * 0.6) {
      const x2 = Math.max(u.x + u.w, r.x + r.w);
      const y2 = Math.max(u.y + u.h, r.y + r.h);
      u.x = Math.min(u.x, r.x); u.y = Math.min(u.y, r.y);
      u.w = x2 - u.x; u.h = y2 - u.y;
    } else {
      out.push({ ...r });
    }
  }
  return out;
}

/**
 * Recorre las páginas de un PDF y llama a onPage(numero, texto, total).
 * @param pdfjsLib  módulo pdf.js ya cargado
 * @param data      Uint8Array con el PDF
 */
export async function extractPages(pdfjsLib, data, onPage, opciones = {}) {
  const doc = await pdfjsLib.getDocument({
    data,
    isEvalSupported: false,
    disableAutoFetch: true,
    useSystemFonts: false,
    verbosity: 0, // solo errores; se extrae texto, no se dibujan fuentes
  }).promise;
  const total = doc.numPages;
  for (let n = 1; n <= total; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    await onPage(n, textContentToString(content, opciones), total);
    page.cleanup();
  }
  await doc.destroy();
  return total;
}
