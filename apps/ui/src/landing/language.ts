/** The page arrives already in one language (http/landing.ts in the gateway picks it); scripts follow it. */
export const english = document.documentElement.lang === "en";

export const t = (spanish: string, inEnglish: string) => (english ? inEnglish : spanish);
