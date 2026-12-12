import { Extension, Mark } from "@tiptap/react";
import type { Editor } from "@tiptap/react";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import type { Mark as PMMark, Node as PMNode } from "@tiptap/pm/model";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { EditorView } from "@tiptap/pm/view";

/**
 * Extensiones propias del editor del board (lo que TipTap no trae y que el
 * profe espera de un editor tipo Google Docs). Todo vive en el esquema de
 * ProseMirror —marcas y atributos de nodo— así que viaja por Yjs sin tocar
 * nada del proveedor de colaboración. Lo único que NO se guarda en el documento
 * es el estado de la interfaz (búsqueda, pincel de formato).
 */

// ─────────────────────────────── Subíndice / superíndice ──────────────────────

export const Subindice = Mark.create({
  name: "sub",
  // Mutuamente excluyentes: aplicar uno quita el otro.
  excludes: "sub sup",
  parseHTML() {
    return [{ tag: "sub" }, { style: "vertical-align", getAttrs: (v) => (v === "sub" ? null : false) }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["sub", HTMLAttributes, 0];
  },
  addKeyboardShortcuts() {
    return { "Mod-,": () => this.editor.commands.toggleMark(this.name) };
  },
});

export const Superindice = Mark.create({
  name: "sup",
  excludes: "sub sup",
  parseHTML() {
    return [{ tag: "sup" }, { style: "vertical-align", getAttrs: (v) => (v === "super" ? null : false) }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["sup", HTMLAttributes, 0];
  },
  addKeyboardShortcuts() {
    return { "Mod-.": () => this.editor.commands.toggleMark(this.name) };
  },
});

// ─────────────────────── Interlineado y sangría de párrafo ────────────────────

export const INTERLINEADOS = ["1", "1.15", "1.5", "2"] as const;
export const SANGRIA_MAX = 8;
const TIPOS_DE_BLOQUE = ["paragraph", "heading"];

export const FormatoDeParrafo = Extension.create({
  name: "formatoDeParrafo",
  addGlobalAttributes() {
    return [
      {
        types: TIPOS_DE_BLOQUE,
        attributes: {
          lineHeight: {
            default: null,
            parseHTML: (el: HTMLElement) => {
              const v = el.style.lineHeight;
              return v && /^\d+(\.\d+)?$/.test(v) ? v : null;
            },
            renderHTML: (attrs: Record<string, any>) =>
              attrs.lineHeight && /^\d+(\.\d+)?$/.test(attrs.lineHeight) ? { style: `line-height: ${attrs.lineHeight}` } : {},
          },
          indent: {
            default: 0,
            parseHTML: (el: HTMLElement) => {
              const n = Number(el.getAttribute("data-indent"));
              return Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), SANGRIA_MAX) : 0;
            },
            renderHTML: (attrs: Record<string, any>) => {
              const n = Number(attrs.indent);
              return n > 0 ? { "data-indent": String(n), style: `margin-left: ${n * 2}em` } : {};
            },
          },
        },
      },
    ];
  },
});

function editarBloques(editor: Editor, fn: (n: PMNode) => Record<string, unknown> | null): boolean {
  const { state, view } = editor;
  const tr = state.tr;
  let cambio = false;
  state.doc.nodesBetween(state.selection.from, state.selection.to, (node, pos) => {
    if (!TIPOS_DE_BLOQUE.includes(node.type.name)) return true;
    const nuevos = fn(node);
    if (nuevos) {
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...nuevos });
      cambio = true;
    }
    return false;
  });
  if (cambio) view.dispatch(tr);
  return cambio;
}

/** `null` quita el interlineado propio y vuelve al del documento. */
export function fijarInterlineado(editor: Editor, valor: string | null) {
  editarBloques(editor, () => ({ lineHeight: valor }));
  editor.view.focus();
}

export function interlineadoActual(editor: Editor): string | null {
  const { $from } = editor.state.selection;
  for (let d = $from.depth; d >= 0; d--) {
    const n = $from.node(d);
    if (TIPOS_DE_BLOQUE.includes(n.type.name)) return (n.attrs.lineHeight as string | null) ?? null;
  }
  return null;
}

/**
 * Sangría: en una lista sube/baja de nivel (como siempre); en un párrafo o
 * título cambia su sangría en pasos de 2em, hasta 8 pasos.
 */
export function cambiarSangria(editor: Editor, delta: 1 | -1) {
  const tipoLista = editor.isActive("taskItem") ? "taskItem" : editor.isActive("listItem") ? "listItem" : null;
  if (tipoLista) {
    const chain = editor.chain().focus();
    (delta > 0 ? chain.sinkListItem(tipoLista) : chain.liftListItem(tipoLista)).run();
    return;
  }
  editarBloques(editor, (n) => {
    const actual = Number(n.attrs.indent) || 0;
    const siguiente = Math.max(0, Math.min(SANGRIA_MAX, actual + delta));
    return siguiente === actual ? null : { indent: siguiente };
  });
  editor.view.focus();
}

// ───────────────────────────── Fondo de celda de tabla ────────────────────────

/** Solo colores simples: el valor termina dentro de un atributo `style`. */
export function colorSeguro(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const c = v.trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(c) || /^rgba?\(\s*[\d.\s,%]+\)$/.test(c) ? c : null;
}

const atributoFondo = {
  backgroundColor: {
    default: null,
    parseHTML: (el: HTMLElement) => colorSeguro(el.getAttribute("data-bg") || el.style.backgroundColor),
    renderHTML: (attrs: Record<string, any>) => {
      const c = colorSeguro(attrs.backgroundColor);
      return c ? { "data-bg": c, style: `background-color: ${c}` } : {};
    },
  },
};

export const CeldaConFondo = TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), ...atributoFondo };
  },
});

export const EncabezadoConFondo = TableHeader.extend({
  addAttributes() {
    return { ...this.parent?.(), ...atributoFondo };
  },
});

// ───────────────────────────── Buscar y reemplazar ────────────────────────────

export const CLAVE_BUSQUEDA = new PluginKey<EstadoBusqueda>("freaknFindReplace");

export interface Coincidencia {
  from: number;
  to: number;
}
export interface EstadoBusqueda {
  consulta: string;
  mayusculas: boolean;
  coincidencias: Coincidencia[];
  actual: number;
  decos: DecorationSet;
}

const MAX_COINCIDENCIAS = 2000;
const escapar = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function buscarEn(doc: PMNode, consulta: string, mayusculas: boolean): Coincidencia[] {
  if (!consulta) return [];
  const re = new RegExp(escapar(consulta), mayusculas ? "gu" : "giu");
  const res: Coincidencia[] = [];
  doc.descendants((node, pos) => {
    if (res.length >= MAX_COINCIDENCIAS) return false;
    if (!node.isTextblock) return true;
    const inicio = pos + 1;
    // Cada caracter ocupa 1 posición; los nodos sin texto (imagen, salto) se
    // sustituyen por un único carácter para que el índice y la posición cuadren.
    const texto = doc.textBetween(inicio, inicio + node.content.size, "", "￼");
    re.lastIndex = 0;
    for (const m of texto.matchAll(re)) {
      if (!m[0]) continue;
      const i = m.index ?? 0;
      res.push({ from: inicio + i, to: inicio + i + m[0].length });
    }
    return false;
  });
  return res;
}

function construir(doc: PMNode, consulta: string, mayusculas: boolean, actual: number): EstadoBusqueda {
  const coincidencias = buscarEn(doc, consulta, mayusculas);
  const idx = coincidencias.length ? Math.max(0, Math.min(actual, coincidencias.length - 1)) : 0;
  const decos = DecorationSet.create(
    doc,
    coincidencias.map((c, i) =>
      Decoration.inline(c.from, c.to, { class: i === idx ? "board-find-match board-find-current" : "board-find-match" }),
    ),
  );
  return { consulta, mayusculas, coincidencias, actual: idx, decos };
}

function pluginBusqueda() {
  return new Plugin<EstadoBusqueda>({
    key: CLAVE_BUSQUEDA,
    state: {
      init: (_c, state) => construir(state.doc, "", false, 0),
      apply(tr, previo, _o, nuevo) {
        const meta = tr.getMeta(CLAVE_BUSQUEDA) as Partial<Pick<EstadoBusqueda, "consulta" | "mayusculas" | "actual">> | undefined;
        if (!meta && !tr.docChanged) return previo;
        const consulta = meta?.consulta ?? previo.consulta;
        const mayusculas = meta?.mayusculas ?? previo.mayusculas;
        const cambioConsulta = consulta !== previo.consulta || mayusculas !== previo.mayusculas;
        const actual = meta?.actual ?? (cambioConsulta ? 0 : previo.actual);
        return construir(nuevo.doc, consulta, mayusculas, actual);
      },
    },
    props: {
      decorations: (state) => CLAVE_BUSQUEDA.getState(state)?.decos ?? null,
    },
  });
}

export function estadoDeBusqueda(state: EditorState): EstadoBusqueda | undefined {
  return CLAVE_BUSQUEDA.getState(state);
}

function despachar(editor: Editor, meta: object) {
  editor.view.dispatch(editor.state.tr.setMeta(CLAVE_BUSQUEDA, meta));
}

function verCoincidenciaActual(editor: Editor) {
  requestAnimationFrame(() => {
    if (editor.isDestroyed) return;
    editor.view.dom.querySelector(".board-find-current")?.scrollIntoView({ block: "center", behavior: "smooth" });
  });
}

export function fijarBusqueda(editor: Editor, consulta: string, mayusculas: boolean) {
  despachar(editor, { consulta, mayusculas, actual: 0 });
  if (consulta) verCoincidenciaActual(editor);
}

export function limpiarBusqueda(editor: Editor) {
  if (editor.isDestroyed) return;
  despachar(editor, { consulta: "", actual: 0 });
}

export function moverBusqueda(editor: Editor, delta: 1 | -1) {
  const est = estadoDeBusqueda(editor.state);
  if (!est || est.coincidencias.length === 0) return;
  const n = est.coincidencias.length;
  despachar(editor, { actual: (est.actual + delta + n) % n });
  verCoincidenciaActual(editor);
}

/** Un solo reemplazo; la búsqueda continúa en la coincidencia siguiente. */
export function reemplazarActual(editor: Editor, texto: string) {
  const est = estadoDeBusqueda(editor.state);
  const c = est?.coincidencias[est.actual];
  if (!est || !c) return;
  editor.view.dispatch(editor.state.tr.insertText(texto, c.from, c.to));
  const despues = estadoDeBusqueda(editor.state);
  if (!despues || despues.coincidencias.length === 0) return;
  // Salta lo recién escrito: si el reemplazo contiene la búsqueda no se queda en bucle.
  const corte = c.from + texto.length;
  const sig = despues.coincidencias.findIndex((m) => m.from >= corte);
  despachar(editor, { actual: sig === -1 ? 0 : sig });
  verCoincidenciaActual(editor);
}

/** Todos los reemplazos en UNA transacción (una sola operación para los demás conectados). */
export function reemplazarTodo(editor: Editor, texto: string): number {
  const est = estadoDeBusqueda(editor.state);
  if (!est || est.coincidencias.length === 0) return 0;
  const tr: Transaction = editor.state.tr;
  // De atrás hacia adelante para que las posiciones anteriores no se muevan.
  for (let i = est.coincidencias.length - 1; i >= 0; i--) {
    const c = est.coincidencias[i];
    tr.insertText(texto, c.from, c.to);
  }
  editor.view.dispatch(tr);
  return est.coincidencias.length;
}

// ───────────────────────────── Copiar formato (pincel) ────────────────────────

export const CLAVE_PINCEL = new PluginKey<{ marcas: readonly PMMark[] | null }>("freaknFormatPainter");
/** El enlace y el código son contenido, no formato: no se copian. */
const NO_COPIABLES = new Set(["link", "code"]);

export function pincelActivo(state: EditorState): boolean {
  return !!CLAVE_PINCEL.getState(state)?.marcas;
}

export function copiarFormato(editor: Editor) {
  const { state, view } = editor;
  if (pincelActivo(state)) {
    view.dispatch(state.tr.setMeta(CLAVE_PINCEL, { marcas: null }));
    return;
  }
  const { empty, $from, from } = state.selection;
  const origen = empty ? (state.storedMarks ?? $from.marks()) : (state.doc.nodeAt(from)?.marks ?? $from.marks());
  const marcas = origen.filter((m) => !NO_COPIABLES.has(m.type.name));
  view.dispatch(state.tr.setMeta(CLAVE_PINCEL, { marcas }));
}

function pegarFormato(view: EditorView) {
  const est = CLAVE_PINCEL.getState(view.state);
  const { from, to, empty } = view.state.selection;
  if (!est?.marcas || empty) return;
  const tr = view.state.tr;
  for (const tipo of Object.values(view.state.schema.marks)) {
    if (!NO_COPIABLES.has(tipo.name)) tr.removeMark(from, to, tipo);
  }
  for (const m of est.marcas) tr.addMark(from, to, m);
  tr.setMeta(CLAVE_PINCEL, { marcas: null });
  view.dispatch(tr);
}

function pluginPincel() {
  return new Plugin<{ marcas: readonly PMMark[] | null }>({
    key: CLAVE_PINCEL,
    state: {
      init: () => ({ marcas: null }),
      apply(tr, previo) {
        const meta = tr.getMeta(CLAVE_PINCEL);
        return meta ? { marcas: meta.marcas } : previo;
      },
    },
    props: {
      attributes: (state): Record<string, string> => (pincelActivo(state) ? { class: "board-painter-active" } : {}),
      handleKeyDown(view, event) {
        if (event.key !== "Escape" || !pincelActivo(view.state)) return false;
        view.dispatch(view.state.tr.setMeta(CLAVE_PINCEL, { marcas: null }));
        return true;
      },
      handleDOMEvents: {
        // El formato se aplica al TERMINAR de seleccionar (soltar el ratón o la
        // tecla), no a mitad del arrastre.
        mouseup(view) {
          if (pincelActivo(view.state)) setTimeout(() => !view.isDestroyed && pegarFormato(view), 10);
          return false;
        },
        keyup(view, event) {
          if (event.key !== "Escape" && pincelActivo(view.state)) setTimeout(() => !view.isDestroyed && pegarFormato(view), 10);
          return false;
        },
      },
    },
  });
}

/** Buscar/reemplazar + pincel de formato: plugins de ProseMirror en una extensión. */
export const HerramientasDeEdicion = Extension.create({
  name: "herramientasDeEdicion",
  addProseMirrorPlugins() {
    return [pluginBusqueda(), pluginPincel()];
  },
});
