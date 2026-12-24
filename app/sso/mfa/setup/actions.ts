"use server";

import { headers } from "next/headers";
import { getRuntime } from "@/src/identity/runtime";
import { errorCategory, log } from "@/src/logging";
import { confirmStep, type SetupState } from "../../_lib/steps";

// The service checks the session itself. Nothing is revalidated and no cookie is set, so the page stays as
// it is while it shows the recovery codes.
export async function confirmSetup(_: SetupState, form: FormData): Promise<SetupState> {
  try {
    return await confirmStep((await getRuntime()).mfa, await headers(), form);
  } catch (error) {
    // Only the category: an error's message can carry query values.
    log("error", "auth.mfa_setup_failed", { category: errorCategory(error) });
    return { status: "error", message: "Não foi possível confirmar agora. Tente novamente em instantes." };
  }
}
