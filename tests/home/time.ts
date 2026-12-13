let counter = 0;
/** A short unique id for seeded rows. */
export const uid = (prefix: string) => `${prefix}_${Date.now().toString(36)}${(counter++).toString(36)}`;

export const minutes = (m: number) => m * 60_000;
export const hours = (h: number) => h * 3_600_000;
export const days = (d: number) => d * 86_400_000;
