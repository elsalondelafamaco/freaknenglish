import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import * as Y from "yjs";
import { createFileRoute, useBlocker, useParams } from "@tanstack/react-router";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import Underline from "@tiptap/extension-underline";
import Link from "@tiptap/extension-link";
import { ResizableImage } from "@/components/board/ResizableImage";
import { CLAVE_TEXTO, crearPluginDeTexto } from "@/components/board/TextBehaviors";
import TextAlign from "@tiptap/extension-text-align";
import { TextStyle, FontFamily, FontSize } from "@tiptap/extension-text-style";
import Color from "@tiptap/extension-color";
import Highlight from "@tiptap/extension-highlight";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Table } from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import { toast } from "sonner";
import { useAuth } from "@/lib/auth/AuthProvider";
import { colorFor, createPageProvider, type BoardPageProvider, type EstadoGuardado } from "@/lib/board/yProvider";

type EstadoConexion = BoardPageProvider["status"];
import { DrawLayer } from "@/components/board/DrawLayer";
import { VersionHistory } from "@/components/board/VersionHistory";
import { Toolbar, PanelDeBusqueda, useTamanoDePagina } from "@/components/board/BoardToolbar";
import { subirImagenDelBoard } from "@/components/board/uploadImage";
import {
  CeldaConFondo, EncabezadoConFondo, FormatoDeParrafo, HerramientasDeEdicion, Subindice, Superindice,
} from "@/components/board/boardExtensions";

export const Route = createFileRoute("/_authenticated/boards/$boardId/pages/$pageId")({
  head: () => ({ meta: [{ title: "Board · Página" }] }),
  component: BoardPage,
});

// Documento vacío para poder llamar al hook antes de que exista el provider.
const SIN_DOC = new Y.Doc();

function BoardPage() {
  const { boardId, pageId } = useParams({ from: "/_authenticated/boards/$boardId/pages/$pageId" });
  const { user } = useAuth();
  const providerRef = useRef<BoardPageProvider | null>(null);
  const [status, setStatus] = useState<EstadoConexion>("connecting");
  const [peers, setPeers] = useState<any[]>([]);
  const [drawMode, setDrawMode] = useState(false);
  const [guardado, setGuardado] = useState<EstadoGuardado>({ pendientes: 0, error: null });

  // El provider se crea y se destruye en el MISMO efecto. Antes se creaba en
  // un useMemo y se destruía en el cleanup de un efecto aparte: al desmontar y
  // remontar (React 18 lo hace en desarrollo, y basta un re-render del router
  // para provocarlo), el cleanup ejecutaba `destroy()` sobre el provider
  // memoizado —quitando los listeners del Y.Doc y del socket— pero el efecto
  // se volvía a suscribir solo a estado/presencia. Resultado: la página se veía
  // "En vivo" mientras NADA entraba ni salía; ni el texto ni los trazos
  // generaban una sola operación en el servidor.
  const [provider, setProvider] = useState<BoardPageProvider | null>(null);
  useEffect(() => {
    if (!user) return;
    const p = createPageProvider(pageId, {
      id: user.id,
      name: user.fullName ?? user.email,
      color: colorFor(user.id),
    });
    providerRef.current = p;
    const off1 = p.onStatus(setStatus);
    const off2 = p.onPresence(setPeers);
    const off3 = p.onSave(setGuardado);
    setProvider(p);
    return () => {
      off1();
      off2();
      off3();
      p.destroy();
      providerRef.current = null;
      setProvider((actual) => (actual === p ? null : actual));
    };
  }, [pageId, user?.id]);

  // Un cambio que el servidor rechaza no se recupera solo: se avisa una vez,
  // fuerte, mientras el contenido todavía está en pantalla y se puede copiar.
  const ultimoAviso = useRef<string | null>(null);
  useEffect(() => {
    const msg = guardado.error?.mensaje ?? null;
    if (!msg || ultimoAviso.current === msg) return;
    ultimoAviso.current = msg;
    toast.error(msg, { duration: 15000 });
  }, [guardado.error]);

  // Mientras diga "Guardando…" hay cambios que solo existen en este navegador.
  // Si se recarga o se cierra la pestaña en ese momento se pierden, y con Yjs
  // se pierde también lo escrito DESPUÉS (las operaciones siguientes dependen
  // de la que no llegó). Se avisa antes de salir: al cerrar o recargar con el
  // aviso del navegador, y al navegar dentro de la app con una confirmación.
  useBlocker({
    shouldBlockFn: () =>
      !window.confirm(
        "Todavía se está guardando lo último que escribiste. Si sales ahora puede perderse. ¿Salir igual?",
      ),
    enableBeforeUnload: () => guardado.pendientes > 0,
    disabled: guardado.pendientes === 0,
  });

  const editor = useEditor(
    {
      extensions: provider
        ? [
            // `keepMarks`/`keepAttributes`: al convertir un párrafo en viñeta
            // (o al escribir "- ") la lista conserva el formato que se venía
            // usando, en vez de volver al tamaño por defecto.
            StarterKit.configure({
              undoRedo: false,
              bulletList: { keepMarks: true, keepAttributes: true },
              orderedList: { keepMarks: true, keepAttributes: true },
            } as any),
            Underline,
            Subindice,
            Superindice,
            FormatoDeParrafo,
            HerramientasDeEdicion,
            TextStyle,
            FontFamily,
            FontSize,
            Color,
            Highlight.configure({ multicolor: true }),
            TextAlign.configure({ types: ["heading", "paragraph"], alignments: ["left", "center", "right", "justify"] }),
            Link.configure({ openOnClick: false, autolink: true }),
            ResizableImage.configure({ inline: false, allowBase64: false }),
            TaskList,
            TaskItem.configure({ nested: true }),
            Table.configure({ resizable: true }),
            TableRow, CeldaConFondo, EncabezadoConFondo,
            Placeholder.configure({ placeholder: "Empieza a escribir…" }),
            Collaboration.configure({ document: provider.doc }),
            CollaborationCaret.configure({
              provider: { awareness: provider.awareness, doc: provider.doc } as any,
              user: {
                name: user?.fullName ?? user?.email ?? "Anon",
                color: colorFor(user?.id ?? "x"),
              },
            }),
          ]
        : [StarterKit],
      editorProps: {
        // Pegar imágenes (captura o archivo): se suben al storage y se insertan
        // como URL (no base64, para no inflar el doc colaborativo).
        handlePaste: (view, event) => {
          const files = Array.from(event.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
          if (files.length === 0) return false;
          event.preventDefault();
          (async () => {
            for (const f of files) {
              try {
                const src = await subirImagenDelBoard(boardId, f);
                const node = view.state.schema.nodes.image?.create({ src });
                if (node && !view.isDestroyed) view.dispatch(view.state.tr.replaceSelectionWith(node));
              } catch (e: any) {
                toast.error(e?.message ?? "No se pudo pegar la imagen");
              }
            }
          })();
          return true;
        },
        // Arrastrar imágenes desde el escritorio: misma subida que el botón y el
        // pegado, e inserta en el punto donde se soltó. Sin esto el navegador
        // abría el archivo y sacaba al profe de la página. `moved` son los
        // arrastres internos (mover una imagen ya puesta): los resuelve ProseMirror.
        handleDrop: (view, event, _slice, moved) => {
          if (moved) return false;
          const files = Array.from(event.dataTransfer?.files ?? []).filter((f) => f.type.startsWith("image/"));
          if (files.length === 0) return false;
          event.preventDefault();
          const punto = view.posAtCoords({ left: event.clientX, top: event.clientY });
          let pos = punto?.pos ?? view.state.selection.from;
          (async () => {
            for (const f of files) {
              try {
                const src = await subirImagenDelBoard(boardId, f);
                if (view.isDestroyed) return;
                const node = view.state.schema.nodes.image?.create({ src });
                if (!node) continue;
                const destino = Math.min(pos, view.state.doc.content.size);
                const tr = view.state.tr.replaceRangeWith(destino, destino, node);
                view.dispatch(tr);
                // La siguiente imagen va justo después de ésta.
                pos = tr.mapping.map(destino, 1);
              } catch (e: any) {
                toast.error(e?.message ?? "No se pudo subir la imagen");
              }
            }
          })();
          return true;
        },
        attributes: {
          // Aquí había `prose prose-sm sm:prose-base`, clases de
          // @tailwindcss/typography — que no está instalado, así que no
          // generaban nada y hacían creer que la tipografía estaba resuelta.
          // Los estilos del documento (listas incluidas) viven en styles.css.
          class:
            "max-w-none min-h-[60vh] focus:outline-none text-brand-ink [&_table]:border-collapse [&_th]:border [&_th]:border-brand-line [&_th]:bg-brand-cream/40 [&_th]:p-2 [&_td]:border [&_td]:border-brand-line [&_td]:p-2 [&_img]:rounded-lg [&_img]:max-w-full",
        },
      },
    },
    [provider],
  );

  // El plugin va PRIMERO en la lista: tiene que ver la tecla Enter antes que los
  // atajos de la lista, que son los que se llevan el cursor fuera de la viñeta.
  useEffect(() => {
    if (!editor) return;
    editor.registerPlugin(crearPluginDeTexto(), (nuevo, previos) => [nuevo, ...previos]);
    return () => {
      if (!editor.isDestroyed) editor.unregisterPlugin(CLAVE_TEXTO);
    };
  }, [editor]);

  // Tamaño base de la página: Y.Map en el mismo documento, compartido por todos.
  const [tamanoPagina, setTamanoPagina] = useTamanoDePagina(provider?.doc ?? SIN_DOC);

  // Ctrl+F abre el buscar y reemplazar del board en lugar del buscador del
  // navegador (que no ve el contenido que aún no se ha pintado).
  const [buscando, setBuscando] = useState(false);
  const [senalBusqueda, setSenalBusqueda] = useState(0);
  useEffect(() => {
    const alTeclear = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setBuscando(true);
        setSenalBusqueda((n) => n + 1);
      }
    };
    window.addEventListener("keydown", alTeclear);
    return () => window.removeEventListener("keydown", alTeclear);
  }, []);

  if (!user) return null;
  if (!provider || !editor) return <p className="text-sm text-brand-ink/55">Cargando…</p>;

  return (
    <div className="flex flex-col gap-3">
      {/* En una página larga había que subir hasta arriba cada vez que se quería
          negrita o insertar algo. Queda sticky respecto a la ventana por debajo
          de lg y respecto a la sección del board en lg (ver el `lg:overflow-auto`
          del layout). `top-[61px]` es el alto del topbar móvil del AppShell, que
          también es sticky: con `top-0` la barra se le metía debajo; en lg ese
          topbar no existe y vuelve a 0. `bg-brand-surface` evita que el texto se
          transparente por debajo al hacer scroll. */}
      {/* Los márgenes negativos deben empatar con el padding de la sección que
          la contiene (`p-3 md:p-6`) para que el fondo llegue de borde a borde
          sin sobresalir. */}
      <div className="sticky top-[61px] z-20 -mx-3 flex flex-col gap-2 border-b border-brand-line bg-brand-surface px-3 pb-3 pt-3 md:-mx-6 md:flex-row md:flex-wrap md:items-center md:justify-between md:px-6 lg:top-0 lg:z-30">
        <Toolbar
          editor={editor}
          boardId={boardId}
          tamanoPagina={tamanoPagina}
          onTamanoPagina={setTamanoPagina}
          buscando={buscando}
          onBuscar={() => {
            setBuscando((v) => !v);
            setSenalBusqueda((n) => n + 1);
          }}
        />
        <div className="flex items-center gap-2">
          <VersionHistory pageId={pageId} />
          <PresenceDots peers={peers} selfId={user.id} />
          <SavePill estado={guardado} />
          <StatusPill status={status} />
        </div>
        {buscando ? (
          <PanelDeBusqueda editor={editor} senal={senalBusqueda} onCerrar={() => setBuscando(false)} />
        ) : null}
      </div>
      {/* `board-paper` mantiene la hoja en claro aunque la app esté en oscuro
          (ver styles.css): lo que ve el profe es lo mismo que ve el estudiante.
          `isolate` crea stacking context propio: sin él, el lienzo (z-20) y el
          panel (z-30) de DrawLayer competían de tú a tú con la barra de
          herramientas y, al ir después en el DOM, se pintaban ENCIMA de ella.
          Aislados, la barra —hermana con z-index mayor— siempre queda arriba. */}
      <div
        className="board-print-area board-paper relative isolate rounded-2xl bg-white p-4"
        style={tamanoPagina ? ({ "--page-font-size": tamanoPagina } as CSSProperties) : undefined}
      >
        <EditorContent editor={editor} />
        <DrawLayer key={pageId} doc={provider.doc} authorId={user.id} enabled={drawMode} onToggle={setDrawMode} />
      </div>
    </div>
  );
}

/**
 * Verde SOLO cuando estamos dentro de la sala de la página. Antes bastaba con
 * que hubiera socket, así que el profe veía "En vivo" mientras no le entraba
 * ni una letra del alumno: la señal mentía justo cuando más importaba.
 */
function StatusPill({ status }: { status: EstadoConexion }) {
  const cfg = {
    connecting: { c: "bg-amber-100 text-amber-800", t: "Conectando…" },
    connected: { c: "bg-emerald-100 text-emerald-800", t: "En vivo" },
    degradado: { c: "bg-amber-100 text-amber-800", t: "Sin sincronizar" },
    offline: { c: "bg-red-100 text-red-800", t: "Offline" },
    sesion_expirada: { c: "bg-red-100 text-red-800", t: "Sesión expirada · recarga" },
  }[status];
  return <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${cfg.c}`}>{cfg.t}</span>;
}

/**
 * "En vivo" sólo dice que hay socket. Esto dice si lo escrito está EN EL
 * SERVIDOR, que es lo que de verdad importa antes de cambiar de página.
 */
function SavePill({ estado }: { estado: EstadoGuardado }) {
  if (estado.error) {
    return (
      <span
        title={estado.error.mensaje}
        className="rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-semibold text-red-800"
      >
        Sin guardar
      </span>
    );
  }
  if (estado.pendientes > 0) {
    return <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">Guardando…</span>;
  }
  return <span className="rounded-full bg-brand-cream px-2 py-0.5 text-[10px] font-semibold text-brand-ink/60">Guardado</span>;
}

function PresenceDots({ peers, selfId }: { peers: any[]; selfId: string }) {
  return (
    <div className="flex -space-x-1.5">
      {peers.map((p, i) => {
        const isSelf = p.id === selfId;
        return (
          <span key={p.id + i} title={isSelf ? "Tú" : p.email ?? p.id}
            className="inline-block size-6 rounded-full border-2 border-white text-[10px] font-semibold text-white shadow"
            style={{ background: colorFor(p.id) }}>
            <span className="flex h-full w-full items-center justify-center">
              {(p.email ?? "?").slice(0, 1).toUpperCase()}
            </span>
          </span>
        );
      })}
    </div>
  );
}
