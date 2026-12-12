import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type * as Y from "yjs";
import { useEditorState } from "@tiptap/react";
import type { Editor } from "@tiptap/react";
import {
  Bold, Italic, Strikethrough, Underline as UnderlineIcon, Heading1, Heading2, Heading3,
  List, ListOrdered, CheckSquare, Quote, Code, Undo2, Redo2, Link as LinkIcon,
  Image as ImageIcon, Table as TableIcon, AlignLeft, AlignCenter, AlignRight, AlignJustify,
  Highlighter, Palette, Download, Printer, Minus, RemoveFormatting, Indent, Outdent,
  PaintRoller, Subscript, Superscript, Smile, Search, PaintBucket, ArrowUpDown, X,
  ChevronUp, ChevronDown, Replace, ReplaceAll, Plus, FileText,
} from "lucide-react";
import { toast } from "sonner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { htmlToMarkdown, downloadFile } from "@/lib/board/exportPage";
import { subirImagenDelBoard } from "@/components/board/uploadImage";
import {
  INTERLINEADOS, cambiarSangria, copiarFormato, estadoDeBusqueda, fijarBusqueda, fijarInterlineado,
  interlineadoActual, limpiarBusqueda, moverBusqueda, pincelActivo, reemplazarActual, reemplazarTodo,
} from "@/components/board/boardExtensions";

/* ───────────────────────────── Ajustes de la página (Yjs) ───────────────────────────── */

const MAPA_AJUSTES = "pageSettings";
const TAMANO_PAGINA_VALIDO = /^\d{1,3}px$/;
export const TAMANO_PAGINA_BASE = 16;
const TAMANOS_PAGINA = [12, 14, 16, 18, 20, 22, 24, 28];

function leerTamanoPagina(doc: Y.Doc): string | null {
  const v = doc.getMap(MAPA_AJUSTES).get("fontSize");
  return typeof v === "string" && TAMANO_PAGINA_VALIDO.test(v) ? v : null;
}

/**
 * Tamaño base de letra de TODA la página. Vive en un Y.Map del mismo documento
 * que el texto, así que lo que el profe elige lo ven todos los conectados. El
 * texto con tamaño propio no se toca: este valor solo es el de partida.
 */
export function useTamanoDePagina(doc: Y.Doc) {
  const [tamano, setTamano] = useState<string | null>(() => leerTamanoPagina(doc));
  useEffect(() => {
    const mapa = doc.getMap(MAPA_AJUSTES);
    const alCambiar = () => setTamano(leerTamanoPagina(doc));
    alCambiar();
    mapa.observe(alCambiar);
    return () => mapa.unobserve(alCambiar);
  }, [doc]);
  const fijar = useCallback(
    (nuevo: string | null) => {
      const mapa = doc.getMap(MAPA_AJUSTES);
      if (nuevo && TAMANO_PAGINA_VALIDO.test(nuevo)) mapa.set("fontSize", nuevo);
      else mapa.delete("fontSize");
    },
    [doc],
  );
  return [tamano, fijar] as const;
}

/* ───────────────────────────────────── Piezas ───────────────────────────────────── */

// 44px de alto en pantallas táctiles; compacto en escritorio.
const BTN =
  "grid h-11 min-w-11 shrink-0 place-items-center rounded px-1.5 text-brand-ink/70 hover:bg-brand-cream/50 data-[active=true]:bg-brand-ink data-[active=true]:text-white md:h-8 md:min-w-8";
const SEL = "h-11 rounded-md border border-brand-line bg-white px-1.5 text-xs text-brand-ink md:h-8";
const ICONO = "size-4";

function Boton({
  label, active, onClick, children, disabled,
}: { label: string; active?: boolean; onClick: () => void; children: ReactNode; disabled?: boolean }) {
  return (
    <button
      type="button"
      className={BTN}
      title={label}
      aria-label={label}
      data-active={active ?? false}
      disabled={disabled}
      // Evita que el clic le robe la selección al editor.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

const Grupo = ({ children }: { children: ReactNode }) => (
  <div className="flex shrink-0 items-center gap-0.5">{children}</div>
);
const Separador = () => <span className="mx-1 h-5 w-px shrink-0 bg-brand-line" />;

/**
 * Los menús van en Popover (portal al `body`) y no en un div absoluto: la fila
 * de la barra es `overflow-x-auto` por debajo de `md` —con overflow-x en auto
 * el navegador también recorta en vertical—, y la sección que la contiene es
 * `lg:overflow-auto`. El portal lo saca de esos recortes y del contexto de
 * apilamiento de la barra `sticky`.
 */
function Menu({
  label, icon, active, children, className,
}: { label: string; icon: ReactNode; active?: boolean; className?: string; children: (cerrar: () => void) => ReactNode }) {
  const [abierto, setAbierto] = useState(false);
  return (
    <Popover open={abierto} onOpenChange={setAbierto}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={BTN}
          title={label}
          aria-label={label}
          data-active={active ?? false}
          onMouseDown={(e) => e.preventDefault()}
        >
          {icon}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        // Sin esto el popover se queda con el foco y el editor pierde la selección.
        onOpenAutoFocus={(e) => e.preventDefault()}
        className={`w-auto rounded-lg border-brand-line bg-white p-2 shadow ${className ?? ""}`}
      >
        {children(() => setAbierto(false))}
      </PopoverContent>
    </Popover>
  );
}

/** Paleta completa estilo Google Docs: grises, colores vivos y 6 filas de tonos. */
const PALETA: string[][] = [
  ["#000000", "#434343", "#666666", "#999999", "#b7b7b7", "#cccccc", "#d9d9d9", "#efefef", "#f3f3f3", "#ffffff"],
  ["#980000", "#ff0000", "#ff9900", "#ffff00", "#00ff00", "#00ffff", "#4a86e8", "#0000ff", "#9900ff", "#ff00ff"],
  ["#e6b8af", "#f4cccc", "#fce5cd", "#fff2cc", "#d9ead3", "#d0e0e3", "#c9daf8", "#cfe2f3", "#d9d2e9", "#ead1dc"],
  ["#dd7e6b", "#ea9999", "#f9cb9c", "#ffe599", "#b6d7a8", "#a2c4c9", "#a4c2f4", "#9fc5e8", "#b4a7d6", "#d5a6bd"],
  ["#cc4125", "#e06666", "#f6b26b", "#ffd966", "#93c47d", "#76a5af", "#6d9eeb", "#6fa8dc", "#8e7cc3", "#c27ba0"],
  ["#a61c00", "#cc0000", "#e69138", "#f1c232", "#6aa84f", "#45818e", "#3c78d8", "#3d85c6", "#674ea7", "#a64d79"],
  ["#85200c", "#990000", "#b45f06", "#bf9000", "#38761d", "#134f5c", "#1155cc", "#0b5394", "#351c75", "#741b47"],
  ["#5b0f00", "#660000", "#783f04", "#7f6000", "#274e13", "#0c343d", "#1c4587", "#073763", "#20124d", "#4c1130"],
];

function Paleta({ onElegir, quitar = "Quitar color" }: { onElegir: (color: string | null) => void; quitar?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        className="rounded border border-brand-line px-2 py-1.5 text-left text-xs text-brand-ink hover:bg-brand-cream/50"
        onClick={() => onElegir(null)}
      >
        {quitar}
      </button>
      <div className="grid grid-cols-10 gap-1">
        {PALETA.flat().map((c) => (
          <button
            key={c}
            type="button"
            title={c}
            aria-label={c}
            className="size-6 rounded-sm border border-brand-line hover:scale-110 hover:border-brand-ink"
            style={{ background: c }}
            onClick={() => onElegir(c)}
          />
        ))}
      </div>
    </div>
  );
}

const EMOJIS = [
  "😀", "😁", "😂", "🤣", "😊", "😍", "😎", "🤔", "😅", "😉", "🙂", "😴",
  "😢", "😭", "😡", "😱", "🥳", "🤗", "🙄", "😇", "🤩", "😬", "😜", "🤓",
  "👍", "👎", "👏", "🙌", "🙏", "💪", "👋", "✌️", "👌", "🤝", "👀", "🧠",
  "❤️", "💙", "💚", "💛", "🔥", "⭐", "✨", "🎉", "🏆", "💡", "📌", "📚",
  "✅", "❌", "⚠️", "❓", "❗", "➡️", "⬅️", "⬆️", "⬇️", "🔔", "🕒", "📅",
  "📝", "✏️", "📖", "🎧", "🎤", "🗣️", "🌎", "🇬🇧", "🇺🇸", "☀️", "🌧️", "🍎",
];

const FUENTES = [
  { label: "Predeterminada", value: "" },
  { label: "Inter", value: "Inter, ui-sans-serif, system-ui, sans-serif" },
  { label: "Arial", value: "Arial, Helvetica, sans-serif" },
  { label: "Verdana", value: "Verdana, Geneva, sans-serif" },
  { label: "Trebuchet MS", value: "'Trebuchet MS', Helvetica, sans-serif" },
  { label: "Georgia", value: "Georgia, 'Times New Roman', serif" },
  { label: "Times New Roman", value: "'Times New Roman', Times, serif" },
  { label: "Courier New", value: "'Courier New', Courier, monospace" },
  { label: "Comic Sans MS", value: "'Comic Sans MS', 'Comic Sans', cursive" },
];

/** Los pasos de Google Docs. */
const PASOS_TAMANO = [8, 9, 10, 11, 12, 14, 18, 24, 30, 36, 48, 60, 72];

const ETIQUETA_INTERLINEADO: Record<string, string> = {
  "1": "Sencillo",
  "1.15": "1,15",
  "1.5": "1,5",
  "2": "Doble",
};

/** Re-renderiza con cada transacción: v3 de TipTap ya no lo hace por defecto. */
function useRefrescoDelEditor(editor: Editor) {
  useEditorState({ editor, selector: ({ transactionNumber }) => transactionNumber });
}

/* ───────────────────────────────────── Barra ───────────────────────────────────── */

export function Toolbar({
  editor, boardId, tamanoPagina, onTamanoPagina, onBuscar, buscando,
}: {
  editor: Editor;
  boardId: string;
  tamanoPagina: string | null;
  onTamanoPagina: (v: string | null) => void;
  onBuscar: () => void;
  buscando: boolean;
}) {
  useRefrescoDelEditor(editor);
  const inTable = editor.isActive("table");
  const base = tamanoPagina ? parseFloat(tamanoPagina) : TAMANO_PAGINA_BASE;
  const propio = editor.getAttributes("textStyle").fontSize as string | undefined;
  const tamanoActual = propio ? Math.round(parseFloat(propio) * 10) / 10 || base : base;
  const fuente = (editor.getAttributes("textStyle").fontFamily as string | undefined) ?? "";
  const interlineado = interlineadoActual(editor);

  const cerradoConTecla = useRef(false);
  function fijarTamano(n: number) {
    if (!Number.isFinite(n)) return;
    const v = Math.max(1, Math.min(400, Math.round(n * 10) / 10));
    editor.chain().focus().setFontSize(`${v}px`).run();
  }
  function pasoDeTamano(dir: 1 | -1) {
    const siguiente =
      dir > 0
        ? PASOS_TAMANO.find((p) => p > tamanoActual)
        : [...PASOS_TAMANO].reverse().find((p) => p < tamanoActual);
    if (siguiente) fijarTamano(siguiente);
  }

  async function uploadImage() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      try {
        const src = await subirImagenDelBoard(boardId, f);
        editor.chain().focus().setImage({ src }).run();
      } catch (e: any) {
        toast.error(e?.message ?? "No se pudo subir la imagen");
      }
    };
    input.click();
  }

  function addLink() {
    const prev = editor.getAttributes("link").href as string | undefined;
    const url = prompt("URL del enlace", prev ?? "https://");
    if (url === null) return;
    if (url === "") return editor.chain().focus().extendMarkRange("link").unsetLink().run();
    editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
  }

  return (
    <div className="-mx-1 flex max-w-full items-center gap-1 overflow-x-auto px-1 pb-1 md:mx-0 md:flex-wrap md:overflow-visible md:px-0 md:pb-0">
      {/* Historial y formato */}
      <Grupo>
        <Boton label="Deshacer (Ctrl+Z)" onClick={() => (editor as any).chain().focus().undo?.().run()}><Undo2 className={ICONO} /></Boton>
        <Boton label="Rehacer (Ctrl+Y)" onClick={() => (editor as any).chain().focus().redo?.().run()}><Redo2 className={ICONO} /></Boton>
        <Boton label="Copiar formato (Esc cancela)" active={pincelActivo(editor.state)} onClick={() => copiarFormato(editor)}>
          <PaintRoller className={ICONO} />
        </Boton>
        <Boton label="Limpiar formato" onClick={() => editor.chain().focus().unsetAllMarks().clearNodes().run()}><RemoveFormatting className={ICONO} /></Boton>
      </Grupo>

      <Separador />
      {/* Fuente y tamaño */}
      <Grupo>
        <select
          className={SEL}
          title="Fuente"
          aria-label="Fuente"
          value={FUENTES.some((f) => f.value === fuente) ? fuente : ""}
          onChange={(e) => {
            const v = e.target.value;
            if (v) editor.chain().focus().setFontFamily(v).run();
            else editor.chain().focus().unsetFontFamily().run();
          }}
        >
          {FUENTES.map((f) => (
            <option key={f.label} value={f.value} style={f.value ? { fontFamily: f.value } : undefined}>{f.label}</option>
          ))}
        </select>
        <Boton label="Reducir tamaño de letra" onClick={() => pasoDeTamano(-1)}><Minus className={ICONO} /></Boton>
        <input
          // Se vuelve a montar al cambiar el tamaño vigente (otra línea, otro paso).
          key={tamanoActual}
          list="board-pasos-tamano"
          inputMode="numeric"
          title="Tamaño de letra"
          aria-label="Tamaño de letra"
          defaultValue={tamanoActual}
          className={`${SEL} w-12 text-center`}
          onKeyDown={(e) => {
            // Enter aplica y Esc cancela; en los dos casos el cursor vuelve a la
            // hoja para seguir escribiendo. El foco se devuelve en el acto con
            // `view.focus()`: el `focus()` de TipTap espera un fotograma y, como
            // este campo se vuelve a montar al cambiar el tamaño, a veces el
            // cursor no llegaba a la hoja.
            if (e.key === "Enter" || e.key === "Escape") {
              e.preventDefault();
              const n = parseFloat(e.currentTarget.value);
              cerradoConTecla.current = true;
              if (e.key === "Enter" && Number.isFinite(n) && n !== tamanoActual) {
                const v = Math.max(1, Math.min(400, Math.round(n * 10) / 10));
                editor.chain().setFontSize(`${v}px`).run();
              }
              editor.view.focus();
            }
          }}
          onBlur={(e) => {
            // Si se cerró con Enter/Esc ya está resuelto; si no (clic afuera), se aplica.
            if (cerradoConTecla.current) {
              cerradoConTecla.current = false;
              return;
            }
            const n = parseFloat(e.currentTarget.value);
            if (Number.isFinite(n) && n !== tamanoActual) fijarTamano(n);
          }}
        />
        <datalist id="board-pasos-tamano">
          {PASOS_TAMANO.map((p) => (<option key={p} value={p} />))}
        </datalist>
        <Boton label="Aumentar tamaño de letra" onClick={() => pasoDeTamano(1)}><Plus className={ICONO} /></Boton>
      </Grupo>

      <Separador />
      {/* Estilo de texto */}
      <Grupo>
        <Boton label="Negrita (Ctrl+B)" active={editor.isActive("bold")} onClick={() => editor.chain().focus().toggleBold().run()}><Bold className={ICONO} /></Boton>
        <Boton label="Cursiva (Ctrl+I)" active={editor.isActive("italic")} onClick={() => editor.chain().focus().toggleItalic().run()}><Italic className={ICONO} /></Boton>
        <Boton label="Subrayado (Ctrl+U)" active={editor.isActive("underline")} onClick={() => editor.chain().focus().toggleUnderline().run()}><UnderlineIcon className={ICONO} /></Boton>
        <Boton label="Tachado" active={editor.isActive("strike")} onClick={() => editor.chain().focus().toggleStrike().run()}><Strikethrough className={ICONO} /></Boton>
        <Boton label="Subíndice (Ctrl+,)" active={editor.isActive("sub")} onClick={() => editor.chain().focus().toggleMark("sub").run()}><Subscript className={ICONO} /></Boton>
        <Boton label="Superíndice (Ctrl+.)" active={editor.isActive("sup")} onClick={() => editor.chain().focus().toggleMark("sup").run()}><Superscript className={ICONO} /></Boton>
        <Menu label="Color del texto" icon={<Palette className={ICONO} />}>
          {(cerrar) => (
            <Paleta
              onElegir={(c) => {
                if (c) editor.chain().focus().setColor(c).run();
                else editor.chain().focus().unsetColor().run();
                cerrar();
              }}
            />
          )}
        </Menu>
        <Menu label="Resaltador" icon={<Highlighter className={ICONO} />}>
          {(cerrar) => (
            <Paleta
              onElegir={(c) => {
                if (c) editor.chain().focus().setHighlight({ color: c }).run();
                else editor.chain().focus().unsetHighlight().run();
                cerrar();
              }}
            />
          )}
        </Menu>
      </Grupo>

      <Separador />
      {/* Párrafo */}
      <Grupo>
        <Boton label="Título 1" active={editor.isActive("heading", { level: 1 })} onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}><Heading1 className={ICONO} /></Boton>
        <Boton label="Título 2" active={editor.isActive("heading", { level: 2 })} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}><Heading2 className={ICONO} /></Boton>
        <Boton label="Título 3" active={editor.isActive("heading", { level: 3 })} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}><Heading3 className={ICONO} /></Boton>
        <Boton label="Alinear a la izquierda" active={editor.isActive({ textAlign: "left" })} onClick={() => editor.chain().focus().setTextAlign("left").run()}><AlignLeft className={ICONO} /></Boton>
        <Boton label="Centrar" active={editor.isActive({ textAlign: "center" })} onClick={() => editor.chain().focus().setTextAlign("center").run()}><AlignCenter className={ICONO} /></Boton>
        <Boton label="Alinear a la derecha" active={editor.isActive({ textAlign: "right" })} onClick={() => editor.chain().focus().setTextAlign("right").run()}><AlignRight className={ICONO} /></Boton>
        <Boton label="Justificar" active={editor.isActive({ textAlign: "justify" })} onClick={() => editor.chain().focus().setTextAlign("justify").run()}><AlignJustify className={ICONO} /></Boton>
        <Menu label="Interlineado" icon={<ArrowUpDown className={ICONO} />} active={!!interlineado}>
          {(cerrar) => (
            <div className="flex min-w-36 flex-col text-xs text-brand-ink">
              {INTERLINEADOS.map((v) => (
                <button
                  key={v}
                  type="button"
                  className="rounded px-2 py-2 text-left hover:bg-brand-cream/50 data-[active=true]:font-semibold"
                  data-active={interlineado === v}
                  onClick={() => { fijarInterlineado(editor, v); cerrar(); }}
                >
                  {ETIQUETA_INTERLINEADO[v]} ({v.replace(".", ",")})
                </button>
              ))}
              <button
                type="button"
                className="rounded px-2 py-2 text-left text-brand-ink/60 hover:bg-brand-cream/50"
                onClick={() => { fijarInterlineado(editor, null); cerrar(); }}
              >
                Predeterminado
              </button>
            </div>
          )}
        </Menu>
      </Grupo>

      <Separador />
      {/* Listas y bloques */}
      <Grupo>
        <Boton label="Viñetas" active={editor.isActive("bulletList")} onClick={() => editor.chain().focus().toggleBulletList().run()}><List className={ICONO} /></Boton>
        <Boton label="Lista numerada" active={editor.isActive("orderedList")} onClick={() => editor.chain().focus().toggleOrderedList().run()}><ListOrdered className={ICONO} /></Boton>
        <Boton label="Lista de tareas" active={editor.isActive("taskList")} onClick={() => editor.chain().focus().toggleTaskList().run()}><CheckSquare className={ICONO} /></Boton>
        <Boton label="Aumentar sangría" onClick={() => cambiarSangria(editor, 1)}><Indent className={ICONO} /></Boton>
        <Boton label="Reducir sangría" onClick={() => cambiarSangria(editor, -1)}><Outdent className={ICONO} /></Boton>
        <Boton label="Cita" active={editor.isActive("blockquote")} onClick={() => editor.chain().focus().toggleBlockquote().run()}><Quote className={ICONO} /></Boton>
        <Boton label="Bloque de código" active={editor.isActive("codeBlock")} onClick={() => editor.chain().focus().toggleCodeBlock().run()}><Code className={ICONO} /></Boton>
        <Boton label="Línea divisoria" onClick={() => editor.chain().focus().setHorizontalRule().run()}><Minus className={ICONO} /></Boton>
      </Grupo>

      <Separador />
      {/* Insertar */}
      <Grupo>
        <Boton label="Enlace" active={editor.isActive("link")} onClick={addLink}><LinkIcon className={ICONO} /></Boton>
        <Boton label="Imagen" onClick={uploadImage}><ImageIcon className={ICONO} /></Boton>
        <Boton label="Tabla" onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}><TableIcon className={ICONO} /></Boton>
        <Menu label="Emoji" icon={<Smile className={ICONO} />}>
          {(cerrar) => (
            <div className="grid w-64 grid-cols-8 gap-0.5">
              {EMOJIS.map((e) => (
                <button
                  key={e}
                  type="button"
                  className="grid size-8 place-items-center rounded text-lg hover:bg-brand-cream/50"
                  onClick={() => { editor.chain().focus().insertContent(e).run(); cerrar(); }}
                >
                  {e}
                </button>
              ))}
            </div>
          )}
        </Menu>
      </Grupo>
      {inTable ? (
        <span className="flex shrink-0 items-center gap-0.5 rounded-lg bg-brand-cream/60 px-1 py-0.5 text-[10px] font-semibold text-brand-ink/70">
          <button className="rounded px-1.5 py-2 hover:bg-white md:py-1" title="Fila abajo" onClick={() => editor.chain().focus().addRowAfter().run()}>+Fila</button>
          <button className="rounded px-1.5 py-2 hover:bg-white md:py-1" title="Columna a la derecha" onClick={() => editor.chain().focus().addColumnAfter().run()}>+Col</button>
          <button className="rounded px-1.5 py-2 hover:bg-white md:py-1" title="Eliminar fila" onClick={() => editor.chain().focus().deleteRow().run()}>−Fila</button>
          <button className="rounded px-1.5 py-2 hover:bg-white md:py-1" title="Eliminar columna" onClick={() => editor.chain().focus().deleteColumn().run()}>−Col</button>
          <button className="rounded px-1.5 py-2 hover:bg-white md:py-1" title="Combinar/dividir celdas" onClick={() => editor.chain().focus().mergeOrSplit().run()}>⊞</button>
          <Menu label="Color de fondo de la celda" icon={<PaintBucket className={ICONO} />}>
            {(cerrar) => (
              <Paleta
                quitar="Quitar fondo"
                onElegir={(c) => {
                  editor.chain().focus().setCellAttribute("backgroundColor", c).run();
                  cerrar();
                }}
              />
            )}
          </Menu>
          <button className="rounded px-1.5 py-2 text-red-600 hover:bg-white md:py-1" title="Eliminar tabla" onClick={() => editor.chain().focus().deleteTable().run()}>×Tabla</button>
        </span>
      ) : null}

      <Separador />
      {/* Página */}
      <Grupo>
        <label className="flex items-center gap-1 text-brand-ink/70" title="Tamaño de la página: letra base de todo el documento">
          <FileText className={ICONO} aria-hidden />
          <select
            className={SEL}
            aria-label="Tamaño de la página"
            value={tamanoPagina ?? ""}
            onChange={(e) => onTamanoPagina(e.target.value || null)}
          >
            <option value="">Página: {TAMANO_PAGINA_BASE} (pred.)</option>
            {TAMANOS_PAGINA.filter((n) => n !== TAMANO_PAGINA_BASE).map((n) => (
              <option key={n} value={`${n}px`}>Página: {n}</option>
            ))}
          </select>
        </label>
        <Boton label="Buscar y reemplazar (Ctrl+F)" active={buscando} onClick={onBuscar}><Search className={ICONO} /></Boton>
        <Boton
          label="Exportar Markdown"
          onClick={() => {
            const md = htmlToMarkdown(editor.getHTML());
            downloadFile(`board-page-${Date.now()}.md`, md, "text/markdown");
          }}
        >
          <Download className={ICONO} />
        </Boton>
        <Boton label="Imprimir / PDF" onClick={() => window.print()}><Printer className={ICONO} /></Boton>
      </Grupo>
    </div>
  );
}

/* ───────────────────────────── Buscar y reemplazar ───────────────────────────── */

export function PanelDeBusqueda({
  editor, onCerrar, senal,
}: { editor: Editor; onCerrar: () => void; senal: number }) {
  useRefrescoDelEditor(editor);
  const [consulta, setConsulta] = useState(() => {
    const { from, to, empty } = editor.state.selection;
    if (empty || to - from > 80) return "";
    const t = editor.state.doc.textBetween(from, to, " ", " ");
    return t.includes("\n") ? "" : t;
  });
  const [reemplazo, setReemplazo] = useState("");
  const [mayusculas, setMayusculas] = useState(false);
  const entrada = useRef<HTMLInputElement>(null);

  // Ctrl+F con el panel ya abierto vuelve a enfocar la búsqueda.
  useEffect(() => {
    entrada.current?.focus();
    entrada.current?.select();
  }, [senal]);
  useEffect(() => {
    fijarBusqueda(editor, consulta, mayusculas);
  }, [editor, consulta, mayusculas]);
  useEffect(() => () => limpiarBusqueda(editor), [editor]);

  const est = estadoDeBusqueda(editor.state);
  const total = est?.coincidencias.length ?? 0;
  const campo = "h-9 min-w-0 flex-1 rounded-md border border-brand-line bg-white px-2 text-sm text-brand-ink md:h-8 md:w-44 md:flex-none";
  const chico = "inline-flex h-9 items-center gap-1 rounded-md border border-brand-line bg-white px-2 text-xs font-medium text-brand-ink hover:bg-brand-cream/50 disabled:opacity-40 md:h-8";

  return (
    <div
      role="search"
      className="flex w-full flex-wrap items-center gap-2 rounded-lg border border-brand-line bg-brand-cream/40 p-2 md:basis-full"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onCerrar();
          editor.commands.focus();
        }
      }}
    >
      <input
        ref={entrada}
        className={campo}
        placeholder="Buscar"
        aria-label="Buscar"
        value={consulta}
        onChange={(e) => setConsulta(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            moverBusqueda(editor, e.shiftKey ? -1 : 1);
          }
        }}
      />
      <span className="min-w-16 text-xs text-brand-ink/60" aria-live="polite">
        {consulta ? (total ? `${(est?.actual ?? 0) + 1} de ${total}` : "Sin resultados") : ""}
      </span>
      <button type="button" className={chico} title="Anterior (Mayús+Enter)" aria-label="Anterior" disabled={!total} onClick={() => moverBusqueda(editor, -1)}><ChevronUp className="size-4" /></button>
      <button type="button" className={chico} title="Siguiente (Enter)" aria-label="Siguiente" disabled={!total} onClick={() => moverBusqueda(editor, 1)}><ChevronDown className="size-4" /></button>
      <label className="flex items-center gap-1 text-xs text-brand-ink/70">
        <input type="checkbox" checked={mayusculas} onChange={(e) => setMayusculas(e.target.checked)} />
        Aa
      </label>
      <input
        className={campo}
        placeholder="Reemplazar con"
        aria-label="Reemplazar con"
        value={reemplazo}
        onChange={(e) => setReemplazo(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            reemplazarActual(editor, reemplazo);
          }
        }}
      />
      <button type="button" className={chico} disabled={!total} onClick={() => reemplazarActual(editor, reemplazo)}>
        <Replace className="size-4" /> Reemplazar
      </button>
      <button
        type="button"
        className={chico}
        disabled={!total}
        onClick={() => {
          const n = reemplazarTodo(editor, reemplazo);
          if (n) toast.success(`${n} ${n === 1 ? "reemplazo" : "reemplazos"}`);
        }}
      >
        <ReplaceAll className="size-4" /> Reemplazar todo
      </button>
      <button type="button" className={`${chico} ml-auto`} title="Cerrar (Esc)" aria-label="Cerrar búsqueda" onClick={onCerrar}>
        <X className="size-4" />
      </button>
    </div>
  );
}
