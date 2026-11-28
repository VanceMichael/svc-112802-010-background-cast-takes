import { ProductionService } from '../lib/service.mjs';
import { seedService } from '../lib/seed.mjs';

export function fixedClock(start = '2026-12-07T00:00:00.000Z') {
  const state = { current: start };
  return {
    now: () => state.current,
    set(iso) {
      state.current = iso;
    },
  };
}

export async function seeded(clock = fixedClock()) {
  const service = await seedService(new ProductionService({ now: clock.now }));
  return { service, clock };
}
