"use server";

// The panel's second factor changes. Each checks the administrator session, then the proof.
import { headers } from "next/headers";
import { getRuntime } from "@/src/identity/runtime";
import { errorCategory, log } from "@/src/logging";
import { changeStep, confirmStep, forAdministrator, type ChangeState, type Intent, type SetupState } from "../../sso/_lib/steps";
import { adminSession } from "../_server";

const failed = {
  status: "error", message: "Não foi possível concluir agora. Recarregue a página para conferir o que foi salvo.",
} as const;

async function guarded<T>(run: () => Promise<T>) {
  try {
    return await forAdministrator(adminSession, run);
  } catch (error) {
    log("error", "auth.mfa_change_failed", { category: errorCategory(error) });
    return failed;
  }
}

const change = (intent: Intent, form: FormData) => guarded(async () =>
  changeStep((await getRuntime()).mfa, await headers(), intent, form));

export async function replaceFactor(_: ChangeState, form: FormData): Promise<ChangeState> {
  return change("replace", form);
}

export async function createRecoveryCodes(_: ChangeState, form: FormData): Promise<ChangeState> {
  return change("codes", form);
}

export async function confirmReplacement(_: SetupState, form: FormData): Promise<SetupState> {
  return guarded(async () => confirmStep((await getRuntime()).mfa, await headers(), form));
}
