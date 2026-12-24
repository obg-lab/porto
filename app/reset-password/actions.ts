"use server";

// The link is the proof: the service checks it again when it is used.
import { getRuntime } from "@/src/identity/runtime";
import { traceAction } from "@/src/logging";
import { resetStep, type ResetState } from "../sso/_lib/account-steps";

export async function resetPassword(_: ResetState, form: FormData): Promise<ResetState> {
  try {
    return await traceAction("accounts.reset_password", async () => resetStep((await getRuntime()).accounts, form));
  } catch {
    // The password may have changed before the failure.
    return { status: "error", message: "Não foi possível concluir. Tente entrar com a nova senha; se não der, peça outro link." };
  }
}
