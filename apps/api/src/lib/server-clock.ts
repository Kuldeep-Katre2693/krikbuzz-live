import { randomUUID } from 'node:crypto';

export const serverClockId = randomUUID();
export const clockTime = () => performance.timeOrigin + performance.now();
