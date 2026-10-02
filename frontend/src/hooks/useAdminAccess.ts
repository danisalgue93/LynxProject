import { useCallback, useEffect, useState } from 'react';
import { fetchAdminAccess, type AdminAccess } from '../lib/admin';

/**
 * ¿La wallet con la que se ha iniciado sesión es administradora (firmante de la
 * firma múltiple)? ¿Tiene ya abierta la sección «Administración»? Lo decide el
 * servidor leyendo la cadena; aquí solo se pregunta y se guarda la respuesta.
 */
export function useAdminAccess(isAuthenticated: boolean, wallet: string | undefined) {
  const [access, setAccess] = useState<AdminAccess | null>(null);

  const refresh = useCallback(async () => {
    if (!isAuthenticated || !wallet) {
      setAccess(null);
      return;
    }
    try {
      setAccess(await fetchAdminAccess());
    } catch {
      // Sin respuesta (p. ej. el nodo de Solana no contesta): se mantiene lo que
      // hubiera, y la próxima vez se vuelve a preguntar.
    }
  }, [isAuthenticated, wallet]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { access, refresh };
}
