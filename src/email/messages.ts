// The messages of Spec 005, in Brazilian Portuguese, as plain text and simple HTML.

/** `path` is Porto's own page, such as `/invite?token=...`. The origin always comes from configuration. */
export type EmailMessage =
  | { kind: "invitation" | "email_verification" | "password_recovery"; path: string }
  | { kind: "password_changed" | "email_changed" };

type Template = { subject: string; lines: string[]; action?: string; footer: string };

const ignore = "Se você não esperava esta mensagem, pode ignorá-la.";
const once = (lifetime: string) => `O link vale por ${lifetime} e só pode ser usado uma vez.`;

const templates: Record<EmailMessage["kind"], (community: string) => Template> = {
  invitation: (community) => ({
    subject: `Convite para ${community}`,
    lines: [`Você recebeu um convite para participar de ${community}.`, once("7 dias")],
    action: "Aceitar convite",
    footer: ignore,
  }),
  email_verification: (community) => ({
    subject: `Confirme seu e-mail em ${community}`,
    lines: [`Use o link abaixo para confirmar o e-mail da sua conta em ${community}.`, once("24 horas")],
    action: "Confirmar e-mail",
    footer: ignore,
  }),
  password_recovery: (community) => ({
    subject: `Redefinição de senha em ${community}`,
    lines: [`Recebemos um pedido para criar uma nova senha para a sua conta em ${community}.`, once("60 minutos")],
    action: "Criar nova senha",
    footer: "Se você não fez esse pedido, ignore esta mensagem. Sua senha continua a mesma.",
  }),
  password_changed: (community) => ({
    subject: `Sua senha foi alterada em ${community}`,
    lines: [`A senha da sua conta em ${community} foi alterada.`],
    footer: "Se não foi você, fale com a administração da comunidade.",
  }),
  email_changed: (community) => ({
    subject: `O e-mail da sua conta foi alterado em ${community}`,
    lines: [`A administração de ${community} alterou o e-mail da sua conta. Este endereço não é mais usado nela.`],
    footer: "Se você não pediu essa mudança, fale com a administração da comunidade.",
  }),
};

const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (value: string) => value.replace(/[&<>"']/g, (character) => entities[character]);

/** Refuses anything that is not a path on `origin`, such as `//host`, which URL reads as another site. */
function link(path: string, origin: string) {
  if (!path.startsWith("/") || /[\s\\]/.test(path)) return undefined;
  const url = new URL(path, origin);
  return url.origin === origin ? url.href : undefined;
}

/** `undefined` when the message needs a link and `path` cannot make one. */
export function composeEmail(message: EmailMessage, site: { origin: string; community: string }) {
  const community = site.community.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ");
  const { subject, lines, action, footer } = templates[message.kind](community);
  const url = "path" in message ? link(message.path, site.origin) : undefined;
  if (action && !url) return undefined;
  const text = [...lines, ...(url ? [`${action}:\n${url}`] : []), footer].join("\n\n") + "\n";
  const paragraph = (content: string) => `<p>${content}</p>`;
  const html = [
    `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${escape(subject)}</title></head><body>`,
    ...lines.map((line) => paragraph(escape(line))),
    ...(url ? [
      paragraph(`<a href="${escape(url)}">${escape(action!)}</a>`),
      paragraph(`Se o link acima não abrir, copie este endereço:<br>${escape(url)}`),
    ] : []),
    paragraph(escape(footer)),
    "</body></html>",
  ].join("");
  return { subject, text, html };
}
