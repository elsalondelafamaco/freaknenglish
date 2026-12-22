import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

export type Lang = "es" | "en";
const STORAGE_KEY = "freakn.lang";

type Dict = Record<string, string>;
const DICTS: Record<Lang, Dict> = {
  es: {
    "nav.home": "Inicio",
    "nav.calendar": "Calendario",
    "nav.learning": "Aprender",
    "nav.lab": "Freakn Lab",
    "nav.wraps": "Freakn' Wrap",
    "nav.reservas": "Reservas de cupo",
    "nav.boards": "Boards",
    "nav.settings": "Perfil",
    "nav.today": "Hoy",
    "nav.schedule": "Agenda",
    "nav.students": "Estudiantes",
    "nav.availability": "Disponibilidad",
    "nav.absences": "Ausencias",
    "nav.analytics": "Analítica",
    "nav.users": "Usuarios",
    "nav.content": "Contenido",
    "nav.payroll": "Nómina",
    "nav.plans": "Planes",
    "nav.promos": "Promociones",
    "nav.requests": "Solicitudes",
    "nav.notifications": "Notificaciones",
    "nav.surveys": "Encuestas",
    "nav.storage": "Storage",
    "nav.carts": "Carritos",
    "nav.scheduleHealth": "Salud del horario",
    "nav.cleanup": "Cleanup",
    "nav.material": "Material extra",
    "nav.resources": "Material extra",
    "nav.mymaterial": "Material",
    "nav.myreports": "Reportes",
    "nav.site": "Sitio",
    "nav.prompt": "Prompt IA",
    "nav.main": "Principal",
    "nav.menu": "Menú",
    "navgroup.today": "Hoy",
    "navgroup.people": "Personas",
    "navgroup.offer": "Oferta",
    "navgroup.ops": "Operación",
    "navgroup.teacher": "Como profe",
    "navgroup.student": "Como estudiante",
    "navgroup.more": "Más",
    "action.signout": "Cerrar sesión",
    "common.language": "Idioma",
  },
  en: {
    "nav.home": "Home",
    "nav.calendar": "Calendar",
    "nav.learning": "Learn",
    "nav.lab": "Freakn Lab",
    "nav.reservas": "Slot reservations",
    "nav.wraps": "Freakn' Wrap",
    "nav.boards": "Boards",
    "nav.settings": "Profile",
    "nav.today": "Today",
    "nav.schedule": "Schedule",
    "nav.students": "Students",
    "nav.availability": "Availability",
    "nav.absences": "Time off",
    "nav.analytics": "Analytics",
    "nav.users": "Users",
    "nav.content": "Content",
    "nav.payroll": "Payroll",
    "nav.plans": "Plans",
    "nav.promos": "Promotions",
    "nav.requests": "Requests",
    "nav.notifications": "Notifications",
    "nav.surveys": "Surveys",
    "nav.storage": "Storage",
    "nav.carts": "Carts",
    "nav.scheduleHealth": "Schedule health",
    "nav.cleanup": "Cleanup",
    "nav.material": "Extra material",
    "nav.resources": "Extra material",
    "nav.mymaterial": "Material",
    "nav.myreports": "Reports",
    "nav.site": "Site",
    "nav.prompt": "AI prompt",
    "nav.main": "Main",
    "nav.menu": "Menu",
    "navgroup.today": "Today",
    "navgroup.people": "People",
    "navgroup.offer": "Offer",
    "navgroup.ops": "Operations",
    "navgroup.teacher": "As teacher",
    "navgroup.student": "As student",
    "navgroup.more": "More",
    "action.signout": "Sign out",
    "common.language": "Language",
  },
};

interface LangCtx {
  lang: Lang;
  setLang: (l: Lang) => void;
  t: (key: string, fallback?: string) => string;
}
const Ctx = createContext<LangCtx | null>(null);

export function LanguageProvider({ children }: { children: ReactNode }) {
  // Server + primer render: siempre "es" para evitar mismatch de hidratación.
  const [lang, setLangState] = useState<Lang>("es");

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY) as Lang | null;
      if (saved === "es" || saved === "en") setLangState(saved);
    } catch { /* ignore */ }
  }, []);

  const setLang = (l: Lang) => {
    setLangState(l);
    try { window.localStorage.setItem(STORAGE_KEY, l); } catch { /* ignore */ }
  };

  const t = (key: string, fallback?: string) =>
    DICTS[lang][key] ?? DICTS.es[key] ?? fallback ?? key;

  return <Ctx.Provider value={{ lang, setLang, t }}>{children}</Ctx.Provider>;
}

export function useLang(): LangCtx {
  const c = useContext(Ctx);
  if (!c) return { lang: "es", setLang: () => {}, t: (k, f) => DICTS.es[k] ?? f ?? k };
  return c;
}
export const useT = () => useLang().t;
