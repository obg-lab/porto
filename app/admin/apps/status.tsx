import { CheckIcon, MinusIcon } from "../_components/icons";

export function AppStatus({ enabled }: { enabled: boolean }) {
  return (
    <span className={`status ${enabled ? "granted" : "blocked"}`}>
      {enabled ? <CheckIcon /> : <MinusIcon />} {enabled ? "Ativo" : "Desativado"}
    </span>
  );
}
