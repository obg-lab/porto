"use server";

// Public: the answer and its time are the same for every address, which the service takes care of.
import { getRuntime } from "@/src/identity/runtime";
import { traceAction } from "@/src/logging";
import { recoveryStep, type RecoveryState } from "../_lib/account-steps";

export async function requestRecovery(_: RecoveryState, form: FormData): Promise<RecoveryState> {
  try {
    return await traceAction("accounts.request_recovery", async () => recoveryStep((await getRuntime()).accounts, form));
  } catch {
    return { status: "error", message: "Não foi possível enviar agora. Tente novamente em instantes." };
  }
}
