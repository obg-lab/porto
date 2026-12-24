"use server";

// "Minha conta". Each action's service checks the session before it does anything; a change to the second
// factor or the password also asks for the current password.
import { parseSetCookieHeader, toCookieOptions } from "better-auth/cookies";
import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { authConfig } from "@/src/identity/env";
import { getRuntime } from "@/src/identity/runtime";
import { errorCategory, log, traceAction } from "@/src/logging";
import { passwordStep, sendVerificationStep, type PasswordState, type VerificationState } from "../sso/_lib/account-steps";
import { changeStep, confirmStep, type ChangeState, type Intent, type SetupState } from "../sso/_lib/steps";

const failed = {
  status: "error", message: "Não foi possível concluir agora. Recarregue a página para conferir o que foi salvo.",
} as const;

async function traced<T extends { status: string }>(operation: string, run: () => Promise<T>) {
  try {
    return await traceAction(operation, run);
  } catch {
    return failed;
  }
}

export async function sendVerification(): Promise<VerificationState> {
  return traced("account.send_verification", async () =>
    sendVerificationStep((await getRuntime()).accounts, await headers()));
}

export async function changePassword(_: PasswordState, form: FormData): Promise<PasswordState> {
  return traced("account.change_password", async () =>
    passwordStep((await getRuntime()).accounts, await headers(), form));
}

const change = (intent: Intent, form: FormData) => traced(`account.second_factor_${intent}`, async () =>
  changeStep((await getRuntime()).mfa, await headers(), intent, form));

export async function replaceFactor(_: ChangeState, form: FormData): Promise<ChangeState> {
  return change("replace", form);
}

export async function createRecoveryCodes(_: ChangeState, form: FormData): Promise<ChangeState> {
  return change("codes", form);
}

export async function removeFactor(_: ChangeState, form: FormData): Promise<ChangeState> {
  return change("remove", form);
}

export async function confirmReplacement(_: SetupState, form: FormData): Promise<SetupState> {
  return traced("account.second_factor_confirm", async () =>
    confirmStep((await getRuntime()).mfa, await headers(), form));
}

export async function signOut() {
  const { baseURL } = authConfig();
  const forwarded = new Headers(await headers());
  forwarded.set("content-type", "application/json");
  forwarded.delete("content-length");
  const response = await (await getRuntime()).federation.handle(
    new Request(`${baseURL}/oauth/sign-out`, { method: "POST", headers: forwarded, body: "{}" }),
  ).catch((error: unknown) => {
    log("error", "account.sign_out_failed", { category: errorCategory(error) });
    throw new Error("Sign-out failed.");
  });
  const jar = await cookies();
  for (const [name, cookie] of parseSetCookieHeader(response.headers.get("set-cookie") ?? "")) {
    jar.set(name, cookie.value, toCookieOptions(cookie));
  }
  if (!response.ok) throw new Error("Sign-out failed.");
  revalidatePath("/account");
  redirect("/sso/sign-in?return_to=%2Faccount");
}
