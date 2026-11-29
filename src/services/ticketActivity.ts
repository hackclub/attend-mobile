import { asyncStorage, STORAGE_KEYS } from './storage';
import type { Ticket } from '../types';

/**
 * The ticket whose pass is pinned to the Lock Screen (a Live Activity on iOS,
 * an ongoing notification on Android). Tapping that opens attend://my-tickets,
 * which doesn't say which ticket, so the app keeps it here to open its pass.
 */
export const ticketActivityTicket = {
  async set(ticket: Ticket): Promise<void> {
    await asyncStorage.set(STORAGE_KEYS.TICKET_ACTIVITY, ticket).catch(() => undefined);
  },
  async get(): Promise<Ticket | null> {
    return asyncStorage.get<Ticket>(STORAGE_KEYS.TICKET_ACTIVITY).catch(() => null);
  },
  async clear(): Promise<void> {
    await asyncStorage.remove(STORAGE_KEYS.TICKET_ACTIVITY).catch(() => undefined);
  },
};
