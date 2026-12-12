"use client";

import { createContext, useContext, useState, type ReactNode } from "react";

const AnnounceContext = createContext<(message: string) => void>(() => {});

/**
 * Zone role="status" du gabarit admin, qui reste montée : après une action, la page se recharge et
 * le formulaire qui l'a lancée peut disparaître (inscription acceptée, litige tranché). Le résultat
 * est donc annoncé ici, pas seulement à côté du bouton.
 */
export function AnnouncerProvider({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState("");
  return (
    <AnnounceContext value={setMessage}>
      {children}
      <p role="status" className="sr-only">
        {message}
      </p>
    </AnnounceContext>
  );
}

export const useAnnounce = () => useContext(AnnounceContext);
