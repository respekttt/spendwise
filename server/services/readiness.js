// Готовність до трафіку (spec ci-cd, 6.1; ADR 014): версія схеми не нижча за очікувану кодом.
// Без withRead: SQLITE_BUSY має одразу дати «не готовий», а не ретраї (контракт, `GET /ready`).

/** @param {{ store: { schemaVersion: () => { applied: number, expected: number } }, logger: object }} deps */
export function createReadinessService({ store, logger }) {
  return {
    /** @returns {boolean} */
    isReady() {
      try {
        const { applied, expected } = store.schemaVersion();
        // Вища версія — старий колір на схемі нового, сумісній за expand → contract.
        return applied >= expected;
      } catch (error) {
        logger.debug({ err: error?.code ?? error?.name }, 'not ready');
        return false;
      }
    },
  };
}
