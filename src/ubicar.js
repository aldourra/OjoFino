// "Ver en el PDF": muestra la página del documento original con la palabra resaltada
// y permite saltar al hallazgo anterior o siguiente. Todo ocurre en el dispositivo.
import { textoYSegmentos, rectangulosDe } from './pdftext.js';
import { normalizarConMapa, tramoOriginal } from './checker.js';
import { etiquetaUbicacion, etiquetaMotor } from './report.js';

const FUENTES = new URL('../vendor/pdfjs/standard_fonts/', import.meta.url).href;

// Ancho relativo de un texto en una fuente proporcional común: ubica mejor la palabra
// dentro de un fragmento largo que contar caracteres.
let ctxMedida = null;
function medirTexto(t) {
  if (!ctxMedida) {
    ctxMedida = document.createElement('canvas').getContext('2d');
    ctxMedida.font = '100px Helvetica, Arial, sans-serif';
  }
  return ctxMedida.measureText(t).width;
}

export function crearVisorOriginal(pdfjsLib) {
  const capa = document.createElement('div');
  capa.className = 'visor';
  capa.hidden = true;
  capa.innerHTML = `
    <div class="visor-barra">
      <button type="button" data-accion="cerrar">Cerrar</button>
      <span class="visor-zoom">
        <button type="button" data-accion="anterior" aria-label="Hallazgo anterior">◀</button>
        <span data-posicion></span>
        <button type="button" data-accion="siguiente" aria-label="Hallazgo siguiente">▶</button>
      </span>
      <span class="visor-zoom">
        <button type="button" data-accion="menos" aria-label="Alejar">−</button>
        <button type="button" data-accion="mas" aria-label="Acercar">+</button>
      </span>
    </div>
    <div class="visor-detalle" data-detalle></div>
    <div class="visor-paginas" tabindex="0"></div>`;
  document.body.append(capa);

  const contenedor = capa.querySelector('.visor-paginas');
  const posicion = capa.querySelector('[data-posicion]');
  const detalle = capa.querySelector('[data-detalle]');
  let bytesActuales = null;
  let doc = null;
  let lista = [];
  let indice = 0;
  let zoom = 1;
  let generacion = 0;
  let opcionesTexto = {};

  async function dibujar() {
    const gen = ++generacion;
    const h = lista[indice];
    posicion.textContent = `${indice + 1} de ${lista.length}`;
    detalle.replaceChildren();
    const fuerte = document.createElement('strong');
    fuerte.textContent = `«${h.palabra}»`;
    detalle.append(fuerte, ` · pág. ${etiquetaUbicacion(h)} · ${etiquetaMotor(h)} · ${h.motivo}`);

    const page = await doc.getPage(h.pagina);
    const content = await page.getTextContent();
    if (gen !== generacion) return;
    const { texto, segmentos } = textoYSegmentos(content, opcionesTexto);
    const { origen } = normalizarConMapa(texto);
    const { desde, hasta } = tramoOriginal(origen, h.inicio, h.fin);
    const rects = rectangulosDe(segmentos, desde, hasta, medirTexto);

    const anchoDisponible = Math.max(320, contenedor.clientWidth - 24);
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const base = page.getViewport({ scale: 1 });
    const escala = (anchoDisponible / base.width) * zoom;
    const vp = page.getViewport({ scale: escala });
    const vpAlta = page.getViewport({ scale: escala * dpr });

    const hoja = document.createElement('div');
    hoja.className = 'visor-hoja';
    hoja.style.width = `${Math.floor(vp.width)}px`;
    hoja.style.height = `${Math.floor(vp.height)}px`;
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(vpAlta.width);
    canvas.height = Math.floor(vpAlta.height);
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    hoja.append(canvas);
    let primera = null;
    for (const r of rects) {
      const [x1, y1, x2, y2] = vp.convertToViewportRectangle([r.x, r.y, r.x + r.w, r.y + r.h]);
      const marca = document.createElement('div');
      marca.className = 'visor-marca';
      marca.style.left = `${Math.min(x1, x2) - 2}px`;
      marca.style.top = `${Math.min(y1, y2) - 2}px`;
      marca.style.width = `${Math.abs(x2 - x1) + 4}px`;
      marca.style.height = `${Math.abs(y2 - y1) + 4}px`;
      hoja.append(marca);
      primera = primera || marca;
    }
    if (!rects.length) {
      const aviso = document.createElement('p');
      aviso.className = 'visor-aviso';
      aviso.textContent = 'No se pudo marcar la palabra exacta; está en esta página.';
      detalle.append(aviso);
    }
    contenedor.replaceChildren(hoja);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vpAlta }).promise;
    if (gen !== generacion) return;
    if (primera) primera.scrollIntoView({ block: 'center', inline: 'center' });
    else contenedor.scrollTop = 0;
  }

  function mover(delta) {
    if (!lista.length) return;
    indice = (indice + delta + lista.length) % lista.length;
    dibujar().catch(() => {});
  }

  async function cerrar() {
    capa.hidden = true;
    document.body.classList.remove('sin-scroll');
    generacion++;
    contenedor.replaceChildren();
  }

  capa.addEventListener('click', (e) => {
    const accion = e.target.closest('[data-accion]')?.dataset.accion;
    if (accion === 'cerrar') cerrar();
    else if (accion === 'anterior') mover(-1);
    else if (accion === 'siguiente') mover(1);
    else if (accion === 'mas') { zoom = Math.min(4, zoom + 0.5); dibujar().catch(() => {}); }
    else if (accion === 'menos') { zoom = Math.max(0.5, zoom - 0.5); dibujar().catch(() => {}); }
  });
  document.addEventListener('keydown', (e) => {
    if (capa.hidden) return;
    if (e.key === 'Escape') cerrar();
    else if (e.key === 'ArrowRight') mover(1);
    else if (e.key === 'ArrowLeft') mover(-1);
  });

  return {
    /**
     * @param bytes   PDF original (Uint8Array, se guarda solo en memoria)
     * @param hallazgos lista para saltar entre ellos
     * @param i       hallazgo a mostrar primero
     */
    async abrir(bytes, hallazgos, i, opciones = {}) {
      opcionesTexto = opciones;
      if (bytes !== bytesActuales || !doc) {
        if (doc) await doc.destroy();
        // pdf.js transfiere el búfer al worker: se le pasa una copia.
        doc = await pdfjsLib.getDocument({
          data: bytes.slice(), standardFontDataUrl: FUENTES, isEvalSupported: false, verbosity: 0,
        }).promise;
        bytesActuales = bytes;
      }
      lista = hallazgos;
      indice = Math.max(0, Math.min(i, lista.length - 1));
      zoom = 1;
      capa.hidden = false;
      document.body.classList.add('sin-scroll');
      await dibujar();
    },
    cerrar,
  };
}
