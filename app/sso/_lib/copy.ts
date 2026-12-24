// Sentences the sign-in and second factor screens derive from state. Safe to import in the browser.

/** What a direct sign-in leads to, for "para acessar …". */
export const destinationName = (returnTo: string) => returnTo.startsWith("/admin") ? "a administração" : "sua conta";

export function waitText(seconds: number) {
  const [amount, unit] = seconds < 60 ? [seconds, "segundo"] : [Math.ceil(seconds / 60), "minuto"];
  return `${amount} ${unit}${amount === 1 ? "" : "s"}`;
}

/** The secret in groups of four, easier to type by hand. */
export const groupSecret = (secret: string) => secret.match(/.{1,4}/g)?.join(" ") ?? "";

/** Why someone who has a session is asked to sign in again. Derived only from the visitor's own session. */
export function signInNotice(session: { expired: boolean; factor: boolean; verified: boolean } | undefined) {
  if (!session) return undefined;
  if (session.expired) return "Sua sessão expirou. Entre novamente para continuar.";
  if (session.factor && !session.verified) return "Para continuar, entre novamente e confirme o segundo fator.";
  return undefined;
}
