// Extracción de texto por página con pdf.js. Todo ocurre en el dispositivo.

/**
 * Convierte el contenido de texto de pdf.js en una cadena con saltos de línea.
 */
export function textContentToString(content) {
  return textoYSegmentos(content).texto;
}

/**
 * Igual que textContentToString, pero además devuelve qué fragmento de pdf.js produjo
 * cada tramo del texto: [{ desde, hasta, item }]. Sirve para marcar una palabra en la página.
 */
export function textoYSegmentos(content) {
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
    if (prev && !finDeLinea) {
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
  return rects;
}

/**
 * Recorre las páginas de un PDF y llama a onPage(numero, texto, total).
 * @param pdfjsLib  módulo pdf.js ya cargado
 * @param data      Uint8Array con el PDF
 */
export async function extractPages(pdfjsLib, data, onPage) {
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
    await onPage(n, textContentToString(content), total);
    page.cleanup();
  }
  await doc.destroy();
  return total;
}
