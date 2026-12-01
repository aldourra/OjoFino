// Pruebas de ubicación (línea aproximada y resaltado en la página): node test/ubicacion.mjs
import fs from 'fs';
import nspell from '../vendor/nspell/nspell.mjs';
import { createChecker, normalizePageText, normalizarConMapa, tramoOriginal, asignarLineas } from '../src/checker.js';
import { textoYSegmentos, textContentToString, rectangulosDe } from '../src/pdftext.js';
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

let fallas = 0; let n = 0;
const ok = (c, m) => { n++; if (!c) { fallas++; console.log('FALLA: ' + m); } };

// Mapa del texto normalizado al original
const raw = 'Primera línea  \n  segunda pala-\nbra aquí\nfin';
const { texto, origen } = normalizarConMapa(raw);
ok(texto === 'Primera línea\nsegunda palabra aquí\nfin', `normaliza (obtenido ${JSON.stringify(texto)})`);
ok(origen.length === texto.length + 1, 'mapa con un elemento por carácter + fin');
const iPal = texto.indexOf('palabra');
const t = tramoOriginal(origen, iPal, iPal + 7);
ok(raw.slice(t.desde, t.hasta) === 'pala-\nbra', 'tramo original de una palabra unida');
const lin = asignarLineas([{ inicio: texto.indexOf('Primera') }, { inicio: iPal }, { inicio: texto.indexOf('aquí') }, { inicio: texto.indexOf('fin') }], raw);
ok(lin.map((h) => h.linea).join() === '1,2,3,4', `líneas según el texto original (obtenido ${lin.map((h) => h.linea)})`);
ok(normalizePageText('a  \n  b') === 'a\nb' && normalizePageText('  a') === '  a', 'espacios junto a saltos');

// Con el PDF de prueba: cada hallazgo tiene línea y se puede marcar en su página
const leer = (r) => fs.readFileSync(new URL(r, import.meta.url));
const checker = createChecker(nspell(leer('../dict/es_CL.aff').toString(), leer('../dict/es_CL.dic').toString()));
const doc = await pdfjs.getDocument({ data: new Uint8Array(leer('./prueba.pdf')), verbosity: 0 }).promise;
let total = 0;
for (let p = 1; p <= doc.numPages; p++) {
  const content = await (await doc.getPage(p)).getTextContent();
  const { texto: crudo, segmentos } = textoYSegmentos(content);
  ok(crudo === textContentToString(content), 'textoYSegmentos = textContentToString');
  const normal = normalizePageText(crudo);
  const hallazgos = asignarLineas(checker.checkPage(normal, p), crudo);
  const { origen: o } = normalizarConMapa(crudo);
  for (const h of hallazgos) {
    total++;
    ok(Number.isInteger(h.linea) && h.linea >= 1, `línea válida para «${h.palabra}»`);
    const { desde, hasta } = tramoOriginal(o, h.inicio, h.fin);
    const enOriginal = crudo.slice(desde, hasta).replace(/-\n/g, '').replace(/\s+/g, ' ');
    ok(enOriginal === h.palabra, `el tramo original es la palabra («${enOriginal}» vs «${h.palabra}»)`);
    const rects = rectangulosDe(segmentos, desde, hasta);
    ok(rects.length > 0 && rects.every((r) => r.w > 0 && r.h > 0), `rectángulo para «${h.palabra}» en p.${p}`);
  }
}
await doc.destroy();
ok(total === 13, `13 hallazgos revisados (obtenido ${total})`);

console.log(fallas ? `${fallas} de ${n} pruebas fallaron` : `OK: ${n} pruebas de ubicación correctas`);
process.exit(fallas ? 1 : 0);
