import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorState } from "@tiptap/pm/state";
import { Fragment, Slice } from "@tiptap/pm/model";
import type { Mark, Node as PMNode } from "@tiptap/pm/model";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/**
 * Comportamientos de escritura del aula que TipTap no trae de fábrica.
 *
 * 1. Mayúscula al empezar una oración. Quien toma apuntes en clase escribe
 *    rápido y de corrido; corregir la primera letra a mano rompe el ritmo. Se
 *    hace al pulsar espacio, que es cuando ya se sabe que la palabra terminó, y
 *    nunca sobre código, enlaces ni correos.
 *
 * 2. Conservar el tamaño de letra. El tamaño vive en la marca `textStyle`, y
 *    ProseMirror solo arrastra las marcas desde texto que ya existe: un bloque
 *    vacío (salir de una viñeta, activar una lista en una línea nueva, hacer
 *    clic en una línea en blanco) no tiene de dónde copiarlas y volvía al
 *    tamaño por defecto. Aquí se recuerda el último tamaño que el usuario USÓ
 *    (al escribir o al elegirlo en la barra) y:
 *      - se deja puesto como marca "guardada" cuando el cursor cae en un bloque
 *        vacío (appendTransaction);
 *      - se le da al texto pegado que no trae tamaño propio (transformPasted).
 *
 * 3. La viñeta / número de cada elemento de lista crece con el tamaño de SU
 *    texto: se calcula del primer texto del elemento y se publica en la
 *    variable CSS `--li-size`, que usa `li::marker` (ver styles.css).
 *
 * Todo el "último tamaño" vive fuera del documento a propósito: es estado de la
 * sesión de escritura, no del contenido, y el documento es compartido con el
 * otro lado de la clase.
 *
 * Va como plugin de ProseMirror y no como extensión de TipTap para no depender
 * de `@tiptap/core`, que no es dependencia directa del proyecto.
 */

export const CLAVE_TEXTO = new PluginKey<EstadoTexto>("freaknTextBehaviors");

interface EstadoTexto {
  ultimoTamano: string | null;
}

/** Fin de oración: punto, cierre de interrogación/exclamación o puntos suspensivos. */
const FIN_DE_ORACION = /[.!?…](["'”’)\]]*)\s+/gu;

/** Solo se aceptan tamaños CSS simples: viene de HTML pegado y acaba en un style. */
const TAMANO_VALIDO = /^\d+(\.\d+)?(px|pt|em|rem|%)$/;

function tamanoDeMarcas(marcas: readonly Mark[]): string | null {
  const t = marcas.find((m) => m.type.name === "textStyle")?.attrs?.fontSize as string | null | undefined;
  return t && TAMANO_VALIDO.test(t) ? t : null;
}

/** El tamaño de letra vigente en el cursor, o el del texto inmediatamente anterior. */
export function tamanoEnCursor(state: EditorState): string | null {
  const { $from } = state.selection;
  const propia = tamanoDeMarcas(state.storedMarks ?? $from.marks());
  if (propia) return propia;
  return tamanoDeMarcas($from.nodeBefore?.marks ?? []);
}

/** Último tamaño que el usuario usó (o null si volvió al tamaño de la página). */
export function ultimoTamanoUsado(state: EditorState): string | null {
  return CLAVE_TEXTO.getState(state)?.ultimoTamano ?? null;
}

/** Un bloque de texto vacío, que es donde queda el cursor al salir de la lista. */
function enBloqueVacio(state: EditorState): boolean {
  const { $from, empty } = state.selection;
  return empty && $from.parent.isTextblock && $from.parent.content.size === 0;
}

const esRemota = (tr: { getMeta: (k: string) => any }) => !!tr.getMeta("y-sync$")?.isChangeOrigin;

/** Tamaño del primer texto de un elemento de lista; undefined si no tiene texto. */
function tamanoDelPrimerTexto(item: PMNode): string | null | undefined {
  let encontrado: string | null | undefined;
  item.descendants((n) => {
    if (encontrado !== undefined) return false;
    if (n.isText) {
      encontrado = tamanoDeMarcas(n.marks);
      return false;
    }
    return true;
  });
  return encontrado;
}

/** Aplica `fn` a cada nodo de texto de un fragmento (a cualquier profundidad). */
function mapearTexto(frag: Fragment, fn: (n: PMNode) => PMNode, padreEsCodigo = false): Fragment {
  const salida: PMNode[] = [];
  frag.forEach((n) => {
    if (n.isText) salida.push(padreEsCodigo ? n : fn(n));
    else if (n.isLeaf) salida.push(n);
    else salida.push(n.copy(mapearTexto(n.content, fn, !!n.type.spec.code)));
  });
  return Fragment.fromArray(salida);
}

export function crearPluginDeTexto() {
  return new Plugin<EstadoTexto>({
    key: CLAVE_TEXTO,

    state: {
      init: () => ({ ultimoTamano: null }),
      apply(tr, valor, _anterior, nuevo) {
        // Lo que escribe otro usuario no cambia lo que YO estoy usando.
        if (esRemota(tr)) return valor;
        const sel = nuevo.selection;

        if (tr.docChanged) {
          if (!sel.empty) {
            // Tamaño aplicado a un rango desde la barra: se toma del texto marcado.
            const n = nuevo.doc.nodeAt(sel.from);
            return n?.isText ? { ultimoTamano: tamanoDeMarcas(n.marks) } : valor;
          }
          // En un bloque vacío no hay texto del que leer (p. ej. al activar una
          // lista): el "último tamaño" se conserva tal cual.
          if (enBloqueVacio(nuevo)) return valor;
          const t = tamanoDeMarcas(nuevo.storedMarks ?? sel.$from.marks());
          return t === valor.ultimoTamano ? valor : { ultimoTamano: t };
        }

        // Cambio explícito de marcas sin tocar el texto (elegir tamaño con el
        // cursor en una línea vacía, o volver a "Predeterminado").
        if (tr.storedMarksSet && sel.empty) {
          const t = tamanoDeMarcas(nuevo.storedMarks ?? []);
          return t === valor.ultimoTamano ? valor : { ultimoTamano: t };
        }
        return valor;
      },
    },

    appendTransaction(trs, _anterior, nuevo) {
      if (trs.some(esRemota)) return null;
      if (!trs.some((t) => t.docChanged || t.selectionSet)) return null;
      if (!enBloqueVacio(nuevo)) return null;
      const ultimo = CLAVE_TEXTO.getState(nuevo)?.ultimoTamano;
      if (!ultimo) return null;
      const tipo = nuevo.schema.marks.textStyle;
      if (!tipo || !nuevo.selection.$from.parent.type.allowsMarkType(tipo)) return null;

      const marcas = nuevo.storedMarks ?? nuevo.selection.$from.marks();
      const actual = marcas.find((m) => m.type === tipo);
      if (actual?.attrs?.fontSize) return null;

      const conTamano = tipo.create({ ...(actual?.attrs ?? {}), fontSize: ultimo });
      return nuevo.tr
        .setStoredMarks([...marcas.filter((m) => m.type !== tipo), conTamano])
        .setMeta("addToHistory", false);
    },

    props: {
      // Texto pegado SIN tamaño propio: toma el tamaño con el que se está
      // escribiendo. El que ya trae tamaño (copiado de otra parte del board o
      // de Word) lo conserva.
      transformPasted(slice, view) {
        const tipo = view.state.schema.marks.textStyle;
        const tamano = tamanoEnCursor(view.state) ?? ultimoTamanoUsado(view.state);
        if (!tipo || !tamano) return slice;
        const contenido = mapearTexto(slice.content, (n) => {
          const actual = n.marks.find((m) => m.type === tipo);
          if (actual?.attrs?.fontSize) return n;
          const nueva = tipo.create({ ...(actual?.attrs ?? {}), fontSize: tamano });
          return n.mark(nueva.addToSet(n.marks.filter((m) => m.type !== tipo)));
        });
        return new Slice(contenido, slice.openStart, slice.openEnd);
      },

      // Tamaño de la viñeta / número de cada elemento de lista.
      decorations(state) {
        const decos: Decoration[] = [];
        const { from, to } = state.selection;
        state.doc.descendants((node, pos) => {
          if (node.type.name !== "listItem" && node.type.name !== "taskItem") return true;
          let tamano = tamanoDelPrimerTexto(node);
          if (tamano === undefined) {
            // Elemento vacío: si el cursor está dentro, vale lo que se va a escribir.
            const dentro = from >= pos && to <= pos + node.nodeSize;
            tamano = dentro ? tamanoDeMarcas(state.storedMarks ?? []) : null;
          }
          decos.push(
            Decoration.node(pos, pos + node.nodeSize, {
              style: `--li-size: ${tamano ?? "var(--page-font-size, 1rem)"}`,
            }),
          );
          return true;
        });
        return decos.length ? DecorationSet.create(state.doc, decos) : null;
      },

      handleTextInput(view, from, to, text) {
        if (text !== " " || view.composing) return false;
        const { state } = view;
        const $from = state.doc.resolve(from);
        const bloque = $from.parent;
        if (!bloque.isTextblock || bloque.type.spec.code) return false;

        const inicio = $from.start();
        const escrito = state.doc.textBetween(inicio, from, "\n", " ");
        if (!escrito.trim()) return false;

        // Dónde empieza la oración actual: tras el último punto, o al principio
        // del bloque.
        FIN_DE_ORACION.lastIndex = 0;
        let corte = 0;
        for (const m of escrito.matchAll(FIN_DE_ORACION)) corte = (m.index ?? 0) + m[0].length;
        // Se saltan los espacios y la puntuación de apertura: en "¿que tal" la
        // primera letra de la oración es la "q", no el "¿".
        while (corte < escrito.length && /[\s¿¡"'“‘([«]/u.test(escrito[corte])) corte++;

        const letra = escrito[corte];
        if (!letra || !/\p{Ll}/u.test(letra)) return false;

        // Direcciones, correos y rutas se escriben en minúscula a propósito.
        const primeraPalabra = escrito.slice(corte).split(/\s/)[0] ?? "";
        if (/[@/:]/.test(primeraPalabra)) return false;

        const pos = inicio + corte;
        // El texto del bloque y las posiciones del documento solo coinciden si
        // no hay nodos intermedios (una imagen, un salto). Si no cuadra, se deja
        // escribir sin tocar nada.
        if (state.doc.textBetween(pos, pos + 1) !== letra) return false;

        const marcas = state.doc.resolve(pos + 1).marks();
        const tr = state.tr
          .replaceWith(pos, pos + 1, state.schema.text(letra.toUpperCase(), marcas))
          .insertText(" ", from, to);
        view.dispatch(tr.scrollIntoView());
        return true;
      },
    },
  });
}
