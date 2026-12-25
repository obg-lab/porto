"use server";

// The link is the proof: the service checks it again when it is used.
import { getRuntime } from "@/src/identity/runtime";
import { traceAction } from "@/src/logging";
import { confirmEmailStep, type ConfirmEmailState } from "../sso/_lib/account-steps";

export async function confirmEmail(_: ConfirmEmailState, form: FormData): Promise<ConfirmEmailState> {
  try {
    return await traceAction("accounts.confirm_email", async () => confirmEmailStep((await getRuntime()).accounts, form));
  } catch {
    return { status: "error", message: "Não foi possível confirmar agora. Tente novamente em instantes." };
  }
}
