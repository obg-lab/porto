// "O que este aplicativo recebe" (Spec 008): each claim Porto can release, in words. No I/O: the form uses it too.
const list = (items: string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} e ${items.at(-1)}`;

export type ReceivedClaim = { claims: string[]; label: string };

export function receivedClaims(scopes: string[], resourceNames: string[]): ReceivedClaim[] {
  const entries: (ReceivedClaim | false)[] = [
    { claims: ["sub"], label: "identificador da conta" },
    { claims: ["sid"], label: "identificador da sessão" },
    scopes.includes("profile") && { claims: ["name", "given_name", "family_name"], label: "nome" },
    scopes.includes("email") && { claims: ["email", "email_verified"], label: "e-mail (e se ele foi verificado)" },
    scopes.includes("entitlements") && {
      claims: ["entitlements"],
      label: resourceNames.length ? `acesso a ${list(resourceNames)}` : "uma lista de acessos vazia",
    },
  ];
  return entries.filter((entry): entry is ReceivedClaim => Boolean(entry));
}

export const receivedSentence = (scopes: string[], resourceNames: string[]) =>
  `Este aplicativo recebe: ${list(receivedClaims(scopes, resourceNames).map((entry) => entry.label))}.`;
