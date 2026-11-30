/** Pour comparer des textes saisis : sans casse ni accents. */
export const fold = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
