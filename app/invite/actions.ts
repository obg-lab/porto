"use server";

// The link is the proof: the service checks it again when it is used.
import { getRuntime } from "@/src/identity/runtime";
import { traceAction } from "@/src/logging";
import { acceptStep, type AcceptState } from "../sso/_lib/account-steps";

export async function acceptInvitation(_: AcceptState, form: FormData): Promise<AcceptState> {
  try {
    return await traceAction("accounts.accept_invitation", async () => acceptStep((await getRuntime()).invitations, form));
  } catch {
    return { status: "error", message: "Não foi possível criar a conta agora. Tente novamente em instantes." };
  }
}
