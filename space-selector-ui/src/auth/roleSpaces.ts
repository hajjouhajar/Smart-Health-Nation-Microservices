import type { AccessibleSpace } from "../types/auth";

export const ROLE_TO_SPACE: Record<string, AccessibleSpace> = {
  AGENT_AMO: {
    title: "Inspecteur AMO",
    path: "/inspecteur-amo",
    category: "Assurance maladie",
    accent: "blue",
  },
  CHERCHEUR: {
    title: "Espace Chercheur",
    path: "/chercheur",
    category: "Recherche scientifique",
    accent: "blue",
  },
  COMITE_RECHERCHE: {
    title: "Espace Comité de recherche",
    path: "/comite",
    category: "Gouvernance et évaluation",
    accent: "slate",
  },
};
