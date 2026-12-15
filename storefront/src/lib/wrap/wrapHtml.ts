/**
 * Lo que el servidor del sitio entrega en `/wrap/<codigo>-<nombre>`.
 *
 * Cada Wrap ya es una página completa: se sirve tal cual, sin React ni estilos
 * de la app. Solo se le agrega al <head> lo que no puede faltar (la tarjeta de
 * WhatsApp y el "no me indexes").
 */

const SITE_URL = "https://freaknenglish.com";
const TITULO = "Tu Freakn' Wrap 2026";
const DESCRIPCION = "Tu año en Freakn' English, hecho solo para ti.";
/** Si se cambia la imagen hay que cambiarle el nombre: WhatsApp guarda la anterior. */
const IMAGEN = `${SITE_URL}/og-wrap-2026.png`;
const WHATSAPP = "573012646770";

const atributo = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * El Wrap corre aislado del sitio (cabecera CSP `sandbox`, abajo): así no puede
 * leer la sesión de quien lo abre. En ese modo el navegador lanza un error al
 * tocar `localStorage`; se le da uno en memoria para que la página no se caiga.
 */
const ALMACEN_EN_MEMORIA = `<script>(function(){["localStorage","sessionStorage"].forEach(function(n){try{window[n]}catch(e){var m={};try{Object.defineProperty(window,n,{configurable:true,value:{getItem:function(k){return Object.prototype.hasOwnProperty.call(m,k)?m[k]:null},setItem:function(k,v){m[k]=String(v)},removeItem:function(k){delete m[k]},clear:function(){m={}},key:function(i){return Object.keys(m)[i]||null},get length(){return Object.keys(m).length}}})}catch(_){}}})})();</script>`;

function etiquetas(url: string) {
  const og: Array<[string, string]> = [
    ["og:title", TITULO],
    ["og:description", DESCRIPCION],
    ["og:image", IMAGEN],
    ["og:image:type", "image/png"],
    ["og:image:width", "1200"],
    ["og:image:height", "630"],
    ["og:image:alt", TITULO],
    ["og:url", url],
    ["og:type", "website"],
    ["og:site_name", "Freakn' English"],
    ["og:locale", "es_CO"],
  ];
  return [
    `<meta charset="utf-8">`,
    `<meta name="robots" content="noindex, nofollow, noarchive">`,
    ...og.map(([p, c]) => `<meta property="${p}" content="${atributo(c)}">`),
    `<meta name="twitter:card" content="summary_large_image">`,
  ].join("");
}

/** Metas del archivo que competirían con las nuestras. */
const META_REPETIDA =
  /<meta\b(?=[^>]*\b(?:property|name)\s*=\s*["']?(?:og:|twitter:|robots\b|googlebot\b))(?:"[^"]*"|'[^']*'|[^'">])*>/gi;

export function prepararWrap(html: string, enlace: string): string {
  // Solo se toca lo que va antes del <body>: lo demás son fotos en base64.
  const corte = html.search(/<body[\s>]/i);
  let cabeza = (corte < 0 ? html : html.slice(0, corte)).replace(META_REPETIDA, "");
  const resto = corte < 0 ? "" : html.slice(corte);

  let nuestras = etiquetas(`${SITE_URL}/wrap/${enlace}`);
  if (!/<meta[^>]+name\s*=\s*["']?viewport/i.test(cabeza)) {
    nuestras += `<meta name="viewport" content="width=device-width, initial-scale=1">`;
  }
  if (!/<title[\s>]/i.test(cabeza)) nuestras += `<title>${atributo(TITULO)}</title>`;
  if (!/<link[^>]+rel\s*=\s*["']?(?:shortcut )?icon/i.test(cabeza)) {
    nuestras += `<link rel="icon" type="image/png" href="/favicon.png">`;
  }
  nuestras += ALMACEN_EN_MEMORIA;

  // Con función y no con texto: un "$&" en el reemplazo se interpretaría.
  if (/<head(?:\s[^>]*)?>/i.test(cabeza)) {
    cabeza = cabeza.replace(/<head(?:\s[^>]*)?>/i, (m) => m + nuestras);
  } else if (/<html(?:\s[^>]*)?>/i.test(cabeza)) {
    cabeza = cabeza.replace(/<html(?:\s[^>]*)?>/i, (m) => `${m}<head>${nuestras}</head>`);
  } else if (/<!doctype[^>]*>/i.test(cabeza)) {
    cabeza = cabeza.replace(/<!doctype[^>]*>/i, (m) => m + nuestras);
  } else {
    cabeza = `<!doctype html>${nuestras}${cabeza}`;
  }
  return cabeza + resto;
}

const CABECERAS = {
  "Content-Type": "text/html; charset=utf-8",
  // Aunque alguien publique el link, Google no lo guarda. No se bloquea en
  // robots.txt a propósito: si Google no puede entrar, tampoco lee el noindex,
  // y WhatsApp usa ese mismo archivo para decidir si arma la tarjeta.
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  // El link ES la llave: que no se filtre a los sitios que se abran desde aquí.
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

export function respuestaWrap(html: string, enlace: string): Response {
  return new Response(prepararWrap(html, enlace), {
    headers: {
      ...CABECERAS,
      // Si corrigen un Wrap, el alumno ve la versión nueva al volver a abrirlo.
      "Cache-Control": "private, no-cache",
      "Content-Security-Policy":
        "sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads allow-top-navigation-by-user-activation",
    },
  });
}

/**
 * Una cinta suelta: la misma que envuelve el título en la tarjeta de WhatsApp.
 * El dibujo es mucho más ancho que un celular para que en computador la cinta
 * siga de largo en vez de agrandarse.
 */
const TRAZO =
  "M-640 90C-520 150-460 30-340 80-220 130-90 170-30 118 60 40 128 66 150 118 172 172 98 190 92 136 86 70 214 38 262 106 300 160 350 170 430 92 510 14 600 40 680 90 760 140 880 150 1010 80";
const CRUCE = "M92 136C86 70 214 38 262 106";
const CINTA = `<svg aria-hidden="true" viewBox="-600 0 1590 236" preserveAspectRatio="xMidYMax slice"><g transform="translate(0 46)" fill="none" stroke-linejoin="round"><path d="${TRAZO}" stroke="#0B0B0B" stroke-width="32"/><path d="${TRAZO}" stroke="#FEF6C7" stroke-width="28"/><path d="${CRUCE}" stroke="#0B0B0B" stroke-width="32"/><path d="${CRUCE}M92.6 142 91.6 130M258.5 101 265.5 111" stroke="#FEF6C7" stroke-width="28"/></g></svg>`;

function paginaAviso(a: { titulo: string; h1: string; texto: string; ayuda: string; mensaje: string; boton: string }) {
  const wa = `https://wa.me/${WHATSAPP}?text=${encodeURIComponent(a.mensaje)}`;
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#EBD81A">
<title>${a.titulo}</title>
<link rel="icon" type="image/png" href="/favicon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,800&family=Plus+Jakarta+Sans:wght@400;700&display=swap">
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;background:#FEF6C7;color:#0B0B0B;font-family:"Plus Jakarta Sans",system-ui,sans-serif;-webkit-text-size-adjust:100%}
::selection{background:#EBD81A}
.banda{position:relative;height:236px;flex:none;overflow:hidden;background:#EBD81A;border-bottom:2px solid #0B0B0B}
.banda svg{position:absolute;inset:0;width:100%;height:100%}
.logo{position:absolute;left:max(24px,calc(50% - 240px));top:18px;display:flex;align-items:center;min-height:44px}
.logo img{display:block;height:34px;width:auto}
main{flex:1;width:100%;max-width:528px;margin:0 auto;padding:36px 24px calc(28px + env(safe-area-inset-bottom));display:flex;flex-direction:column}
h1{margin:0;font:800 38px/40px "Bricolage Grotesque","Plus Jakarta Sans",system-ui,sans-serif;letter-spacing:-.02em;text-transform:uppercase;text-wrap:balance}
mark{position:relative;display:inline-block;padding:0 .12em;isolation:isolate;background:none;color:inherit}
mark:before{content:"";position:absolute;z-index:-1;inset:12% -2% 8%;background:#EBD81A;border-radius:.2em;transform:skewX(-4deg) rotate(-1deg)}
p{margin:18px 0 0;font-size:17px;line-height:26px;color:#2E2E2E;text-wrap:pretty}
.salida{margin-top:auto;padding-top:40px;display:flex;flex-direction:column;gap:8px}
.salida p{margin:0 0 6px;font-size:15px;line-height:22px}
a{color:inherit;text-underline-offset:4px}
.boton{display:flex;align-items:center;justify-content:center;gap:10px;min-height:54px;padding:8px 20px;border-radius:27px;background:#0B0B0B;color:#FEF6C7;font-size:16px;font-weight:700;text-align:center;text-decoration:none;transition:background-color .16s ease-out}
.boton:hover{background:#333}
.otro{display:flex;align-items:center;justify-content:center;min-height:48px;font-size:15px;font-weight:700}
.otro:hover{text-decoration-thickness:2px}
a:focus-visible{outline:3px solid #0B0B0B;outline-offset:2px;box-shadow:0 0 0 7px #EBD81A}
@media (max-width:340px){h1{font-size:32px;line-height:34px}}
@media (min-width:640px){.salida{margin-top:0}}
@media (prefers-reduced-motion:reduce){.boton{transition:none}}
</style>
</head>
<body>
<div class="banda">${CINTA}<a class="logo" href="/" aria-label="Freakn' English, ir al inicio"><img src="/logo-freakn.svg" alt="Freakn'" width="114" height="34"></a></div>
<main>
<h1>${a.h1}</h1>
<p>${a.texto}</p>
<div class="salida">
<p>${a.ayuda}</p>
<a class="boton" href="${atributo(wa)}"><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/></svg>${a.boton}</a>
<a class="otro" href="/">Conocer Freakn' English</a>
</div>
</main>
</body>
</html>`;
}

export function respuestaNoEncontrado(): Response {
  return new Response(
    paginaAviso({
      titulo: "No encontramos este Wrap",
      h1: "No encontramos este <mark>Wrap</mark>",
      texto:
        "Puede que al link le falte un pedazo. Vuelve al mensaje que te enviamos y tócalo ahí mismo, sin copiarlo a mano.",
      ayuda: "¿Sigue sin abrir? Te lo mandamos otra vez.",
      mensaje: "Hola, no me abre el link de mi Freakn' Wrap 2026. ¿Me lo pueden enviar otra vez?",
      boton: "Pedir mi link por WhatsApp",
    }),
    { status: 404, headers: { ...CABECERAS, "Cache-Control": "no-store" } },
  );
}

/** El link puede estar bien y ser nuestro servidor el que falló: no se le echa la culpa al link. */
export function respuestaSinServicio(): Response {
  return new Response(
    paginaAviso({
      titulo: "Tu Wrap no cargó",
      h1: "Tu Wrap no <mark>cargó</mark>",
      texto: "Tu link está bien, el problema es nuestro. Espera un minuto y vuelve a abrirlo.",
      ayuda: "¿Sigue igual? Escríbenos y lo revisamos.",
      mensaje: "Hola, mi Freakn' Wrap 2026 no carga. ¿Me ayudan?",
      boton: "Escribir por WhatsApp",
    }),
    { status: 503, headers: { ...CABECERAS, "Cache-Control": "no-store", "Retry-After": "60" } },
  );
}
