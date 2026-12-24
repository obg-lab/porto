import { endpoint, invalidInput, json, parseInput } from "../http";
import type { createIdentity } from "../identity/service";
import { historyFilter } from "./input";
import type { createHistory } from "./service";

function filter(request: Request) {
  const params = [...new URL(request.url).searchParams];
  if (new Set(params.map(([name]) => name)).size !== params.length) throw invalidInput("Invalid query parameters.");
  return parseInput(Object.fromEntries(params), historyFilter, "Invalid query parameters.");
}

export function historyApi(identity: ReturnType<typeof createIdentity>, history: ReturnType<typeof createHistory>) {
  return {
    list: endpoint(async (request: Request) => {
      const actorId = await identity.authenticate(request.headers.get("authorization"));
      return json(await history.list(actorId, filter(request)));
    }),
  };
}
