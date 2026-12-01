// Pruebas de la letra capitular (Ñ grande + "uble"): node test/capitular.mjs
import fs from 'fs';
import nspell from '../vendor/nspell/nspell.mjs';
import { jsPDF } from '../vendor/jspdf/jspdf.mjs';
import { aBase64 } from '../src/report.js';
import { createChecker, normalizePageText } from '../src/checker.js';
import { extractPages, textoYSegmentos, esCapitular, rectangulosDe } from '../src/pdftext.js';
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

let fallas = 0; let n = 0;
const ok = (c, m) => { n++; if (!c) { fallas++; console.log('FALLA: ' + m); } };
const leer = (r) => fs.readFileSync(new URL(r, import.meta.url));

// Fragmentos sintéticos con la forma que entrega pdf.js
const it = (str, x, y, h, w, eol = false) => ({ str, transform: [h, 0, 0, h, x, y], height: h, width: w ?? str.length * h * 0.5, hasEOL: eol });
const cap = it('Ñ', 72, 700, 48, 36, true);
const linea1 = it('uble, tierra verde,', 112, 736, 14);
ok(esCapitular(cap, linea1), 'detecta la capitular');
ok(!esCapitular(it('A', 72, 700, 14, 8), linea1), 'una letra de tamaño normal no es capitular');
ok(!esCapitular(cap, it('uble', 400, 736, 14)), 'texto lejos a la derecha no se une');
let r = textoYSegmentos({ items: [cap, linea1, it('', 0, 0, 0, 0, true), it('el edén de nuestros', 72, 690, 14)] });
ok(r.texto.startsWith('Ñuble, tierra verde,\n'), `une Ñ + uble (obtenido ${JSON.stringify(r.texto)})`);
r = textoYSegmentos({ items: [cap, linea1] }, { capitulares: false });
ok(r.texto.startsWith('Ñ\nuble'), 'la regla se puede desactivar');
r = textoYSegmentos({ items: [it('A', 72, 700, 48, 30, true), it('la casa', 120, 736, 14)] });
ok(r.texto.startsWith('A la casa'), `con hueco claro deja un espacio (obtenido ${JSON.stringify(r.texto)})`);
// Una letra por fragmento: el resaltado es un solo recuadro
const letras = [...'uble'].map((c, i) => it(c, 112 + i * 7, 736, 14, 7));
const seg = textoYSegmentos({ items: letras });
ok(rectangulosDe(seg.segmentos, 0, 4).length === 1, 'letras sueltas se resaltan en un solo recuadro');

// PDF real con capitular, creado con jsPDF
const doc = new jsPDF({ unit: 'pt', format: 'a4' });
doc.addFileToVFS('L.ttf', aBase64(leer('../vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf')));
doc.addFont('L.ttf', 'L', 'normal');
doc.setFont('L', 'normal');
doc.setFontSize(54); doc.text('Ñ', 72, 140);
doc.setFontSize(14);
doc.text('uble, tierra verde,', 112, 104);
doc.text('el edén de nuestros sueños,', 112, 122);
doc.text('que solo se encuentra aquí.', 72, 158);
const bytes = new Uint8Array(doc.output('arraybuffer'));
const checker = createChecker(nspell(leer('../dict/es_CL.aff').toString(), leer('../dict/es_CL.dic').toString()));
for (const capitulares of [true, false]) {
  let texto = '';
  await extractPages(pdfjs, bytes.slice(), async (_, t) => { texto = t; }, { capitulares });
  const hallazgos = checker.checkPage(normalizePageText(texto), 1).map((h) => h.palabra);
  if (capitulares) {
    ok(/Ñuble, tierra/.test(texto), `PDF: une la capitular (obtenido ${JSON.stringify(texto.slice(0, 30))})`);
    ok(!hallazgos.includes('uble'), `PDF: «uble» ya no se marca (hallazgos: ${hallazgos})`);
  } else {
    ok(hallazgos.includes('uble'), 'PDF: sin la regla, «uble» se marca como antes');
  }
}

console.log(fallas ? `${fallas} de ${n} pruebas fallaron` : `OK: ${n} pruebas de capitular correctas`);
process.exit(fallas ? 1 : 0);
