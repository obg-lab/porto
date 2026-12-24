// What the invitation, verification, recovery and "Minha conta" Server Actions do, without Next. The services
// check the link or the session themselves; nothing here logs a token or a password.
import type { createInvitations } from "../../../src/accounts/invitations";
import type { createAccounts } from "../../../src/accounts/service";
import { waitText } from "./copy";

type Invitations = ReturnType<typeof createInvitations>;
type Accounts = ReturnType<typeof createAccounts>;

export type FieldErrors<Field extends string> = { status: "errors"; errors: Partial<Record<Field, string>> };
/** The action could not run at all. */
export type Failed = { status: "error"; message: string };

export type AcceptState =
  | { status: "idle" | "done" | "invalid" } | FieldErrors<"name" | "password"> | Failed;
export type ConfirmEmailState = { status: "idle" | "done" | "invalid" } | Failed;
export type ResetState =
  | { status: "idle" | "invalid" } | { status: "done"; redirectTo: string | null } | FieldErrors<"password"> | Failed;
export type RecoveryState = { status: "idle" | "sent" } | FieldErrors<"email"> | Failed;
export type VerificationState =
  | { status: "idle" | "sent" | "already_verified" | "signed_out" }
  // Nothing was sent; `message` says why.
  | { status: "message"; message: string } | Failed;
export type PasswordState =
  | { status: "idle" | "done" | "signed_out" }
  | FieldErrors<"currentPassword" | "newPassword">
  | { status: "message"; message: string } | Failed;

const passwordRule = "A senha precisa ter de 12 a 128 caracteres.";
const fits = (password: string) => password.length >= 12 && password.length <= 128;
const text = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

export async function acceptStep(invitations: Pick<Invitations, "accept">, form: FormData): Promise<AcceptState> {
  const result = await invitations.accept(text(form, "token"), { name: text(form, "name"), password: text(form, "password") });
  if (result.status === "ok") return { status: "done" };
  if (result.status === "invalid") return { status: "invalid" };
  const messages = { name: "Digite seu nome, com até 100 caracteres.", password: passwordRule };
  return { status: "errors", errors: Object.fromEntries(result.fields.map((field) => [field, messages[field]])) };
}

export async function confirmEmailStep(accounts: Pick<Accounts, "confirmEmail">, form: FormData): Promise<ConfirmEmailState> {
  const result = await accounts.confirmEmail(text(form, "token"));
  return { status: result.status === "ok" ? "done" : "invalid" };
}

export async function recoveryStep(accounts: Pick<Accounts, "requestPasswordRecovery">, form: FormData): Promise<RecoveryState> {
  const result = await accounts.requestPasswordRecovery({
    email: text(form, "email"),
    oauthQuery: text(form, "oauth_query") || undefined,
    returnTo: text(form, "return_to") || undefined,
  });
  return result.status === "ok"
    ? { status: "sent" }
    : { status: "errors", errors: { email: "Digite um e-mail válido, como nome@exemplo.com." } };
}

export async function resetStep(accounts: Pick<Accounts, "resetPassword">, form: FormData): Promise<ResetState> {
  const result = await accounts.resetPassword(text(form, "token"), text(form, "password"));
  if (result.status === "ok") return { status: "done", redirectTo: result.redirectTo };
  if (result.status === "invalid") return { status: "invalid" };
  return { status: "errors", errors: { password: passwordRule } };
}

export async function sendVerificationStep(
  accounts: Pick<Accounts, "sendOwnVerification">, headers: Headers,
): Promise<VerificationState> {
  const result = await accounts.sendOwnVerification(headers);
  if (result.status === "limited") {
    return { status: "message", message: `Você já pediu vários links. Aguarde ${waitText(result.retryAfterSeconds)} antes de pedir outro.` };
  }
  if (result.status === "failed") {
    return { status: "message", message: "Não foi possível enviar o e-mail agora. Tente mais tarde ou fale com a administração da comunidade." };
  }
  return { status: result.status };
}

export async function passwordStep(
  accounts: Pick<Accounts, "changePassword">, headers: Headers, form: FormData,
): Promise<PasswordState> {
  const currentPassword = text(form, "currentPassword");
  const newPassword = text(form, "newPassword");
  // Checked first, so an empty field is not counted as a wrong password.
  if (!currentPassword) {
    return {
      status: "errors",
      errors: { currentPassword: "Digite sua senha atual.", ...(fits(newPassword) ? {} : { newPassword: passwordRule }) },
    };
  }
  const result = await accounts.changePassword(headers, { currentPassword, newPassword });
  if (result.status === "ok") return { status: "done" };
  if (result.status === "invalid_password") return { status: "errors", errors: { currentPassword: "Senha atual incorreta." } };
  if (result.status === "invalid_input") return { status: "errors", errors: { newPassword: passwordRule } };
  if (result.status === "locked") {
    return { status: "message", message: `Muitas tentativas. Aguarde ${waitText(result.retryAfterSeconds)} antes de tentar novamente.` };
  }
  return { status: "signed_out" };
}
