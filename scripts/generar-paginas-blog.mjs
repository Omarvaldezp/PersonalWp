// Genera una página por cada entrada publicada: src/blog/<slug>/index.html
//
// WhatsApp, Facebook, LinkedIn y X leen el título, el resumen y la imagen del
// HTML tal como sale del servidor, sin ejecutar JavaScript. Por eso cada
// entrada necesita su propio archivo con esos datos ya escritos. El texto del
// artículo NO se copia aquí: la página lo sigue cargando de Supabase, así que
// una corrección hecha en el panel se ve de inmediato.
//
// Lo corre "npm run build", que el workflow de deploy ejecuta antes de publicar.
// A mano: npm ci && node scripts/generar-paginas-blog.mjs
//
// src/blog/ no se guarda en git (ver .gitignore): se arma en cada deploy.

import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';

const SITIO = 'https://omarvaldez.com';
const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const DESTINO = path.join(SRC, 'blog');
const ANCHO = 1200, ALTO = 630; // medida que piden Facebook y LinkedIn

// Escapa para usarse dentro de un atributo entre comillas dobles o de <title>.
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Reemplaza una sola aparición y falla si la plantilla cambió: es preferible
// que se detenga el deploy a publicar páginas sin sus datos.
function cambiar(html, buscar, nuevo) {
    const veces = html.split(buscar).length - 1;
    if (veces !== 1) throw new Error(`entrada.html: se esperaba 1 vez y hay ${veces}: ${buscar}`);
    return html.replace(buscar, () => nuevo);
}

function ponerAtributo(html, id, atributo, valor) {
    const etiqueta = html.match(new RegExp(`<(?:meta|link)[^>]*\\sid="${id}"[^>]*>`));
    if (!etiqueta) throw new Error(`entrada.html ya no tiene la etiqueta con id="${id}"`);
    const nueva = etiqueta[0].replace(new RegExp(`\\s${atributo}="[^"]*"`), () => ` ${atributo}="${esc(valor)}"`);
    return cambiar(html, etiqueta[0], nueva);
}

async function leerPublicadas() {
    // La dirección del proyecto y la llave anónima (pública) salen del mismo
    // archivo que usa el sitio, para no tenerlas en dos lados.
    const config = await readFile(path.join(SRC, 'js/supabase-config.js'), 'utf8');
    const url = config.match(/https:\/\/[a-z0-9]+\.supabase\.co/)?.[0];
    const llave = config.match(/eyJ[\w-]+\.[\w-]+\.[\w-]+|sb_publishable_[\w-]+/)?.[0];
    if (!url || !llave) throw new Error('No encontré la conexión en src/js/supabase-config.js');

    const res = await fetch(`${url}/rest/v1/posts?select=slug,title,excerpt,image_url&published=eq.true&order=created_at.desc`,
        { headers: { apikey: llave, Authorization: `Bearer ${llave}` }, signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`Supabase respondió ${res.status} al pedir las entradas`);
    return res.json();
}

async function leerImagen(url) {
    // Las que viven en el repo se leen del disco: podrían no estar publicadas aún.
    if (url.startsWith(`${SITIO}/`)) {
        const local = path.join(SRC, decodeURIComponent(new URL(url).pathname));
        if (local.startsWith(SRC) && existsSync(local)) return readFile(local);
    }
    const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`respondió ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
}

// Portada en JPEG de 1200x630 (LinkedIn no acepta WebP). Las horizontales se
// recortan al centro; las verticales o cuadradas van completas sobre un fondo
// hecho con la misma imagen desenfocada, para no cortarles el texto.
async function imagenParaCompartir(original) {
    const { width, height } = await sharp(original).metadata();
    const jpeg = { quality: 84, mozjpeg: true };
    if (width / height >= 1.5) {
        return sharp(original).resize(ANCHO, ALTO, { fit: 'cover' }).flatten({ background: '#0f172a' }).jpeg(jpeg).toBuffer();
    }
    const fondo = await sharp(original).resize(ANCHO, ALTO, { fit: 'cover' }).flatten({ background: '#0f172a' })
        .blur(30).modulate({ brightness: 0.55 }).toBuffer();
    const frente = await sharp(original).resize(ANCHO, ALTO, { fit: 'inside' }).toBuffer();
    return sharp(fondo).composite([{ input: frente }]).jpeg(jpeg).toBuffer();
}

const plantilla = await readFile(path.join(SRC, 'entrada.html'), 'utf8');
const entradas = await leerPublicadas();
if (!entradas.length) throw new Error('Supabase no devolvió ninguna entrada publicada; no genero nada');

await rm(DESTINO, { recursive: true, force: true });

for (const p of entradas) {
    // El slug se vuelve nombre de carpeta: nada de diagonales, puntos ni acentos.
    if (!/^[A-Za-z0-9_-]+$/.test(p.slug)) {
        console.warn(`::warning::"${p.slug}" tiene caracteres que no van en una dirección; se omite`);
        continue;
    }
    const carpeta = path.join(DESTINO, p.slug);
    await mkdir(carpeta, { recursive: true });

    let imagen = `${SITIO}/img/og-default.jpg`;
    if (p.image_url) {
        try {
            const jpg = await imagenParaCompartir(await leerImagen(p.image_url));
            await writeFile(path.join(carpeta, 'compartir.jpg'), jpg);
            // Las imágenes se guardan en caché un año: ?v= cambia si cambia la portada.
            const version = createHash('sha256').update(jpg).digest('hex').slice(0, 8);
            imagen = `${SITIO}/blog/${p.slug}/compartir.jpg?v=${version}`;
        } catch (e) {
            console.warn(`::warning::No pude preparar la portada de "${p.slug}" (${e.message}); uso la genérica`);
        }
    }

    const direccion = `${SITIO}/blog/${p.slug}/`;
    const resumen = p.excerpt || p.title;
    let html = plantilla;
    html = cambiar(html, '<title id="pageTitle">Blog | Dr. Omar Valdez Palazuelos</title>',
        `<title id="pageTitle">${esc(p.title)} | Dr. Omar Valdez Palazuelos</title>`);
    html = ponerAtributo(html, 'metaDesc', 'content', resumen);
    html = ponerAtributo(html, 'canonicalUrl', 'href', direccion);
    html = ponerAtributo(html, 'ogTitle', 'content', p.title);
    html = ponerAtributo(html, 'ogDesc', 'content', resumen);
    html = ponerAtributo(html, 'ogUrl', 'content', direccion);
    html = ponerAtributo(html, 'ogImage', 'content', imagen);
    html = ponerAtributo(html, 'twTitle', 'content', p.title);
    html = ponerAtributo(html, 'twDesc', 'content', resumen);
    await writeFile(path.join(carpeta, 'index.html'), html);
    console.log(`blog/${p.slug}/${imagen.includes('og-default') ? '  (imagen genérica)' : ''}`);
}
