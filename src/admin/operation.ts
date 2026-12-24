// What every panel Server Action does around its work: check the session, and turn a failure into an answer.
import { randomUUID } from "node:crypto";
import type { AdminSession } from "../identity/browser-session";
import { IdentityError } from "../identity/service";
import { errorDetails, log } from "../logging";
import type { ActionResult } from "./panel";

export type CurrentAdmin = Extract<AdminSession, { status: "ok" }>;

/** The domain errors a screen expects, by code. A refusal applies only to someone who is still an administrator. */
export type Expected = { answers: Record<string, ActionResult<never>>; refusals?: Record<string, string> };

export function adminOperation(session: () => Promise<AdminSession>, { answers, refusals = {} }: Expected) {
  /** Checks the session, then runs. `saves` says whether a failure can leave something written. */
  return async function operation<T>(
    saves: boolean, run: (current: CurrentAdmin) => Promise<ActionResult<T>>,
  ): Promise<ActionResult<T>> {
    try {
      const current = await session();
      if (current.status !== "ok") return { status: "denied", reason: current.status };
      return await run(current);
    } catch (error) {
      if (error instanceof IdentityError) {
        if (answers[error.code]) return answers[error.code];
        // The actor's role can change between the check above and the transaction.
        const now = await session();
        if (now.status !== "ok") return { status: "denied", reason: now.status };
        if (refusals[error.code]) return { status: "failed", message: refusals[error.code] };
      }
      const requestId = randomUUID();
      log("error", "admin.action_failed", { requestId, error: errorDetails(error) });
      const message = saves
        ? "Algo deu errado. Não foi possível confirmar se a mudança foi salva. Recarregue a página para conferir."
        : "Algo deu errado e nada foi salvo. Tente novamente.";
      return { status: "failed", message, requestId };
    }
  };
}
