// What each Server Action of these screens does, without Next: the actions add headers, cookies and redirects.
// The services check the session or the pending sign-in themselves; nothing here logs a code or a secret.
import type { AdminSession } from "../../../src/identity/browser-session";
import type { createFederation } from "../../../src/identity/federation";
import type { createMfa } from "../../../src/mfa/service";
import type { Proof } from "../../../src/mfa/factors";
import { waitText } from "./copy";
import { qrSvg } from "./qr";

type Mfa = ReturnType<typeof createMfa>;
type Federation = Pick<ReturnType<typeof createFederation>, "verifySecondFactor">;

export type Denied = { status: "denied"; reason: Exclude<AdminSession["status"], "ok"> };
export type SecondStepState =
  | { status: "idle" }
  | { status: "error"; message: string }
  | { status: "restart"; message: string };
export type SetupState =
  | { status: "idle" }
  | { status: "error"; message: string }
  // The secret on screen is no longer pending: the page has to be loaded again.
  | { status: "stale" }
  | { status: "codes"; recoveryCodes: string[] }
  | Denied;
export type ChangeState =
  | { status: "idle" }
  | { status: "error"; field?: "password" | "proof"; message: string }
  | { status: "scan"; qr: string; secret: string }
  | { status: "codes"; recoveryCodes: string[] }
  | { status: "removed" }
  | Denied;
export type Intent = "replace" | "codes" | "remove";

const text = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === "string" ? value.replace(/\s/g, "") : undefined;
};

/** The proof typed, or why it cannot be one. A malformed value is not an attempt. */
function readProof(form: FormData): { proof: Proof } | { message: string } {
  const recoveryCode = text(form, "recoveryCode");
  if (recoveryCode !== undefined) {
    return /^[a-z2-7]{5}-?[a-z2-7]{5}$/i.test(recoveryCode)
      ? { proof: { recoveryCode } }
      : { message: "Digite o código de recuperação com os 10 caracteres." };
  }
  const code = text(form, "code") ?? "";
  return /^\d{6}$/.test(code) ? { proof: { code } } : { message: "Digite os 6 números do código." };
}

const lockedMessage = (seconds: number) => `Muitas tentativas. Aguarde ${waitText(seconds)} antes de tentar novamente.`;
const wrongProof = (proof: Proof) => proof.recoveryCode === undefined
  ? "Código incorreto ou já usado. Espere o próximo código no aplicativo autenticador e tente novamente."
  : "Código de recuperação incorreto ou já usado.";

export async function secondStep(federation: Federation, request: Request, form: FormData) {
  const read = readProof(form);
  if ("message" in read) return { status: "error", message: read.message } as const;
  const result = await federation.verifySecondFactor(request, read.proof);
  if (result.status === "ok") return result;
  if (result.status === "invalid_code") return { status: "error", message: wrongProof(read.proof) } as const;
  if (result.status === "locked") return { status: "error", message: lockedMessage(result.retryAfterSeconds) } as const;
  return {
    status: "restart",
    message: result.reason === "attempts"
      ? "Foram muitos códigos incorretos. Para continuar, entre com sua senha novamente."
      : "O tempo para confirmar o código acabou. Para continuar, entre com sua senha novamente.",
  } as const;
}

export async function confirmStep(mfa: Pick<Mfa, "confirmSetup">, headers: Headers, form: FormData): Promise<SetupState> {
  const code = text(form, "code") ?? "";
  if (!/^\d{6}$/.test(code)) return { status: "error", message: "Digite os 6 números do código." };
  const result = await mfa.confirmSetup(headers, { code });
  if (result.status === "ok") return { status: "codes", recoveryCodes: result.recoveryCodes };
  if (result.status === "no_setup") return { status: "stale" };
  if (result.status === "invalid_code") {
    return { status: "error", message: "Código incorreto. Confira se o relógio do celular está certo e digite o código atual." };
  }
  return { status: "denied", reason: result.status };
}

export async function changeStep(
  mfa: Pick<Mfa, "beginReplace" | "createRecoveryCodes" | "remove">, headers: Headers, intent: Intent, form: FormData,
): Promise<ChangeState> {
  const password = form.get("password");
  if (typeof password !== "string" || !password || password.length > 128) {
    return { status: "error", field: "password", message: "Digite sua senha." };
  }
  const read = readProof(form);
  if ("message" in read) return { status: "error", field: "proof", message: read.message };
  const proof = { password, ...read.proof };
  if (intent === "remove") {
    const removal = await mfa.remove(headers, proof);
    return removal.status === "ok" ? { status: "removed" } : refused(removal, read.proof);
  }
  const result = await (intent === "replace" ? mfa.beginReplace(headers, proof) : mfa.createRecoveryCodes(headers, proof));
  if (result.status !== "ok") return refused(result, read.proof);
  return "uri" in result
    ? { status: "scan", qr: qrSvg(result.uri), secret: result.secret }
    : { status: "codes", recoveryCodes: result.recoveryCodes };
}

/** Why a change to the second factor did not happen. */
function refused(result: Exclude<Awaited<ReturnType<Mfa["remove"]>>, { status: "ok" }>, proof: Proof): ChangeState {
  if (result.status === "required_for_role") {
    return { status: "error", message: "Contas de administração não podem remover o segundo fator." };
  }
  if (result.status === "invalid_password") return { status: "error", field: "password", message: "Senha incorreta." };
  if (result.status === "invalid_code") return { status: "error", field: "proof", message: wrongProof(proof) };
  if (result.status === "locked") return { status: "error", message: lockedMessage(result.retryAfterSeconds) };
  if (result.status === "not_enabled") {
    return { status: "error", message: "O segundo fator não está ativo nesta conta. Recarregue a página." };
  }
  return { status: "denied", reason: result.status };
}

/** The panel's own rule on top of the services': current role and second factor on every action. */
export async function forAdministrator<T>(session: () => Promise<AdminSession>, run: () => Promise<T>): Promise<T | Denied> {
  const found = await session();
  return found.status === "ok" ? run() : { status: "denied", reason: found.status };
}
